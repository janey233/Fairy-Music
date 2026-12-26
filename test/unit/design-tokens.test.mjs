import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DESKTOP_CSS_ORDER } from '../../tools/build-web.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Design Token：全局 :root 集中定义 9 级字号阶梯、配对行高、4px 间距与材质/圆角/字重 Token', () => {
  const styles = read('renderer/styles.css');
  const skins = read('renderer/skins.css');
  const motion = read('renderer/motion.css');
  for (const v of ['--fs-10: 10px;', '--fs-11: 11px;', '--fs-12: 12px;', '--fs-13: 13px;', '--fs-14: 14px;',
    '--fs-16: 16px;', '--fs-20: 20px;', '--fs-24: 24px;', '--fs-28: 28px;', '--fs-32: 32px;',
    '--lh-10:', '--lh-11:', '--lh-12:', '--lh-13:', '--lh-14:', '--lh-16:', '--lh-20:', '--lh-24:', '--lh-28:', '--lh-32:',
    '--space-1: 4px;', '--space-2: 8px;', '--space-3: 12px;', '--space-4: 16px;', '--space-5: 24px;']) {
    assert.ok(styles.includes(v), `styles.css 缺少全局 Token: ${v}`);
  }
  for (const v of ['--glass-bg', '--glass-l1-blur: blur(24px) saturate(140%)', '--glass-l2-blur: blur(32px) saturate(140%)',
    '--glass-l0-bg', '--modal-mask: rgba(0, 0, 0, 0.28)', '--accent-selected-bg: color-mix(in srgb, var(--accent) 12%, transparent)',
    '--r-sm: 8px', '--r-md: 12px', '--r-lg: 16px', '--r-xl: 20px', '--r-pill: 999px',
    '--fw-400: 400', '--fw-500: 500', '--fw-600: 600', '--song-row-h: 56px']) {
    assert.ok(skins.includes(v), `skins.css 缺少 Token: ${v}`);
  }
  assert.ok(skins.includes('--r-dialog: 18px'));
  assert.equal(/--fs-\d+\s*:/.test(skins), false, 'skins.css 不得重复或覆写 --fs-* 阶梯');
  for (const theme of ['poweramp.css', 'hifi.css', 'paper.css']) {
    assert.equal(/--fs-\d+\s*:/.test(read('renderer/themes/' + theme)), false, `${theme} 不得覆写 --fs-* 阶梯`);
  }
  for (const standalone of ['widget.css', 'tray-panel.css', 'tray-classic.css']) {
    const css = read('renderer/' + standalone);
    assert.ok(css.includes('--fs-10: 10px;') && css.includes('--fs-28: 28px;'), `${standalone} 缺少统一 --fs-* 变量`);
  }
  assert.ok(motion.includes('--dur-hover: 140ms') && motion.includes('--dur-pop: 220ms') && motion.includes('--dur-page: 300ms'));
  assert.ok(motion.includes('--ease-standard: cubic-bezier(0.22, 1, 0.36, 1)'));
  // L2 深浅色不透明度区间 0.78～0.86
  assert.ok(skins.includes('rgba(28, 29, 36, 0.84)') && skins.includes('rgba(247, 248, 252, 0.86)'));
});

test('UI 字号收敛：主窗口/主题/独立窗口 CSS 不再直接写像素字号，仅允许 Token 与歌词 clamp/em', () => {
  const files = [
    ...DESKTOP_CSS_ORDER.map((f) => 'renderer/' + f),
    'renderer/themes/poweramp.css', 'renderer/themes/hifi.css', 'renderer/themes/paper.css',
  ];
  for (const rel of files) {
    if (rel === 'renderer/desktop-lyrics.css') continue;
    const css = read(rel);
    const decls = [...css.matchAll(/font-size\s*:\s*([^;{}]+)/g)].map((m) => m[1].trim());
    for (const val of decls) {
      const ok = /^var\(--fs-\d+\)(\s*!important)?$/.test(val) || /^0\b/.test(val) || /^(clamp|calc)\(/.test(val) || /^[\d.]+em$/.test(val);
      assert.ok(ok, `${rel} 存在未 Token 化的 font-size: ${val}`);
    }
  }
  for (const standalone of ['widget.css', 'tray-panel.css', 'tray-classic.css']) {
    const css = read('renderer/' + standalone);
    for (const m of css.matchAll(/font-size\s*:\s*([^;{}]+)/g)) {
      const val = m[1].trim();
      assert.ok(/^var\(--fs-\d+\)(\s*!important)?$/.test(val) || /^0\b/.test(val) || /^[\d.]+em$/.test(val), `${standalone} 存在未 Token 化的 font-size: ${val}`);
    }
  }
});

test('模糊预算与性能守卫：模糊值只在 glass.css 白名单规则以 Token 引用，skins.css 不新增 backdrop-filter', () => {
  const glass = read('renderer/glass.css');
  const skins = read('renderer/skins.css');
  assert.ok(glass.includes('backdrop-filter: var(--glass-l1-blur)'));
  assert.ok(glass.includes('backdrop-filter: var(--glass-l2-blur)'));
  const skinsNoComment = skins.replace(/\/\*[\s\S]*?\*\//g, '');
  const tailClean = skinsNoComment.slice(skinsNoComment.indexOf('--glass-bg:'));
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
