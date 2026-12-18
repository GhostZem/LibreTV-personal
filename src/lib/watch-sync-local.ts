import { db, progressKeyOf } from './db';
import { cleanWatchHistory, compareWatchStamp, validWatchHistory, watchKey, type WatchHistory, type WatchState, type WatchStamp } from './watch-sync-model';
import type { WatchOutboxEntry } from './watch-sync-queue';

const versionOf = (entry?: WatchOutboxEntry): WatchStamp | undefined => entry?.record || entry?.clear;
/** 首次迁移旧浏览器：云端已有该片或删过该片时，以云端为准，不用旧缓存覆盖。 */
export async function bootstrapWatchSync(state: WatchState): Promise<void> {
  await db.transaction('rw', db.history, db.watchOutbox, db.watchMeta, async () => {
    if ((await db.watchMeta.get('bootstrapped'))?.value) return;
    const histories = await db.history.toArray();
    const remoteKeys = new Set(state.records.map(record => record.key));
    const offset = Number((await db.watchMeta.get('clock-offset'))?.value) || 0;
    for (const history of histories) {
      if (!validWatchHistory(history)) continue;
      const key = watchKey(history);
      const changedAt = Math.min(history.timestamp + offset, Date.now() + offset);
      const record = { key, changedAt, changeId: 'migration:' + key.slice(0, 75), history: { ...cleanWatchHistory(history), timestamp: changedAt } };
      if (remoteKeys.has(key) || await db.watchOutbox.get(key) || changedAt <= 0 ||
          compareWatchStamp(record, state.cleared) <= 0 || compareWatchStamp(record, state.floor) <= 0) continue;
      await db.watchOutbox.put({ key, record });
    }
    await db.watchMeta.put({ id: 'bootstrapped', value: true });
  });
}
/** 回执只删除对应操作；上传途中产生的新进度必须保留待下次上传。 */
export async function acknowledgeWatchChanges(sent: WatchOutboxEntry[]): Promise<void> {
  await db.transaction('rw', db.watchOutbox, async () => {
    for (const entry of sent) {
      const current = await db.watchOutbox.get(entry.key);
      if (versionOf(current)?.changeId === versionOf(entry)?.changeId) await db.watchOutbox.delete(entry.key);
    }
  });
}
export async function applyRemoteWatchState(state: WatchState): Promise<void> {
  await db.transaction('rw', db.history, db.progress, db.favorites, db.watchOutbox, db.watchMeta, async () => {
    const pending = new Map((await db.watchOutbox.toArray()).map(entry => [entry.key, entry]));
    const localClear = pending.get('*')?.clear;
    const barrier = localClear && compareWatchStamp(localClear, state.cleared) > 0 ? localClear : state.cleared;
    const previous = (await db.watchMeta.get('applied-clear'))?.value as WatchStamp | undefined;
    if (barrier.changedAt > 0 && (!previous || compareWatchStamp(barrier, previous) > 0)) {
      // 清空事件也清除旧的分集书签，防止之后从搜索重新打开时读到已删除的进度。
      await db.progress.clear();
      for (const entry of pending.values()) {
        const record = entry.record;
        const h = record?.history;
        if (record && record.kind !== 'favorite' && h && !h.completed && h.duration > 0 && compareWatchStamp(record, barrier) > 0) {
          const key = progressKeyOf(h.sourceKey, h.vodId, h.episodeIndex);
          await db.progress.put({ key, position: h.playbackPosition, duration: h.duration, updatedAt: record.changedAt });
        }
      }
      await db.watchMeta.put({ id: 'applied-clear', value: barrier });
    }
    const remote = new Map(state.records.filter(record => record.kind !== 'favorite').map(record => [record.key, record]));
    const local = await db.history.toArray();
    for (const history of local) {
      const key = watchKey(history);
      const pendingRecord = pending.get(key)?.record;
      const incoming = remote.get(key);
      const protectedLocal = pendingRecord && compareWatchStamp(pendingRecord, barrier) > 0 &&
        (!incoming || compareWatchStamp(pendingRecord, incoming) > 0);
      if (protectedLocal) continue;
      const legacyStamp = { changedAt: history.timestamp, changeId: '' };
      if (incoming?.deleted || (!incoming && (compareWatchStamp(legacyStamp, barrier) <= 0 ||
        compareWatchStamp(legacyStamp, state.floor) <= 0))) {
        await db.history.delete(history.id);
        await db.progress.delete(progressKeyOf(history.sourceKey, history.vodId, history.episodeIndex));
      }
    }
    for (const record of state.records) {
      if (record.kind === 'favorite' || record.deleted || !record.history || compareWatchStamp(record, barrier) <= 0) continue;
      const queued = pending.get(record.key)?.record;
      if (queued && compareWatchStamp(queued, record) > 0) continue;
      // URL 是跨设备身份；本机的自定义 key 或 env_N 顺序可以不同。
      const matching = local.find(h => watchKey(h) === record.key);
      let sourceKey = matching?.sourceKey || record.history.sourceKey;
      if (local.some(h => h.id === sourceKey + '_' + record.history!.vodId && watchKey(h) !== record.key)) {
        let hash = 2166136261;
        for (const char of record.history.sourceUrl || record.history.sourceKey) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
        const alias = 'sync_' + (hash >>> 0).toString(16);
        sourceKey = alias;
        let suffix = 0;
        while (local.some(h => h.id === sourceKey + '_' + record.history!.vodId && watchKey(h) !== record.key))
          sourceKey = alias + '_' + (++suffix);
      }
      const history: WatchHistory = { ...record.history, sourceKey, id: sourceKey + '_' + record.history.vodId };
      await db.history.put(history);
      const localIndex = local.findIndex(h => h.id === history.id);
      if (localIndex >= 0) local[localIndex] = history; else local.push(history);
      const key = progressKeyOf(history.sourceKey, history.vodId, history.episodeIndex);
      if (history.completed) await db.progress.delete(key);
      else if (history.duration > 0) await db.progress.put({ key, position: history.playbackPosition,
        duration: history.duration, updatedAt: record.changedAt });
    }
    // 收藏使用独立记录；继续播放或清空历史不会取消收藏。
    const favoriteRecords = state.records.filter(record => record.kind === 'favorite');
    const favoriteMap = new Map(favoriteRecords.map(record => [record.key, record]));
    for (const favorite of await db.favorites.toArray()) {
      const key = 'favorite:' + watchKey(favorite);
      const queued = pending.get(key)?.record;
      const incoming = favoriteMap.get(key);
      if (queued && (!incoming || compareWatchStamp(queued, incoming) > 0)) continue;
      if (incoming?.deleted || (!incoming && favorite.timestamp <= state.favoriteFloor.changedAt))
        await db.favorites.delete(favorite.key);
    }
    for (const record of favoriteRecords) {
      const queued = pending.get(record.key)?.record;
      if (queued && compareWatchStamp(queued, record) > 0) continue;
      const key = record.key.slice('favorite:'.length);
      if (record.deleted) await db.favorites.delete(key);
      else if (record.history) await db.favorites.put({ ...record.history, key, timestamp: record.changedAt });
    }
    // 云端与本地都只展示最近 100 部；待上传的新记录不被淘汰。
    const all = await db.history.orderBy('timestamp').reverse().toArray();
    let live = 0;
    for (const history of all) {
      if (live++ < 100 || pending.has(watchKey(history))) continue;
      await db.history.delete(history.id);
    }
  });
}
