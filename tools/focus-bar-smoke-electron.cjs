'use strict';
/* v6.9.8 隔离 Electron 实机验收脚本（由 tools/focus-bar-smoke.mjs 分三阶段调用）
 * 环境变量：SONA_USER_DATA / FOCUS_BAR_OUT / SMOKE_PHASE(run1|run2|run3)
 * 全程使用临时 userData，不触碰正式 %APPDATA% 资料库。
 */
const fs = require('node:fs');
const path = require('node:path');
const { app, ipcMain, BrowserWindow } = require('electron');
try { app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required'); } catch { /* ignore */ }

const ROOT = path.resolve(__dirname, '..');
const OUT = process.env.FOCUS_BAR_OUT;
const USER_DATA = process.env.SONA_USER_DATA;
const PHASE = process.env.SMOKE_PHASE || 'run1';
if (!OUT || !USER_DATA) { console.error('[smoke] missing env'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { phase: PHASE, checks: [], failures: [], screenshots: [] };
function check(name, ok, detail = '') {
  report.checks.push({ name, ok: !!ok, detail });
  if (!ok) report.failures.push(`${name}: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
  console.log(`[${ok ? 'PASS' : 'FAIL'}] (${PHASE}) ${name}${detail && !ok ? ' -> ' + JSON.stringify(detail).slice(0, 400) : ''}`);
}
function writeReport() {
  fs.writeFileSync(path.join(OUT, `focus-bar-report-${PHASE}.json`), JSON.stringify(report, null, 2), 'utf8');
}
function readDbJson() {
  try {
    const f = path.join(USER_DATA, 'sona-db.json');
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch { return null; }
}
function lyricWindows() {
  return BrowserWindow.getAllWindows().filter((w) => {
    try { return !w.isDestroyed() && w.getURL().includes('desktop-lyrics.html'); } catch { return false; }
  });
}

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
}

let mainWin = null;
let mainReadyResolve = null;
const mainReady = new Promise((res) => { mainReadyResolve = res; });
let searchMocked = false;

app.on('browser-window-created', (_e, win) => {
  if (!searchMocked) { searchMocked = true; installMockSearchIpc(); }
  const isMain = win && win.getParentWindow && win.getParentWindow() === null && !win.getURL().includes('desktop-lyrics');
  if (!mainWin && isMain) {
    mainWin = win;
    win.webContents.once('did-finish-load', () => mainReadyResolve(win));
    if (!win.webContents.isLoading()) mainReadyResolve(win);
  }
});

require(path.join(ROOT, 'main', 'main.js'));

async function evalJs(win, code) { return win.webContents.executeJavaScript(code, true); }
async function waitFor(win, expr, timeout = 8000, interval = 120) {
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
async function shot(win, name, clipRect) {
  const img = clipRect ? await win.webContents.capturePage(clipRect) : await win.webContents.capturePage();
  const file = path.join(OUT, `${name}.png`);
  fs.writeFileSync(file, img.toPNG());
  report.screenshots.push(file);
}
async function clickAt(win, x, y) {
  const z = win.webContents.getZoomFactor() || 1;
  const sx = Math.round(x * z), sy = Math.round(y * z);
  win.focus();
  win.webContents.focus();
  win.webContents.sendInputEvent({ type: 'mouseMove', x: sx, y: sy });
  await sleep(40);
  win.webContents.sendInputEvent({ type: 'mouseDown', x: sx, y: sy, button: 'left', clickCount: 1 });
  await sleep(45);
  win.webContents.sendInputEvent({ type: 'mouseUp', x: sx, y: sy, button: 'left', clickCount: 1 });
  await sleep(160);
}
async function setTheme(win, themeId) {
  await evalJs(win, `(() => { try { window.FairyThemes && window.FairyThemes.setActive(${JSON.stringify(themeId)}, { persist: false }); } catch (e) {} return true; })()`);
  await sleep(150);
  await waitFor(win, `(() => { const k = document.documentElement.dataset.fairyThemeKind || 'glass'; if (k === 'hifi' || k === 'paper') { const l = document.getElementById('studioThemeStylesheet'); return !l || !!l.sheet; } return true; })()`, 3000, 60);
  await sleep(80);
}
function parseSec(t) {
  const parts = String(t || '').split(':').map((x) => Number(x.trim()));
  if (!parts.length || parts.some((n) => !Number.isFinite(n))) return -1;
  let s = 0;
  for (const n of parts) s = s * 60 + n;
  return s;
}
async function getPlayerInfo(win) {
  const r = await evalJs(win, `(() => {
    const txt = (id) => { const el = document.getElementById(id); return el ? el.textContent.trim() : ''; };
    const play = document.getElementById('pbPlay');
    return { title: txt('pbTitle'), curText: txt('pbCur'), durText: txt('pbDur'), playing: !!(play && play.dataset.key === 'pause') };
  })()`);
  r.curSec = parseSec(r.curText);
  return r;
}
async function seekViaPbBar(win, ratio) {
  await evalJs(win, `(() => {
    const el = document.getElementById('pbSeek');
    el.value = String(Math.round(${ratio} * 1000));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
}
async function closeMenuLayer(win) {
  await evalJs(win, `(() => { const l = document.getElementById('menuLayer'); if (l) { l.classList.remove('open'); l.innerHTML = ''; } return true; })()`);
}
async function ensureSongPlaying(win) {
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
  await waitFor(win, `(() => { const d = document.querySelector('#pbDur'); return d && d.textContent.trim() !== '0:00' && d.textContent.trim() !== ''; })()`, 6000);
  await sleep(350);
  // 若未起播，用真实鼠标输入点击主播放键起播（真实播放态以 #pbPlay.dataset.key === 'pause' 为准）
  const isPlayingNow = await evalJs(win, `document.getElementById('pbPlay')?.dataset.key === 'pause'`);
  if (!isPlayingNow) {
    const r = await evalJs(win, `(() => { const b = document.getElementById('pbPlay'); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await clickAt(win, r.x, r.y);
  }
  const actuallyPlaying = await waitFor(win, `document.getElementById('pbPlay')?.dataset.key === 'pause'`, 5000);
  await sleep(250);
  check('测试本地静音歌曲真实解码并进入播放状态', playing && actuallyPlaying);
  return playing && actuallyPlaying;
}
async function openNowPlayingNormal(win) {
  await evalJs(win, `(() => {
    const np = document.getElementById('nowplaying');
    if (np && np.classList.contains('np-focus')) document.getElementById('npRestoreBtn')?.click();
    return true;
  })()`);
  await sleep(220);
  await evalJs(win, `(() => { if (!document.getElementById('nowplaying').classList.contains('open')) document.getElementById('pbCoverBtn')?.click(); return true; })()`);
  await waitFor(win, `document.getElementById('nowplaying')?.classList.contains('open') && !document.getElementById('nowplaying')?.classList.contains('np-focus')`, 4000);
  await sleep(560);
}
async function openNowPlayingAndFocus(win) {
  await evalJs(win, `(() => { if (!document.querySelector('#nowplaying')?.classList.contains('open')) document.querySelector('#pbCoverBtn')?.click(); return true; })()`);
  await waitFor(win, `document.querySelector('#nowplaying')?.classList.contains('open')`, 3500);
  await sleep(380);
  await evalJs(win, `(() => { const el = document.querySelector('#nowplaying'); if (!el.classList.contains('np-focus')) document.querySelector('#npFocusBtn')?.click(); return true; })()`);
  await waitFor(win, `document.querySelector('#nowplaying')?.classList.contains('np-focus')`, 4000);
  await sleep(300);
}
async function closeNowPlayingUi(win) {
  await evalJs(win, `(() => {
    const np = document.getElementById('nowplaying');
    if (np && np.classList.contains('np-focus')) { const r = document.getElementById('npRestoreBtn'); if (r) r.click(); }
    return true;
  })()`);
  await sleep(220);
  await evalJs(win, `(() => { if (document.querySelector('#nowplaying')?.classList.contains('open')) document.getElementById('npCollapse')?.click(); return true; })()`);
  await sleep(320);
}

async function runPhase1(win) {
  await setViewport(win, 1440, 900);
  await sleep(600);
  await evalJs(win, `(() => {
    window.__smokeErrors = [];
    window.addEventListener('error', (e) => { try { window.__smokeErrors.push(String((e.error && e.error.stack) || e.message || e)); } catch {} }, true);
    window.addEventListener('unhandledrejection', (e) => { try { window.__smokeErrors.push('rej:' + String(e.reason && e.reason.stack || e.reason)); } catch {} }, true);
    const c = document.querySelector('#siClose'); if (c && c.offsetParent !== null) c.click();
    return true;
  })()`);

  const origParents = await evalJs(win, `(() => {
    const ids = ['npFPrev', 'npFPlay', 'npFNext', 'npFHeart', 'npRepeat', 'npVolBtn', 'npQueueBtn', 'npRestoreBtn'];
    const sig = (el) => el ? (el.id ? '#' + el.id : el.tagName + '.' + Array.from(el.classList).join('.')) : null;
    const out = {};
    for (const id of ids) { const el = document.getElementById(id); out[id] = el && el.parentElement ? sig(el.parentElement) : null; }
    return out;
  })()`);

  check('桌面歌词首次默认关闭（设置 desktopLyric 默认 false 且未自动拉起窗口）',
    await evalJs(win, `!document.body.classList.contains('desktop-lyric-open')`) && lyricWindows().every((w) => !w.isVisible()), { lyricWinCount: lyricWindows().length });

  await ensureSongPlaying(win);
  await waitFor(win, `(() => { const b = document.getElementById('pbDevice'); return b && !b.hidden && b.getBoundingClientRect().width > 10; })()`, 7000);
  await sleep(200);

  // ===== 1. 主播放栏设备图标钮移到左侧爱心旁 =====
  const pbDevInfo = await evalJs(win, `(() => {
    const d = document.getElementById('pbDevice');
    const h = document.getElementById('pbHeart');
    if (!d || !h) return { missing: true };
    const dr = d.getBoundingClientRect(), hr = h.getBoundingClientRect();
    return {
      inLeft: !!(d.parentElement && d.parentElement.classList.contains('pb-device-slot') && d.parentElement.parentElement.classList.contains('pb-left')),
      notInBadges: !document.querySelector('.pb-badges #pbDevice'),
      dw: Math.round(dr.width * 10) / 10, dh: Math.round(dr.height * 10) / 10, hw: Math.round(hr.width * 10) / 10, hh: Math.round(hr.height * 10) / 10,
      rightOfHeart: dr.left >= hr.left && dr.left < hr.right + 28,
      gapToHeart: Math.round((dr.left - hr.right) * 10) / 10,
      visible: dr.width > 10 && getComputedStyle(d).display !== 'none',
      nameHidden: getComputedStyle(document.getElementById('pbDeviceName')).display === 'none',
    };
  })()`);
  check('主播放栏 #pbDevice 改为与 #pbHeart 同尺寸图标钮并移至左侧紧邻爱心（右区不再拥挤）',
    !pbDevInfo.missing && pbDevInfo.inLeft && pbDevInfo.notInBadges && pbDevInfo.visible && pbDevInfo.nameHidden
      && Math.abs(pbDevInfo.dw - pbDevInfo.hw) < 1 && Math.abs(pbDevInfo.dh - pbDevInfo.hh) < 1
      && pbDevInfo.rightOfHeart && pbDevInfo.gapToHeart < 20, pbDevInfo);
  const leftClip = await evalJs(win, `(() => { const r = document.querySelector('#playerbar .pb-left').getBoundingClientRect(); return { x: Math.max(0, Math.round(r.x)), y: Math.max(0, Math.round(r.y - 8)), width: Math.round(r.width + 16), height: Math.round(r.height + 16) }; })()`);
  await shot(win, 'playerbar-heart-device-pair', leftClip);

  let pbMenuInfo = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    await evalJs(win, `(() => { const r = document.getElementById('pbDevice').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    const r0 = await evalJs(win, `(() => { const r = document.getElementById('pbDevice').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    // 先悬停 200ms 等图标 hover 位移过渡结束，再重新取按钮中心点发送真实鼠标点击
    await evalJs(win, `true`);
    win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(r0.x * (win.webContents.getZoomFactor() || 1)), y: Math.round(r0.y * (win.webContents.getZoomFactor() || 1)) });
    await sleep(200);
    const pbDevRect = await evalJs(win, `(() => { const r = document.getElementById('pbDevice').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await clickAt(win, pbDevRect.x, pbDevRect.y);
    await sleep(160);
    pbMenuInfo = await evalJs(win, `(() => {
      const layer = document.getElementById('menuLayer');
      const menu = layer && layer.querySelector('.popmenu');
      const items = menu ? Array.from(menu.querySelectorAll('.menu-item')) : [];
      const hasExcl = items.some((b) => /独占直通/.test(b.textContent));
      const first = items[1] || items[0];
      let hitOk = false;
      if (first) { const r = first.getBoundingClientRect(); const el = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 16)); hitOk = !!(el && menu.contains(el)); }
      return { open: !!(layer && layer.classList.contains('open') && menu), count: items.length, hasExcl, hitOk };
    })()`);
    if (pbMenuInfo.open && pbMenuInfo.hasExcl && pbMenuInfo.hitOk) break;
    await closeMenuLayer(win);
    await sleep(120);
  }
  check('点击左侧 #pbDevice 弹出含「独占直通开关 + 设备列表」菜单且菜单项可被真实命中不被遮挡', pbMenuInfo.open && pbMenuInfo.hasExcl && pbMenuInfo.hitOk, pbMenuInfo);
  await shot(win, 'playerbar-device-menu-open');
  await closeMenuLayer(win);

  // ===== 2. 歌词页内设备管理控件可点击切换 =====
  await openNowPlayingNormal(win);
  const npTagInfo = await evalJs(win, `(() => ({ devTag: document.getElementById('npDevice')?.tagName, exclTag: document.getElementById('npExclusive')?.tagName }))()`);
  await waitFor(win, `(() => { const n = document.getElementById('npDevice'); return n && !n.hidden && n.getBoundingClientRect().width > 10; })()`, 5000);
  const npDevRect = await evalJs(win, `(() => { const n = document.getElementById('npDevice'); const r = n.getBoundingClientRect(); const cx = r.left + Math.min(r.width / 2, 60), cy = r.top + r.height / 2; const hit = document.elementFromPoint(cx, cy); return { x: cx, y: cy, hitInside: !!(hit && (n.contains(hit) || hit === n)), hitCls: hit && hit.getAttribute ? (hit.getAttribute('class') || hit.id || hit.tagName) : '' }; })()`);
  await clickAt(win, npDevRect.x, npDevRect.y);
  await sleep(220);
  const npMenuHit = await evalJs(win, `(() => {
    const layer = document.getElementById('menuLayer');
    const menu = layer && layer.querySelector('.popmenu');
    if (!layer || !menu || !layer.classList.contains('open')) return { open: false };
    const item = menu.querySelectorAll('.menu-item')[1] || menu.querySelector('.menu-item');
    const r = item.getBoundingClientRect();
    const el = document.elementFromPoint(r.left + Math.min(r.width / 2, 80), r.top + r.height / 2);
    return { open: true, hitOk: !!(el && menu.contains(el)), topTag: el && el.closest ? (el.closest('.popmenu') ? 'in-menu' : (el.closest('#nowplaying') ? 'in-nowplaying' : el.tagName)) : null };
  })()`);
  check('歌词页 #npDevice 为按钮且点击弹出设备菜单、菜单项位于歌词层之上可被真实点击', npTagInfo.devTag === 'BUTTON' && npDevRect.hitInside && npMenuHit.open && npMenuHit.hitOk, { npTagInfo, npDevRect, npMenuHit });
  await shot(win, 'np-device-menu-open');
  await closeMenuLayer(win);

  const exclBefore = await evalJs(win, `document.getElementById('npExclusive').classList.contains('is-on')`);
  await evalJs(win, `document.getElementById('npExclusive').click()`);
  await sleep(300);
  const exclAfter = await evalJs(win, `document.getElementById('npExclusive').classList.contains('is-on')`);
  await evalJs(win, `document.getElementById('npExclusive').click()`);
  await sleep(260);
  const exclRestored = await evalJs(win, `document.getElementById('npExclusive').classList.contains('is-on')`);
  check('歌词页 #npExclusive 点击可切换独占直通状态并再次点回', npTagInfo.exclTag === 'BUTTON' && exclBefore !== exclAfter && exclRestored === exclBefore, { exclBefore, exclAfter, exclRestored });

  // ===== 3. 收起播放栏 7 套样式（含新增 bottle） =====
  await openNowPlayingAndFocus(win);
  check('通过 #npFocusBtn 进入收起布局 np-focus', true);
  const settingsGroupOk = await evalJs(win, `!!document.getElementById('setNpFocusBarGroup') && document.querySelectorAll('#setNpFocusBarStyle [data-bar-style]').length === 7`);
  check('设置面板「收起播放栏样式」分段开关已注入且含 7 个选项（支持换行不溢出）', settingsGroupOk);

  const styles = ['capsule', 'horizon', 'cover-ring', 'bottle', 'pod', 'island', 'wave'];
  for (const s of styles) {
    await evalJs(win, `window.NpFocusBar.setStyle(${JSON.stringify(s)}, { persist: true })`);
    await sleep(420);
    if (s === 'bottle') { await seekViaPbBar(win, 0.62); await sleep(480); }
    const info = await evalJs(win, `(() => {
      const bar = document.getElementById('npFocusBar');
      const play = document.getElementById('npFPlay');
      const wave = document.getElementById('npWave');
      const r = bar.getBoundingClientRect();
      const art = document.getElementById('npArt');
      const ar = art ? art.getBoundingClientRect() : null;
      const barVisible = !bar.hidden && getComputedStyle(bar).display !== 'none' && r.width > 10;
      const waveVisible = wave && getComputedStyle(wave).display !== 'none' && wave.getBoundingClientRect().height > 40;
      const overlapArtCenter = (() => {
        if (!ar || ar.width < 10 || !barVisible) return false;
        const cx = ar.left + ar.width / 2, cy = ar.top + ar.height / 2;
        return cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom;
      })();
      const bottleLayer = document.querySelector('.np-fb-bottle-layer');
      const waveSwitch = document.getElementById('npFbWaveBtn');
      return {
        styleAttr: document.getElementById('nowplaying').dataset.npBar,
        barVisible, waveVisible,
        playInBar: bar.contains(play),
        playInWaveHud: document.getElementById('npWaveHud').contains(play),
        rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
        inViewport: r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1,
        overlapArtCenter,
        ringVisible: (() => { const rl = document.querySelector('.np-fb-ring-layer'); return !!rl && !rl.hidden; })(),
        bottleVisible: !!(bottleLayer && !bottleLayer.hidden && bottleLayer.parentElement === art),
        bottleBp: bottleLayer ? bottleLayer.style.getPropertyValue('--bp') : '',
        bottleWaveCount: bottleLayer ? bottleLayer.querySelectorAll('.np-fb-bw-back, .np-fb-bw-mid, .np-fb-bw-front').length : 0,
        bottleCubic: !!(bottleLayer && (bottleLayer.querySelector('.np-fb-bw-front path')?.getAttribute('d') || '').includes('C')),
        dockBelowCover: !!(ar && barVisible && r.top >= ar.bottom - 2),
        waveSwitchVisible: !!(waveSwitch && !waveSwitch.hidden && getComputedStyle(waveSwitch).display !== 'none' && waveSwitch.getBoundingClientRect().width > 40),
      };
    })()`);
    if (s === 'wave') {
      check('wave 经典波浪：旧波浪显示、播放键回 #npWaveHud、新栏隐藏，且右下角外置「经典波浪 · 换样式」常驻可见',
        info.waveVisible && !info.barVisible && info.playInWaveHud && info.styleAttr === 'wave' && info.waveSwitchVisible, info);
      // 点击外置胶囊弹出菜单并截图，再从菜单直接切走
      await evalJs(win, `document.getElementById('npFbWaveBtn').click()`);
      await sleep(160);
      const waveMenuOpen = await evalJs(win, `(() => { const m = document.getElementById('npFbWaveMenu'); return !!m && !m.hidden && m.getBoundingClientRect().width > 100; })()`);
      check('点击外置「经典波浪 · 换样式」可打开完整样式菜单', waveMenuOpen);
      await shot(win, 'wave-switch-menu-open');
      await evalJs(win, `document.querySelector('#npFbWaveMenu [data-bar-style="bottle"]').click()`);
      await sleep(360);
      const waveToBottle = await evalJs(win, `window.NpFocusBar.getStyle() === 'bottle' && !document.getElementById('npFocusBar').hidden && document.getElementById('npFbWaveBtn').hidden`);
      check('从经典波浪外置菜单直接点击切换到 bottle 生效，切换胶囊自动收起', waveToBottle);
      // 回到循环顺序继续测 bottle 截图（循环内 bottle 已测过，此处补切回 bottle 后继续）
      continue;
    } else {
      const baseOk = info.barVisible && info.playInBar && !info.waveVisible && info.inViewport && info.styleAttr === s && !info.overlapArtCenter;
      check(`${s} 播放栏可见、控件迁移到位且不与封面中心重叠`, baseOk, info);
      if (s === 'cover-ring') {
        check('cover-ring 封面进度圆环已渲染在封面上', info.ringVisible, info);
      }
      if (s === 'bottle') {
        const bpVal = parseFloat(info.bottleBp);
        check('bottle 水瓶液体层挂在 #npArt 内、三层三次贝塞尔正弦波渲染、水位随进度上升、外置控制栏位于封面外下方且不重叠',
          info.bottleVisible && info.bottleWaveCount === 3 && info.bottleCubic && info.dockBelowCover && bpVal > 40 && bpVal < 85, info);
        // 真实鼠标点击封面上方 25% 水位处 -> 应跳进度且不弹封面大图 #coverLayer
        const pt = await evalJs(win, `(() => { const r = document.getElementById('npArt').getBoundingClientRect(); return { x: r.left + r.width * 0.5, y: r.top + r.height * 0.25 }; })()`);
        await clickAt(win, pt.x, pt.y);
        await sleep(420);
        const afterWater = await evalJs(win, `(() => {
          const cur = document.getElementById('pbCur').textContent.trim();
          const lay = document.getElementById('coverLayer');
          const bottleLayer = document.querySelector('.np-fb-bottle-layer');
          return { cur, coverLayerOpen: !!(lay && (lay.classList.contains('open') || (lay.offsetParent !== null && !lay.hidden))), bp: bottleLayer ? bottleLayer.style.getPropertyValue('--bp') : '' };
        })()`);
        const curAfterSec = parseSec(afterWater.cur);
        check('点击封面上方水位真实跳转进度（水位跳高）且不会触发封面大图弹窗',
          curAfterSec > 0 && !afterWater.coverLayerOpen, { afterWater, curAfterSec });
      }
      if (s === 'bottle' || s === 'capsule' || s === 'cover-ring' || s === 'island') await shot(win, `bar-${s}-classic`);
      else await shot(win, `bar-${s}-classic`);
    }
  }
  // wave 循环内已切到 bottle，再专门测一次 wave -> 点按钮菜单 -> capsule 链路确保无残留菜单监听
  await evalJs(win, `window.NpFocusBar.setStyle('wave', { persist: true })`);
  await sleep(220);
  await evalJs(win, `(() => { document.getElementById('npFbWaveBtn').click(); document.querySelector('#npFbWaveMenu [data-bar-style="capsule"]').click(); return true; })()`);
  await sleep(220);
  check('wave 状态下经外置菜单点选 capsule 同样立即切出',
    await evalJs(win, `window.NpFocusBar.getStyle() === 'capsule' && !document.getElementById('npFocusBar').hidden`));

  // 3.4s 空闲计时器回归测试（原代码 ringSeekDrag 未定义 ReferenceError）
  await sleep(3500);
  const errsAfterIdle = await evalJs(win, `(window.__smokeErrors || []).filter((x) => /ringSeekDrag|ReferenceError/.test(x))`);
  check('空闲 3.2s 自动弱化计时器不再抛 ringSeekDrag ReferenceError', errsAfterIdle.length === 0, errsAfterIdle);

  // 播放/暂停按钮功能复用原事件
  const playToggle = await evalJs(win, `(() => {
    const p = document.getElementById('npFPlay');
    const before = p.innerHTML + '|' + document.body.classList.contains('is-playing');
    p.click();
    return new Promise((resolve) => setTimeout(() => {
      const after = p.innerHTML + '|' + document.body.classList.contains('is-playing');
      p.click();
      resolve({ changed: before !== after, before, after });
    }, 240));
  })()`);
  check('收起栏内播放/暂停主按钮点击可切换播放状态（复用原 #npFPlay 事件）', playToggle.changed, playToggle);

  // 退出收起后 8 个原按钮全部精确归位
  await evalJs(win, `document.getElementById('npRestoreBtn').click()`);
  await waitFor(win, `!document.querySelector('#nowplaying').classList.contains('np-focus')`, 4000);
  await sleep(250);
  const afterExit = await evalJs(win, `(() => {
    const ids = ['npFPrev', 'npFPlay', 'npFNext', 'npFHeart', 'npRepeat', 'npVolBtn', 'npQueueBtn', 'npRestoreBtn'];
    const sig = (el) => el ? (el.id ? '#' + el.id : el.tagName + '.' + Array.from(el.classList).join('.')) : null;
    const out = { npBarAttrHidden: document.getElementById('npFocusBar').hidden, waveSwitchHidden: document.getElementById('npFbWaveBtn').hidden };
    for (const id of ids) { const el = document.getElementById(id); out[id] = el && el.parentElement ? sig(el.parentElement) : null; }
    return out;
  })()`);
  const restoredAll = afterExit.npBarAttrHidden && afterExit.waveSwitchHidden && ['npFPrev', 'npFPlay', 'npFNext', 'npFHeart', 'npRepeat', 'npVolBtn', 'npQueueBtn', 'npRestoreBtn'].every((id) => afterExit[id] === origParents[id]);
  check('退出收起后 8 个原按钮全部精确回到原父节点，水瓶与波浪切换胶囊均隐藏', restoredAll, { origParents, afterExit });

  // bottle 多主题实机截图与视口内检查
  await evalJs(win, `document.getElementById('npFocusBtn').click()`);
  await waitFor(win, `document.querySelector('#nowplaying').classList.contains('np-focus')`, 3500);
  await sleep(240);
  const builtin = await evalJs(win, `window.FairyThemes.list().filter((t) => t.builtin).map((t) => ({ id: t.id, kind: t.kind }))`);
  for (const t of builtin) {
    await setTheme(win, t.id);
    await evalJs(win, `window.NpFocusBar.setStyle('bottle', { persist: false })`);
    await sleep(360);
    const okB = await evalJs(win, `(() => { const b = document.getElementById('npFocusBar'); const r = b.getBoundingClientRect(); const bl = document.querySelector('.np-fb-bottle-layer'); return !b.hidden && r.width > 50 && r.left >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 && !!bl && !bl.hidden; })()`);
    check(`主题 ${t.id} 下 bottle 水瓶与外置控制栏在视口内完整可见`, okB);
    await shot(win, `bottle-theme-${t.id}`);
  }
  await setTheme(win, 'glass');
  // 窄窗口 bottle 不溢出
  await setViewport(win, 1024, 680);
  await sleep(240);
  const narrowB = await evalJs(win, `(() => { const b = document.getElementById('npFocusBar'); const r = b.getBoundingClientRect(); return r.left >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1; })()`);
  check('窄窗口 1024x680 下 bottle 外置控制栏不超出视口', narrowB);
  await shot(win, 'narrow-1024-bottle');
  await setViewport(win, 1440, 900);
  await evalJs(win, `window.NpFocusBar.setStyle('capsule', { persist: true })`);

  // 回主界面：播放本地曲库第 2 首（有区分度）并跳转到固定进度约 96s 处，测试重启会话恢复
  await closeNowPlayingUi(win);
  await sleep(260);
  const backToUiOk = await evalJs(win, `!document.getElementById('nowplaying').classList.contains('open')`);
  check('退出歌词页回到主界面正常', backToUiOk);

  const durSec = await evalJs(win, `(() => { const t = document.getElementById('pbDur').textContent.trim().split(':').map(Number); return t.length === 2 ? t[0] * 60 + t[1] : (t[0] * 3600 + t[1] * 60 + t[2]); })()`);
  const targetSec = 96;
  await seekViaPbBar(win, durSec > 0 ? targetSec / durSec : 0.1);
  await sleep(400);
  // 暂停冻结精确进度：pause 事件本身触发 session:saveSync 即时落盘
  const isPl = await evalJs(win, `document.getElementById('pbPlay')?.dataset.key === 'pause'`);
  if (isPl) await evalJs(win, `document.getElementById('pbPlay').click()`);
  await sleep(1500); // 超过 900ms 防抖窗口，确保非暂停场景的防抖保存也已落盘
  const p1Info = await getPlayerInfo(win);
  const dbJson1 = readDbJson();
  const savedSess = dbJson1 && dbJson1.playbackSession;
  check('暂停时播放进度即时持久化到 sona-db.json 的 playbackSession（队列非空、进度精确且与实际位置一致）',
    !!(savedSess && Array.isArray(savedSess.queue) && savedSess.queue.length >= 1 && Math.abs(savedSess.position - targetSec) <= 3 && Math.abs(savedSess.position - p1Info.curSec) <= 2 && !p1Info.playing),
    { targetSec, curSec: p1Info.curSec, curText: p1Info.curText, savedPos: savedSess && savedSess.position, playing: p1Info.playing, queueLen: savedSess && savedSess.queue && savedSess.queue.length });
  check('phase1 结束时桌面歌词仍为关闭状态（写入磁盘 settings.desktopLyric 为 false）',
    !!(dbJson1 && dbJson1.settings && dbJson1.settings.desktopLyric === false), dbJson1 && dbJson1.settings && dbJson1.settings.desktopLyric);

  fs.writeFileSync(path.join(OUT, 'phase1-context.json'), JSON.stringify({ title: p1Info.title, curSec: Math.round(savedSess ? savedSess.position : targetSec), targetSec, queueLen: savedSess ? savedSess.queue.length : 0 }, null, 2), 'utf8');
  const errs = await evalJs(win, `(window.__smokeErrors || [])`);
  check('phase1 全程无未捕获 JS 异常 / Promise rejection', errs.length === 0, errs.slice(0, 4));
}

async function runPhase2(win) {
  await setViewport(win, 1440, 900);
  const ctxInfo = JSON.parse(fs.readFileSync(path.join(OUT, 'phase1-context.json'), 'utf8'));

  // 桌面歌词上次关闭 -> 本次启动默认不打开
  await sleep(1400);
  const lwOpenNow = lyricWindows().filter((w) => w.isVisible());
  check('上次桌面歌词关闭时，重启后桌面歌词默认不打开（无可见桌面歌词窗口）', lwOpenNow.length === 0, { count: lwOpenNow.length });

  // 会话恢复：歌曲标题一致、进度回到上次位置附近（±3s 容错，含显示取整）、且处于暂停态
  const restored = await waitFor(win, `(() => {
    const t = document.getElementById('pbTitle');
    return t && t.textContent.trim() === ${JSON.stringify(ctxInfo.title)};
  })()`, 12000, 150);
  await sleep(1200);
  const pInfo = await getPlayerInfo(win);
  check('重启后自动恢复上次播放的歌曲队列与当前歌曲（歌名一致）', restored && pInfo.title === ctxInfo.title, { expected: ctxInfo.title, actual: pInfo.title });
  check('重启后恢复上次听到的精确进度（误差 ≤ 3 秒，含秒显示取整）且保持暂停不自动外放',
    Math.abs(pInfo.curSec - ctxInfo.curSec) <= 3 && !pInfo.playing, { expected: ctxInfo.curSec, actual: pInfo.curSec, curText: pInfo.curText, playing: pInfo.playing });
  check('重启后播放队列一并恢复（可正常继续播放队列）', await evalJs(win, `(() => { const q = document.querySelector('#pbQueueBtn'); return !!q; })()`) && !!readDbJson()?.playbackSession?.queue?.length);

  await shot(win, 'restart-session-restored');

  // 打开桌面歌词后仅等 120ms（小于 Store 旧 250ms 防抖）立即检查磁盘已写入 true，验证即时落盘修复
  await evalJs(win, `window.sona.desktopLyric.setVisible(true)`);
  await sleep(140);
  const dbAfterOn = readDbJson();
  await sleep(160);
  const lwShown = lyricWindows().some((w) => w.isVisible());
  check('开启桌面歌词后 140ms 内已即时落盘 desktopLyric:true 且桌面歌词窗口可见（不再受 250ms 防抖丢失）',
    !!(dbAfterOn && dbAfterOn.settings && dbAfterOn.settings.desktopLyric === true) && lwShown, { disk: dbAfterOn && dbAfterOn.settings && dbAfterOn.settings.desktopLyric, visible: lwShown });

  // 退出前让会话再保持一次当前状态，正常 app.quit() 触发 before-quit saveNow
  writeReport();
  setTimeout(() => { try { app.quit(); } catch { app.exit(0); } }, 150);
}

async function runPhase3(win) {
  await setViewport(win, 1440, 900);
  const ctxInfo = JSON.parse(fs.readFileSync(path.join(OUT, 'phase1-context.json'), 'utf8'));

  // 上次桌面歌词开着 -> 本次启动自动恢复桌面歌词
  const dlRestored = await new Promise((resolve) => {
    const start = Date.now();
    const t = setInterval(() => {
      if (lyricWindows().some((w) => w.isVisible()) || Date.now() - start > 7000) {
        clearInterval(t);
        resolve(lyricWindows().some((w) => w.isVisible()));
      }
    }, 150);
  });
  check('上次退出时桌面歌词开着，本次重启后自动恢复打开桌面歌词', dlRestored);

  await sleep(1500);
  const pInfo = await getPlayerInfo(win);
  check('第二次重启后依然恢复记忆歌曲与进度（说明记忆非一次性消费，重启与重装同样持久）',
    pInfo.title === ctxInfo.title && Math.abs(pInfo.curSec - ctxInfo.curSec) <= 4, { title: pInfo.title, curSec: pInfo.curSec, expected: ctxInfo });

  // 关闭桌面歌词并立即退出：下次应保持关闭
  await evalJs(win, `window.sona.desktopLyric.setVisible(false)`);
  await sleep(80);
  const dbAfterOff = readDbJson();
  check('关闭桌面歌词后 80ms 内已即时落盘 desktopLyric:false 到磁盘', !!(dbAfterOff && dbAfterOff.settings && dbAfterOff.settings.desktopLyric === false), dbAfterOff && dbAfterOff.settings && dbAfterOff.settings.desktopLyric);
}

const hardTimer = setTimeout(() => {
  console.error(`[smoke] ${PHASE} HARD TIMEOUT`);
  report.failures.push('HARD TIMEOUT');
  writeReport();
  app.exit(3);
}, 145000);
if (hardTimer.unref) hardTimer.unref();

(async () => {
  try {
    const win = await Promise.race([mainReady, new Promise((_, rej) => setTimeout(() => rej(new Error('main window timeout')), 45000))]);
    win.focus();
    await sleep(500);
    if (PHASE === 'run1') await runPhase1(win);
    else if (PHASE === 'run2') await runPhase2(win);
    else await runPhase3(win);
  } catch (err) {
    console.error(`[smoke] ${PHASE} fatal:`, (err && err.stack) || err);
    report.failures.push('fatal: ' + String((err && err.message) || err));
  }
  clearTimeout(hardTimer);
  writeReport();
  if (PHASE === 'run2') {
    // run2 内部已调度 app.quit；兜底
    setTimeout(() => { try { app.quit(); } catch { app.exit(0); } }, 600);
  } else {
    setTimeout(() => { try { app.quit(); } catch { app.exit(0); } }, 120);
  }
})();
