/**
 * 单一发布订阅 Store（零依赖、无 DOM、可单测）
 *
 * 设计目标：
 *  - 收敛跨模块共享状态，所有变更通过 setState / update 走单一入口，杜绝散落的隐式全局改写；
 *  - 不可变顶层快照（仅在一次实际变更时浅拷贝一次 state 对象），订阅者用 Object.is 比较 selector 切片，
 *    未变化的切片不触发回调、不分配临时闭包（避免高频调用引入 GC 抖动）；
 *  - batch(fn) 内多次 setState 合并为一次通知，避免 60fps 交互中重复重绘；
 *  - 模块内部不引用任何全局 window/document，也不 import 其他业务模块（依赖图叶子节点）。
 */

/**
 * 创建发布订阅 Store。
 * @param {Record<string, any>} initialState 初始状态对象
 */
export function createStore(initialState = {}) {
  let state = { ...initialState };
  let listeners = []; // 每次变更快照成新数组，允许回调里安全 unsubscribe
  let batchDepth = 0;
  let batchNotify = false;
  let batchPrevState = null;

  function getState() {
    return state;
  }

  /**
   * 触发一次通知（在 batch 结束时只调用一次）
   */
  function notifyAll(prevState, meta) {
    const snapshot = listeners.slice();
    for (let i = 0; i < snapshot.length; i++) {
      const item = snapshot[i];
      try {
        if (item.selector) {
          const prevSel = item.selector(prevState);
          const nextSel = item.selector(state);
          if (Object.is(prevSel, nextSel)) continue;
          item.listener(nextSel, prevSel, meta);
        } else {
          item.listener(state, prevState, meta);
        }
      } catch (err) {
        // 单个订阅者异常不能阻断其他订阅者或播放主链路
        try { console.error('[store] subscriber error:', err); } catch { /* ignore */ }
      }
    }
  }

  /**
   * 更新状态（支持浅合并对象补丁或 (prevState) => patch 函数）
   * @returns {boolean} 是否实际发生了变更并触发通知
   */
  function setState(patchOrUpdater, meta) {
    const patch = typeof patchOrUpdater === 'function' ? patchOrUpdater(state) : patchOrUpdater;
    if (!patch || typeof patch !== 'object') return false;
    const prevState = state;
    const keys = Object.keys(patch);
    if (!keys.length) return false;
    let changed = false;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (!Object.prototype.hasOwnProperty.call(prevState, k) || !Object.is(prevState[k], patch[k])) {
        changed = true;
        break;
      }
    }
    if (!changed) return false;
    state = { ...prevState, ...patch };
    if (batchDepth > 0) {
      if (!batchNotify) {
        batchNotify = true;
        batchPrevState = prevState;
      }
      return true;
    }
    notifyAll(prevState, meta);
    return true;
  }

  /** 在批量上下文中执行 fn，合并所有状态变更为一次通知 */
  function batch(fn) {
    if (typeof fn !== 'function') return undefined;
    batchDepth++;
    try {
      return fn();
    } finally {
      batchDepth--;
      if (batchDepth === 0 && batchNotify) {
        batchNotify = false;
        const prev = batchPrevState;
        batchPrevState = null;
        notifyAll(prev, { batched: true });
      }
    }
  }

  /**
   * 订阅状态变化
   * - subscribe(listener)：listener(state, prevState, meta)
   * - subscribe(selector, listener)：仅当 Object.is(selector(prev), selector(next)) 为 false 时调用 listener(nextVal, prevVal, meta)
   * @returns {() => void} 取消订阅函数
   */
  function subscribe(selectorOrListener, maybeListener) {
    const item = typeof maybeListener === 'function'
      ? { selector: selectorOrListener, listener: maybeListener }
      : { selector: null, listener: selectorOrListener };
    if (typeof item.listener !== 'function') throw new TypeError('store.subscribe 需要函数监听器');
    listeners.push(item);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      listeners = listeners.filter((it) => it !== item);
    };
  }

  /** 返回当前监听器数量（测试与调试用） */
  function listenerCount() {
    return listeners.length;
  }

  return { getState, setState, subscribe, batch, listenerCount };
}
