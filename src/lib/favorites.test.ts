import 'fake-indexeddb/auto';
import { beforeEach, afterAll, it, expect } from 'vitest';
import { db, clearAllHistory, setFavorite, updateHistoryProgress, upsertHistory, exportConfig, importConfig } from './db';
import { applyRemoteWatchState } from './watch-sync-local';
import { emptyWatchState, mergeWatchChanges, watchKey, type WatchHistory, type WatchRecord } from './watch-sync-model';
import { resolveSource } from './store';

const h = (): WatchHistory => ({ id: 'env_0_1', sourceKey: 'env_0', sourceUrl: 'https://source.example/api',
  vodId: '1', title: '收藏测试', episodeIndex: 0, totalEpisodes: 12, playbackPosition: 0, duration: 0, timestamp: Date.now() });
const favoriteRecord = (deleted = false): WatchRecord => ({ key: 'favorite:' + watchKey(h()), kind: 'favorite',
  changedAt: Date.now(), changeId: 'favorite-test', ...(deleted ? { deleted: true } : { history: h() }) });
beforeEach(async () => { await db.open(); await Promise.all(db.tables.map(table => table.clear())); });
afterAll(() => db.close());
it('收藏与重复收藏只有一条，取消后留下同步墓碑', async () => {
  await setFavorite(h(), true); await setFavorite(h(), true);
  expect(await db.favorites.count()).toBe(1);
  await setFavorite(h(), false);
  expect(await db.favorites.count()).toBe(0);
  expect((await db.watchOutbox.toArray())[0].record).toMatchObject({ kind: 'favorite', deleted: true });
});
it('继续观看不会把收藏状态覆盖掉', async () => {
  await setFavorite(h(), true);
  await upsertHistory(h()); await updateHistoryProgress('env_0', '1', 600, 1800, 0);
  expect(await db.watchOutbox.count()).toBe(2);
  const records = (await db.watchOutbox.toArray()).flatMap(entry => entry.record ? [entry.record] : []);
  const state = mergeWatchChanges(emptyWatchState(), { records });
  expect(state.records.find(record => record.kind === 'favorite')?.deleted).toBeUndefined();
  expect(state.records.find(record => !record.kind)?.history?.playbackPosition).toBe(600);
});
it('清空观看历史保留收藏和尚未上传的收藏操作', async () => {
  await setFavorite(h(), true); await upsertHistory(h());
  await clearAllHistory();
  expect(await db.favorites.count()).toBe(1);
  const outbox = await db.watchOutbox.toArray();
  expect(outbox.some(entry => entry.clear)).toBe(true);
  expect(outbox.some(entry => entry.record?.kind === 'favorite')).toBe(true);
  const state = mergeWatchChanges(emptyWatchState(), { records: [favoriteRecord()],
    clear: { changedAt: Date.now() + 1000, changeId: 'clear-history' } });
  expect(state.records).toHaveLength(1);
  expect(state.records[0].kind).toBe('favorite');
});
it('云端收藏同步到另一设备不会伪造观看历史', async () => {
  await applyRemoteWatchState(mergeWatchChanges(emptyWatchState(), { records: [favoriteRecord()] }));
  expect(await db.favorites.count()).toBe(1);
  expect(await db.history.count()).toBe(0);
  expect(await db.progress.count()).toBe(0);
  expect(await db.watchOutbox.count()).toBe(0);
});
it('另一设备取消收藏时本机移除对应收藏，保留观看历史', async () => {
  await db.favorites.put({ ...h(), key: watchKey(h()) });
  await upsertHistory(h(), { sync: false });
  await applyRemoteWatchState(mergeWatchChanges(emptyWatchState(), { records: [favoriteRecord(true)] }));
  expect(await db.favorites.count()).toBe(0);
  expect(await db.history.count()).toBe(1);
});
it('导出的收藏可以恢复，旧配置没有收藏字段也能继续导入', async () => {
  const storage = new Map();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value) } });
  await setFavorite(h(), true);
  const backup = await exportConfig(); await db.favorites.clear();
  await importConfig(backup);
  expect(await db.favorites.count()).toBe(1);
  await expect(importConfig(JSON.stringify({ name: 'LibreTV-Settings', data: {} }))).resolves.toBeUndefined();
});
it('达到收藏上限时给出错误，不静默删除旧收藏', async () => {
  await db.favorites.bulkPut(Array.from({ length: 100 }, (_, i) => {
    const item = { ...h(), vodId: String(i + 10), id: 'env_0_' + (i + 10) };
    return { ...item, key: watchKey(item) };
  }));
  await expect(setFavorite(h(), true)).rejects.toThrow('100');
  expect(await db.favorites.count()).toBe(100);
});
it('不同设备的同名 source key 不会错误地指向另一个采集站', () => {
  const source = resolveSource({ customAPIs: [], envSources: [{ key: 'env_0', name: '本机源', url: 'https://other.example/api' }] },
    'env_0', { url: h().sourceUrl });
  expect(source?.url).toBe(h().sourceUrl);
});
