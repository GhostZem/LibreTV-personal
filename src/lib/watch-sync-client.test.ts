import 'fake-indexeddb/auto';
import { afterAll, beforeEach, afterEach, it, expect, vi } from 'vitest';
import { db, setFavorite, updateHistoryProgress, upsertHistory } from './db';
import { emptyWatchState, mergeWatchChanges, type WatchChanges, type WatchHistory, type WatchState } from './watch-sync-model';
import { getWatchSyncStatus, setWatchSyncAuthenticated, syncWatchNow } from './watch-sync-client';

const apiMock = vi.hoisted(() => ({ watchSync: vi.fn(), saveWatchSync: vi.fn() }));
vi.mock('./client-api', () => ({ api: apiMock }));
let cloud: WatchState;
const h = (): WatchHistory => ({ id: 'env_0_1', sourceKey: 'env_0', sourceUrl: 'https://source.example/api',
  vodId: '1', title: '跨设备测试', episodeIndex: 1, totalEpisodes: 10, playbackPosition: 400, duration: 1800, timestamp: Date.now() });
beforeEach(async () => {
  setWatchSyncAuthenticated(false);
  await db.open(); await Promise.all(db.tables.map(table => table.clear()));
  apiMock.watchSync.mockReset(); apiMock.saveWatchSync.mockReset();
  cloud = emptyWatchState();
  apiMock.watchSync.mockImplementation(async () => ({ enabled: true, state: cloud, serverNow: Date.now() }));
  apiMock.saveWatchSync.mockImplementation(async (changes: WatchChanges) => {
    cloud = mergeWatchChanges(cloud, changes);
    return { enabled: true, state: cloud, serverNow: Date.now() };
  });
});
afterEach(() => { setWatchSyncAuthenticated(false); vi.restoreAllMocks(); });
afterAll(() => db.close());
it('未登录不发送历史或收藏数据', async () => {
  await upsertHistory(h()); await syncWatchNow();
  expect(apiMock.watchSync).not.toHaveBeenCalled();
  expect(apiMock.saveWatchSync).not.toHaveBeenCalled();
});
it('网络故障保留本机队列；恢复后补传', async () => {
  await upsertHistory(h());
  setWatchSyncAuthenticated(true);
  apiMock.watchSync.mockRejectedValueOnce(new Error('offline'));
  await syncWatchNow();
  expect(getWatchSyncStatus().phase).toBe('offline');
  expect(await db.watchOutbox.count()).toBe(1);
  await syncWatchNow();
  expect(getWatchSyncStatus().phase).toBe('synced');
  expect(await db.watchOutbox.count()).toBe(0);
  expect(cloud.records[0].history?.playbackPosition).toBe(400);
});
it('同步未配置时保持本地功能，不误报已同步', async () => {
  apiMock.watchSync.mockResolvedValueOnce({ enabled: false, serverNow: Date.now() });
  await upsertHistory(h()); setWatchSyncAuthenticated(true); await syncWatchNow();
  expect(getWatchSyncStatus().phase).toBe('unconfigured');
  expect(await db.watchOutbox.count()).toBe(1);
  expect(apiMock.saveWatchSync).not.toHaveBeenCalled();
});
it('手机上传后，新设备读取集数和秒数；平板更新后电脑再次获取最新位置', async () => {
  await upsertHistory(h()); await setFavorite(h(), true);
  setWatchSyncAuthenticated(true); await syncWatchNow();
  expect(cloud.records).toHaveLength(2);
  // 清空整个浏览器本地数据库，模拟一台没有任何本地数据的新设备。
  setWatchSyncAuthenticated(false);
  await Promise.all(db.tables.map(table => table.clear()));
  setWatchSyncAuthenticated(true); await syncWatchNow();
  expect(await db.history.get('env_0_1')).toMatchObject({ episodeIndex: 1, playbackPosition: 400 });
  expect(await db.favorites.count()).toBe(1);
  await updateHistoryProgress('env_0', '1', 900, 1800, 1);
  await syncWatchNow(true);
  expect(cloud.records.find(record => !record.kind)?.history?.playbackPosition).toBe(900);
  setWatchSyncAuthenticated(false);
  await Promise.all(db.tables.map(table => table.clear()));
  setWatchSyncAuthenticated(true); await syncWatchNow();
  expect((await db.progress.get('env_0_1_1'))?.position).toBe(900);
});
it('暂停上传使用小批量 keepalive，已有云状态时不额外等待 GET', async () => {
  setWatchSyncAuthenticated(true); await syncWatchNow();
  apiMock.watchSync.mockClear();
  await upsertHistory(h()); await syncWatchNow(true);
  expect(apiMock.watchSync).not.toHaveBeenCalled();
  expect(apiMock.saveWatchSync).toHaveBeenLastCalledWith(expect.anything(), true);
});
it('退出登录时在途请求不把私人记录继续写到本机', async () => {
  const pending = Promise.withResolvers<{ enabled: boolean; state: WatchState; serverNow: number }>();
  apiMock.watchSync.mockReturnValueOnce(pending.promise);
  setWatchSyncAuthenticated(true);
  const running = syncWatchNow();
  setWatchSyncAuthenticated(false);
  pending.resolve({ enabled: true, state: mergeWatchChanges(emptyWatchState(), { records: [] }), serverNow: Date.now() });
  await running;
  expect(getWatchSyncStatus().phase).toBe('signed-out');
  expect(await db.watchMeta.count()).toBe(0);
});
