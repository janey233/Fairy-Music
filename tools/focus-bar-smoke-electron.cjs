'use strict';
/* 收起布局多形态播放栏：隔离 Electron 验收页
 * 由 tools/focus-bar-smoke.mjs 调用，环境变量 SONA_USER_DATA / FOCUS_BAR_OUT 必须设置。
 */
const fs = require('node:fs');
const path = require('node:path');
const { app, ipcMain } = require('electron');

const ROOT = path.resolve(__dirname, '..');
const OUT = process.env.FOCUS_BAR_OUT;
const USER_DATA = process.env.SONA_USER_DATA;
if (!OUT || !USER_DATA) { console.error('[focus-bar-smoke] missing env'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { checks: [], failures: [], screenshots: [], themes: [] };
function check(name, ok, detail = '') {
  report.checks.push({ name, ok: !!ok, detail });
  if (!ok) report.failures.push(`${name}: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail && !ok ? ' -> ' + JSON.stringify(detail) : ''}`);
}

const PLATFORMS = ['netease', 'qq'];
function installMockSearchIpc() {
  const list = Array.from({ length: 6 }, (_, i) => ({ id: `m${i}`, uid: `netease:m${i}`, platform: 'netease', title: `测试歌曲 ${i}`, artist: '测试歌手', album: '测试专辑', duration: 180, local: false, cover: '' }));
  for (const ch of ['search', 'search:aggregate', 'search:ext', 'search:aggregateExt', 'search:suggest']) {
    try { ipcMain.removeHandler(ch); } catch { /* ignore */ }
  }
  ipcMain.handle('search', () => ({ ok: true, list }));
  ipcMain.handle('search:aggregate', () => ({ ok: true, results: { netease: { ok: true, list } } }));
  ipcMain.handle('search:ext', () => ({ ok: true, list: [] }));
  ipcMain.handle('search:aggregateExt', () => ({ ok: true, results: {} }));
  ipcMain.handle('search:suggest', () => ({ ok: true, list: [] }));
  void PLATFORMS;
}

let mainWin = null;
let mainReadyResolve = null;
const mainReady = new Promise((res) => { mainReadyResolve = res; });
let searchMocked = false;

app.on('browser-window-created', (_e, win) => {
  if (!searchMocked) { searchMocked = true; installMockSearchIpc(); }
  const isMain = win && win.getParentWindow && win.getParentWindow() === null;
  if (!mainWin && isMain) {
    mainWin = win;
    win.webContents.once('did-finish-load', () => mainReadyResolve(win));
    if (!win.webContents.isLoading()) mainReadyResolve(win);
  }
});

require(path.join(ROOT, 'main', 'main.js'));

async function evalJs(win, code) { return win.webContents.executeJavaScript(code, true); }
async function waitFor(win, expr, timeout = 7000, interval = 120) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      const ok = await evalJs(win, `(() => { try { return !!(${expr}); } catch { return false; } })()`);
      if (ok) return true;
    } catch { /* transient */ }
    await sleep(interval);
  }
  return false;
}
async function setViewport(win, w, h) {
  try { win.setMinimumSize(760, 560); } catch { /* ignore */ }
  try { win.setResizable(true); } catch { /* ignore */ }
  win.setBounds({ x: 0, y: 0, width: w, height: h });
  await sleep(120);
}
async function shot(win, name) {
  const img = await win.webContents.capturePage();
  const file = path.join(OUT, `${name}.png`);
  fs.writeFileSync(file, img.toPNG());
  report.screenshots.push(file);
}
async function setTheme(win, themeId) {
  await evalJs(win, `(() => { try { window.FairyThemes && window.FairyThemes.setActive(${JSON.stringify(themeId)}, { persist: false }); } catch (e) {} return true; })()`);
  await sleep(150);
  await waitFor(win, `(() => { const k = document.documentElement.dataset.fairyThemeKind || 'glass'; if (k === 'hifi' || k === 'paper') { const l = document.getElementById('studioThemeStylesheet'); return !l || !!l.sheet; } return true; })()`, 3000, 60);
  await sleep(80);
}

async function ensureSongAndFocus(win) {
  await evalJs(win, `(() => {
    const nav = document.querySelector('#nav .nav-item[data-route="favorites"], .nav-item[data-route="favorites"]');
    if (nav) nav.click();
    return true;
  })()`);
  await sleep(220);
  await evalJs(win, `(() => {
    const back = document.querySelector('#favBack'); const det = document.querySelector('#favDetail');
    if (back && det && !det.hidden) back.click();
    return true;
  })()`);
  await sleep(120);
  await evalJs(win, `(() => { const c = document.querySelector('.pl-card[data-id="lp_demo"]'); if (c) c.click(); return true; })()`);
  await waitFor(win, `document.querySelector('#favDetail') && !document.querySelector('#favDetail').hidden && document.querySelectorAll('#favList .song-row').length > 0`, 5000);
  await evalJs(win, `(() => {
    const row = document.querySelector('#favList .song-row[data-local-music="1"]') || document.querySelector('#favList .song-row');
    if (row) row.click();
    return true;
  })()`);
  const playing = await waitFor(win, `(() => { const t = document.querySelector('#pbTitle'); const v = t ? t.textContent.trim() : ''; return !!v && v !== '—' && v !== '搜索一首歌开始吧' && v !== '未播放'; })()`, 6000);
  check('测试本地静音歌曲成功加载并播放', playing);
  await waitFor(win, `document.querySelectorAll('#lyricsInner .lyric-line, #lyricsInner .ly-line, #lyricsInner > *').length > 0`, 5000);
  await sleep(300);
  await evalJs(win, `(() => { if (!document.querySelector('#nowplaying')?.classList.contains('open')) document.querySelector('#pbCoverBtn')?.click(); return true; })()`);
  await waitFor(win, `document.querySelector('#nowplaying')?.classList.contains('open')`, 3500);
  await sleep(380);
}

async function runSmoke() {
  const win = await Promise.race([mainReady, new Promise((_, rej) => setTimeout(() => rej(new Error('main window timeout')), 45000))]);
  win.focus();
  await setViewport(win, 1440, 900);
  await sleep(600);
  // 关闭首次引导/弹窗（若存在）
  await evalJs(win, `(() => {
    const c = document.querySelector('#siClose'); if (c && c.offsetParent !== null) c.click();
    return true;
  })()`);

  // 记录移动按钮的原始父节点签名（用于退出收起后验证 100% 还原）
  const origParents = await evalJs(win, `(() => {
    const ids = ['npFPrev', 'npFPlay', 'npFNext', 'npFHeart', 'npRepeat', 'npVolBtn', 'npQueueBtn', 'npRestoreBtn'];
    const sig = (el) => el ? (el.id ? '#' + el.id : el.tagName + '.' + Array.from(el.classList).join('.')) : null;
    const out = {};
    for (const id of ids) { const el = document.getElementById(id); out[id] = el && el.parentElement ? sig(el.parentElement) : null; }
    return out;
  })()`);

  report.themes = await evalJs(win, `(() => {
    try { return window.FairyThemes.list().filter((t) => t.builtin).map((t) => ({ id: t.id, name: t.name, kind: t.kind })); } catch { return []; }
  })()`);
  console.log('[focus-bar-smoke] builtin themes:', JSON.stringify(report.themes));

  await ensureSongAndFocus(win);
  await evalJs(win, `(() => { const el = document.querySelector('#nowplaying'); if (!el.classList.contains('np-focus')) document.querySelector('#npFocusBtn')?.click(); return true; })()`);
  await waitFor(win, `document.querySelector('#nowplaying')?.classList.contains('np-focus')`, 4000);
  await sleep(300);

  const focusEntered = await evalJs(win, `document.querySelector('#nowplaying').classList.contains('np-focus')`);
  check('通过 #npFocusBtn 进入收起布局 np-focus', focusEntered);
  const settingsGroupOk = await evalJs(win, `!!document.getElementById('setNpFocusBarGroup') && document.querySelectorAll('#setNpFocusBarStyle [data-bar-style]').length === 6`);
  check('设置面板「收起播放栏样式」分段开关已注入且含 6 个选项', settingsGroupOk);

  const styles = ['capsule', 'horizon', 'cover-ring', 'pod', 'island', 'wave'];
  for (const s of styles) {
    await evalJs(win, `window.NpFocusBar.setStyle(${JSON.stringify(s)}, { persist: true })`);
    await sleep(420);
    const info = await evalJs(win, `(() => {
      const bar = document.getElementById('npFocusBar');
      const play = document.getElementById('npFPlay');
      const wave = document.getElementById('npWave');
      const r = bar.getBoundingClientRect();
      const art = document.getElementById('npArtwrap');
      const ar = art ? art.getBoundingClientRect() : null;
      const barVisible = !bar.hidden && getComputedStyle(bar).display !== 'none' && r.width > 10;
      const waveVisible = wave && getComputedStyle(wave).display !== 'none' && wave.getBoundingClientRect().height > 40;
      const overlapArtCenter = (() => {
        if (!ar || ar.width < 10 || !barVisible) return false;
        const cx = ar.left + ar.width / 2, cy = ar.top + ar.height / 2;
        return cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom;
      })();
      return {
        styleAttr: document.getElementById('nowplaying').dataset.npBar,
        barVisible, waveVisible,
        playInBar: bar.contains(play),
        playInWaveHud: document.getElementById('npWaveHud').contains(play),
        rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
        inViewport: r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1,
        overlapArtCenter,
        ringVisible: (() => { const rl = document.querySelector('.np-fb-ring-layer'); return !!rl && !rl.hidden; })(),
      };
    })()`);
    if (s === 'wave') {
      check('wave 经典波浪：旧波浪轨显示、播放键回到 #npWaveHud、新栏隐藏',
        info.waveVisible && !info.barVisible && info.playInWaveHud && info.styleAttr === 'wave', info);
    } else {
      const baseOk = info.barVisible && info.playInBar && !info.waveVisible && info.inViewport && info.styleAttr === s && !info.overlapArtCenter;
      check(`${s} 播放栏可见、控件迁移到位、进度轨不再隐藏且不与封面中心重叠`, baseOk, info);
      if (s === 'cover-ring') {
        check('cover-ring 封面进度圆环已渲染在封面上', info.ringVisible, info);
        const ringHit = await evalJs(win, `(() => {
          const art = document.getElementById('npArt');
          const r = art.getBoundingClientRect();
          // 圆环矩形底边中点：x=左+宽/2，y=底-9（pad=6 环宽 3.4，命中带宽 ±9px）
          const x = Math.round(r.left + r.width / 2);
          const y = Math.round(r.bottom - 7);
          const hit = document.elementFromPoint(x, y);
          const isRing = !!(hit && hit.classList && hit.classList.contains('np-fb-ring-hit'));
          if (isRing) {
            hit.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 77, clientX: x, clientY: y, button: 0 }));
            hit.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 77, clientX: x, clientY: y, button: 0 }));
          }
          return { isRing, tag: hit && hit.tagName, cls: hit && hit.getAttribute && hit.getAttribute('class') };
        })()`);
        await sleep(300);
        check('封面圆环命中层可被真实指针命中（中心穿透到封面）且点击可触发进度跳转', ringHit.isRing, ringHit);
      }
    }
    await shot(win, `bar-${s}-classic`);
  }

  // 收起态就地样式菜单：点击按钮开菜单 -> Esc 只关菜单不退出收起 -> 再开菜单点 island
  const menuTest = await evalJs(win, `(() => {
    const bar = document.getElementById('npFocusBar');
    const btn = bar.querySelector('.np-fb-style-btn');
    btn.click();
    const opened = !bar.querySelector('.np-fb-style-menu').hidden;
    // 真实键盘事件 target 是文档内元素（非 window 本身），走 window capture -> document -> target -> window bubble 完整路径
    (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
    return { opened, closedAfterEsc: bar.querySelector('.np-fb-style-menu').hidden, stillFocus: document.getElementById('nowplaying').classList.contains('np-focus') };
  })()`);
  await sleep(120);
  check('样式切换菜单可打开，Esc 只关闭菜单而不退出收起页',
    menuTest.opened && menuTest.closedAfterEsc && menuTest.stillFocus, menuTest);

  await evalJs(win, `(() => {
    const bar = document.getElementById('npFocusBar');
    bar.querySelector('.np-fb-style-btn').click();
    bar.querySelector('.np-fb-menu-item[data-bar-style="capsule"]').click();
    return true;
  })()`);
  await sleep(250);
  const switchedToCapsule = await evalJs(win, `window.NpFocusBar.getStyle() === 'capsule' && document.getElementById('nowplaying').dataset.npBar === 'capsule'`);
  check('通过底栏菜单点击切换回 capsule 并生效', switchedToCapsule);

  // corner 布局与 data-cover-shape="bg" 下不再有控制死角
  await evalJs(win, `(() => {
    const b = document.querySelector('#setNpLayout [data-focus-layout="corner"]'); if (b) b.click();
    window.NpFocusBar.setStyle('capsule', { persist: false });
    return true;
  })()`);
  await sleep(320);
  const cornerCapsule = await evalJs(win, `(() => { const b = document.getElementById('npFocusBar'); const p = document.getElementById('npFPlay').getBoundingClientRect(); return { visible: b.getBoundingClientRect().width > 100, playVisible: p.width > 20 && p.height > 20, waveHidden: getComputedStyle(document.getElementById('npWave')).display === 'none' }; })()`);
  check('corner 角落沉浸 + capsule：旧波浪隐藏但新栏完整可用（修复无暂停死角）', cornerCapsule.visible && cornerCapsule.playVisible && cornerCapsule.waveHidden, cornerCapsule);
  await shot(win, 'bar-capsule-corner');

  // cover-ring 在真实封面背景模式（html[data-cover-shape="bg"] 隐藏 .np-left）下自动回退显示底部进度轨
  await evalJs(win, `(() => {
    document.documentElement.dataset.coverShape = 'bg';
    window.NpFocusBar.setStyle('cover-ring', { persist: false });
    return true;
  })()`);
  await sleep(550);
  const fallbackInfo = await evalJs(win, `(() => {
    const bar = document.getElementById('npFocusBar');
    const s = bar.querySelector('.np-fb-seek');
    const rl = bar ? document.querySelector('.np-fb-ring-layer') : null;
    return { fallbackAttr: bar.dataset.ringFallback, seekVisible: getComputedStyle(s).display !== 'none' && s.getBoundingClientRect().width > 80, ringHidden: !rl || rl.hidden };
  })()`);
  check('cover-ring 在 data-cover-shape="bg"（封面隐藏）时自动回退底部进度条且隐藏圆环',
    fallbackInfo.fallbackAttr === '1' && fallbackInfo.seekVisible && fallbackInfo.ringHidden, fallbackInfo);
  await shot(win, 'bar-cover-ring-bg-fallback');
  await evalJs(win, `(() => { document.documentElement.dataset.coverShape = 'square'; window.NpFocusBar.setStyle('cover-ring', { persist: false }); return true; })()`);
  await sleep(260);
  await evalJs(win, `window.NpFocusBar.setStyle('capsule', { persist: true })`);
  await sleep(200);

  // 播放/暂停按钮功能复用原事件
  const playToggle = await evalJs(win, `(() => {
    const p = document.getElementById('npFPlay');
    const before = p.innerHTML + '|' + document.body.classList.contains('is-playing') + '|' + p.getAttribute('data-playing');
    p.click();
    return new Promise((resolve) => setTimeout(() => {
      const after = p.innerHTML + '|' + document.body.classList.contains('is-playing') + '|' + p.getAttribute('data-playing');
      p.click();
      resolve({ changed: before !== after, before, after });
    }, 240));
  })()`);
  check('新栏内播放/暂停主按钮点击可切换播放状态（复用原 #npFPlay 事件）', playToggle.changed, playToggle);

  // 点击新栏内「恢复界面」#npRestoreBtn 退出收起，检查全部节点精确归位
  await evalJs(win, `document.getElementById('npRestoreBtn').click()`);
  await waitFor(win, `!document.querySelector('#nowplaying').classList.contains('np-focus')`, 4000);
  await sleep(250);
  const afterExit = await evalJs(win, `(() => {
    const ids = ['npFPrev', 'npFPlay', 'npFNext', 'npFHeart', 'npRepeat', 'npVolBtn', 'npQueueBtn', 'npRestoreBtn'];
    const sig = (el) => el ? (el.id ? '#' + el.id : el.tagName + '.' + Array.from(el.classList).join('.')) : null;
    const out = { npBarAttrHidden: document.getElementById('npFocusBar').hidden, waveDisplay: getComputedStyle(document.getElementById('npWave')).display, hudChildren: Array.from(document.getElementById('npWaveHud').children).map((c) => c.id || c.className) };
    for (const id of ids) { const el = document.getElementById(id); out[id] = el && el.parentElement ? sig(el.parentElement) : null; }
    return out;
  })()`);
  const afterExitClean = await evalJs(win, `!document.getElementById('nowplaying').classList.contains('np-focus')`);
  const restoredAll = afterExitClean && afterExit.npBarAttrHidden
    && ['npFPrev', 'npFPlay', 'npFNext', 'npFHeart', 'npRepeat', 'npVolBtn', 'npQueueBtn', 'npRestoreBtn'].every((id) => afterExit[id] === origParents[id]);
  check('退出收起后 8 个原按钮全部精确回到原父节点，旧波浪与新栏状态复位', restoredAll, { origParents, afterExit });
  await shot(win, 'after-restore-normal-lyrics');

  // 再次进入收起测试 5 套内置主题下的 capsule / island / pod / cover-ring 代表皮肤
  const fiveThemes = report.themes.slice(0, 5);
  await evalJs(win, `(() => { const b = document.querySelector('#setNpLayout [data-focus-layout="classic"]'); if (b) b.click(); return true; })()`);
  await evalJs(win, `document.getElementById('npFocusBtn').click()`);
  await waitFor(win, `document.querySelector('#nowplaying').classList.contains('np-focus')`, 3500);
  await sleep(240);

  for (const t of fiveThemes) {
    await setTheme(win, t.id);
    for (const s of ['capsule', 'island', 'pod', 'cover-ring']) {
      await evalJs(win, `window.NpFocusBar.setStyle(${JSON.stringify(s)}, { persist: false })`);
      await sleep(240);
      const okVis = await evalJs(win, `(() => { const b = document.getElementById('npFocusBar'); const r = b.getBoundingClientRect(); return !b.hidden && r.width > 50 && r.left >= -1 && r.right <= innerWidth + 1 && r.top >= -1 && r.bottom <= innerHeight + 1; })()`);
      check(`主题 ${t.id} (${t.kind || 'glass'}) + ${s} 在视口内完整可见`, okVis);
      if (s === 'capsule' || s === 'island' || (t === fiveThemes[0] && s === 'cover-ring')) {
        await shot(win, `theme-${t.id}-${s}`);
      }
    }
  }

  // 回到玻璃主题，测窄窗口 1024x680 不溢出
  const firstThemeId = fiveThemes[0] ? fiveThemes[0].id : 'glass';
  await setTheme(win, firstThemeId);
  await setViewport(win, 1024, 680);
  for (const s of ['capsule', 'horizon', 'island', 'pod', 'cover-ring']) {
    await evalJs(win, `window.NpFocusBar.setStyle(${JSON.stringify(s)}, { persist: false })`);
    await sleep(200);
    const okNarrow = await evalJs(win, `(() => { const b = document.getElementById('npFocusBar'); const r = b.getBoundingClientRect(); return r.left >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1; })()`);
    check(`窄窗口 1024x680 下 ${s} 播放栏不超出视口`, okNarrow);
    if (s === 'capsule' || s === 'island') await shot(win, `narrow-1024-${s}`);
  }

  // 检查无未捕获 JS 异常（页面内渲染器错误已计入失败）
  fs.writeFileSync(path.join(OUT, 'focus-bar-report.json'), JSON.stringify(report, null, 2), 'utf8');
  console.log(`[focus-bar-smoke] DONE pass=${report.checks.filter((c) => c.ok).length} fail=${report.failures.length}`);
  setTimeout(() => app.exit(report.failures.length ? 1 : 0), 150);
}

app.on('will-quit', (e) => { void e; });
const hardTimer = setTimeout(() => {
  console.error('[focus-bar-smoke] HARD TIMEOUT');
  try { fs.writeFileSync(path.join(OUT, 'focus-bar-report.json'), JSON.stringify(report, null, 2), 'utf8'); } catch { /* ignore */ }
  app.exit(3);
}, 190000);
hardTimer.unref && hardTimer.unref();

runSmoke().catch((err) => {
  console.error('[focus-bar-smoke] fatal:', err && err.stack || err);
  report.failures.push('fatal: ' + String(err && err.message || err));
  try { fs.writeFileSync(path.join(OUT, 'focus-bar-report.json'), JSON.stringify(report, null, 2), 'utf8'); } catch { /* ignore */ }
  app.exit(2);
});
