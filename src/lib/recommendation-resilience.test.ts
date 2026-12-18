import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { cachedRecommendations, loadRecommendations, rememberRecommendations, validItems } from './recommendation-resilience';
import { ApiError } from './client-api';

const data = { items: [{ id: '1', title: '电影', cover: 'https://example.com/cover.jpg' }] };
let storage: Map<string, string>;
beforeEach(() => {
  storage = new Map();
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); } });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
const options = (load: (s: AbortSignal) => Promise<typeof data>) =>
  ({ key: 'movie:热门', load, signal: new AbortController().signal, valid: validItems });

describe('推荐故障恢复', () => {
  it('瞬时失败只重试一次，成功结果按分类保存', async () => {
    const load = vi.fn().mockRejectedValueOnce(new ApiError('上游失败', 502)).mockResolvedValueOnce(data);
    expect(await loadRecommendations(options(load))).toEqual(data);
    expect(load).toHaveBeenCalledTimes(2);
    expect(cachedRecommendations('movie:热门', validItems)?.data).toEqual(data);
    expect(cachedRecommendations('tv:热门', validItems)).toBeUndefined();
  });
  it('原来源失败后显示明确标注的备用列表，不无限重试', async () => {
    const load = vi.fn().mockRejectedValue(new ApiError('上游失败', 502));
    const fallback = vi.fn().mockResolvedValue(data);
    const result = await loadRecommendations({ ...options(load), fallback: { label: '电影周榜', load: fallback } });
    expect(result.snapshot).toBe(true);
    expect(result.notice).toContain('电影周榜');
    expect(load).toHaveBeenCalledTimes(2);
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(cachedRecommendations('movie:热门', validItems)?.data.items).toEqual(data.items);
  });
  it('两条线路均失败时用本机历史内容，提示旧数据', async () => {
    rememberRecommendations('movie:热门', data);
    const fail = vi.fn().mockRejectedValue(new Error('断网'));
    const result = await loadRecommendations({ ...options(fail), fallback: { label: '备用', load: fail } });
    expect(result.items).toEqual(data.items);
    expect(result.notice).toContain('本机');
    expect(result.snapshot).toBe(true);
    expect(fail).toHaveBeenCalledTimes(3);
  });
  it('过期、损坏、空列表不当成正常推荐', () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-01'));
    rememberRecommendations('movie:热门', data);
    vi.setSystemTime(new Date('2026-12-09'));
    expect(cachedRecommendations('movie:热门', validItems)).toBeUndefined();
    storage.set('libretv-recommendations-v1', '{bad');
    expect(cachedRecommendations('movie:热门', validItems)).toBeUndefined();
    expect(validItems({ items: [] })).toBe(false);
  });
  it.each([401, 403, 503])('认证/配置错误 %s 不重试、不换源或读旧内容', async status => {
    rememberRecommendations('movie:热门', data);
    const error = new ApiError('登录或配置问题', status);
    const fail = vi.fn().mockRejectedValue(error);
    const fallback = vi.fn().mockResolvedValue(data);
    await expect(loadRecommendations({ ...options(fail), fallback: { label: '备用', load: fallback } })).rejects.toBe(error);
    expect(fail).toHaveBeenCalledTimes(1); expect(fallback).not.toHaveBeenCalled();
  });
  it('页面切换取消请求后不再请求备用来源', async () => {
    const controller = new AbortController();
    const fallback = vi.fn().mockResolvedValue(data);
    const load = vi.fn().mockImplementation(async () => { controller.abort(); throw new DOMException('取消', 'AbortError'); });
    await expect(loadRecommendations({ ...options(load), signal: controller.signal,
      fallback: { label: '备用', load: fallback } })).rejects.toMatchObject({ name: 'AbortError' });
    expect(load).toHaveBeenCalledTimes(1); expect(fallback).not.toHaveBeenCalled();
  });
  it('请求超时有界，之后可以恢复历史推荐', async () => {
    vi.useFakeTimers();
    rememberRecommendations('movie:热门', data);
    const load = vi.fn((signal: AbortSignal) => new Promise<typeof data>((_, reject) =>
      signal.addEventListener('abort', () => reject(new DOMException('超时', 'AbortError')), { once: true })));
    const pending = loadRecommendations(options(load));
    await vi.advanceTimersByTimeAsync(20_001);
    expect((await pending).notice).toContain('本机');
    expect(load).toHaveBeenCalledTimes(2);
  });
  it('本机保存数量和体积有上限', () => {
    for (let i = 0; i < 40; i++) rememberRecommendations('list:' + i, data);
    expect(Object.keys(JSON.parse(storage.get('libretv-recommendations-v1')!))).toHaveLength(24);
  });
});
