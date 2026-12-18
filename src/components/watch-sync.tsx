'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { useAuth } from './auth';
import { getWatchSyncStatus, pollWatchSync, setWatchSyncAuthenticated, subscribeWatchSync, syncWatchNow } from '@/lib/watch-sync-client';

const serverSnapshot = { phase: 'signed-out' } as const;
export function WatchSyncManager() {
  const { verified } = useAuth();
  useEffect(() => {
    setWatchSyncAuthenticated(verified);
    if (!verified) return;
    void syncWatchNow();
    const timer = setInterval(() => { void pollWatchSync().catch(() => {}); }, 30_000);
    const foreground = () => { if (!document.hidden) void syncWatchNow(); };
    const hide = () => { if (document.hidden) void syncWatchNow(true); };
    const leave = () => { void syncWatchNow(true); };
    window.addEventListener('online', foreground);
    window.addEventListener('focus', foreground);
    window.addEventListener('pagehide', leave);
    document.addEventListener('visibilitychange', foreground);
    document.addEventListener('visibilitychange', hide);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', foreground);
      window.removeEventListener('focus', foreground);
      window.removeEventListener('pagehide', leave);
      document.removeEventListener('visibilitychange', foreground);
      document.removeEventListener('visibilitychange', hide);
      setWatchSyncAuthenticated(false);
    };
  }, [verified]);
  return null;
}
export function WatchSyncIndicator() {
  const status = useSyncExternalStore(subscribeWatchSync, getWatchSyncStatus, () => serverSnapshot);
  const labels = {
    'signed-out': '登录后可同步观看进度',
    checking: '正在检查云端进度…',
    unconfigured: '观看进度保存在本机，云同步尚未开启',
    syncing: '正在同步观看进度…',
    synced: '最近同步成功',
    offline: '暂未同步，进度已保存在本机，联网后会重试',
  };
  return <div className="mb-3 flex items-center justify-between gap-2 text-xs text-faint" role="status">
    <span>{labels[status.phase]}{status.phase === 'synced' && status.lastSyncedAt ? ' · ' + new Date(status.lastSyncedAt).toLocaleTimeString() : ''}</span>
    {status.phase !== 'signed-out' && status.phase !== 'unconfigured' &&
      <button className="btn-ghost btn-sm shrink-0" disabled={status.phase === 'syncing' || status.phase === 'checking'}
        onClick={() => void syncWatchNow()}>立即同步</button>}
  </div>;
}
