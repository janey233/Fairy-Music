import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { normalizePlaybackSession, normalizeSettings, DEFAULTS } = require('../../main/store.js');

function makeSong(i) {
  return { uid: `local:f${i}`, id: `f${i}`, title: `歌曲${i}`, artist: '歌手', platform: 'local', local: true, filePath: `D:\\Music\\song${i}.flac`, duration: 240 };
}

test('normalizePlaybackSession：保留完整队列、当前索引、精确进度与本地 filePath', () => {
  const q = [makeSong(0), makeSong(1), makeSong(2)];
  const out = normalizePlaybackSession({ queue: q, queueIndex: 1, position: 73.4567, duration: 240, repeat: 'all', shuffle: true, savedAt: 1700000000000 });
  assert.ok(out && !out.cleared);
  assert.equal(out.queue.length, 3);
  assert.equal(out.queue[0].filePath, 'D:\\Music\\song0.flac');
  assert.equal(out.queueIndex, 1);
  assert.equal(out.position, 73.457);
  assert.equal(out.repeat, 'all');
  assert.equal(out.shuffle, true);
  assert.equal(out.savedAt, 1700000000000);
});

test('normalizePlaybackSession：片尾最后 2 秒归零防卡尾、索引越界收敛、非原始字段剥离', () => {
  const s = { ...makeSong(5), nested: { huge: 'x'.repeat(9999) }, fn: () => 1, badNum: NaN };
  const out = normalizePlaybackSession({ queue: [s], queueIndex: 99, position: 239.2, duration: 240 });
  assert.equal(out.queueIndex, 0);
  assert.equal(out.position, 0);
  assert.equal(out.queue[0].nested, undefined);
  assert.equal(out.queue[0].fn, undefined);
  assert.equal(out.queue[0].badNum, undefined);
  const neg = normalizePlaybackSession({ queue: [makeSong(1)], queueIndex: -5, position: -10, duration: 200 });
  assert.equal(neg.queueIndex, 0);
  assert.equal(neg.position, 0);
});

test('normalizePlaybackSession：空队列标记 cleared 不复活旧歌、非法输入返回 null、队列超 600 保留当前歌曲窗口', () => {
  assert.equal(normalizePlaybackSession(null), null);
  assert.equal(normalizePlaybackSession('bad'), null);
  const empty = normalizePlaybackSession({ queue: [] });
  assert.equal(empty.cleared, true);
  assert.equal(empty.queue.length, 0);
  const bigQ = Array.from({ length: 1000 }, (_, i) => makeSong(i));
  const win = normalizePlaybackSession({ queue: bigQ, queueIndex: 800, position: 10, duration: 240 });
  assert.equal(win.queue.length, 600);
  assert.equal(win.queue[win.queueIndex].uid, 'local:f800');
});

test('桌面歌词开关持久化契约：默认关闭，仅布尔 true 开启（重启恢复只看这个值）', () => {
  assert.equal(DEFAULTS.settings.desktopLyric, false);
  assert.equal(normalizeSettings({}, DEFAULTS.settings).desktopLyric, false);
  assert.equal(normalizeSettings({ desktopLyric: 'true' }, DEFAULTS.settings).desktopLyric, false);
  assert.equal(normalizeSettings({ desktopLyric: 1 }, DEFAULTS.settings).desktopLyric, false);
  assert.equal(normalizeSettings({ desktopLyric: true }, DEFAULTS.settings).desktopLyric, true);
});
