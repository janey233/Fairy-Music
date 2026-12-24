'use strict';
// 第二阶段按 IPC 域行为等价拆分自 main/main.js registerIpc：主窗口控制（win）、托盘面板、托盘状态与悬浮小组件 IPC。
// 通道注册数：16。原 registerIpc 的局部 helper 通过 ctx.ipc 共享，节流引用挂回 ctx。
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

function registerWindowIpc(ctx) {
  const h = ctx.ipc.h;
h('win:min', () => { ctx.win?.minimize(); return ctx.ok(); });
ipcMain.on('win:setBg', (_e, color) => {
    try {
      if (ctx.win && !ctx.win.isDestroyed() && /^#[0-9a-fA-F]{6}$/.test(String(color || ''))) ctx.win.setBackgroundColor(String(color));
    } catch { /* ignore */ }
  });
h('win:maxToggle', () => {
    if (!ctx.win) return ctx.ok();
    if (ctx.win.isMaximized()) ctx.win.unmaximize();
    else ctx.win.maximize();
    return ctx.ok();
  });
h('win:close', () => { ctx.win?.close(); return ctx.ok(); });
h('win:isMax', () => ctx.ok({ maximized: !!ctx.win?.isMaximized() }));
h('trayPanel:getState', (e) => {
    if (!ctx.ipc.isMiniPanelSender(e.sender)) return ctx.ok({});
    return ctx.ok(ctx.buildTrayPanelState());
  });
h('trayPanel:control', (e, action) => {
    if (!ctx.ipc.isMiniPanelSender(e.sender)) return ctx.ok({ ignored: true });
    const act = String(action || '');
    if (act === 'open-main') { ctx.hideAllMiniPanels(); ctx.showMainWindow(); }
    else if (act === 'close-panel') {
      if (ctx.trayPanel && !ctx.trayPanel.isDestroyed() && e.sender === ctx.trayPanel.webContents) ctx.hideTrayPanel();
      else if (ctx.trayClassic && !ctx.trayClassic.isDestroyed() && e.sender === ctx.trayClassic.webContents) ctx.hideClassicTray();
    }
    else if (act === 'quit') { ctx.hideAllMiniPanels(); ctx.quitApp(); }
    else if (act === 'prev' || act === 'next' || act === 'play-pause' || act === 'fav-current' || act === 'like-platform' || act === 'like-both') {
      if (ctx.win && !ctx.win.isDestroyed() && ctx.win.webContents) ctx.win.webContents.send('tray:action', { type: act });
    }
    return ctx.ok();
  });
h('widget:setEnabled', (e, on) => {
    const s = ctx.store.get('settings');
    s.desktopWidget = !!on;
    ctx.store.set('settings', s);
    if (!on) { ctx.widgetDismissed = false; ctx.hideWidget(); }
    else {
      ctx.widgetDismissed = false;
      // v5.59：开启后立即可见，不再要求先收进后台
      ctx.showWidget();
    }
    return ctx.ok({
      enabled: !!on,
      settings: {
        desktopWidget: s.desktopWidget === true,
        widgetOpacity: Number.isFinite(Number(s.widgetOpacity)) ? Math.max(0.55, Math.min(1, Number(s.widgetOpacity))) : 1,
        widgetW: ctx.widgetSize().width,
        widgetH: ctx.widgetSize().height,
        widgetStyle: s.widgetStyle === 'immersive' ? 'immersive' : 'card',
      },
    });
  });
h('widget:setOptions', (e, opts) => {
    const s = ctx.store.get('settings');
    const o = opts && typeof opts === 'object' ? opts : {};
    if (o.style === 'card' || o.style === 'immersive') {
      s.widgetStyle = o.style;
      ctx.store.set('settings', s);
    }
    if (o.opacity != null) {
      const op = Math.max(0.55, Math.min(1, Number(o.opacity)));
      if (Number.isFinite(op)) {
        s.widgetOpacity = op;
        ctx.store.set('settings', s);
        if (ctx.widgetWin && !ctx.widgetWin.isDestroyed()) { try { ctx.widgetWin.setOpacity(op); } catch { /* ignore */ } }
      }
    }
    if (o.preset && ctx.WIDGET_PRESETS[o.preset]) {
      const [w, h] = ctx.WIDGET_PRESETS[o.preset];
      s.widgetW = w; s.widgetH = h;
      ctx.store.set('settings', s);
      if (ctx.widgetWin && !ctx.widgetWin.isDestroyed()) {
        const b = ctx.widgetWin.getBounds();
        ctx.setWidgetBoundsClamped({ x: b.x, y: b.y, width: w, height: h });
      }
      ctx.sendToWin('widget:size', { width: s.widgetW, height: s.widgetH });
    } else if (o.width != null) {
      const cur = ctx.widgetSize();
      const size = ctx.clampWidgetSize(o.width, o.height != null ? o.height : cur.height);
      s.widgetW = size.width; s.widgetH = size.height;
      ctx.store.set('settings', s);
      if (ctx.widgetWin && !ctx.widgetWin.isDestroyed()) {
        const b = ctx.widgetWin.getBounds();
        ctx.setWidgetBoundsClamped({ x: b.x, y: b.y, width: size.width, height: size.height });
      }
      ctx.sendToWin('widget:size', size);
    }
    if (o.resetPos) {
      delete s.widgetBounds;
      s.widgetW = ctx.WIDGET_W; s.widgetH = ctx.WIDGET_H;
      ctx.store.set('settings', s);
      if (ctx.widgetWin && !ctx.widgetWin.isDestroyed()) {
        try {
          const wa = screen.getPrimaryDisplay().workArea;
          ctx.setWidgetBoundsClamped({ width: ctx.WIDGET_W, height: ctx.WIDGET_H, x: wa.x + wa.width - ctx.WIDGET_W - 24, y: wa.y + wa.height - ctx.WIDGET_H - 24 });
        } catch { /* ignore */ }
      }
      ctx.sendToWin('widget:size', { width: ctx.WIDGET_W, height: ctx.WIDGET_H });
    }
    ctx.pushWidgetState();
    ctx.scheduleWidgetTextSample(220);
    return ctx.ok({ settings: { desktopWidget: s.desktopWidget === true, widgetOpacity: Number.isFinite(Number(s.widgetOpacity)) ? Number(s.widgetOpacity) : 1, widgetW: ctx.widgetSize().width, widgetH: ctx.widgetSize().height, widgetStyle: s.widgetStyle === 'immersive' ? 'immersive' : 'card' } });
  });
h('widget:getState', (e) => {
    if (!ctx.widgetWin || ctx.widgetWin.isDestroyed() || e.sender !== ctx.widgetWin.webContents) return ctx.ok({});
    return ctx.ok(ctx.buildWidgetState());
  });
h('widget:control', (e, action, value) => {
    if (!ctx.widgetWin || ctx.widgetWin.isDestroyed() || e.sender !== ctx.widgetWin.webContents) return ctx.ok({ ignored: true });
    const act = String(action || '');
    if (act === 'open-main') { ctx.widgetDismissed = false; ctx.showMainWindow(); }
    else if (act === 'quit') { ctx.quitApp(); }
    else if (act === 'hide-widget') { ctx.widgetDismissed = true; ctx.hideWidget(); }
    else if (act === 'open-main' || act === 'toggle-open-main') { ctx.widgetDismissed = false; ctx.showMainWindow(); }
    else if (act === 'preset-size' && ctx.WIDGET_PRESETS[value]) {
      const [w, h] = ctx.WIDGET_PRESETS[value];
      const s = ctx.store.get('settings');
      s.widgetW = w; s.widgetH = h;
      ctx.store.set('settings', s);
      if (ctx.widgetWin && !ctx.widgetWin.isDestroyed()) {
        const b = ctx.widgetWin.getBounds();
        ctx.setWidgetBoundsClamped({ x: b.x, y: b.y, width: w, height: h });
      }
      ctx.sendToWin('widget:size', { width: w, height: h });
      ctx.pushWidgetState();
    }
    else if (act === 'prev' || act === 'next' || act === 'play-pause' || act === 'fav-current' || act === 'shuffle-toggle' || act === 'repeat-cycle' || act === 'mute-toggle' || act === 'set-volume') {
      if (ctx.win && !ctx.win.isDestroyed() && ctx.win.webContents) {
        const payload = { type: act };
        if (act === 'set-volume') payload.value = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
        ctx.win.webContents.send('tray:action', payload);
      }
    }
    return ctx.ok();
  });
ipcMain.on('widget:drag', (e, phase) => {
    if (!ctx.widgetWin || ctx.widgetWin.isDestroyed() || e.sender !== ctx.widgetWin.webContents) return;
    const now = Date.now();
    if (phase === 'start') {
      try { ctx.widgetDrag = { cx: screen.getCursorScreenPoint().x, cy: screen.getCursorScreenPoint().y, bounds: ctx.widgetWin.getBounds(), at: now }; } catch { ctx.widgetDrag = null; }
    } else if (now - (ctx.widgetMoveTimer || 0) < 16) {
      // 16ms 节流
    } else if (ctx.widgetDrag) {
      ctx.widgetMoveTimer = now;
      try {
        const p = screen.getCursorScreenPoint();
        const nx = ctx.widgetDrag.bounds.x + (p.x - ctx.widgetDrag.cx);
        const ny = ctx.widgetDrag.bounds.y + (p.y - ctx.widgetDrag.cy);
        ctx.widgetWin.setBounds({ x: Math.round(nx), y: Math.round(ny), width: ctx.widgetDrag.bounds.width, height: ctx.widgetDrag.bounds.height });
      } catch { /* ignore */ }
    }
  });
ipcMain.on('widget:dragEnd', (e) => {
    if (!ctx.widgetWin || ctx.widgetWin.isDestroyed() || e.sender !== ctx.widgetWin.webContents) return;
    // 放置后吸附到当前显示器工作区并保存位置
    try {
      const b = ctx.widgetWin.getBounds();
      ctx.setWidgetBoundsClamped(b);
    } catch { /* ignore */ }
    ctx.widgetDrag = null;
    ctx.saveWidgetBounds();
    ctx.scheduleWidgetTextSample(240);
  });
ipcMain.on('widget:resize', (e, phase) => {
    if (!ctx.widgetWin || ctx.widgetWin.isDestroyed() || e.sender !== ctx.widgetWin.webContents) return;
    const now = Date.now();
    if (phase === 'start') {
      try { ctx.widgetResize = { cx: screen.getCursorScreenPoint().x, cy: screen.getCursorScreenPoint().y, bounds: ctx.widgetWin.getBounds(), at: now }; } catch { ctx.widgetResize = null; }
    } else if (phase === 'move') {
      if (!ctx.widgetResize || now - ctx.widgetResize.at < 16) return;
      ctx.widgetResize.at = now;
      try {
        const p = screen.getCursorScreenPoint();
        const size = ctx.clampWidgetSize(ctx.widgetResize.bounds.width + (p.x - ctx.widgetResize.cx), ctx.widgetResize.bounds.height + (p.y - ctx.widgetResize.cy));
        ctx.setWidgetBoundsClamped({ x: ctx.widgetResize.bounds.x, y: ctx.widgetResize.bounds.y, width: size.width, height: size.height });
      } catch { /* ignore */ }
    } else if (phase === 'end') {
      ctx.widgetResize = null;
      ctx.saveWidgetSize();
      ctx.pushWidgetState();
      ctx.scheduleWidgetTextSample(240);
    }
  });
ipcMain.on('tray:theme', (e, payload) => {
    if (!ctx.win || ctx.win.isDestroyed() || e.sender !== ctx.win.webContents) return;
    const info = ctx.normalizeTrayThemeInfo(payload);
    if (!info) return;
    ctx.trayThemeInfo = info;
    ctx.refreshTrayMenu();
    ctx.pushTrayPanelState();
    ctx.pushWidgetState(); // v5.58：悬浮小组件同步主题变化
  });
ipcMain.on('tray:state', (e, payload) => {
    if (!ctx.win || ctx.win.isDestroyed() || e.sender !== ctx.win.webContents) return;
    if (!payload || typeof payload !== 'object') return;
    ctx.trayPlayback = {
      hasSong: !!payload.hasSong,
      title: String(payload.title || '').slice(0, 120),
      artist: String(payload.artist || '').slice(0, 120),
      platform: PLATFORM_BY_ID[payload.platform] ? String(payload.platform) : '',
      isPlaying: !!payload.isPlaying,
      loading: !!payload.loading,
      favorited: !!payload.favorited,
      heart: (payload.heart === 'both' || payload.heart === 'platform' || payload.heart === 'local' || payload.heart === 'none')
        ? payload.heart
        : (payload.favorited ? 'local' : 'none'),
      desktopLyric: !!payload.desktopLyric,
      cover: String(payload.cover || '').slice(0, 800),
      volume: Math.max(0, Math.min(100, Math.round(Number(payload.volume) || 0))),
      muted: !!payload.muted,
      currentTime: Math.max(0, Number(payload.currentTime) || 0),
      duration: Math.max(0, Number(payload.duration) || 0),
      shuffle: !!payload.shuffle,
      repeat: payload.repeat === 'one' ? 'one' : payload.repeat === 'all' ? 'all' : 'off',
    };
    const sig = ctx.trayMetaSignature(ctx.trayPlayback);
    if (sig !== ctx.lastTrayMetaSig) {
      // 切歌 / 播放暂停 / 收藏爱心 / 模式 / 歌词开关变化：立即刷新托盘 tooltip 与可见面板（零延迟反馈）
      ctx.lastTrayMetaSig = sig;
      if (ctx.trayMenuTimer) { clearTimeout(ctx.trayMenuTimer); ctx.trayMenuTimer = 0; }
      ctx.applyTrayMenu();
    } else {
      // 纯进度变化：由面板本地 250ms 时钟补间显示，这里只做 2s 低频对时，消除每秒十几次的无效 IPC
      if (ctx.widgetStateThrottle) ctx.widgetStateThrottle.push(1);
      if (ctx.trayPanelProgressThrottle) ctx.trayPanelProgressThrottle.push(1);
    }
  });
}

module.exports = { registerWindowIpc };
