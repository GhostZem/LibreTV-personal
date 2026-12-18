'use client';

import { api } from './client-api';
import { db } from './db';
import { acknowledgeWatchChanges, applyRemoteWatchState, bootstrapWatchSync } from './watch-sync-local';
import { SYNC_BATCH_SIZE, validWatchState, type WatchResponse, type WatchState } from './watch-sync-model';
import type { WatchOutboxEntry } from './watch-sync-queue';

export interface WatchSyncStatus {
  phase: 'signed-out' | 'checking' | 'unconfigured' | 'syncing' | 'synced' | 'offline';
  lastSyncedAt?: number;
}
let status: WatchSyncStatus = { phase: 'signed-out' };
const listeners = new Set<() => void>();
const notify = (next: WatchSyncStatus) => { status = next; for (const listener of listeners) listener(); };
export const getWatchSyncStatus = () => status;
export const subscribeWatchSync = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
let authenticated = false;
let generation = 0;
let inFlight: Promise<void> | undefined;
let syncAgain = false;
let lastState: WatchState | undefined;
export function setWatchSyncAuthenticated(value: boolean): void {
  if (authenticated === value) return;
  authenticated = value;
  generation++;
  lastState = undefined;
  notify({ phase: value ? 'checking' : 'signed-out' });
}
function checked(response: WatchResponse) {
  if (response.enabled && !validWatchState(response.state)) throw new Error('同步响应不正确');
  return response;
}
export function syncWatchNow(urgent = false): Promise<void> {
  if (!authenticated) return Promise.resolve();
  if (inFlight) { syncAgain = true; return inFlight; }
  const current = generation;
  const active = () => authenticated && current === generation;
  inFlight = (async () => {
    notify({ ...status, phase: 'syncing' });
    try {
      if (!urgent || !lastState) {
        const response = checked(await api.watchSync());
        if (!active()) return;
        if (!response.enabled || !response.state) { notify({ phase: 'unconfigured' }); return; }
        lastState = response.state;
        await db.watchMeta.put({ id: 'clock-offset', value: response.serverNow - Date.now() });
        await bootstrapWatchSync(response.state);
        await applyRemoteWatchState(response.state);
      }
      for (let batch = 0; batch < 10 && active(); batch++) {
        const all = await db.watchOutbox.toArray();
        const clear = all.find(entry => entry.clear);
        const records = all.filter(entry => entry.record).sort((a, b) => (b.record?.changedAt || 0) - (a.record?.changedAt || 0)).slice(0, urgent ? 3 : SYNC_BATCH_SIZE);
        const sent: WatchOutboxEntry[] = [...(clear ? [clear] : []), ...records];
        if (sent.length === 0) break;
        const result = checked(await api.saveWatchSync({ records: records.flatMap(entry => entry.record ? [entry.record] : []),
          clear: clear?.clear }, urgent));
        if (!active()) return;
        if (!result.enabled || !result.state) { notify({ phase: 'unconfigured' }); return; }
        lastState = result.state;
        await acknowledgeWatchChanges(sent);
        await applyRemoteWatchState(result.state);
        // 页面离开时仅发送一个小批次；余下的队列落在 IndexedDB，下次打开继续。
        if (urgent) break;
      }
      if (active()) notify({ phase: 'synced', lastSyncedAt: Date.now() });
    } catch (error) {
      console.warn('[LibreTV] Watch sync failed:', error instanceof Error ? error.name + ': ' + error.message : 'unknown error');
      if (active()) notify({ ...status, phase: 'offline' });
    }
  })().finally(() => {
    inFlight = undefined;
    if (syncAgain && authenticated) {
      syncAgain = false;
      // 只在上一轮期间确有新记录时再跑，不对网络故障进行紧密重试。
      void db.watchOutbox.count().then(count => {
        if ((count > 0 && status.phase === 'synced') || status.phase === 'checking') void syncWatchNow(urgent);
      }).catch(() => {});
    } else syncAgain = false;
  });
  return inFlight;
}
export async function pollWatchSync(): Promise<void> {
  if (!authenticated || status.phase === 'unconfigured' || document.hidden) return;
  if (await db.watchOutbox.count() > 0 || Date.now() - (status.lastSyncedAt || 0) > 120_000) await syncWatchNow();
}
