import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { GET, POST } from './route';
import { SESSION_COOKIE, signSession } from '@/lib/auth';
import { emptyWatchState, watchKey, type WatchHistory } from '@/lib/watch-sync-model';

const history: WatchHistory = { id: 'env_0_1', sourceKey: 'env_0', sourceUrl: 'https://source.example/api',
  vodId: '1', title: '测试', episodeIndex: 0, totalEpisodes: 3, playbackPosition: 50, duration: 1800, timestamp: 1000 };
const changes = () => ({ records: [{ key: watchKey(history), changedAt: 1000, changeId: 'op-1', history }] });
let stored: string | null;
let requests: (string | number)[][];
beforeEach(() => {
  vi.stubEnv('RENDER_EXTERNAL_URL', '');
  vi.stubEnv('PASSWORD', 'only-for-unit-tests');
  vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://unit-test.upstash.io');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'dummy-private-token');
  stored = null; requests = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init: RequestInit) => {
    const args = JSON.parse(String(init.body)) as (string | number)[];
    requests.push(args);
    if (args[0] === 'GET') return Response.json({ result: stored });
    if (args[0] === 'EVAL') {
      if ((stored || '') !== args[4]) return Response.json({ result: 0 });
      stored = String(args[5]); return Response.json({ result: 1 });
    }
    throw new Error('Unexpected command');
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
const req = (body?: unknown, extra: Record<string, string> = {}) => {
  const { token } = signSession();
  return new Request('https://site.example/api/watch-sync', { method: body === undefined ? 'GET' : 'POST',
    headers: { cookie: SESSION_COOKIE + '=' + token, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...extra },
    body: body === undefined ? undefined : JSON.stringify(body) });
};
describe('观看同步 API 与持久化', () => {
  it('未登录不能读取或写入进度，也不会触碰数据库', async () => {
    expect((await GET(new Request('https://site.example/api/watch-sync'))).status).toBe(401);
    expect((await POST(new Request('https://site.example/api/watch-sync', { method: 'POST' }))).status).toBe(401);
    expect(requests).toHaveLength(0);
  });
  it('未配置数据库时明确返回未启用，保留纯本地使用', async () => {
    vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '');
    expect(await (await GET(req())).json()).toMatchObject({ enabled: false });
    expect(requests).toHaveLength(0);
  });
  it('新实例可以读回已经持久化的进度，响应不缓存、不含数据库令牌', async () => {
    const posted = await POST(req(changes()));
    expect(posted.status).toBe(200);
    const read = await GET(req());
    expect(read.headers.get('cache-control')).toContain('no-store');
    const body = await read.text();
    expect(body).not.toContain('dummy-private-token');
    expect(JSON.parse(body).state.records[0].history.playbackPosition).toBe(50);
    expect(JSON.parse(stored!).revision).toBe(1);
  });
  it('两个设备的并发写入通过 CAS 重试合并，两部影片都保留', async () => {
    let intercepted = false;
    const baseFetch = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      const args = JSON.parse(String(init?.body));
      if (args[0] === 'EVAL' && !intercepted) {
        intercepted = true;
        const remote = { ...history, id: 'env_0_2', vodId: '2' };
        stored = JSON.stringify({ ...emptyWatchState(), revision: 1, records: [{
          key: watchKey(remote), changedAt: 2000, changeId: 'other-device', history: remote }] });
      }
      return baseFetch(url, init!);
    });
    expect((await POST(req(changes()))).status).toBe(200);
    expect(JSON.parse(stored!).records).toHaveLength(2);
    expect(requests.filter(args => args[0] === 'EVAL')).toHaveLength(2);
  });
  it('Render 内部地址与 HTTPS 网站不同也能写入和读回', async () => {
    vi.stubEnv('RENDER_EXTERNAL_URL', 'https://tv.example/');
    const received = req(changes(), { origin: 'https://tv.example', 'sec-fetch-site': 'same-origin' });
    const internal = new Request('http://0.0.0.0:8080/api/watch-sync', {
      method: 'POST', headers: received.headers, body: await received.text(),
    });
    expect((await POST(internal)).status).toBe(200);
    expect((await (await GET(req())).json()).state.records[0].history.playbackPosition).toBe(50);
  });
  it('本机开发环境以浏览器实际访问的主机和端口核对来源', async () => {
    expect((await POST(req(changes(), { host: 'localhost:8098', origin: 'https://localhost:8098' }))).status).toBe(200);
    expect((await POST(req(changes(), { host: 'localhost:8098', origin: 'https://localhost:8099' }))).status).toBe(403);
  });
  it('代理环境拒绝伪造转发头、错误协议、同站不同源和跨站请求', async () => {
    vi.stubEnv('RENDER_EXTERNAL_URL', 'https://tv.example');
    for (const origin of ['null', 'https://site.example', 'http://tv.example', 'https://tv.example.evil.test']) {
      expect((await POST(req(changes(), { origin, 'x-forwarded-host': 'site.example' }))).status).toBe(403);
    }
    for (const site of ['same-site', 'cross-site']) {
      expect((await POST(req(changes(), { origin: 'https://tv.example', 'sec-fetch-site': site }))).status).toBe(403);
    }
    expect(requests).toHaveLength(0);
  });
  it('拒绝跨站写入、错误格式和超大请求', async () => {
    expect((await POST(req(changes(), { origin: 'https://evil.example' }))).status).toBe(403);
    expect((await POST(req(changes(), { 'content-type': 'text/plain' }))).status).toBe(415);
    expect((await POST(req({ records: [{ ...changes().records[0], key: 'forged' }] }))).status).toBe(400);
    expect((await POST(req({ records: [], padding: 'x'.repeat(262_145) }))).status).toBe(413);
    expect(requests).toHaveLength(0);
  });
  it('数据库故障返回可重试错误且不会泄露数据库凭据', async () => {
    vi.mocked(fetch).mockRejectedValue(new Error('dummy-private-token'));
    const response = await POST(req(changes()));
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain('dummy-private-token');
  });
  it('拒绝把数据库认证令牌发往任意服务器', async () => {
    vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://attacker.example/');
    expect((await GET(req())).status).toBe(502);
    expect(requests).toHaveLength(0);
  });
  it('受损云端快照不会被当成空数据库覆盖', async () => {
    stored = '{"revision":"broken"}';
    expect((await POST(req(changes()))).status).toBe(502);
    expect(stored).toBe('{"revision":"broken"}');
    expect(requests.filter(args => args[0] === 'EVAL')).toHaveLength(0);
  });
});
