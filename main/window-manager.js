'use strict';
// 第二阶段行为等价重构拆分自 main/main.js：主窗口创建与生命周期、首帧防闪白主题预热与显示、后台裁剪与节流、GPU 回退守护。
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

function installWindowManager(ctx) {
  ctx.isWinShown = function isWinShown() {
  return !!(ctx.win && !ctx.win.isDestroyed() && ctx.win.isVisible() && !ctx.win.isMinimized());
};

  ctx.isLyricWinShown = function isLyricWinShown() {
  return !!(ctx.lyricWin && !ctx.lyricWin.isDestroyed() && ctx.lyricWin.isVisible() && !ctx.lyricWin.isMinimized());
};

  ctx.isWidgetWinShown = function isWidgetWinShown() {
  return !!(ctx.widgetWin && !ctx.widgetWin.isDestroyed() && ctx.widgetWin.isVisible() && !ctx.widgetWin.isMinimized());
};

  ctx.setWinPaused = function setWinPaused(bw, paused, opts = {}) {
  if (!bw || bw.isDestroyed()) return;
  paused = !!paused;
  const throttle = opts && opts.throttle !== undefined ? !!opts.throttle : paused;
  try { bw.webContents.setBackgroundThrottling(throttle); } catch { /* ignore */ }
  if (bw.__fairyWinPaused !== paused || (opts && opts.force)) {
    bw.__fairyWinPaused = paused;
    try { bw.webContents.send('win:throttle', { paused }); } catch { /* ignore */ }
  }
};

  ctx.flushMainUiThrottled = function flushMainUiThrottled() {
  for (const t of [ctx.audioPosThrottle, ctx.downloadsThrottle, ctx.localProgressThrottle, ctx.widgetStateThrottle, ctx.trayPanelProgressThrottle]) {
    try { if (t) t.flush(); } catch { /* ignore */ }
  }
};

  ctx.applyMainWindowThrottle = function applyMainWindowThrottle() {
  if (!ctx.win || ctx.win.isDestroyed()) return;
  const shown = ctx.isWinShown();
  const timerThrottle = shown ? false : !ctx.togetherActive;
  ctx.setWinPaused(ctx.win, !shown, { throttle: timerThrottle });
  if (shown) ctx.flushMainUiThrottled();
};

  ctx.syncLyricWinThrottle = function syncLyricWinThrottle(force = false) {
  if (!ctx.lyricWin || ctx.lyricWin.isDestroyed()) return;
  const shown = ctx.isLyricWinShown();
  ctx.setWinPaused(ctx.lyricWin, !shown, { throttle: !shown, force });
  if (shown) {
    try { ctx.lyricWin.webContents.send('desktop:aux', ctx.dlAux()); } catch { /* ignore */ }
    if (ctx.dlProgressThrottle) try { ctx.dlProgressThrottle.flush(); } catch { /* ignore */ }
    if (ctx.lastDlPayload) { try { ctx.lyricWin.webContents.send('desktop:update', ctx.lastDlPayload); } catch { /* ignore */ } }
  } else if (ctx.dlProgressThrottle) {
    try { ctx.dlProgressThrottle.cancel(); } catch { /* ignore */ } // 隐藏时不发逐字进度，恢复时由 lastDlPayload 重建
  }
};

  ctx.syncWidgetWinThrottle = function syncWidgetWinThrottle() {
  if (!ctx.widgetWin || ctx.widgetWin.isDestroyed()) return;
  const shown = ctx.isWidgetWinShown();
  ctx.setWinPaused(ctx.widgetWin, !shown, { throttle: !shown });
  if (shown) {
    try { ctx.widgetStateThrottle && ctx.widgetStateThrottle.flush(); } catch { /* ignore */ }
    try { ctx.pushWidgetState(); } catch { /* ignore */ }
  }
};

  ctx.writeGpuFallbackRecord = function writeGpuFallbackRecord(rec) {
  const f = ctx.gpuFallbackFilePath();
  if (!f) return;
  try {
    const tmp = `${f}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(rec), 'utf8');
    fs.renameSync(tmp, f);
  } catch { /* ignore */ }
};

  ctx.clearGpuFallbackRecord = function clearGpuFallbackRecord() {
  const f = ctx.gpuFallbackFilePath();
  if (f) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } }
};

  ctx.armGpuCleanClearTimer = function armGpuCleanClearTimer() {
  clearTimeout(ctx.gpuCleanClearTimer);
  ctx.gpuCleanClearTimer = setTimeout(() => {
    ctx.gpuCleanClearTimer = 0;
    ctx.clearGpuFallbackRecord();
  }, gpuPolicy.GPU_CLEAN_CLEAR_MS);
  if (ctx.gpuCleanClearTimer && typeof ctx.gpuCleanClearTimer.unref === 'function') ctx.gpuCleanClearTimer.unref();
};

  ctx.handleGpuProcessCrash = function handleGpuProcessCrash(details, sourceEvent) {
  if (ctx.appQuitting) return;
  if (!gpuPolicy.isGpuCrash(details, sourceEvent)) return;
  const nowTs = Date.now();
  if (nowTs - ctx.lastGpuCrashHandledAt < 5000) return; // 单次崩溃常触发多条子进程退出事件，合并去抖
  ctx.lastGpuCrashHandledAt = nowTs;
  const rec = gpuPolicy.buildGpuFallbackRecord(details || {}, (details && details.reason) || 'gpu-crash', nowTs);
  ctx.writeGpuFallbackRecord(rec);
  ctx.gpuFallbackActive = true;
  ctx.armGpuCleanClearTimer();
  // 运行期立即停用重型 SVG 折射滤镜并切到无模糊 perf 视觉，避免 GPU 进程重启后立刻再次崩溃；下次启动若仍在保护期则走软件渲染
  for (const bw of BrowserWindow.getAllWindows()) {
    try { if (bw && !bw.isDestroyed()) bw.webContents.send('gpu:fallback', { active: true, reason: rec.reason }); } catch { /* ignore */ }
  }
};

  ctx.showMainWindow = function showMainWindow() {
  if (!ctx.win || ctx.win.isDestroyed()) return;
  // v5.72：首次启动渲染尚未完成时不允许提前显示，等 revealMainIfReady 统一显示，避免闪出半成品
  if (!ctx.mainWindowRevealed) return;
  ctx.trayPanelBlurHideAt = 0;
  ctx.trayClassicBlurHideAt = 0;
  ctx.widgetDismissed = false;
  // v5.81：不再在唤醒主界面时隐藏桌面悬浮小组件 —— 悬浮组件与桌面歌词都独立于主窗口，保持共存
  ctx.hideAllMiniPanels();
  try { if (ctx.win.isMinimized()) ctx.win.restore(); } catch { /* ignore */ }
  try {
    if (!ctx.win.isVisible()) ctx.win.show();
    ctx.win.show();
    ctx.win.focus();
  } catch { /* ignore */ }
  ctx.exitBackground('show');
  if (ctx.widgetEnabled() && !ctx.widgetDismissed) ctx.showWidget();
  ctx.refreshTrayMenu();
};

  ctx.hideMainToTray = function hideMainToTray() {
  if (!ctx.win || ctx.win.isDestroyed() || ctx.appQuitting) return;
  if (!ctx.inBackground) ctx.enterBackground('tray');
  try { ctx.win.hide(); } catch { /* ignore */ }
  // v5.91：收进托盘 / 最小化到后台时确保悬停面板已经预热，随后悬停任务栏按钮可立即弹出
  // 经典托盘面板不再提前创建，右键托盘时按需创建
  ctx.cancelTrayPanelIdleDispose();
  try { ctx.ensureTrayPanel(); } catch { /* ignore */ }
  ctx.maybeShowTrayHint();
  ctx.refreshTrayMenu();
};

  ctx.appPids = function appPids() {
  const set = new Set([process.pid]);
  try {
    for (const m of app.getAppMetrics()) {
      if (m && Number.isInteger(m.pid)) set.add(m.pid);
    }
  } catch { /* ignore */ }
  try { if (ctx.win && !ctx.win.isDestroyed()) set.add(ctx.win.webContents.getOSProcessId()); } catch { /* ignore */ }
  try { if (ctx.lyricWin && !ctx.lyricWin.isDestroyed()) set.add(ctx.lyricWin.webContents.getOSProcessId()); } catch { /* ignore */ }
  try { if (ctx.trayPanel && !ctx.trayPanel.isDestroyed()) set.add(ctx.trayPanel.webContents.getOSProcessId()); } catch { /* ignore */ }
  try { if (ctx.trayClassic && !ctx.trayClassic.isDestroyed()) set.add(ctx.trayClassic.webContents.getOSProcessId()); } catch { /* ignore */ }
  try { if (ctx.widgetWin && !ctx.widgetWin.isDestroyed()) set.add(ctx.widgetWin.webContents.getOSProcessId()); } catch { /* ignore */ }
  try {
    if (ctx.audioHost && ctx.audioHost.proc && Number.isInteger(ctx.audioHost.proc.pid)) set.add(ctx.audioHost.proc.pid);
  } catch { /* ignore */ }
  return Array.from(set).filter((n) => Number.isInteger(n) && n > 0);
};

  ctx.ensureTrimScript = function ensureTrimScript() {
  if (ctx.trimScriptPath) return ctx.trimScriptPath;
  const fs = require('node:fs');
  const dir = process.env.TEMP || process.env.TMP || require('node:os').tmpdir();
  const p = path.join(dir, 'fairy-music-trim.ps1');
  const lines = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    "$sig='[System.Runtime.InteropServices.DllImport(\"kernel32.dll\")] public static extern IntPtr OpenProcess(uint access, bool inherit, int pid); [System.Runtime.InteropServices.DllImport(\"psapi.dll\")] public static extern bool EmptyWorkingSet(IntPtr hProcess); [System.Runtime.InteropServices.DllImport(\"kernel32.dll\")] public static extern bool CloseHandle(IntPtr h);'",
    'try { Add-Type -MemberDefinition $sig -Name SonaMem -Namespace Sona -ErrorAction Stop } catch { exit 1 }',
    "$ids = @($args[0] -split ',' | Where-Object { $_ -match '^\\d+$' })",
    'foreach ($procId in $ids) { $h = [Sona.SonaMem]::OpenProcess(0x500, $false, [int]$procId); if ($h -ne [IntPtr]::Zero) { [Sona.SonaMem]::EmptyWorkingSet($h) | Out-Null; [Sona.SonaMem]::CloseHandle($h) | Out-Null } }',
  ];
  fs.writeFileSync(p, lines.join('\r\n'), 'ascii');
  ctx.trimScriptPath = p;
  return p;
};

  ctx.trimWorkingSets = function trimWorkingSets(onlyPids) {
  if (process.platform !== 'win32') return;
  const pids = Array.isArray(onlyPids) && onlyPids.length
    ? onlyPids.filter((n) => Number.isInteger(n) && n > 0)
    : ctx.appPids();
  if (!pids.length) return;
  try {
    const script = ctx.ensureTrimScript();
    const psExe = path.join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    // 两个坑：不能 detached（Windows 上 detached 会让隐藏的 PowerShell 空跑后立刻退出），
    // 也不能用 -Command 内联脚本（5.1 解析引号出错会静默失败）——必须用 -File 指定脚本文件
    const child = spawn(psExe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', script, pids.join(',')], {
      windowsHide: true,
      stdio: 'ignore',
    });
    child.on('error', () => {});
    child.unref();
  } catch { /* ignore */ }
};

  ctx.applyBackgroundThrottle = function applyBackgroundThrottle() {
  ctx.applyMainWindowThrottle();
};

  ctx.scheduleBackgroundTrim = function scheduleBackgroundTrim(lowMemory) {
  clearTimeout(ctx.bgTrimTimer);
  clearTimeout(ctx.bgTrimTimer2);
  ctx.bgTrimTimer = 0;
  ctx.bgTrimTimer2 = 0;
  if (!lowMemory || ctx.togetherActive) return;
  try { if (ctx.accounts && typeof ctx.accounts.trimPlaylistCache === 'function') ctx.accounts.trimPlaylistCache(ctx.trayKeepSettings()); } catch { /* ignore */ }
  ctx.bgTrimTimer = setTimeout(() => { if (ctx.inBackground && !ctx.togetherActive) ctx.trimWorkingSets(); }, 1400);
  ctx.bgTrimTimer2 = setTimeout(() => { if (ctx.inBackground && !ctx.togetherActive) ctx.trimWorkingSets(); }, 4200);
};

  ctx.enterBackground = function enterBackground(reason) {
  if (ctx.inBackground) return;
  ctx.inBackground = true;
  const why = reason || 'background';
  ctx.bgReason = why;
  ctx.widgetDismissed = false;
  const s = (ctx.store && ctx.store.get('settings')) || {};
  // 一起听进行中时保留界面与定时器：房主/听众在托盘里也要稳定广播状态与维持音频连接
  const lowMemory = s.backgroundLowMemory !== false && !ctx.togetherActive;
  // 只有收进托盘（窗口完全隐藏）才整页 display:none；最小化到任务栏时保留窗口缩略图，仅暂停动画 / 玻璃并清理缓存
  const hidden = why === 'tray';
  ctx.applyBackgroundThrottle();
  ctx.sendToWin('bg:change', {
    active: true,
    reason: why,
    lowMemory,
    hidden,
    keepPlatforms: ctx.trayKeepSettings(),
    hasDesktopLyric: !!(ctx.lyricWin && !ctx.lyricWin.isDestroyed() && ctx.lyricWin.isVisible()),
  });
  ctx.scheduleBackgroundTrim(lowMemory);
  try { if (ctx.streamServer && typeof ctx.streamServer.trimImageCaches === 'function') ctx.streamServer.trimImageCaches(!!lowMemory); } catch { /* ignore */ }
  try { if (ctx.governor) ctx.governor.setBackground(!ctx.togetherActive); } catch { /* ignore */ }
  // v5.39：开启桌面悬浮小组件插件后，软件退到后台托盘时在桌面上悬浮播放控制条
  if (ctx.widgetEnabled() && !ctx.widgetDismissed) {
    if (why === 'tray') setTimeout(() => { if (ctx.inBackground && !ctx.widgetDismissed) ctx.showWidget(); }, 160);
    else ctx.showWidget();
  }
  ctx.refreshTrayMenu();
};

  ctx.exitBackground = function exitBackground(reason) {
  if (!ctx.inBackground) return;
  ctx.inBackground = false;
  ctx.bgReason = '';
  // v5.59：桌面悬浮小组件不再绑定后台状态，回到主界面时保持显示
  if (ctx.widgetEnabled() && !ctx.widgetDismissed) ctx.showWidget();
  clearTimeout(ctx.bgTrimTimer);
  clearTimeout(ctx.bgTrimTimer2);
  ctx.bgTrimTimer = 0;
  ctx.bgTrimTimer2 = 0;
  ctx.applyBackgroundThrottle();
  try { if (ctx.governor) ctx.governor.setBackground(false); } catch { /* ignore */ }
  ctx.sendToWin('bg:change', { active: false, reason: reason || 'show' });
  ctx.refreshTrayMenu();
};

  ctx.quitApp = function quitApp() {
  ctx.appQuitting = true;
  clearTimeout(ctx.trayPanelParkDisposeTimer);
  clearTimeout(ctx.gpuCleanClearTimer);
  clearTimeout(ctx.trayMenuTimer);
  clearTimeout(ctx.bgTrimTimer);
  clearTimeout(ctx.bgTrimTimer2);
  ctx.trayMenuTimer = 0;
  ctx.bgTrimTimer = 0;
  ctx.bgTrimTimer2 = 0;
  clearTimeout(ctx.governorTrimTimer);
  ctx.governorTrimTimer = 0;
  try { if (ctx.governor) ctx.governor.stop(); } catch { /* ignore */ }
  clearTimeout(ctx.trayPanelWarmTimer);
  ctx.trayPanelWarmTimer = 0;
  try { ctx.stopTrayHoverWatch(); } catch { /* ignore */ }
  try { ctx.stopTaskbarHelper(); } catch { /* ignore */ }
  clearTimeout(ctx.lyricDisposeTimer);
  ctx.lyricDisposeTimer = 0;
  try { ctx.hideAllMiniPanels(); } catch { /* ignore */ }
  try { if (ctx.trayPanel && !ctx.trayPanel.isDestroyed()) ctx.trayPanel.destroy(); } catch { /* ignore */ }
  ctx.trayPanel = null;
  try { if (ctx.trayClassic && !ctx.trayClassic.isDestroyed()) ctx.trayClassic.destroy(); } catch { /* ignore */ }
  ctx.trayClassic = null;
  try { if (ctx.widgetWin && !ctx.widgetWin.isDestroyed()) ctx.widgetWin.destroy(); } catch { /* ignore */ }
  ctx.widgetWin = null;
  try { if (ctx.win && !ctx.win.isDestroyed()) ctx.win.close(); } catch { /* ignore */ }
  app.quit();
};

  ctx.setupPermissions = function setupPermissions() {
  const ses = session.defaultSession;
  const allowed = new Set(['media', 'speaker-selection', 'audioCapture', 'clipboard-sanitized-write', 'local-fonts']);
  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(allowed.has(permission));
  });
  ses.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));
};

  ctx.bootHex = function bootHex(v, fb) { return /^#[0-9a-fA-F]{6}$/.test(String(v || '')) ? String(v).toLowerCase() : fb; };

  ctx.bootMix = function bootMix(a, b, t) {
  const pa = (h) => ({ r: parseInt(h.slice(1, 3), 16), g: parseInt(h.slice(3, 5), 16), b: parseInt(h.slice(5, 7), 16) });
  const x = pa(a); const y = pa(b);
  const ch = (m, n) => Math.max(0, Math.min(255, Math.round(m + (n - m) * t))).toString(16).padStart(2, '0');
  return '#' + ch(x.r, y.r) + ch(x.g, y.g) + ch(x.b, y.b);
};

  ctx.bootRgb = function bootRgb(hex) {
  const h = ctx.bootHex(hex, '#fa2d48');
  return `${parseInt(h.slice(1, 3), 16)}, ${parseInt(h.slice(3, 5), 16)}, ${parseInt(h.slice(5, 7), 16)}`;
};

  ctx.bootLum = function bootLum(hex) {
  const h = ctx.bootHex(hex, '#000000');
  return (0.2126 * parseInt(h.slice(1, 3), 16) + 0.7152 * parseInt(h.slice(3, 5), 16) + 0.0722 * parseInt(h.slice(5, 7), 16)) / 255;
};

  ctx.bootFlatSkin = function bootFlatSkin(s) {
  const imported = (Array.isArray(s.flatSkins) ? s.flatSkins : [])
    .filter((x) => x && typeof x === 'object' && /^[a-zA-Z0-9_-]{2,40}$/.test(String(x.id || '')) && ctx.bootHex(x.bg, '') === String(x.bg || '').toLowerCase())
    .map((x) => Object.assign({}, x));
  const list = ctx.BOOT_FLAT_PRESETS.concat(imported);
  const styleKey = String(s.themeStyle || '');
  let key = String(s.flatSkin || '');
  if (!key && styleKey && styleKey !== 'flat') key = styleKey;
  return list.find((x) => x.id === key || x.legacyId === key) || ctx.BOOT_FLAT_PRESETS[0];
};

  ctx.computeBootTheme = function computeBootTheme() {
  let s = {};
  try { s = (ctx.store && ctx.store.get('settings')) || {}; } catch { /* ignore */ }
  const prefRaw = String(s.theme || 'dark');
  const pref = ['dark', 'light', 'auto'].includes(prefRaw) ? prefRaw : 'dark';
  let theme = pref === 'auto' ? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light') : pref;
  const styleRaw = String(s.themeStyle || 'glass');
  const isFlat = styleRaw === 'flat' || /^pa-/.test(styleRaw);
  const vars = {};
  let bg = theme === 'light' ? '#eceef4' : '#0b0b0e';
  let flatSkin = '';
  if (isFlat) {
    const raw = ctx.bootFlatSkin(s);
    const sk = {
      id: raw.id, legacyId: raw.legacyId || '',
      bg: ctx.bootHex(raw.bg, '#101114'), bg2: ctx.bootHex(raw.bg2, '') || '#1a1a1e',
      accent: ctx.bootHex(raw.accent, '#ff9f1c'), accent2: ctx.bootHex(raw.accent2, '') || ctx.bootMix(ctx.bootHex(raw.accent, '#ff9f1c'), '#ffffff', 0.25),
      card: ctx.bootHex(raw.card, '') || '#1b1b20', border: ctx.bootHex(raw.border, '') || '#34343a',
      text: ctx.bootHex(raw.text, '') || '#f3f4f6', text2: ctx.bootHex(raw.text2, '') || '#a0a0a8',
      radius: Math.max(0, Math.min(28, parseInt(raw.radius, 10) || 12)),
      light: typeof raw.light === 'boolean' ? raw.light : ctx.bootLum(raw.bg) > 0.55,
      bgImage: /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]{64,}$/.test(String(raw.bgImage || '')) && String(raw.bgImage).length <= 900000 ? raw.bgImage : '',
    };
    theme = sk.light ? 'light' : 'dark';
    bg = sk.bg;
    flatSkin = sk.id;
    const onAccent = ctx.bootLum(sk.accent) > 0.62 ? '#111214' : '#ffffff';
    const softA = sk.light ? 0.13 : 0.18;
    vars['--pa-bg'] = sk.bg;
    vars['--pa-bg2'] = sk.bg2;
    vars['--pa-accent'] = sk.accent;
    vars['--pa-accent2'] = sk.accent2;
    vars['--pa-card'] = sk.card;
    vars['--pa-border'] = sk.border;
    vars['--pa-text'] = sk.text;
    vars['--pa-text2'] = sk.text2;
    vars['--pa-on-accent'] = onAccent;
    vars['--pa-radius'] = sk.radius + 'px';
    vars['--pa-accent-soft'] = `rgba(${ctx.bootRgb(sk.accent)}, ${softA})`;
    vars['--pa-accent-glow'] = `rgba(${ctx.bootRgb(sk.accent)}, 0.32)`;
    vars['--pa-bg-image'] = sk.bgImage ? `url("${sk.bgImage}")` : 'none';
    vars['--accent'] = sk.accent;
    vars['--accent-2'] = sk.accent2;
    vars['--accent-rgb'] = ctx.bootRgb(sk.accent);
    vars['--accent-soft'] = `rgba(${ctx.bootRgb(sk.accent)}, ${softA})`;
    vars['--accent-glow'] = `rgba(${ctx.bootRgb(sk.accent)}, 0.32)`;
    vars['--accent-deep'] = ctx.bootMix(sk.accent, '#000000', 0.22);
    vars['--text'] = sk.text;
    vars['--text-2'] = sk.text2;
  } else {
    const p = ctx.bootHex(s.accentPrimary, '#fa2d48');
    const q = ctx.bootHex(s.accentSecondary, '#ff5f73');
    const dark = theme !== 'light';
    vars['--accent'] = p;
    vars['--accent-2'] = q;
    vars['--accent-rgb'] = ctx.bootRgb(p);
    vars['--accent-2-rgb'] = ctx.bootRgb(q);
    vars['--accent-soft'] = `rgba(${ctx.bootRgb(p)}, ${dark ? 0.17 : 0.11})`;
    vars['--accent-glow'] = `rgba(${ctx.bootRgb(p)}, ${dark ? 0.42 : 0.34})`;
  }
  return { pref, theme, style: isFlat ? 'flat' : 'glass', flatSkin, bg, vars, perfMode: !!(ctx.superPerfBoot || ctx.gpuFallbackActive) };
};

  ctx.revealMainIfReady = function revealMainIfReady(force) {
  if (!ctx.win || ctx.win.isDestroyed() || ctx.mainWindowRevealed || ctx.appQuitting) return;
  if (!force && (!ctx.mainPaintReady || !ctx.mainRendererReady)) return;
  ctx.mainWindowRevealed = true;
  clearTimeout(ctx.mainRevealTimer);
  ctx.mainRevealTimer = 0;
  ctx.mainShownAt = Date.now();
  ctx.lastBootStats = {
    bootMs: ctx.mainShownAt - ctx.BOOT_START_MS,
    rendererMs: ctx.rendererReadyAt ? ctx.rendererReadyAt - ctx.BOOT_START_MS : 0,
    paintMs: ctx.mainPaintAt ? ctx.mainPaintAt - ctx.BOOT_START_MS : 0,
    at: ctx.mainShownAt,
  };
  try { ctx.store.set('bootStats', ctx.lastBootStats); } catch { /* ignore */ }
  try {
    if (!ctx.win.isVisible()) ctx.win.show();
    ctx.win.focus();
  } catch { /* ignore */ }
  // v5.81：启动时先恢复桌面歌词窗口，再显示悬浮小组件（组件随后抬到最上层，与歌词共存）
  setTimeout(() => { try { ctx.restoreDesktopLyricOnBoot(); } catch { /* ignore */ } }, 420);
  // v5.59：悬浮小组件开启时随软件启动即显示，不依赖收进托盘
  setTimeout(() => { try { if (ctx.widgetEnabled() && !ctx.widgetDismissed) ctx.showWidget(); } catch { /* ignore */ } }, 760);
};

  ctx.createWindow = function createWindow() {
  ctx.glassEnabled = ctx.detectWindowGlass();
  // v5.72：窗口底色跟随已保存主题，首帧就是正确明暗（不再固定深色底）
  ctx.bootThemeCache = ctx.computeBootTheme();
  ctx.mainPaintReady = false;
  ctx.mainRendererReady = false;
  ctx.mainWindowRevealed = false;
  ctx.mainPaintAt = 0;
  ctx.mainShownAt = 0;
  ctx.rendererReadyAt = 0;
  clearTimeout(ctx.mainRevealTimer);
  ctx.mainRevealTimer = 0;
  const opts = {
    width: 1360,
    height: 870,
    minWidth: 1100,
    minHeight: 700,
    frame: false,
    // v5.37：窗口用不透明底色。页面本身铺满不透明 / 半透明背景，DWM 亚克力（acrylic）被完全盖住，
    // 之前却让 GPU 进程常驻 300MB+ 合成纹理并为每帧多付一层系统模糊，这里直接去掉
    backgroundColor: ctx.bootThemeCache.bg || '#0b0b0e',
    title: 'Fairy Music',
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: true,
      // v5.51：一起听听众端远程音频流无需再次手势即可播放
      autoplayPolicy: 'no-user-gesture-required',
    },
  };
  ctx.win = new BrowserWindow(opts);
  ctx.win.webContents.setBackgroundThrottling(true); // 首屏 reveal 前处于隐藏状态，先节流，show 事件立即解除
  ctx.win.loadURL(`${ctx.streamServer.base}/app/index.html`);
  // 页面加载完后把桌面歌词的辅助状态（解锁快捷键 / 锁定 / 字号）同步给主界面
  ctx.win.webContents.on('did-finish-load', () => {
    if (!ctx.win || ctx.win.isDestroyed()) return;
    try { ctx.win.webContents.send('desktop:aux', ctx.dlAux()); } catch { /* ignore */ }
    try { if (ctx.governor) ctx.win.webContents.send('resource:state', ctx.governor.getStatus()); } catch { /* ignore */ }
  });
  ctx.win.once('ready-to-show', () => {
    if (!ctx.win || ctx.win.isDestroyed()) return;
    ctx.mainPaintReady = true;
    ctx.mainPaintAt = Date.now();
    // 首帧已按保存的主题绘制；再等渲染层首屏 UI 完成（或 2.5s 超时兜底）后显示窗口
    if (ctx.mainRendererReady) ctx.revealMainIfReady();
    else {
      clearTimeout(ctx.mainRevealTimer);
      ctx.mainRevealTimer = setTimeout(() => ctx.revealMainIfReady(true), 2500);
    }
  });
  ctx.win.on('maximize', () => ctx.win.webContents.send('win:maximized', true));
  ctx.win.on('unmaximize', () => ctx.win.webContents.send('win:maximized', false));
  // 隐藏 / 最小化时开启节流并暂停 rAF / CSS 装饰动画；恢复可见时解除节流、恢复动画并补发节流缓存的最新进度
  ctx.win.on('show', ctx.applyMainWindowThrottle);
  ctx.win.on('hide', ctx.applyMainWindowThrottle);
  ctx.win.on('minimize', ctx.applyMainWindowThrottle);
  ctx.win.on('restore', ctx.applyMainWindowThrottle);
  ctx.win.on('focus', ctx.applyMainWindowThrottle);
  ctx.win.on('did-finish-load', ctx.applyMainWindowThrottle);

  /* v5.25：关闭 → 隐藏到托盘；最小化 → 进入后台低内存（可选直接收进托盘） */
  ctx.win.on('close', (e) => {
    if (ctx.appQuitting) return;
    const s = (ctx.store && ctx.store.get('settings')) || {};
    if (s.closeToTray !== false) {
      e.preventDefault();
      ctx.hideMainToTray();
    }
  });
  ctx.win.on('minimize', (e) => {
    if (ctx.appQuitting) return;
    ctx.hideHoverTrayPanel();
    const s = (ctx.store && ctx.store.get('settings')) || {};
    if (s.minimizeToTray === true) {
      e.preventDefault();
      // Windows 下 minimize 事件不可真正取消，先恢复最小化标记再隐藏，避免残留「已最小化」状态
      try { if (ctx.win.isMinimized()) ctx.win.restore(); } catch { /* ignore */ }
      ctx.hideMainToTray();
      return;
    }
    ctx.enterBackground('minimize');
  });
  ctx.win.on('restore', () => {
    // 仅为收进托盘而 restore 时不退出后台：只有窗口真正回到前台才恢复
    if (ctx.isWinShown()) ctx.exitBackground('restore');
    ctx.refreshTrayMenu();
  });
  ctx.win.on('show', () => {
    if (ctx.isWinShown()) ctx.exitBackground('show');
    ctx.refreshTrayMenu();
  });
  ctx.win.on('hide', () => {
    if (!ctx.appQuitting) ctx.enterBackground('tray');
    ctx.refreshTrayMenu();
  });
  ctx.win.on('focus', () => {
    clearTimeout(ctx.trayWarmOnBlurTimer);
    ctx.trayWarmOnBlurTimer = 0;
    ctx.hideHoverTrayPanel();
    if (ctx.isWinShown()) ctx.exitBackground('focus');
    ctx.scheduleTrayPanelIdleDispose();
  });
  ctx.win.on('blur', () => {
    // 用户切到别的软件（往往下一步就是去点 / 悬停任务栏）：延迟 0.9 秒确认真的失焦后，在屏幕外预热任务栏面板
    ctx.warmTrayPanelAfterBlur(900);
  });
  ctx.win.on('session-end', () => { ctx.appQuitting = true; });
  ctx.win.on('closed', () => {
    ctx.win = null;
    if (ctx.lyricWin && !ctx.lyricWin.isDestroyed()) ctx.lyricWin.destroy();
  });

  // 页面内的链接一律用系统浏览器打开
  ctx.win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  ctx.win.webContents.on('will-navigate', (e, url) => {
    const appBase = ctx.streamServer ? ctx.streamServer.base + '/app/' : '';
    if (appBase && String(url || '').startsWith(appBase)) return;
    e.preventDefault();
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
  });
};
}

module.exports = { installWindowManager };
