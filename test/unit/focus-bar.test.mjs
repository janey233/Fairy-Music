import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  NP_FOCUS_BAR_STYLES,
  NP_FOCUS_BAR_META,
  clampRatio,
  ratioToSeconds,
  rectRingSeekRatio,
  formatTimeText,
} from '../../src/desktop/focus-bar.js';

const require = createRequire(import.meta.url);
const { normalizeSettings, DEFAULTS } = require('../../main/store.js');

test('收起播放栏样式清单包含 6 套形态且元数据完整', () => {
  assert.deepEqual(NP_FOCUS_BAR_STYLES, ['capsule', 'horizon', 'cover-ring', 'pod', 'island', 'wave']);
  for (const key of NP_FOCUS_BAR_STYLES) {
    assert.ok(NP_FOCUS_BAR_META[key], `缺少样式元数据：${key}`);
    assert.ok(NP_FOCUS_BAR_META[key].label && NP_FOCUS_BAR_META[key].desc);
  }
});

test('clampRatio 与 ratioToSeconds 对边界、NaN 与非法时长做安全收敛', () => {
  assert.equal(clampRatio(-0.5), 0);
  assert.equal(clampRatio(1.8), 1);
  assert.equal(clampRatio(NaN), 0);
  assert.equal(clampRatio('0.25'), 0.25);
  assert.equal(ratioToSeconds(0.5, 200), 100);
  assert.equal(ratioToSeconds(2, 200), 200);
  assert.equal(ratioToSeconds(0.5, 0), 0);
  assert.equal(ratioToSeconds(0.5, -10), 0);
  assert.equal(ratioToSeconds(0.5, Infinity), 0);
});

test('formatTimeText 兼容分秒与小时格式', () => {
  assert.equal(formatTimeText(0), '0:00');
  assert.equal(formatTimeText(65.8), '1:05');
  assert.equal(formatTimeText(3725), '1:02:05');
  assert.equal(formatTimeText(-3), '0:00');
});

test('封面圆环点击映射与 SVG rect 起点周长一致且结果在 0..1', () => {
  const W = 300, H = 300, pad = 6, r = 24;
  const bw = W - 2 * pad, bh = H - 2 * pad;
  // 沿周长取 8 个关键点，验证 rectRingSeekRatio 能还原对应比例（误差 < 0.03）
  const P = 2 * (bw - 2 * r) + 2 * (bh - 2 * r) + 4 * ((Math.PI * r) / 2);
  const straight = bw - 2 * r, side = bh - 2 * r, arc = (Math.PI * r) / 2;
  const samplePoint = (t) => {
    let s = t * P;
    if (s < straight) return [pad + r + s, pad];
    s -= straight;
    if (s < arc) { const a = -Math.PI / 2 + s / r; return [pad + bw - r + r * Math.cos(a), pad + r + r * Math.sin(a)]; }
    s -= arc;
    if (s < side) return [pad + bw, pad + r + s];
    s -= side;
    if (s < arc) { const a = s / r; return [pad + bw - r + r * Math.cos(a), pad + bh - r + r * Math.sin(a)]; }
    s -= arc;
    if (s < straight) return [pad + bw - r - s, pad + bh];
    s -= straight;
    if (s < arc) { const a = Math.PI / 2 + s / r; return [pad + r + r * Math.cos(a), pad + bh - r + r * Math.sin(a)]; }
    s -= arc;
    if (s < side) return [pad, pad + bh - r - s];
    s -= side;
    const a = Math.PI + s / r;
    return [pad + r + r * Math.cos(a), pad + r + r * Math.sin(a)];
  };
  for (const t of [0.05, 0.15, 0.3, 0.45, 0.6, 0.75, 0.9]) {
    const [x, y] = samplePoint(t);
    const got = rectRingSeekRatio(x, y, W, H, pad, r);
    assert.ok(got >= 0 && got <= 1);
    assert.ok(Math.abs(got - t) < 0.03, `t=${t} 期望映射近似 t，实际 ${got}`);
  }
  assert.equal(rectRingSeekRatio(NaN, 0, W, H), 0);
});

test('store 持久化白名单：合法 npFocusBarStyle 保留，非法值回退 capsule', () => {
  for (const key of NP_FOCUS_BAR_STYLES) {
    const out = normalizeSettings({ npFocusBarStyle: key }, DEFAULTS.settings);
    assert.equal(out.npFocusBarStyle, key);
  }
  assert.equal(normalizeSettings({ npFocusBarStyle: 'invalid' }, DEFAULTS.settings).npFocusBarStyle, 'capsule');
  assert.equal(normalizeSettings({}, DEFAULTS.settings).npFocusBarStyle, 'capsule');
});
