/**
 * 列表分批渲染与虚拟滚动窗口纯规划器（通用 UI 组件逻辑）
 *  - computeInitialRenderCount / computeBatchEnd：桌面 renderSongRowsChunked 正在使用的首屏与批次窗口计算
 *  - computeVirtualWindow：标准定高虚拟列表可视窗口计算（供窗口化列表与单元测试复用）
 */

/**
 * 首屏渲染条数（桌面原 renderSongRowsChunked L3916–3920 逻辑）
 */
export function computeInitialRenderCount(total, prevScroll, hasScroller, clientHeight, rowH = 68, initialCount = 36) {
  let first = Math.min(total, initialCount);
  if (prevScroll > 0 && hasScroller) {
    const need = Math.ceil((prevScroll + (clientHeight || 900) + rowH * 2) / rowH) + 2;
    if (need > first) first = Math.min(total, need);
  }
  return first;
}

/** 下一批渲染结束下标（桌面原 renderSongRowsChunked L3956 const end = Math.min(total, idx + 30)） */
export function computeBatchEnd(idx, total, batchSize = 30) {
  return Math.min(total, idx + batchSize);
}

/**
 * 标准定高虚拟列表窗口计算（返回 [start, end) 行区间、顶部占位高度与总高度）
 * - 严格保证 0 <= start <= end <= count，count <= 0 时返回全零空区间
 */
export function computeVirtualWindow({ scrollTop = 0, viewportHeight = 0, itemHeight = 1, count = 0, overscan = 4 }) {
  const safeCount = Math.max(0, Math.floor(Number(count) || 0));
  const rowH = Math.max(1, Number(itemHeight) || 1);
  if (!safeCount) return { start: 0, end: 0, offsetTop: 0, totalHeight: 0 };
  const top = Math.max(0, Number(scrollTop) || 0);
  const viewH = Math.max(0, Number(viewportHeight) || 0);
  const extra = Math.max(0, Math.floor(Number(overscan) || 0));
  const rawStart = Math.floor(top / rowH) - extra;
  const rawEnd = Math.ceil((top + viewH) / rowH) + extra;
  const start = Math.max(0, Math.min(safeCount, rawStart));
  const end = Math.max(start, Math.min(safeCount, rawEnd));
  return {
    start,
    end,
    offsetTop: start * rowH,
    totalHeight: safeCount * rowH,
  };
}
