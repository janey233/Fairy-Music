/**
 * 桌面与安卓共享的应用级单一 Store 实例
 *
 * 说明：
 *  - 本模块只维护跨模块共享的低频快照切片（平台能力、队列摘要、歌词摘要、本地库筛选摘要、搜索摘要），
 *    与两端各自的本地播放/音频引擎实例保持单向只读镜像关系，绝不反向改写播放器内部状态；
 *  - setSharedSlice 在字段全部 Object.is 相等时直接返回 false（不构造新切片、不触发 setState），
 *    因此可以在状态同步点安全调用而不会产生多余 GC 或通知风暴。
 */
import { createStore } from './store.js';

export const appStore = createStore({
  platform: {
    kind: 'unknown',
    isDesktop: false,
    isAndroid: false,
    hasNativeBridge: false,
  },
  queue: {
    length: 0,
    index: -1,
    shuffle: false,
    repeat: 'off',
  },
  lyrics: {
    count: 0,
    index: -1,
    duration: 0,
  },
  library: {
    folder: 'all',
    filter: '',
    count: 0,
  },
  search: {
    scope: 'all',
    keyword: '',
    streaming: false,
  },
});

/**
 * 更新共享切片（浅比较各字段，全等时零副作用直接返回）
 * @param {string} sliceName appStore state 顶层键名
 * @param {Record<string, any>} patch 字段补丁
 * @returns {boolean} 是否发生变更
 */
export function setSharedSlice(sliceName, patch) {
  const cur = appStore.getState()[sliceName];
  if (!cur || typeof cur !== 'object' || !patch || typeof patch !== 'object') return false;
  const keys = Object.keys(patch);
  let changed = false;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (!Object.prototype.hasOwnProperty.call(cur, k) || !Object.is(cur[k], patch[k])) {
      changed = true;
      break;
    }
  }
  if (!changed) return false;
  return appStore.setState({ [sliceName]: { ...cur, ...patch } }, { slice: sliceName });
}
