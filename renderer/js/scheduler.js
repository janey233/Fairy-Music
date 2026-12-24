/* 统一周期任务调度器（UMD）：多个 UI 轮询共享一个定时器句柄，后台自动暂停非必要任务 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FairyScheduler = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function createScheduler(opts = {}) {
    const isBackground = typeof opts.isBackground === 'function' ? opts.isBackground : () => false;
    const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
    const setTimer = opts.setTimeout || opts.setTimer || setTimeout;
    const clearTimer = opts.clearTimeout || opts.clearTimer || clearTimeout;
    const tasks = new Map();
    let timer = null;
    let stopped = false;
    let ticking = false;

    function cancelTimer() {
      if (timer !== null && timer !== undefined) {
        clearTimer(timer);
        timer = null;
      }
    }

    function isDue(task, t) {
      if (task.running) return false;
      if (!task.runWhenHidden && isBackground()) return false;
      return task.lastRun === 0 || t - task.lastRun >= task.intervalMs;
    }

    function runTask(task, t) {
      if (task.running) return;
      task.lastRun = t; // 先记账再执行，防止异常或同步重入导致连续触发
      task.running = true;
      const settle = (isAsync) => {
        task.running = false;
        if (isAsync) task.lastRun = now(); // 异步周期任务从完成时刻起算下一周期，避免慢任务背靠背连发
        if (!ticking) scheduleNext();
      };
      try {
        const r = task.fn(t);
        if (r && typeof r.then === 'function') r.catch(() => {}).finally(() => settle(true));
        else settle(false);
      } catch {
        settle(false);
      }
    }

    function nextDelayMs(t) {
      let minMs = Infinity;
      let anyRunnable = false;
      const bg = isBackground();
      for (const task of tasks.values()) {
        if (task.running) continue;
        if (!task.runWhenHidden && bg) continue;
        anyRunnable = true;
        if (task.lastRun === 0) return 16;
        const rem = task.intervalMs - (t - task.lastRun);
        if (rem <= 16) return 16;
        if (rem < minMs) minMs = rem;
      }
      if (!anyRunnable) return 1000; // 全部任务处于后台挂起：仅保留 1Hz 轻量兜底，前台切换时由 poke() 立即唤醒
      return Math.max(16, Math.min(minMs, 1000));
    }

    function scheduleNext() {
      cancelTimer();
      if (stopped || tasks.size === 0) return;
      const delay = nextDelayMs(now());
      timer = setTimer(() => {
        timer = null;
        runDue();
        scheduleNext();
      }, delay);
      if (timer && typeof timer.unref === 'function') timer.unref();
    }

    function runDue() {
      const t = now();
      ticking = true;
      try {
        // 先快照，防止任务内注册/注销其它任务导致迭代器异常
        for (const task of Array.from(tasks.values())) {
          if (!tasks.has(task.id)) continue;
          if (isDue(task, t)) runTask(task, t);
        }
      } finally {
        ticking = false;
      }
    }

    /**
     * 注册或覆盖一个周期任务（幂等，同 id 不会叠加定时器）。
     * opts.intervalMs / 第三参数：周期毫秒（>=16）。
     * opts.runWhenHidden：后台（窗口隐藏/最小化）仍需运行的任务（默认 false，纯 UI 轮询不跑）。
     * opts.immediate：是否在下一次调度（约 16ms 后）立即执行一次（默认 false，与 setInterval 首次延时一致）。
     */
    function register(id, fn, intervalMs, o = {}) {
      const key = String(id || '');
      if (!key || typeof fn !== 'function') throw new TypeError('scheduler: invalid task id or fn');
      const ms = Math.max(16, Math.floor(Number(intervalMs) || Number(o.intervalMs) || 1000));
      const prev = tasks.get(key);
      const keepLastRun = prev && !o.immediate ? prev.lastRun : (o.immediate ? 0 : now());
      tasks.set(key, {
        id: key,
        fn,
        intervalMs: ms,
        runWhenHidden: !!o.runWhenHidden,
        lastRun: keepLastRun,
        running: false,
      });
      stopped = false;
      scheduleNext();
      return () => unregister(key);
    }

    function unregister(id) {
      const key = String(id || '');
      const existed = tasks.delete(key);
      if (existed) scheduleNext();
      return existed;
    }

    /** 前台恢复 / 可见性变化时调用：立即结算到期任务并重新排程 */
    function poke() {
      if (stopped) return;
      runDue();
      scheduleNext();
    }

    function destroy() {
      stopped = true;
      cancelTimer();
      tasks.clear();
    }

    return {
      register,
      set: register,
      unregister,
      clear: unregister,
      delete: unregister,
      has: (id) => tasks.has(String(id || '')),
      get size() { return tasks.size; },
      poke,
      stop() { stopped = true; cancelTimer(); },
      start() { stopped = false; scheduleNext(); },
      destroy,
    };
  }

  return { createScheduler };
});
