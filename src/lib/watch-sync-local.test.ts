import 'fake-indexeddb/auto';
import { beforeEach, afterEach, afterAll, it, expect, vi } from 'vitest';
import { db, clearAllHistory, clearProgress, exportConfig, importConfig, progressKeyOf, removeHistory, saveProgress, updateHistoryProgress, upsertHistory } from './db';
import { acknowledgeWatchChanges, applyRemoteWatchState, bootstrapWatchSync } from './watch-sync-local';
import { emptyWatchState, mergeWatchChanges, watchKey, type WatchHistory, type WatchRecord } from './watch-sync-model';

let now = 100_000;
const history = (): WatchHistory => ({ id: 'env_0_1', sourceKey: 'env_0', sourceUrl: 'https://source.example/api',
  sourceDetail: 'https://source.example', vodId: '1', title: '测试影片', episodeIndex: 2, totalEpisodes: 12,
  playbackPosition: 600, duration: 3600, timestamp: now });
const record = (time: number, position = 600): WatchRecord => {
  const h = { ...history(), playbackPosition: position, timestamp: time };
  return { key: watchKey(h), changedAt: time, changeId: 'server-' + time, history: h };
};
beforeEach(async () => {
  now = 100_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  const values = new Map();
  vi.stubGlobal('localStorage', { getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, value: string) => { values.set(k, value); } });
  await db.open();
  await Promise.all(db.tables.map(table => table.clear()));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
afterAll(() => db.close());
it('从旧浏览器首次迁移时保留历史和分集进度，离线待上传队列可恢复', async () => {
  await upsertHistory(history(), { sync: false });
  await saveProgress('env_0', '1', 2, 600, 3600);
  await bootstrapWatchSync(emptyWatchState());
  await applyRemoteWatchState(emptyWatchState());
  expect((await db.progress.get(progressKeyOf('env_0', '1', 2)))?.position).toBe(600);
  expect(await db.watchOutbox.count()).toBe(1);
  db.close(); await db.open();
  expect(await db.watchOutbox.count()).toBe(1);
});
it('首次迁移不以本机旧列表覆盖云端同一影片', async () => {
  await upsertHistory({ ...history(), playbackPosition: 100 }, { sync: false });
  const state = mergeWatchChanges(emptyWatchState(), { records: [record(90_000, 1000)] });
  await bootstrapWatchSync(state);
  await applyRemoteWatchState(state);
  expect(await db.watchOutbox.count()).toBe(0);
  expect((await db.history.get('env_0_1'))?.playbackPosition).toBe(1000);
  expect((await db.progress.get(progressKeyOf('env_0', '1', 2)))?.position).toBe(1000);
});
it('上传途中产生的新进度不会被旧请求回执删除或覆盖', async () => {
  await upsertHistory(history());
  const sent = await db.watchOutbox.toArray();
  now += 1000;
  await updateHistoryProgress('env_0', '1', 800, 3600, 2);
  await acknowledgeWatchChanges(sent);
  await applyRemoteWatchState(mergeWatchChanges(emptyWatchState(), { records: sent.flatMap(e => e.record ? [e.record] : []) }));
  expect(await db.watchOutbox.count()).toBe(1);
  expect((await db.history.get('env_0_1'))?.playbackPosition).toBe(800);
});
it('云端同步进入本地不会反复生成新的上传任务', async () => {
  await applyRemoteWatchState(mergeWatchChanges(emptyWatchState(), { records: [record(101_000, 900)] }));
  expect(await db.watchOutbox.count()).toBe(0);
  expect((await db.progress.get(progressKeyOf('env_0', '1', 2)))?.position).toBe(900);
});
it('不同本地 source key 通过 API 地址合并，而非复制成两条历史', async () => {
  const local = { ...history(), id: 'custom_9_1', sourceKey: 'custom_9' };
  await db.history.put(local);
  await applyRemoteWatchState(mergeWatchChanges(emptyWatchState(), { records: [record(101_000)] }));
  expect(await db.history.count()).toBe(1);
  expect((await db.history.get('custom_9_1'))?.sourceKey).toBe('custom_9');
  expect((await db.progress.get(progressKeyOf('custom_9', '1', 2)))?.position).toBe(600);
});
it('云端已完成的集数会移除该集旧书签', async () => {
  await saveProgress('env_0', '1', 2, 3500, 3600);
  const done = record(101_000);
  done.history = { ...done.history!, completed: true, playbackPosition: 0 };
  await applyRemoteWatchState(mergeWatchChanges(emptyWatchState(), { records: [done] }));
  expect(await db.progress.get(progressKeyOf('env_0', '1', 2))).toBeUndefined();
  expect((await db.history.get('env_0_1'))?.completed).toBe(true);
});
it('离线清空后收到旧云端快照也不复活历史，重新观看的新记录仍保留', async () => {
  await upsertHistory(history());
  await clearAllHistory();
  now += 1000;
  await upsertHistory({ ...history(), vodId: '2', playbackPosition: 300 });
  const old = mergeWatchChanges(emptyWatchState(), { records: [record(90_000)] });
  await applyRemoteWatchState(old);
  expect(await db.history.get('env_0_1')).toBeUndefined();
  expect((await db.history.get('env_0_2'))?.playbackPosition).toBe(300);
  expect(await db.watchOutbox.count()).toBe(2);
});
it('另一设备清空后清除旧书签，同时保留本机更新的待上传进度', async () => {
  await upsertHistory(history());
  await saveProgress('env_0', '1', 2, 600, 3600);
  const state = mergeWatchChanges(emptyWatchState(), { records: [], clear: { changedAt: 90_000, changeId: 'clear' } });
  await applyRemoteWatchState(state);
  expect((await db.progress.get(progressKeyOf('env_0', '1', 2)))?.position).toBe(600);
  expect(await db.history.count()).toBe(1);
});
it('删除和撤销删除都会排入同步队列', async () => {
  await upsertHistory(history());
  now++;
  await removeHistory('env_0', '1');
  expect((await db.watchOutbox.toArray())[0].record?.deleted).toBe(true);
  now++;
  await upsertHistory(history());
  expect((await db.watchOutbox.toArray())[0].record?.deleted).toBeUndefined();
});
it('切换集数不会把上一集的进度和完成状态带入下一集', async () => {
  await upsertHistory(history());
  await clearProgress('env_0', '1', 2);
  now++;
  await upsertHistory({ ...history(), episodeIndex: 3, playbackPosition: 0, duration: 0 });
  expect(await db.history.get('env_0_1')).toMatchObject({ episodeIndex: 3, playbackPosition: 0, completed: false });
});
it('现代格式的配置备份可以往返恢复观看历史和书签', async () => {
  await upsertHistory(history());
  await saveProgress('env_0', '1', 2, 600, 3600);
  const backup = await exportConfig();
  await db.history.clear(); await db.progress.clear(); await db.watchOutbox.clear();
  await importConfig(backup);
  expect(await db.history.get('env_0_1')).toMatchObject({ sourceUrl: history().sourceUrl, playbackPosition: 600, episodeIndex: 2 });
  expect((await db.progress.get(progressKeyOf('env_0', '1', 2)))?.position).toBe(600);
});

it('两个采集站在不同设备恰好使用同一 key 和影片 id 时，两条记录仍各自保留', async () => {
  const first = record(101_000);
  const otherHistory = { ...history(), sourceUrl: 'https://other.example/api' };
  const second = { ...record(102_000), key: watchKey(otherHistory), history: otherHistory };
  await applyRemoteWatchState(mergeWatchChanges(emptyWatchState(), { records: [first, second] }));
  expect(await db.history.count()).toBe(2);
  expect(new Set((await db.history.toArray()).map(item => item.sourceUrl)).size).toBe(2);
});
it('未知时长或非法秒数不会覆盖已保存的有效进度', async () => {
  await upsertHistory(history(), { sync: false });
  await updateHistoryProgress('env_0', '1', NaN, 0, 2);
  expect((await db.history.get('env_0_1'))?.playbackPosition).toBe(600);
});
