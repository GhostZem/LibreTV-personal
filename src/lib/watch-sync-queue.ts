import { cleanWatchHistory, validWatchHistory, watchKey, type WatchHistory, type WatchRecord, type WatchStamp } from './watch-sync-model';

type SyncDatabase = typeof import('./db').db;
export interface WatchOutboxEntry { key: string; record?: WatchRecord; clear?: WatchStamp }
export interface WatchMetaEntry { id: string; value: unknown }
async function stamp(database: SyncDatabase): Promise<WatchStamp> {
  const offset = Number((await database.watchMeta.get('clock-offset'))?.value) || 0;
  const previous = Number((await database.watchMeta.get('last-stamp'))?.value) || 0;
  const changedAt = Math.max(Date.now() + offset, previous + 1);
  await database.watchMeta.put({ id: 'last-stamp', value: changedAt });
  return { changedAt, changeId: crypto.randomUUID() };
}
export async function queueWatchHistory(database: SyncDatabase, history: WatchHistory, deleted = false, kind?: 'favorite'): Promise<void> {
  if (!validWatchHistory(history)) return;
  await database.transaction('rw', database.watchOutbox, database.watchMeta, async () => {
    const key = (kind === 'favorite' ? 'favorite:' : '') + watchKey(history);
    const version = await stamp(database);
    const record: WatchRecord = deleted ? { key, kind, ...version, deleted: true } :
      { key, kind, ...version, history: { ...cleanWatchHistory(history), timestamp: version.changedAt } };
    await database.watchOutbox.put({ key, record });
  });
}
export async function queueWatchClear(database: SyncDatabase): Promise<void> {
  await database.transaction('rw', database.watchOutbox, database.watchMeta, async () => {
    const clear = await stamp(database);
    const pending = await database.watchOutbox.toArray();
    await database.watchOutbox.bulkDelete(pending.filter(entry => entry.record?.kind !== 'favorite').map(entry => entry.key));
    await database.watchOutbox.put({ key: '*', clear });
  });
}
