'use strict';
// 第二阶段行为等价重构拆分自 main/main.js：桌面歌词窗口生命周期、缩放透明度、排版位置、锁定与桌面快捷键。
// 跨模块共享状态与函数统一通过 ctx 访问；require 均为 Node 模块缓存中的同一实例。
const { app, BrowserWindow, ipcMain, shell, dialog, Menu, session, screen, globalShortcut, Tray, nativeImage, nativeTheme, desktopCapturer, clipboard } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { StreamServer } = require('./stream-server');
const { Store, normalizeSettings, normalizeStats, DEFAULTS, normalizeLocalPlaylists } = require('./store');
const { DownloadManager } = require('./downloader');
const { providers } = require('./providers');
const { AudioHost } = require('./audio-host');
const peaceEq = require('./peace-eq');
const opraEq = require('./opra-eq');
const librarySync = require('./library-sync');
const { Accounts } = require('./accounts');
const { PLATFORMS } = require('./quality');
const { PLATFORM_TRAY, PLATFORM_BY_ID } = require('./tray-menu');
const annotator = require('./annotate');
const formatPatch = require('./format-patch');
const { PluginManager } = require('./plugins');
const { Updater } = require('./updater');
const { LocalLibrary } = require('./local-library');
const lyricMatch = require('./lyric-match');
const powerampSkin = require('./poweramp-skin');
const { suggest } = require('./suggest');
const mediaVideo = require('./media-video');
const { ResourceGovernor } = require('./resource-governor');
const { createThrottledSender } = require('./ipc-throttle');
const gpuPolicy = require('./gpu-policy');

function installLyricWindow(ctx) {
  ctx.registerDesktopShortcut = function registerDesktopShortcut() {
  ctx.lyricUnlockAccel = '';
  for (const acc of ctx.DL_ACCELS) {
    try {
      const okReg = globalShortcut.register(acc, () => {
        if (ctx.lyricWin && !ctx.lyricWin.isDestroyed() && ctx.lyricWin.isVisible()) ctx.toggleLyricLock();
      });
      if (okReg) { ctx.lyricUnlockAccel = acc; break; }
    } catch { /* 该组合注册失败，试下一个 */ }
  }
  if (!ctx.lyricUnlockAccel) ctx.lyricUnlockAccel = ctx.DL_ACCELS[0];
};

  ctx.clampDlScale = function clampDlScale(v) {
  const n = Math.round(Number(v) * 100) / 100;
  if (!Number.isFinite(n)) return 1;
  return Math.max(ctx.DL_SCALE_MIN, Math.min(ctx.DL_SCALE_MAX, n));
};

  ctx.dlScale = function dlScale(s) {
  const raw = s && s.desktopLyricScale;
  if (raw !== undefined && raw !== null && raw !== '' && Number.isFinite(Number(raw))) return ctx.clampDlScale(raw);
  const legacy = { sm: 0.78, md: 1, lg: 1.27 };
  return (s && legacy[s.desktopLyricSize]) || 1;
};

  ctx.clampDlOpacity = function clampDlOpacity(v) {
  const n = Math.round(Number(v) * 100) / 100;
  if (!Number.isFinite(n)) return 1;
  return Math.max(ctx.DL_OPACITY_MIN, Math.min(1, n));
};

  ctx.dlPlacement = function dlPlacement(s) {
  const p = s && s.desktopLyricPlacement;
  if (p === 'center' || p === 'top' || p === 'bottom') return p;
  if (p === 'custom' && s && s.desktopLyricPos) return 'custom';
  return s && s.desktopLyricPos ? 'custom' : 'bottom';
};

  ctx.presetLyricBounds = function presetLyricBounds(place, w, h, area) {
  const ax = area.x;
  const ay = area.y;
  const aw = area.width;
  const ah = area.height;
  const cx = Math.round(ax + (aw - w) / 2);
  if (place === 'top') return { x: cx, y: Math.round(ay + 24), width: w, height: h };
  if (place === 'center') return { x: cx, y: Math.round(ay + (ah - h) / 2), width: w, height: h };
  return { x: cx, y: Math.round(ay + ah - h - 72), width: w, height: h };
};

  ctx.fixedCanvasSize = function fixedCanvasSize(area) {
  const w = Math.max(360, Math.min(1600, Math.round(area.width * 0.92)));
  const h = Math.max(240, Math.min(440, Math.round(area.height * 0.42)));
  return { w, h };
};

  ctx.fixedLyricBounds = function fixedLyricBounds(s, area) {
  const { w, h } = ctx.fixedCanvasSize(area);
  let place = ctx.dlPlacement(s);
  const pos = s && s.desktopLyricPos;
  if (place === 'custom' && pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
    return { x: Math.round(pos.x), y: Math.round(pos.y), width: w, height: h };
  }
  if (place === 'custom') place = 'bottom';
  const cx = Math.round(area.x + (area.width - w) / 2);
  if (place === 'top') return { x: cx, y: Math.round(area.y + 14), width: w, height: h };
  if (place === 'center') return { x: cx, y: Math.round(area.y + (area.height - h) / 2), width: w, height: h };
  return { x: cx, y: Math.round(area.y + area.height - h - 14), width: w, height: h };
};

  ctx.dlAux = function dlAux() {
  const s = ctx.store.get('settings');
  return {
    locked: ctx.lyricLocked,
    scale: ctx.dlScale(s),
    opacity: ctx.clampDlOpacity(s.desktopLyricOpacity),
    font: s.desktopLyricFont || '',
    // v5.53：全局字体；桌面歌词未单独指定字体时跟随它
    globalFont: String(s.uiFont || '').replace(/[\r\n]/g, '').trim().slice(0, 80),
    colorMode: s.desktopLyricColorMode === 'custom' ? 'custom' : 'cover',
    color: /^#[0-9a-fA-F]{6}$/.test(String(s.desktopLyricColor || '')) ? s.desktopLyricColor : '#ffffff',
    lines: s.desktopLyricLines === 'one' ? 'one' : 'three',
    accel: ctx.lyricUnlockAccel,
    placement: ctx.dlPlacement(s),
    fixed: !!s.desktopLyricFixed,
  };
};

  ctx.unionWorkArea = function unionWorkArea() {
  const ds = screen.getAllDisplays().map((d) => d.workArea);
  const x1 = Math.min(...ds.map((d) => d.x));
  const y1 = Math.min(...ds.map((d) => d.y));
  const x2 = Math.max(...ds.map((d) => d.x + d.width));
  const y2 = Math.max(...ds.map((d) => d.y + d.height));
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
};

  ctx.setLyricBounds = function setLyricBounds(b) {
  if (!ctx.lyricWin || ctx.lyricWin.isDestroyed()) return;
  let changed = false;
  try {
    ctx.lyricWin.setResizable(true);
    changed = true;
  } catch { /* ignore */ }
  try { ctx.lyricWin.setBounds(b); } catch { /* ignore */ }
  if (changed) {
    try { ctx.lyricWin.setResizable(false); } catch { /* ignore */ }
  }
};

  ctx.saveDesktopPos = function saveDesktopPos() {
  if (!ctx.lyricWin || ctx.lyricWin.isDestroyed() || !ctx.store) return;
  clearTimeout(ctx.dlSaveTimer);
  ctx.dlSaveTimer = setTimeout(() => {
    try {
      if (!ctx.lyricWin || ctx.lyricWin.isDestroyed()) return;
      const s = ctx.store.get('settings');
      // 预设落点（中间 / 顶部 / 底部）下，贴合尺寸引起的窗口移动不写入自由坐标
      if (ctx.dlPlacement(s) !== 'custom') return;
      const [x, y] = ctx.lyricWin.getPosition();
      s.desktopLyricPos = { x, y };
      ctx.store.set('settings', s);
    } catch { /* ignore */ }
  }, 400);
};

  ctx.relayoutLyricForSettings = function relayoutLyricForSettings() {
  if (!ctx.lyricWin || ctx.lyricWin.isDestroyed()) return null;
  const s = ctx.store.get('settings');
  const area = screen.getPrimaryDisplay().workArea;
  if (s.desktopLyricFixed) {
    const b = ctx.fixedLyricBounds(s, area);
    ctx.setLyricBounds(b);
    return b;
  }
  const place = ctx.dlPlacement(s);
  const cur = ctx.lyricWin.getBounds();
  if (place === 'custom') {
    const pos = s.desktopLyricPos;
    if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
      const u = ctx.unionWorkArea();
      const x = Math.round(Math.min(Math.max(pos.x, u.x - cur.width + 120), u.x + u.width - 120));
      const y = Math.round(Math.min(Math.max(pos.y, u.y - 40), u.y + u.height - 60));
      const b = { x, y, width: cur.width, height: cur.height };
      ctx.setLyricBounds(b);
      return b;
    }
    return cur;
  }
  const b = ctx.presetLyricBounds(place, cur.width, cur.height, area);
  ctx.setLyricBounds(b);
  return b;
};

  ctx.pushLyricAux = function pushLyricAux() {
  if (ctx.isLyricWinShown()) {
    try { ctx.lyricWin.webContents.send('desktop:aux', ctx.dlAux()); } catch { /* ignore */ }
  }
  if (ctx.win && !ctx.win.isDestroyed()) {
    try { ctx.win.webContents.send('desktop:aux', ctx.dlAux()); } catch { /* ignore */ }
  }
};

  ctx.refreshLyricIgnore = function refreshLyricIgnore() {
  if (!ctx.lyricWin || ctx.lyricWin.isDestroyed()) return;
  // 锁定时整窗穿透，只有指针落在歌词旁的解锁小按钮上才临时放行点击
  const pass = ctx.lyricLocked ? !ctx.lyricUnlockHot : !ctx.lyricHot;
  try { ctx.lyricWin.setIgnoreMouseEvents(pass, { forward: true }); } catch { /* ignore */ }
};

  ctx.setLyricHot = function setLyricHot(hot) {
  if (!ctx.lyricWin || ctx.lyricWin.isDestroyed()) return;
  hot = !!hot && !ctx.lyricLocked;
  if (hot === ctx.lyricHot) return;
  ctx.lyricHot = hot;
  ctx.refreshLyricIgnore();
};

  ctx.setLyricUnlockHot = function setLyricUnlockHot(hot) {
  if (!ctx.lyricWin || ctx.lyricWin.isDestroyed()) return;
  hot = !!hot && ctx.lyricLocked;
  if (hot === ctx.lyricUnlockHot) return;
  ctx.lyricUnlockHot = hot;
  ctx.refreshLyricIgnore();
};

  ctx.applyLyricLock = function applyLyricLock() {
  if (!ctx.lyricWin || ctx.lyricWin.isDestroyed()) return;
  if (ctx.lyricLocked) ctx.lyricHot = false;
  else ctx.lyricUnlockHot = false;
  ctx.refreshLyricIgnore();
  ctx.pushLyricAux();
};

  ctx.toggleLyricLock = function toggleLyricLock(force) {
  ctx.lyricLocked = typeof force === 'boolean' ? force : !ctx.lyricLocked;
  const s = ctx.store.get('settings');
  s.desktopLyricLock = ctx.lyricLocked;
  ctx.store.set('settings', s);
  ctx.applyLyricLock();
  return ctx.lyricLocked;
};

  ctx.stepLyricScale = function stepLyricScale(dir) {
  const s = ctx.store.get('settings');
  const cur = ctx.dlScale(s);
  const next = ctx.clampDlScale(cur + (dir > 0 ? 0.04 : -0.04));
  s.desktopLyricScale = next;
  ctx.store.set('settings', s);
  ctx.pushLyricAux();
  return next;
};

  ctx.createLyricWindow = function createLyricWindow(show = true) {
  if (ctx.lyricWin && !ctx.lyricWin.isDestroyed()) {
    clearTimeout(ctx.lyricDisposeTimer);
    ctx.lyricDisposeTimer = 0;
    if (show) {
      ctx.setWinPaused(ctx.lyricWin, false, { throttle: false });
      ctx.lyricWin.showInactive();
      if (ctx.lastDlPayload) { try { ctx.lyricWin.webContents.send('desktop:update', ctx.lastDlPayload); } catch { /* ignore */ } }
      ctx.raiseWidgetAboveLyric();
    }
    return ctx.lyricWin;
  }
  clearTimeout(ctx.lyricDisposeTimer);
  ctx.lyricDisposeTimer = 0;
  const s = ctx.store.get('settings');
  const area = screen.getPrimaryDisplay().workArea;
  // 初始只给一个小窗，加载完成后渲染层会按歌词文字的实际尺寸发 dl:fit 精确贴合；
  // 固定位置模式直接使用稳定的透明画布，后续歌词长短变化不再改窗口尺寸与坐标。
  let init;
  if (s.desktopLyricFixed) {
    init = ctx.fixedLyricBounds(s, area);
  } else {
    const w = 320;
    const h = 110;
    const place = ctx.dlPlacement(s);
    const pos = s.desktopLyricPos;
    if (place === 'custom' && pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
      const u = ctx.unionWorkArea();
      init = {
        x: Math.round(Math.min(Math.max(pos.x, u.x - w + 120), u.x + u.width - 120)),
        y: Math.round(Math.min(Math.max(pos.y, u.y - 40), u.y + u.height - 60)),
        width: w,
        height: h,
      };
    } else {
      init = ctx.presetLyricBounds(place === 'custom' ? 'bottom' : place, w, h, area);
    }
  }
  const { x, y, width: w, height: h } = init;
  ctx.lyricWin = new BrowserWindow({
    width: w,
    height: h,
    x,
    y,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    thickFrame: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    focusable: true,
    show: false,
    roundedCorners: false,
    title: 'Fairy Music 桌面歌词',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: true,
    },
  });
  try { ctx.lyricWin.setAlwaysOnTop(true, 'screen-saver'); } catch { /* ignore */ }
  ctx.setWinPaused(ctx.lyricWin, true, { throttle: true }); // 初始 show:false，先节流；显示时同步解除
  try { ctx.lyricWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); } catch { /* ignore */ }
  ctx.lyricLocked = !!s.desktopLyricLock;
  ctx.lyricHot = false;
  ctx.lyricUnlockHot = false;
  ctx.lyricDragging = false;
  // v5.36：页面经本地 /app/ 路由加载（热补丁覆盖层优先），桌面歌词同样走该路由
  ctx.lyricWin.loadURL(`${ctx.streamServer.base}/app/desktop-lyrics.html`);
  const showWin = () => {
    if (!ctx.lyricWin || ctx.lyricWin.isDestroyed()) return;
    if (show) {
      ctx.setWinPaused(ctx.lyricWin, false, { throttle: false });
      ctx.lyricWin.showInactive();
    }
    ctx.applyLyricLock();
    if (ctx.lastDlPayload) ctx.lyricWin.webContents.send('desktop:update', ctx.lastDlPayload);
    ctx.raiseWidgetAboveLyric();
  };
  if (ctx.lyricWin.webContents.isLoading()) ctx.lyricWin.once('ready-to-show', showWin);
  else showWin();
  ctx.lyricWin.on('show', () => { ctx.syncLyricWinThrottle(true); });
  ctx.lyricWin.on('hide', () => { ctx.syncLyricWinThrottle(); });
  ctx.lyricWin.on('moved', ctx.saveDesktopPos);
  ctx.lyricWin.on('closed', () => {
    ctx.lyricWin = null;
    ctx.lyricHot = false;
    ctx.lyricUnlockHot = false;
    ctx.lyricDragging = false;
    if (ctx.win && !ctx.win.isDestroyed()) ctx.win.webContents.send('desktop:closed');
  });
  ctx.lyricWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  ctx.lyricWin.webContents.on('will-navigate', (e) => e.preventDefault());
  return ctx.lyricWin;
};

  ctx.setDesktopLyricVisible = function setDesktopLyricVisible(on) {
  const s = ctx.store.get('settings');
  s.desktopLyric = !!on;
  if (!on) s.desktopLyricLock = false;
  ctx.store.set('settings', s);
  if (on) {
    ctx.lyricLocked = false;
    ctx.lyricHot = false;
    ctx.lyricUnlockHot = false;
    s.desktopLyricLock = false;
    ctx.store.set('settings', s);
    ctx.createLyricWindow(true);
    // 每次开启都回到所选落点（中间 / 顶部中间 / 底部中间，或保留上次自由拖动位置）
    ctx.relayoutLyricForSettings();
    if (ctx.lastDlPayload && ctx.lyricWin && !ctx.lyricWin.isDestroyed()) {
      ctx.lyricWin.webContents.send('desktop:update', ctx.lastDlPayload);
    }
    ctx.raiseWidgetAboveLyric();
  } else {
    ctx.lyricHot = false;
    ctx.lyricUnlockHot = false;
    if (ctx.lyricWin && !ctx.lyricWin.isDestroyed()) { ctx.lyricWin.hide(); ctx.syncLyricWinThrottle(); }
    // v5.37：关闭桌面歌词 15 秒后销毁悬浮窗（独立渲染进程约 50MB），再次开启时按需重建
    clearTimeout(ctx.lyricDisposeTimer);
    ctx.lyricDisposeTimer = setTimeout(() => {
      ctx.lyricDisposeTimer = 0;
      if (ctx.appQuitting || !ctx.lyricWin || ctx.lyricWin.isDestroyed() || ctx.lyricWin.isVisible()) return;
      if ((ctx.store.get('settings') || {}).desktopLyric) return;
      try { ctx.lyricWin.destroy(); } catch { /* ignore */ }
    }, 15000);
    if (ctx.lyricDisposeTimer && typeof ctx.lyricDisposeTimer.unref === 'function') ctx.lyricDisposeTimer.unref();
  }
  // 立即落盘：防止刚关掉桌面歌词就退出或被安装器重启，250ms 防抖尚未写入导致重启后误恢复
  try { if (typeof ctx.store.saveNow === 'function') ctx.store.saveNow(); } catch { /* ignore */ }
  ctx.pushLyricAux();
  ctx.refreshTrayMenu();
  return !!on;
};

  ctx.restoreDesktopLyricOnBoot = function restoreDesktopLyricOnBoot() {
  if (ctx.appQuitting || !ctx.store) return false;
  const s = ctx.store.get('settings');
  if (s.desktopLyric !== true) return false;
  if (ctx.lyricWin && !ctx.lyricWin.isDestroyed() && ctx.lyricWin.isVisible()) return true;
  ctx.lyricLocked = !!s.desktopLyricLock;
  ctx.lyricHot = false;
  ctx.lyricUnlockHot = false;
  ctx.lyricDragging = false;
  ctx.createLyricWindow(true);
  ctx.relayoutLyricForSettings();
  if (ctx.lastDlPayload && ctx.lyricWin && !ctx.lyricWin.isDestroyed()) {
    try { ctx.lyricWin.webContents.send('desktop:update', ctx.lastDlPayload); } catch { /* ignore */ }
  }
  ctx.raiseWidgetAboveLyric();
  ctx.pushLyricAux();
  return true;
};
}

module.exports = { installLyricWindow };
