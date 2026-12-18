import { createHash } from 'node:crypto';
import { emptyWatchState, mergeWatchChanges, validWatchState, type WatchChanges, type WatchState } from './watch-sync-model';

export function watchSyncConfigured(): boolean {
  return !!process.env.UPSTASH_REDIS_REST_URL && !!process.env.UPSTASH_REDIS_REST_TOKEN;
}
function config() {
  const endpoint = new URL(process.env.UPSTASH_REDIS_REST_URL || '');
  if (endpoint.protocol !== 'https:' || !endpoint.hostname.endsWith('.upstash.io') ||
      endpoint.username || endpoint.password || endpoint.port || endpoint.search ||
      endpoint.hash || endpoint.pathname !== '/') throw new Error('同步数据库地址无效');
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!token) throw new Error('同步数据库未配置');
  const namespace = process.env.WATCH_SYNC_NAMESPACE || 'personal';
  // 一个站点使用一个独立 key；共享数据库时可设置不同命名空间。
  return { endpoint: endpoint.origin, token, key: 'libretv:watch:v1:' + createHash('sha256').update(namespace).digest('hex') };
}
async function command(args: (string | number)[]): Promise<unknown> {
  const { endpoint, token } = config();
  const response = await fetch(endpoint, { method: 'POST', cache: 'no-store', redirect: 'error',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(args), signal: AbortSignal.timeout(6000) });
  if (!response.ok) throw new Error('同步数据库暂时不可用');
  const data = await response.json() as { result?: unknown; error?: unknown };
  if (data.error) throw new Error('同步数据库请求失败');
  return data.result;
}
export async function readWatchState(): Promise<{ raw: string; state: WatchState }> {
  const value = await command(['GET', config().key]);
  if (value === null) return { raw: '', state: emptyWatchState() };
  if (typeof value !== 'string' || value.length > 4_000_000) throw new Error('同步数据库内容不正确');
  const state: unknown = JSON.parse(value);
  if (!validWatchState(state)) throw new Error('同步数据库内容不正确');
  return { raw: value, state };
}
const CAS = `local old = redis.call('GET', KEYS[1])
if (old or '') ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2])
return 1`;
export async function writeWatchChanges(changes: WatchChanges): Promise<WatchState> {
  // CAS 防止两个设备读到同一旧快照后互相覆盖。冲突时重新读取并合并。
  for (let attempt = 0; attempt < 4; attempt++) {
    const { raw, state } = await readWatchState();
    const merged = mergeWatchChanges(state, changes);
    const saved = await command(['EVAL', CAS, 1, config().key, raw, JSON.stringify(merged)]);
    if (saved === 1) return merged;
  }
  throw new Error('设备同步发生冲突，请稍后重试');
}
