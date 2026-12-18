'use client';

import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import Link from 'next/link';
import { db, setFavorite } from '@/lib/db';
import { watchKey, type WatchHistory } from '@/lib/watch-sync-model';
import { syncWatchNow } from '@/lib/watch-sync-client';
import { buildWatchUrl } from '@/lib/utils';
import { useAppStore } from '@/lib/store';
import { useAuth } from './auth';
import { useToast } from './toast';
import { Drawer } from './drawer';
import { SmartImage } from './smart-image';
import { WatchSyncIndicator } from './watch-sync';
import { EmptyState, LoadingState } from './states';
import { Icon } from './icon';

type FavoriteTarget = Pick<WatchHistory, 'sourceKey' | 'sourceUrl' | 'sourceDetail' | 'vodId' | 'title' | 'pic'> & { totalEpisodes?: number };
function favoriteHistory(video: FavoriteTarget): WatchHistory {
  return { ...video, id: video.sourceKey + '_' + video.vodId, title: video.title.slice(0, 300),
    totalEpisodes: video.totalEpisodes || 0, episodeIndex: 0, playbackPosition: 0, duration: 0, timestamp: Date.now() };
}
export function FavoriteButton({ video, compact = false }: { video: FavoriteTarget; compact?: boolean }) {
  const { verified, openLogin } = useAuth();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const key = watchKey(video);
  const favorite = useLiveQuery(() => db.favorites.get(key), [key]);
  const selected = !!favorite;
  return <button type="button" className={'btn-ghost btn-sm ' + (selected ? 'text-accent' : '')}
    aria-pressed={selected} aria-label={selected ? '取消收藏' : '收藏影片'} disabled={busy}
    onClick={async () => {
      if (!verified) { openLogin(); return; }
      setBusy(true);
      try {
        await setFavorite(favoriteHistory(video), !selected);
        toast(selected ? '已取消收藏' : '已收藏', 'success');
        void syncWatchNow(true);
      } catch (error) { toast(error instanceof Error ? error.message : '收藏操作失败', 'error'); }
      finally { setBusy(false); }
    }}>
    <Icon name="star" className={'w-4 h-4 ' + (selected ? 'fill-current' : '')} />
    <span className={compact ? 'hidden sm:inline' : ''}>{selected ? '已收藏' : '收藏'}</span>
  </button>;
}
export function FavoritesPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [search, setSearch] = useState('');
  const mode = useAppStore(s => s.imageProxyMode);
  const proxy = useAppStore(s => s.customImageProxy);
  const data = useLiveQuery(async () => ({ favorites: await db.favorites.orderBy('timestamp').reverse().toArray(),
    history: await db.history.toArray() }), [open]);
  useEffect(() => { if (open) void syncWatchNow(); else setSearch(''); }, [open]);
  const favorites = useMemo(() => data?.favorites.filter(item => item.title.toLowerCase().includes(search.trim().toLowerCase())), [data, search]);
  return <Drawer open={open} onClose={onClose} title="我的收藏" width="max-w-lg">
    <WatchSyncIndicator />
    <div className="flex items-center gap-2 mb-3">
      <input className="input flex-1 min-w-0" aria-label="搜索收藏" placeholder="搜索收藏的影片…" value={search} onChange={event => setSearch(event.target.value)} />
      <span className="text-xs text-faint shrink-0">{data?.favorites.length || 0}/100</span>
    </div>
    {!data ? <LoadingState /> : !data.favorites.length ?
      <EmptyState variant="plain" title="还没有收藏影片" description="搜索影片后，在详情页点“收藏”即可加入。" /> :
      !favorites?.length ? <EmptyState variant="plain" title="没有匹配的收藏" /> :
      <ul className="space-y-2">{favorites.map(item => {
        const history = data.history.find(entry => watchKey(entry) === item.key);
        const href = buildWatchUrl({ sourceKey: history?.sourceKey || item.sourceKey, vodId: item.vodId,
          sourceUrl: item.sourceUrl, detail: item.sourceDetail, index: history?.episodeIndex || 0, title: item.title });
        return <li key={item.key} className="flex gap-2 items-center bg-card rounded-lg p-3">
          <Link href={href} onClick={onClose} className="flex gap-3 items-center min-w-0 flex-1 hover:text-accent">
            {item.pic && <SmartImage url={item.pic} mode={mode} customProxy={proxy} alt="" className="w-10 h-14 object-cover rounded bg-chip" />}
            <span className="truncate text-sm">{item.title}</span>
          </Link>
          <FavoriteButton video={item} compact />
        </li>;
      })}</ul>}
  </Drawer>;
}
