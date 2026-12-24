import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DESKTOP_CSS_ORDER } from '../../tools/build-web.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Design Token：:root 集中定义 L1/L2/L0 材质、4px 间距、圆角、字号字重、时长与缓动', () => {
  const skins = read('renderer/skins.css');
  const motion = read('renderer/motion.css');
  for (const v of ['--glass-bg', '--glass-l1-blur: blur(24px) saturate(140%)', '--glass-l2-blur: blur(32px) saturate(140%)',
    '--glass-l0-bg', '--modal-mask: rgba(0, 0, 0, 0.28)', '--accent-selected-bg: color-mix(in srgb, var(--accent) 12%, transparent)',
    '--space-1: 4px', '--space-2: 8px', '--space-3: 12px', '--space-4: 16px', '--space-5: 24px',
    '--r-sm: 8px', '--r-md: 12px', '--r-lg: 16px', '--r-xl: 20px', '--r-pill: 999px',
    '--fs-12: 12px', '--fs-13: 13px', '--fs-14: 14px', '--fs-16: 16px', '--fs-20: 20px', '--fs-28: 28px',
    '--fw-400: 400', '--fw-500: 500', '--fw-600: 600', '--song-row-h: 56px']) {
    assert.ok(skins.includes(v), `skins.css 缺少 Token: ${v}`);
  }
  assert.ok(skins.includes('--r-dialog: 18px'));
  assert.ok(motion.includes('--dur-hover: 140ms') && motion.includes('--dur-pop: 220ms') && motion.includes('--dur-page: 300ms'));
  assert.ok(motion.includes('--ease-standard: cubic-bezier(0.22, 1, 0.36, 1)'));
  // L2 深浅色不透明度区间 0.78～0.86
  assert.ok(skins.includes('rgba(28, 29, 36, 0.84)') && skins.includes('rgba(247, 248, 252, 0.86)'));
});

test('模糊预算与性能守卫：模糊值只在 glass.css 白名单规则以 Token 引用，skins.css 不新增 backdrop-filter', () => {
  const glass = read('renderer/glass.css');
  const skins = read('renderer/skins.css');
  assert.ok(glass.includes('backdrop-filter: var(--glass-l1-blur)'));
  assert.ok(glass.includes('backdrop-filter: var(--glass-l2-blur)'));
  const skinsNoComment = skins.replace(/\/\*[\s\S]*?\*\//g, '');
  const tailClean = skinsNoComment.slice(skinsNoComment.indexOf('--glass-bg: rgba(248, 249, 253, 0.64)'));
  assert.ok(tailClean.length > 500, '应定位到第三阶段追加块');
  assert.equal((tailClean.match(/backdrop-filter\s*:/g) || []).length, 0, '第三阶段追加块不得声明 backdrop-filter，以免绕过白名单/守卫');
  const budgetCss = DESKTOP_CSS_ORDER.map((f) => read('renderer/' + f)).join('\n');
  // 白名单规则统一改用 Token 变量引用 blur，不允许任何裸 blur(...) 声明绕过 Token 统一调整
  assert.equal((budgetCss.match(/backdrop-filter\s*:\s*blur\(/g) || []).length, 0, '白名单规则应统一改用 Token 变量引用 blur');
});

test('图标规格：icons.js 统一 24x24、stroke-width 1.75、round cap/join，主界面与业务入口零 emoji 图标', () => {
  const icons = read('renderer/js/icons.js');
  assert.ok(icons.includes("sym.setAttribute('viewBox', '0 0 24 24')"));
  assert.ok(icons.includes("sym.setAttribute('stroke-width', '1.75')"));
  assert.ok(icons.includes("sym.setAttribute('stroke-linecap', 'round')"));
  assert.ok(icons.includes("sym.setAttribute('stroke-linejoin', 'round')"));
  assert.ok(icons.includes('stroke-width='), '应在生成 symbol 时统一剥离内层 stroke-width');
  const html = read('src/desktop/index.html');
  const app = read('src/desktop/app.js');
  const emojiRe = /\p{Extended_Pictographic}/u;
  assert.equal(emojiRe.test(html), false, 'index.html 残留 emoji');
  assert.equal(emojiRe.test(app), false, 'app.js 残留 emoji');
});

test('减弱动态效果：桌面持久化设置、系统 prefers-reduced-motion 默认响应、超级性能模式联动、安卓 Token 同步', () => {
  const store = read('main/store.js');
  assert.ok(store.includes('reduceMotion: false,'));
  assert.ok(store.includes("if (typeof out.reduceMotion !== 'boolean') out.reduceMotion = out.reduceMotion === true;"));

  const html = read('src/desktop/index.html');
  assert.ok(html.includes('id="setReduceMotion"') && html.includes('id="setReduceMotionState"') && html.includes('减弱动态效果'));

  const app = read('src/desktop/app.js');
  assert.ok(app.includes('function renderReduceMotionSetting()'));
  assert.ok(app.includes('function toggleReduceMotion('));
  assert.ok(app.includes("persistSettings({ reduceMotion: state.settings.reduceMotion })"));
  assert.ok(app.includes('systemPrefersReducedMotion()'), '默认响应系统 prefers-reduced-motion');
  assert.ok(app.includes("dataset.motion = reduced ? 'reduced' : 'full'"), '超级性能模式通过 data-motion 同步减动效');

  const motion = read('renderer/motion.css');
  assert.ok(motion.includes('@media (prefers-reduced-motion: reduce)') && motion.includes('html[data-motion="reduced"]'));

  const androidCss = read('src/android/styles.css');
  assert.ok(androidCss.includes('--glass-l2-blur: blur(32px) saturate(140%)') && androidCss.includes('--modal-mask: rgba(0, 0, 0, 0.28)'));
  assert.ok(androidCss.includes('@media (prefers-reduced-motion: reduce)'));
});
