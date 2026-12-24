import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  GPU_FALLBACK_TTL_MS,
  GPU_CLEAN_CLEAR_MS,
  shouldUseGpuFallbackAtBoot,
  isGpuCrash,
  buildGpuFallbackRecord,
} = require('../../main/gpu-policy.js');
const { createThrottledSender } = require('../../main/ipc-throttle.js');
const { createByteLru } = require('../../renderer/js/lru-cache.js');
const { createScheduler } = require('../../renderer/js/scheduler.js');

function fakeClock() {
  let t = 100000;
  let seq = 1;
  const timers = new Map();
  return {
    now: () => t,
    setTimeout: (fn, ms) => { const id = seq++; timers.set(id, { at: t + Math.max(0, ms), fn }); return id; },
    clearTimeout: (id) => { timers.delete(id); },
    advance(ms) {
      const target = t + ms;
      let guard = 0;
      while (guard++ < 100000) {
        let nextId = null;
        let nextAt = Infinity;
        for (const [id, tm] of timers) {
          if (tm.at <= target && tm.at < nextAt) { nextAt = tm.at; nextId = id; }
        }
        if (nextId === null) break;
        const tm = timers.get(nextId);
        timers.delete(nextId);
        t = tm.at;
        tm.fn();
      }
      t = target;
    },
    get pendingTimers() { return timers.size; },
  };
}

test('GPU 策略：默认开启硬件加速，超级性能模式与 FAIRY_SUPER_PERF 不关闭 GPU', () => {
  const now = Date.now();
  assert.equal(shouldUseGpuFallbackAtBoot({}, now), false);
  assert.equal(shouldUseGpuFallbackAtBoot({ settings: { superPerf: true } }, now), false);
  assert.equal(shouldUseGpuFallbackAtBoot({ settings: { smartResource: true } }, now), false);
  assert.ok(GPU_FALLBACK_TTL_MS > GPU_CLEAN_CLEAR_MS);
});

test('GPU 策略：仅 GPU 异常崩溃触发降级，clean-exit 与渲染进程退出不触发；记录 30 分钟有效', () => {
  const now = 1700000000000;
  assert.equal(isGpuCrash({ type: 'GPU', reason: 'crashed', exitCode: 1 }), true);
  assert.equal(isGpuCrash({ type: 'GPU', reason: 'clean-exit', exitCode: 0 }), false);
  assert.equal(isGpuCrash({ type: 'Tab', reason: 'crashed', exitCode: 1 }), false);
  assert.equal(isGpuCrash({ reason: 'crashed' }, 'gpu-process-crashed'), true);

  const rec = buildGpuFallbackRecord({ type: 'GPU', reason: 'crashed', exitCode: 3221225477 }, 'crashed', now);
  assert.equal(shouldUseGpuFallbackAtBoot({ gpuFallback: rec }, now + 1000), true);
  assert.equal(shouldUseGpuFallbackAtBoot({ gpuFallback: rec }, now + GPU_FALLBACK_TTL_MS + 1), false);
  assert.equal(shouldUseGpuFallbackAtBoot({ gpuFallback: { active: true, at: now + 60000 } }, now), false, '未来时间异常时不降级');
});

test('IPC 合并节流：可见时前缘立即发送、尾缘合并最新值，20~30fps 窗口不丢最终状态', () => {
  const clk = fakeClock();
  const sent = [];
  const tx = createThrottledSender({
    intervalMs: 40,
    send: (v) => sent.push(v),
    canSend: () => true,
    now: clk.now,
    setTimer: clk.setTimeout,
    clearTimer: clk.clearTimeout,
  });
  tx.push({ pos: 1 });
  tx.push({ pos: 2 });
  tx.push({ pos: 3 });
  assert.deepEqual(sent, [{ pos: 1 }]);
  clk.advance(39);
  assert.deepEqual(sent, [{ pos: 1 }]);
  clk.advance(2);
  assert.deepEqual(sent, [{ pos: 1 }, { pos: 3 }]);
  assert.equal(clk.pendingTimers, 0, '尾缘触发后定时器及时清理');
  tx.dispose();
  tx.push({ pos: 4 });
  clk.advance(100);
  assert.equal(sent.length, 2, 'dispose 后不再发送');
});

test('IPC 合并节流：目标不可见不发送也不空转定时器，只保留最新一份，恢复可见 flush 即达；force 立即发状态跃迁', () => {
  const clk = fakeClock();
  let visible = true;
  const sent = [];
  const tx = createThrottledSender({
    intervalMs: 250,
    send: (v) => sent.push(v),
    canSend: () => visible,
    now: clk.now,
    setTimer: clk.setTimeout,
    clearTimer: clk.clearTimeout,
  });
  tx.push('first');
  assert.deepEqual(sent, ['first']);
  visible = false;
  for (let i = 0; i < 500; i++) tx.push({ progress: i });
  clk.advance(5000);
  assert.deepEqual(sent, ['first'], '不可见期间不推送');
  assert.equal(clk.pendingTimers, 0, '不可见期间不保留空转定时器');
  assert.deepEqual(tx.getStats().pending, true);
  visible = true;
  assert.equal(tx.flush(), true);
  assert.deepEqual(sent, ['first', { progress: 499 }], '恢复可见只补发最新进度');
  assert.equal(tx.flush(), false, '重复 flush 不重复发送');

  tx.push({ done: true }, { force: true });
  assert.deepEqual(sent.at(-1), { done: true });
});

test('字节上限 LRU：按最近使用淘汰最久未访问项，get 会刷新热度，超限大项不挤爆缓存', () => {
  const lru = createByteLru({ maxEntries: 10, maxBytes: 100, sizeOf: (s) => s.length });
  lru.set('a', 'xxxxx'); // 5B
  lru.set('b', 'yyyyy'); // 5B
  lru.set('c', 'zzzzz'); // 5B
  lru.set('d', 'x'.repeat(101)); // 101B > maxBytes 100
  assert.equal(lru.has('d'), false, '超过 maxBytes 的单项拒绝入缓存');
  assert.equal(lru.size, 3);
  assert.equal(lru.bytes, 15);
  lru.get('a'); // b 变成最老
  lru.set('e', 'e'.repeat(95)); // 95B -> 合计 15-5+95=105 > 100 淘汰 b
  assert.equal(lru.has('b'), false);
  assert.equal(lru.has('a'), true, 'get(a) 刷新热度后 a 比 b、c 更晚淘汰');
  assert.equal(lru.has('c'), false, '总字节仍需降到 <=100，故次老的 c 一并淘汰');
  assert.ok(lru.bytes <= 100);
  lru.set('f', 'f'.repeat(104)); // 104B 超限
  assert.equal(lru.has('f'), false);
  assert.ok(lru.has('a'), '拒绝单项超限时不应误删已有缓存');
});

test('字节上限 LRU：条数上限与 trim 生效', () => {
  const lru = createByteLru({ maxEntries: 3, maxBytes: Infinity });
  lru.set(1, { v: 1 });
  lru.set(2, { v: 2 });
  lru.set(3, { v: 3 });
  lru.get(1);
  lru.set(4, { v: 4 });
  assert.equal(lru.size, 3);
  assert.deepEqual(lru.keys(), [3, 1, 4]);
  lru.trim(Infinity, 1);
  assert.deepEqual(lru.keys(), [4]);
  lru.clear();
  assert.equal(lru.size, 0);
  assert.equal(lru.bytes, 0);
});

test('统一调度器：多个周期任务只占用一个定时器，幂等覆盖同 id，后台暂停纯 UI 轮询但可放行指定任务', () => {
  const clk = fakeClock();
  let bg = false;
  const counts = { a: 0, b: 0, net: 0 };
  const s = createScheduler({
    now: clk.now,
    setTimeout: clk.setTimeout,
    clearTimeout: clk.clearTimeout,
    isBackground: () => bg,
  });
  s.register('ui-a', () => { counts.a += 1; }, 200);
  s.register('ui-b', () => { counts.b += 1; }, 500);
  s.register('net-keepalive', () => { counts.net += 1; }, 1000, { runWhenHidden: true });
  assert.equal(clk.pendingTimers, 1, '多个任务合并为一个底层定时器');

  clk.advance(1000);
  assert.equal(counts.a, 5);
  assert.equal(counts.b, 2);
  assert.equal(counts.net, 1);

  // 幂等覆盖同 id，不新增定时器
  s.register('ui-a', () => { counts.a += 10; }, 200);
  assert.equal(s.size, 3);
  assert.equal(clk.pendingTimers, 1);

  bg = true;
  clk.advance(2000);
  assert.equal(counts.a, 5, '后台跳过纯 UI 轮询');
  assert.equal(counts.b, 2, '后台跳过纯 UI 轮询');
  assert.equal(counts.net, 3, 'runWhenHidden 的任务在后台继续');

  bg = false;
  s.poke(); // 前台恢复立即结算过期任务
  assert.equal(counts.a, 15, '恢复前台立即补跑一次被推迟的新周期');
  assert.equal(counts.b, 3);

  s.unregister('ui-a');
  s.unregister('ui-b');
  s.unregister('net-keepalive');
  assert.equal(clk.pendingTimers, 0, '所有任务注销后无任何底层定时器');
});

test('统一调度器：异常任务不中断其它任务或调度循环，异步重入不并发堆叠', async () => {
  const clk = fakeClock();
  let good = 0;
  let running = 0;
  let maxConcurrent = 0;
  let starts = 0;
  const deferred = [];
  const s = createScheduler({ now: clk.now, setTimeout: clk.setTimeout, clearTimeout: clk.clearTimeout });
  s.register('bad', () => { throw new Error('boom'); }, 100);
  s.register('good', () => { good += 1; }, 100);
  s.register('async', () => new Promise((resolve) => {
    starts += 1;
    running += 1;
    maxConcurrent = Math.max(maxConcurrent, running);
    deferred.push(() => { running -= 1; resolve(); });
  }), 50);
  clk.advance(400);
  // 同步假时钟推进期间，async 任务仍在 pending：重入保护应拦住重复启动
  assert.equal(maxConcurrent, 1, '未完成异步任务绝不并发重入');
  clk.advance(400);
  assert.equal(maxConcurrent, 1, 'pending 期间继续推进时钟也不产生并发与 16ms 空转');
  assert.equal(good, 8, '其它任务不受未完成的慢任务影响，按 100ms 准点执行');

  const firstResolve = deferred.shift();
  assert.ok(firstResolve, '首个异步任务已启动');
  firstResolve();
  await new Promise((r) => setImmediate(r)); // 排空全部 Promise/finally 微任务
  assert.equal(deferred.length, 0, '完成时尚未到期，不立即重入');
  clk.advance(60); // 从完成时刻再推进 60ms（超过 50ms 周期），启动下一次异步任务
  assert.equal(deferred.length, 1, '异步完成后按周期间隔进入下一周期');
  assert.equal(starts, 2, '新周期已启动');
  assert.equal(maxConcurrent, 1, '任意时刻并发数恒为 1（绝不重入叠加）');
  s.destroy();
  while (deferred.length) deferred.shift()();
  await new Promise((r) => setImmediate(r));
  assert.equal(s.size, 0);
  assert.equal(clk.pendingTimers, 0);
});
