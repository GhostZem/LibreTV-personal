import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { parseWatchChanges } from '@/lib/watch-sync-model';
import { readWatchState, watchSyncConfigured, writeWatchChanges } from '@/lib/watch-sync-server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store, max-age=0', Vary: 'Cookie' };
const json = (value: unknown, status = 200) => NextResponse.json(value, { status, headers });
export async function GET(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) { guarded.headers.set('Cache-Control', 'private, no-store'); return guarded; }
  if (!watchSyncConfigured()) return json({ enabled: false, serverNow: Date.now() });
  try {
    const { state } = await readWatchState();
    return json({ enabled: true, state, serverNow: Date.now() });
  } catch { return json({ error: '云端进度暂时不可用，本机记录仍然保留' }, 502); }
}
// Render 在容器前终止 TLS，框架看到的地址可能是内部 HTTP 地址。
// 优先使用平台提供的公网地址，不从客户端的转发头中推断可信来源。
function isLocalWrite(req: Request): boolean {
  const site = req.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin') return false;
  const origin = req.headers.get('origin');
  if (origin === null) return true; // 非浏览器客户端仍须提供有效登录凭据和 JSON。
  const external = process.env.RENDER_EXTERNAL_URL;
  if (external) {
    try {
      const url = new URL(external);
      return url.protocol === 'https:' && origin === url.origin;
    } catch { return false; }
  }
  const url = new URL(req.url);
  const host = req.headers.get('host') || url.host;
  return origin === url.protocol + '//' + host;
}

export async function POST(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) { guarded.headers.set('Cache-Control', 'private, no-store'); return guarded; }
  if (!isLocalWrite(req))
    return json({ error: '不允许跨站修改进度' }, 403);
  if (!req.headers.get('content-type')?.toLowerCase().startsWith('application/json'))
    return json({ error: '仅接受 JSON 数据' }, 415);
  if (!watchSyncConfigured()) return json({ enabled: false, serverNow: Date.now() });
  // 按字节流限制大小，不能仅相信客户端 Content-Length。
  let body = '';
  const reader = req.body?.getReader();
  if (!reader) return json({ error: '缺少同步数据' }, 400);
  const decoder = new TextDecoder();
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > 256 * 1024) { await reader.cancel(); return json({ error: '同步数据过大' }, 413); }
    body += decoder.decode(value, { stream: true });
  }
  body += decoder.decode();
  let changes;
  try { changes = parseWatchChanges(JSON.parse(body)); }
  catch (error) { return json({ error: error instanceof Error ? error.message : '同步数据不正确' }, 400); }
  try {
    const state = await writeWatchChanges(changes);
    return json({ enabled: true, state, serverNow: Date.now() });
  } catch { return json({ error: '进度暂未同步，已保留本机记录，稍后会重试' }, 502); }
}
