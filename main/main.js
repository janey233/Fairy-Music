'use strict';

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
const { initMainDiagnostics, logBootDone, noteUpdateState } = require('./diag-log');

// 主进程共享运行时上下文：所有顶层可变状态与跨模块能力函数统一收敛到 ctx，消除跨模块循环依赖。
const ctx = Object.create(null);

app.setAppUserModelId('com.sona.music');
ctx.BOOT_START_MS = Date.now();
ctx.mainPaintAt = 0;
ctx.mainShownAt = 0;
ctx.rendererReadyAt = 0;
ctx.lastBootStats = null;
ctx.superPerfBoot = false;
ctx.smartResourceBoot = true;
ctx.bootGpuFallbackRec = null;
ctx.bootGpuFallback = false;
function gpuFallbackFilePath() {
  try { return path.join(app.getPath('userData'), 'gpu-fallback.json'); } catch { return ''; }
}
ctx.gpuFallbackFilePath = gpuFallbackFilePath;
try {
  if (process.env.SONA_USER_DATA) app.setPath('userData', path.resolve(process.env.SONA_USER_DATA));
} catch { /* ignore */ }
// v6.8 诊断日志：尽早创建，滚动写入 <userData>/logs/fairy.log，并注册不改变进程存活行为的异常捕获
initMainDiagnostics(ctx, app);
try {
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'sona-db.json'), 'utf8')); } catch { raw = null; }
  ctx.superPerfBoot = process.env.FAIRY_SUPER_PERF === '1' || !!(raw && raw.settings && raw.settings.superPerf);
  ctx.smartResourceBoot = !(raw && raw.settings && raw.settings.smartResource === false);
  const fbFile = gpuFallbackFilePath();
  let fbRaw = null;
  try { fbRaw = JSON.parse(fs.readFileSync(fbFile, 'utf8')); } catch { fbRaw = null; }
  ctx.bootGpuFallbackRec = gpuPolicy.normalizeFallbackRecord(fbRaw, Date.now());
  ctx.bootGpuFallback = !!ctx.bootGpuFallbackRec;
  if (fbRaw && !ctx.bootGpuFallbackRec && fbFile) {
    try { fs.rmSync(fbFile, { force: true }); } catch { /* ignore */ } // 过期/无效保护记录顺手清理
  }
} catch {
  ctx.superPerfBoot = process.env.FAIRY_SUPER_PERF === '1';
  ctx.smartResourceBoot = true;
  ctx.bootGpuFallbackRec = null;
  ctx.bootGpuFallback = false;
}
ctx.BOOT_CORES = Math.max(1, (os.availableParallelism && os.availableParallelism()) || (os.cpus() && os.cpus().length) || 4);
ctx.BOOT_V8_POOL = ctx.smartResourceBoot ? Math.max(1, Math.min(2, ctx.BOOT_CORES - 1)) : Math.max(1, Math.min(4, ctx.BOOT_CORES - 1));
ctx.BOOT_UV_POOL = ctx.smartResourceBoot ? Math.max(2, Math.min(3, ctx.BOOT_CORES - 1)) : Math.max(2, Math.min(4, ctx.BOOT_CORES - 1));
ctx.BOOT_RASTER_THREADS = ctx.smartResourceBoot ? Math.max(1, Math.min(2, Math.floor(ctx.BOOT_CORES / 2))) : Math.max(2, Math.min(4, ctx.BOOT_CORES));
try { process.env.UV_THREADPOOL_SIZE = String(ctx.BOOT_UV_POOL); } catch { /* ignore */ }
try { app.commandLine.appendSwitch('js-flags', '--expose-gc'); } catch { /* ignore */ }
if (ctx.smartResourceBoot) {
  try { app.commandLine.appendSwitch('v8-pool-size', String(ctx.BOOT_V8_POOL)); } catch { /* ignore */ }
  try { app.commandLine.appendSwitch('num-raster-threads', String(ctx.BOOT_RASTER_THREADS)); } catch { /* ignore */ }
}
if (ctx.bootGpuFallback) {
  try { app.disableHardwareAcceleration(); } catch { /* ignore */ }
}
try { app.commandLine.appendSwitch('try-supported-channel-layouts'); } catch { /* ignore */ }

// 其余顶层状态与常量初始化（严格保持原声明顺序）
ctx.BOOT_START_MS = Date.now();
ctx.mainPaintAt = 0;
ctx.mainShownAt = 0;
ctx.rendererReadyAt = 0;
ctx.lastBootStats = null;
ctx.superPerfBoot = false;
ctx.smartResourceBoot = true;
ctx.bootGpuFallbackRec = null;
ctx.bootGpuFallback = false;
ctx.BOOT_CORES = Math.max(1, (os.availableParallelism && os.availableParallelism()) || (os.cpus() && os.cpus().length) || 4);
ctx.BOOT_V8_POOL = ctx.smartResourceBoot ? Math.max(1, Math.min(2, ctx.BOOT_CORES - 1)) : Math.max(1, Math.min(4, ctx.BOOT_CORES - 1));
ctx.BOOT_UV_POOL = ctx.smartResourceBoot ? Math.max(2, Math.min(3, ctx.BOOT_CORES - 1)) : Math.max(2, Math.min(4, ctx.BOOT_CORES - 1));
ctx.BOOT_RASTER_THREADS = ctx.smartResourceBoot ? Math.max(1, Math.min(2, Math.floor(ctx.BOOT_CORES / 2))) : Math.max(2, Math.min(4, ctx.BOOT_CORES));
ctx.win = null;
ctx.bootThemeCache = null;
ctx.mainPaintReady = false;
ctx.mainRendererReady = false;
ctx.mainWindowRevealed = false;
ctx.mainRevealTimer = 0;
ctx.lyricWin = null;
ctx.lyricDisposeTimer = 0;
ctx.tray = null;
ctx.trayPanel = null;
ctx.trayClassic = null;
ctx.trayPanelWarmTimer = 0;
ctx.trayPanelIdleTimer = 0;
ctx.trayWarmOnBlurTimer = 0;
ctx.trayPanelShowAt = 0;
ctx.trayPanelLastHideAt = 0;
ctx.trayPanelBlurHideAt = 0;
ctx.trayPanelPin = false;
ctx.trayPanelPending = false;
ctx.trayPanelRevealed = false;
ctx.trayClassicShowAt = 0;
ctx.trayClassicLastHideAt = 0;
ctx.trayClassicBlurHideAt = 0;
ctx.trayClassicPin = false;
ctx.trayClassicPending = false;
ctx.trayClassicIdleTimer = 0;
ctx.trayClassicRevealed = false;
ctx.trayPanelParkDisposeTimer = 0;
ctx.trayHoverTimer = 0;
ctx.trayHoverHideTimer = 0;
ctx.trayHoverArmed = true;
ctx.devTrayIconOverride = null;
ctx.devCursorPoint = null;
ctx.TRAY_HOVER_POLL_MS = 50;
ctx.TRAY_HOVER_HIDE_DELAY = 280;
ctx.taskbarHelper = null;
ctx.taskbarHelperBuf = '';
ctx.taskbarHelperRestartTimer = 0;
ctx.taskbarHelperInfo = { ready: false, over: false, rect: null, hidden: 0, at: 0 };
ctx.devTaskbarOverride = null;
ctx.trayPanelAnchor = null;
ctx.trayClassicAnchor = null;
ctx.TASKBAR_HELPER_ARGS = ['--aumid', 'com.sona.music', '--name', 'Fairy Music'];
ctx.widgetWin = null;
ctx.widgetDismissed = false;
ctx.widgetMoveTimer = 0;
ctx.appQuitting = false;
ctx.inBackground = false;
ctx.togetherActive = false;
ctx.bgReason = '';
ctx.bgTrimTimer = 0;
ctx.bgTrimTimer2 = 0;
ctx.trayMenuTimer = 0;
ctx.TRAY_PANEL_W = 240;
ctx.TRAY_PANEL_H = 240;
ctx.TRAY_CLASSIC_W = 388;
ctx.TRAY_CLASSIC_H = 164;
ctx.trayPlayback = {
  hasSong: false,
  title: '',
  artist: '',
  platform: '',
  isPlaying: false,
  loading: false,
  favorited: false,
  heart: 'none',
  desktopLyric: false,
  cover: '',
  volume: 85,
  muted: false,
  currentTime: 0,
  duration: 0,
  shuffle: false,
  repeat: 'off',
};
ctx.widgetDrag = null;
ctx.widgetResize = null;
ctx.widgetTextMode = 'light';
ctx.widgetTextTimer = 0;
ctx.widgetTextBusy = false;
ctx.widgetTextPoll = 0;
ctx.trayThemeInfo = null;
ctx.TRAY_THEME_VAR_KEYS = new Set([
  '--accent', '--accent-2', '--accent-rgb', '--accent-deep', '--accent-soft', '--accent-glow',
  '--pa-bg', '--pa-bg2', '--pa-accent', '--pa-accent2', '--pa-card', '--pa-border',
  '--pa-text', '--pa-text2', '--pa-on-accent', '--pa-radius', '--pa-accent-soft', '--pa-accent-glow',
  '--pa-font', '--pa-icon-stroke',
]);
ctx.lyricLocked = false;
ctx.lyricUnlockHot = false;
ctx.lastDlPayload = null;
ctx.dlSaveTimer = null;
ctx.store = null;
ctx.streamServer = null;
ctx.streamPrefetchCache = new Map();
ctx.STREAM_PREFETCH_TTL_MS = 5 * 60 * 1000;
ctx.downloader = null;
ctx.audioHost = null;
ctx.deviceWatchStarted = false;
ctx.accounts = null;
ctx.plugins = null;
ctx.updater = null;
ctx.localLib = null;
ctx.governor = null;
ctx.governorTrimTimer = 0;
ctx.coversDir = '';
ctx.glassEnabled = false;
ctx.gpuFallbackActive = ctx.bootGpuFallback;
ctx.gpuCleanClearTimer = 0;
ctx.lastGpuCrashHandledAt = 0;
ctx.dlProgressThrottle = null;
ctx.downloadsThrottle = null;
ctx.localProgressThrottle = null;
ctx.audioPosThrottle = null;
ctx.widgetStateThrottle = null;
ctx.trayPanelProgressThrottle = null;
ctx.trayClassicProgressThrottle = null;
ctx.lastTrayTooltip = '';
ctx.lastTrayMetaSig = '';
ctx.WIDGET_W = 364;
ctx.WIDGET_H = 174;
ctx.WIDGET_MIN_W = 220;
ctx.WIDGET_MAX_W = 520;
ctx.WIDGET_MIN_H = 70;
ctx.WIDGET_MAX_H = 320;
ctx.WIDGET_PRESETS = { min: [236, 78], mid: [364, 174], large: [456, 218] };
ctx.trayIconBoundsCache = null;
ctx.trayIconBoundsCacheAt = 0;
ctx.trimScriptPath = '';
ctx.DL_SIZES = ['sm', 'md', 'lg'];
ctx.DL_ACCELS = ['CommandOrControl+Alt+L', 'CommandOrControl+Alt+Shift+L', 'Alt+Shift+L'];
ctx.lyricUnlockAccel = ctx.DL_ACCELS[0];
ctx.lyricHot = false;
ctx.lyricDragging = false;
ctx.DL_SCALE_MIN = 0.5;
ctx.DL_SCALE_MAX = 1.4;
ctx.DL_OPACITY_MIN = 0.2;
ctx.DL_PLACEMENTS = ['center', 'top', 'bottom', 'custom'];
ctx.BOOT_FLAT_PRESETS = [
  { id: 'sand', legacyId: 'pa-preset-sand', bg: '#f3ece1', bg2: '#e8dece', accent: '#c8553d', accent2: '#e07a5f', card: '#fbf6ec', border: '#d5c7b2', text: '#2b2620', text2: '#6f6252', radius: 12, light: true },
  { id: 'amber', legacyId: 'pa-preset-amber', bg: '#121110', bg2: '#1c1916', accent: '#ff9f1c', accent2: '#ffc857', card: '#1d1a16', border: '#3a332a', text: '#f5efe2', text2: '#b3a68f', radius: 14, light: false },
  { id: 'ocean', legacyId: 'pa-preset-ocean', bg: '#0c1420', bg2: '#112033', accent: '#3da9fc', accent2: '#7fd4ff', card: '#132235', border: '#27415f', text: '#eaf4ff', text2: '#8fa9c4', radius: 12, light: false },
  { id: 'mono', legacyId: 'pa-preset-mono', bg: '#0f0f10', bg2: '#17171a', accent: '#f2f2f2', accent2: '#bdbdbd', card: '#1a1a1d', border: '#34343a', text: '#fafafa', text2: '#a0a0a8', radius: 6, light: false },
];
ctx.webLoginWin = null;
ctx.WEB_LOGIN_CONFIG = {
  netease: {
    title: '网易云音乐 · 官方网页登录',
    url: 'https://music.163.com/',
    cookieUrl: 'https://music.163.com/',
    partition: 'netease-web-login',
    preload: 'netease-web-preload.js',
    allow: /^https?:\/\/([a-z0-9-]+\.)*(163\.com|163yun\.com|126\.net|netease\.com)(\/|$)/i,
    ready: (cookies) => cookies.some((c) => c.name === 'MUSIC_U' && c.value),
    pick: (cookies) => {
      const keep = ['MUSIC_U', 'MUSIC_A', 'MUSIC_R_U', '__csrf', '__remember_me', 'NMTID', 'WEVNSM', 'os', 'mode', 'info', 'JSESSIONID-WYYY'];
      const picked = {};
      for (const c of cookies) if (c.value && keep.includes(c.name)) picked[c.name] = c.value;
      return Object.entries(picked).map(([k, v]) => `${k}=${v}`).join('; ');
    },
    failHint: '登录成功但读取账号信息失败，请重试',
  },
  /* v5.40：汽水音乐官方网页版（抖音账号扫码登录），从窗口会话读取 sessionid 等 Cookie */
  qishui: {
    title: '汽水音乐 · 官方网页登录',
    url: 'https://music.douyin.com/',
    cookieUrl: 'https://music.douyin.com/',
    partition: 'qishui-web-login',
    preload: null,
    allow: /^https?:\/\/([a-z0-9-]+\.)*(douyin\.com|qishui\.com|bytedance\.com|snssdk\.com|douyinpic\.com|byteimg\.com|volces\.com|zijieapi\.com)(\/|$)/i,
    ready: (cookies) => cookies.some((c) => /^(sessionid|sessionid_ss|sid_tt|sid_guard)$/i.test(c.name) && c.value),
    pick: () => '',
    failHint: '已检测到抖音登录态，但汽水音乐接口没有接受该会话；请关闭窗口改用「粘贴 Cookie」并粘贴 qishui.com 的完整 Cookie',
  },
};
ctx.CF_TURN_EXTRA_URLS = ['turn:turn.cloudflare.com:3478?transport=udp', 'turn:turn.cloudflare.com:3478?transport=tcp',
  'turn:turn.cloudflare.com:80?transport=tcp', 'turns:turn.cloudflare.com:443?transport=tcp', 'turns:turn.cloudflare.com:5349?transport=tcp'];
ctx.turnCredsCache = { at: 0, data: null, inflight: null };

// ===== 模块装配（纯函数挂载到 ctx，无启动副作用） =====
const { installSharedHelpers } = require('./shared-helpers');
const { installWindowManager } = require('./window-manager');
const { installTrayManager } = require('./tray-manager');
const { installWidgetManager } = require('./widget-manager');
const { installLyricWindow } = require('./lyric-window');
const { installPlatformLogin } = require('./platform-login');
const { installDevHooks } = require('./dev-hooks');
const { initIpcShared } = require('./ipc-shared');
const { registerSystemIpc } = require('./ipc-system');
const { registerAccountIpc } = require('./ipc-account');
const { registerPlayerIpc } = require('./ipc-player');
const { registerSearchIpc } = require('./ipc-search');
const { registerPluginsIpc } = require('./ipc-plugins');
const { registerLyricsIpc } = require('./ipc-lyrics');
const { registerLibraryIpc } = require('./ipc-library');
const { registerWindowIpc } = require('./ipc-window');
installSharedHelpers(ctx);
installWindowManager(ctx);
installTrayManager(ctx);
installWidgetManager(ctx);
installLyricWindow(ctx);
installPlatformLogin(ctx);
installDevHooks(ctx);

// 原 registerIpc 的总装配入口：先初始化共享局部 helper，再按域注册全部 146 个 IPC 通道。
function registerAllIpc() {
  initIpcShared(ctx);
  registerSystemIpc(ctx);
  registerAccountIpc(ctx);
  registerPlayerIpc(ctx);
  registerSearchIpc(ctx);
  registerPluginsIpc(ctx);
  registerLyricsIpc(ctx);
  registerLibraryIpc(ctx);
  registerWindowIpc(ctx);
}

// ===== 启动引导与初始化顺序（与原 bootstrap 完全一致） =====
async function bootstrap() {
  Menu.setApplicationMenu(null);
  ctx.coversDir = path.join(app.getPath('userData'), 'covers');
  ctx.store = new Store(path.join(app.getPath('userData'), 'sona-db.json'));

  const settings = ctx.store.get('settings');
  if (!settings.downloadDir) {
    settings.downloadDir = path.join(app.getPath('music'), 'FairyMusic');
    ctx.store.set('settings', settings);
  }
  // v5.72：首帧主题（preload 同步读取）与首屏渲染完成信号
  ctx.bootThemeCache = ctx.computeBootTheme();
  ipcMain.on('boot:theme', (e) => { e.returnValue = ctx.bootThemeCache || ctx.computeBootTheme(); });
  ipcMain.on('app:ready', () => { ctx.mainRendererReady = true; ctx.rendererReadyAt = Date.now(); ctx.revealMainIfReady(); });

  /* v5.61：智能资源调度器（CPU 并发配额 + 内存压力回收） */
  ctx.governor = new ResourceGovernor({
    getMetrics: () => app.getAppMetrics(),
    cores: ctx.BOOT_CORES,
    enabled: settings.smartResource !== false,
    boot: { v8Pool: ctx.BOOT_V8_POOL, uvPool: ctx.BOOT_UV_POOL, raster: ctx.BOOT_RASTER_THREADS },
  });
  ctx.governor.on('state', (st) => {
    ctx.sendToWin('resource:state', st);
    try { if (ctx.localLib && ctx.localLib.kickMatch) ctx.localLib.kickMatch(); } catch { /* ignore */ }
  });
  ctx.governor.on('pressure', (p) => {
    ctx.sendToWin('resource:pressure', p);
    try { if (ctx.accounts && ctx.accounts.trimMemoryCaches) ctx.accounts.trimMemoryCaches(p.level || 2); } catch { /* ignore */ }
    try { if (ctx.localLib && ctx.localLib.trimCaches) ctx.localLib.trimCaches(); } catch { /* ignore */ }
    // v6.7.1：不再用 PowerShell 换出工作集（假清理）；压力档同步收缩主进程图片/缩略图字节缓存，
    // 渲染层的真实释放（隐藏 DOM、图片引用、空闲视频、缓存）由 resource:pressure 触发。
    try {
      if (ctx.streamServer && typeof ctx.streamServer.trimImageCaches === 'function' && (p.trim || Number(p.level) >= 3)) ctx.streamServer.trimImageCaches(true);
    } catch { /* ignore */ }
  });

  ctx.streamServer = new StreamServer();
  // v5.71：一键更新（不再使用热补丁覆盖层；启动时清理旧 hotpatch 目录）
  ctx.updater = new Updater({
    store: ctx.store,
    userData: app.getPath('userData'),
    appVersion: app.getVersion(),
    resourcesPath: process.resourcesPath,
    isPackaged: app.isPackaged,
    onWillRestart: () => ctx.quitApp(),
    onState: (info) => {
      try { if (ctx.win && !ctx.win.isDestroyed()) ctx.win.webContents.send('update:state', info); } catch { /* ignore */ }
      noteUpdateState(ctx, info);
    },
  });
  // v5.71.2：更新完成后清理临时更新助手及其可执行文件（硬链接/副本），释放占用
  setTimeout(() => {
    const tmpDir = path.join(os.tmpdir(), 'FairyMusic-Update');
    for (const f of [
      path.join(tmpDir, 'FairyMusic-Update-Helper.exe'),
      path.join(tmpDir, 'update-helper.js'),
      path.join(path.dirname(process.execPath), 'FairyMusic-Update-Helper.exe'),
    ]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } }
  }, 5000);
  ctx.streamServer.setRenderer({
    overlayDir: ctx.updater.overlayDir(),
    bundledDir: path.join(__dirname, '..', 'renderer'),
  });
  ctx.streamServer.setDirs({ coverDir: ctx.coversDir, audioDir: settings.downloadDir });
  ctx.streamServer.setThumbDiskDir(process.env.SONA_THUMB_CACHE_DIR || path.join(app.getPath('userData'), 'thumb-cache'));
  await ctx.streamServer.start();

  ctx.audioHost = new AudioHost(ctx.resolveHelperPath());
  // 独占 pos 高频推送节流：窗口可见合并到 25fps（40ms）；隐藏时保留 2Hz（500ms）心跳，
  // 保证听歌时长统计（statsTick 按时间差累计）与桌面歌词切句继续推进；非 pos 事件立即直发并丢弃过期 pending pos。
  ctx.audioPosThrottle = createThrottledSender({
    intervalMs: () => (ctx.isWinShown() ? 40 : 500),
    canSend: () => !!(ctx.win && !ctx.win.isDestroyed()),
    send: (ev) => { try { ctx.win.webContents.send('audio:host-event', ev); } catch { /* ignore */ } },
  });
  ctx.audioHost.on('event', (ev) => {
    if (!ev || typeof ev !== 'object') return;
    if (ev.event === 'pos') {
      if (ctx.audioPosThrottle) ctx.audioPosThrottle.push(ev);
      else if (ctx.win && !ctx.win.isDestroyed()) { try { ctx.win.webContents.send('audio:host-event', ev); } catch { /* ignore */ } }
      return;
    }
    if (ctx.audioPosThrottle) ctx.audioPosThrottle.cancel();
    if (ev.event === 'error' || ev.event === 'exit') { try { if (ctx.diag) ctx.diag.warn('audio.host.' + ev.event, { code: ev.code, message: ev.message || '', detail: ev.detail || '' }); } catch { /* ignore */ } }
    if (ctx.win && !ctx.win.isDestroyed()) { try { ctx.win.webContents.send('audio:host-event', ev); } catch { /* ignore */ } }
  });

  ctx.accounts = new Accounts(ctx.store, (statuses) => {
    ctx.sendToWin('accounts:update', statuses);
    ctx.refreshTrayMenu();
  }, { governor: ctx.governor });
  try { nativeTheme.on('updated', () => { ctx.refreshTrayMenu(); }); } catch { /* ignore */ }

  ctx.downloader = new DownloadManager({
    store: ctx.store,
    coversDir: ctx.coversDir,
    resolveStream: async (song, opts = {}) => {
      const p = providers[song.platform];
      if (!p) throw new Error('不支持的平台');
      const wantTier = opts && typeof opts.quality === 'string' && opts.quality && opts.quality !== 'same' ? opts.quality : '';
      const quality = wantTier && wantTier !== 'auto' ? wantTier : ctx.downloadQualityFor(song.platform) || 'auto';
      const format = String((opts && opts.format) || '').trim().toLowerCase();
      // v5.32：下载格式补丁 —— 音质与格式不匹配（不在该档位允许的封装列表里）直接拒绝
      if (format && quality !== 'auto' && quality !== 'same' && !formatPatch.isCompatible(song.platform, quality, format)) {
        throw new Error(`所选格式 ${formatPatch.formatLabel(format)} 与音质档位不匹配，已取消下载`);
      }
      const r = await p.resolveUrl(song, {
        quality,
        format: format || undefined,
        cookie: ctx.accounts.getCookie(song.platform),
        ...ctx.accountTier(song.platform),
      });
      return {
        url: r.url,
        ext: r.ext,
        headers: r.headers,
        quality: r.quality,
        qualityTier: r.qualityTier,
        qualityDetail: r.qualityDetail || r.quality,
        requestedTier: r.requestedTier,
        fallback: !!r.fallback,
      };
    },
    onChange: (tasks) => {
      if (!ctx.downloadsThrottle) {
        ctx.downloadsThrottle = createThrottledSender({
          intervalMs: 180,
          canSend: ctx.isWinShown,
          send: (list) => { try { ctx.win.webContents.send('downloads:update', list); } catch { /* ignore */ } },
        });
      }
      ctx.downloadsThrottle.push(tasks); // 不可见时只留最新一份，恢复可见 flush 补达
    },
  });

  // v5.32：插件模块（内置插件同步到用户插件目录）
  ctx.plugins = new PluginManager({
    store: ctx.store,
    userData: app.getPath('userData'),
    builtinDir: path.join(__dirname, '..', 'plugins'),
  });
  ctx.plugins.syncBuiltin();

  // v5.38：本地音乐曲库（扫描文件夹 / 读取标签 / 自动匹配封面歌词）
  ctx.localLib = new LocalLibrary({
    userData: app.getPath('userData'),
    coversDir: ctx.coversDir,
    governor: ctx.governor,
    onChange: (type, payload) => {
      if (!ctx.localProgressThrottle) {
        ctx.localProgressThrottle = createThrottledSender({
          intervalMs: 150,
          canSend: ctx.isWinShown,
          send: (p) => { try { ctx.win.webContents.send('local:progress', p); } catch { /* ignore */ } },
        });
      }
      if (type === 'progress') ctx.localProgressThrottle.push(payload);
      else {
        ctx.localProgressThrottle.cancel(); // 终态结构更新立即发送，丢弃过期进度
        ctx.sendToWin(`local:${type === 'done' ? 'done' : 'update'}`, payload);
      }
    },
  });

  ctx.setupPermissions();
  registerAllIpc();
  ctx.createWindow();
  try { if (ctx.governor) ctx.governor.start(); } catch { /* ignore */ }
  ctx.createTray();
  ctx.downloader.kick();
  ctx.registerDesktopShortcut();
  ctx.setupDevHooks();
  logBootDone(ctx, app);
}

// ===== 顶层生命周期与单实例锁（保持原相对执行顺序） =====
if (process.env.SONA_USER_DATA) {
  try {
    app.setPath('userData', path.resolve(process.env.SONA_USER_DATA));
  } catch { /* ignore */ }
}

(function migrateLegacyUserData() {
  if (process.env.SONA_USER_DATA) return;
  try {
    const appData = app.getPath('appData');
    const newDir = app.getPath('userData');
    const oldDir = path.join(appData, 'Sona Music');
    if (path.resolve(newDir) === path.resolve(oldDir)) return;
    if (!fs.existsSync(oldDir) || !fs.existsSync(path.join(oldDir, 'sona-db.json'))) return;
    if (fs.existsSync(path.join(newDir, 'sona-db.json'))) return;
    fs.mkdirSync(newDir, { recursive: true });
    fs.copyFileSync(path.join(oldDir, 'sona-db.json'), path.join(newDir, 'sona-db.json'));
    const oldCovers = path.join(oldDir, 'covers');
    if (fs.existsSync(oldCovers)) fs.cpSync(oldCovers, path.join(newDir, 'covers'), { recursive: true });
    console.log('[Fairy Music] migrated user data from', oldDir);
  } catch (err) {
    console.error('migrate user data failed:', err);
  }
})();

const gotLock = app.requestSingleInstanceLock();

if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const go = () => {
      if (!ctx.win || ctx.win.isDestroyed()) return;
      ctx.showMainWindow();
    };
    if (app.isReady()) go();
    else app.whenReady().then(go);
  });
  app.whenReady().then(bootstrap);
}

ctx.widgetStateThrottle = createThrottledSender({
  intervalMs: 2000,
  canSend: ctx.isWidgetWinShown,
  send: () => { try { ctx.pushWidgetState(); } catch { /* ignore */ } },
});

ctx.trayPanelProgressThrottle = createThrottledSender({
  intervalMs: 2000,
  canSend: () => ctx.trayPanelRevealed || (ctx.trayClassicRevealed && !!(ctx.trayClassic && !ctx.trayClassic.isDestroyed() && ctx.trayClassic.isVisible())),
  send: () => { try { ctx.pushTrayPanelState(false); } catch { /* ignore */ } },
});

try {
  app.on('child-process-gone', (_e, details) => ctx.handleGpuProcessCrash(details, 'child-process-gone'));
  app.on('gpu-process-crashed', (_e, killed) => ctx.handleGpuProcessCrash({ reason: killed ? 'killed' : 'crashed' }, 'gpu-process-crashed'));
} catch { /* ignore */ }
if (ctx.bootGpuFallbackRec) ctx.armGpuCleanClearTimer();
app.on('before-quit', () => {
  ctx.appQuitting = true;
  try { require('./img-native').getSharedImgCore().dispose(); } catch { /* ignore */ }
  clearTimeout(ctx.trayPanelParkDisposeTimer);
  ctx.trayPanelParkDisposeTimer = 0;
  clearTimeout(ctx.gpuCleanClearTimer);
  ctx.gpuCleanClearTimer = 0;
  for (const t of [ctx.audioPosThrottle, ctx.downloadsThrottle, ctx.localProgressThrottle, ctx.widgetStateThrottle, ctx.trayPanelProgressThrottle, ctx.dlProgressThrottle]) {
    try { if (t) t.dispose(); } catch { /* ignore */ }
  }
  try { ctx.stopTrayHoverWatch(); } catch { /* ignore */ }
  try { ctx.stopTaskbarHelper(); } catch { /* ignore */ }
  clearTimeout(ctx.trayMenuTimer);
  clearTimeout(ctx.bgTrimTimer);
  clearTimeout(ctx.bgTrimTimer2);
  ctx.trayMenuTimer = 0;
  ctx.bgTrimTimer = 0;
  ctx.bgTrimTimer2 = 0;
  clearTimeout(ctx.governorTrimTimer);
  ctx.governorTrimTimer = 0;
  try { if (ctx.governor) ctx.governor.stop(); } catch { /* ignore */ }
  try { if (ctx.tray) { ctx.tray.destroy(); ctx.tray = null; } } catch { /* ignore */ }
  try { if (ctx.trayPanel && !ctx.trayPanel.isDestroyed()) ctx.trayPanel.destroy(); } catch { /* ignore */ }
  ctx.trayPanel = null;
  try { if (ctx.trayClassic && !ctx.trayClassic.isDestroyed()) ctx.trayClassic.destroy(); } catch { /* ignore */ }
  ctx.trayClassic = null;
  try { if (ctx.widgetWin && !ctx.widgetWin.isDestroyed()) ctx.widgetWin.destroy(); } catch { /* ignore */ }
  ctx.widgetWin = null;
  clearTimeout(ctx.widgetMoveTimer);
  ctx.widgetMoveTimer = 0;
  try { globalShortcut.unregisterAll(); } catch { /* ignore */ }
  try { if (ctx.lyricWin && !ctx.lyricWin.isDestroyed()) ctx.lyricWin.destroy(); } catch { /* ignore */ }
  try { ctx.audioHost?.dispose(); } catch { /* ignore */ }
  try { ctx.store?.saveNow(); } catch { /* ignore */ }
});
app.on('window-all-closed', () => {
  app.quit();
});
