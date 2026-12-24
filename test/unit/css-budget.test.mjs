import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectStylesheetLinks, collectHotpatchInclude } from '../../tools/release-helpers.mjs';
import { DESKTOP_CSS_ORDER } from '../../tools/build-web.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const RENDERER = path.join(ROOT, 'renderer');

const EXPECTED_10 = [
  'motion.css',
  'styles.css',
  'glass.css',
  'layout.css',
  'components.css',
  'player-bar.css',
  'lyrics.css',
  'modals.css',
  'settings.css',
  'skins.css',
];

const WHITELIST_BLUR_SELECTOR_PARTS = [
  '#sidebar', '#topbar', '#playerbar',
  '#menuLayer.open .popmenu', '.queue-panel.open', '#nowplaying .np-queue.open',
  '#nowplaying .np-tools-panel.open', '.np-lt.open .np-lt-panel', '#nowplaying .np-more-menu.open',
  '.search-suggest:not([hidden])', '.font-pick-pop:not([hidden])',
  '#accountLayer.open .acct-dialog', '#dlPickLayer.open .dlp-dialog', '#songInfoLayer.open .si-dialog',
  '#cmtLayer.open .cmt-dialog', '#togetherLayer.open .tg-dialog', '#lpLayer.open .tg-dialog',
  '#shareLayer.open .sh-dialog', '#profileLayer .pf-dialog',
];

/**
 * 轻量大括号配对扫描器：返回所有不含嵌套大括号的叶子规则 { selector, body, atContext }。
 * 支持嵌套 @media / @supports / @container / @layer，不会被块内大括号截断。
 */
function scanLeafRules(css) {
  const src = String(css).replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  const stack = [];
  let buf = '';
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') {
      stack.push(buf.trim());
      buf = '';
    } else if (ch === '}') {
      const head = stack.pop() || '';
      if (head.startsWith('@')) {
        // 非嵌套语句型 at-rule（如 @font-face）按叶子声明处理
        if (/^@(font-face|page|property)\b/i.test(head)) out.push({ selector: head, body: buf, at: stack.slice() });
      } else {
        out.push({ selector: head, body: buf, at: stack.slice() });
      }
      buf = '';
    } else {
      buf += ch;
    }
  }
  return out;
}

function nonNoneBackdropDecls(body) {
  const hits = [];
  for (const part of String(body).split(';')) {
    const m = part.match(/^\s*((?:-webkit-)?backdrop-filter)\s*:\s*([^!]+?)(\s*!important)?\s*$/i);
    if (m && m[2].trim().toLowerCase() !== 'none') hits.push({ prop: m[1], value: m[2].trim() });
  }
  return hits;
}

test('生产 index.html 收敛为单个 esbuild 合并压缩样式表（级联顺序保持 10 模块），theme-boot.js 最先同步执行', () => {
  const html = fs.readFileSync(path.join(RENDERER, 'index.html'), 'utf8');
  const links = collectStylesheetLinks(html);
  assert.deepEqual(links, ['dist-web/bundle.css'], '主界面应只加载合并后的 bundle.css');
  assert.deepEqual(Array.from(DESKTOP_CSS_ORDER), EXPECTED_10, 'build-web 的 10 模块级联顺序必须与约定完全一致');
  assert.ok(fs.existsSync(path.join(RENDERER, 'dist-web/bundle.css')), 'dist-web/bundle.css 必须已由构建生成在磁盘');
  for (const name of EXPECTED_10) {
    assert.ok(fs.existsSync(path.join(RENDERER, name)), `语义样式源模块 ${name} 必须保留在磁盘作为构建源`);
    assert.ok(!/^v\d/i.test(name) && name !== 'flat-theme.css');
  }
  const bootIdx = html.indexOf('<script src="theme-boot.js"></script>');
  const firstLinkIdx = html.indexOf('<link rel="stylesheet"');
  assert.ok(bootIdx > 0 && firstLinkIdx > bootIdx, 'theme-boot.js 必须在样式表之前同步执行');
  assert.ok(html.indexOf('<script src="dist-web/app.js"></script>') > 0, '主界面应引用打包后的 dist-web/app.js');
});

test('renderer 根目录无遗留 v*.css / flat-theme.css 死文件，且所有根 CSS 均属于构建源或被辅助 HTML 引用', () => {
  const cssFiles = fs.readdirSync(RENDERER).filter((f) => f.endsWith('.css'));
  assert.deepEqual(cssFiles.filter((f) => /^v\d/i.test(f)), []);
  assert.ok(!cssFiles.includes('flat-theme.css'));
  const htmlFiles = fs.readdirSync(RENDERER).filter((f) => f.endsWith('.html'));
  const referenced = new Set();
  for (const hf of htmlFiles) {
    const html = fs.readFileSync(path.join(RENDERER, hf), 'utf8');
    for (const link of collectStylesheetLinks(html)) referenced.add(link);
  }
  for (const cf of cssFiles) {
    assert.ok(EXPECTED_10.includes(cf) || referenced.has(cf), `孤儿样式 ${cf}：既不在构建顺序内也未被任何 HTML 引用`);
  }
});

test('4 个辅助窗口样式表首项仍为 motion.css 且文件齐全', () => {
  for (const name of ['tray-panel.html', 'tray-classic.html', 'widget.html', 'desktop-lyrics.html']) {
    const html = fs.readFileSync(path.join(RENDERER, name), 'utf8');
    const links = collectStylesheetLinks(html);
    assert.equal(links[0], 'motion.css', `${name} 首个样式表应为 motion.css`);
    for (const l of links) assert.ok(fs.existsSync(path.join(RENDERER, l)), `${name} 引用的 ${l} 不存在`);
  }
});

test('backdrop-filter 非 none 规则严格收敛到白名单 3 条（侧栏/顶栏/播放栏 + 打开态浮层菜单 + 打开态弹窗壳）', () => {
  const nonNoneRules = [];
  for (const f of EXPECTED_10) {
    const rules = scanLeafRules(fs.readFileSync(path.join(RENDERER, f), 'utf8'));
    for (const r of rules) {
      const hits = nonNoneBackdropDecls(r.body);
      if (hits.length) nonNoneRules.push({ file: f, selector: r.selector, hits });
    }
  }
  assert.equal(nonNoneRules.length, 3, `只允许 3 条白名单模糊规则，实际 ${nonNoneRules.length}: ${JSON.stringify(nonNoneRules.map((r) => r.selector))}`);
  const splitTop = (sel) => {
    let s = sel.trim();
    if (s.startsWith(':is(') && s.endsWith(')')) s = s.slice(4, -1);
    const out = [];
    let depth = 0;
    let cur = '';
    for (const ch of s) {
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; }
      else cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  };
  const allSelectors = nonNoneRules.flatMap((r) => splitTop(r.selector));
  assert.deepEqual(allSelectors.slice().sort(), WHITELIST_BLUR_SELECTOR_PARTS.slice().sort(), '模糊规则选择器必须与 19 项白名单严格一致（不多不少）');
  // 不允许任何按钮 / 标签 / 列表行 / 搜索框 / 徽章类规则出现非 none 模糊
  for (const r of nonNoneRules) {
    for (const bad of ['.btn', '.chip', '.badge', '.song-row', '.searchfield', '.card', '.tag']) {
      assert.ok(!r.selector.includes(bad), `非白名单元素 ${bad} 不得保留 backdrop-filter`);
    }
  }
});

test('Poweramp 扁平皮肤与性能/关玻璃守卫、隐藏窗口动画暂停、行级 content-visibility 规则齐全', () => {
  const allCss = EXPECTED_10.map((f) => fs.readFileSync(path.join(RENDERER, f), 'utf8')).join('\n');
  const rules = scanLeafRules(allCss);
  const hasRule = (selPart, propRe) => rules.some((r) => r.selector.includes(selPart) && propRe.test(r.body));

  assert.ok(hasRule('data-fairy-theme-kind="poweramp"', /backdrop-filter:\s*none\s*!important/), 'Poweramp none !important 守卫必须存在');
  assert.ok(hasRule('html.perf-mode', /backdrop-filter:\s*none\s*!important/), '.perf-mode none !important 守卫必须存在');
  assert.ok(hasRule('html[data-perf="super"]', /backdrop-filter:\s*none\s*!important/), 'data-perf="super" 守卫必须存在');
  assert.ok(hasRule('html.win-anim-paused', /animation-play-state:\s*paused\s*!important/), '.win-anim-paused 必须暂停 CSS 动画');

  for (const [sel, size] of [['.song-row', '56px'], ['.qp-item', '50px'], ['.dl-item', '116px']]) {
    const exact = rules.filter((r) => r.selector.trim() === sel);
    assert.ok(exact.some((r) => new RegExp(`content-visibility:\\s*auto`).test(r.body)
      && new RegExp(`contain-intrinsic-size:\\s*auto ${size}`).test(r.body)), `${sel} 需要行级 content-visibility: auto 与实测占位高 ${size}`);
  }
  assert.ok(hasRule('[data-perf="super"]', /background-color:\s*rgba\(18,\s*19,\s*24,\s*0\.96\)\s*!important/)
    || hasRule('html.perf-mode', /background-color:\s*rgba\(18,\s*19,\s*24,\s*0\.96\)\s*!important/), '.perf-mode 需有不透明深底色保证文字清晰');
});

test('热补丁白名单包含构建产物 dist-web、js、assets 且不包含已删除补丁文件', () => {
  const list = collectHotpatchInclude(RENDERER);
  assert.ok(list.includes('dist-web'), '热补丁清单必须包含构建目录 dist-web');
  assert.ok(list.includes('js') && list.includes('assets'), '热补丁清单仍需包含 js 与 assets');
  assert.ok(!list.some((x) => /^v\d+\.css$/.test(x) || x === 'flat-theme.css'), '热补丁清单不得包含已删版本补丁');
});

test('安全红线：contextIsolation 开启、nodeIntegration 关闭、未关闭 webSecurity、不默认禁用 GPU', () => {
  // 第二阶段后窗口创建与 IPC 分布在 main/ 下的独立模块中，安全红线对全部主进程模块整体生效
  const mainDir = path.join(ROOT, 'main');
  const mainFiles = fs.readdirSync(mainDir).filter((f) => f.endsWith('.js')).map((f) => path.join(mainDir, f));
  const allMainJs = mainFiles.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  const mainJs = fs.readFileSync(path.join(ROOT, 'main/main.js'), 'utf8');
  assert.ok(!/webSecurity\s*:\s*false/.test(allMainJs), '不得关闭 webSecurity');
  assert.ok(!/nodeIntegration\s*:\s*true/.test(allMainJs), '不得开启 nodeIntegration');
  const ctxIsoProps = [...allMainJs.matchAll(/contextIsolation:\s*true\s*[,\r\n}]/g)];
  const bwConstructions = [...allMainJs.matchAll(/new BrowserWindow\(/g)];
  assert.equal(ctxIsoProps.length, 6, '全部 6 处 BrowserWindow 必须显式 contextIsolation: true');
  assert.equal(bwConstructions.length, 6, 'BrowserWindow 创建点数量应与拆分前一致（6 处）');
  assert.ok(!/appendSwitch\(\s*['"]disable-gpu/.test(allMainJs), '不得默认追加 disable-gpu 启动参数');
  assert.ok(!/appendSwitch\(\s*['"]disable-gpu-compositing/.test(allMainJs), '不得追加 disable-gpu-compositing');
  assert.ok(!/max-old-space-size=96/.test(allMainJs), '不得设置 --max-old-space-size=96');
  // app.disableHardwareAcceleration 只允许出现在 main.js 启动引导的 bootGpuFallback 条件块内
  const disableCalls = [...allMainJs.matchAll(/app\.disableHardwareAcceleration\(\)/g)];
  assert.equal(disableCalls.length, 1, 'app.disableHardwareAcceleration 只保留 1 处 GPU 崩溃回退分支');
  assert.ok(/if\s*\(\s*(?:ctx\.)?bootGpuFallback\s*\)\s*\{\s*try\s*\{\s*app\.disableHardwareAcceleration\(\)/.test(mainJs), 'disableHardwareAcceleration 必须留在 main.js 且受 bootGpuFallback 条件保护');
});
