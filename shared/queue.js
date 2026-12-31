/**
 * 播放队列与播放模式纯逻辑（桌面与安卓共用模块）
 * 所有数组元素/队列操作语义与原 app.js 完全一致：
 *  - 原地变更型 helper 明确以 InPlace 结尾，调用方传入原 state.queue / player.queue 引用；
 *  - 索引决策型 helper 为纯函数，支持注入随机数函数以便测试确定性验证。
 */
import { clamp } from './utils.js';

/** 桌面原 randomOtherIndex（随机取一个与 cur 不同的索引；rng 默认 Math.random） */
export function randomOtherIndex(cur, len, rng = Math.random) {
  let i = cur;
  let guard = 0;
  while (i === cur && guard++ < 50) i = Math.floor(rng() * len);
  return i;
}

/** 桌面原 cycleRepeat 状态迁移：off → all → one → off */
export function nextRepeatMode(repeat) {
  return repeat === 'off' ? 'all' : repeat === 'all' ? 'one' : 'off';
}

/** 桌面循环切换扩展：off → loop(歌单循环) → all(列表循环) → one(单曲循环) → off */
export function nextDesktopRepeatMode(repeat) {
  return repeat === 'off' ? 'loop' : repeat === 'loop' ? 'all' : repeat === 'all' ? 'one' : 'off';
}

/**
 * 桌面「下一首播放」原地队列插入/移动（逐字等价 quoteNextInQueue 中的 splice 段）
 * @returns {number} 更新后的 queueIndex
 */
export function insertNextInQueue(queue, queueIndex, song) {
  const existIdx = queue.findIndex((s) => s.uid === song.uid);
  let nextIndex = queueIndex;
  if (existIdx >= 0) {
    const [item] = queue.splice(existIdx, 1);
    if (existIdx <= nextIndex) nextIndex--;
    queue.splice(nextIndex + 1, 0, item);
  } else {
    queue.splice(nextIndex + 1, 0, song);
  }
  return nextIndex;
}

/**
 * 桌面 nextTrack 的纯索引规划（repeat === 'one' && isAuto 与空队列提前返回由调用方保留在 wrapper 中）
 * @returns {{ index: number, endOfQueue: boolean }}
 */
export function resolveNextTrackIndex(queueLength, queueIndex, shuffle, repeat, randomIndex) {
  const effShuffle = shuffle && repeat !== 'loop';
  const idx0 = effShuffle && queueLength > 1 ? randomIndex() : queueIndex + 1;
  if (idx0 >= queueLength) {
    if (repeat === 'all' || repeat === 'loop') return { index: 0, endOfQueue: false };
    return { index: queueIndex, endOfQueue: true };
  }
  return { index: idx0, endOfQueue: false };
}

/**
 * 桌面 prevTrack 的纯索引规划（随机模式沿播放历史回溯；currentPos() > 3 的 seek 分支由调用方保留）
 */
export function resolvePrevTrackIndex(queue, queueIndex, shuffle, repeat, history, current, randomIndex) {
  let idx = queueIndex - 1;
  if (shuffle && queue.length > 1) {
    // v6.0：随机播放的「上一首」沿播放历史回溯，不再重新随机导致无法回到刚听过的歌
    let picked = -1;
    for (let i = history.length - 1; i >= 0; i--) {
      const uid = history[i];
      if (current && uid === String(current.uid)) continue;
      picked = queue.findIndex((s) => s && String(s.uid) === uid);
      if (picked >= 0) break;
    }
    idx = picked >= 0 ? picked : randomIndex();
  }
  if (idx < 0) idx = repeat === 'all' ? queue.length - 1 : 0;
  return idx;
}

/**
 * 安卓 queueAddTrack 在已确认队列非空且正在播放前提下的动作分类（逐字等价原分支判断）
 * @returns {'isPlaying' | 'alreadyNext' | 'next' | 'alreadyInQueue' | 'push'}
 */
export function classifyMobileQueueAdd(q, playerIndex, copyUid, where) {
  const existing = q.findIndex((t) => t.uid === copyUid);
  if (existing === playerIndex) return 'isPlaying';
  if (where === 'next') {
    const nextIdx = (playerIndex + 1) % q.length;
    if (existing === nextIdx) return 'alreadyNext';
    return 'next';
  }
  if (existing >= 0) return 'alreadyInQueue';
  return 'push';
}

/**
 * 安卓 queueAddTrack 的「下一首播放」原地执行段（逐字等价原 splice/findIndex 段）
 * @returns {number} 更新后的 player.index
 */
export function applyMobilePlayNextInPlace(q, playerIndex, curUid, copy) {
  const existing = q.findIndex((t) => t.uid === copy.uid);
  if (existing >= 0) q.splice(existing, 1);
  const curIdx = q.findIndex((t) => t.uid === curUid);
  const nextIndex = curIdx >= 0 ? curIdx : 0;
  q.splice(nextIndex + 1, 0, copy);
  return nextIndex;
}

/** 安卓 queueRemoveUid 分支分类 */
export function classifyMobileQueueRemove(qLength, targetIndex) {
  if (targetIndex < 0) return 'notFound';
  if (qLength === 1) return 'clearAll';
  return 'other';
}

/** 安卓移除当前播放项后接着播放的索引（原 clamp(i, 0, nextQueue.length - 1)） */
export function nextIndexAfterMobileCurrentRemove(targetIndex, nextQueueLength) {
  return clamp(targetIndex, 0, nextQueueLength - 1);
}

/** 安卓移除非当前播放项后当前索引的回退计算（原 curIdx >= 0 ? curIdx : clamp(player.index, ...)） */
export function resolveIndexAfterMobileOtherRemove(q, curUid, prevIndex) {
  const curIdx = q.findIndex((t) => t.uid === curUid);
  return curIdx >= 0 ? curIdx : clamp(prevIndex, 0, q.length - 1);
}
