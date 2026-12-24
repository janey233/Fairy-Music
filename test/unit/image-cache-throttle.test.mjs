import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createThrottledSender } = require('../../main/ipc-throttle');
const { normalizeThumbSize, buildThumbItem, setNativeImageLoaderForTest } = require('../../main/stream-server');

function makeFakeTimers() {
  let t = 0;
  let seq = 1;
  const timers = new Map();
  return {
    now: () => t,
    setTimer(fn, ms) { const id = seq++; timers.set(id, { at: t + ms, fn }); return id; },
    clearTimer(id) { timers.delete(id); },
    advance(ms) {
      const target = t + ms;
      for (let guard = 0; guard < 5000; guard++) {
        let nextId = null;
        let nextAt = Infinity;
        for (const [id, rec] of timers) {
          if (rec.at <= target && rec.at < nextAt) { nextAt = rec.at; nextId = id; }
        }
        if (nextId === null) break;
        const rec = timers.get(nextId);
        timers.delete(nextId);
        t = rec.at;
        rec.fn();
      }
      t = target;
    },
  };
}

test('throttled sender 支持函数型 intervalMs：隐藏时放宽到 500ms，恢复可见后收紧到 40ms', () => {
  const clock = makeFakeTimers();
  const sent = [];
  let hidden = false;
  const s = createThrottledSender({
    intervalMs: () => (hidden ? 500 : 40),
    canSend: () => !hidden,
    send: (v) => sent.push([clock.now(), v]),
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  s.push(1); // t=0 首包立即发
  s.push(2);
  clock.advance(39);
  assert.equal(sent.length, 1);
  clock.advance(1);
  assert.deepEqual(sent[sent.length - 1], [40, 2]);

  hidden = true;
  s.push(3); // 隐藏期间不启动定时器，仅留最新 pending
  clock.advance(2000);
  assert.equal(sent.length, 2);
  assert.equal(s.getStats().pending, true);

  hidden = false;
  s.flush();
  assert.deepEqual(sent[sent.length - 1], [2040, 3]);

  s.push(4);
  clock.advance(39);
  assert.equal(sent.length, 3);
  clock.advance(1);
  assert.deepEqual(sent[sent.length - 1], [2080, 4]);
  s.dispose();
});

test('缩略图尺寸分桶与 nativeImage 缩放：只在足够大时生成 JPEG，小图回退 null', () => {
  assert.equal(normalizeThumbSize(undefined), 0);
  assert.equal(normalizeThumbSize(''), 0);
  assert.equal(normalizeThumbSize('abc'), 0);
  assert.equal(normalizeThumbSize('8'), 0);
  assert.equal(normalizeThumbSize('100'), 112);
  assert.equal(normalizeThumbSize('112'), 112);
  assert.equal(normalizeThumbSize('113'), 128);
  assert.equal(normalizeThumbSize('240'), 240);
  assert.equal(normalizeThumbSize('512'), 0); // >=512 不放大缩略图

  let resizedWith = null;
  const fakeNI = {
    createFromBuffer(buf) {
      const big = buf.length > 500;
      return {
        isEmpty: () => false,
        getSize: () => (big ? { width: 600, height: 600 } : { width: 96, height: 96 }),
        resize(opts) {
          resizedWith = opts;
          return { toJPEG: (q) => Buffer.alloc(120, q) };
        },
      };
    },
  };
  setNativeImageLoaderForTest(() => fakeNI);
  try {
    const small = buildThumbItem({ buf: Buffer.alloc(100) }, 112);
    assert.equal(small, null); // 原图 96px < 112px，不二次缩放
    const large = buildThumbItem({ buf: Buffer.alloc(1000) }, 112);
    assert.ok(large && large.type === 'image/jpeg' && large.buf.length === 120);
    assert.deepEqual(resizedWith, { width: 112, height: 112, quality: 'good' });
    setNativeImageLoaderForTest(null);
    // 默认（Node 非 Electron 环境）安全回退 null
    assert.equal(buildThumbItem({ buf: Buffer.alloc(1000) }, 112), null);
  } finally {
    setNativeImageLoaderForTest(null);
  }
});
