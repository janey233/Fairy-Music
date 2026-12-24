'use strict';
// 第二阶段行为等价重构拆分自 main/main.js：桌面悬浮小组件窗口生命周期、尺寸钳制、拖动缩放与文本取色。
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

function installWidgetManager(ctx) {
  ctx.widgetEnabled = function widgetEnabled() {
  const s = (ctx.store && ctx.store.get('settings')) || {};
  return s.desktopWidget === true;
};

  ctx.clampWidgetSize = function clampWidgetSize(w, h) {
  const width = Math.max(ctx.WIDGET_MIN_W, Math.min(ctx.WIDGET_MAX_W, Math.round(Number(w) || ctx.WIDGET_W)));
  const height = Math.max(ctx.WIDGET_MIN_H, Math.min(ctx.WIDGET_MAX_H, Math.round(Number(h) || ctx.WIDGET_H)));
  return { width, height };
};

  ctx.widgetSize = function widgetSize() {
  const s = (ctx.store && ctx.store.get('settings')) || {};
  return ctx.clampWidgetSize(s.widgetW, s.widgetH);
};

  ctx.setWidgetBoundsClamped = function setWidgetBoundsClamped(b) {
  if (!ctx.widgetWin || ctx.widgetWin.isDestroyed()) return;
  const size = ctx.clampWidgetSize(b.width, b.height);
  let x = Math.round(Number(b.x) || 0);
  let y = Math.round(Number(b.y) || 0);
  try {
    const d = screen.getDisplayNearestPoint({ x: x + size.width / 2, y: y + size.height / 2 });
    const a = d.workArea;
    x = Math.max(a.x, Math.min(x, a.x + a.width - size.width));
    y = Math.max(a.y, Math.min(y, a.y + a.height - size.height));
  } catch { /* ignore */ }
  try { ctx.widgetWin.setBounds({ x, y, width: size.width, height: size.height }); } catch { /* ignore */ }
};

  ctx.buildWidgetState = function buildWidgetState() {
  const base = ctx.buildTrayPanelState();
  const s = (ctx.store && ctx.store.get('settings')) || {};
  const op = Number(s.widgetOpacity);
  return {
    playback: {
      ...base.playback,
      volume: Math.max(0, Math.min(100, Math.round(Number(ctx.trayPlayback.volume) || 0))),
      muted: !!ctx.trayPlayback.muted,
      currentTime: Math.max(0, Number(ctx.trayPlayback.currentTime) || 0),
      duration: Math.max(0, Number(ctx.trayPlayback.duration) || 0),
    },
    theme: base.theme,
    // v5.58：主题风格 / 扁平风皮肤变量与托盘迷你播放器走同一份快照
    themeInfo: base.themeInfo,
    font: base.font,
    accent: base.accent,
    opacity: Number.isFinite(op) ? Math.max(0.55, Math.min(1, op)) : 1,
    widgetStyle: s.widgetStyle === 'immersive' ? 'immersive' : 'card',
    size: ctx.widgetSize(),
    // v5.65：桌面背景明暗 -> 沉浸式文字配色（light 用白字 / dark 用深色字）
    textMode: ctx.widgetTextMode,
  };
};

  ctx.pushWidgetState = function pushWidgetState() {
  // 悬浮小组件不可见时不构建状态、不发 IPC；显示前由 showWidget() / show 事件补推最新状态
  if (!ctx.isWidgetWinShown()) return;
  try { ctx.widgetWin.webContents.send('widget:state', ctx.buildWidgetState()); } catch { /* ignore */ }
};

  ctx.sendWidgetTextMode = function sendWidgetTextMode() {
  if (!ctx.widgetWin || ctx.widgetWin.isDestroyed()) return;
  try { ctx.widgetWin.webContents.send('widget:text-mode', { mode: ctx.widgetTextMode }); } catch { /* ignore */ }
};

  ctx.scheduleWidgetTextSample = function scheduleWidgetTextSample(delay) {
  clearTimeout(ctx.widgetTextTimer);
  ctx.widgetTextTimer = setTimeout(() => { ctx.refreshWidgetTextMode(true); }, Math.max(60, Number(delay) || 180));
};

  ctx.refreshWidgetTextMode = async function refreshWidgetTextMode(force) {
  if (!ctx.widgetWin || ctx.widgetWin.isDestroyed() || !ctx.widgetWin.isVisible()) return;
  const s = (ctx.store && ctx.store.get('settings')) || {};
  if (s.widgetStyle !== 'immersive') {
    if (ctx.widgetTextMode !== 'light') { ctx.widgetTextMode = 'light'; ctx.sendWidgetTextMode(); }
    return;
  }
  if (ctx.widgetTextBusy) return;
  ctx.widgetTextBusy = true;
  let mode = ctx.widgetTextMode;
  try {
    const b = ctx.widgetWin.getBounds();
    const display = screen.getDisplayMatching(b);
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 320, height: 180 }, fetchWindowIcons: false });
    if (!sources || !sources.length) throw new Error('no screen source');
    const src = sources.find((x) => String(x.display_id) === String(display.id)) || sources[0];
    const img = src && src.thumbnail;
    if (!img || (typeof img.isEmpty === 'function' && img.isEmpty())) throw new Error('empty thumbnail');
    const size = img.getSize();
    const buf = img.toBitmap();
    const W = size.width, H = size.height;
    if (!buf || !W || !H || buf.length < W * H * 4) throw new Error('bad bitmap');
    const db = display.bounds || { x: 0, y: 0, width: W, height: H };
    const kx = W / Math.max(1, db.width), ky = H / Math.max(1, db.height);
    const rx = Math.round((b.x - db.x) * kx);
    const ry = Math.round((b.y - db.y) * ky);
    const rw = Math.max(1, Math.round(b.width * kx));
    const rh = Math.max(1, Math.round(b.height * ky));
    const pad = Math.max(5, Math.round(12 * kx));
    const x0 = Math.max(0, rx - pad), x1 = Math.min(W - 1, rx + rw + pad);
    const y0 = Math.max(0, ry - pad), y1 = Math.min(H - 1, ry + rh + pad);
    let sr = 0, sg = 0, sb = 0, n = 0;
    const step = W > 280 ? 2 : 1;
    const lin = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
    for (let y = y0; y <= y1; y += step) {
      const yOff = y * W * 4;
      for (let x = x0; x <= x1; x += step) {
        // 只取小组件矩形外侧的一圈，避免把组件自身像素算进去
        if (x >= rx && x <= rx + rw && y >= ry && y <= ry + rh) continue;
        const i = yOff + x * 4;
        sb += buf[i]; sg += buf[i + 1]; sr += buf[i + 2];
        n++;
      }
    }
    if (n > 12) {
      const L = 0.2126 * lin(sr / n) + 0.7152 * lin(sg / n) + 0.0722 * lin(sb / n);
      const whiteC = 1.05 / (L + 0.05);
      const darkC = (L + 0.05) / 0.05;
      if (darkC > whiteC * 1.12) mode = 'dark';
      else if (whiteC > darkC * 1.12) mode = 'light';
    }
  } catch { /* 采样失败时保持上一次结果 */ }
  finally { ctx.widgetTextBusy = false; }
  if (mode !== ctx.widgetTextMode || force) {
    ctx.widgetTextMode = mode;
    ctx.sendWidgetTextMode();
  }
};

  ctx.ensureWidgetTextPoll = function ensureWidgetTextPoll() {
  if (ctx.widgetTextPoll) return;
  // v5.68：桌面背景采样从 6s 放宽到 20s（拖动/缩放/显示时仍即时重采样），减少沉浸式组件常驻时的截屏占用
  ctx.widgetTextPoll = setInterval(() => {
    if (!ctx.widgetWin || ctx.widgetWin.isDestroyed() || !ctx.widgetWin.isVisible()) return;
    const s = (ctx.store && ctx.store.get('settings')) || {};
    if (s.widgetStyle === 'immersive') ctx.refreshWidgetTextMode(false);
  }, ctx.superPerfBoot ? 40000 : 20000);
};

  ctx.widgetSavedPos = function widgetSavedPos() {
  const s = (ctx.store && ctx.store.get('settings')) || {};
  const b = s.widgetBounds;
  if (b && Number.isFinite(b.x) && Number.isFinite(b.y)) return { x: Math.round(b.x), y: Math.round(b.y) };
  return null;
};

  ctx.saveWidgetBounds = function saveWidgetBounds() {
  if (!ctx.widgetWin || ctx.widgetWin.isDestroyed() || !ctx.store) return;
  try {
    const b = ctx.widgetWin.getBounds();
    const s = ctx.store.get('settings');
    s.widgetBounds = { x: b.x, y: b.y };
    ctx.store.set('settings', s);
  } catch { /* ignore */ }
};

  ctx.saveWidgetSize = function saveWidgetSize() {
  if (!ctx.widgetWin || ctx.widgetWin.isDestroyed() || !ctx.store) return;
  try {
    const b = ctx.widgetWin.getBounds();
    const size = ctx.clampWidgetSize(b.width, b.height);
    const s = ctx.store.get('settings');
    s.widgetW = size.width;
    s.widgetH = size.height;
    s.widgetBounds = { x: b.x, y: b.y };
    ctx.store.set('settings', s);
    try { ctx.sendToWin('widget:size', size); } catch { /* ignore */ }
  } catch { /* ignore */ }
};

  ctx.ensureWidget = function ensureWidget() {
  if (ctx.widgetWin && !ctx.widgetWin.isDestroyed()) return ctx.widgetWin;
  const disp = screen.getPrimaryDisplay();
  const wa = disp.workArea;
  const size = ctx.widgetSize();
  const WIDGET_W = size.width;
  const WIDGET_H = size.height;
  const saved = ctx.widgetSavedPos();
  let x = saved ? saved.x : wa.x + wa.width - WIDGET_W - 24;
  let y = saved ? saved.y : wa.y + wa.height - WIDGET_H - 24;
  // 保证窗口完全落在某个显示器工作区内（换显示器 / 改分辨率后仍可见）
  try {
    const d = screen.getDisplayNearestPoint({ x: x + WIDGET_W / 2, y: y + WIDGET_H / 2 });
    const a = d.workArea;
    x = Math.max(a.x, Math.min(x, a.x + a.width - WIDGET_W));
    y = Math.max(a.y, Math.min(y, a.y + a.height - WIDGET_H));
  } catch {
    x = Math.max(wa.x, Math.min(x, wa.x + wa.width - WIDGET_W));
    y = Math.max(wa.y, Math.min(y, wa.y + wa.height - WIDGET_H));
  }
  ctx.widgetWin = new BrowserWindow({
    width: WIDGET_W,
    height: WIDGET_H,
    x,
    y,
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
      preload: path.join(__dirname, 'widget-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: true,
      spellcheck: false,
    },
  });
  try { ctx.widgetWin.setAlwaysOnTop(true, 'floating'); } catch { /* ignore */ }
  ctx.setWinPaused(ctx.widgetWin, true, { throttle: true }); // 初始隐藏：先节流并暂停动画，show 时同步解除
  ctx.widgetWin.on('show', () => { ctx.syncWidgetWinThrottle(); });
  ctx.widgetWin.on('hide', () => { ctx.setWinPaused(ctx.widgetWin, true, { throttle: true }); });
  try { const st = (ctx.store && ctx.store.get('settings')) || {}; const op = Number(st.widgetOpacity); if (Number.isFinite(op)) ctx.widgetWin.setOpacity(Math.max(0.55, Math.min(1, op))); } catch { /* ignore */ }
  ctx.widgetWin.on('move', () => {
    clearTimeout(ctx.widgetMoveTimer);
    ctx.widgetMoveTimer = setTimeout(ctx.saveWidgetBounds, 260);
  });
  ctx.widgetWin.on('close', (e) => {
    if (ctx.appQuitting) return;
    e.preventDefault();
    ctx.hideWidget();
  });
  ctx.widgetWin.on('closed', () => { ctx.widgetWin = null; });
  ctx.ensureWidgetTextPoll();
  ctx.widgetWin.loadFile(path.join(__dirname, '..', 'renderer', 'widget.html'));
  return ctx.widgetWin;
};

  ctx.showWidget = function showWidget() {
  if (ctx.appQuitting || !ctx.widgetEnabled()) return;
  const w = ctx.ensureWidget();
  const reveal = () => {
    if (!ctx.widgetWin || ctx.widgetWin.isDestroyed() || ctx.appQuitting) return;
    if (!ctx.widgetEnabled() || ctx.widgetDismissed) return;
    try {
      ctx.setWinPaused(ctx.widgetWin, false, { throttle: false }); // 先解除节流与动画暂停再显示，首帧即流畅
      ctx.widgetWin.showInactive();
      ctx.widgetWin.setAlwaysOnTop(true, 'floating');
      // v5.81：桌面歌词与悬浮组件同时开启时，保证组件浮在歌词画布之上，两者互不遮挡、都能操作
      ctx.widgetWin.moveTop();
    } catch { /* ignore */ }
    ctx.pushWidgetState();
    ctx.scheduleWidgetTextSample(360);
  };
  if (w.webContents && w.webContents.isLoading()) {
    let done = false;
    const once = () => { if (done) return; done = true; reveal(); };
    try { w.webContents.once('did-finish-load', once); } catch { /* ignore */ }
    setTimeout(once, 700);
  } else reveal();
};

  ctx.hideWidget = function hideWidget() {
  if (!ctx.widgetWin || ctx.widgetWin.isDestroyed()) return;
  if (ctx.widgetWin.isVisible()) {
    try { ctx.widgetWin.hide(); } catch { /* ignore */ }
  }
  ctx.setWinPaused(ctx.widgetWin, true, { throttle: true });
};

  ctx.raiseWidgetAboveLyric = function raiseWidgetAboveLyric() {
  if (ctx.appQuitting || !ctx.widgetWin || ctx.widgetWin.isDestroyed() || !ctx.widgetWin.isVisible()) return;
  try {
    ctx.widgetWin.setAlwaysOnTop(true, 'floating');
    ctx.widgetWin.moveTop();
  } catch { /* ignore */ }
};

  ctx.cursorOverWidget = function cursorOverWidget() {
  if (!ctx.widgetWin || ctx.widgetWin.isDestroyed() || !ctx.widgetWin.isVisible()) return false;
  try {
    const b = ctx.widgetWin.getBounds();
    const p = ctx.cursorScreenPoint();
    return ctx.pointInRect(p, b, 2);
  } catch { return false; }
};
}

module.exports = { installWidgetManager };
