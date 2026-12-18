/** 跨设备同步的纯数据协议。不含密码、登录 Cookie 或视频文件。 */
export interface WatchHistory {
  id: string;
  sourceKey: string;
  sourceUrl?: string;
  sourceDetail?: string;
  vodId: string;
  title: string;
  pic?: string;
  episodeIndex: number;
  totalEpisodes: number;
  playbackPosition: number;
  duration: number;
  timestamp: number;
  completed?: boolean;
}
export interface WatchStamp { changedAt: number; changeId: string }
export interface WatchRecord extends WatchStamp {
  key: string;
  kind?: 'favorite';
  history?: WatchHistory;
  deleted?: boolean;
}
export interface WatchState {
  revision: number;
  cleared: WatchStamp;
  floor: WatchStamp;
  favoriteFloor: WatchStamp;
  records: WatchRecord[];
}
export interface WatchChanges { records: WatchRecord[]; clear?: WatchStamp }
export interface WatchResponse { enabled: boolean; serverNow: number; state?: WatchState }
export const SYNC_BATCH_SIZE = 20;
export const SYNC_MAX_RECORDS = 400;
export const MAX_FAVORITES = 100;
export const SYNC_MAX_HISTORY = 100;
export const ZERO_STAMP: WatchStamp = { changedAt: 0, changeId: '' };
export function emptyWatchState(): WatchState {
  return { revision: 0, cleared: { ...ZERO_STAMP }, floor: { ...ZERO_STAMP }, favoriteFloor: { ...ZERO_STAMP }, records: [] };
}
export function compareWatchStamp(a: WatchStamp, b: WatchStamp): number {
  return a.changedAt - b.changedAt || (a.changeId > b.changeId ? 1 : a.changeId < b.changeId ? -1 : 0);
}
export function watchKey(history: Pick<WatchHistory, 'sourceKey' | 'sourceUrl' | 'vodId'>): string {
  const source = history.sourceUrl?.trim().replace(/[?#]+$/, '').replace(/\/+$/, '') || history.sourceKey;
  return JSON.stringify([source, history.vodId]);
}
function text(value: unknown, max: number, allowEmpty = false): value is string {
  return typeof value === 'string' && value.length <= max && (allowEmpty || value.length > 0);
}
function number(value: unknown, max = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max;
}
function url(value: unknown): value is string {
  if (!text(value, 2048)) return false;
  try { const parsed = new URL(value); return /^https?:$/.test(parsed.protocol) && !parsed.username && !parsed.password; }
  catch { return false; }
}
export function validWatchHistory(value: unknown): value is WatchHistory {
  if (!value || typeof value !== 'object') return false;
  const h = value as WatchHistory;
  return text(h.id, 1024) && text(h.sourceKey, 200) && text(h.vodId, 512) &&
    h.id === h.sourceKey + '_' + h.vodId && text(h.title, 300) &&
    (h.sourceUrl === undefined || url(h.sourceUrl)) && (h.sourceDetail === undefined || url(h.sourceDetail)) &&
    (h.pic === undefined || url(h.pic)) && Number.isInteger(h.episodeIndex) && number(h.episodeIndex, 100_000) &&
    Number.isInteger(h.totalEpisodes) && number(h.totalEpisodes, 100_000) &&
    number(h.playbackPosition, 31_536_000) && number(h.duration, 31_536_000) && number(h.timestamp) &&
    (h.completed === undefined || typeof h.completed === 'boolean');
}
export function cleanWatchHistory(h: WatchHistory): WatchHistory {
  return { id: h.id, sourceKey: h.sourceKey, sourceUrl: h.sourceUrl, sourceDetail: h.sourceDetail,
    vodId: h.vodId, title: h.title, pic: h.pic, episodeIndex: h.episodeIndex, totalEpisodes: h.totalEpisodes,
    playbackPosition: h.playbackPosition, duration: h.duration, timestamp: h.timestamp, completed: h.completed };
}
export function validWatchStamp(value: unknown): value is WatchStamp {
  const s = value as WatchStamp | null;
  return !!s && number(s.changedAt) && text(s.changeId, 100, true);
}
export function parseWatchChanges(value: unknown, now = Date.now()): WatchChanges {
  const input = value as WatchChanges | null;
  if (!input || !Array.isArray(input.records) || input.records.length > SYNC_BATCH_SIZE)
    throw new Error('同步数据格式不正确');
  const stamp = (s: unknown): s is WatchStamp => validWatchStamp(s) && s.changedAt > 0 &&
    s.changedAt <= now + 300_000 && s.changeId.length > 0;
  if (input.clear !== undefined && !stamp(input.clear)) throw new Error('清空记录时间不正确，请检查设备时间');
  const records = input.records.map(raw => {
    if (!raw || !stamp(raw) || !text(raw.key, 3500)) throw new Error('观看记录时间或标识不正确');
    if (raw.kind !== undefined && raw.kind !== 'favorite') throw new Error('记录类型不正确');
    if (raw.key.startsWith('favorite:') !== (raw.kind === 'favorite')) throw new Error('记录类型与标识不匹配');
    const kind = raw.kind;
    if (raw.deleted === true) return { key: raw.key, kind, changedAt: raw.changedAt, changeId: raw.changeId, deleted: true };
    if (raw.deleted !== undefined && raw.deleted !== false) throw new Error('删除标记不正确');
    if (!validWatchHistory(raw.history) || (raw.kind === 'favorite' ? 'favorite:' : '') + watchKey(raw.history) !== raw.key) throw new Error('观看记录内容不正确');
    return { key: raw.key, kind, changedAt: raw.changedAt, changeId: raw.changeId, history: cleanWatchHistory(raw.history) };
  });
  return { records, clear: input.clear ? { changedAt: input.clear.changedAt, changeId: input.clear.changeId } : undefined };
}
export function validWatchState(value: unknown): value is WatchState {
  const s = value as WatchState | null;
  if (!s || !Number.isSafeInteger(s.revision) || s.revision < 0 || !validWatchStamp(s.cleared) ||
    !validWatchStamp(s.floor) || !validWatchStamp(s.favoriteFloor) || !Array.isArray(s.records) || s.records.length > SYNC_MAX_RECORDS) return false;
  try {
    for (let i = 0; i < s.records.length; i += SYNC_BATCH_SIZE)
      parseWatchChanges({ records: s.records.slice(i, i + SYNC_BATCH_SIZE) }, Number.MAX_SAFE_INTEGER - 300_000);
    return new Set(s.records.map(r => r.key)).size === s.records.length;
  } catch { return false; }
}
/** 最新操作获胜，允许主动倒回；删除和清空保留屏障，离线旧记录不会复活。 */
export function mergeWatchChanges(state: WatchState, changes: WatchChanges): WatchState {
  const cleared = changes.clear && compareWatchStamp(changes.clear, state.cleared) > 0 ? changes.clear : state.cleared;
  const map = new Map(state.records.filter(r => r.kind === 'favorite' || compareWatchStamp(r, cleared) > 0).map(r => [r.key, r]));
  for (const record of changes.records) {
    const floor = record.kind === 'favorite' ? state.favoriteFloor : state.floor;
    if ((record.kind !== 'favorite' && compareWatchStamp(record, cleared) <= 0) || compareWatchStamp(record, floor) <= 0) continue;
    const previous = map.get(record.key);
    if (!previous || compareWatchStamp(record, previous) > 0) map.set(record.key, record);
  }
  const compact = (favorites: boolean, previousFloor: WatchStamp) => {
    let live = 0;
    let floor = previousFloor;
    const kept: WatchRecord[] = [];
    for (const record of [...map.values()].filter(r => (r.kind === 'favorite') === favorites)
      .sort((a, b) => compareWatchStamp(b, a))) {
      if (kept.length < 200 && (record.deleted || live < (favorites ? MAX_FAVORITES : SYNC_MAX_HISTORY))) {
        kept.push(record);
        if (!record.deleted) live++;
      } else if (compareWatchStamp(record, floor) > 0) floor = record;
    }
    return { kept, floor: { changedAt: floor.changedAt, changeId: floor.changeId } };
  };
  const history = compact(false, state.floor);
  const favorites = compact(true, state.favoriteFloor);
  return { revision: state.revision + 1,
    cleared: { changedAt: cleared.changedAt, changeId: cleared.changeId },
    floor: history.floor, favoriteFloor: favorites.floor, records: [...history.kept, ...favorites.kept] };
}
