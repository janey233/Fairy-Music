'use strict';
// 第二阶段行为等价重构拆分自 main/main.js：开发调试专用钩子（仅非生产环境启用）。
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

function installDevHooks(ctx) {
  ctx.setupDevHooks = function setupDevHooks() {
  if (app.isPackaged) return;
  const describePanel = () => ({
    exists: !!(ctx.trayPanel && !ctx.trayPanel.isDestroyed()),
    visible: !!(ctx.trayPanel && !ctx.trayPanel.isDestroyed() && ctx.trayPanelRevealed),
    parked: !!(ctx.trayPanel && !ctx.trayPanel.isDestroyed() && ctx.trayPanel.isVisible() && !ctx.trayPanelRevealed),
    focused: !!(ctx.trayPanel && !ctx.trayPanel.isDestroyed() && ctx.trayPanel.isFocused()),
    bounds: ctx.trayPanel && !ctx.trayPanel.isDestroyed() ? ctx.trayPanel.getBounds() : null,
    trayBounds: (() => { try { return ctx.tray ? ctx.tray.getBounds() : null; } catch { return null; } })(),
    pinned: ctx.trayPanelPin,
    state: ctx.buildTrayPanelState(),
  });
  const describeClassic = () => ({
    exists: !!(ctx.trayClassic && !ctx.trayClassic.isDestroyed()),
    visible: !!(ctx.trayClassic && !ctx.trayClassic.isDestroyed() && ctx.trayClassic.isVisible()),
    focused: !!(ctx.trayClassic && !ctx.trayClassic.isDestroyed() && ctx.trayClassic.isFocused()),
    bounds: ctx.trayClassic && !ctx.trayClassic.isDestroyed() ? ctx.trayClassic.getBounds() : null,
    trayBounds: (() => { try { return ctx.tray ? ctx.tray.getBounds() : null; } catch { return null; } })(),
    pinned: ctx.trayClassicPin,
    state: ctx.buildTrayPanelState(),
  });
  global.__sonaDev = {
    hideToTray: () => ctx.hideMainToTray(),
    showMainWindow: () => ctx.showMainWindow(),
    minimizeWindow: () => { try { ctx.win?.minimize(); } catch { /* ignore */ } },
    closeWindow: () => { try { ctx.win?.close(); } catch { /* ignore */ } },
    windows: () => BrowserWindow.getAllWindows().map((w) => ({ id: w.id, visible: w.isVisible(), minimized: w.isMinimized(), title: w.getTitle(), bounds: w.getBounds(), url: (() => { try { return w.webContents.getURL(); } catch { return ''; } })() })),
    trayPanel: describePanel,
    classicPanel: describeClassic,
    trayIconBounds: () => ctx.trayIconBounds(),
    setTrayIconRect: (r) => { ctx.devTrayIconOverride = r && r.width > 0 ? r : null; return ctx.devTrayIconOverride; },
    setTaskbarHover: (r, visible) => {
      ctx.devTaskbarOverride = r && r.width > 0
        ? { rect: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }, visible: visible !== false }
        : null;
      return ctx.devTaskbarOverride;
    },
    taskbarInfo: () => ({
      helper: !!ctx.taskbarHelper,
      helperPath: ctx.taskbarHelperPath(),
      helperExists: fs.existsSync(ctx.taskbarHelperPath()),
      info: ctx.taskbarHelperInfo,
      dip: ctx.taskbarButtonDipRect(),
      override: ctx.devTaskbarOverride,
      anchor: ctx.trayPanelAnchor,
      classicAnchor: ctx.trayClassicAnchor,
    }),
    setCursorPoint: (p) => { ctx.devCursorPoint = p && Number.isFinite(Number(p.x)) ? { x: Math.round(Number(p.x)), y: Math.round(Number(p.y)) } : null; return ctx.devCursorPoint; },
    showTrayPanel: (pin) => { ctx.showTrayPanel(pin !== false); return describePanel(); },
    showTrayPanelPassive: () => { ctx.showTrayPanel(false, { passive: true }); return describePanel(); },
    hideTrayPanel: () => { ctx.hideAllMiniPanels(); return describePanel(); },
    trayRightClick: () => { ctx.handleTrayRightClick(); return describeClassic(); },
    trayClick: () => { try { if (ctx.tray) ctx.tray.emit('click'); } catch { /* ignore */ } return { mainVisible: !!(ctx.win && !ctx.win.isDestroyed() && ctx.win.isVisible()), classic: describeClassic() }; },
    showClassicTray: (pin) => { ctx.showClassicTrayPanel(pin !== false); return describeClassic(); },
    showClassicTrayPassive: () => { ctx.showClassicTrayPanel(false, { passive: true }); return describeClassic(); },
    hideClassicTray: () => { ctx.hideClassicTray(); return describeClassic(); },
    panelKey: (key) => { try { const p = (ctx.visibleMiniPanel() || {}).panel || ctx.trayPanel; if (p && !p.isDestroyed()) p.webContents.sendInputEvent({ type: 'keyDown', keyCode: String(key) }); return true; } catch { return false; } },
    focusMainRaw: () => { try { if (ctx.win && !ctx.win.isDestroyed()) { ctx.win.show(); ctx.win.focus(); return true; } } catch { /* ignore */ } return false; },
    raise: () => { try { ctx.win.setAlwaysOnTop(true); ctx.win.show(); ctx.win.focus(); return true; } catch (err) { return String(err && err.message); } },
    unraise: () => { try { ctx.win.setAlwaysOnTop(false); return true; } catch (err) { return String(err && err.message); } },
    state: () => ({
      inBackground: ctx.inBackground,
      bgReason: ctx.bgReason,
      shown: ctx.isWinShown(),
      visible: !!(ctx.win && !ctx.win.isDestroyed() && ctx.win.isVisible()),
      minimized: !!(ctx.win && !ctx.win.isDestroyed() && ctx.win.isMinimized()),
      throttling: (() => {
        try { return ctx.win.webContents.getBackgroundThrottling ? ctx.win.webContents.getBackgroundThrottling() : null; } catch { return null; }
      })(),
      tray: !!ctx.tray,
      trayTooltip: (() => { try { return ctx.tray ? ctx.tray.getToolTip() : ''; } catch { return ''; } })(),
      pids: ctx.appPids(),
      playback: { ...ctx.trayPlayback },
      trayPanel: describePanel(),
      trayClassic: describeClassic(),
      settings: {
        closeToTray: ctx.store.get('settings').closeToTray,
        minimizeToTray: ctx.store.get('settings').minimizeToTray,
        backgroundLowMemory: ctx.store.get('settings').backgroundLowMemory,
        platformBackground: ctx.trayKeepSettings(),
        desktopLyric: !!ctx.store.get('settings').desktopLyric,
      },
      metrics: (() => {
        try {
          return app.getAppMetrics().map((m) => ({
            pid: m.pid,
            type: m.type,
            name: m.name || '',
            workingSet: m.memory ? m.memory.workingSetSize : 0,
            privateBytes: m.memory ? m.memory.privateBytes : 0,
          }));
        } catch { return []; }
      })(),
      iconReps: (() => {
        try {
          const ico = path.join(__dirname, '..', 'assets', 'icon.ico');
          const img = nativeImage.createFromPath(ico);
          return { icoEmpty: img.isEmpty(), icoSize: img.getSize(), icoScaleFactors: img.getScaleFactors() };
        } catch (err) { return { error: String(err && err.message) }; }
      })(),
    }),
  };
  // 轻量常驻内存/CPU 采样：仅开发版且显式开启 SONA_METRICS_LOG=1 时启用，便于回归对比（打包版不执行）
  if (process.env.SONA_METRICS_LOG === '1') {
    const intervalMs = Math.max(2000, Number(process.env.SONA_METRICS_INTERVAL_MS) || 10000);
    const timer = setInterval(() => {
      try {
        const processes = app.getAppMetrics().map((m) => ({
          pid: m.pid, type: m.type, service: m.serviceName || m.name || '',
          cpu: m.cpu ? m.cpu.percentCPUUsage : 0,
          privateMB: m.memory ? +(m.memory.privateBytes / 1024).toFixed(1) : 0,
          workingSetMB: m.memory ? +(m.memory.workingSetSize / 1024).toFixed(1) : 0,
        }));
        console.log('[metrics]', JSON.stringify({ ts: Date.now(), processes }));
      } catch { /* ignore */ }
    }, intervalMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
    ctx.metricsSampler = timer;
  }
};
}

module.exports = { installDevHooks };
