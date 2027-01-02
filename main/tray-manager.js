'use strict';
// 第二阶段行为等价重构拆分自 main/main.js：系统托盘图标与菜单、托盘液态玻璃/经典面板、任务栏悬停辅助与托盘边界探测。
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

function installTrayManager(ctx) {
  ctx.cursorScreenPoint = function cursorScreenPoint() {
  if (ctx.devCursorPoint) return ctx.devCursorPoint;
  try { return screen.getCursorScreenPoint(); } catch { return { x: -1, y: -1 }; }
};

  ctx.trayMetaSignature = function trayMetaSignature(p) {
  if (!p || typeof p !== 'object') return '';
  return JSON.stringify([
    p.hasSong, p.title, p.artist, p.platform, p.isPlaying, p.loading, p.favorited, p.heart,
    p.desktopLyric, p.cover, p.volume, p.muted, p.duration, p.shuffle, p.repeat,
  ]);
};

  ctx.trayKeepSettings = function trayKeepSettings() {
  const s = (ctx.store && ctx.store.get('settings')) || {};
  const src = s.platformBackground && typeof s.platformBackground === 'object' ? s.platformBackground : {};
  const out = {};
  for (const p of PLATFORM_TRAY) out[p.id] = src[p.id] !== false;
  return out;
};

  ctx.sendTrayControl = function sendTrayControl(type) {
  ctx.sendToWin('tray:action', { type: String(type || '') });
};

  ctx.sendTrayNav = function sendTrayNav(payload) {
  ctx.sendToWin('tray:action', payload || {});
};

  ctx.trayPanelTheme = function trayPanelTheme() {
  const s = (ctx.store && ctx.store.get('settings')) || {};
  if (s.theme === 'light' || s.theme === 'dark') return s.theme;
  return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
};

  ctx.normalizeTrayThemeInfo = function normalizeTrayThemeInfo(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const safeId = (v, fb, max) => {
    const out = String(v == null ? '' : v).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, max);
    return out || fb;
  };
  const out = {
    style: safeId(raw.style, 'glass', 48),
    kind: safeId(raw.kind, 'glass', 24),
    tone: raw.tone === 'light' || raw.tone === 'dark' ? raw.tone : '',
    name: String(raw.name || '').replace(/\s+/g, ' ').trim().slice(0, 40),
    vars: {},
  };
  const src = raw.vars && typeof raw.vars === 'object' ? raw.vars : {};
  for (const key of ctx.TRAY_THEME_VAR_KEYS) {
    const val = String(src[key] == null ? '' : src[key]).replace(/[\r\n;{}<>]/g, '').trim();
    const limit = key === '--pa-font' ? 480 : 160;
    if (val) out.vars[key] = val.slice(0, limit);
  }
  return out;
};

  ctx.hexToRgbTriplet = function hexToRgbTriplet(hex) {
  const n = parseInt(String(hex || '').slice(1), 16);
  if (!Number.isFinite(n)) return '250, 45, 72';
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
};

  ctx.buildTrayThemeInfo = function buildTrayThemeInfo() {
  const s = (ctx.store && ctx.store.get('settings')) || {};
  const hexRe = /^#[0-9a-fA-F]{6}$/;
  const prim = hexRe.test(String(s.accentPrimary || '')) ? s.accentPrimary : '#fa2d48';
  const sec = hexRe.test(String(s.accentSecondary || '')) ? s.accentSecondary : '#ff5f73';
  const tert = hexRe.test(String(s.accentTertiary || '')) ? s.accentTertiary : '#ffb35c';
  const mode = ctx.trayPanelTheme();
  const pref = s.theme === 'light' || s.theme === 'dark' || s.theme === 'auto' ? s.theme : 'dark';
  if (ctx.trayThemeInfo) {
    const vars = { ...ctx.trayThemeInfo.vars };
    if (!vars['--accent']) vars['--accent'] = prim;
    if (!vars['--accent-2']) vars['--accent-2'] = sec;
    if (!vars['--accent-3']) vars['--accent-3'] = tert;
    if (!vars['--accent-rgb']) vars['--accent-rgb'] = ctx.hexToRgbTriplet(vars['--accent']);
    if (!vars['--accent-3-rgb']) vars['--accent-3-rgb'] = ctx.hexToRgbTriplet(vars['--accent-3']);
    return {
      ...ctx.trayThemeInfo,
      vars,
      mode,
      pref,
    };
  }
  const style = String(s.themeStyle || 'glass').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || 'glass';
  return {
    style,
    // v5.58：扁平风主题正式内置，旧 pa-* 主题风格也归入 poweramp 皮肤渲染通道
    kind: (style === 'flat' || style.startsWith('pa-')) ? 'poweramp' : 'glass',
    tone: '',
    name: '',
    vars: {
      '--accent': prim,
      '--accent-2': sec,
      '--accent-3': tert,
      '--accent-rgb': ctx.hexToRgbTriplet(prim),
      '--accent-3-rgb': ctx.hexToRgbTriplet(tert),
    },
    mode,
    pref,
  };
};

  ctx.buildTrayPanelState = function buildTrayPanelState() {
  const pb = ctx.trayPlayback;
  const info = pb.platform ? PLATFORM_BY_ID[pb.platform] : null;
  const st = (ctx.store && ctx.store.get('settings')) || {};
  const hexRe = /^#[0-9a-fA-F]{6}$/;
  return {
    playback: {
      hasSong: !!pb.hasSong,
      title: pb.title || '',
      artist: pb.artist || '',
      platform: pb.platform || '',
      platformName: info ? info.name : '',
      isPlaying: !!pb.isPlaying,
      loading: !!pb.loading,
      favorited: !!pb.favorited,
      heart: pb.heart || (pb.favorited ? 'local' : 'none'),
      cover: pb.cover || '',
      // v5.65：随机 / 循环状态同步到悬浮小组件沉浸式控制
      shuffle: !!pb.shuffle,
      repeat: pb.repeat === 'one' ? 'one' : pb.repeat === 'all' ? 'all' : 'off',
      // v5.81：播放进度同步到托盘迷你播放器底部细进度条
      currentTime: Math.max(0, Number(pb.currentTime) || 0),
      duration: Math.max(0, Number(pb.duration) || 0),
    },
    theme: ctx.trayPanelTheme(),
    // v5.56：主题风格（液态玻璃 / Poweramp 皮肤等）、明暗与主题色同步到托盘迷你播放器
    themeInfo: ctx.buildTrayThemeInfo(),
    // v5.53：全局字体同步到托盘迷你播放器与桌面悬浮小组件
    font: String(st.uiFont || '').replace(/[\r\n]/g, '').trim().slice(0, 80),
    // v5.33 / v6.10.28：主题色（主色 / 辅色 / 点缀色）同步到托盘迷你播放器
    accent: {
      primary: hexRe.test(String(st.accentPrimary || '')) ? st.accentPrimary : '#fa2d48',
      secondary: hexRe.test(String(st.accentSecondary || '')) ? st.accentSecondary : '#ff5f73',
      tertiary: hexRe.test(String(st.accentTertiary || '')) ? st.accentTertiary : '#ffb35c',
    },
  };
};

  ctx.pushTrayPanelState = function pushTrayPanelState(force = false) {
  const sendSquare = !!(ctx.trayPanel && !ctx.trayPanel.isDestroyed() && (force || ctx.trayPanelRevealed));
  const sendClassic = !!(ctx.trayClassic && !ctx.trayClassic.isDestroyed() && (force || (ctx.trayClassicRevealed && ctx.trayClassic.isVisible())));
  if (!sendSquare && !sendClassic) return; // 未展示的面板只从 getState 或 reveal 时拉取，不常驻收 IPC
  const state = ctx.buildTrayPanelState();
  if (sendSquare) {
    try { ctx.trayPanel.webContents.send('trayPanel:state', state); } catch { /* ignore */ }
  }
  if (sendClassic) {
    try { ctx.trayClassic.webContents.send('trayPanel:state', state); } catch { /* ignore */ }
  }
};

  ctx.applyTrayMenu = function applyTrayMenu() {
  ctx.trayMenuTimer = 0;
  if (!ctx.tray || ctx.appQuitting) return;
  const pb = ctx.trayPlayback;
  let tip = 'Fairy Music';
  if (pb.hasSong) {
    tip = `Fairy Music · ${pb.isPlaying ? '正在播放' : pb.loading ? '正在加载' : '已暂停'}：${pb.title || '未知歌曲'}${pb.artist ? ` — ${pb.artist}` : ''}`;
  }
  if (tip.length > 120) tip = tip.slice(0, 119) + '…';
  if (tip !== ctx.lastTrayTooltip) {
    ctx.lastTrayTooltip = tip;
    try { ctx.tray.setToolTip(tip); } catch { /* ignore */ }
  }
  ctx.pushTrayPanelState(false);
  ctx.pushWidgetState();
};

  ctx.refreshTrayMenu = function refreshTrayMenu() {
  if (!ctx.tray || ctx.appQuitting || ctx.trayMenuTimer) return; // 不反复重置定时器，避免高频进度输入导致尾缘永不触发
  ctx.trayMenuTimer = setTimeout(ctx.applyTrayMenu, 70);
};

  ctx.trayPanelParkPos = function trayPanelParkPos(pw, ph) {
  try {
    const displays = screen.getAllDisplays();
    let minX = Infinity, minY = Infinity;
    for (const d of displays) {
      if (!d || !d.bounds) continue;
      minX = Math.min(minX, d.bounds.x);
      minY = Math.min(minY, d.bounds.y);
    }
    if (Number.isFinite(minX) && Number.isFinite(minY)) {
      return { x: Math.round(minX - pw - 96), y: Math.round(minY - ph - 96) };
    }
  } catch { /* ignore */ }
  return { x: -4000 - pw, y: -4000 - ph };
};

  ctx.moveMiniPanel = function moveMiniPanel(panel, x, y, pw, ph) {
  if (!panel || panel.isDestroyed()) return;
  const bx = Math.round(x);
  const by = Math.round(y);
  const bw = Math.round(pw);
  const bh = Math.round(ph);
  // 目标坐标未变化时跳过 setBounds，避免重复重设窗口矩形引发 DWM 位置抖动
  try {
    const cur = panel.getBounds();
    if (cur && cur.x === bx && cur.y === by && cur.width === bw && cur.height === bh) return;
  } catch { /* ignore */ }
  try { panel.setBounds({ x: bx, y: by, width: bw, height: bh }, false); } catch {
    try { panel.setPosition(bx, by, false); } catch { /* ignore */ }
  }
};

  ctx.parkTrayPanel = function parkTrayPanel(panel) {
  if (!panel || panel.isDestroyed()) return;
  ctx.setWinPaused(panel, true, { throttle: true }); // 屏幕外停靠期间开启节流并停掉所有装饰动画/rAF
  const pos = ctx.trayPanelParkPos(ctx.TRAY_PANEL_W, ctx.TRAY_PANEL_H);
  ctx.moveMiniPanel(panel, pos.x, pos.y, ctx.TRAY_PANEL_W, ctx.TRAY_PANEL_H);
};

  ctx.scheduleTrayPanelParkDispose = function scheduleTrayPanelParkDispose() {
  clearTimeout(ctx.trayPanelParkDisposeTimer);
  ctx.trayPanelParkDisposeTimer = setTimeout(() => {
    ctx.trayPanelParkDisposeTimer = 0;
    if (ctx.appQuitting || !ctx.trayPanel || ctx.trayPanel.isDestroyed()) return;
    if (ctx.trayPanelRevealed || ctx.trayPanelPin || ctx.trayPanelPending) return;
    try { ctx.trayPanel.destroy(); } catch { /* ignore */ }
  }, 5 * 60 * 1000);
  if (ctx.trayPanelParkDisposeTimer && typeof ctx.trayPanelParkDisposeTimer.unref === 'function') ctx.trayPanelParkDisposeTimer.unref();
};

  ctx.cancelTrayPanelIdleDispose = function cancelTrayPanelIdleDispose() {
  clearTimeout(ctx.trayPanelIdleTimer);
  ctx.trayPanelIdleTimer = 0;
};

  ctx.scheduleTrayPanelIdleDispose = function scheduleTrayPanelIdleDispose() {
  clearTimeout(ctx.trayPanelIdleTimer);
  ctx.trayPanelIdleTimer = setTimeout(() => {
    ctx.trayPanelIdleTimer = 0;
    if (ctx.appQuitting) return;
    if (!ctx.trayPanel || ctx.trayPanel.isDestroyed() || ctx.trayPanelRevealed || ctx.trayPanelPin || ctx.trayPanelPending) return;
    if (!ctx.win || ctx.win.isDestroyed() || !ctx.win.isVisible() || !ctx.win.isFocused()) return;
    if (ctx.visibleMiniPanel()) return;
    try { ctx.trayPanel.destroy(); } catch { /* ignore */ }
  }, 8000);
  if (ctx.trayPanelIdleTimer && typeof ctx.trayPanelIdleTimer.unref === 'function') ctx.trayPanelIdleTimer.unref();
};

  ctx.warmTrayPanelAfterBlur = function warmTrayPanelAfterBlur(delay) {
  clearTimeout(ctx.trayWarmOnBlurTimer);
  ctx.trayWarmOnBlurTimer = setTimeout(() => {
    ctx.trayWarmOnBlurTimer = 0;
    if (ctx.appQuitting) return;
    if (ctx.win && !ctx.win.isDestroyed() && ctx.win.isFocused()) return;
    if (ctx.trayClassic && !ctx.trayClassic.isDestroyed() && ctx.trayClassic.isVisible()) return;
    if (!ctx.trayPanel || ctx.trayPanel.isDestroyed()) { try { ctx.ensureTrayPanel(); } catch { /* ignore */ } }
  }, delay == null ? 900 : delay);
  if (ctx.trayWarmOnBlurTimer && typeof ctx.trayWarmOnBlurTimer.unref === 'function') ctx.trayWarmOnBlurTimer.unref();
};

  ctx.warmTrayPanel = function warmTrayPanel(panel) {
  if (!panel || panel.isDestroyed() || ctx.trayPanelRevealed || ctx.appQuitting) return;
  ctx.parkTrayPanel(panel);
  ctx.setWinPaused(panel, true, { throttle: true }); // showInactive 内部触发 show 事件，这里再次明确保持 park 暂停态
  try { if (!panel.isVisible()) panel.showInactive(); } catch { /* ignore */ }
  ctx.setWinPaused(panel, true, { throttle: true });
  ctx.scheduleTrayPanelParkDispose();
};

  ctx.ensureTrayPanel = function ensureTrayPanel() {
  if (ctx.trayPanel && !ctx.trayPanel.isDestroyed()) return ctx.trayPanel;
  ctx.trayPanelPending = false;
  ctx.trayPanel = new BrowserWindow({
    width: ctx.TRAY_PANEL_W,
    height: ctx.TRAY_PANEL_H,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    title: 'Fairy Music',
    webPreferences: {
      preload: path.join(__dirname, 'tray-panel-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: true,
      spellcheck: false,
    },
  });
  try { ctx.trayPanel.setAlwaysOnTop(true, 'pop-up-menu'); } catch { /* ignore */ }
  ctx.setWinPaused(ctx.trayPanel, true, { throttle: true });
  // 注意：trayPanel 的「可见」是屏幕内坐标（trayPanelRevealed），park 在屏幕外时 isVisible() 仍为 true，不能按 isVisible() 解除暂停
  ctx.trayPanel.on('hide', () => { if (!ctx.trayPanelRevealed) ctx.setWinPaused(ctx.trayPanel, true, { throttle: true }); });
  ctx.trayPanel.on('blur', () => {
    if (ctx.trayPanelPin || ctx.appQuitting) return;
    // v5.27：右键托盘打开面板时 Windows 可能先短暂失焦再激活，也可能用户点托盘把它关掉。
    // 刚显示 260ms 内的失焦延后复查一次：已重新获得焦点就保持显示，确实失焦才收起并打上「失焦关闭」标记。
    const sinceShow = Date.now() - ctx.trayPanelShowAt;
    const check = (delay) => setTimeout(() => {
      if (!ctx.trayPanel || ctx.trayPanel.isDestroyed() || ctx.trayPanelPin || ctx.appQuitting) return;
      if (!ctx.trayPanelRevealed) return;
      const elapsed = Date.now() - ctx.trayPanelShowAt;
      if (elapsed < 260) {
        if (!ctx.trayPanel.isFocused()) check(260 - elapsed + 50);
        return;
      }
      if (!ctx.trayPanel.isFocused()) {
        ctx.trayPanelBlurHideAt = Date.now();
        ctx.hideTrayPanel();
      }
    }, delay);
    check(sinceShow < 260 ? Math.max(40, 300 - sinceShow) : 70);
  });
  ctx.trayPanel.on('closed', () => {
    clearTimeout(ctx.trayPanelIdleTimer);
    ctx.trayPanelIdleTimer = 0;
    clearTimeout(ctx.trayPanelParkDisposeTimer);
    ctx.trayPanelParkDisposeTimer = 0;
    ctx.trayPanel = null;
    ctx.trayPanelPending = false;
    ctx.trayPanelPin = false;
    ctx.trayPanelAnchor = null;
    ctx.trayPanelRevealed = false;
  });
  try {
    ctx.trayPanel.webContents.on('before-input-event', (e, input) => {
      if (input && input.type === 'keyDown' && input.key === 'Escape') {
        ctx.hideTrayPanel();
        e.preventDefault();
      }
    });
  } catch { /* ignore */ }
  /* v5.89：加载完成后立刻在屏幕外完成首次显示预热，确保第一次悬停也只需移动坐标、没有打开动画 */
  try {
    ctx.trayPanel.webContents.once('did-finish-load', () => {
      if (ctx.trayPanel && !ctx.trayPanel.isDestroyed()) ctx.warmTrayPanel(ctx.trayPanel);
    });
  } catch { /* ignore */ }
  ctx.trayPanel.loadFile(path.join(__dirname, '..', 'renderer', 'tray-panel.html'));
  return ctx.trayPanel;
};

  ctx.ensureClassicTray = function ensureClassicTray() {
  if (ctx.trayClassic && !ctx.trayClassic.isDestroyed()) return ctx.trayClassic;
  ctx.trayClassicPending = false;
  ctx.trayClassic = new BrowserWindow({
    width: ctx.TRAY_CLASSIC_W,
    height: ctx.TRAY_CLASSIC_H,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    title: 'Fairy Music',
    webPreferences: {
      preload: path.join(__dirname, 'tray-panel-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: true,
      spellcheck: false,
    },
  });
  try { ctx.trayClassic.setAlwaysOnTop(true, 'pop-up-menu'); } catch { /* ignore */ }
  ctx.trayClassicRevealed = false;
  ctx.setWinPaused(ctx.trayClassic, true, { throttle: true });
  ctx.trayClassic.on('show', () => { ctx.trayClassicRevealed = true; ctx.setWinPaused(ctx.trayClassic, false, { throttle: false }); });
  ctx.trayClassic.on('hide', () => {
    ctx.trayClassicRevealed = false;
    ctx.setWinPaused(ctx.trayClassic, true, { throttle: true });
    if (!ctx.appQuitting) ctx.scheduleClassicTrayIdleDispose();
  });
  ctx.trayClassic.on('blur', () => {
    if (ctx.trayClassicPin || ctx.appQuitting) return;
    const sinceShow = Date.now() - ctx.trayClassicShowAt;
    const check = (delay) => setTimeout(() => {
      if (!ctx.trayClassic || ctx.trayClassic.isDestroyed() || ctx.trayClassicPin || ctx.appQuitting) return;
      if (!ctx.trayClassic.isVisible()) return;
      const elapsed = Date.now() - ctx.trayClassicShowAt;
      if (elapsed < 260) {
        if (!ctx.trayClassic.isFocused()) check(260 - elapsed + 50);
        return;
      }
      if (!ctx.trayClassic.isFocused()) {
        ctx.trayClassicBlurHideAt = Date.now();
        ctx.hideClassicTray();
      }
    }, delay);
    check(sinceShow < 260 ? Math.max(40, 300 - sinceShow) : 70);
  });
  ctx.trayClassic.on('closed', () => {
    clearTimeout(ctx.trayClassicIdleTimer);
    ctx.trayClassicIdleTimer = 0;
    ctx.trayClassicRevealed = false;
    ctx.trayClassic = null;
    ctx.trayClassicPending = false;
    ctx.trayClassicPin = false;
    ctx.trayClassicAnchor = null;
  });
  try {
    ctx.trayClassic.webContents.on('before-input-event', (e, input) => {
      if (input && input.type === 'keyDown' && input.key === 'Escape') {
        ctx.hideClassicTray();
        e.preventDefault();
      }
    });
  } catch { /* ignore */ }
  ctx.trayClassic.loadFile(path.join(__dirname, '..', 'renderer', 'tray-classic.html'));
  return ctx.trayClassic;
};

  ctx.trayPopupAnchorRect = function trayPopupAnchorRect() {
  const cp = ctx.cursorScreenPoint();
  const disp = screen.getDisplayNearestPoint({ x: Math.round(cp.x), y: Math.round(cp.y) });
  const full = disp.bounds;
  // 托盘图标未被收进溢出区且系统返回了有效矩形时优先使用它；否则用户在溢出浮层里右键，
  // 光标此刻正落在托盘图标上，就以光标为中心构造一个图标矩形（不依赖已失效的 tray.getBounds）。
  let rect = null;
  try { rect = ctx.trayIconBounds(); } catch { rect = null; }
  if (!rect || !ctx.pointInRect(cp, rect, 10)) {
    const S = 36;
    rect = { x: Math.round(cp.x - S / 2), y: Math.round(cp.y - S / 2), width: S, height: S };
  }
  // 限定在当前显示器内，防止多屏 / 高 DPI 下坐标落到屏幕之外
  const cx = Math.min(Math.max(cp.x, full.x + 8), full.x + full.width - 8);
  const cy = Math.min(Math.max(cp.y, full.y + 8), full.y + full.height - 8);
  if (!ctx.pointInRect({ x: cx, y: cy }, rect, 4)) {
    rect = { x: Math.round(cx - 18), y: Math.round(cy - 18), width: 36, height: 36 };
  }
  return { kind: 'tray', rect };
};

  ctx.positionTrayPanel = function positionTrayPanel(panel, anchorInfo, pw, ph) {
  let anchor = null;
  if (anchorInfo && anchorInfo.rect && anchorInfo.rect.width > 0 && anchorInfo.rect.height > 0) {
    anchor = anchorInfo.rect;
  } else {
    try { if (ctx.tray) anchor = ctx.tray.getBounds(); } catch { /* ignore */ }
  }
  let wa = null;
  let x = 0;
  let y = 0;
  let validAnchor = false;
  const GAP = 12; // 面板与任务栏 / 屏幕边缘之间保留的视觉间距（DIP）
  if (anchor && anchor.width > 0 && anchor.height > 0) {
    const cx = anchor.x + anchor.width / 2;
    const cy = anchor.y + anchor.height / 2;
    const disp = screen.getDisplayNearestPoint({ x: Math.round(cx), y: Math.round(cy) });
    const full = disp.bounds;
    // Windows 高 DPI 或任务栏自动隐藏时 tray.getBounds 偶尔返回缩放前的物理坐标（落在显示器外），视为无效
    const pad = 90;
    const inside = cx >= full.x - pad && cx <= full.x + full.width + pad && cy >= full.y - pad && cy <= full.y + full.height + pad;
    if (inside) {
      validAnchor = true;
      wa = disp.workArea;
      // v5.87：托盘右键弹出 —— 面板始终从托盘图标正上方弹出（图标在「隐藏的图标」浮层里也一样），
      // 水平居中对齐图标并夹在屏幕内，避免再次盖住图标。
      if (anchorInfo && anchorInfo.kind === 'tray') {
        const GAP_TRAY = 10;
        x = Math.round(cx - pw / 2);
        y = Math.round(anchor.y - ph - GAP_TRAY);
        if (y < full.y + 6) y = Math.round(anchor.y + anchor.height + GAP_TRAY); // 顶部任务栏放不下时才落到图标下方
        x = Math.max(full.x + 6, Math.min(x, full.x + full.width - pw - 6));
        y = Math.max(full.y + 6, Math.min(y, full.y + full.height - ph - 6));
        ctx.moveMiniPanel(panel, x, y, pw, ph);
        return;
      }
      // v5.86：定位改为相对屏幕边缘 + 任务栏厚度，而不是直接拿按钮的实时坐标当面板底边。
      // 自动隐藏任务栏滑出时按钮矩形会带着整条任务栏一起移动；如果锚定按钮坐标，首次悬停拿到动画中途的坐标，
      // 面板就会偏低（下沉压到图标 / 任务栏上）。屏幕边缘与工作区留白在滑动过程中是稳定的。
      const insetLeft = Math.max(0, wa.x - full.x);
      const insetRight = Math.max(0, (full.x + full.width) - (wa.x + wa.width));
      const insetTop = Math.max(0, wa.y - full.y);
      const insetBottom = Math.max(0, (full.y + full.height) - (wa.y + wa.height));
      let side = '';
      if (insetLeft > 8 && insetLeft >= Math.max(insetRight, insetTop, insetBottom)) side = 'left';
      else if (insetRight > 8 && insetRight >= Math.max(insetTop, insetBottom)) side = 'right';
      else if (insetTop > 8 && insetTop >= insetBottom) side = 'top';
      else if (insetBottom > 8) side = 'bottom';
      else {
        // 自动隐藏任务栏：workArea 等于整屏，改按锚点最靠近的屏幕边判断任务栏位置
        const dL = cx - full.x;
        const dR = (full.x + full.width) - cx;
        const dT = cy - full.y;
        const dB = (full.y + full.height) - cy;
        const m = Math.min(dL, dR, dT, dB);
        side = m === dL ? 'left' : m === dR ? 'right' : m === dT ? 'top' : 'bottom';
      }
      // 任务栏厚度：普通任务栏取工作区留白；自动隐藏时取按钮高度 / 辅助进程缓存高度 / 至少 48 DIP（Win11 任务栏高度）
      let helperH = 0;
      try { const hr = ctx.taskbarButtonDipRect(); if (hr && hr.height > 0) helperH = hr.height; } catch { /* ignore */ }
      const barThickness = Math.max(insetLeft, insetRight, insetTop, insetBottom, anchor.height, helperH, 48);
      if (side === 'left') {
        x = Math.round(full.x + barThickness + GAP);
        y = Math.round(cy - ph / 2);
      } else if (side === 'right') {
        x = Math.round(full.x + full.width - barThickness - pw - GAP);
        y = Math.round(cy - ph / 2);
      } else if (side === 'top') {
        x = Math.round(cx - pw / 2);
        y = Math.round(full.y + barThickness + GAP);
      } else {
        // 任务栏在底部：面板底边固定在任务栏上沿上方 GAP，避免下沉压住图标
        x = Math.round(cx - pw / 2);
        y = Math.round(full.y + full.height - barThickness - ph - GAP);
      }
    }
  }
  if (!validAnchor) {
    const disp = screen.getPrimaryDisplay();
    const full = disp.bounds;
    wa = disp.workArea;
    const bar = Math.max((full.y + full.height) - (wa.y + wa.height), (wa.y - full.y), 48);
    // 兜底：贴近任务栏通知区域上方的屏幕右下角（不再按可能等于整屏的 workArea 底边下沉）
    x = full.x + full.width - pw - 12;
    y = full.y + full.height - bar - ph - 12;
  }
  x = Math.max(wa.x + 6, Math.min(x, wa.x + wa.width - pw - 6));
  y = Math.max(wa.y + 6, Math.min(y, wa.y + wa.height - ph - 6));
  ctx.moveMiniPanel(panel, x, y, pw, ph);
};

  ctx.revealTrayPanel = function revealTrayPanel(panel, passive, anchor) {
  if (!panel || panel.isDestroyed() || ctx.appQuitting) return;
  clearTimeout(ctx.trayPanelParkDisposeTimer);
  ctx.trayPanelParkDisposeTimer = 0;
  clearTimeout(ctx.trayPanelHideDelayTimer);
  ctx.trayPanelHideDelayTimer = 0;
  ctx.cancelTrayPanelIdleDispose();
  ctx.trayPanelAnchor = anchor || null;
  ctx.trayPanelRevealed = true;
  // 在把窗口移进屏幕前第一行就解除节流与动画暂停，并推送最新状态，保证首帧立即可动且不闪空白
  ctx.setWinPaused(panel, false, { throttle: false, force: true });
  ctx.positionTrayPanel(panel, anchor, ctx.TRAY_PANEL_W, ctx.TRAY_PANEL_H);
  ctx.pushTrayPanelState(true);
  try { if (typeof panel.setFocusable === 'function') panel.setFocusable(passive ? false : true); } catch { /* ignore */ }
  try {
    // v5.89：预热后窗口一直处于「已显示」状态，只移动坐标；只有页面还没预热过时才走一次 showInactive/show。
    // 注意：对已显示的窗口重复调用 showInactive()/show() 会让 Win11 重播打开动画，所以这里只在不可见时调用。
    if (!panel.isVisible()) {
      // v5.81：悬停弹出用 showInactive，不抢当前窗口焦点；右键 / 点击打开仍聚焦，方便键盘操作
      if (passive) panel.showInactive();
      else {
        panel.show();
        panel.focus();
      }
    } else if (!passive) {
      try { panel.focus(); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  ctx.trayPanelShowAt = Date.now();
  ctx.trayPanelBlurHideAt = 0;
  // v6.10.17：WinRust 的 topbar_preview 由更高完整性进程绘制，无法从前台隐藏；
  // 迷你面板与它等宽且略高，悬停后分几次把面板提到最前，完整盖住系统预览卡片。
  clearTimeout(ctx.trayPanelTopTimer);
  ctx.trayPanelTopTimer = 0;
  let topTries = 0;
  const keepPanelAbovePreview = () => {
    ctx.trayPanelTopTimer = 0;
    if (ctx.appQuitting || !ctx.trayPanelRevealed) return;
    const p = ctx.trayPanel;
    if (!p || p.isDestroyed()) return;
    try { p.moveTop(); } catch { /* ignore */ }
    topTries++;
    if (topTries < 6) {
      ctx.trayPanelTopTimer = setTimeout(keepPanelAbovePreview, 360);
      if (ctx.trayPanelTopTimer && typeof ctx.trayPanelTopTimer.unref === 'function') ctx.trayPanelTopTimer.unref();
    }
  };
  ctx.trayPanelTopTimer = setTimeout(keepPanelAbovePreview, 380);
  if (ctx.trayPanelTopTimer && typeof ctx.trayPanelTopTimer.unref === 'function') ctx.trayPanelTopTimer.unref();
  clearTimeout(ctx.trayHoverHideTimer);
  ctx.trayHoverHideTimer = 0;
};

  ctx.showTrayPanel = function showTrayPanel(pin, opts) {
  const passive = !!(opts && opts.passive);
  const anchor = (opts && opts.anchor) || null;
  ctx.cancelTrayPanelIdleDispose();
  const panel = ctx.ensureTrayPanel();
  ctx.trayPanelPin = !!pin && !app.isPackaged;
  if (panel.webContents && panel.webContents.isLoading()) {
    if (!ctx.trayPanelPending) {
      ctx.trayPanelPending = true;
      let settled = false;
      const reveal = () => {
        if (settled) return;
        settled = true;
        ctx.trayPanelPending = false;
        if (!ctx.trayPanel || ctx.trayPanel.isDestroyed()) return;
        ctx.revealTrayPanel(ctx.trayPanel, passive, anchor);
      };
      // 首次加载：did-finish-load 比 ready-to-show 更可靠（透明窗口在部分显卡驱动上不触发后者）
      try { panel.webContents.once('did-finish-load', reveal); } catch { /* ignore */ }
      setTimeout(reveal, 420);
    }
  } else {
    ctx.revealTrayPanel(panel, passive, anchor);
  }
};

  ctx.hideTrayPanel = function hideTrayPanel() {
  const wasRevealed = ctx.trayPanelRevealed;
  ctx.trayPanelRevealed = false;
  ctx.trayPanelPin = false;
  ctx.trayPanelAnchor = null;
  // v5.81：等待光标离开托盘图标 / 任务栏按钮后再重新允许悬停弹出，避免点击 / 右键关闭后立刻又被弹开
  ctx.trayHoverArmed = false;
  clearTimeout(ctx.trayHoverHideTimer);
  ctx.trayHoverHideTimer = 0;
  if (!ctx.trayPanel || ctx.trayPanel.isDestroyed()) return;
  if (!wasRevealed) { ctx.setWinPaused(ctx.trayPanel, true, { throttle: true }); return; }
  // v6.10.21：先让页面播放 110ms 的缩回过渡，再停回屏幕外；期间若再次悬停 reveal 会取消定时器
  ctx.trayPanelLastHideAt = Date.now();
  try { ctx.trayPanel.webContents.send('trayPanel:closing'); } catch { /* ignore */ }
  clearTimeout(ctx.trayPanelHideDelayTimer);
  ctx.trayPanelHideDelayTimer = setTimeout(() => {
    ctx.trayPanelHideDelayTimer = 0;
    if (ctx.appQuitting || !ctx.trayPanel || ctx.trayPanel.isDestroyed() || ctx.trayPanelRevealed) return;
    // v5.89：不调用 hide()（会触发再次显示时的系统打开动画），改为停回屏幕外（parkTrayPanel 内部同步暂停动画/节流）
    ctx.parkTrayPanel(ctx.trayPanel);
    try { if (ctx.trayPanel.isFocused()) ctx.trayPanel.blur(); } catch { /* ignore */ }
    if (ctx.win && !ctx.win.isDestroyed() && ctx.win.isVisible() && ctx.win.isFocused()) ctx.scheduleTrayPanelIdleDispose();
    else ctx.scheduleTrayPanelParkDispose();
  }, 110);
  if (ctx.trayPanelHideDelayTimer && typeof ctx.trayPanelHideDelayTimer.unref === 'function') ctx.trayPanelHideDelayTimer.unref();
};

  ctx.scheduleClassicTrayIdleDispose = function scheduleClassicTrayIdleDispose() {
  clearTimeout(ctx.trayClassicIdleTimer);
  ctx.trayClassicIdleTimer = setTimeout(() => {
    ctx.trayClassicIdleTimer = 0;
    if (ctx.appQuitting) return;
    if (!ctx.trayClassic || ctx.trayClassic.isDestroyed() || ctx.trayClassicPin) return;
    if (ctx.trayClassic.isVisible()) return;
    try { ctx.trayClassic.destroy(); } catch { /* ignore */ }
  }, 30000);
  if (ctx.trayClassicIdleTimer && typeof ctx.trayClassicIdleTimer.unref === 'function') ctx.trayClassicIdleTimer.unref();
};

  ctx.revealClassicTray = function revealClassicTray(panel, passive, anchor) {
  if (!panel || panel.isDestroyed() || ctx.appQuitting) return;
  clearTimeout(ctx.trayClassicIdleTimer);
  ctx.trayClassicIdleTimer = 0;
  ctx.trayClassicAnchor = anchor || null;
  ctx.trayClassicRevealed = true;
  // 在 position/show 之前先设 revealed 并解除暂停节流，确保 pushTrayPanelState 不被可见性过滤丢弃
  ctx.setWinPaused(panel, false, { throttle: false, force: true });
  ctx.positionTrayPanel(panel, anchor, ctx.TRAY_CLASSIC_W, ctx.TRAY_CLASSIC_H);
  ctx.pushTrayPanelState(true);
  try { if (typeof panel.setFocusable === 'function') panel.setFocusable(passive ? false : true); } catch { /* ignore */ }
  try {
    if (passive) panel.showInactive();
    else {
      panel.show();
      panel.focus();
    }
  } catch { /* ignore */ }
  ctx.trayClassicShowAt = Date.now();
  ctx.trayClassicBlurHideAt = 0;
  clearTimeout(ctx.trayHoverHideTimer);
  ctx.trayHoverHideTimer = 0;
};

  ctx.showClassicTrayPanel = function showClassicTrayPanel(pin, opts) {
  const passive = !!(opts && opts.passive);
  const anchor = (opts && opts.anchor) || null;
  const panel = ctx.ensureClassicTray();
  ctx.trayClassicPin = !!pin && !app.isPackaged;
  if (panel.webContents && panel.webContents.isLoading()) {
    if (!ctx.trayClassicPending) {
      ctx.trayClassicPending = true;
      let settled = false;
      const reveal = () => {
        if (settled) return;
        settled = true;
        ctx.trayClassicPending = false;
        if (!ctx.trayClassic || ctx.trayClassic.isDestroyed()) return;
        ctx.revealClassicTray(ctx.trayClassic, passive, anchor);
      };
      try { panel.webContents.once('did-finish-load', reveal); } catch { /* ignore */ }
      setTimeout(reveal, 420);
    }
  } else {
    ctx.revealClassicTray(panel, passive, anchor);
  }
};

  ctx.hideClassicTray = function hideClassicTray() {
  ctx.trayClassicPin = false;
  ctx.trayClassicAnchor = null;
  ctx.trayClassicRevealed = false;
  ctx.trayHoverArmed = false;
  clearTimeout(ctx.trayHoverHideTimer);
  ctx.trayHoverHideTimer = 0;
  if (!ctx.trayClassic || ctx.trayClassic.isDestroyed()) return;
  if (ctx.trayClassic.isVisible()) {
    try { ctx.trayClassic.hide(); } catch { /* ignore */ }
    ctx.trayClassicLastHideAt = Date.now();
  }
  ctx.setWinPaused(ctx.trayClassic, true, { throttle: true });
  ctx.scheduleClassicTrayIdleDispose();
};

  ctx.hideAllMiniPanels = function hideAllMiniPanels() {
  ctx.trayHoverArmed = false;
  clearTimeout(ctx.trayHoverHideTimer);
  ctx.trayHoverHideTimer = 0;
  const wasPanelRevealed = ctx.trayPanelRevealed;
  ctx.trayPanelRevealed = false;
  ctx.trayPanelPin = false;
  ctx.trayPanelAnchor = null;
  ctx.trayClassicPin = false;
  ctx.trayClassicAnchor = null;
  ctx.trayClassicRevealed = false;
  if (ctx.trayPanel && !ctx.trayPanel.isDestroyed()) {
    if (wasPanelRevealed) {
      ctx.parkTrayPanel(ctx.trayPanel);
      try { if (ctx.trayPanel.isFocused()) ctx.trayPanel.blur(); } catch { /* ignore */ }
      ctx.trayPanelLastHideAt = Date.now();
    } else {
      ctx.setWinPaused(ctx.trayPanel, true, { throttle: true });
    }
    if (ctx.win && !ctx.win.isDestroyed() && ctx.win.isVisible() && ctx.win.isFocused()) ctx.scheduleTrayPanelIdleDispose();
    else ctx.scheduleTrayPanelParkDispose();
  }
  if (ctx.trayClassic && !ctx.trayClassic.isDestroyed()) {
    if (ctx.trayClassic.isVisible()) {
      try { ctx.trayClassic.hide(); } catch { /* ignore */ }
      ctx.trayClassicLastHideAt = Date.now();
    }
    ctx.setWinPaused(ctx.trayClassic, true, { throttle: true });
  }
  if (ctx.trayClassic && !ctx.trayClassic.isDestroyed()) ctx.scheduleClassicTrayIdleDispose();
};

  ctx.visibleMiniPanel = function visibleMiniPanel() {
  if (ctx.trayPanel && !ctx.trayPanel.isDestroyed() && ctx.trayPanelRevealed) {
    return { panel: ctx.trayPanel, kind: 'taskbar', anchor: ctx.trayPanelAnchor, pin: ctx.trayPanelPin };
  }
  if (ctx.trayClassic && !ctx.trayClassic.isDestroyed() && ctx.trayClassic.isVisible()) {
    return { panel: ctx.trayClassic, kind: 'tray', anchor: ctx.trayClassicAnchor, pin: ctx.trayClassicPin };
  }
  return null;
};

  ctx.handleTrayRightClick = function handleTrayRightClick() {
  if (ctx.appQuitting) return;
  if (ctx.trayPanel && !ctx.trayPanel.isDestroyed() && ctx.trayPanelRevealed) ctx.hideTrayPanel();
  const visible = !!(ctx.trayClassic && !ctx.trayClassic.isDestroyed() && ctx.trayClassic.isVisible());
  if (visible) {
    ctx.trayClassicBlurHideAt = 0;
    ctx.hideClassicTray();
    return;
  }
  // 失焦事件通常先于 tray 的 right-click 到达：检测到刚刚是失焦收起的，本次右键视为「关闭」动作
  if (ctx.trayClassicBlurHideAt && Date.now() - ctx.trayClassicBlurHideAt < 600) {
    ctx.trayClassicBlurHideAt = 0;
    return;
  }
  if (Date.now() - ctx.trayClassicLastHideAt < 180) return;
  // v5.87：托盘图标不再悬停弹出（悬停只保留任务栏按钮的方形迷你面板）；托盘图标改为右键弹出、左键打开主界面
  ctx.showClassicTrayPanel(false, { anchor: ctx.trayPopupAnchorRect() });
};

  ctx.normalizeTrayBounds = function normalizeTrayBounds(b) {
  if (!b || !(b.width > 0) || !(b.height > 0)) return null;
  let displays = [];
  try { displays = screen.getAllDisplays(); } catch { return null; }
  for (const d of displays) {
    const f = d.bounds;
    if (b.x + b.width > f.x && b.x < f.x + f.width && b.y + b.height > f.y && b.y < f.y + f.height) return b;
  }
  return null;
};

  ctx.trayIconBounds = function trayIconBounds() {
  if (!ctx.tray) return null;
  if (ctx.devTrayIconOverride) return ctx.devTrayIconOverride;
  const now = Date.now();
  if (ctx.trayIconBoundsCache && now - ctx.trayIconBoundsCacheAt < 300) return ctx.trayIconBoundsCache;
  let b = null;
  try { b = ctx.tray.getBounds(); } catch { return null; }
  ctx.trayIconBoundsCache = ctx.normalizeTrayBounds(b);
  ctx.trayIconBoundsCacheAt = now;
  return ctx.trayIconBoundsCache;
};

  ctx.pointInRect = function pointInRect(p, r, pad) {
  const d = pad || 0;
  return p.x >= r.x - d && p.x <= r.x + r.width + d && p.y >= r.y - d && p.y <= r.y + r.height + d;
};

  ctx.winRustHoverSkipPath = function winRustHoverSkipPath() {
    try { return path.join(process.env.APPDATA || app.getPath('appData'), 'topbar-hover-skip.txt'); } catch { return ''; }
  };

  // v6.10.19：与 WinRust topbar 的悬停外部接管协议（%APPDATA%\topbar-hover-skip.txt）
  // 每行可写「应用 exe 全路径或文件名|守护进程名」：守护进程 FairyTaskbar.exe 存活时，topbar 不显示该应用的预览窗和提示条，
  // 改由本软件的迷你播放面板接管；守护进程退出（崩溃/退出/重启间隙）后 topbar 自动恢复原生预览，不会留下无面板可用的死区。
  ctx.syncWinRustHoverSkip = function syncWinRustHoverSkip(on) {
    const file = ctx.winRustHoverSkipPath();
    if (!file) return;
    try {
      const exeRaw = String(process.execPath || '').trim();
      if (!exeRaw) return;
      const token = exeRaw.toLowerCase();
      const base = path.basename(exeRaw).toLowerCase();
      const guard = 'FairyTaskbar.exe';
      const guardLower = guard.toLowerCase();
      let lines = [];
      try { lines = fs.readFileSync(file, 'utf8').split(/\r?\n/); } catch { /* 文件不存在时按空处理 */ }
      const kept = [];
      for (const ln of lines) {
        const t = String(ln || '').trim();
        if (!t) continue;
        if (t.startsWith('#')) { kept.push(t); continue; }
        const bar = t.indexOf('|');
        const appTok = (bar >= 0 ? t.slice(0, bar) : t).trim().toLowerCase();
        const guardTok = bar >= 0 ? t.slice(bar + 1).trim().toLowerCase() : '';
        const ours = appTok === token || (guardTok === guardLower && (appTok === base || appTok.endsWith('\\' + base)));
        if (!ours) kept.push(t);
      }
      if (on) {
        if (!kept.some((l) => l.startsWith('# topbar-hover-skip'))) {
          kept.unshift('# topbar-hover-skip: app-exe|guard-exe; while the guard process runs, topbar skips the app hover preview/tip');
        }
        kept.push(token + '|' + guard);
      }
      if (kept.length === 0 || (!on && kept.every((l) => l.startsWith('#')))) {
        try { fs.unlinkSync(file); } catch { /* ignore */ }
        return;
      }
      const body = kept.join('\n') + '\n';
      const tmp = file + '.tmp-' + process.pid;
      try {
        fs.writeFileSync(tmp, body, 'utf8');
        fs.renameSync(tmp, file);
      } catch {
        try { fs.unlinkSync(tmp); } catch { /* ignore */ }
        try { fs.writeFileSync(file, body, 'utf8'); } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
  };

  ctx.taskbarHelperPath = function taskbarHelperPath() {
  const name = 'FairyTaskbar.exe';
  if (app.isPackaged) return path.join(process.resourcesPath, 'audio', name);
  return path.join(__dirname, '..', 'tools', 'audio-host', 'bin', name);
};

  ctx.taskbarHelperArgs = function taskbarHelperArgs() {
  const args = Array.isArray(ctx.TASKBAR_HELPER_ARGS) ? ctx.TASKBAR_HELPER_ARGS.slice() : [];
  try {
    if (ctx.win && !ctx.win.isDestroyed()) {
      const buf = ctx.win.getNativeWindowHandle();
      if (buf && buf.length >= 8) args.push('--main-hwnd', buf.readBigUInt64LE(0).toString());
      else if (buf && buf.length >= 4) args.push('--main-hwnd', String(buf.readUInt32LE(0)));
    }
  } catch { /* ignore */ }
  let suppress = true;
  try { const s = (ctx.store && ctx.store.get('settings')) || {}; suppress = s.taskbarSuppressPreview !== false; } catch { /* ignore */ }
  args.push('--suppress', suppress ? '1' : '0');
  return { args, suppress };
};

  ctx.setTaskbarSuppressPreview = function setTaskbarSuppressPreview(on) {
  const val = !!on;
  try {
    const s = (ctx.store && ctx.store.get('settings')) || {};
    s.taskbarSuppressPreview = val;
    if (ctx.store && ctx.store.set) ctx.store.set('settings', s);
  } catch { /* ignore */ }
  const child = ctx.taskbarHelper;
  // v6.10.19：切换时重启任务栏助手，让新进程直接以对应 --suppress 参数启动并同步 WinRust 规则，
  // 避免旧进程切换 suppress 状态后残留状态导致原生预览不恢复或拦截延迟。
  if (child && !ctx.appQuitting) {
    ctx.stopTaskbarHelper();
    ctx.startTaskbarHelper();
    return;
  }
  try { if (child && child.stdin && !child.stdin.destroyed) child.stdin.write(JSON.stringify({ ev: 'cmd', suppress: val }) + '\n'); } catch { /* ignore */ }
  try { ctx.syncWinRustHoverSkip(false); } catch { /* ignore */ }
};

  ctx.startTaskbarHelper = function startTaskbarHelper() {
  if (process.platform !== 'win32' || ctx.taskbarHelper || ctx.appQuitting) return;
  if (process.env.SONA_NO_TASKBAR_HELPER === '1') return;
  const exe = ctx.taskbarHelperPath();
  if (!fs.existsSync(exe)) return;
  try {
    const { spawn } = require('child_process');
    const built = ctx.taskbarHelperArgs();
    const child = spawn(exe, built.args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    ctx.taskbarHelper = child;
    ctx.taskbarHelperBuf = '';
    try { ctx.syncWinRustHoverSkip(built.suppress); } catch { /* ignore */ }
    let lastOver = false;
    let lastGen = -1;
    let shellGen = ctx.taskbarHelperShellGen || 0;
    let aliveTimer = 0;
    let heartbeatTimer = 0;
    const clearHelperTimers = () => {
      clearTimeout(aliveTimer); aliveTimer = 0;
      clearInterval(heartbeatTimer); heartbeatTimer = 0;
    };
    // 存活满 20 秒说明运行稳定，重置退避档位
    aliveTimer = setTimeout(() => { ctx.taskbarHelperRestartAttempt = 0; }, 20000);
    try { child.stdout.setEncoding('utf8'); } catch { /* ignore */ }
    try {
      child.stdin.on('error', () => {});
      child.stdin.write(JSON.stringify({ ev: 'cmd', suppress: built.suppress }) + '\n');
      heartbeatTimer = setInterval(() => {
        try { if (ctx.taskbarHelper === child && child.stdin && !child.stdin.destroyed) child.stdin.write('{"ev":"ping"}\n'); } catch { /* ignore */ }
      }, 1500);
      if (heartbeatTimer && typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref();
    } catch { /* ignore */ }
    child.stdout.on('data', (chunk) => {
      ctx.taskbarHelperBuf += chunk;
      // 8KiB 单行上限：畸形/超长输出直接丢弃，防内存无限增长
      if (ctx.taskbarHelperBuf.length > 8192 && ctx.taskbarHelperBuf.indexOf('\n') < 0) {
        ctx.taskbarHelperBuf = '';
        return;
      }
      let idx;
      while ((idx = ctx.taskbarHelperBuf.indexOf('\n')) >= 0) {
        const line = ctx.taskbarHelperBuf.slice(0, idx).trim();
        ctx.taskbarHelperBuf = ctx.taskbarHelperBuf.slice(idx + 1);
        if (!line || line.length > 8192) continue;
        let msg = null;
        try { msg = JSON.parse(line); } catch { continue; }
        if (!msg || msg.ev !== 'state') continue;
        const msgGen = Number.isFinite(Number(msg.gen)) ? Number(msg.gen) : 0;
        if (msgGen && lastGen && msgGen < lastGen) continue; // 丢弃乱序旧帧
        lastGen = Math.max(lastGen, msgGen);
        let nextRect = null;
        if (Array.isArray(msg.rect) && msg.rect.length === 4) {
          const nums = msg.rect.map(Number);
          if (nums.every((v) => Number.isFinite(v)) && nums[2] > 2 && nums[2] <= 600 && nums[3] > 2 && nums[3] <= 600 && Math.abs(nums[0]) < 200000 && Math.abs(nums[1]) < 200000) {
            nextRect = { l: nums[0], t: nums[1], w: nums[2], h: nums[3] };
          }
        }
        const msgShellGen = Number.isFinite(Number(msg.shellGen)) && Number(msg.shellGen) > 0 ? Number(msg.shellGen) : 1;
        const prevRect = ctx.taskbarHelperInfo && ctx.taskbarHelperInfo.rect;
        // shellGen 变化说明 explorer 已重启：旧矩形作废，等本轮新矩形（若本帧无矩形则置 null 下轮刷新）
        const prevSameShell = shellGen === 0 || shellGen === msgShellGen;
        shellGen = msgShellGen;
        ctx.taskbarHelperShellGen = msgShellGen;
        const wasOver = lastOver;
        lastOver = !!msg.over;
        ctx.taskbarHelperInfo = {
          ready: true,
          over: !!msg.over,
          rect: nextRect || (prevSameShell ? prevRect : null) || null,
          shellGen: msgShellGen,
          hidden: Number(msg.hidden) || 0,
          sup: msg.sup === 0 ? 0 : 1,
          at: Date.now(),
        };
        if (lastOver && !wasOver) {
          try { ctx.onTaskbarButtonOver(); } catch { /* ignore */ }
        }
      }
    });
    let exited = false;
    const onGone = () => {
      if (exited) return;
      exited = true;
      clearHelperTimers();
      if (ctx.taskbarHelper !== child) return;
      ctx.taskbarHelper = null;
      ctx.taskbarHelperInfo = { ready: false, over: false, rect: (ctx.taskbarHelperInfo && ctx.taskbarHelperInfo.rect) || null, shellGen, hidden: (ctx.taskbarHelperInfo && ctx.taskbarHelperInfo.hidden) || 0, at: Date.now() };
      try { ctx.syncWinRustHoverSkip(false); } catch { /* ignore */ }
      if (ctx.appQuitting) return;
      clearTimeout(ctx.taskbarHelperRestartTimer);
      // v6.9.96：重启退避 1s → 2s → 4s → 8s → 30s 封顶（替代原固定 12s 快重试/慢恢复），并设独立开关
      const attempt = Number(ctx.taskbarHelperRestartAttempt) || 0;
      const delays = [1000, 2000, 4000, 8000, 30000];
      const delay = delays[Math.min(attempt, delays.length - 1)];
      ctx.taskbarHelperRestartAttempt = attempt + 1;
      ctx.taskbarHelperRestartTimer = setTimeout(() => {
        ctx.taskbarHelperRestartTimer = 0;
        ctx.startTaskbarHelper();
      }, delay);
      if (ctx.taskbarHelperRestartTimer && typeof ctx.taskbarHelperRestartTimer.unref === 'function') ctx.taskbarHelperRestartTimer.unref();
    };
    child.on('exit', onGone);
    child.on('error', onGone);
  } catch {
    ctx.taskbarHelper = null;
  }
};

  ctx.stopTaskbarHelper = function stopTaskbarHelper() {
  clearTimeout(ctx.taskbarHelperRestartTimer);
  ctx.taskbarHelperRestartTimer = 0;
  ctx.taskbarHelperRestartAttempt = 0;
  const child = ctx.taskbarHelper;
  ctx.taskbarHelper = null;
  ctx.taskbarHelperInfo = { ready: false, over: false, rect: null, hidden: ctx.taskbarHelperInfo.hidden || 0, at: Date.now() };
  try { ctx.syncWinRustHoverSkip(false); } catch { /* ignore */ }
  if (!child) return;
  try { if (child.stdin) { child.stdin.write('quit\n'); child.stdin.end(); } } catch { /* ignore */ }
  try { child.kill(); } catch { /* ignore */ }
};

  ctx.taskbarButtonDipRect = function taskbarButtonDipRect() {
  if (ctx.devTaskbarOverride) return ctx.devTaskbarOverride.rect;
  const r = ctx.taskbarHelperInfo && ctx.taskbarHelperInfo.rect;
  if (!r || !(r.w > 2) || !(r.h > 2)) return null;
  try {
    const a = screen.screenToDipPoint({ x: r.l, y: r.t });
    const b = screen.screenToDipPoint({ x: r.l + r.w, y: r.t + r.h });
    return ctx.normalizeTrayBounds({ x: Math.round(a.x), y: Math.round(a.y), width: Math.round(b.x - a.x), height: Math.round(b.y - a.y) });
  } catch { return null; }
};

  ctx.taskbarHoverState = function taskbarHoverState(cursor) {
  if (ctx.devTaskbarOverride) {
    const rect = ctx.devTaskbarOverride.rect;
    const over = !!(rect && ctx.devTaskbarOverride.visible !== false && ctx.pointInRect(cursor, rect, 2));
    return { rect, over };
  }
  const rect = ctx.taskbarButtonDipRect();
  const over = !!(rect && ctx.taskbarHelperInfo && ctx.taskbarHelperInfo.ready && ctx.taskbarHelperInfo.over);
  return { rect, over };
};

  ctx.onTaskbarButtonOver = function onTaskbarButtonOver() {
  if (ctx.appQuitting || !ctx.trayHoverArmed) return;
  if (ctx.visibleMiniPanel()) return;
  const tkb = ctx.taskbarButtonDipRect();
  if (!tkb) return;
  ctx.trayHoverArmed = false;
  // 任务栏按钮悬停始终使用极简正方形面板（托盘图标悬停使用经典横向面板）
  ctx.showTrayPanel(false, { passive: true, anchor: { kind: 'taskbar', rect: tkb } });
};

  ctx.hoverAnchorOverNow = function hoverAnchorOverNow(cursor) {
  const tb = ctx.trayIconBounds();
  if (tb && ctx.pointInRect(cursor, tb, 2)) return true;
  try { return !!ctx.taskbarHoverState(cursor).over; } catch { return false; }
};

  // v6.9.96：四向任务栏通用走廊——取锚点与面板的外包矩形并外扩 8px，上下左右任一侧任务栏滑向面板都不误关
  ctx.inAnchorCorridor = function inAnchorCorridor(cursor, anchor, panelBounds) {
  if (!cursor || !anchor || !panelBounds) return false;
  if (!(anchor.width > 0) || !(anchor.height > 0) || !(panelBounds.width > 0) || !(panelBounds.height > 0)) return false;
  const left = Math.min(anchor.x, panelBounds.x) - 8;
  const right = Math.max(anchor.x + anchor.width, panelBounds.x + panelBounds.width) + 8;
  const top = Math.min(anchor.y, panelBounds.y) - 8;
  const bottom = Math.max(anchor.y + anchor.height, panelBounds.y + panelBounds.height) + 8;
  return cursor.x >= left && cursor.x <= right && cursor.y >= top && cursor.y <= bottom;
};

  ctx.hideHoverTrayPanel = function hideHoverTrayPanel() {
  if (ctx.appQuitting || ctx.trayPanelPin || ctx.trayClassicPin) return;
  if (ctx.visibleMiniPanel()) ctx.hideAllMiniPanels();
};

  ctx.startTrayHoverWatch = function startTrayHoverWatch() {
  if (ctx.trayHoverTimer || process.platform === 'darwin') return;
  // v6.3：自适应定时器——面板显示期间与光标在按钮上时保持 TRAY_HOVER_POLL_MS 原间隔，
  // 其余空闲时间降到 250ms（即时弹窗由辅助进程 ev:'state' 边沿消息触发，250ms 仅为兜底），避免每秒 20 次空转。
  const scheduleNext = (delay) => {
    ctx.trayHoverTimer = setTimeout(tick, delay);
    if (ctx.trayHoverTimer && typeof ctx.trayHoverTimer.unref === 'function') ctx.trayHoverTimer.unref();
  };
  const tick = () => {
    if (ctx.appQuitting) return;
    let nextDelay = ctx.TRAY_HOVER_POLL_MS;
    try {
    const cursor = ctx.cursorScreenPoint();
    const tb = ctx.trayIconBounds();
    const overTray = !!tb && ctx.pointInRect(cursor, tb, 2);
    const tk = ctx.taskbarHoverState(cursor);
    const overTaskbar = !!tk.over && !!tk.rect;
    // v5.87：只按任务栏按钮是否悬停来上膛；托盘图标不再悬停弹窗，不影响从托盘图标直接移到任务栏按钮
    if (!overTaskbar) ctx.trayHoverArmed = true;
      const vis = ctx.visibleMiniPanel();
      if (!vis) {
        nextDelay = overTaskbar ? ctx.TRAY_HOVER_POLL_MS : 250;
        if (ctx.trayHoverArmed) {
          if (overTaskbar && tk.rect) {
            ctx.trayHoverArmed = false;
            // v5.87：悬停只为任务栏按钮弹方形迷你面板；托盘图标悬停不再弹窗，改为右键弹出经典托盘面板（从图标上方弹出）
            ctx.showTrayPanel(false, { passive: true, anchor: { kind: 'taskbar', rect: tk.rect } });
          }
        }
        return;
      }
    const panel = vis.panel;
    let pb = null;
    try { pb = panel.getBounds(); } catch { /* ignore */ }
    if (!pb) return;
    const overPanel = ctx.pointInRect(cursor, pb, 3);
    // 锚点候选：当前有效的托盘图标、当前有效的任务栏按钮、弹出时记录的锚点（面板滑到其他位置时兜底）
    const anchorRects = [];
    if (tb) anchorRects.push(tb);
    if (tk.rect) anchorRects.push(tk.rect);
    if (vis.anchor && vis.anchor.rect && vis.anchor.rect.width > 0) anchorRects.push(vis.anchor.rect);
    let inChannel = false;
    for (const a of anchorRects) {
      if (ctx.inAnchorCorridor(cursor, a, pb)) { inChannel = true; break; }
    }
    const keep = overTray || overTaskbar || overPanel || inChannel;
    if (keep) {
      clearTimeout(ctx.trayHoverHideTimer);
      ctx.trayHoverHideTimer = 0;
    } else if (!vis.pin && ctx.trayHoverArmed && !ctx.trayHoverHideTimer) {
      ctx.trayHoverHideTimer = setTimeout(() => {
        ctx.trayHoverHideTimer = 0;
        const cur = ctx.visibleMiniPanel();
        if (ctx.appQuitting || !cur || cur.pin) return;
        const c2 = ctx.cursorScreenPoint();
        let b2 = null;
        try { b2 = cur.panel.getBounds(); } catch { /* ignore */ }
        if (!b2 || ctx.pointInRect(c2, b2, 3) || ctx.hoverAnchorOverNow(c2)) return;
        // 延时到期再复查一次联合走廊（光标正在锚点与面板之间移动时不关）
        let inCh2 = false;
        for (const a of anchorRects) { if (ctx.inAnchorCorridor(c2, a, b2)) { inCh2 = true; break; } }
        if (inCh2) return;
        ctx.hideAllMiniPanels();
      }, ctx.TRAY_HOVER_HIDE_DELAY);
      if (ctx.trayHoverHideTimer && typeof ctx.trayHoverHideTimer.unref === 'function') ctx.trayHoverHideTimer.unref();
      }
    } catch { /* ignore */ } finally {
      if (!ctx.appQuitting) scheduleNext(nextDelay);
    }
  };
  scheduleNext(ctx.TRAY_HOVER_POLL_MS);
};

  ctx.stopTrayHoverWatch = function stopTrayHoverWatch() {
  clearTimeout(ctx.trayHoverTimer);
  clearInterval(ctx.trayHoverTimer);
  ctx.trayHoverTimer = 0;
  clearTimeout(ctx.trayHoverHideTimer);
  ctx.trayHoverHideTimer = 0;
};

  ctx.createTray = function createTray() {
  if (ctx.tray) return;
  let img = null;
  try {
    const ico = path.join(__dirname, '..', 'assets', 'icon.ico');
    const png = path.join(__dirname, '..', 'assets', 'icon.png');
    if (process.platform === 'win32' && fs.existsSync(ico)) {
      img = nativeImage.createFromPath(ico);
      if (img && !img.isEmpty()) {
        const sz = img.getSize();
        // 托盘图标保持小尺寸，避免 Windows 通知区域缩放发糊
        if (sz.width > 32 || sz.height > 32) {
          const best = img.resize({ width: 32, height: 32, quality: 'best' });
          if (best && !best.isEmpty()) img = best;
        }
      }
    }
    if (!img || img.isEmpty()) {
      img = nativeImage.createFromPath(fs.existsSync(png) ? png : ico);
      if (img && !img.isEmpty()) {
        const sz = img.getSize();
        if (sz.width > 16 || sz.height > 16) img = img.resize({ width: 16, height: 16, quality: 'best' });
      }
    }
  } catch { /* ignore */ }
  if (!img || img.isEmpty()) img = nativeImage.createEmpty();
  ctx.tray = new Tray(img);
  try { ctx.tray.setToolTip('Fairy Music'); } catch { /* ignore */ }
  ctx.tray.on('click', () => { ctx.hideAllMiniPanels(); ctx.showMainWindow(); });
  ctx.tray.on('double-click', () => { ctx.hideAllMiniPanels(); ctx.showMainWindow(); });
  ctx.tray.on('right-click', () => ctx.handleTrayRightClick());
  ctx.startTrayHoverWatch();
  ctx.startTaskbarHelper();
  ctx.applyTrayMenu();
  // v5.84：提前把悬停面板创建好并加载完成，第一次悬停也能秒开
  // v5.91：不再在启动时常驻第二个渲染进程 —— 主窗口聚焦 15 秒后释放任务栏面板，切到后台时自动预热；
  // 托盘经典面板改为右键首次使用时创建、隐藏 30 秒后释放。两者合计启动与前台可省约 220MB。
  clearTimeout(ctx.trayPanelWarmTimer);
  ctx.trayPanelWarmTimer = 0;
  ctx.scheduleTrayPanelIdleDispose();
  if (ctx.trayPanelWarmTimer && typeof ctx.trayPanelWarmTimer.unref === 'function') ctx.trayPanelWarmTimer.unref();
};

  ctx.maybeShowTrayHint = function maybeShowTrayHint() {
  if (!ctx.tray || !ctx.store || ctx.appQuitting) return;
  try {
    const s = ctx.store.get('settings');
    if (s.trayHintShown) return;
    s.trayHintShown = true;
    ctx.store.set('settings', s);
    if (typeof ctx.tray.displayBalloon === 'function') {
      ctx.tray.displayBalloon({
        iconType: 'info',
        title: 'Fairy Music 仍在后台运行',
        content: '音乐与下载会继续。右键托盘图标打开迷你播放器，可直接切歌、暂停与退出软件；左键打开主界面。',
      });
    }
  } catch { /* 部分 Windows 版本禁用气泡提示，忽略即可 */ }
};
}

module.exports = { installTrayManager };
