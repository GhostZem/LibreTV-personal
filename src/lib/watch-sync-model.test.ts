import { describe, it, expect } from 'vitest';
import { cleanWatchHistory, emptyWatchState, mergeWatchChanges, parseWatchChanges, validWatchState, watchKey, type WatchHistory, type WatchRecord } from './watch-sync-model';

const history = (id = '1'): WatchHistory => ({ id: 'env_0_' + id, sourceKey: 'env_0', sourceUrl: 'https://source.example/api',
  vodId: id, title: '测试影片', episodeIndex: 0, totalEpisodes: 12, playbackPosition: 600, duration: 3600, timestamp: 1000 });
const record = (time: number, id = '1', position = 600): WatchRecord => {
  const h = { ...history(id), playbackPosition: position, timestamp: time };
  return { key: watchKey(h), changedAt: time, changeId: 'operation-' + time, history: h };
};
describe('观看进度合并协议', () => {
  it('手机、电脑乱序上传同一影片时保留最新操作，而非最大播放秒数', () => {
    let state = mergeWatchChanges(emptyWatchState(), { records: [record(1000, '1', 1600)] });
    state = mergeWatchChanges(state, { records: [record(3000, '1', 900)] });
    state = mergeWatchChanges(state, { records: [record(2000, '1', 2000)] });
    expect(state.records[0].history?.playbackPosition).toBe(900);
  });
  it('不同影片不会因整份快照上传而互相覆盖', () => {
    let state = mergeWatchChanges(emptyWatchState(), { records: [record(1000, '1')] });
    state = mergeWatchChanges(state, { records: [record(1100, '2')] });
    expect(state.records).toHaveLength(2);
  });
  it('同一 API 在不同设备使用不同 key 也能识别同一影片', () => {
    expect(watchKey(history())).toBe(watchKey({ ...history(), sourceKey: 'custom_9' }));
    expect(watchKey(history())).not.toBe(watchKey({ ...history(), sourceUrl: 'https://other.example/api' }));
  });
  it('删除记录后，离线旧进度不能复活；主动重新观看可以新增', () => {
    const original = record(1000);
    let state = mergeWatchChanges(emptyWatchState(), { records: [original] });
    state = mergeWatchChanges(state, { records: [{ key: original.key, changedAt: 2000, changeId: 'delete', deleted: true }] });
    state = mergeWatchChanges(state, { records: [original] });
    expect(state.records[0].deleted).toBe(true);
    state = mergeWatchChanges(state, { records: [record(3000)] });
    expect(state.records[0].deleted).toBeUndefined();
  });
  it('清空全部对旧设备重传仍有效，同时保留之后的新观看记录', () => {
    let state = mergeWatchChanges(emptyWatchState(), { records: [record(1000), record(3000, '2')] });
    state = mergeWatchChanges(state, { records: [], clear: { changedAt: 2000, changeId: 'clear' } });
    state = mergeWatchChanges(state, { records: [record(1000)] });
    expect(state.records.map(r => r.history?.vodId)).toEqual(['2']);
  });
  it('相同操作幂等；毫秒相同时按操作标识确定顺序', () => {
    const a = record(1000); const b = { ...a, changeId: 'z', history: { ...history(), playbackPosition: 20 } };
    const ab = mergeWatchChanges(mergeWatchChanges(emptyWatchState(), { records: [a] }), { records: [b] });
    const ba = mergeWatchChanges(mergeWatchChanges(emptyWatchState(), { records: [b] }), { records: [a] });
    expect(ab.records).toEqual(ba.records);
    expect(mergeWatchChanges(ab, { records: [b] }).records).toEqual(ab.records);
  });
  it('只保留最近 100 部；淘汰屏障阻止旧数据重新塞满列表', () => {
    let state = emptyWatchState();
    for (let i = 1; i <= 130; i++) state = mergeWatchChanges(state, { records: [record(i * 1000, String(i))] });
    expect(state.records).toHaveLength(100);
    state = mergeWatchChanges(state, { records: [record(1000)] });
    expect(state.records).toHaveLength(100);
    expect(state.records.find(r => r.history?.vodId === '1')).toBeUndefined();
    expect(validWatchState(state)).toBe(true);
  });
  it('墓碑被压缩后，仍通过屏障拒绝更老的记录', () => {
    let state = emptyWatchState();
    for (let i = 1; i <= 220; i++) state = mergeWatchChanges(state, { records: [
      { key: watchKey(history(String(i))), changedAt: i * 1000, changeId: 'del-' + i, deleted: true }] });
    expect(state.records).toHaveLength(200);
    state = mergeWatchChanges(state, { records: [record(1)] });
    expect(state.records.every(r => r.deleted)).toBe(true);
  });
  it('进入下一集和看完本集都保留明确的集数与完成状态', () => {
    const completed = { ...record(1000), history: { ...history(), episodeIndex: 2, completed: true, playbackPosition: 0 } };
    const parsed = parseWatchChanges({ records: [completed] });
    expect(parsed.records[0].history).toMatchObject({ episodeIndex: 2, completed: true, playbackPosition: 0 });
  });
  it('拒绝伪造 key、未来时间、过量批次和非法数值', () => {
    expect(() => parseWatchChanges({ records: [{ ...record(1000), key: 'wrong' }] })).toThrow();
    expect(() => parseWatchChanges({ records: [record(400_000)] }, 1000)).toThrow();
    expect(() => parseWatchChanges({ records: Array(21).fill(record(1000)) })).toThrow();
    expect(() => parseWatchChanges({ records: [{ ...record(1000), history: { ...history(), playbackPosition: -1 } }] })).toThrow();
    expect(() => parseWatchChanges({ records: [{ ...record(1000), history: { ...history(), duration: Infinity } }] })).toThrow();
  });
  it('传输内容使用白名单，额外密码字段不会入库', () => {
    const dirty = { ...history(), password: 'must-not-sync', cookies: 'must-not-sync' };
    expect(JSON.stringify(cleanWatchHistory(dirty))).not.toContain('must-not-sync');
    expect(JSON.stringify(parseWatchChanges({ records: [{ ...record(1000), history: dirty, token: 'must-not-sync' }] }))).not.toContain('must-not-sync');
  });
});
