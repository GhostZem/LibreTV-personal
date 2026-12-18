import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_CACHE_SETTINGS, loadCacheSettings, saveCacheSettings } from './video-cache';
let values: Map<string, string>;
beforeEach(() => {
  values = new Map();
  vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); } });
});
afterEach(() => vi.unstubAllGlobals());
it('新设备默认不下载额外视频片段', () => expect(loadCacheSettings().enabled).toBe(false));
it('旧浏览器升级一次关闭预取；以后尊重手动开启', () => {
  values.set('libretv-video-cache-settings', JSON.stringify({ enabled: true, horizonSeconds: 0 }));
  expect(loadCacheSettings()).toEqual(DEFAULT_CACHE_SETTINGS);
  saveCacheSettings({ enabled: true });
  expect(loadCacheSettings().enabled).toBe(true);
});
it('浏览器禁用存储时仍采用关闭预取的默认值', () => {
  vi.stubGlobal('localStorage', { getItem: () => { throw new Error('禁用存储'); } });
  expect(loadCacheSettings().enabled).toBe(false);
});
