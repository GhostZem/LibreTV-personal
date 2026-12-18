import type { DoubanItem } from './types';

const STORAGE_KEY = 'libretv-recommendations-v1';
const MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 24;
type Entry = { at: number; data: unknown };
export type RecommendationResult<T> = T & { notice?: string; snapshot?: boolean };

function entries(): Record<string, Entry> {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return Object.fromEntries(Object.entries(raw).filter(([, value]) => {
      const entry = value as Entry;
      return entry && Number.isFinite(entry.at) && entry.at <= Date.now() &&
        Date.now() - entry.at < MAX_AGE;
    })) as Record<string, Entry>;
  } catch { return {}; }
}

export function rememberRecommendations(key: string, data: unknown): void {
  try {
    const all = entries();
    all[key] = { at: Date.now(), data };
    const bounded = Object.fromEntries(Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_ENTRIES));
    const json = JSON.stringify(bounded);
    if (json.length <= 256_000) localStorage.setItem(STORAGE_KEY, json);
  } catch { /* 存储不可用不影响在线推荐 */ }
}

export function cachedRecommendations<T>(key: string, valid: (data: unknown) => data is T): Entry & { data: T } | undefined {
  const entry = entries()[key];
  return entry && valid(entry.data) ? { ...entry, data: entry.data } : undefined;
}

export function validItems(value: unknown): value is { items: DoubanItem[] } {
  const items = (value as { items?: unknown } | null)?.items;
  return Array.isArray(items) && items.length > 0 && items.length <= 100 &&
    items.every(item => item && typeof item.id === 'string' && typeof item.title === 'string' &&
      typeof item.cover === 'string');
}

export function canRetryRecommendation(error: unknown): boolean {
  if (error instanceof Error && error.name === 'AbortError') return false;
  const status = (error as { status?: number } | null)?.status;
  // 503 在本站 API 表示未设置密码，交给登录流程处理。
  return status !== 503 && (status == null || status === 0 || status === 408 ||
    status === 429 || status >= 500);
}

export async function loadRecommendations<T extends object>(options: {
  key: string;
  load: (signal: AbortSignal) => Promise<T>;
  valid: (value: unknown) => value is T;
  signal: AbortSignal;
  fallback?: { label: string; load: (signal: AbortSignal) => Promise<T> };
}): Promise<RecommendationResult<T>> {
  const fetchOnce = async (load: (signal: AbortSignal) => Promise<T>) => {
    options.signal.throwIfAborted();
    const controller = new AbortController();
    const abort = () => controller.abort(options.signal.reason);
    options.signal.addEventListener('abort', abort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 10_000);
    try {
      const data = await load(controller.signal);
      options.signal.throwIfAborted();
      if (!options.valid(data)) throw new Error('推荐列表为空或格式不正确');
      return data;
    } catch (error) {
      if (timedOut && !options.signal.aborted) throw new Error('推荐请求超时');
      throw error;
    } finally {
      clearTimeout(timer);
      options.signal.removeEventListener('abort', abort);
    }
  };
  let failure: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const data = await fetchOnce(options.load);
      rememberRecommendations(options.key, data);
      return data;
    } catch (error) {
      options.signal.throwIfAborted();
      if (!canRetryRecommendation(error)) throw error;
      failure = error;
    }
  }
  if (options.fallback) {
    try {
      const data = await fetchOnce(options.fallback.load);
      const result = { ...data, snapshot: true, notice: '当前来源暂不可用，显示备用推荐：' + options.fallback.label };
      rememberRecommendations(options.key, result);
      return result;
    } catch (error) {
      options.signal.throwIfAborted();
      if (!canRetryRecommendation(error)) throw error;
      failure = error;
    }
  }
  const cached = cachedRecommendations(options.key, options.valid);
  if (cached) return { ...cached.data, snapshot: true,
    notice: '推荐暂时无法更新，显示本机 ' + new Date(cached.at).toLocaleDateString() + ' 保存的内容' };
  throw failure;
}
