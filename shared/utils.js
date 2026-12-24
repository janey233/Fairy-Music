/**
 * 两端共用纯工具函数
 * 所有函数均为无副作用纯函数，函数体逐字等价迁移自桌面 app.js 或安卓 src/android/app.js：
 *  - clamp / escapeHtml / cssEscapeSafe / formatDurationMs / hashFnv1a / normalizeHexColor / hexToRgbCsv 来自安卓
 *  - clamp01 / hexToRgbObject / formatCompactCount 来自桌面
 */

/** 将数值夹在 [a, b] 区间（安卓原 clamp） */
export function clamp(v, a, b) {
  return Math.max(a, Math.min(b, v));
}

/** HTML 文本转义（安卓原 esc 函数体） */
export function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** CSS 标识符转义（安卓原 cssEsc 逻辑，cssRef 默认取当前全局 CSS 对象） */
export function cssEscapeSafe(s, cssRef = (typeof CSS !== 'undefined' ? CSS : undefined)) {
  return (cssRef && typeof cssRef.escape === 'function') ? cssRef.escape(String(s)) : String(s).replace(/["\\]/g, '\\$&');
}

/** 毫秒时长格式化为 m:ss（安卓原 fmtTime 函数体，参数单位毫秒） */
export function formatDurationMs(ms) {
  ms = Number(ms) || 0;
  if (ms < 0) ms = 0;
  const total = Math.floor(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m + ':' + String(s).padStart(2, '0');
}

/** FNV-1a 32 位哈希（安卓原 hashStr 函数体） */
export function hashFnv1a(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/** 规范化 #rgb / #rrggbb 为小写 #rrggbb，非法返回 ''（安卓原 normalizeHex 函数体） */
export function normalizeHexColor(v) {
  let h = String(v || '').trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(h)) h = '#' + h[1] + h[1] + h[2] + h[2] + h[3] + h[3];
  return /^#[0-9a-f]{6}$/.test(h) ? h : '';
}

/** #rrggbb 转 'r,g,b' 字符串（安卓原 hexToRgbStr，非法时回退默认色） */
export function hexToRgbCsv(hex, fallback = '#ff4d6d') {
  const h = normalizeHexColor(hex) || fallback;
  return parseInt(h.slice(1, 3), 16) + ',' + parseInt(h.slice(3, 5), 16) + ',' + parseInt(h.slice(5, 7), 16);
}

/** 桌面原 clamp01：非法值默认 0.85，有效值夹到 [0, 1] */
export function clamp01(v) {
  v = Number(v);
  if (!Number.isFinite(v)) return 0.85;
  return Math.max(0, Math.min(1, v));
}

/** 桌面原 hexToRgb：返回 { r, g, b } */
export function hexToRgbObject(hex) {
  const n = parseInt(String(hex || '').slice(1), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

/** 桌面原 fmtCount：万/亿缩写格式化 */
export function formatCompactCount(n) {
  n = Number(n) || 0;
  if (n >= 1e8) return `${(n / 1e8).toFixed(n >= 1e9 ? 0 : 1)}亿`;
  if (n >= 1e4) return `${(n / 1e4).toFixed(n >= 1e5 ? 0 : 1)}万`;
  return String(n);
}
