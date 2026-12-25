import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDesktopWeb, checkWebBuildFresh } from '../../tools/build-web.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Poweramp 独立样式：themes/poweramp.css 全部选择器限定在 poweramp 作用域且无非 none 模糊', () => {
  const css = read('renderer/themes/poweramp.css');
  assert.ok(css.length > 40000, 'poweramp.css 应包含完整 Poweramp 视觉规则');
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  // 遍历顶层规则
  let i = 0, start = 0, count = 0;
  while (i < clean.length) {
    if (clean[i] === '{') {
      const sel = clean.slice(start, i).trim();
      let depth = 1, j = i + 1;
      while (j < clean.length && depth > 0) { if (clean[j] === '{') depth++; else if (clean[j] === '}') depth--; j++; }
      const body = clean.slice(i + 1, j - 1);
      if (!sel.startsWith('@')) {
        assert.ok(sel.includes('data-fairy-theme-kind="poweramp"'), `存在未限定 poweramp 作用域的选择器: ${sel.slice(0, 100)}`);
        assert.ok(!sel.includes(':not([data-fairy-theme-kind="poweramp"])'), `不应混入 :not(poweramp) 玻璃规则: ${sel.slice(0, 100)}`);
        const bfs = Array.from(body.matchAll(/(?:-webkit-)?backdrop-filter\s*:\s*([^;}]+)/gi)).map((m) => m[1].replace('!important', '').trim().toLowerCase());
        assert.ok(bfs.every((v) => !v || v === 'none'), `poweramp.css 不得新增非 none 模糊: ${bfs.join(',')}`);
        count++;
      }
      start = j; i = j;
    } else i++;
  }
  assert.ok(count > 250, `Poweramp 规则数量应充足（实测 ${count}）`);
});

test('Poweramp 与玻璃构建隔离：bundle.css 不再内嵌大段 Poweramp 规则，dist-web/themes/poweramp.css 单独压缩产出且同步', async () => {
  const d = await buildDesktopWeb({ minify: true });
  assert.ok(typeof d.powerampCss === 'string' && d.powerampCss.length > 30000, 'buildDesktopWeb 必须产出压缩后的 powerampCss');
  assert.ok(!d.css.includes('html[data-fairy-theme-kind="poweramp"] #nowplaying.np .np-backdrop'), '默认 bundle.css 不应再内嵌 Poweramp 主界面覆盖规则');
  assert.ok(d.powerampCss.includes('#nowplaying.np .np-backdrop'), '独立 powerampCss 必须保留 Poweramp 主界面规则');
  const disk = path.join(ROOT, 'renderer/dist-web/themes/poweramp.css');
  assert.ok(fs.existsSync(disk), '构建脚本必须生成 renderer/dist-web/themes/poweramp.css');
  const normLf = (s) => String(s).replace(/\r\n/g, '\n');
  assert.equal(normLf(fs.readFileSync(disk, 'utf8')), normLf(d.powerampCss), '磁盘上的 poweramp.css 与源码构建结果一致');
  const mismatches = await checkWebBuildFresh({ target: 'desktop' });
  assert.deepEqual(mismatches, [], '桌面全部构建产物（含 poweramp.css）必须与源码同步');
  // skins.css 仍保留 Poweramp none !important 预算守卫与第三阶段玻璃 Token
  const skins = read('renderer/skins.css');
  assert.ok(skins.includes('data-fairy-theme-kind="poweramp"') && skins.includes('backdrop-filter: none !important'), 'skins.css 必须保留 Poweramp 关模糊守卫');
  assert.ok(skins.includes('--glass-l1-blur: blur(24px) saturate(140%)'), 'skins.css 保留 Design Token');
});

test('Poweramp 样式按需加载器：仅 poweramp 时挂载一次，切回玻璃或其他主题立即移除 <link>', async () => {
  const modUrl = path.resolve(ROOT, 'src/desktop/poweramp-theme.js').replace(/\\/g, '/');
  const { syncPowerampStylesheet, POWERAMP_STYLESHEET_ID, POWERAMP_STYLESHEET_HREF } = await import('file:///' + modUrl + '?t=' + Date.now());

  function makeMockDoc(kind) {
    const elements = new Map();
    const headChildren = [];
    const doc = {
      head: {
        appendChild(el) { el.parentNode = doc.head; headChildren.push(el); elements.set(el.id, el); return el; },
        removeChild(el) { const idx = headChildren.indexOf(el); if (idx >= 0) headChildren.splice(idx, 1); elements.delete(el.id); el.parentNode = null; return el; },
      },
      documentElement: { getAttribute: (k) => (k === 'data-fairy-theme-kind' ? kind : null) },
      createElement(tag) { return { tagName: tag.toUpperCase(), rel: '', id: '', href: '', attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, disabled: false }; },
      getElementById: (id) => elements.get(id) || null,
      _headChildren: headChildren,
      _setKind(k) { kind = k; },
    };
    return doc;
  }

  const doc = makeMockDoc('glass');
  assert.equal(syncPowerampStylesheet(doc), false, '玻璃主题下不挂载 poweramp 样式');
  assert.equal(doc.getElementById(POWERAMP_STYLESHEET_ID), null);

  doc._setKind('poweramp');
  assert.equal(syncPowerampStylesheet(doc), true);
  const link = doc.getElementById(POWERAMP_STYLESHEET_ID);
  assert.ok(link && link.rel === 'stylesheet' && link.href === POWERAMP_STYLESHEET_HREF, 'poweramp 激活时挂载正确 href');
  syncPowerampStylesheet(doc);
  assert.equal(doc._headChildren.length, 1, '重复同步不会重复插入 link（幂等）');

  doc._setKind('glass');
  assert.equal(syncPowerampStylesheet(doc), false);
  assert.equal(doc.getElementById(POWERAMP_STYLESHEET_ID), null, '切回玻璃后 <link> 必须被移除');
  assert.equal(doc._headChildren.length, 0);

  // 源码契约：静态 HTML 不硬编码 poweramp link；桌面入口已 import 加载器
  const html = read('src/desktop/index.html');
  assert.ok(!html.includes('poweramp.css'), 'index.html 不应静态引用 poweramp.css（保持仅 bundle.css 一个 link）');
  const appSrc = read('src/desktop/app.js');
  assert.ok(appSrc.includes("poweramp-theme.js") && appSrc.includes('initPowerampStylesheetLoader'), '桌面入口必须接入 Poweramp 样式加载器');
});
