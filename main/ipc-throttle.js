'use strict';

/**
 * IPC 高频推送合并节流器（前缘 + 尾缘合并，内存恒为 O(1)）。
 *
 * - 目标可用时：至多每 intervalMs 发送一次，窗口内的多次 push 只保留最新值，尾缘必达。
 * - 目标不可见/不可用时：不启动空转定时器，仅保留最新一份 pending；调用方在窗口重新可见时调用 flush()。
 * - push(value, { force: true })：立即发送（若目标可用），用于状态跃迁/结束/错误等不可延迟事件。
 */
function createThrottledSender(options = {}) {
  const fixedInterval = Number(options.intervalMs);
  const getInterval = () => {
    const v = typeof options.intervalMs === 'function' ? Number(options.intervalMs()) : fixedInterval;
    return Number.isFinite(v) && v > 0 ? Math.max(1, v) : 50;
  };
  const send = typeof options.send === 'function' ? options.send : () => {};
  const canSend = typeof options.canSend === 'function' ? options.canSend : () => true;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const setTimer = options.setTimer || setTimeout;
  const clearTimer = options.clearTimer || clearTimeout;

  let lastSentAt = -Infinity;
  let timer = null;
  let pending;
  let hasPending = false;
  let disposed = false;
  let sentCount = 0;
  let skippedCount = 0;

  function clearPendingTimer() {
    if (timer !== null && timer !== undefined) {
      clearTimer(timer);
      timer = null;
    }
  }

  function emitNow() {
    if (disposed || !hasPending) return false;
    if (!canSend()) {
      skippedCount += 1;
      return false;
    }
    const value = pending;
    pending = undefined;
    hasPending = false;
    lastSentAt = now();
    send(value);
    sentCount += 1;
    return true;
  }

  function push(value, opts = {}) {
    if (disposed) return;
    pending = value;
    hasPending = true;
    if (opts && opts.force) {
      clearPendingTimer();
      emitNow();
      return;
    }
    if (!canSend()) {
      clearPendingTimer();
      skippedCount += 1;
      return;
    }
    const step = getInterval();
    const elapsed = now() - lastSentAt;
    if (elapsed >= step) {
      clearPendingTimer();
      emitNow();
    } else if (timer === null || timer === undefined) {
      const wait = Math.max(0, step - elapsed);
      timer = setTimer(() => {
        timer = null;
        emitNow();
      }, wait);
      if (timer && typeof timer.unref === 'function') timer.unref();
    }
  }

  function flush() {
    if (disposed) return false;
    clearPendingTimer();
    return emitNow();
  }

  function cancel() {
    clearPendingTimer();
    pending = undefined;
    hasPending = false;
  }

  function dispose() {
    cancel();
    disposed = true;
  }

  function getStats() {
    return { sent: sentCount, skipped: skippedCount, pending: hasPending };
  }

  return { push, flush, cancel, dispose, getStats };
}

module.exports = { createThrottledSender };
