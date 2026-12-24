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

app.setAppUserModelId('com.sona.music');
/* v6.0：启动耗时硬指标（进程起点 → 首帧绘制 → 窗口显示） */
const BOOT_START_MS = Date.now();
let mainPaintAt = 0;
let mainShownAt = 0;
let rendererReadyAt = 0;
let lastBootStats = null;
/* 超级性能模式（v6.3 重构）：默认始终开启 GPU 硬件加速与 GPU 合成；superPerf 只通过根节点 .perf-mode
   关闭毛玻璃模糊、彩色外发光与非必要动画，不再关闭硬件加速、不压缩 V8 堆（避免 GC 抖动爆音）。
   唯一会触发软件渲染降级的路径：检测到 GPU 进程异常崩溃后的 30 分钟保护期内启动（持续稳定 5 分钟自动清除）。 */
let superPerfBoot = false; // 仅表示首帧即带 .perf-mode 视觉状态
let smartResourceBoot = true;
let bootGpuFallbackRec = null;
let bootGpuFallback = false;
function gpuFallbackFilePath() {
  try { return path.join(app.getPath('userData'), 'gpu-fallback.json'); } catch { return ''; }
}
try {
  if (process.env.SONA_USER_DATA) app.setPath('userData', path.resolve(process.env.SONA_USER_DATA));
} catch { /* ignore */ }
try {
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'sona-db.json'), 'utf8')); } catch { raw = null; }
  superPerfBoot = process.env.FAIRY_SUPER_PERF === '1' || !!(raw && raw.settings && raw.settings.superPerf);
  smartResourceBoot = !(raw && raw.settings && raw.settings.smartResource === false);
  const fbFile = gpuFallbackFilePath();
  let fbRaw = null;
  try { fbRaw = JSON.parse(fs.readFileSync(fbFile, 'utf8')); } catch { fbRaw = null; }
  bootGpuFallbackRec = gpuPolicy.normalizeFallbackRecord(fbRaw, Date.now());
  bootGpuFallback = !!bootGpuFallbackRec;
  if (fbRaw && !bootGpuFallbackRec && fbFile) {
    try { fs.rmSync(fbFile, { force: true }); } catch { /* ignore */ } // 过期/无效保护记录顺手清理
  }
} catch {
  superPerfBoot = process.env.FAIRY_SUPER_PERF === '1';
  smartResourceBoot = true;
  bootGpuFallbackRec = null;
  bootGpuFallback = false;
}
const BOOT_CORES = Math.max(1, (os.availableParallelism && os.availableParallelism()) || (os.cpus() && os.cpus().length) || 4);
const BOOT_V8_POOL = smartResourceBoot ? Math.max(1, Math.min(2, BOOT_CORES - 1)) : Math.max(1, Math.min(4, BOOT_CORES - 1));
const BOOT_UV_POOL = smartResourceBoot ? Math.max(2, Math.min(3, BOOT_CORES - 1)) : Math.max(2, Math.min(4, BOOT_CORES - 1));
const BOOT_RASTER_THREADS = smartResourceBoot ? Math.max(1, Math.min(2, Math.floor(BOOT_CORES / 2))) : Math.max(2, Math.min(4, BOOT_CORES));
// libuv 线程池（fs / dns / crypto）在首次异步调用前设置才生效；超级性能模式不再强压线程池到 1
try { process.env.UV_THREADPOOL_SIZE = String(BOOT_UV_POOL); } catch { /* ignore */ }
// v5.25：允许渲染层在后台低内存模式主动触发 V8 垃圾回收（window.gc）；不设 --max-old-space-size 上限避免频繁 GC
try { app.commandLine.appendSwitch('js-flags', '--expose-gc'); } catch { /* ignore */ }
if (smartResourceBoot) {
  try { app.commandLine.appendSwitch('v8-pool-size', String(BOOT_V8_POOL)); } catch { /* ignore */ }
  try { app.commandLine.appendSwitch('num-raster-threads', String(BOOT_RASTER_THREADS)); } catch { /* ignore */ }
}
if (bootGpuFallback) {
  try { app.disableHardwareAcceleration(); } catch { /* ignore */ }
}
// v5.50：共享输出按 Windows「扬声器配置」使用多声道布局（4.0 / 5.1 / 7.1）；立体声设备不受影响
try { app.commandLine.appendSwitch('try-supported-channel-layouts'); } catch { /* ignore */ }

let win = null;
/* v5.72：主窗口首帧主题预热与“渲染完成后再显示”，消除启动时先闪深色界面的问题 */
let bootThemeCache = null;
let mainPaintReady = false;
let mainRendererReady = false;
let mainWindowRevealed = false;
let mainRevealTimer = 0;
let lyricWin = null;
let lyricDisposeTimer = 0;
let tray = null;
let trayPanel = null;       // 任务栏按钮悬停：极简正方形迷你组件
let trayClassic = null;     // 托盘图标 / 右键托盘：经典横向迷你播放器（v5.82 样式）
let trayPanelWarmTimer = 0;
let trayPanelIdleTimer = 0;
let trayWarmOnBlurTimer = 0;
let trayPanelShowAt = 0;
let trayPanelLastHideAt = 0;
let trayPanelBlurHideAt = 0;
let trayPanelPin = false;
let trayPanelPending = false;
/* v5.89：任务栏方形面板改为「常驻显示 + 屏幕外停靠」。Win11 每次 hide()/showInactive() 都会播放约 150ms 的窗口打开
   淡入缩放动画，透明面板里看起来就是弹出来先闪一下；保持窗口一直处于已显示状态、仅用 setPosition 移进/移出屏幕，
   就能完全跳过系统打开动画，弹出和收起都是即时的一帧完成。 */
let trayPanelRevealed = false;
let trayClassicShowAt = 0;
let trayClassicLastHideAt = 0;
let trayClassicBlurHideAt = 0;
let trayClassicPin = false;
let trayClassicPending = false;
let trayClassicIdleTimer = 0;
let trayClassicRevealed = false;
let trayPanelParkDisposeTimer = 0;
/* v5.81：Windows 托盘图标没有 hover 事件 —— 低频轮询光标位置实现「悬停弹出网易云式迷你播放器」 */
let trayHoverTimer = 0;
let trayHoverHideTimer = 0;
let trayHoverArmed = true;
/* 仅开发环境：托盘图标收在 Windows 溢出区时 tray.getBounds() 为空，自动化测试可临时指定一个虚拟托盘矩形验证悬停逻辑 */
let devTrayIconOverride = null;
let devCursorPoint = null;
/** 统一读取光标屏幕坐标（DIP）；开发测试可用 devCursorPoint 模拟系统光标 */
function cursorScreenPoint() {
  if (devCursorPoint) return devCursorPoint;
  try { return screen.getCursorScreenPoint(); } catch { return { x: -1, y: -1 }; }
}
const TRAY_HOVER_POLL_MS = 50;
const TRAY_HOVER_HIDE_DELAY = 280;
/* v5.82：任务栏按钮悬停 —— 辅助进程用 UI Automation 定位任务栏按钮并压制 Windows 缩略图预览，
   主进程复用同一个迷你控制组件作为悬停面板（覆盖任务栏图标与托盘图标两处入口） */
let taskbarHelper = null;
let taskbarHelperBuf = '';
let taskbarHelperRestartTimer = 0;
let taskbarHelperInfo = { ready: false, over: false, rect: null, hidden: 0, at: 0 };
let devTaskbarOverride = null;
let trayPanelAnchor = null; // 任务栏按钮锚点（方形面板）
let trayClassicAnchor = null; // 托盘图标锚点（经典托盘面板）
const TASKBAR_HELPER_ARGS = ['--aumid', 'com.sona.music', '--name', 'Fairy Music'];
/* v5.39：桌面悬浮小组件（后台托盘时显示的播放控制条窗口） */
let widgetWin = null;
let widgetDismissed = false;
let widgetMoveTimer = 0;
let appQuitting = false;
let inBackground = false;
// v5.93：一起听期间禁用后台节流与低内存清理，避免房主收进托盘后房间广播/音频被系统降频
let togetherActive = false;
let bgReason = '';
let bgTrimTimer = 0;
let bgTrimTimer2 = 0;
let trayMenuTimer = 0;
// v5.84：任务栏按钮悬停的极简正方形迷你组件 —— 只保留封面、歌名歌手与操作条
const TRAY_PANEL_W = 240;
const TRAY_PANEL_H = 240;
// v5.85：托盘图标 / 右键托盘改回经典横向迷你播放器（v5.82 样式：左封面 + 右侧歌名歌手 / 爱心 / 控制条 / 进度 / 打开主界面与退出）
const TRAY_CLASSIC_W = 388;
const TRAY_CLASSIC_H = 164;
let trayPlayback = {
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
let widgetDrag = null;
let widgetResize = null;
/* v5.65：沉浸式悬浮组件按桌面背景明暗自动切换浅色 / 深色文字 */
let widgetTextMode = 'light';
let widgetTextTimer = 0;
let widgetTextBusy = false;
let widgetTextPoll = 0;
/* v5.56：主界面当前主题风格 / 明暗 / 主题色的解析快照，用于同步托盘迷你播放器 */
let trayThemeInfo = null;
const TRAY_THEME_VAR_KEYS = new Set([
  '--accent', '--accent-2', '--accent-rgb', '--accent-deep', '--accent-soft', '--accent-glow',
  '--pa-bg', '--pa-bg2', '--pa-accent', '--pa-accent2', '--pa-card', '--pa-border',
  '--pa-text', '--pa-text2', '--pa-on-accent', '--pa-radius', '--pa-accent-soft', '--pa-accent-glow',
  '--pa-font', '--pa-icon-stroke',
]);
let lyricLocked = false;
let lyricUnlockHot = false; // v5.15：锁定状态下指针是否正悬停在歌词旁的解锁小按钮上
let lastDlPayload = null;
let dlSaveTimer = null;
let store = null;
let streamServer = null;
/* v5.82：下一首预解析 / 预缓冲缓存：uid -> { at, stream }（5 分钟有效，最多 4 条） */
const streamPrefetchCache = new Map();
const STREAM_PREFETCH_TTL_MS = 5 * 60 * 1000;
function streamPrefetchKey(song) {
  if (!song || song.local) return '';
  return String(song.uid || `${song.platform || ''}:${song.id || song.songmid || song.hash || song.title || ''}`);
}
function takePrefetchedStream(song) {
  const key = streamPrefetchKey(song);
  if (!key) return null;
  const hit = streamPrefetchCache.get(key);
  if (!hit) return null;
  streamPrefetchCache.delete(key);
  if (Date.now() - hit.at > STREAM_PREFETCH_TTL_MS) {
    try { if (streamServer && hit.stream && hit.stream.url) streamServer.dropPrefetch(hit.stream.url); } catch { /* ignore */ }
    return null;
  }
  return hit;
}
let downloader = null;
let audioHost = null;
let deviceWatchStarted = false;
let accounts = null;
let plugins = null;
let updater = null;
let localLib = null;
let governor = null;
let governorTrimTimer = 0;
let coversDir = '';
let glassEnabled = false;

// 可用 SONA_USER_DATA 环境变量指定独立数据目录（便于同时运行测试实例或便携使用）
if (process.env.SONA_USER_DATA) {
  try {
    app.setPath('userData', path.resolve(process.env.SONA_USER_DATA));
  } catch { /* ignore */ }
}

/* v5.32：更名为 Fairy Music 后 userData 目录从 %APPDATA%\Sona Music 变为 %APPDATA%\Fairy Music，
   首次启动时把旧的数据库与封面缓存迁移到新目录（不移动 / 不删除旧数据） */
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
      if (!win || win.isDestroyed()) return;
      showMainWindow();
    };
    if (app.isReady()) go();
    else app.whenReady().then(go);
  });
  app.whenReady().then(bootstrap);
}

/** 统一包装 IPC 返回值，避免 Electron 给错误信息加上难看的远程调用前缀 */
function ok(data = {}) {
  return { ok: true, ...data };
}
function fail(err) {
  return { ok: false, error: { code: err?.code || 'FAIL', message: err?.message || '操作失败，请稍后重试' } };
}

function sendToWin(channel, payload) {
  if (win && !win.isDestroyed()) {
    try { win.webContents.send(channel, payload); } catch { /* ignore */ }
  }
}

/* ================================================================== v5.25 后台低内存与系统托盘 */
function isWinShown() {
  return !!(win && !win.isDestroyed() && win.isVisible() && !win.isMinimized());
}

/* ==================== v6.3：GPU 崩溃自动降级、窗口节流与 IPC 节流基础设施 ==================== */
let gpuFallbackActive = bootGpuFallback;
let gpuCleanClearTimer = 0;
let lastGpuCrashHandledAt = 0;
let dlProgressThrottle = null;
let downloadsThrottle = null;
let localProgressThrottle = null;
let audioPosThrottle = null;
let widgetStateThrottle = null;
let trayPanelProgressThrottle = null;
let trayClassicProgressThrottle = null;
let lastTrayTooltip = '';
let lastTrayMetaSig = '';

function isLyricWinShown() {
  return !!(lyricWin && !lyricWin.isDestroyed() && lyricWin.isVisible() && !lyricWin.isMinimized());
}
function isWidgetWinShown() {
  return !!(widgetWin && !widgetWin.isDestroyed() && widgetWin.isVisible() && !widgetWin.isMinimized());
}

/** 统一设置窗口背景节流 + 通知渲染层暂停/恢复装饰动画（幂等去重，避免重复 IPC） */
function setWinPaused(bw, paused, opts = {}) {
  if (!bw || bw.isDestroyed()) return;
  paused = !!paused;
  const throttle = opts && opts.throttle !== undefined ? !!opts.throttle : paused;
  try { bw.webContents.setBackgroundThrottling(throttle); } catch { /* ignore */ }
  if (bw.__fairyWinPaused !== paused || (opts && opts.force)) {
    bw.__fairyWinPaused = paused;
    try { bw.webContents.send('win:throttle', { paused }); } catch { /* ignore */ }
  }
}

function flushMainUiThrottled() {
  for (const t of [audioPosThrottle, downloadsThrottle, localProgressThrottle, widgetStateThrottle, trayPanelProgressThrottle]) {
    try { if (t) t.flush(); } catch { /* ignore */ }
  }
}

/** 主窗口：隐藏/最小化开启节流并暂停装饰 rAF/CSS 动画；一起听活跃时定时器豁免（保持推流/心跳准时），但动画照停 */
function applyMainWindowThrottle() {
  if (!win || win.isDestroyed()) return;
  const shown = isWinShown();
  const timerThrottle = shown ? false : !togetherActive;
  setWinPaused(win, !shown, { throttle: timerThrottle });
  if (shown) flushMainUiThrottled();
}

function syncLyricWinThrottle(force = false) {
  if (!lyricWin || lyricWin.isDestroyed()) return;
  const shown = isLyricWinShown();
  setWinPaused(lyricWin, !shown, { throttle: !shown, force });
  if (shown) {
    try { lyricWin.webContents.send('desktop:aux', dlAux()); } catch { /* ignore */ }
    if (dlProgressThrottle) try { dlProgressThrottle.flush(); } catch { /* ignore */ }
    if (lastDlPayload) { try { lyricWin.webContents.send('desktop:update', lastDlPayload); } catch { /* ignore */ } }
  } else if (dlProgressThrottle) {
    try { dlProgressThrottle.cancel(); } catch { /* ignore */ } // 隐藏时不发逐字进度，恢复时由 lastDlPayload 重建
  }
}

function syncWidgetWinThrottle() {
  if (!widgetWin || widgetWin.isDestroyed()) return;
  const shown = isWidgetWinShown();
  setWinPaused(widgetWin, !shown, { throttle: !shown });
  if (shown) {
    try { widgetStateThrottle && widgetStateThrottle.flush(); } catch { /* ignore */ }
    try { pushWidgetState(); } catch { /* ignore */ }
  }
}

function trayMetaSignature(p) {
  if (!p || typeof p !== 'object') return '';
  return JSON.stringify([
    p.hasSong, p.title, p.artist, p.platform, p.isPlaying, p.loading, p.favorited, p.heart,
    p.desktopLyric, p.cover, p.volume, p.muted, p.duration, p.shuffle, p.repeat,
  ]);
}

// 小组件与经典托盘面板均有本地 250ms 时钟补间，纯进度对时最多每 2 秒一次；元数据/播放状态变化立即推
widgetStateThrottle = createThrottledSender({
  intervalMs: 2000,
  canSend: isWidgetWinShown,
  send: () => { try { pushWidgetState(); } catch { /* ignore */ } },
});
trayPanelProgressThrottle = createThrottledSender({
  intervalMs: 2000,
  canSend: () => trayPanelRevealed || (trayClassicRevealed && !!(trayClassic && !trayClassic.isDestroyed() && trayClassic.isVisible())),
  send: () => { try { pushTrayPanelState(false); } catch { /* ignore */ } },
});

function writeGpuFallbackRecord(rec) {
  const f = gpuFallbackFilePath();
  if (!f) return;
  try {
    const tmp = `${f}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(rec), 'utf8');
    fs.renameSync(tmp, f);
  } catch { /* ignore */ }
}

function clearGpuFallbackRecord() {
  const f = gpuFallbackFilePath();
  if (f) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } }
}

/** 连续稳定运行 5 分钟无 GPU 崩溃，清除降级保护，让下次启动恢复 GPU 硬件加速 */
function armGpuCleanClearTimer() {
  clearTimeout(gpuCleanClearTimer);
  gpuCleanClearTimer = setTimeout(() => {
    gpuCleanClearTimer = 0;
    clearGpuFallbackRecord();
  }, gpuPolicy.GPU_CLEAN_CLEAR_MS);
  if (gpuCleanClearTimer && typeof gpuCleanClearTimer.unref === 'function') gpuCleanClearTimer.unref();
}

function handleGpuProcessCrash(details, sourceEvent) {
  if (appQuitting) return;
  if (!gpuPolicy.isGpuCrash(details, sourceEvent)) return;
  const nowTs = Date.now();
  if (nowTs - lastGpuCrashHandledAt < 5000) return; // 单次崩溃常触发多条子进程退出事件，合并去抖
  lastGpuCrashHandledAt = nowTs;
  const rec = gpuPolicy.buildGpuFallbackRecord(details || {}, (details && details.reason) || 'gpu-crash', nowTs);
  writeGpuFallbackRecord(rec);
  gpuFallbackActive = true;
  armGpuCleanClearTimer();
  // 运行期立即停用重型 SVG 折射滤镜并切到无模糊 perf 视觉，避免 GPU 进程重启后立刻再次崩溃；下次启动若仍在保护期则走软件渲染
  for (const bw of BrowserWindow.getAllWindows()) {
    try { if (bw && !bw.isDestroyed()) bw.webContents.send('gpu:fallback', { active: true, reason: rec.reason }); } catch { /* ignore */ }
  }
}

try {
  app.on('child-process-gone', (_e, details) => handleGpuProcessCrash(details, 'child-process-gone'));
  app.on('gpu-process-crashed', (_e, killed) => handleGpuProcessCrash({ reason: killed ? 'killed' : 'crashed' }, 'gpu-process-crashed'));
} catch { /* ignore */ }

if (bootGpuFallbackRec) armGpuCleanClearTimer();

/** 各平台后台保持开关：缺省全部开启 */
function trayKeepSettings() {
  const s = (store && store.get('settings')) || {};
  const src = s.platformBackground && typeof s.platformBackground === 'object' ? s.platformBackground : {};
  const out = {};
  for (const p of PLATFORM_TRAY) out[p.id] = src[p.id] !== false;
  return out;
}

function sendTrayControl(type) {
  sendToWin('tray:action', { type: String(type || '') });
}

function sendTrayNav(payload) {
  sendToWin('tray:action', payload || {});
}

/** 托盘里切换某平台的「后台保持」：主进程落盘并通知渲染层同步状态 */
function setPlatformBackground(pid, enabled) {
  const info = PLATFORM_BY_ID[pid];
  if (!info || !store) return;
  const s = store.get('settings');
  const map = { ...(s.platformBackground || {}) };
  map[pid] = !!enabled;
  s.platformBackground = map;
  store.set('settings', s);
  sendToWin('tray:platform-bg', { platform: pid, enabled: !!enabled, platformBackground: map });
  refreshTrayMenu();
}

/* ================================================================== v5.26 托盘迷你播放器面板 */
/** 面板主题：跟随主界面设置里的明暗模式（自动时取系统当前明暗） */
function trayPanelTheme() {
  const s = (store && store.get('settings')) || {};
  if (s.theme === 'light' || s.theme === 'dark') return s.theme;
  return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
}

/** v5.56：校验并缓存渲染层上报的主题快照，避免把任意内容透传到托盘窗口 */
function normalizeTrayThemeInfo(raw) {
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
  for (const key of TRAY_THEME_VAR_KEYS) {
    const val = String(src[key] == null ? '' : src[key]).replace(/[\r\n;{}<>]/g, '').trim();
    const limit = key === '--pa-font' ? 480 : 160;
    if (val) out.vars[key] = val.slice(0, limit);
  }
  return out;
}

function hexToRgbTriplet(hex) {
  const n = parseInt(String(hex || '').slice(1), 16);
  if (!Number.isFinite(n)) return '250, 45, 72';
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
}

/** 合并主进程解析的明暗与渲染层上报的主题风格变量 */
function buildTrayThemeInfo() {
  const s = (store && store.get('settings')) || {};
  const hexRe = /^#[0-9a-fA-F]{6}$/;
  const prim = hexRe.test(String(s.accentPrimary || '')) ? s.accentPrimary : '#fa2d48';
  const sec = hexRe.test(String(s.accentSecondary || '')) ? s.accentSecondary : '#ff5f73';
  const mode = trayPanelTheme();
  const pref = s.theme === 'light' || s.theme === 'dark' || s.theme === 'auto' ? s.theme : 'dark';
  if (trayThemeInfo) {
    const vars = { ...trayThemeInfo.vars };
    if (!vars['--accent']) vars['--accent'] = prim;
    if (!vars['--accent-2']) vars['--accent-2'] = sec;
    if (!vars['--accent-rgb']) vars['--accent-rgb'] = hexToRgbTriplet(vars['--accent']);
    return {
      ...trayThemeInfo,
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
      '--accent-rgb': hexToRgbTriplet(prim),
    },
    mode,
    pref,
  };
}

function buildTrayPanelState() {
  const pb = trayPlayback;
  const info = pb.platform ? PLATFORM_BY_ID[pb.platform] : null;
  const st = (store && store.get('settings')) || {};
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
    theme: trayPanelTheme(),
    // v5.56：主题风格（液态玻璃 / Poweramp 皮肤等）、明暗与主题色同步到托盘迷你播放器
    themeInfo: buildTrayThemeInfo(),
    // v5.53：全局字体同步到托盘迷你播放器与桌面悬浮小组件
    font: String(st.uiFont || '').replace(/[\r\n]/g, '').trim().slice(0, 80),
    // v5.33：主题色（主色 / 副色）同步到托盘迷你播放器
    accent: {
      primary: hexRe.test(String(st.accentPrimary || '')) ? st.accentPrimary : '#fa2d48',
      secondary: hexRe.test(String(st.accentSecondary || '')) ? st.accentSecondary : '#ff5f73',
    },
  };
}

function pushTrayPanelState(force = false) {
  const sendSquare = !!(trayPanel && !trayPanel.isDestroyed() && (force || trayPanelRevealed));
  const sendClassic = !!(trayClassic && !trayClassic.isDestroyed() && (force || (trayClassicRevealed && trayClassic.isVisible())));
  if (!sendSquare && !sendClassic) return; // 未展示的面板只从 getState 或 reveal 时拉取，不常驻收 IPC
  const state = buildTrayPanelState();
  if (sendSquare) {
    try { trayPanel.webContents.send('trayPanel:state', state); } catch { /* ignore */ }
  }
  if (sendClassic) {
    try { trayClassic.webContents.send('trayPanel:state', state); } catch { /* ignore */ }
  }
}

/* ---------------- v5.39：桌面悬浮小组件（v5.58 起正式内置，不再作为插件） ---------------- */
const WIDGET_W = 364;
const WIDGET_H = 174;
const WIDGET_MIN_W = 220;
const WIDGET_MAX_W = 520;
const WIDGET_MIN_H = 70;
const WIDGET_MAX_H = 320;
const WIDGET_PRESETS = { min: [236, 78], mid: [364, 174], large: [456, 218] };

function widgetEnabled() {
  const s = (store && store.get('settings')) || {};
  return s.desktopWidget === true;
}

function clampWidgetSize(w, h) {
  const width = Math.max(WIDGET_MIN_W, Math.min(WIDGET_MAX_W, Math.round(Number(w) || WIDGET_W)));
  const height = Math.max(WIDGET_MIN_H, Math.min(WIDGET_MAX_H, Math.round(Number(h) || WIDGET_H)));
  return { width, height };
}

function widgetSize() {
  const s = (store && store.get('settings')) || {};
  return clampWidgetSize(s.widgetW, s.widgetH);
}

function setWidgetBoundsClamped(b) {
  if (!widgetWin || widgetWin.isDestroyed()) return;
  const size = clampWidgetSize(b.width, b.height);
  let x = Math.round(Number(b.x) || 0);
  let y = Math.round(Number(b.y) || 0);
  try {
    const d = screen.getDisplayNearestPoint({ x: x + size.width / 2, y: y + size.height / 2 });
    const a = d.workArea;
    x = Math.max(a.x, Math.min(x, a.x + a.width - size.width));
    y = Math.max(a.y, Math.min(y, a.y + a.height - size.height));
  } catch { /* ignore */ }
  try { widgetWin.setBounds({ x, y, width: size.width, height: size.height }); } catch { /* ignore */ }
}

function buildWidgetState() {
  const base = buildTrayPanelState();
  const s = (store && store.get('settings')) || {};
  const op = Number(s.widgetOpacity);
  return {
    playback: {
      ...base.playback,
      volume: Math.max(0, Math.min(100, Math.round(Number(trayPlayback.volume) || 0))),
      muted: !!trayPlayback.muted,
      currentTime: Math.max(0, Number(trayPlayback.currentTime) || 0),
      duration: Math.max(0, Number(trayPlayback.duration) || 0),
    },
    theme: base.theme,
    // v5.58：主题风格 / 扁平风皮肤变量与托盘迷你播放器走同一份快照
    themeInfo: base.themeInfo,
    font: base.font,
    accent: base.accent,
    opacity: Number.isFinite(op) ? Math.max(0.55, Math.min(1, op)) : 1,
    widgetStyle: s.widgetStyle === 'immersive' ? 'immersive' : 'card',
    size: widgetSize(),
    // v5.65：桌面背景明暗 -> 沉浸式文字配色（light 用白字 / dark 用深色字）
    textMode: widgetTextMode,
  };
}

function pushWidgetState() {
  // 悬浮小组件不可见时不构建状态、不发 IPC；显示前由 showWidget() / show 事件补推最新状态
  if (!isWidgetWinShown()) return;
  try { widgetWin.webContents.send('widget:state', buildWidgetState()); } catch { /* ignore */ }
}

/* v5.65：截取小组件四周一圈桌面背景，按 WCAG 对比度决定沉浸式文字用浅色还是深色。
   只在小窗可见且处于沉浸式时低频采样（6s 一次 + 拖动/缩放/显示时即时采样），避免持续占用。 */
function sendWidgetTextMode() {
  if (!widgetWin || widgetWin.isDestroyed()) return;
  try { widgetWin.webContents.send('widget:text-mode', { mode: widgetTextMode }); } catch { /* ignore */ }
}
function scheduleWidgetTextSample(delay) {
  clearTimeout(widgetTextTimer);
  widgetTextTimer = setTimeout(() => { refreshWidgetTextMode(true); }, Math.max(60, Number(delay) || 180));
}
async function refreshWidgetTextMode(force) {
  if (!widgetWin || widgetWin.isDestroyed() || !widgetWin.isVisible()) return;
  const s = (store && store.get('settings')) || {};
  if (s.widgetStyle !== 'immersive') {
    if (widgetTextMode !== 'light') { widgetTextMode = 'light'; sendWidgetTextMode(); }
    return;
  }
  if (widgetTextBusy) return;
  widgetTextBusy = true;
  let mode = widgetTextMode;
  try {
    const b = widgetWin.getBounds();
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
  finally { widgetTextBusy = false; }
  if (mode !== widgetTextMode || force) {
    widgetTextMode = mode;
    sendWidgetTextMode();
  }
}
function ensureWidgetTextPoll() {
  if (widgetTextPoll) return;
  // v5.68：桌面背景采样从 6s 放宽到 20s（拖动/缩放/显示时仍即时重采样），减少沉浸式组件常驻时的截屏占用
  widgetTextPoll = setInterval(() => {
    if (!widgetWin || widgetWin.isDestroyed() || !widgetWin.isVisible()) return;
    const s = (store && store.get('settings')) || {};
    if (s.widgetStyle === 'immersive') refreshWidgetTextMode(false);
  }, superPerfBoot ? 40000 : 20000);
}

function widgetSavedPos() {
  const s = (store && store.get('settings')) || {};
  const b = s.widgetBounds;
  if (b && Number.isFinite(b.x) && Number.isFinite(b.y)) return { x: Math.round(b.x), y: Math.round(b.y) };
  return null;
}

function saveWidgetBounds() {
  if (!widgetWin || widgetWin.isDestroyed() || !store) return;
  try {
    const b = widgetWin.getBounds();
    const s = store.get('settings');
    s.widgetBounds = { x: b.x, y: b.y };
    store.set('settings', s);
  } catch { /* ignore */ }
}

function saveWidgetSize() {
  if (!widgetWin || widgetWin.isDestroyed() || !store) return;
  try {
    const b = widgetWin.getBounds();
    const size = clampWidgetSize(b.width, b.height);
    const s = store.get('settings');
    s.widgetW = size.width;
    s.widgetH = size.height;
    s.widgetBounds = { x: b.x, y: b.y };
    store.set('settings', s);
    try { sendToWin('widget:size', size); } catch { /* ignore */ }
  } catch { /* ignore */ }
}

function ensureWidget() {
  if (widgetWin && !widgetWin.isDestroyed()) return widgetWin;
  const disp = screen.getPrimaryDisplay();
  const wa = disp.workArea;
  const size = widgetSize();
  const WIDGET_W = size.width;
  const WIDGET_H = size.height;
  const saved = widgetSavedPos();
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
  widgetWin = new BrowserWindow({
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
  try { widgetWin.setAlwaysOnTop(true, 'floating'); } catch { /* ignore */ }
  setWinPaused(widgetWin, true, { throttle: true }); // 初始隐藏：先节流并暂停动画，show 时同步解除
  widgetWin.on('show', () => { syncWidgetWinThrottle(); });
  widgetWin.on('hide', () => { setWinPaused(widgetWin, true, { throttle: true }); });
  try { const st = (store && store.get('settings')) || {}; const op = Number(st.widgetOpacity); if (Number.isFinite(op)) widgetWin.setOpacity(Math.max(0.55, Math.min(1, op))); } catch { /* ignore */ }
  widgetWin.on('move', () => {
    clearTimeout(widgetMoveTimer);
    widgetMoveTimer = setTimeout(saveWidgetBounds, 260);
  });
  widgetWin.on('close', (e) => {
    if (appQuitting) return;
    e.preventDefault();
    hideWidget();
  });
  widgetWin.on('closed', () => { widgetWin = null; });
  ensureWidgetTextPoll();
  widgetWin.loadFile(path.join(__dirname, '..', 'renderer', 'widget.html'));
  return widgetWin;
}

function showWidget() {
  if (appQuitting || !widgetEnabled()) return;
  const w = ensureWidget();
  const reveal = () => {
    if (!widgetWin || widgetWin.isDestroyed() || appQuitting) return;
    if (!widgetEnabled() || widgetDismissed) return;
    try {
      setWinPaused(widgetWin, false, { throttle: false }); // 先解除节流与动画暂停再显示，首帧即流畅
      widgetWin.showInactive();
      widgetWin.setAlwaysOnTop(true, 'floating');
      // v5.81：桌面歌词与悬浮组件同时开启时，保证组件浮在歌词画布之上，两者互不遮挡、都能操作
      widgetWin.moveTop();
    } catch { /* ignore */ }
    pushWidgetState();
    scheduleWidgetTextSample(360);
  };
  if (w.webContents && w.webContents.isLoading()) {
    let done = false;
    const once = () => { if (done) return; done = true; reveal(); };
    try { w.webContents.once('did-finish-load', once); } catch { /* ignore */ }
    setTimeout(once, 700);
  } else reveal();
}

function hideWidget() {
  if (!widgetWin || widgetWin.isDestroyed()) return;
  if (widgetWin.isVisible()) {
    try { widgetWin.hide(); } catch { /* ignore */ }
  }
  setWinPaused(widgetWin, true, { throttle: true });
}

/** v5.81：悬浮组件可见时把它抬到置顶窗口最上层（桌面歌词窗口随后显示 / 重新布局时调用） */
function raiseWidgetAboveLyric() {
  if (appQuitting || !widgetWin || widgetWin.isDestroyed() || !widgetWin.isVisible()) return;
  try {
    widgetWin.setAlwaysOnTop(true, 'floating');
    widgetWin.moveTop();
  } catch { /* ignore */ }
}

/** v5.81：光标是否正落在悬浮组件窗口上（此时桌面歌词保持鼠标穿透，不抢组件的点击 / 拖动） */
function cursorOverWidget() {
  if (!widgetWin || widgetWin.isDestroyed() || !widgetWin.isVisible()) return false;
  try {
    const b = widgetWin.getBounds();
    const p = cursorScreenPoint();
    return pointInRect(p, b, 2);
  } catch { return false; }
}

function applyTrayMenu() {
  trayMenuTimer = 0;
  if (!tray || appQuitting) return;
  const pb = trayPlayback;
  let tip = 'Fairy Music';
  if (pb.hasSong) {
    tip = `Fairy Music · ${pb.isPlaying ? '正在播放' : pb.loading ? '正在加载' : '已暂停'}：${pb.title || '未知歌曲'}${pb.artist ? ` — ${pb.artist}` : ''}`;
  }
  if (tip.length > 120) tip = tip.slice(0, 119) + '…';
  if (tip !== lastTrayTooltip) {
    lastTrayTooltip = tip;
    try { tray.setToolTip(tip); } catch { /* ignore */ }
  }
  pushTrayPanelState(false);
  pushWidgetState();
}

function refreshTrayMenu() {
  if (!tray || appQuitting || trayMenuTimer) return; // 不反复重置定时器，避免高频进度输入导致尾缘永不触发
  trayMenuTimer = setTimeout(applyTrayMenu, 70);
}

/** v5.89：计算屏幕外停靠坐标（在当前所有显示器的虚拟桌面之外，多屏也不会露出来） */
function trayPanelParkPos(pw, ph) {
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
}

/** v5.89：移动面板并锁定逻辑尺寸（Windows 高 DPI 下连续 setPosition 可能让无边框窗口被 DWM 边框取整每次多出 1px） */
function moveMiniPanel(panel, x, y, pw, ph) {
  if (!panel || panel.isDestroyed()) return;
  const bx = Math.round(x);
  const by = Math.round(y);
  const bw = Math.round(pw);
  const bh = Math.round(ph);
  try { panel.setBounds({ x: bx, y: by, width: bw, height: bh }, false); } catch {
    try { panel.setPosition(bx, by, false); } catch { /* ignore */ }
  }
}

/** 把任务栏方形面板停到屏幕外（不调用 hide()，避免 Win11 打开动画与透明层闪动） */
function parkTrayPanel(panel) {
  if (!panel || panel.isDestroyed()) return;
  setWinPaused(panel, true, { throttle: true }); // 屏幕外停靠期间开启节流并停掉所有装饰动画/rAF
  const pos = trayPanelParkPos(TRAY_PANEL_W, TRAY_PANEL_H);
  moveMiniPanel(panel, pos.x, pos.y, TRAY_PANEL_W, TRAY_PANEL_H);
}

/* 补充长空闲保护：屏幕外停靠 5 分钟仍未被使用则释放渲染进程（下次悬停/失焦预热按需重建），
   避免非活跃时段长期多占一个约 110MB 的 Chromium 渲染进程。 */
function scheduleTrayPanelParkDispose() {
  clearTimeout(trayPanelParkDisposeTimer);
  trayPanelParkDisposeTimer = setTimeout(() => {
    trayPanelParkDisposeTimer = 0;
    if (appQuitting || !trayPanel || trayPanel.isDestroyed()) return;
    if (trayPanelRevealed || trayPanelPin || trayPanelPending) return;
    try { trayPanel.destroy(); } catch { /* ignore */ }
  }, 5 * 60 * 1000);
  if (trayPanelParkDisposeTimer && typeof trayPanelParkDisposeTimer.unref === 'function') trayPanelParkDisposeTimer.unref();
}

/** v5.91：主窗口保持焦点期间释放任务栏迷你面板渲染进程，省下约 110MB 内存；
     一旦主窗口失焦（用户切到别的软件，通常会去悬停任务栏），立即在屏幕外预热回来，保证悬停仍然秒开。 */
function cancelTrayPanelIdleDispose() {
  clearTimeout(trayPanelIdleTimer);
  trayPanelIdleTimer = 0;
}
function scheduleTrayPanelIdleDispose() {
  clearTimeout(trayPanelIdleTimer);
  trayPanelIdleTimer = setTimeout(() => {
    trayPanelIdleTimer = 0;
    if (appQuitting) return;
    if (!trayPanel || trayPanel.isDestroyed() || trayPanelRevealed || trayPanelPin || trayPanelPending) return;
    if (!win || win.isDestroyed() || !win.isVisible() || !win.isFocused()) return;
    if (visibleMiniPanel()) return;
    try { trayPanel.destroy(); } catch { /* ignore */ }
  }, 8000);
  if (trayPanelIdleTimer && typeof trayPanelIdleTimer.unref === 'function') trayPanelIdleTimer.unref();
}
function warmTrayPanelAfterBlur(delay) {
  clearTimeout(trayWarmOnBlurTimer);
  trayWarmOnBlurTimer = setTimeout(() => {
    trayWarmOnBlurTimer = 0;
    if (appQuitting) return;
    if (win && !win.isDestroyed() && win.isFocused()) return;
    if (trayClassic && !trayClassic.isDestroyed() && trayClassic.isVisible()) return;
    if (!trayPanel || trayPanel.isDestroyed()) { try { ensureTrayPanel(); } catch { /* ignore */ } }
  }, delay == null ? 900 : delay);
  if (trayWarmOnBlurTimer && typeof trayWarmOnBlurTimer.unref === 'function') trayWarmOnBlurTimer.unref();
}

/** 启动预热：在屏幕外显示一次并保持常驻渲染，之后每次悬停只移动坐标，不再触发系统显示动画 */
function warmTrayPanel(panel) {
  if (!panel || panel.isDestroyed() || trayPanelRevealed || appQuitting) return;
  parkTrayPanel(panel);
  setWinPaused(panel, true, { throttle: true }); // showInactive 内部触发 show 事件，这里再次明确保持 park 暂停态
  try { if (!panel.isVisible()) panel.showInactive(); } catch { /* ignore */ }
  setWinPaused(panel, true, { throttle: true });
  scheduleTrayPanelParkDispose();
}

function ensureTrayPanel() {
  if (trayPanel && !trayPanel.isDestroyed()) return trayPanel;
  trayPanelPending = false;
  trayPanel = new BrowserWindow({
    width: TRAY_PANEL_W,
    height: TRAY_PANEL_H,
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
  try { trayPanel.setAlwaysOnTop(true, 'pop-up-menu'); } catch { /* ignore */ }
  setWinPaused(trayPanel, true, { throttle: true });
  // 注意：trayPanel 的「可见」是屏幕内坐标（trayPanelRevealed），park 在屏幕外时 isVisible() 仍为 true，不能按 isVisible() 解除暂停
  trayPanel.on('hide', () => { if (!trayPanelRevealed) setWinPaused(trayPanel, true, { throttle: true }); });
  trayPanel.on('blur', () => {
    if (trayPanelPin || appQuitting) return;
    // v5.27：右键托盘打开面板时 Windows 可能先短暂失焦再激活，也可能用户点托盘把它关掉。
    // 刚显示 260ms 内的失焦延后复查一次：已重新获得焦点就保持显示，确实失焦才收起并打上「失焦关闭」标记。
    const sinceShow = Date.now() - trayPanelShowAt;
    const check = (delay) => setTimeout(() => {
      if (!trayPanel || trayPanel.isDestroyed() || trayPanelPin || appQuitting) return;
      if (!trayPanelRevealed) return;
      const elapsed = Date.now() - trayPanelShowAt;
      if (elapsed < 260) {
        if (!trayPanel.isFocused()) check(260 - elapsed + 50);
        return;
      }
      if (!trayPanel.isFocused()) {
        trayPanelBlurHideAt = Date.now();
        hideTrayPanel();
      }
    }, delay);
    check(sinceShow < 260 ? Math.max(40, 300 - sinceShow) : 70);
  });
  trayPanel.on('closed', () => {
    clearTimeout(trayPanelIdleTimer);
    trayPanelIdleTimer = 0;
    clearTimeout(trayPanelParkDisposeTimer);
    trayPanelParkDisposeTimer = 0;
    trayPanel = null;
    trayPanelPending = false;
    trayPanelPin = false;
    trayPanelAnchor = null;
    trayPanelRevealed = false;
  });
  try {
    trayPanel.webContents.on('before-input-event', (e, input) => {
      if (input && input.type === 'keyDown' && input.key === 'Escape') {
        hideTrayPanel();
        e.preventDefault();
      }
    });
  } catch { /* ignore */ }
  /* v5.89：加载完成后立刻在屏幕外完成首次显示预热，确保第一次悬停也只需移动坐标、没有打开动画 */
  try {
    trayPanel.webContents.once('did-finish-load', () => {
      if (trayPanel && !trayPanel.isDestroyed()) warmTrayPanel(trayPanel);
    });
  } catch { /* ignore */ }
  trayPanel.loadFile(path.join(__dirname, '..', 'renderer', 'tray-panel.html'));
  return trayPanel;
}

/** v5.85：经典横向托盘迷你播放器窗口（仅托盘图标悬停与右键托盘使用，与任务栏方形面板互不干扰） */
function ensureClassicTray() {
  if (trayClassic && !trayClassic.isDestroyed()) return trayClassic;
  trayClassicPending = false;
  trayClassic = new BrowserWindow({
    width: TRAY_CLASSIC_W,
    height: TRAY_CLASSIC_H,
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
  try { trayClassic.setAlwaysOnTop(true, 'pop-up-menu'); } catch { /* ignore */ }
  trayClassicRevealed = false;
  setWinPaused(trayClassic, true, { throttle: true });
  trayClassic.on('show', () => { trayClassicRevealed = true; setWinPaused(trayClassic, false, { throttle: false }); });
  trayClassic.on('hide', () => {
    trayClassicRevealed = false;
    setWinPaused(trayClassic, true, { throttle: true });
    if (!appQuitting) scheduleClassicTrayIdleDispose();
  });
  trayClassic.on('blur', () => {
    if (trayClassicPin || appQuitting) return;
    const sinceShow = Date.now() - trayClassicShowAt;
    const check = (delay) => setTimeout(() => {
      if (!trayClassic || trayClassic.isDestroyed() || trayClassicPin || appQuitting) return;
      if (!trayClassic.isVisible()) return;
      const elapsed = Date.now() - trayClassicShowAt;
      if (elapsed < 260) {
        if (!trayClassic.isFocused()) check(260 - elapsed + 50);
        return;
      }
      if (!trayClassic.isFocused()) {
        trayClassicBlurHideAt = Date.now();
        hideClassicTray();
      }
    }, delay);
    check(sinceShow < 260 ? Math.max(40, 300 - sinceShow) : 70);
  });
  trayClassic.on('closed', () => {
    clearTimeout(trayClassicIdleTimer);
    trayClassicIdleTimer = 0;
    trayClassicRevealed = false;
    trayClassic = null;
    trayClassicPending = false;
    trayClassicPin = false;
    trayClassicAnchor = null;
  });
  try {
    trayClassic.webContents.on('before-input-event', (e, input) => {
      if (input && input.type === 'keyDown' && input.key === 'Escape') {
        hideClassicTray();
        e.preventDefault();
      }
    });
  } catch { /* ignore */ }
  trayClassic.loadFile(path.join(__dirname, '..', 'renderer', 'tray-classic.html'));
  return trayClassic;
}

/**
 * v5.87：托盘右键迷你播放器锚点 = 右键点击时鼠标所在的实际托盘图标。
 * 之前按「任务栏所在屏幕边」定位，图标收在 Windows「隐藏的图标」溢出浮层里时，
 * 图标浮在任务栏上方，面板底边贴在任务栏上沿仍会盖住图标；这里改为直接以图标位置为锚点，
 * 在 positionTrayPanel 中把面板放到图标上方。
 */
function trayPopupAnchorRect() {
  const cp = cursorScreenPoint();
  const disp = screen.getDisplayNearestPoint({ x: Math.round(cp.x), y: Math.round(cp.y) });
  const full = disp.bounds;
  // 托盘图标未被收进溢出区且系统返回了有效矩形时优先使用它；否则用户在溢出浮层里右键，
  // 光标此刻正落在托盘图标上，就以光标为中心构造一个图标矩形（不依赖已失效的 tray.getBounds）。
  let rect = null;
  try { rect = trayIconBounds(); } catch { rect = null; }
  if (!rect || !pointInRect(cp, rect, 10)) {
    const S = 36;
    rect = { x: Math.round(cp.x - S / 2), y: Math.round(cp.y - S / 2), width: S, height: S };
  }
  // 限定在当前显示器内，防止多屏 / 高 DPI 下坐标落到屏幕之外
  const cx = Math.min(Math.max(cp.x, full.x + 8), full.x + full.width - 8);
  const cy = Math.min(Math.max(cp.y, full.y + 8), full.y + full.height - 8);
  if (!pointInRect({ x: cx, y: cy }, rect, 4)) {
    rect = { x: Math.round(cx - 18), y: Math.round(cy - 18), width: 36, height: 36 };
  }
  return { kind: 'tray', rect };
}

function positionTrayPanel(panel, anchorInfo, pw, ph) {
  let anchor = null;
  if (anchorInfo && anchorInfo.rect && anchorInfo.rect.width > 0 && anchorInfo.rect.height > 0) {
    anchor = anchorInfo.rect;
  } else {
    try { if (tray) anchor = tray.getBounds(); } catch { /* ignore */ }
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
        moveMiniPanel(panel, x, y, pw, ph);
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
      try { const hr = taskbarButtonDipRect(); if (hr && hr.height > 0) helperH = hr.height; } catch { /* ignore */ }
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
  moveMiniPanel(panel, x, y, pw, ph);
}

function revealTrayPanel(panel, passive, anchor) {
  if (!panel || panel.isDestroyed() || appQuitting) return;
  clearTimeout(trayPanelParkDisposeTimer);
  trayPanelParkDisposeTimer = 0;
  cancelTrayPanelIdleDispose();
  trayPanelAnchor = anchor || null;
  trayPanelRevealed = true;
  // 在把窗口移进屏幕前第一行就解除节流与动画暂停，并推送最新状态，保证首帧立即可动且不闪空白
  setWinPaused(panel, false, { throttle: false, force: true });
  positionTrayPanel(panel, anchor, TRAY_PANEL_W, TRAY_PANEL_H);
  pushTrayPanelState(true);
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
  trayPanelShowAt = Date.now();
  trayPanelBlurHideAt = 0;
  clearTimeout(trayHoverHideTimer);
  trayHoverHideTimer = 0;
}

/** 打开托盘迷你面板；pin 仅开发调试用（固定不因失焦隐藏）；opts.passive=true 为悬停弹出（不抢焦点） */
function showTrayPanel(pin, opts) {
  const passive = !!(opts && opts.passive);
  const anchor = (opts && opts.anchor) || null;
  cancelTrayPanelIdleDispose();
  const panel = ensureTrayPanel();
  trayPanelPin = !!pin && !app.isPackaged;
  if (panel.webContents && panel.webContents.isLoading()) {
    if (!trayPanelPending) {
      trayPanelPending = true;
      let settled = false;
      const reveal = () => {
        if (settled) return;
        settled = true;
        trayPanelPending = false;
        if (!trayPanel || trayPanel.isDestroyed()) return;
        revealTrayPanel(trayPanel, passive, anchor);
      };
      // 首次加载：did-finish-load 比 ready-to-show 更可靠（透明窗口在部分显卡驱动上不触发后者）
      try { panel.webContents.once('did-finish-load', reveal); } catch { /* ignore */ }
      setTimeout(reveal, 420);
    }
  } else {
    revealTrayPanel(panel, passive, anchor);
  }
}

function hideTrayPanel() {
  const wasRevealed = trayPanelRevealed;
  trayPanelRevealed = false;
  trayPanelPin = false;
  trayPanelAnchor = null;
  // v5.81：等待光标离开托盘图标 / 任务栏按钮后再重新允许悬停弹出，避免点击 / 右键关闭后立刻又被弹开
  trayHoverArmed = false;
  clearTimeout(trayHoverHideTimer);
  trayHoverHideTimer = 0;
  if (!trayPanel || trayPanel.isDestroyed()) return;
  if (!wasRevealed) { setWinPaused(trayPanel, true, { throttle: true }); return; }
  // v5.89：不调用 hide()（会触发再次显示时的系统打开动画），改为停回屏幕外（parkTrayPanel 内部同步暂停动画/节流）
  parkTrayPanel(trayPanel);
  try { if (trayPanel.isFocused()) trayPanel.blur(); } catch { /* ignore */ }
  trayPanelLastHideAt = Date.now();
  if (win && !win.isDestroyed() && win.isVisible() && win.isFocused()) scheduleTrayPanelIdleDispose();
  else scheduleTrayPanelParkDispose();
}

/** v5.91：经典托盘面板不再常驻占内存 —— 30 秒未使用就释放渲染进程；再次右键时按需重建 */
function scheduleClassicTrayIdleDispose() {
  clearTimeout(trayClassicIdleTimer);
  trayClassicIdleTimer = setTimeout(() => {
    trayClassicIdleTimer = 0;
    if (appQuitting) return;
    if (!trayClassic || trayClassic.isDestroyed() || trayClassicPin) return;
    if (trayClassic.isVisible()) return;
    try { trayClassic.destroy(); } catch { /* ignore */ }
  }, 30000);
  if (trayClassicIdleTimer && typeof trayClassicIdleTimer.unref === 'function') trayClassicIdleTimer.unref();
}

function revealClassicTray(panel, passive, anchor) {
  if (!panel || panel.isDestroyed() || appQuitting) return;
  clearTimeout(trayClassicIdleTimer);
  trayClassicIdleTimer = 0;
  trayClassicAnchor = anchor || null;
  trayClassicRevealed = true;
  // 在 position/show 之前先设 revealed 并解除暂停节流，确保 pushTrayPanelState 不被可见性过滤丢弃
  setWinPaused(panel, false, { throttle: false, force: true });
  positionTrayPanel(panel, anchor, TRAY_CLASSIC_W, TRAY_CLASSIC_H);
  pushTrayPanelState(true);
  try {
    if (passive) panel.showInactive();
    else {
      panel.show();
      panel.focus();
    }
  } catch { /* ignore */ }
  trayClassicShowAt = Date.now();
  trayClassicBlurHideAt = 0;
  clearTimeout(trayHoverHideTimer);
  trayHoverHideTimer = 0;
}

/** v5.85：打开经典托盘迷你播放器（托盘图标悬停 / 右键托盘）；pin 仅开发调试 */
function showClassicTrayPanel(pin, opts) {
  const passive = !!(opts && opts.passive);
  const anchor = (opts && opts.anchor) || null;
  const panel = ensureClassicTray();
  trayClassicPin = !!pin && !app.isPackaged;
  if (panel.webContents && panel.webContents.isLoading()) {
    if (!trayClassicPending) {
      trayClassicPending = true;
      let settled = false;
      const reveal = () => {
        if (settled) return;
        settled = true;
        trayClassicPending = false;
        if (!trayClassic || trayClassic.isDestroyed()) return;
        revealClassicTray(trayClassic, passive, anchor);
      };
      try { panel.webContents.once('did-finish-load', reveal); } catch { /* ignore */ }
      setTimeout(reveal, 420);
    }
  } else {
    revealClassicTray(panel, passive, anchor);
  }
}

function hideClassicTray() {
  trayClassicPin = false;
  trayClassicAnchor = null;
  trayClassicRevealed = false;
  trayHoverArmed = false;
  clearTimeout(trayHoverHideTimer);
  trayHoverHideTimer = 0;
  if (!trayClassic || trayClassic.isDestroyed()) return;
  if (trayClassic.isVisible()) {
    try { trayClassic.hide(); } catch { /* ignore */ }
    trayClassicLastHideAt = Date.now();
  }
  setWinPaused(trayClassic, true, { throttle: true });
  scheduleClassicTrayIdleDispose();
}

/** 同时收起任务栏方形面板与托盘经典面板（打开主界面 / 退出 / 离开悬停等全局路径） */
function hideAllMiniPanels() {
  trayHoverArmed = false;
  clearTimeout(trayHoverHideTimer);
  trayHoverHideTimer = 0;
  const wasPanelRevealed = trayPanelRevealed;
  trayPanelRevealed = false;
  trayPanelPin = false;
  trayPanelAnchor = null;
  trayClassicPin = false;
  trayClassicAnchor = null;
  trayClassicRevealed = false;
  if (trayPanel && !trayPanel.isDestroyed()) {
    if (wasPanelRevealed) {
      parkTrayPanel(trayPanel);
      try { if (trayPanel.isFocused()) trayPanel.blur(); } catch { /* ignore */ }
      trayPanelLastHideAt = Date.now();
    } else {
      setWinPaused(trayPanel, true, { throttle: true });
    }
    if (win && !win.isDestroyed() && win.isVisible() && win.isFocused()) scheduleTrayPanelIdleDispose();
    else scheduleTrayPanelParkDispose();
  }
  if (trayClassic && !trayClassic.isDestroyed()) {
    if (trayClassic.isVisible()) {
      try { trayClassic.hide(); } catch { /* ignore */ }
      trayClassicLastHideAt = Date.now();
    }
    setWinPaused(trayClassic, true, { throttle: true });
  }
  if (trayClassic && !trayClassic.isDestroyed()) scheduleClassicTrayIdleDispose();
}

/** 当前处于可见状态的迷你面板（任务栏方形或托盘经典） */
function visibleMiniPanel() {
  if (trayPanel && !trayPanel.isDestroyed() && trayPanelRevealed) {
    return { panel: trayPanel, kind: 'taskbar', anchor: trayPanelAnchor, pin: trayPanelPin };
  }
  if (trayClassic && !trayClassic.isDestroyed() && trayClassic.isVisible()) {
    return { panel: trayClassic, kind: 'tray', anchor: trayClassicAnchor, pin: trayClassicPin };
  }
  return null;
}

/** 右键托盘图标：打开 / 关闭经典托盘迷你播放器；由这次右键引起的失焦关闭不会再把面板重新弹开 */
function handleTrayRightClick() {
  if (appQuitting) return;
  if (trayPanel && !trayPanel.isDestroyed() && trayPanelRevealed) hideTrayPanel();
  const visible = !!(trayClassic && !trayClassic.isDestroyed() && trayClassic.isVisible());
  if (visible) {
    trayClassicBlurHideAt = 0;
    hideClassicTray();
    return;
  }
  // 失焦事件通常先于 tray 的 right-click 到达：检测到刚刚是失焦收起的，本次右键视为「关闭」动作
  if (trayClassicBlurHideAt && Date.now() - trayClassicBlurHideAt < 600) {
    trayClassicBlurHideAt = 0;
    return;
  }
  if (Date.now() - trayClassicLastHideAt < 180) return;
  // v5.87：托盘图标不再悬停弹出（悬停只保留任务栏按钮的方形迷你面板）；托盘图标改为右键弹出、左键打开主界面
  showClassicTrayPanel(false, { anchor: trayPopupAnchorRect() });
}

/**
 * v5.81：校验 tray.getBounds() 是否落在任一显示器范围内（DIP）。
 * 图标被收进 Windows「隐藏的图标」溢出区、任务栏自动隐藏或全屏游戏盖住任务栏时，系统会返回落在屏幕外的坐标；
 * 这类矩形直接丢弃，等图标可见后再响应悬停，避免在屏幕角落误弹面板。
 */
function normalizeTrayBounds(b) {
  if (!b || !(b.width > 0) || !(b.height > 0)) return null;
  let displays = [];
  try { displays = screen.getAllDisplays(); } catch { return null; }
  for (const d of displays) {
    const f = d.bounds;
    if (b.x + b.width > f.x && b.x < f.x + f.width && b.y + b.height > f.y && b.y < f.y + f.height) return b;
  }
  return null;
}

/** v5.81：托盘图标矩形（自动隐藏任务栏 / 图标收进溢出区时可能不可用，返回 null） */
let trayIconBoundsCache = null;
let trayIconBoundsCacheAt = 0;
function trayIconBounds() {
  if (!tray) return null;
  if (devTrayIconOverride) return devTrayIconOverride;
  const now = Date.now();
  if (trayIconBoundsCache && now - trayIconBoundsCacheAt < 300) return trayIconBoundsCache;
  let b = null;
  try { b = tray.getBounds(); } catch { return null; }
  trayIconBoundsCache = normalizeTrayBounds(b);
  trayIconBoundsCacheAt = now;
  return trayIconBoundsCache;
}
function pointInRect(p, r, pad) {
  const d = pad || 0;
  return p.x >= r.x - d && p.x <= r.x + r.width + d && p.y >= r.y - d && p.y <= r.y + r.height + d;
}

/* ------------------------------------------------------------------ v5.82：任务栏按钮悬停（控制组件替代缩略图预览） */

function taskbarHelperPath() {
  const name = 'FairyTaskbar.exe';
  if (app.isPackaged) return path.join(process.resourcesPath, 'audio', name);
  return path.join(__dirname, '..', 'tools', 'audio-host', 'bin', name);
}

function startTaskbarHelper() {
  if (process.platform !== 'win32' || taskbarHelper || appQuitting) return;
  if (process.env.SONA_NO_TASKBAR_HELPER === '1') return;
  const exe = taskbarHelperPath();
  if (!fs.existsSync(exe)) return;
  try {
    const { spawn } = require('child_process');
    const child = spawn(exe, TASKBAR_HELPER_ARGS, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    taskbarHelper = child;
    taskbarHelperBuf = '';
    let lastOver = false;
    try { child.stdout.setEncoding('utf8'); } catch { /* ignore */ }
    child.stdout.on('data', (chunk) => {
      taskbarHelperBuf += chunk;
      let idx;
      while ((idx = taskbarHelperBuf.indexOf('\n')) >= 0) {
        const line = taskbarHelperBuf.slice(0, idx).trim();
        taskbarHelperBuf = taskbarHelperBuf.slice(idx + 1);
        if (!line) continue;
        let msg = null;
        try { msg = JSON.parse(line); } catch { continue; }
        if (!msg || msg.ev !== 'state') continue;
        const wasOver = lastOver;
        lastOver = !!msg.over;
        const prevRect = taskbarHelperInfo && taskbarHelperInfo.rect;
        taskbarHelperInfo = {
          ready: true,
          over: !!msg.over,
          rect: Array.isArray(msg.rect) && msg.rect.length === 4
            ? { l: Number(msg.rect[0]) || 0, t: Number(msg.rect[1]) || 0, w: Number(msg.rect[2]) || 0, h: Number(msg.rect[3]) || 0 }
            : prevRect,
          hidden: Number(msg.hidden) || 0,
          at: Date.now(),
        };
        // 辅助进程刚检测到悬停就立刻弹面板，省掉主轮询的延迟（v5.84：主轮询 50ms，辅助进程空闲 32ms）
        if (lastOver && !wasOver) {
          try { onTaskbarButtonOver(); } catch { /* ignore */ }
        }
      }
    });
    const onGone = () => {
      if (taskbarHelper !== child) return;
      taskbarHelper = null;
      taskbarHelperInfo = { ready: false, over: false, rect: taskbarHelperInfo.rect || null, hidden: taskbarHelperInfo.hidden || 0, at: Date.now() };
      if (appQuitting) return;
      clearTimeout(taskbarHelperRestartTimer);
      taskbarHelperRestartTimer = setTimeout(() => {
        taskbarHelperRestartTimer = 0;
        startTaskbarHelper();
      }, 12000);
      if (taskbarHelperRestartTimer && typeof taskbarHelperRestartTimer.unref === 'function') taskbarHelperRestartTimer.unref();
    };
    child.on('exit', onGone);
    child.on('error', onGone);
  } catch {
    taskbarHelper = null;
  }
}

function stopTaskbarHelper() {
  clearTimeout(taskbarHelperRestartTimer);
  taskbarHelperRestartTimer = 0;
  const child = taskbarHelper;
  taskbarHelper = null;
  taskbarHelperInfo = { ready: false, over: false, rect: null, hidden: taskbarHelperInfo.hidden || 0, at: Date.now() };
  if (!child) return;
  try { if (child.stdin) { child.stdin.write('quit\n'); child.stdin.end(); } } catch { /* ignore */ }
  try { child.kill(); } catch { /* ignore */ }
}

/** 辅助进程上报的任务栏按钮矩形（物理像素）→ 主进程 DIP 坐标 */
function taskbarButtonDipRect() {
  if (devTaskbarOverride) return devTaskbarOverride.rect;
  const r = taskbarHelperInfo && taskbarHelperInfo.rect;
  if (!r || !(r.w > 2) || !(r.h > 2)) return null;
  try {
    const a = screen.screenToDipPoint({ x: r.l, y: r.t });
    const b = screen.screenToDipPoint({ x: r.l + r.w, y: r.t + r.h });
    return normalizeTrayBounds({ x: Math.round(a.x), y: Math.round(a.y), width: Math.round(b.x - a.x), height: Math.round(b.y - a.y) });
  } catch { return null; }
}

/** 当前是否悬停在任务栏 Fairy Music 按钮上（辅助进程已用 WindowFromPoint 排除全屏窗口遮挡任务栏的情况） */
function taskbarHoverState(cursor) {
  if (devTaskbarOverride) {
    const rect = devTaskbarOverride.rect;
    const over = !!(rect && devTaskbarOverride.visible !== false && pointInRect(cursor, rect, 2));
    return { rect, over };
  }
  const rect = taskbarButtonDipRect();
  const over = !!(rect && taskbarHelperInfo && taskbarHelperInfo.ready && taskbarHelperInfo.over);
  return { rect, over };
}

function onTaskbarButtonOver() {
  if (appQuitting || !trayHoverArmed) return;
  if (visibleMiniPanel()) return;
  const tkb = taskbarButtonDipRect();
  if (!tkb) return;
  trayHoverArmed = false;
  // 任务栏按钮悬停始终使用极简正方形面板（托盘图标悬停使用经典横向面板）
  showTrayPanel(false, { passive: true, anchor: { kind: 'taskbar', rect: tkb } });
}

/** 光标是否在锚点（托盘图标或任务栏按钮）上 */
function hoverAnchorOverNow(cursor) {
  const tb = trayIconBounds();
  if (tb && pointInRect(cursor, tb, 2)) return true;
  try { return !!taskbarHoverState(cursor).over; } catch { return false; }
}

/** 光标是否位于锚点正上方到面板之间的窄通道内（避免斜着移入面板时被误判离开） */
function inAnchorCorridor(cursor, anchor, panelBounds) {
  if (!anchor || !panelBounds) return false;
  const aCx = anchor.x + anchor.width / 2;
  const half = Math.max(18, anchor.width / 2 + 12);
  const top = Math.min(anchor.y, panelBounds.y) - 4;
  const bottom = Math.max(anchor.y + anchor.height, panelBounds.y + panelBounds.height) + 4;
  return cursor.x >= aCx - half && cursor.x <= aCx + half && cursor.y >= top && cursor.y <= bottom;
}

/** 主窗口获得焦点 / 最小化时收起悬停面板（悬停面板本身不抢焦点，不会触发这条路径） */
function hideHoverTrayPanel() {
  if (appQuitting || trayPanelPin || trayClassicPin) return;
  if (visibleMiniPanel()) hideAllMiniPanels();
}

/**
 * v5.81：托盘图标悬停监听（仅 Windows/Linux 需要；Electron 的 mouse-enter/mouse-leave 只在 macOS 生效）。
 * v5.84：每 50ms 读一次光标位置（原先 110ms），悬停在托盘图标或任务栏按钮上时以不抢焦点的方式弹出迷你播放器；
 * 光标离开锚点与面板后延迟约 300ms 收起，移入面板操作期间保持显示。
 */
function startTrayHoverWatch() {
  if (trayHoverTimer || process.platform === 'darwin') return;
  // v6.3：自适应定时器——面板显示期间与光标在按钮上时保持 TRAY_HOVER_POLL_MS 原间隔，
  // 其余空闲时间降到 250ms（即时弹窗由辅助进程 ev:'state' 边沿消息触发，250ms 仅为兜底），避免每秒 20 次空转。
  const scheduleNext = (delay) => {
    trayHoverTimer = setTimeout(tick, delay);
    if (trayHoverTimer && typeof trayHoverTimer.unref === 'function') trayHoverTimer.unref();
  };
  const tick = () => {
    if (appQuitting) return;
    let nextDelay = TRAY_HOVER_POLL_MS;
    try {
    const cursor = cursorScreenPoint();
    const tb = trayIconBounds();
    const overTray = !!tb && pointInRect(cursor, tb, 2);
    const tk = taskbarHoverState(cursor);
    const overTaskbar = !!tk.over && !!tk.rect;
    // v5.87：只按任务栏按钮是否悬停来上膛；托盘图标不再悬停弹窗，不影响从托盘图标直接移到任务栏按钮
    if (!overTaskbar) trayHoverArmed = true;
      const vis = visibleMiniPanel();
      if (!vis) {
        nextDelay = overTaskbar ? TRAY_HOVER_POLL_MS : 250;
        if (trayHoverArmed) {
          if (overTaskbar && tk.rect) {
            trayHoverArmed = false;
            // v5.87：悬停只为任务栏按钮弹方形迷你面板；托盘图标悬停不再弹窗，改为右键弹出经典托盘面板（从图标上方弹出）
            showTrayPanel(false, { passive: true, anchor: { kind: 'taskbar', rect: tk.rect } });
          }
        }
        return;
      }
    const panel = vis.panel;
    let pb = null;
    try { pb = panel.getBounds(); } catch { /* ignore */ }
    if (!pb) return;
    const overPanel = pointInRect(cursor, pb, 3);
    // 锚点候选：当前有效的托盘图标、当前有效的任务栏按钮、弹出时记录的锚点（面板滑到其他位置时兜底）
    const anchorRects = [];
    if (tb) anchorRects.push(tb);
    if (tk.rect) anchorRects.push(tk.rect);
    if (vis.anchor && vis.anchor.rect && vis.anchor.rect.width > 0) anchorRects.push(vis.anchor.rect);
    let inChannel = false;
    for (const a of anchorRects) {
      if (inAnchorCorridor(cursor, a, pb)) { inChannel = true; break; }
    }
    const keep = overTray || overTaskbar || overPanel || inChannel;
    if (keep) {
      clearTimeout(trayHoverHideTimer);
      trayHoverHideTimer = 0;
    } else if (!vis.pin && trayHoverArmed && !trayHoverHideTimer) {
      trayHoverHideTimer = setTimeout(() => {
        trayHoverHideTimer = 0;
        const cur = visibleMiniPanel();
        if (appQuitting || !cur || cur.pin) return;
        const c2 = cursorScreenPoint();
        let b2 = null;
        try { b2 = cur.panel.getBounds(); } catch { /* ignore */ }
        if (!b2 || pointInRect(c2, b2, 3) || hoverAnchorOverNow(c2)) return;
        hideAllMiniPanels();
      }, TRAY_HOVER_HIDE_DELAY);
      if (trayHoverHideTimer && typeof trayHoverHideTimer.unref === 'function') trayHoverHideTimer.unref();
      }
    } catch { /* ignore */ } finally {
      if (!appQuitting) scheduleNext(nextDelay);
    }
  };
  scheduleNext(TRAY_HOVER_POLL_MS);
}
function stopTrayHoverWatch() {
  clearTimeout(trayHoverTimer);
  clearInterval(trayHoverTimer);
  trayHoverTimer = 0;
  clearTimeout(trayHoverHideTimer);
  trayHoverHideTimer = 0;
}

function createTray() {
  if (tray) return;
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
  tray = new Tray(img);
  try { tray.setToolTip('Fairy Music'); } catch { /* ignore */ }
  tray.on('click', () => { hideAllMiniPanels(); showMainWindow(); });
  tray.on('double-click', () => { hideAllMiniPanels(); showMainWindow(); });
  tray.on('right-click', () => handleTrayRightClick());
  startTrayHoverWatch();
  startTaskbarHelper();
  applyTrayMenu();
  // v5.84：提前把悬停面板创建好并加载完成，第一次悬停也能秒开
  // v5.91：不再在启动时常驻第二个渲染进程 —— 主窗口聚焦 15 秒后释放任务栏面板，切到后台时自动预热；
  // 托盘经典面板改为右键首次使用时创建、隐藏 30 秒后释放。两者合计启动与前台可省约 220MB。
  clearTimeout(trayPanelWarmTimer);
  trayPanelWarmTimer = 0;
  scheduleTrayPanelIdleDispose();
  if (trayPanelWarmTimer && typeof trayPanelWarmTimer.unref === 'function') trayPanelWarmTimer.unref();
}

function maybeShowTrayHint() {
  if (!tray || !store || appQuitting) return;
  try {
    const s = store.get('settings');
    if (s.trayHintShown) return;
    s.trayHintShown = true;
    store.set('settings', s);
    if (typeof tray.displayBalloon === 'function') {
      tray.displayBalloon({
        iconType: 'info',
        title: 'Fairy Music 仍在后台运行',
        content: '音乐与下载会继续。右键托盘图标打开迷你播放器，可直接切歌、暂停与退出软件；左键打开主界面。',
      });
    }
  } catch { /* 部分 Windows 版本禁用气泡提示，忽略即可 */ }
}

/** 显示并唤醒主窗口（托盘左键 / 托盘「显示主界面」/ 托盘平台入口 / 第二实例） */
function showMainWindow() {
  if (!win || win.isDestroyed()) return;
  // v5.72：首次启动渲染尚未完成时不允许提前显示，等 revealMainIfReady 统一显示，避免闪出半成品
  if (!mainWindowRevealed) return;
  trayPanelBlurHideAt = 0;
  trayClassicBlurHideAt = 0;
  widgetDismissed = false;
  // v5.81：不再在唤醒主界面时隐藏桌面悬浮小组件 —— 悬浮组件与桌面歌词都独立于主窗口，保持共存
  hideAllMiniPanels();
  try { if (win.isMinimized()) win.restore(); } catch { /* ignore */ }
  try {
    if (!win.isVisible()) win.show();
    win.show();
    win.focus();
  } catch { /* ignore */ }
  exitBackground('show');
  if (widgetEnabled() && !widgetDismissed) showWidget();
  refreshTrayMenu();
}

/** 隐藏主窗口到系统托盘：桌面歌词、音乐播放与下载都继续运行 */
function hideMainToTray() {
  if (!win || win.isDestroyed() || appQuitting) return;
  if (!inBackground) enterBackground('tray');
  try { win.hide(); } catch { /* ignore */ }
  // v5.91：收进托盘 / 最小化到后台时确保悬停面板已经预热，随后悬停任务栏按钮可立即弹出
  // 经典托盘面板不再提前创建，右键托盘时按需创建
  cancelTrayPanelIdleDispose();
  try { ensureTrayPanel(); } catch { /* ignore */ }
  maybeShowTrayHint();
  refreshTrayMenu();
}

/** 本应用所有进程 PID（主进程 / 渲染进程 / GPU / 音频助手等），用于后台回收工作集 */
function appPids() {
  const set = new Set([process.pid]);
  try {
    for (const m of app.getAppMetrics()) {
      if (m && Number.isInteger(m.pid)) set.add(m.pid);
    }
  } catch { /* ignore */ }
  try { if (win && !win.isDestroyed()) set.add(win.webContents.getOSProcessId()); } catch { /* ignore */ }
  try { if (lyricWin && !lyricWin.isDestroyed()) set.add(lyricWin.webContents.getOSProcessId()); } catch { /* ignore */ }
  try { if (trayPanel && !trayPanel.isDestroyed()) set.add(trayPanel.webContents.getOSProcessId()); } catch { /* ignore */ }
  try { if (trayClassic && !trayClassic.isDestroyed()) set.add(trayClassic.webContents.getOSProcessId()); } catch { /* ignore */ }
  try { if (widgetWin && !widgetWin.isDestroyed()) set.add(widgetWin.webContents.getOSProcessId()); } catch { /* ignore */ }
  try {
    if (audioHost && audioHost.proc && Number.isInteger(audioHost.proc.pid)) set.add(audioHost.proc.pid);
  } catch { /* ignore */ }
  return Array.from(set).filter((n) => Number.isInteger(n) && n > 0);
}

/**
 * v5.25：Windows 下调用 psapi!EmptyWorkingSet 回收本应用各进程的工作集。
 * 渲染层已先清空长列表 DOM、搜索缓存并触发 GC；这里再把暂时不用的物理页交还系统，
 * 任务管理器里的内存占用会立即下降，恢复窗口时按需换回，不影响正在播放的音频。
 */
let trimScriptPath = '';

/**
 * 把回收脚本落成一个临时 .ps1，用 -File 方式执行。
 * v5.37 修复：原先用 -Command 内联传一长串带引号的脚本，Windows PowerShell 5.1 解析引号出错后
 * 直接静默退出（Add-Type 不生效），导致后台/注音后的工作集回收实际从未生效；-File 不受引号转义影响。
 */
function ensureTrimScript() {
  if (trimScriptPath) return trimScriptPath;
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
  trimScriptPath = p;
  return p;
}

function trimWorkingSets(onlyPids) {
  if (process.platform !== 'win32') return;
  const pids = Array.isArray(onlyPids) && onlyPids.length
    ? onlyPids.filter((n) => Number.isInteger(n) && n > 0)
    : appPids();
  if (!pids.length) return;
  try {
    const script = ensureTrimScript();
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
}

function applyBackgroundThrottle() {
  applyMainWindowThrottle();
}

function scheduleBackgroundTrim(lowMemory) {
  clearTimeout(bgTrimTimer);
  clearTimeout(bgTrimTimer2);
  bgTrimTimer = 0;
  bgTrimTimer2 = 0;
  if (!lowMemory || togetherActive) return;
  try { if (accounts && typeof accounts.trimPlaylistCache === 'function') accounts.trimPlaylistCache(trayKeepSettings()); } catch { /* ignore */ }
  bgTrimTimer = setTimeout(() => { if (inBackground && !togetherActive) trimWorkingSets(); }, 1400);
  bgTrimTimer2 = setTimeout(() => { if (inBackground && !togetherActive) trimWorkingSets(); }, 4200);
}

/** 进入后台（收进托盘 / 最小化）：开启后台节流并通知渲染层进入低内存模式 */
function enterBackground(reason) {
  if (inBackground) return;
  inBackground = true;
  const why = reason || 'background';
  bgReason = why;
  widgetDismissed = false;
  const s = (store && store.get('settings')) || {};
  // 一起听进行中时保留界面与定时器：房主/听众在托盘里也要稳定广播状态与维持音频连接
  const lowMemory = s.backgroundLowMemory !== false && !togetherActive;
  // 只有收进托盘（窗口完全隐藏）才整页 display:none；最小化到任务栏时保留窗口缩略图，仅暂停动画 / 玻璃并清理缓存
  const hidden = why === 'tray';
  applyBackgroundThrottle();
  sendToWin('bg:change', {
    active: true,
    reason: why,
    lowMemory,
    hidden,
    keepPlatforms: trayKeepSettings(),
    hasDesktopLyric: !!(lyricWin && !lyricWin.isDestroyed() && lyricWin.isVisible()),
  });
  scheduleBackgroundTrim(lowMemory);
  try { if (streamServer && typeof streamServer.trimImageCaches === 'function') streamServer.trimImageCaches(!!lowMemory); } catch { /* ignore */ }
  try { if (governor) governor.setBackground(!togetherActive); } catch { /* ignore */ }
  // v5.39：开启桌面悬浮小组件插件后，软件退到后台托盘时在桌面上悬浮播放控制条
  if (widgetEnabled() && !widgetDismissed) {
    if (why === 'tray') setTimeout(() => { if (inBackground && !widgetDismissed) showWidget(); }, 160);
    else showWidget();
  }
  refreshTrayMenu();
}

/** 退出后台：恢复渲染节流并通知渲染层重建界面与液态玻璃 */
function exitBackground(reason) {
  if (!inBackground) return;
  inBackground = false;
  bgReason = '';
  // v5.59：桌面悬浮小组件不再绑定后台状态，回到主界面时保持显示
  if (widgetEnabled() && !widgetDismissed) showWidget();
  clearTimeout(bgTrimTimer);
  clearTimeout(bgTrimTimer2);
  bgTrimTimer = 0;
  bgTrimTimer2 = 0;
  applyBackgroundThrottle();
  try { if (governor) governor.setBackground(false); } catch { /* ignore */ }
  sendToWin('bg:change', { active: false, reason: reason || 'show' });
  refreshTrayMenu();
}

function quitApp() {
  appQuitting = true;
  clearTimeout(trayPanelParkDisposeTimer);
  clearTimeout(gpuCleanClearTimer);
  clearTimeout(trayMenuTimer);
  clearTimeout(bgTrimTimer);
  clearTimeout(bgTrimTimer2);
  trayMenuTimer = 0;
  bgTrimTimer = 0;
  bgTrimTimer2 = 0;
  clearTimeout(governorTrimTimer);
  governorTrimTimer = 0;
  try { if (governor) governor.stop(); } catch { /* ignore */ }
  clearTimeout(trayPanelWarmTimer);
  trayPanelWarmTimer = 0;
  try { stopTrayHoverWatch(); } catch { /* ignore */ }
  try { stopTaskbarHelper(); } catch { /* ignore */ }
  clearTimeout(lyricDisposeTimer);
  lyricDisposeTimer = 0;
  try { hideAllMiniPanels(); } catch { /* ignore */ }
  try { if (trayPanel && !trayPanel.isDestroyed()) trayPanel.destroy(); } catch { /* ignore */ }
  trayPanel = null;
  try { if (trayClassic && !trayClassic.isDestroyed()) trayClassic.destroy(); } catch { /* ignore */ }
  trayClassic = null;
  try { if (widgetWin && !widgetWin.isDestroyed()) widgetWin.destroy(); } catch { /* ignore */ }
  widgetWin = null;
  try { if (win && !win.isDestroyed()) win.close(); } catch { /* ignore */ }
  app.quit();
}

/** 该平台当前选择的播放音质档位：'auto' 或具体档位 id */
function qualityFor(platform) {
  const s = store && store.get('settings');
  const map = (s && s.quality) || {};
  return map[platform] || 'auto';
}

/** 该平台当前账号的会员等级，供平台适配器判断可用音质上限（网易云：VIP 最高高清臻音，SVIP 可到超清母带 / 沉浸声） */
function accountTier(platform) {
  const st = (accounts && accounts.status()) || {};
  const a = st[platform] || {};
  return { vip: !!a.vip, svip: !!a.svip };
}

/** 下载音质：'same' 跟随播放档位，否则为固定档位 id */
function downloadQualityFor(platform) {
  const s = store && store.get('settings');
  const dq = ((s && s.downloadQuality) || {})[platform];
  return dq && dq !== 'same' ? dq : qualityFor(platform);
}

/** 独占播放助手路径：开发态在 tools/audio-host/bin，打包后在 resources/audio（兼容旧版 resources/bin） */
function resolveHelperPath() {
  const base = process.resourcesPath || '';
  const packaged = [path.join(base, 'audio', 'SonaAudio.exe'), path.join(base, 'bin', 'SonaAudio.exe')].find((p) => fs.existsSync(p)) || '';
  const dev = path.join(__dirname, '..', 'tools', 'audio-host', 'bin', 'SonaAudio.exe');
  if (app.isPackaged && packaged) return packaged;
  return dev;
}

/** Windows 11 22H2（build 22621）起支持 DWM 亚克力背景材质 */
function detectWindowGlass() {
  if (process.platform !== 'win32') return false;
  const build = Number(String(os.release()).split('.')[2] || 0);
  return build >= 22621;
}

function setupPermissions() {
  const ses = session.defaultSession;
  const allowed = new Set(['media', 'speaker-selection', 'audioCapture', 'clipboard-sanitized-write', 'local-fonts']);
  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(allowed.has(permission));
  });
  ses.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));
}

async function bootstrap() {
  Menu.setApplicationMenu(null);
  coversDir = path.join(app.getPath('userData'), 'covers');
  store = new Store(path.join(app.getPath('userData'), 'sona-db.json'));

  const settings = store.get('settings');
  if (!settings.downloadDir) {
    settings.downloadDir = path.join(app.getPath('music'), 'FairyMusic');
    store.set('settings', settings);
  }
  // v5.72：首帧主题（preload 同步读取）与首屏渲染完成信号
  bootThemeCache = computeBootTheme();
  ipcMain.on('boot:theme', (e) => { e.returnValue = bootThemeCache || computeBootTheme(); });
  ipcMain.on('app:ready', () => { mainRendererReady = true; rendererReadyAt = Date.now(); revealMainIfReady(); });

  /* v5.61：智能资源调度器（CPU 并发配额 + 内存压力回收） */
  governor = new ResourceGovernor({
    getMetrics: () => app.getAppMetrics(),
    cores: BOOT_CORES,
    enabled: settings.smartResource !== false,
    boot: { v8Pool: BOOT_V8_POOL, uvPool: BOOT_UV_POOL, raster: BOOT_RASTER_THREADS },
  });
  governor.on('state', (st) => {
    sendToWin('resource:state', st);
    try { if (localLib && localLib.kickMatch) localLib.kickMatch(); } catch { /* ignore */ }
  });
  governor.on('pressure', (p) => {
    sendToWin('resource:pressure', p);
    try { if (accounts && accounts.trimMemoryCaches) accounts.trimMemoryCaches(p.level || 2); } catch { /* ignore */ }
    try { if (localLib && localLib.trimCaches) localLib.trimCaches(); } catch { /* ignore */ }
    if (p.trim) {
      clearTimeout(governorTrimTimer);
      governorTrimTimer = setTimeout(() => {
        governorTrimTimer = 0;
        try { if (!appQuitting && governor && governor.enabled && governor.level >= 2) trimWorkingSets(); } catch { /* ignore */ }
      }, 900);
    }
  });

  streamServer = new StreamServer();
  // v5.71：一键更新（不再使用热补丁覆盖层；启动时清理旧 hotpatch 目录）
  updater = new Updater({
    store,
    userData: app.getPath('userData'),
    appVersion: app.getVersion(),
    resourcesPath: process.resourcesPath,
    isPackaged: app.isPackaged,
    onWillRestart: () => quitApp(),
    onState: (info) => {
      try { if (win && !win.isDestroyed()) win.webContents.send('update:state', info); } catch { /* ignore */ }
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
  streamServer.setRenderer({
    overlayDir: updater.overlayDir(),
    bundledDir: path.join(__dirname, '..', 'renderer'),
  });
  streamServer.setDirs({ coverDir: coversDir, audioDir: settings.downloadDir });
  await streamServer.start();

  audioHost = new AudioHost(resolveHelperPath());
  // 独占 pos 高频推送节流：窗口可见合并到 25fps（40ms）；隐藏时保留 2Hz（500ms）心跳，
  // 保证听歌时长统计（statsTick 按时间差累计）与桌面歌词切句继续推进；非 pos 事件立即直发并丢弃过期 pending pos。
  audioPosThrottle = createThrottledSender({
    intervalMs: () => (isWinShown() ? 40 : 500),
    canSend: () => !!(win && !win.isDestroyed()),
    send: (ev) => { try { win.webContents.send('audio:host-event', ev); } catch { /* ignore */ } },
  });
  audioHost.on('event', (ev) => {
    if (!ev || typeof ev !== 'object') return;
    if (ev.event === 'pos') {
      if (audioPosThrottle) audioPosThrottle.push(ev);
      else if (win && !win.isDestroyed()) { try { win.webContents.send('audio:host-event', ev); } catch { /* ignore */ } }
      return;
    }
    if (audioPosThrottle) audioPosThrottle.cancel();
    if (win && !win.isDestroyed()) { try { win.webContents.send('audio:host-event', ev); } catch { /* ignore */ } }
  });

  accounts = new Accounts(store, (statuses) => {
    sendToWin('accounts:update', statuses);
    refreshTrayMenu();
  }, { governor });
  try { nativeTheme.on('updated', () => { refreshTrayMenu(); }); } catch { /* ignore */ }

  downloader = new DownloadManager({
    store,
    coversDir,
    resolveStream: async (song, opts = {}) => {
      const p = providers[song.platform];
      if (!p) throw new Error('不支持的平台');
      const wantTier = opts && typeof opts.quality === 'string' && opts.quality && opts.quality !== 'same' ? opts.quality : '';
      const quality = wantTier && wantTier !== 'auto' ? wantTier : downloadQualityFor(song.platform) || 'auto';
      const format = String((opts && opts.format) || '').trim().toLowerCase();
      // v5.32：下载格式补丁 —— 音质与格式不匹配（不在该档位允许的封装列表里）直接拒绝
      if (format && quality !== 'auto' && quality !== 'same' && !formatPatch.isCompatible(song.platform, quality, format)) {
        throw new Error(`所选格式 ${formatPatch.formatLabel(format)} 与音质档位不匹配，已取消下载`);
      }
      const r = await p.resolveUrl(song, {
        quality,
        format: format || undefined,
        cookie: accounts.getCookie(song.platform),
        ...accountTier(song.platform),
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
      if (!downloadsThrottle) {
        downloadsThrottle = createThrottledSender({
          intervalMs: 180,
          canSend: isWinShown,
          send: (list) => { try { win.webContents.send('downloads:update', list); } catch { /* ignore */ } },
        });
      }
      downloadsThrottle.push(tasks); // 不可见时只留最新一份，恢复可见 flush 补达
    },
  });

  // v5.32：插件模块（内置插件同步到用户插件目录）
  plugins = new PluginManager({
    store,
    userData: app.getPath('userData'),
    builtinDir: path.join(__dirname, '..', 'plugins'),
  });
  plugins.syncBuiltin();

  // v5.38：本地音乐曲库（扫描文件夹 / 读取标签 / 自动匹配封面歌词）
  localLib = new LocalLibrary({
    userData: app.getPath('userData'),
    coversDir,
    governor,
    onChange: (type, payload) => {
      if (!localProgressThrottle) {
        localProgressThrottle = createThrottledSender({
          intervalMs: 150,
          canSend: isWinShown,
          send: (p) => { try { win.webContents.send('local:progress', p); } catch { /* ignore */ } },
        });
      }
      if (type === 'progress') localProgressThrottle.push(payload);
      else {
        localProgressThrottle.cancel(); // 终态结构更新立即发送，丢弃过期进度
        sendToWin(`local:${type === 'done' ? 'done' : 'update'}`, payload);
      }
    },
  });

  setupPermissions();
  registerIpc();
  createWindow();
  try { if (governor) governor.start(); } catch { /* ignore */ }
  createTray();
  downloader.kick();
  registerDesktopShortcut();
  setupDevHooks();
}

/** 仅开发环境：供自动化测试通过主进程调试端口检查 / 模拟托盘操作，打包版不会暴露 */
function setupDevHooks() {
  if (app.isPackaged) return;
  const describePanel = () => ({
    exists: !!(trayPanel && !trayPanel.isDestroyed()),
    visible: !!(trayPanel && !trayPanel.isDestroyed() && trayPanelRevealed),
    parked: !!(trayPanel && !trayPanel.isDestroyed() && trayPanel.isVisible() && !trayPanelRevealed),
    focused: !!(trayPanel && !trayPanel.isDestroyed() && trayPanel.isFocused()),
    bounds: trayPanel && !trayPanel.isDestroyed() ? trayPanel.getBounds() : null,
    trayBounds: (() => { try { return tray ? tray.getBounds() : null; } catch { return null; } })(),
    pinned: trayPanelPin,
    state: buildTrayPanelState(),
  });
  const describeClassic = () => ({
    exists: !!(trayClassic && !trayClassic.isDestroyed()),
    visible: !!(trayClassic && !trayClassic.isDestroyed() && trayClassic.isVisible()),
    focused: !!(trayClassic && !trayClassic.isDestroyed() && trayClassic.isFocused()),
    bounds: trayClassic && !trayClassic.isDestroyed() ? trayClassic.getBounds() : null,
    trayBounds: (() => { try { return tray ? tray.getBounds() : null; } catch { return null; } })(),
    pinned: trayClassicPin,
    state: buildTrayPanelState(),
  });
  global.__sonaDev = {
    hideToTray: () => hideMainToTray(),
    showMainWindow: () => showMainWindow(),
    minimizeWindow: () => { try { win?.minimize(); } catch { /* ignore */ } },
    closeWindow: () => { try { win?.close(); } catch { /* ignore */ } },
    windows: () => BrowserWindow.getAllWindows().map((w) => ({ id: w.id, visible: w.isVisible(), minimized: w.isMinimized(), title: w.getTitle(), bounds: w.getBounds(), url: (() => { try { return w.webContents.getURL(); } catch { return ''; } })() })),
    trayPanel: describePanel,
    classicPanel: describeClassic,
    trayIconBounds: () => trayIconBounds(),
    setTrayIconRect: (r) => { devTrayIconOverride = r && r.width > 0 ? r : null; return devTrayIconOverride; },
    setTaskbarHover: (r, visible) => {
      devTaskbarOverride = r && r.width > 0
        ? { rect: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }, visible: visible !== false }
        : null;
      return devTaskbarOverride;
    },
    taskbarInfo: () => ({
      helper: !!taskbarHelper,
      helperPath: taskbarHelperPath(),
      helperExists: fs.existsSync(taskbarHelperPath()),
      info: taskbarHelperInfo,
      dip: taskbarButtonDipRect(),
      override: devTaskbarOverride,
      anchor: trayPanelAnchor,
      classicAnchor: trayClassicAnchor,
    }),
    setCursorPoint: (p) => { devCursorPoint = p && Number.isFinite(Number(p.x)) ? { x: Math.round(Number(p.x)), y: Math.round(Number(p.y)) } : null; return devCursorPoint; },
    showTrayPanel: (pin) => { showTrayPanel(pin !== false); return describePanel(); },
    showTrayPanelPassive: () => { showTrayPanel(false, { passive: true }); return describePanel(); },
    hideTrayPanel: () => { hideAllMiniPanels(); return describePanel(); },
    trayRightClick: () => { handleTrayRightClick(); return describeClassic(); },
    trayClick: () => { try { if (tray) tray.emit('click'); } catch { /* ignore */ } return { mainVisible: !!(win && !win.isDestroyed() && win.isVisible()), classic: describeClassic() }; },
    showClassicTray: (pin) => { showClassicTrayPanel(pin !== false); return describeClassic(); },
    showClassicTrayPassive: () => { showClassicTrayPanel(false, { passive: true }); return describeClassic(); },
    hideClassicTray: () => { hideClassicTray(); return describeClassic(); },
    panelKey: (key) => { try { const p = (visibleMiniPanel() || {}).panel || trayPanel; if (p && !p.isDestroyed()) p.webContents.sendInputEvent({ type: 'keyDown', keyCode: String(key) }); return true; } catch { return false; } },
    focusMainRaw: () => { try { if (win && !win.isDestroyed()) { win.show(); win.focus(); return true; } } catch { /* ignore */ } return false; },
    raise: () => { try { win.setAlwaysOnTop(true); win.show(); win.focus(); return true; } catch (err) { return String(err && err.message); } },
    unraise: () => { try { win.setAlwaysOnTop(false); return true; } catch (err) { return String(err && err.message); } },
    state: () => ({
      inBackground,
      bgReason,
      shown: isWinShown(),
      visible: !!(win && !win.isDestroyed() && win.isVisible()),
      minimized: !!(win && !win.isDestroyed() && win.isMinimized()),
      throttling: (() => {
        try { return win.webContents.getBackgroundThrottling ? win.webContents.getBackgroundThrottling() : null; } catch { return null; }
      })(),
      tray: !!tray,
      trayTooltip: (() => { try { return tray ? tray.getToolTip() : ''; } catch { return ''; } })(),
      pids: appPids(),
      playback: { ...trayPlayback },
      trayPanel: describePanel(),
      trayClassic: describeClassic(),
      settings: {
        closeToTray: store.get('settings').closeToTray,
        minimizeToTray: store.get('settings').minimizeToTray,
        backgroundLowMemory: store.get('settings').backgroundLowMemory,
        platformBackground: trayKeepSettings(),
        desktopLyric: !!store.get('settings').desktopLyric,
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
}

/* ------------------------------------------------------------------ 桌面歌词窗口 */
const DL_SIZES = ['sm', 'md', 'lg'];
/** 桌面歌词解锁快捷键候选：优先 Ctrl+Alt+L；被其他软件占用时自动降级，并把实际生效的组合显示到界面上 */
const DL_ACCELS = ['CommandOrControl+Alt+L', 'CommandOrControl+Alt+Shift+L', 'Alt+Shift+L'];
let lyricUnlockAccel = DL_ACCELS[0];
let lyricHot = false; // 指针是否正悬停在歌词文字或控制条上（仅未锁定时可能为 true）
let lyricDragging = false;
const DL_SCALE_MIN = 0.5;
const DL_SCALE_MAX = 1.4;
const DL_OPACITY_MIN = 0.2;

function registerDesktopShortcut() {
  lyricUnlockAccel = '';
  for (const acc of DL_ACCELS) {
    try {
      const okReg = globalShortcut.register(acc, () => {
        if (lyricWin && !lyricWin.isDestroyed() && lyricWin.isVisible()) toggleLyricLock();
      });
      if (okReg) { lyricUnlockAccel = acc; break; }
    } catch { /* 该组合注册失败，试下一个 */ }
  }
  if (!lyricUnlockAccel) lyricUnlockAccel = DL_ACCELS[0];
}

/** 桌面歌词字号比例（v5.15：50%–140%，基准 44px；旧版三档 size 作兜底换算） */
function clampDlScale(v) {
  const n = Math.round(Number(v) * 100) / 100;
  if (!Number.isFinite(n)) return 1;
  return Math.max(DL_SCALE_MIN, Math.min(DL_SCALE_MAX, n));
}
function dlScale(s) {
  const raw = s && s.desktopLyricScale;
  if (raw !== undefined && raw !== null && raw !== '' && Number.isFinite(Number(raw))) return clampDlScale(raw);
  const legacy = { sm: 0.78, md: 1, lg: 1.27 };
  return (s && legacy[s.desktopLyricSize]) || 1;
}
function clampDlOpacity(v) {
  const n = Math.round(Number(v) * 100) / 100;
  if (!Number.isFinite(n)) return 1;
  return Math.max(DL_OPACITY_MIN, Math.min(1, n));
}

/** v5.80：桌面歌词落点 —— 屏幕中间 / 顶部中间 / 底部中间 / 自由拖动 */
const DL_PLACEMENTS = ['center', 'top', 'bottom', 'custom'];
function dlPlacement(s) {
  const p = s && s.desktopLyricPlacement;
  if (p === 'center' || p === 'top' || p === 'bottom') return p;
  if (p === 'custom' && s && s.desktopLyricPos) return 'custom';
  return s && s.desktopLyricPos ? 'custom' : 'bottom';
}

/** 预设落点（动态贴合模式：窗口按文字大小伸缩，但锚点永远固定在预设位置） */
function presetLyricBounds(place, w, h, area) {
  const ax = area.x;
  const ay = area.y;
  const aw = area.width;
  const ah = area.height;
  const cx = Math.round(ax + (aw - w) / 2);
  if (place === 'top') return { x: cx, y: Math.round(ay + 24), width: w, height: h };
  if (place === 'center') return { x: cx, y: Math.round(ay + (ah - h) / 2), width: w, height: h };
  return { x: cx, y: Math.round(ay + ah - h - 72), width: w, height: h };
}

/** 固定位置模式：窗口使用一块稳定的透明画布，歌词长短变化时窗口完全不动 */
function fixedCanvasSize(area) {
  const w = Math.max(360, Math.min(1600, Math.round(area.width * 0.92)));
  const h = Math.max(240, Math.min(440, Math.round(area.height * 0.42)));
  return { w, h };
}
function fixedLyricBounds(s, area) {
  const { w, h } = fixedCanvasSize(area);
  let place = dlPlacement(s);
  const pos = s && s.desktopLyricPos;
  if (place === 'custom' && pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
    return { x: Math.round(pos.x), y: Math.round(pos.y), width: w, height: h };
  }
  if (place === 'custom') place = 'bottom';
  const cx = Math.round(area.x + (area.width - w) / 2);
  if (place === 'top') return { x: cx, y: Math.round(area.y + 14), width: w, height: h };
  if (place === 'center') return { x: cx, y: Math.round(area.y + (area.height - h) / 2), width: w, height: h };
  return { x: cx, y: Math.round(area.y + area.height - h - 14), width: w, height: h };
}

/** 渲染层辅助状态：锁定 / 字号 / 透明度 / 字体 / 文字颜色 / 当前可用的解锁快捷键 / 落点与固定模式 */
function dlAux() {
  const s = store.get('settings');
  return {
    locked: lyricLocked,
    scale: dlScale(s),
    opacity: clampDlOpacity(s.desktopLyricOpacity),
    font: s.desktopLyricFont || '',
    // v5.53：全局字体；桌面歌词未单独指定字体时跟随它
    globalFont: String(s.uiFont || '').replace(/[\r\n]/g, '').trim().slice(0, 80),
    colorMode: s.desktopLyricColorMode === 'custom' ? 'custom' : 'cover',
    color: /^#[0-9a-fA-F]{6}$/.test(String(s.desktopLyricColor || '')) ? s.desktopLyricColor : '#ffffff',
    lines: s.desktopLyricLines === 'one' ? 'one' : 'three',
    accel: lyricUnlockAccel,
    placement: dlPlacement(s),
    fixed: !!s.desktopLyricFixed,
  };
}

/** 所有显示器工作区拼成的外接矩形（多屏拖动时用） */
function unionWorkArea() {
  const ds = screen.getAllDisplays().map((d) => d.workArea);
  const x1 = Math.min(...ds.map((d) => d.x));
  const y1 = Math.min(...ds.map((d) => d.y));
  const x2 = Math.max(...ds.map((d) => d.x + d.width));
  const y2 = Math.max(...ds.map((d) => d.y + d.height));
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

/** 桌面歌词窗口是 resizable:false 的透明窗，Windows 上要先临时放开再 setBounds 才能可靠改尺寸 */
function setLyricBounds(b) {
  if (!lyricWin || lyricWin.isDestroyed()) return;
  let changed = false;
  try {
    lyricWin.setResizable(true);
    changed = true;
  } catch { /* ignore */ }
  try { lyricWin.setBounds(b); } catch { /* ignore */ }
  if (changed) {
    try { lyricWin.setResizable(false); } catch { /* ignore */ }
  }
}

function saveDesktopPos() {
  if (!lyricWin || lyricWin.isDestroyed() || !store) return;
  clearTimeout(dlSaveTimer);
  dlSaveTimer = setTimeout(() => {
    try {
      if (!lyricWin || lyricWin.isDestroyed()) return;
      const s = store.get('settings');
      // 预设落点（中间 / 顶部 / 底部）下，贴合尺寸引起的窗口移动不写入自由坐标
      if (dlPlacement(s) !== 'custom') return;
      const [x, y] = lyricWin.getPosition();
      s.desktopLyricPos = { x, y };
      store.set('settings', s);
    } catch { /* ignore */ }
  }, 400);
}

/** 按当前设置重新摆放桌面歌词窗口（切换落点 / 固定模式 / 开关桌面歌词时调用） */
function relayoutLyricForSettings() {
  if (!lyricWin || lyricWin.isDestroyed()) return null;
  const s = store.get('settings');
  const area = screen.getPrimaryDisplay().workArea;
  if (s.desktopLyricFixed) {
    const b = fixedLyricBounds(s, area);
    setLyricBounds(b);
    return b;
  }
  const place = dlPlacement(s);
  const cur = lyricWin.getBounds();
  if (place === 'custom') {
    const pos = s.desktopLyricPos;
    if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
      const u = unionWorkArea();
      const x = Math.round(Math.min(Math.max(pos.x, u.x - cur.width + 120), u.x + u.width - 120));
      const y = Math.round(Math.min(Math.max(pos.y, u.y - 40), u.y + u.height - 60));
      const b = { x, y, width: cur.width, height: cur.height };
      setLyricBounds(b);
      return b;
    }
    return cur;
  }
  const b = presetLyricBounds(place, cur.width, cur.height, area);
  setLyricBounds(b);
  return b;
}

function pushLyricAux() {
  if (isLyricWinShown()) {
    try { lyricWin.webContents.send('desktop:aux', dlAux()); } catch { /* ignore */ }
  }
  if (win && !win.isDestroyed()) {
    try { win.webContents.send('desktop:aux', dlAux()); } catch { /* ignore */ }
  }
}

/**
 * 指针是否悬停在歌词文字 / 控制条上。
 * 桌面歌词窗口默认整窗鼠标穿透（forward:true 仍能把鼠标移动转发给渲染层做命中判断）；
 * 只有指针落在歌词文字（或悬停后出现的控制条）上时才临时放开，窗口其余像素与普通透明窗口无异，点不到也挡不住桌面。
 */
function refreshLyricIgnore() {
  if (!lyricWin || lyricWin.isDestroyed()) return;
  // 锁定时整窗穿透，只有指针落在歌词旁的解锁小按钮上才临时放行点击
  const pass = lyricLocked ? !lyricUnlockHot : !lyricHot;
  try { lyricWin.setIgnoreMouseEvents(pass, { forward: true }); } catch { /* ignore */ }
}

function setLyricHot(hot) {
  if (!lyricWin || lyricWin.isDestroyed()) return;
  hot = !!hot && !lyricLocked;
  if (hot === lyricHot) return;
  lyricHot = hot;
  refreshLyricIgnore();
}

/** v5.15：锁定后歌词旁的小解锁按钮命中状态（仅此区域临时接收鼠标，其余仍穿透） */
function setLyricUnlockHot(hot) {
  if (!lyricWin || lyricWin.isDestroyed()) return;
  hot = !!hot && lyricLocked;
  if (hot === lyricUnlockHot) return;
  lyricUnlockHot = hot;
  refreshLyricIgnore();
}

function applyLyricLock() {
  if (!lyricWin || lyricWin.isDestroyed()) return;
  if (lyricLocked) lyricHot = false;
  else lyricUnlockHot = false;
  refreshLyricIgnore();
  pushLyricAux();
}

function toggleLyricLock(force) {
  lyricLocked = typeof force === 'boolean' ? force : !lyricLocked;
  const s = store.get('settings');
  s.desktopLyricLock = lyricLocked;
  store.set('settings', s);
  applyLyricLock();
  return lyricLocked;
}

/** v5.15：桌面歌词字号连续调节（每次 ±4%，与歌词界面步进一致） */
function stepLyricScale(dir) {
  const s = store.get('settings');
  const cur = dlScale(s);
  const next = clampDlScale(cur + (dir > 0 ? 0.04 : -0.04));
  s.desktopLyricScale = next;
  store.set('settings', s);
  pushLyricAux();
  return next;
}

function createLyricWindow(show = true) {
  if (lyricWin && !lyricWin.isDestroyed()) {
    clearTimeout(lyricDisposeTimer);
    lyricDisposeTimer = 0;
    if (show) {
      setWinPaused(lyricWin, false, { throttle: false });
      lyricWin.showInactive();
      if (lastDlPayload) { try { lyricWin.webContents.send('desktop:update', lastDlPayload); } catch { /* ignore */ } }
      raiseWidgetAboveLyric();
    }
    return lyricWin;
  }
  clearTimeout(lyricDisposeTimer);
  lyricDisposeTimer = 0;
  const s = store.get('settings');
  const area = screen.getPrimaryDisplay().workArea;
  // 初始只给一个小窗，加载完成后渲染层会按歌词文字的实际尺寸发 dl:fit 精确贴合；
  // 固定位置模式直接使用稳定的透明画布，后续歌词长短变化不再改窗口尺寸与坐标。
  let init;
  if (s.desktopLyricFixed) {
    init = fixedLyricBounds(s, area);
  } else {
    const w = 320;
    const h = 110;
    const place = dlPlacement(s);
    const pos = s.desktopLyricPos;
    if (place === 'custom' && pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
      const u = unionWorkArea();
      init = {
        x: Math.round(Math.min(Math.max(pos.x, u.x - w + 120), u.x + u.width - 120)),
        y: Math.round(Math.min(Math.max(pos.y, u.y - 40), u.y + u.height - 60)),
        width: w,
        height: h,
      };
    } else {
      init = presetLyricBounds(place === 'custom' ? 'bottom' : place, w, h, area);
    }
  }
  const { x, y, width: w, height: h } = init;
  lyricWin = new BrowserWindow({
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
  try { lyricWin.setAlwaysOnTop(true, 'screen-saver'); } catch { /* ignore */ }
  setWinPaused(lyricWin, true, { throttle: true }); // 初始 show:false，先节流；显示时同步解除
  try { lyricWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); } catch { /* ignore */ }
  lyricLocked = !!s.desktopLyricLock;
  lyricHot = false;
  lyricUnlockHot = false;
  lyricDragging = false;
  // v5.36：页面经本地 /app/ 路由加载（热补丁覆盖层优先），桌面歌词同样走该路由
  lyricWin.loadURL(`${streamServer.base}/app/desktop-lyrics.html`);
  const showWin = () => {
    if (!lyricWin || lyricWin.isDestroyed()) return;
    if (show) {
      setWinPaused(lyricWin, false, { throttle: false });
      lyricWin.showInactive();
    }
    applyLyricLock();
    if (lastDlPayload) lyricWin.webContents.send('desktop:update', lastDlPayload);
    raiseWidgetAboveLyric();
  };
  if (lyricWin.webContents.isLoading()) lyricWin.once('ready-to-show', showWin);
  else showWin();
  lyricWin.on('show', () => { syncLyricWinThrottle(true); });
  lyricWin.on('hide', () => { syncLyricWinThrottle(); });
  lyricWin.on('moved', saveDesktopPos);
  lyricWin.on('closed', () => {
    lyricWin = null;
    lyricHot = false;
    lyricUnlockHot = false;
    lyricDragging = false;
    if (win && !win.isDestroyed()) win.webContents.send('desktop:closed');
  });
  lyricWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  lyricWin.webContents.on('will-navigate', (e) => e.preventDefault());
  return lyricWin;
}

function setDesktopLyricVisible(on) {
  const s = store.get('settings');
  s.desktopLyric = !!on;
  if (!on) s.desktopLyricLock = false;
  store.set('settings', s);
  if (on) {
    lyricLocked = false;
    lyricHot = false;
    lyricUnlockHot = false;
    s.desktopLyricLock = false;
    store.set('settings', s);
    createLyricWindow(true);
    // 每次开启都回到所选落点（中间 / 顶部中间 / 底部中间，或保留上次自由拖动位置）
    relayoutLyricForSettings();
    if (lastDlPayload && lyricWin && !lyricWin.isDestroyed()) {
      lyricWin.webContents.send('desktop:update', lastDlPayload);
    }
    raiseWidgetAboveLyric();
  } else {
    lyricHot = false;
    lyricUnlockHot = false;
    if (lyricWin && !lyricWin.isDestroyed()) { lyricWin.hide(); syncLyricWinThrottle(); }
    // v5.37：关闭桌面歌词 15 秒后销毁悬浮窗（独立渲染进程约 50MB），再次开启时按需重建
    clearTimeout(lyricDisposeTimer);
    lyricDisposeTimer = setTimeout(() => {
      lyricDisposeTimer = 0;
      if (appQuitting || !lyricWin || lyricWin.isDestroyed() || lyricWin.isVisible()) return;
      if ((store.get('settings') || {}).desktopLyric) return;
      try { lyricWin.destroy(); } catch { /* ignore */ }
    }, 15000);
    if (lyricDisposeTimer && typeof lyricDisposeTimer.unref === 'function') lyricDisposeTimer.unref();
  }
  pushLyricAux();
  refreshTrayMenu();
  return !!on;
}

/**
 * v5.81：启动时按已保存的设置恢复桌面歌词窗口。
 * 之前只在渲染层发 dl:setVisible 时才创建歌词窗口，渲染层启动后却只发 dl:update（主进程在当时没有窗口就丢弃），
 * 导致设置里一直勾着「桌面歌词」，但桌面上根本不显示。
 */
function restoreDesktopLyricOnBoot() {
  if (appQuitting || !store) return false;
  const s = store.get('settings');
  if (s.desktopLyric !== true) return false;
  if (lyricWin && !lyricWin.isDestroyed() && lyricWin.isVisible()) return true;
  lyricLocked = !!s.desktopLyricLock;
  lyricHot = false;
  lyricUnlockHot = false;
  lyricDragging = false;
  createLyricWindow(true);
  relayoutLyricForSettings();
  if (lastDlPayload && lyricWin && !lyricWin.isDestroyed()) {
    try { lyricWin.webContents.send('desktop:update', lastDlPayload); } catch { /* ignore */ }
  }
  raiseWidgetAboveLyric();
  pushLyricAux();
  return true;
}

/* ------------------------------------------------------------------ v5.72：启动首帧主题预热
 * 主界面此前固定以 data-theme="dark" 和深色窗口底图启动，等页面脚本异步取回设置后才切到
 * 用户保存的主题，因此每次打开都会先闪一下深色界面。这里在主进程同步解析已保存的
 * 明暗 / 主题风格 / 主题色（扁平风还包含皮肤配色与背景图），通过 preload 同步交给
 * renderer/theme-boot.js，在样式表解析前就设好 <html> 属性与窗口底色。
 */
const BOOT_FLAT_PRESETS = [
  { id: 'sand', legacyId: 'pa-preset-sand', bg: '#f3ece1', bg2: '#e8dece', accent: '#c8553d', accent2: '#e07a5f', card: '#fbf6ec', border: '#d5c7b2', text: '#2b2620', text2: '#6f6252', radius: 12, light: true },
  { id: 'amber', legacyId: 'pa-preset-amber', bg: '#121110', bg2: '#1c1916', accent: '#ff9f1c', accent2: '#ffc857', card: '#1d1a16', border: '#3a332a', text: '#f5efe2', text2: '#b3a68f', radius: 14, light: false },
  { id: 'ocean', legacyId: 'pa-preset-ocean', bg: '#0c1420', bg2: '#112033', accent: '#3da9fc', accent2: '#7fd4ff', card: '#132235', border: '#27415f', text: '#eaf4ff', text2: '#8fa9c4', radius: 12, light: false },
  { id: 'mono', legacyId: 'pa-preset-mono', bg: '#0f0f10', bg2: '#17171a', accent: '#f2f2f2', accent2: '#bdbdbd', card: '#1a1a1d', border: '#34343a', text: '#fafafa', text2: '#a0a0a8', radius: 6, light: false },
];
function bootHex(v, fb) { return /^#[0-9a-fA-F]{6}$/.test(String(v || '')) ? String(v).toLowerCase() : fb; }
function bootMix(a, b, t) {
  const pa = (h) => ({ r: parseInt(h.slice(1, 3), 16), g: parseInt(h.slice(3, 5), 16), b: parseInt(h.slice(5, 7), 16) });
  const x = pa(a); const y = pa(b);
  const ch = (m, n) => Math.max(0, Math.min(255, Math.round(m + (n - m) * t))).toString(16).padStart(2, '0');
  return '#' + ch(x.r, y.r) + ch(x.g, y.g) + ch(x.b, y.b);
}
function bootRgb(hex) {
  const h = bootHex(hex, '#fa2d48');
  return `${parseInt(h.slice(1, 3), 16)}, ${parseInt(h.slice(3, 5), 16)}, ${parseInt(h.slice(5, 7), 16)}`;
}
function bootLum(hex) {
  const h = bootHex(hex, '#000000');
  return (0.2126 * parseInt(h.slice(1, 3), 16) + 0.7152 * parseInt(h.slice(3, 5), 16) + 0.0722 * parseInt(h.slice(5, 7), 16)) / 255;
}
function bootFlatSkin(s) {
  const imported = (Array.isArray(s.flatSkins) ? s.flatSkins : [])
    .filter((x) => x && typeof x === 'object' && /^[a-zA-Z0-9_-]{2,40}$/.test(String(x.id || '')) && bootHex(x.bg, '') === String(x.bg || '').toLowerCase())
    .map((x) => Object.assign({}, x));
  const list = BOOT_FLAT_PRESETS.concat(imported);
  const styleKey = String(s.themeStyle || '');
  let key = String(s.flatSkin || '');
  if (!key && styleKey && styleKey !== 'flat') key = styleKey;
  return list.find((x) => x.id === key || x.legacyId === key) || BOOT_FLAT_PRESETS[0];
}
function computeBootTheme() {
  let s = {};
  try { s = (store && store.get('settings')) || {}; } catch { /* ignore */ }
  const prefRaw = String(s.theme || 'dark');
  const pref = ['dark', 'light', 'auto'].includes(prefRaw) ? prefRaw : 'dark';
  let theme = pref === 'auto' ? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light') : pref;
  const styleRaw = String(s.themeStyle || 'glass');
  const isFlat = styleRaw === 'flat' || /^pa-/.test(styleRaw);
  const vars = {};
  let bg = theme === 'light' ? '#eceef4' : '#0b0b0e';
  let flatSkin = '';
  if (isFlat) {
    const raw = bootFlatSkin(s);
    const sk = {
      id: raw.id, legacyId: raw.legacyId || '',
      bg: bootHex(raw.bg, '#101114'), bg2: bootHex(raw.bg2, '') || '#1a1a1e',
      accent: bootHex(raw.accent, '#ff9f1c'), accent2: bootHex(raw.accent2, '') || bootMix(bootHex(raw.accent, '#ff9f1c'), '#ffffff', 0.25),
      card: bootHex(raw.card, '') || '#1b1b20', border: bootHex(raw.border, '') || '#34343a',
      text: bootHex(raw.text, '') || '#f3f4f6', text2: bootHex(raw.text2, '') || '#a0a0a8',
      radius: Math.max(0, Math.min(28, parseInt(raw.radius, 10) || 12)),
      light: typeof raw.light === 'boolean' ? raw.light : bootLum(raw.bg) > 0.55,
      bgImage: /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]{64,}$/.test(String(raw.bgImage || '')) && String(raw.bgImage).length <= 900000 ? raw.bgImage : '',
    };
    theme = sk.light ? 'light' : 'dark';
    bg = sk.bg;
    flatSkin = sk.id;
    const onAccent = bootLum(sk.accent) > 0.62 ? '#111214' : '#ffffff';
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
    vars['--pa-accent-soft'] = `rgba(${bootRgb(sk.accent)}, ${softA})`;
    vars['--pa-accent-glow'] = `rgba(${bootRgb(sk.accent)}, 0.32)`;
    vars['--pa-bg-image'] = sk.bgImage ? `url("${sk.bgImage}")` : 'none';
    vars['--accent'] = sk.accent;
    vars['--accent-2'] = sk.accent2;
    vars['--accent-rgb'] = bootRgb(sk.accent);
    vars['--accent-soft'] = `rgba(${bootRgb(sk.accent)}, ${softA})`;
    vars['--accent-glow'] = `rgba(${bootRgb(sk.accent)}, 0.32)`;
    vars['--accent-deep'] = bootMix(sk.accent, '#000000', 0.22);
    vars['--text'] = sk.text;
    vars['--text-2'] = sk.text2;
  } else {
    const p = bootHex(s.accentPrimary, '#fa2d48');
    const q = bootHex(s.accentSecondary, '#ff5f73');
    const dark = theme !== 'light';
    vars['--accent'] = p;
    vars['--accent-2'] = q;
    vars['--accent-rgb'] = bootRgb(p);
    vars['--accent-2-rgb'] = bootRgb(q);
    vars['--accent-soft'] = `rgba(${bootRgb(p)}, ${dark ? 0.17 : 0.11})`;
    vars['--accent-glow'] = `rgba(${bootRgb(p)}, ${dark ? 0.42 : 0.34})`;
  }
  return { pref, theme, style: isFlat ? 'flat' : 'glass', flatSkin, bg, vars, perfMode: !!(superPerfBoot || gpuFallbackActive) };
}

/** v5.72：等首帧绘制完成且渲染层首屏 UI 就绪后再显示主窗口（带超时兜底），避免露出空白/旧主题画面 */
function revealMainIfReady(force) {
  if (!win || win.isDestroyed() || mainWindowRevealed || appQuitting) return;
  if (!force && (!mainPaintReady || !mainRendererReady)) return;
  mainWindowRevealed = true;
  clearTimeout(mainRevealTimer);
  mainRevealTimer = 0;
  mainShownAt = Date.now();
  lastBootStats = {
    bootMs: mainShownAt - BOOT_START_MS,
    rendererMs: rendererReadyAt ? rendererReadyAt - BOOT_START_MS : 0,
    paintMs: mainPaintAt ? mainPaintAt - BOOT_START_MS : 0,
    at: mainShownAt,
  };
  try { store.set('bootStats', lastBootStats); } catch { /* ignore */ }
  try {
    if (!win.isVisible()) win.show();
    win.focus();
  } catch { /* ignore */ }
  // v5.81：启动时先恢复桌面歌词窗口，再显示悬浮小组件（组件随后抬到最上层，与歌词共存）
  setTimeout(() => { try { restoreDesktopLyricOnBoot(); } catch { /* ignore */ } }, 420);
  // v5.59：悬浮小组件开启时随软件启动即显示，不依赖收进托盘
  setTimeout(() => { try { if (widgetEnabled() && !widgetDismissed) showWidget(); } catch { /* ignore */ } }, 760);
}

function createWindow() {
  glassEnabled = detectWindowGlass();
  // v5.72：窗口底色跟随已保存主题，首帧就是正确明暗（不再固定深色底）
  bootThemeCache = computeBootTheme();
  mainPaintReady = false;
  mainRendererReady = false;
  mainWindowRevealed = false;
  mainPaintAt = 0;
  mainShownAt = 0;
  rendererReadyAt = 0;
  clearTimeout(mainRevealTimer);
  mainRevealTimer = 0;
  const opts = {
    width: 1360,
    height: 870,
    minWidth: 1100,
    minHeight: 700,
    frame: false,
    // v5.37：窗口用不透明底色。页面本身铺满不透明 / 半透明背景，DWM 亚克力（acrylic）被完全盖住，
    // 之前却让 GPU 进程常驻 300MB+ 合成纹理并为每帧多付一层系统模糊，这里直接去掉
    backgroundColor: bootThemeCache.bg || '#0b0b0e',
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
  win = new BrowserWindow(opts);
  win.webContents.setBackgroundThrottling(true); // 首屏 reveal 前处于隐藏状态，先节流，show 事件立即解除
  win.loadURL(`${streamServer.base}/app/index.html`);
  // 页面加载完后把桌面歌词的辅助状态（解锁快捷键 / 锁定 / 字号）同步给主界面
  win.webContents.on('did-finish-load', () => {
    if (!win || win.isDestroyed()) return;
    try { win.webContents.send('desktop:aux', dlAux()); } catch { /* ignore */ }
    try { if (governor) win.webContents.send('resource:state', governor.getStatus()); } catch { /* ignore */ }
  });
  win.once('ready-to-show', () => {
    if (!win || win.isDestroyed()) return;
    mainPaintReady = true;
    mainPaintAt = Date.now();
    // 首帧已按保存的主题绘制；再等渲染层首屏 UI 完成（或 2.5s 超时兜底）后显示窗口
    if (mainRendererReady) revealMainIfReady();
    else {
      clearTimeout(mainRevealTimer);
      mainRevealTimer = setTimeout(() => revealMainIfReady(true), 2500);
    }
  });
  win.on('maximize', () => win.webContents.send('win:maximized', true));
  win.on('unmaximize', () => win.webContents.send('win:maximized', false));
  // 隐藏 / 最小化时开启节流并暂停 rAF / CSS 装饰动画；恢复可见时解除节流、恢复动画并补发节流缓存的最新进度
  win.on('show', applyMainWindowThrottle);
  win.on('hide', applyMainWindowThrottle);
  win.on('minimize', applyMainWindowThrottle);
  win.on('restore', applyMainWindowThrottle);
  win.on('focus', applyMainWindowThrottle);
  win.on('did-finish-load', applyMainWindowThrottle);

  /* v5.25：关闭 → 隐藏到托盘；最小化 → 进入后台低内存（可选直接收进托盘） */
  win.on('close', (e) => {
    if (appQuitting) return;
    const s = (store && store.get('settings')) || {};
    if (s.closeToTray !== false) {
      e.preventDefault();
      hideMainToTray();
    }
  });
  win.on('minimize', (e) => {
    if (appQuitting) return;
    hideHoverTrayPanel();
    const s = (store && store.get('settings')) || {};
    if (s.minimizeToTray === true) {
      e.preventDefault();
      // Windows 下 minimize 事件不可真正取消，先恢复最小化标记再隐藏，避免残留「已最小化」状态
      try { if (win.isMinimized()) win.restore(); } catch { /* ignore */ }
      hideMainToTray();
      return;
    }
    enterBackground('minimize');
  });
  win.on('restore', () => {
    // 仅为收进托盘而 restore 时不退出后台：只有窗口真正回到前台才恢复
    if (isWinShown()) exitBackground('restore');
    refreshTrayMenu();
  });
  win.on('show', () => {
    if (isWinShown()) exitBackground('show');
    refreshTrayMenu();
  });
  win.on('hide', () => {
    if (!appQuitting) enterBackground('tray');
    refreshTrayMenu();
  });
  win.on('focus', () => {
    clearTimeout(trayWarmOnBlurTimer);
    trayWarmOnBlurTimer = 0;
    hideHoverTrayPanel();
    if (isWinShown()) exitBackground('focus');
    scheduleTrayPanelIdleDispose();
  });
  win.on('blur', () => {
    // 用户切到别的软件（往往下一步就是去点 / 悬停任务栏）：延迟 0.9 秒确认真的失焦后，在屏幕外预热任务栏面板
    warmTrayPanelAfterBlur(900);
  });
  win.on('session-end', () => { appQuitting = true; });
  win.on('closed', () => {
    win = null;
    if (lyricWin && !lyricWin.isDestroyed()) lyricWin.destroy();
  });

  // 页面内的链接一律用系统浏览器打开
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    const appBase = streamServer ? streamServer.base + '/app/' : '';
    if (appBase && String(url || '').startsWith(appBase)) return;
    e.preventDefault();
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
  });
}

/* ------------------------------------------------------------------ 网易云官方网页登录
 * 网易云对第三方客户端直接调用扫码接口做了风控（确认登录后返回 8821，不下发凭证）。
 * 这里改为打开一个内嵌的官方网页窗口（music.163.com，正常浏览器 UA），用户在官方页面里
 * 用手机扫码或手机号登录——这是网易云自己的登录流程，不会被 8821 拦截；登录成功后从该窗口
 * 的临时会话里读取 MUSIC_U 等 Cookie 完成关联，随后关闭窗口并清空临时会话。
 */
let webLoginWin = null;

const WEB_LOGIN_CONFIG = {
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

function openPlatformWebLogin(platform) {
  const key = platform || 'netease';
  const cfg = WEB_LOGIN_CONFIG[key];
  if (!cfg) throw new Error('该平台不需要网页登录');
  if (webLoginWin && !webLoginWin.isDestroyed()) {
    try { webLoginWin.show(); webLoginWin.focus(); } catch { /* ignore */ }
    return { started: true, reused: true };
  }
  const loginUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  const part = session.fromPartition(cfg.partition); // 内存会话，关闭后不落盘
  const notify = (payload) => {
    if (win && !win.isDestroyed()) {
      try { win.webContents.send('account:web-login', payload); } catch { /* ignore */ }
    }
  };

  const webPreferences = {
    session: part,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    spellcheck: false,
    backgroundThrottling: true,
  };
  if (cfg.preload) webPreferences.preload = path.join(__dirname, cfg.preload);
  const w = new BrowserWindow({
    width: 1180,
    height: 800,
    minWidth: 900,
    minHeight: 620,
    parent: win && !win.isDestroyed() ? win : undefined,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#ffffff',
    title: cfg.title,
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    webPreferences,
  });
  webLoginWin = w;
  w.setMenuBarVisibility(false);
  w.webContents.setUserAgent(loginUA);
  w.webContents.setWindowOpenHandler(({ url }) => {
    // 官方页面里点到的站外链接交给系统浏览器，站内登录相关链接留在窗口内
    if (cfg.allow.test(url)) return { action: 'allow' };
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  let finished = false;
  let pollTimer = null;
  let validating = false;
  let lastFailAt = 0;

  const finish = async (result) => {
    if (finished) return;
    finished = true;
    clearInterval(pollTimer);
    pollTimer = null;
    notify(result);
    try { if (!w.isDestroyed()) w.close(); } catch { /* ignore */ }
    try { await part.clearStorageData(); } catch { /* ignore */ }
  };

  const checkLogin = async () => {
    if (finished || validating || !w || w.isDestroyed()) return;
    // 非网易云平台在校验失败后 4 秒内不重复请求（避免 cookie 已出现但尚未生效时每秒打接口）
    if (key !== 'netease' && lastFailAt && Date.now() - lastFailAt < 4000) return;
    try {
      const cookies = await part.cookies.get({ url: cfg.cookieUrl });
      if (!cfg.ready(cookies)) return;
      validating = true;
      let cookie = cfg.pick(cookies);
      if (key === 'qishui') {
        // 合并 music.douyin.com 与 qishui.com 两个域名的登录 Cookie
        const all = await part.cookies.get({});
        const picked = {};
        const keep = ['sessionid', 'sessionid_ss', 'sid_tt', 'sid_guard', 'uid_tt', 'uid_tt_ss', 'passport_csrf_token', 'passport_csrf_token_default', 'ttwid', 'odin_tt', 's_v_web_id', 'msToken'];
        for (const c of all) {
          if (!c || !c.value) continue;
          if (!/(^|\.)(douyin\.com|qishui\.com)$/i.test(String(c.domain || ''))) continue;
          if (keep.includes(c.name) && !picked[c.name]) picked[c.name] = c.value;
        }
        cookie = Object.entries(picked).map(([k, v]) => `${k}=${v}`).join('; ');
      }
      let account = null;
      let message = '';
      try {
        account = await accounts.cookieLogin(key, cookie);
      } catch (err) {
        message = (err && err.message) || '读取账号信息失败';
      } finally {
        validating = false;
      }
      if (account) await finish({ ok: true, platform: key, account, accounts: accounts.status() });
      else if (key === 'netease') await finish({ ok: false, platform: key, message: message || cfg.failHint });
      else lastFailAt = Date.now();
    } catch {
      validating = false;
      /* 继续等待 */
    }
  };

  w.once('ready-to-show', () => { try { w.show(); } catch { /* ignore */ } });
  w.on('closed', () => {
    clearInterval(pollTimer);
    pollTimer = null;
    if (webLoginWin === w) webLoginWin = null;
    if (!finished) {
      finished = true;
      part.clearStorageData().catch(() => {});
      notify({ ok: false, platform: key, cancelled: true, message: key === 'qishui' ? cfg.failHint : '已关闭官方登录窗口' });
    }
  });
  pollTimer = setInterval(checkLogin, 1000);
  w.loadURL(cfg.url).catch(() => {});
  return { started: true };
}

/* v5.69：一起听跨网络中继 —— 向 Cloudflare 获取临时 TURN 凭据，主进程统一缓存与刷新
   v5.75：补齐 Cloudflare 官方备用端口（80/tcp、443/udp、443/tcp+tls）。
   很多公司网 / 校园网 / 移动网络会封 3478 与 5349，只给 80/443，缺失这些地址时跨网必失败。 */
const CF_TURN_EXTRA_URLS = [
  'turn:turn.cloudflare.com:443?transport=udp',
  'turn:turn.cloudflare.com:80?transport=tcp',
  'turns:turn.cloudflare.com:443?transport=tcp',
];
let turnCredsCache = { at: 0, data: null, inflight: null };
function fetchTurnCredsFromCloudflare() {
  return new Promise((resolve, reject) => {
    const https = require('node:https');
    const req = https.request('https://speed.cloudflare.com/turn-creds', {
      method: 'GET',
      family: 4,
      headers: {
        'Origin': 'https://speed.cloudflare.com',
        'Referer': 'https://speed.cloudflare.com/',
        'Accept': 'application/json',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; if (body.length > 32768) req.destroy(new Error('响应过大')); });
      res.on('end', () => {
        try {
          if (res.statusCode !== 200) throw new Error(`HTTP ${res.statusCode}`);
          const data = JSON.parse(body || '{}');
          const raw = Array.isArray(data.urls) ? data.urls : (data.urls ? [data.urls] : []);
          const turnOnly = raw.map((u) => String(u || '').trim()).filter((u) => /^(turn|turns):/i.test(u));
          const urls = Array.from(new Set(turnOnly.concat(CF_TURN_EXTRA_URLS)));
          if (!urls.length || !data.username || !data.credential) throw new Error('TURN 凭据格式异常');
          resolve({
            at: Date.now(),
            iceServers: [{ urls, username: String(data.username), credential: String(data.credential) }],
          });
        } catch (err) { reject(err); }
      });
    });
    req.on('error', reject);
    req.setTimeout(6500, () => req.destroy(new Error('TURN 凭据请求超时')));
    req.end();
  });
}
function getTurnCreds(force = false) {
  const TTL = 45 * 60 * 1000;
  const SOFT = 20 * 60 * 1000; // 凭据 20 分钟内视为新鲜，即使强制刷新也直接复用，避免临界时刻卡在网络上
  const age = turnCredsCache.data ? Date.now() - turnCredsCache.at : Infinity;
  if (turnCredsCache.data && age < TTL && (!force || age < SOFT)) return Promise.resolve(turnCredsCache.data);
  if (turnCredsCache.inflight) return turnCredsCache.inflight;
  turnCredsCache.inflight = fetchTurnCredsFromCloudflare()
    .then((data) => {
      turnCredsCache = { at: data.at || Date.now(), data, inflight: null };
      return data;
    })
    .catch((err) => {
      turnCredsCache.inflight = null;
      // 刷新失败时退回旧凭据，避免一次网络抖动让一起听彻底失去中继
      if (turnCredsCache.data) return turnCredsCache.data;
      throw err;
    });
  return turnCredsCache.inflight;
}

function registerIpc() {
  const h = (channel, fn) => {
    ipcMain.handle(channel, async (event, ...args) => {
      try {
        return await fn(event, ...args);
      } catch (err) {
        return fail(err);
      }
    });
  };

  // ---------- 基础信息 ----------
  h('app:bootstrap', () => ok({
    port: streamServer.port,
    base: streamServer.base,
    version: app.getVersion(),
    downloadDir: store.get('settings').downloadDir,
    glass: glassEnabled,
    accounts: accounts ? accounts.status() : {},
    qualityTiers: PLATFORMS,
    // v5.32：下载格式补丁（音质 × 格式 兼容矩阵）
    formatPatch: formatPatch.PATCH,
    formatLabels: formatPatch.FORMAT_LABEL,
    formatAll: formatPatch.ALL_FORMATS,
    // v5.36：热补丁 / 在线更新状态
    update: updater ? updater.info() : null,
    bootStats: store.get('bootStats') || null,
    // v5.87：本地曲库（约 900KB）不再随首屏 bootstrap 同步传输；渲染层改为界面显示后再异步拉取
  }));

  // ---------- v5.69：一起听跨网络中继（临时 TURN 凭据） ----------
  h('turn:creds', async (_e, opts = {}) => {
    try {
      const data = await getTurnCreds(!!(opts && opts.force));
      return ok({ iceServers: data.iceServers, expiresAt: (data.at || Date.now()) + 45 * 60 * 1000 });
    } catch (err) {
      return ok({ iceServers: [], error: String((err && err.message) || '获取中继服务失败') });
    }
  });

  // ---------- v5.71：一键更新 ----------
  h('update:info', () => ok({ update: updater.info() }));
  h('update:setFeed', (_e, feed) => {
    const raw = String(feed == null ? '' : feed).trim().slice(0, 400);
    const cur = store.get('settings');
    cur.updateFeed = raw;
    store.set('settings', normalizeSettings(cur, DEFAULTS.settings));
    return ok({ update: updater.info() });
  });
  h('update:auto', async (_e, feed) => {
    const info = await updater.autoUpdate(feed);
    return ok({ update: info });
  });
  h('update:check', async (_e, feed) => {
    if (feed !== undefined) {
      const raw = String(feed == null ? '' : feed).trim().slice(0, 400);
      const cur = store.get('settings');
      cur.updateFeed = raw;
      store.set('settings', normalizeSettings(cur, DEFAULTS.settings));
    }
    const info = await updater.check();
    return ok({ update: info });
  });
  h('update:apply', () => ok({ update: updater.info() }));
  h('update:rollback', () => ok({ update: updater.info() }));
  h('update:restart', () => {
    setTimeout(() => quitApp(), 120);
    return ok();
  });
  h('update:openInstaller', async () => {
    const url = updater.remote && updater.remote.installerUrl;
    if (!url || !/^https?:\/\//i.test(url)) throw new Error('更新清单里没有完整安装包地址');
    await shell.openExternal(url);
    return ok();
  });

  // ---------- v5.36：平台歌曲评论 ----------
  h('song:comments', async (_e, { platform, song, page = 1, limit = 20 } = {}) => {
    const p = providers[platform];
    if (!p || typeof p.comments !== 'function') {
      return ok({ supported: false, reason: '该平台暂未开放评论', hot: [], list: [], total: 0, more: false });
    }
    try {
      const r = await p.comments(song || {}, { page, limit, cookie: accounts ? accounts.getCookie(platform) : '' });
      return ok({
        supported: !r.unsupported,
        hot: Array.isArray(r.hot) ? r.hot : [],
        list: Array.isArray(r.list) ? r.list : [],
        total: Number(r.total) || 0,
        more: !!r.more,
        source: r.source || '',
      });
    } catch (err) {
      return ok({ supported: false, reason: (err && err.message) || '该平台评论暂时无法读取', hot: [], list: [], total: 0, more: false });
    }
  });

  // ---------- 搜索 ----------
  // v5.40：YouTube / Spotify 在无网络或被墙时可能长时间挂起，聚合搜索里给它们上限，超时按“该平台暂时无法连接”处理
  // v5.64：所有平台统一 4.6s 上限；单平台搜索与扩展搜索加入内存缓存 + 同请求去重，配合渲染层逐平台流式展示
  const AGG_CAP_MS = 4600;
  const aggCap = (id, pr, ms = AGG_CAP_MS) => {
    let timer = null;
    return Promise.race([
      pr,
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('连接超时')), ms); }),
    ]).finally(() => { if (timer) clearTimeout(timer); });
  };
  const SEARCH_CACHE_TTL = 90000;
  const SEARCH_ERROR_TTL = 15000;
  const searchCache = new Map();
  const searchInflight = new Map();
  function trimSearchCache() {
    if (searchCache.size <= 360) return;
    const now = Date.now();
    for (const [k, it] of searchCache) {
      if (now - it.t >= (it.err ? SEARCH_ERROR_TTL : SEARCH_CACHE_TTL)) searchCache.delete(k);
    }
    while (searchCache.size > 360) searchCache.delete(searchCache.keys().next().value);
  }
  function searchCached(key, run) {
    const hit = searchCache.get(key);
    if (hit) {
      const ttl = hit.err ? SEARCH_ERROR_TTL : SEARCH_CACHE_TTL;
      if (Date.now() - hit.t < ttl) return hit.err ? Promise.reject(new Error(hit.err)) : Promise.resolve(hit.v);
      searchCache.delete(key);
    }
    if (searchInflight.has(key)) return searchInflight.get(key);
    const p = Promise.resolve().then(run).then((v) => {
      searchCache.set(key, { t: Date.now(), v });
      trimSearchCache();
      return v;
    }, (err) => {
      // 失败 / 超时也短暂记下，避免短时间内每次搜索都重复等待同一个不可达平台
      searchCache.set(key, { t: Date.now(), err: (err && err.message) || '该平台暂时无法连接' });
      trimSearchCache();
      throw err;
    }).finally(() => { searchInflight.delete(key); });
    searchInflight.set(key, p);
    return p;
  }
  const searchErr = (err) => ({ ok: false, error: { message: (err && err.message) || '该平台暂时无法连接' } });
  h('search', async (_e, { platform, keyword, page = 1, limit } = {}) => {
    const p = providers[platform];
    if (!p) return searchErr(new Error('未知平台'));
    const kw = String(keyword || '').trim();
    if (!kw) return ok({ list: [] });
    try {
      const key = `s|${platform}|${kw.toLowerCase()}|${page}|${limit || ''}`;
      const list = await searchCached(key, () => aggCap(platform, p.search(kw, { page, limit })));
      return ok({ list });
    } catch (err) {
      return searchErr(err);
    }
  });

  // v5.41：搜索词联想（首页搜索框下拉）
  h('search:suggest', async (_e, { keyword, scope = 'all' } = {}) => {
    const kw = String(keyword || '').trim();
    if (!kw) return ok({ list: [] });
    try {
      const list = await suggest(kw, scope);
      return ok({ list });
    } catch {
      return ok({ list: [] });
    }
  });

  h('search:aggregate', async (_e, { keyword, limit = 6 } = {}) => {
    const kw = String(keyword || '').trim();
    const ids = Object.keys(providers);
    const settled = await Promise.allSettled(ids.map((id) => aggCap(id, providers[id].search(kw, { limit }))));
    const results = {};
    ids.forEach((id, i) => {
      const r = settled[i];
      if (r.status === 'fulfilled') results[id] = { ok: true, list: r.value };
      else results[id] = { ok: false, list: [], error: r.reason?.message || '该平台暂时无法连接' };
    });
    return ok({ results });
  });

  // ---------- v5.21：歌单 / 专辑搜索与公开详情 ----------
  h('search:ext', async (_e, { platform, type, keyword, limit = 10, page = 1 } = {}) => {
    const p = providers[platform];
    if (!p) return searchErr(new Error('未知平台'));
    const kw = String(keyword || '').trim();
    if (!kw) return ok({ list: [], unsupported: false });
    const kind = type === 'album' ? 'album' : type === 'artist' ? 'artist' : 'playlist';
    if (typeof p.searchExt !== 'function') return ok({ list: [], unsupported: true });
    try {
      const key = `e|${platform}|${kind}|${kw.toLowerCase()}|${page}|${limit}`;
      const r = await searchCached(key, () => aggCap(platform, p.searchExt(kw, kind, { limit, page })));
      return ok({ list: r?.list || [], unsupported: !!r?.unsupported });
    } catch (err) {
      return searchErr(err);
    }
  });

  h('search:aggregateExt', async (_e, { keyword, type, limit } = {}) => {
    const kw = String(keyword || '').trim();
    const kind = type === 'album' ? 'album' : type === 'artist' ? 'artist' : 'playlist';
    const ids = Object.keys(providers);
    if (!kw) return ok({ results: {} });
    const per = Number(limit) || (kind === 'album' ? 10 : kind === 'artist' ? 8 : 12);
    const settled = await Promise.allSettled(
      ids.map((id) => {
        const p = providers[id];
        if (typeof p.searchExt !== 'function') return Promise.resolve({ list: [], unsupported: true });
        return aggCap(id, p.searchExt(kw, kind, { limit: per, page: 1 }));
      })
    );
    const results = {};
    ids.forEach((id, i) => {
      const r = settled[i];
      if (r.status === 'fulfilled') {
        const v = r.value || {};
        results[id] = { ok: true, list: v.list || [], unsupported: !!v.unsupported };
      } else {
        results[id] = { ok: false, list: [], error: r.reason?.message || '该平台暂时无法连接' };
      }
    });
    return ok({ results });
  });

  h('album:songs', async (_e, { platform, id, meta } = {}) => {
    const p = providers[platform];
    if (!p || typeof p.albumSongs !== 'function') throw Object.assign(new Error('该平台暂不支持专辑'), { code: 'FAIL' });
    const r = await p.albumSongs(id, meta || {});
    return ok({ info: r.info || {}, songs: r.songs || [] });
  });

  // ---------- v5.32：歌手搜索 / 歌手热门歌曲 ----------
  h('artist:songs', async (_e, { platform, id, meta, sort } = {}) => {
    const p = providers[platform];
    if (!p || typeof p.artistSongs !== 'function') throw Object.assign(new Error('该平台暂不支持歌手'), { code: 'FAIL' });
    const r = await p.artistSongs(id, meta || {}, { sort: sort === 'new' ? 'new' : 'hot' });
    return ok({ info: r.info || {}, songs: r.songs || [] });
  });

  // ---------- v5.32：插件模块 ----------
  h('plugins:list', () => ok({ plugins: plugins.listPublic(), dir: plugins.baseDir, version: app.getVersion() }));
  h('plugins:get', (_e, id) => ok(plugins.read(id)));
  h('plugins:setEnabled', (_e, id, on) => ok({ plugins: plugins.setEnabled(id, !!on) }));
  h('plugins:remove', (_e, id) => ok({ plugins: plugins.remove(id) }));
  h('plugins:installZip', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: '选择插件压缩包（.zip）',
      filters: [{ name: 'Fairy Music 插件压缩包', extensions: ['zip'] }],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths?.[0]) return ok({ canceled: true, plugins: plugins.listPublic() });
    const plugin = await plugins.installZipFile(res.filePaths[0]);
    return ok({ plugin, plugins: plugins.listPublic() });
  });
  h('plugins:installFolder', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: '选择插件文件夹（里面要有 plugin.json）',
      properties: ['openDirectory'],
    });
    if (res.canceled || !res.filePaths?.[0]) return ok({ canceled: true, plugins: plugins.listPublic() });
    const plugin = await plugins.installFolder(res.filePaths[0]);
    return ok({ plugin, plugins: plugins.listPublic() });
  });
  h('plugins:dataGet', (_e, id) => ok({ data: plugins.getData(id) }));
  h('plugins:dataSet', (_e, id, data) => ok({ data: plugins.setData(id, data) }));
  h('plugins:openDir', async () => { await shell.openPath(plugins.baseDir); return ok(); });
  h('plugins:exportTemplate', async () => {
    const dir = await plugins.exportTemplate(store.get('settings').downloadDir);
    try { shell.showItemInFolder(dir); } catch { /* ignore */ }
    return ok({ dir });
  });

  h('playlist:public', async (_e, { platform, id, meta } = {}) => {
    const p = providers[platform];
    if (!p || typeof p.playlistDetail !== 'function') throw Object.assign(new Error('该平台暂不支持公开歌单'), { code: 'FAIL' });
    const r = await p.playlistDetail(id, meta || {});
    return ok({ info: r.info || {}, songs: r.songs || [], total: r.total || 0 });
  });

  // ---------- 播放地址 ----------
  h('stream:resolve', async (_e, song) => {
    if (!song || !song.platform) throw new Error('无效的歌曲信息');
    if (song.local) {
      if (!song.filePath || !fs.existsSync(song.filePath)) {
        throw Object.assign(new Error('本地文件不存在，可能已被移动或删除'), { code: 'MISSING' });
      }
      const srcExt = path.extname(song.filePath).slice(1).toLowerCase();
      const url = streamServer.registerFile(song.filePath);
      // v7：DSD / APE / WavPack / ALAC / AIFF 等 Chromium 内核不能直接解码的母带格式交由原生音频引擎直解，
      // 不再调用 FFmpeg 转码；其余格式仍由 <audio> 播放以保留音效、一起听采集等 WebAudio 能力
      const NATIVE_ONLY = { dsf: 'DSF DSD', dff: 'DFF DSD', ape: "Monkey's Audio", wv: 'WavPack', wvc: 'WavPack', alac: 'ALAC', aiff: 'AIFF', aif: 'AIFF', mka: 'MKA', tta: 'TTA', tak: 'TAK' };
      const nativeLabel = NATIVE_ONLY[srcExt] || ((srcExt === 'm4a' || srcExt === 'm4b') && /alac/i.test(String(song.codec || '')) ? 'ALAC' : '') || (srcExt === 'wma' ? 'WMA' : '');
      const nativeOnly = !!nativeLabel;
      const quality = nativeOnly ? `${nativeLabel} · 原生直解` : '本地文件';
      const qualityDetail = nativeOnly ? `${nativeLabel} 原生解码（不经转码）` : '已下载到本地';
      return ok({ stream: { url, ext: srcExt, quality, qualityTier: 'local', requestedTier: 'local', fallback: false, qualityDetail, nativeOnly, localPath: song.filePath } });
    }
    const p = providers[song.platform];
    if (!p) throw new Error('不支持的平台');
    // v5.82：命中上一首播放期间预解析好的流（已带开头预缓冲），免去二次解析与首段等待
    const prefetched = takePrefetchedStream(song);
    if (prefetched && prefetched.stream) {
      return ok({ stream: { ...prefetched.stream, prefetched: true } });
    }
    const quality = qualityFor(song.platform);
    const r = await p.resolveUrl(song, { quality, cookie: accounts.getCookie(song.platform), ...accountTier(song.platform) });
    const url = streamServer.registerStream({ url: r.url, headers: r.headers });
    return ok({
      stream: {
        url,
        ext: r.ext,
        quality: r.quality || '',
        qualityTier: r.qualityTier || '',
        qualityDetail: r.qualityDetail || r.quality || '',
        requestedTier: r.requestedTier || quality,
        fallback: !!r.fallback,
        trial: !!r.trial,
        auto: quality === 'auto',
        topTier: r.topTier || '',
        available: Array.isArray(r.available) ? r.available : null,
      },
    });
  });

  /* v5.82：在后台预解析下一首的播放地址并预缓冲开头数据，切歌时秒开 */
  h('stream:prefetch', async (_e, song) => {
    if (!song || !song.platform || song.local) return ok({ skipped: true });
    const key = streamPrefetchKey(song);
    if (!key) return ok({ skipped: true });
    const exist = streamPrefetchCache.get(key);
    if (exist && Date.now() - exist.at < STREAM_PREFETCH_TTL_MS) return ok({ cached: true, url: exist.stream.url });
    const p = providers[song.platform];
    if (!p) return ok({ skipped: true });
    try {
      const quality = qualityFor(song.platform);
      const r = await p.resolveUrl(song, { quality, cookie: accounts.getCookie(song.platform), ...accountTier(song.platform) });
      const url = streamServer.registerStream({ url: r.url, headers: r.headers });
      try { streamServer.prefetch(url); } catch { /* ignore */ }
      const stream = {
        url,
        ext: r.ext,
        quality: r.quality || '',
        qualityTier: r.qualityTier || '',
        qualityDetail: r.qualityDetail || r.quality || '',
        requestedTier: r.requestedTier || quality,
        fallback: !!r.fallback,
        trial: !!r.trial,
        auto: quality === 'auto',
        topTier: r.topTier || '',
        available: Array.isArray(r.available) ? r.available : null,
      };
      streamPrefetchCache.set(key, { at: Date.now(), stream });
      while (streamPrefetchCache.size > 4) {
        const firstKey = streamPrefetchCache.keys().next().value;
        const old = streamPrefetchCache.get(firstKey);
        streamPrefetchCache.delete(firstKey);
        try { if (old && old.stream && old.stream.url) streamServer.dropPrefetch(old.stream.url); } catch { /* ignore */ }
      }
      return ok({ prefetched: true, url });
    } catch (err) {
      return ok({ skipped: true, error: String((err && err.message) || err) });
    }
  });

  // ---------- v5.73：MV / B 站视频 ----------
  h('media:mvSearch', async (_e, opts = {}) => {
    const r = await mediaVideo.searchMV({
      keyword: opts.keyword,
      platforms: Array.isArray(opts.platforms) ? opts.platforms : undefined,
      limit: opts.limit,
    });
    return ok({ items: r.items || [], errors: r.errors || [] });
  });
  h('media:mvResolve', async (_e, item = {}, opts = {}) => {
    if (!item || !item.platform || !item.id) throw new Error('无效的视频信息');
    let cookie = '';
    try { cookie = accounts ? accounts.getCookie(item.platform) : ''; } catch { cookie = ''; }
    const r = await mediaVideo.resolveMV(item, { prefer: opts.prefer || 'high', cookie });
    const url = streamServer.registerStream({ url: r.url, headers: r.headers || {} });
    return ok({
      stream: {
        url,
        platform: item.platform,
        id: item.id,
        quality: r.quality || '',
        title: r.title || item.title || '',
        artist: r.artist || item.artist || '',
        cover: r.cover || item.cover || '',
        duration: r.duration || item.duration || 0,
      },
    });
  });
  h('media:mvForSong', async (_e, song = {}, opts = {}) => {
    if (!song || !song.title) return ok({ found: false });
    let cookie = '';
    const tryCookie = (p) => { try { return accounts && p ? accounts.getCookie(p) || '' : ''; } catch { return ''; } };
    cookie = tryCookie(song.platform) || tryCookie('bilibili');
    const prefer = opts.prefer === 'high' ? 'high' : 'normal';
    const r = await mediaVideo.findSongMV(song, { prefer, cookie });
    if (!r) return ok({ found: false });
    // 如果歌曲本身来自 B 站，直接用它自己的登录 Cookie
    if (!cookie && r.item.platform === 'bilibili') cookie = tryCookie('bilibili');
    const url = streamServer.registerStream({ url: r.resolved.url, headers: r.resolved.headers || {} });
    return ok({
      found: true,
      item: { ...r.item, title: r.resolved.title || r.item.title, artist: r.resolved.artist || r.item.artist },
      stream: { url, quality: r.resolved.quality || '' },
    });
  });

  // ---------- 读音注释 ----------
  let annotTrimTimer = 0;
  h('lyric:annotate', async (_e, { lines, mode } = {}) => {
    const result = await annotator.annotateLines(lines || [], mode || 'off');
    // v5.37：日文注音用到的 kuromoji 词典约 2.5s 后释放并强制 GC；
    // 这里等释放完成后回收一次工作集，把分词器占过的物理内存立刻还给系统
    if (annotator.hadTokenizer && annotator.hadTokenizer()) {
      clearTimeout(annotTrimTimer);
      annotTrimTimer = setTimeout(() => {
        annotTrimTimer = 0;
        // 只回收主进程自己（分词器内存在这里），不打扰正在滚动的渲染层与播放画面
        trimWorkingSets([process.pid]);
      }, 3300);
      if (annotTrimTimer && typeof annotTrimTimer.unref === 'function') annotTrimTimer.unref();
    }
    return ok({ lines: result });
  });

  // ---------- 桌面歌词 ----------
  h('dl:setVisible', (_e, on) => ok({ visible: setDesktopLyricVisible(!!on) }));
  h('dl:setLock', (_e, on) => ok({ locked: toggleLyricLock(!!on) }));
  h('dl:setSize', (_e, size) => {
    // 旧版三档接口保留兼容：换算为 50%–140% 比例
    if (!DL_SIZES.includes(size)) return ok();
    const s = store.get('settings');
    s.desktopLyricSize = size;
    s.desktopLyricScale = dlScale({ desktopLyricScale: null, desktopLyricSize: size });
    store.set('settings', s);
    pushLyricAux();
    return ok({ scale: s.desktopLyricScale });
  });
  h('dl:setScale', (_e, scale) => {
    const s = store.get('settings');
    s.desktopLyricScale = clampDlScale(scale);
    store.set('settings', s);
    pushLyricAux();
    return ok({ scale: s.desktopLyricScale });
  });
  // v5.80：桌面歌词落点（屏幕中间 / 顶部中间 / 底部中间 / 自由）与固定位置模式
  h('dl:setPlacement', (_e, place) => {
    if (!DL_PLACEMENTS.includes(place)) return ok();
    const s = store.get('settings');
    s.desktopLyricPlacement = place;
    if (place !== 'custom') {
      s.desktopLyricPos = null;
    } else if (lyricWin && !lyricWin.isDestroyed()) {
      const b = lyricWin.getBounds();
      s.desktopLyricPos = { x: b.x, y: b.y };
    }
    store.set('settings', s);
    relayoutLyricForSettings();
    pushLyricAux();
    return ok({ placement: place, fixed: !!s.desktopLyricFixed });
  });
  h('dl:setFixed', (_e, on) => {
    const s = store.get('settings');
    const next = !!on;
    if (!!s.desktopLyricFixed === next) return ok({ fixed: next });
    if (lyricWin && !lyricWin.isDestroyed()) {
      const b = lyricWin.getBounds();
      if (next) {
        // 动态贴合窗切到固定画布时，以当前文字窗口的中心作为画布中心，视觉位置不跳变
        if (dlPlacement(s) === 'custom' || s.desktopLyricPlacement === 'custom') {
          const area = screen.getPrimaryDisplay().workArea;
          const { w, h } = fixedCanvasSize(area);
          const u = unionWorkArea();
          const x = Math.round(b.x + b.width / 2 - w / 2);
          const y = Math.round(b.y + b.height / 2 - h / 2);
          s.desktopLyricPos = {
            x: Math.min(Math.max(x, u.x - w + 120), u.x + u.width - 120),
            y: Math.min(Math.max(y, u.y - 40), u.y + u.height - 60),
          };
          s.desktopLyricPlacement = 'custom';
        }
      } else if (dlPlacement(s) === 'custom') {
        // 固定画布切回动态贴合窗时，把画布中心换算为紧贴窗的中心，后续由渲染层量尺寸
        s.desktopLyricPos = { x: b.x + Math.round(b.width / 2 - 160), y: b.y + Math.round(b.height / 2 - 55) };
      }
    }
    s.desktopLyricFixed = next;
    store.set('settings', s);
    relayoutLyricForSettings();
    pushLyricAux();
    return ok({ fixed: next, placement: dlPlacement(s) });
  });
  h('dl:setOpacity', (_e, opacity) => {
    const s = store.get('settings');
    s.desktopLyricOpacity = clampDlOpacity(opacity);
    store.set('settings', s);
    pushLyricAux();
    return ok({ opacity: s.desktopLyricOpacity });
  });
  h('dl:setFont', (_e, font) => {
    const s = store.get('settings');
    s.desktopLyricFont = String(font == null ? '' : font).replace(/[\r\n]/g, '').trim().slice(0, 80);
    store.set('settings', s);
    pushLyricAux();
    return ok({ font: s.desktopLyricFont });
  });
  // v5.36：桌面歌词文字颜色（跟随封面 / 自定义 #rrggbb）
  h('dl:setColor', (_e, mode, color) => {
    const s = store.get('settings');
    s.desktopLyricColorMode = mode === 'custom' ? 'custom' : 'cover';
    const c = String(color || '').trim();
    if (/^#[0-9a-fA-F]{6}$/.test(c)) s.desktopLyricColor = c.toLowerCase();
    store.set('settings', s);
    pushLyricAux();
    if (lastDlPayload) {
      lastDlPayload.colorMode = s.desktopLyricColorMode;
      lastDlPayload.color = s.desktopLyricColor;
      if (isLyricWinShown()) {
        try { lyricWin.webContents.send('desktop:update', lastDlPayload); } catch { /* ignore */ }
      }
    }
    return ok({ colorMode: s.desktopLyricColorMode, color: s.desktopLyricColor });
  });
  ipcMain.on('dl:update', (_e, payload) => {
    lastDlPayload = payload;
    // v5.15：同步渲染层传来的字号 / 不透明度 / 字体（拖动滑块时的即时预览也能在下次 aux 中保持一致）
    if (payload && typeof payload === 'object') {
      const s = store.get('settings');
      let dirty = false;
      if (payload.scale !== undefined) {
        const v = clampDlScale(payload.scale);
        if (Math.abs(dlScale(s) - v) > 1e-6) { s.desktopLyricScale = v; dirty = true; }
      }
      if (payload.opacity !== undefined) {
        const v = clampDlOpacity(payload.opacity);
        if (Math.abs(clampDlOpacity(s.desktopLyricOpacity) - v) > 1e-6) { s.desktopLyricOpacity = v; dirty = true; }
      }
      if (typeof payload.font === 'string') {
        const v = payload.font.trim().slice(0, 80);
        if ((s.desktopLyricFont || '') !== v) { s.desktopLyricFont = v; dirty = true; }
      }
      if (payload.colorMode === 'custom' || payload.colorMode === 'cover') {
        if (s.desktopLyricColorMode !== payload.colorMode) { s.desktopLyricColorMode = payload.colorMode; dirty = true; }
      }
      if (typeof payload.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(payload.color.trim())) {
        const cv = payload.color.trim().toLowerCase();
        if (s.desktopLyricColor !== cv) { s.desktopLyricColor = cv; dirty = true; }
      }
      if (dirty) store.set('settings', s);
    }
    // v5.81：渲染层已在推送桌面歌词内容（说明设置里开着桌面歌词），但窗口还没创建 / 被隐藏时兜底拉起
    try {
      const st = store.get('settings');
      if (st.desktopLyric === true && (!lyricWin || lyricWin.isDestroyed() || !lyricWin.isVisible())) {
        if (!lyricWin || lyricWin.isDestroyed()) {
          lyricLocked = !!st.desktopLyricLock;
          createLyricWindow(true);
          relayoutLyricForSettings();
        } else {
          setWinPaused(lyricWin, false, { throttle: false });
          lyricWin.showInactive();
          raiseWidgetAboveLyric();
        }
      }
    } catch { /* ignore */ }
    if (isLyricWinShown()) {
      try { lyricWin.webContents.send('desktop:update', payload); } catch { /* ignore */ }
    }
  });
  // v5.37：逐字进度单独走轻量通道；v6.3 起合并到 ≤29fps 且窗口不可见时暂停推送（恢复可见由 lastDlPayload 重建）
  dlProgressThrottle = createThrottledSender({
    intervalMs: 34,
    canSend: isLyricWinShown,
    send: (v) => { try { lyricWin.webContents.send('desktop:progress', v); } catch { /* ignore */ } },
  });
  ipcMain.on('dl:progress', (_e, p) => {
    const v = Math.max(0, Math.min(1, Number(p) || 0));
    if (lastDlPayload) lastDlPayload.progress = v;
    if (dlProgressThrottle) dlProgressThrottle.push(v);
  });
  ipcMain.on('dl:ready', () => {
    if (lyricWin && !lyricWin.isDestroyed() && lastDlPayload) {
      try { lyricWin.webContents.send('desktop:update', lastDlPayload); } catch { /* ignore */ }
    }
    pushLyricAux();
  });
  // 指针是否落在歌词文字 / 控制条上（决定窗口此刻是否接收鼠标；其余像素一律穿透）
  // v5.81：指针在悬浮组件上时桌面歌词一律保持穿透，避免歌词画布抢走组件的点击 / 拖动
  ipcMain.on('dl:hot', (_e, hot) => setLyricHot(!!hot && !cursorOverWidget()));
  // v5.15：锁定状态下指针是否落在歌词旁的解锁小按钮上
  ipcMain.on('dl:unlockHot', (_e, hot) => setLyricUnlockHot(!!hot && !cursorOverWidget()));
  // 渲染层量出的贴合尺寸：主进程按文字实际大小收紧窗口，并以水平中心为锚点伸缩
  h('dl:fit', (_e, box = {}) => {
    if (!lyricWin || lyricWin.isDestroyed()) return ok();
    const s = store.get('settings');
    const b = lyricWin.getBounds();
    // 固定位置模式：窗口边界保持不变，渲染层只在固定画布内排版
    if (s.desktopLyricFixed) return ok({ w: b.width, h: b.height, x: b.x, y: b.y, fixed: true });
    const u = unionWorkArea();
    const area = screen.getPrimaryDisplay().workArea;
    const maxW = Math.min(1280, Math.max(300, u.width - 60));
    const w = Math.max(160, Math.min(Math.round(Number(box.w) || 0), maxW));
    const hh = Math.max(36, Math.min(Math.round(Number(box.h) || 0), 420));
    if (Math.abs(b.width - w) < 2 && Math.abs(b.height - hh) < 2 && !['center', 'top', 'bottom'].includes(dlPlacement(s))) {
      return ok({ w: b.width, h: b.height, x: b.x, y: b.y });
    }
    const place = dlPlacement(s);
    let nx;
    let ny;
    if (place === 'center' || place === 'top' || place === 'bottom') {
      // 预设落点：不继承上一次被拖动或旧尺寸影响的位置，始终精确对齐所选锚点
      const nb = presetLyricBounds(place, w, hh, area);
      nx = Math.min(Math.max(nb.x, area.x), area.x + area.width - w);
      ny = Math.min(Math.max(nb.y, area.y), area.y + area.height - hh);
    } else {
      // 自由模式：以窗口中心为锚点伸缩，歌词长短变化时不再左右或上下跳动
      const cx = b.x + b.width / 2;
      const cy = b.y + b.height / 2;
      nx = Math.round(cx - w / 2);
      ny = Math.round(cy - hh / 2);
      nx = Math.min(Math.max(nx, u.x + 4), u.x + u.width - w - 4);
      ny = Math.min(Math.max(ny, u.y), u.y + u.height - hh);
    }
    if (Math.abs(b.width - w) < 1 && Math.abs(b.height - hh) < 1 && Math.abs(b.x - nx) < 1 && Math.abs(b.y - ny) < 1) {
      return ok({ w, h: hh, x: nx, y: ny });
    }
    setLyricBounds({ x: nx, y: ny, width: w, height: hh });
    return ok({ w, h: hh, x: nx, y: ny });
  });
  // 拖动歌词：按住歌词文字拖动时，渲染层按屏幕坐标把目标位置发过来
  ipcMain.on('dl:move', (_e, pos = {}) => {
    if (!lyricWin || lyricWin.isDestroyed() || lyricLocked || !lyricHot) return;
    const b = lyricWin.getBounds();
    const u = unionWorkArea();
    const nx = Math.round(Math.min(Math.max(Number(pos.x) || 0, u.x - b.width + 70), u.x + u.width - 70));
    const ny = Math.round(Math.min(Math.max(Number(pos.y) || 0, u.y - 10), u.y + u.height - 36));
    lyricDragging = true;
    try { lyricWin.setPosition(nx, ny, false); } catch { /* ignore */ }
    // 一旦手动拖动即进入「自由位置」，不再被预设锚点拉回
    const s = store.get('settings');
    if (s.desktopLyricPlacement !== 'custom') {
      s.desktopLyricPlacement = 'custom';
      s.desktopLyricPos = { x: nx, y: ny };
      store.set('settings', s);
      pushLyricAux();
    }
  });
  ipcMain.on('dl:moveEnd', () => {
    if (!lyricDragging) return;
    lyricDragging = false;
    try {
      if (lyricWin && !lyricWin.isDestroyed()) {
        const [x, y] = lyricWin.getPosition();
        const s = store.get('settings');
        s.desktopLyricPlacement = 'custom';
        s.desktopLyricPos = { x, y };
        store.set('settings', s);
      }
    } catch { /* ignore */ }
    saveDesktopPos();
  });
  ipcMain.on('dl:action', (_e, action, data) => {
    if (!lyricWin || lyricWin.isDestroyed()) return;
    switch (action) {
      case 'prev':
      case 'next':
      case 'toggle':
        if (win && !win.isDestroyed()) win.webContents.send('desktop:action', action);
        break;
      case 'unlock':
        toggleLyricLock(false);
        break;
      case 'close':
        setDesktopLyricVisible(false);
        if (win && !win.isDestroyed()) win.webContents.send('desktop:closed');
        break;
      case 'lock':
        toggleLyricLock(typeof data === 'boolean' ? data : undefined);
        break;
      case 'font':
        stepLyricScale(Number(data) || 1);
        break;
      default:
        break;
    }
  });

  // ---------- 平台账号 ----------
  h('account:status', () => ok({ accounts: accounts.status() }));
  h('account:qrStart', async (_e, platform) => ok({ qr: await accounts.qrStart(platform) }));
  h('account:qrPoll', async (_e, platform, key) => ok({ ...(await accounts.qrPoll(platform, key)), accounts: accounts.status() }));
  h('account:cookieLogin', async (_e, platform, cookie) => ok({ account: await accounts.cookieLogin(platform, cookie), accounts: accounts.status() }));
  h('account:webLogin', async (_e, platform) => ok(await openPlatformWebLogin(platform)));
  h('account:logout', (_e, platform) => ok(accounts.logout(platform)));
  h('account:playlists', async (_e, platform) => ok({ playlists: await accounts.playlists(platform) }));
  h('account:playlistSongs', async (_e, platform, id, opts) => ok(await accounts.playlistSongs(platform, id, opts || {})));
  h('account:prefetchPlaylist', async (_e, platform, id) => ok({ cached: await accounts.prefetchPlaylistSongs(platform, id) }));
  // v5.50：歌单卡片后层歌曲封面预览
  h('account:playlistPreview', async (_e, platform, id, limit, cover) => ok(await accounts.playlistPreview(platform, id, limit || 2, cover || '')));
  h('account:exportCredential', (_e, platform) => ok(accounts.exportCredential(platform)));
  h('cover:save', async (e, payload = {}) => {
    try {
      const url = String(payload.url || '');
      if (!/^https?:\/\//i.test(url)) return fail(new Error('没有可下载的封面'));
      const platform = String(payload.platform || '');
      const referer = platform === 'netease' ? 'https://music.163.com/' : platform === 'qq' ? 'https://y.qq.com/' : platform === 'bilibili' ? 'https://www.bilibili.com/' : platform === 'kugou' ? 'https://www.kugou.com/' : '';
      const item = await streamServer.fetchImage(`${url}|${referer}`, url, referer);
      const ext = item.type === 'image/png' ? '.png' : item.type === 'image/webp' ? '.webp' : item.type === 'image/gif' ? '.gif' : '.jpg';
      const rawName = `${payload.artist ? String(payload.artist) + ' - ' : ''}${payload.title || '歌曲封面'}`;
      const base = rawName.replace(/[\\/:*?"<>|\r\n]+/g, '_').trim().slice(0, 90) || '歌曲封面';
      const win = BrowserWindow.fromWebContents(e.sender) || mainWindow;
      const r = await dialog.showSaveDialog(win, {
        title: '保存歌曲封面',
        defaultPath: path.join(app.getPath('pictures'), `${base}${ext}`),
        filters: [{ name: '图片', extensions: [ext.slice(1)] }],
      });
      if (r.canceled || !r.filePath) return ok({ canceled: true });
      await fsp.writeFile(r.filePath, item.buf);
      return ok({ saved: true, path: r.filePath });
    } catch (err) {
      return fail(err);
    }
  });
  h('account:dailyRecommend', async (_e, platform, opts) => ok(await accounts.dailyRecommend(platform, opts || {})));
  h('account:radio', async (_e, platform, opts) => ok(await accounts.radio(platform, opts || {})));
  // v5.33：首页聚合（每日推荐 / 私人雷达 / 雷达歌单 / 为你推荐）与搜索页猜你喜欢
  h('home:feed', async (_e, opts) => ok(await accounts.homeFeed(opts || {})));
  h('home:maybe', async (_e, opts) => ok(await accounts.maybeLike(opts || {})));
  h('account:likeStatus', async (_e, platform, song) => ok(await accounts.likeStatus(platform, song)));
  h('account:likeStatusBatch', async (_e, platform, songs) => ok(await accounts.likeStatusBatch(platform, songs)));
  h('account:likeToggle', async (_e, platform, song, like) => ok(await accounts.toggleLike(platform, song, like)));

  // ---------- 本地音乐（v5.38） ----------
  h('local:list', () => ok(localLib.list()));
  h('local:pickFolders', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: '选择音乐文件夹（可多选）',
      properties: ['openDirectory', 'multiSelections'],
    });
    if (res.canceled || !res.filePaths || !res.filePaths.length) return ok({ canceled: true, ...localLib.list() });
    const data = await localLib.addFolders(res.filePaths);
    return ok({ canceled: false, added: res.filePaths, ...data });
  });
  h('local:addFolders', async (_e, folders) => ok(await localLib.addFolders(Array.isArray(folders) ? folders : [folders])));
  h('local:removeFolder', async (_e, dir) => ok(await localLib.removeFolder(dir)));
  h('local:rescan', () => ok(localLib.rescan()));
  h('local:remove', (_e, uid) => ok(localLib.removeTrack(uid)));
  h('local:match', async (_e, uid, force) => ok({ song: await localLib.matchOne(uid, !!force) }));
  h('local:matchMissing', () => ok(localLib.queueMissing(false)));
  h('local:openFolder', async (_e, uid) => {
    const t = localLib.findTrack(uid);
    if (t && t.filePath && fs.existsSync(t.filePath)) shell.showItemInFolder(t.filePath);
    return ok();
  });

  // ---------- 歌词 ----------
  // B 站歌词结果短期缓存（避免拖动进度 / 重载时重复请求 player/v2 与字幕）
  const biliLyricCache = new Map();
  const cacheGet = (key, ttl) => {
    const hit = biliLyricCache.get(key);
    if (hit && Date.now() - hit.at < ttl) return hit.value;
    if (hit) biliLyricCache.delete(key);
    return null;
  };
  const cacheSet = (key, value) => {
    if (biliLyricCache.size >= 120) {
      const first = biliLyricCache.keys().next().value;
      if (first !== undefined) biliLyricCache.delete(first);
    }
    biliLyricCache.set(key, { at: Date.now(), value });
  };
  h('lyric', async (_e, song) => {
    if (!song) return ok({ lyric: { lrc: '', tlyric: '' } });
    // v5.38：本地音乐——同名 .lrc / 内嵌歌词 / 已匹配歌词，缺歌词时即时触发一次跨平台匹配
    if (song.platform === 'local') {
      try {
        const uid = song.uid || ('local:' + song.id);
        const r = await localLib.lyricFor(uid);
        return ok({ lyric: { lrc: r.lrc || '', tlyric: r.tlyric || '', source: r.source || '', local: true, track: r.track || null } });
      } catch {
        return ok({ lyric: { lrc: '', tlyric: '' } });
      }
    }
    if (song.local) {
      // 已下载歌曲：优先读取同目录的 .lrc 文件，没有则回退到原平台的在线歌词
      try {
        const lrcPath = song.filePath.replace(/\.[^.\\/]+$/, '.lrc');
        const lrc = await fsp.readFile(lrcPath, 'utf8');
        if (lrc && lrc.trim()) return ok({ lyric: { lrc, tlyric: '' } });
      } catch { /* 没有同名歌词文件 */ }
    }
    // v5.71：哔哩哔哩——优先取 B 站 AI 字幕 / 人工字幕；无字幕时只按可信的视频信息严格回退，宁缺毋滥
    if (song.platform === 'bilibili') {
      const bvid = String((song.extra && song.extra.bvid) || song.id || '');
      const cidKey = String((song.extra && song.extra.cid) || '');
      const cacheKey = `bili571:${bvid}:${cidKey}`;
      const cached = cacheGet(cacheKey, 30 * 60 * 1000);
      if (cached) return ok({ lyric: cached });
      const p = providers.bilibili;
      let l = { lrc: '', tlyric: '', source: '', title: '', owner: '', tags: [], duration: 0, skipFallback: false };
      if (p && typeof p.lyric === 'function') {
        try { l = await p.lyric(song, { cookie: accounts.getCookie('bilibili') }) || l; } catch { /* ignore */ }
      }
      if (l && l.lrc && l.lrc.trim()) {
        const out = { lrc: l.lrc, tlyric: l.tlyric || '', source: l.source || 'bilibili-ai', subtitleLang: l.subtitleLang || '' };
        cacheSet(cacheKey, out);
        return ok({ lyric: out });
      }
      if (l && l.skipFallback) {
        // 教程 / 解说 / 盘点 / 超长合集 / 多首串烧：主动放弃匹配，避免提取到无关歌曲
        const empty = { lrc: '', tlyric: '', source: '', skipped: l.bad ? 'bad-video' : 'compilation' };
        cacheSet(cacheKey, empty);
        return ok({ lyric: empty });
      }
      const m = await lyricMatch.findLyricByTitle({
        title: (l && (l.title || l.videoTitle)) || song.title || '',
        artist: (l && l.owner) || song.artist || '',
        duration: Number((l && l.duration) || song.duration) || 0,
        tags: (l && Array.isArray(l.tags)) ? l.tags : [],
        strict: true,
      });
      if (m && m.ok && m.lrc) {
        const out = {
          lrc: m.lrc || '',
          tlyric: m.tlyric || '',
          source: m.source && m.source.platform ? m.source.platform : 'match',
          matched: m.source || null,
          matchedTitle: m.source ? `${m.source.title || ''} - ${m.source.artist || ''}` : '',
        };
        cacheSet(cacheKey, out);
        return ok({ lyric: out });
      }
      const empty = { lrc: '', tlyric: '', source: '', skipped: 'no-confident-match' };
      cacheSet(cacheKey, empty);
      return ok({ lyric: empty });
    }
    const p = providers[song.platform];
    if (!p || !p.lyric) return ok({ lyric: { lrc: '', tlyric: '' } });
    try {
      const l = await p.lyric(song, { cookie: accounts.getCookie(song.platform) });
      return ok({ lyric: { lrc: l.lrc || '', tlyric: l.tlyric || '' } });
    } catch {
      return ok({ lyric: { lrc: '', tlyric: '' } });
    }
  });

  // ---------- 下载 ----------
  h('downloads:list', () => ok({ tasks: downloader.list() }));
  // v5.32：下载前可选择音质档位与格式（opts: { quality, format }）
  h('downloads:add', (_e, song, opts) => ok(downloader.add(song, opts && typeof opts === 'object' ? opts : {})));
  h('downloads:pause', (_e, id) => { downloader.pause(id); return ok(); });
  h('downloads:resume', (_e, id) => { downloader.resume(id); return ok(); });
  h('downloads:cancel', (_e, id) => { downloader.cancel(id); return ok(); });
  h('downloads:retry', (_e, id) => { downloader.retry(id); return ok(); });
  h('downloads:remove', (_e, id) => { downloader.remove(id); return ok(); });
  h('downloads:clearFinished', () => { downloader.clearFinished(); return ok(); });
  h('downloads:openFolder', async (_e, filePath) => {
    if (filePath && fs.existsSync(filePath)) {
      shell.showItemInFolder(filePath);
    } else {
      await fsp.mkdir(store.get('settings').downloadDir, { recursive: true });
      await shell.openPath(store.get('settings').downloadDir);
    }
    return ok();
  });

  // ---------- 已下载曲库 ----------
  const readLibrary = () => {
    const lib = store.get('library') || [];
    const alive = lib.filter((x) => x && x.filePath && fs.existsSync(x.filePath));
    if (alive.length !== lib.length) store.set('library', alive);
    return alive;
  };
  h('library:list', () => ok({ library: readLibrary() }));
  h('library:remove', async (_e, uid, deleteFile) => {
    const lib = readLibrary();
    const target = lib.find((x) => x.uid === uid);
    if (target && deleteFile) {
      try { await fsp.rm(target.filePath, { force: true }); } catch { /* ignore */ }
      try { if (target.song?.coverFile) await fsp.rm(path.join(coversDir, target.song.coverFile), { force: true }); } catch { /* ignore */ }
    }
    // 删除文件期间可能又完成了其他下载或删除，写回时重新读取当前曲库，避免并发读改写互相覆盖
    store.set('library', readLibrary().filter((x) => x.uid !== uid));
    return ok({ library: readLibrary() });
  });
  h('library:openFolder', async (_e, filePath) => {
    if (filePath && fs.existsSync(filePath)) shell.showItemInFolder(filePath);
    else await shell.openPath(store.get('settings').downloadDir);
    return ok();
  });

  // ---------- 收藏 / 最近 / 设置 ----------
  h('db:get', () => ok({
    settings: store.get('settings'),
    favorites: store.get('favorites') || [],
    localPlaylists: normalizeLocalPlaylists(store.get('localPlaylists') || []),
    recent: store.get('recent') || [],
    history: store.get('history') || [],
    stats: normalizeStats(store.get('stats')),
  }));

  /* v5.60：听歌统计 —— 渲染层按实际播放时长增量写入；单次增量与总时长都做上限保护 */
  const statsDateKey = (ts) => {
    const d = new Date(Number(ts) || Date.now());
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };
  h('db:statsGet', () => {
    const stats = normalizeStats(store.get('stats'));
    return ok({ stats });
  });
  h('db:statsAdd', (_e, entry) => {
    if (!entry || !entry.song || !entry.song.uid) return ok({ skipped: true });
    const stats = normalizeStats(store.get('stats'));
    const song = entry.song;
    const uid = String(song.uid).slice(0, 160);
    const now = Math.max(1, Math.min(Date.now() + 60000, Number(entry.at) || Date.now()));
    const addMs = Math.max(0, Math.min(10 * 60 * 1000, Math.round(Number(entry.ms) || 0)));
    const addPlay = entry.play ? 1 : 0;
    const addDone = entry.completed ? 1 : 0;
    if (!addMs && !addPlay && !addDone) return ok({ skipped: true });
    const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);
    const platform = clean(song.platform || String(uid).split(':')[0] || 'unknown', 24).toLowerCase() || 'unknown';
    const prev = stats.songs[uid] || {
      uid,
      title: clean(song.title, 160) || '未知歌曲',
      artist: clean(song.artist, 120),
      album: clean(song.album, 120),
      platform,
      cover: clean(song.cover, 600),
      duration: Math.max(0, Math.min(86400, Math.round(Number(song.duration) || 0))),
      plays: 0,
      ms: 0,
      completed: 0,
      firstAt: now,
      lastAt: 0,
    };
    // 同一首歌可能从不同来源播放：保留最新歌名/歌手/封面，便于统计页跳转播放
    if (clean(song.title, 160)) prev.title = clean(song.title, 160);
    if (clean(song.artist, 120)) prev.artist = clean(song.artist, 120);
    if (clean(song.album, 120)) prev.album = clean(song.album, 120);
    if (clean(song.cover, 600)) prev.cover = clean(song.cover, 600);
    if (Number(song.duration) > 0) prev.duration = Math.max(0, Math.min(86400, Math.round(Number(song.duration))));
    prev.platform = platform;
    prev.plays = Math.max(0, (Number(prev.plays) || 0) + addPlay);
    prev.ms = Math.max(0, (Number(prev.ms) || 0) + addMs);
    prev.completed = Math.max(0, (Number(prev.completed) || 0) + addDone);
    if (!prev.firstAt || now < prev.firstAt) prev.firstAt = now;
    prev.lastAt = Math.max(Number(prev.lastAt) || 0, now);
    stats.songs[uid] = prev;
    stats.totalMs += addMs;
    stats.totalPlays += addPlay;
    stats.completedPlays += addDone;
    if (!stats.firstAt || now < stats.firstAt) stats.firstAt = now;
    stats.lastAt = Math.max(Number(stats.lastAt) || 0, now);
    const dayKey = statsDateKey(now);
    const day = stats.daily[dayKey] || { ms: 0, plays: 0 };
    day.ms += addMs;
    day.plays += addPlay;
    stats.daily[dayKey] = day;
    const pf = stats.platforms[platform] || { ms: 0, plays: 0 };
    pf.ms += addMs;
    pf.plays += addPlay;
    stats.platforms[platform] = pf;
    const hour = new Date(now).getHours();
    stats.hoursMs[hour] = (stats.hoursMs[hour] || 0) + addMs;
    stats.hoursPlays[hour] = (stats.hoursPlays[hour] || 0) + addPlay;
    stats.updatedAt = now;
    store.set('stats', stats);
    return ok({
      totalMs: stats.totalMs,
      totalPlays: stats.totalPlays,
      completedPlays: stats.completedPlays,
      firstAt: stats.firstAt,
      lastAt: stats.lastAt,
    });
  });
  h('db:statsReset', () => {
    const stats = normalizeStats(null);
    store.set('stats', stats);
    return ok({ stats });
  });

  // v6.0：个人音乐库跨端同步 / 备份导出导入
  const libSyncStatus = () => {
    const cur = store.get('settings') || {};
    const ls = cur.librarySync || {};
    return {
      dir: ls.dir || '',
      auto: ls.auto !== false,
      lastSyncAt: Number(ls.lastSyncAt) || 0,
      counts: librarySync.summarize(librarySync.buildPayload(store)),
    };
  };
  const libSyncMergeIncoming = (incoming) => {
    const payload = incoming && typeof incoming === 'object' ? incoming : {};
    const picked = {
      favorites: Array.isArray(payload.favorites) ? payload.favorites : [],
      localPlaylists: Array.isArray(payload.localPlaylists) ? payload.localPlaylists : [],
      recent: Array.isArray(payload.recent) ? payload.recent : [],
      history: Array.isArray(payload.history) ? payload.history : [],
    };
    return picked;
  };
  h('library-sync:status', () => ok(libSyncStatus()));
  h('library-sync:pickDir', async () => {
    const cur = store.get('settings') || {};
    const res = await dialog.showOpenDialog(win, {
      title: '选择同步文件夹（可放在 OneDrive / 坚果云 / 网盘同步目录）',
      defaultPath: (cur.librarySync && cur.librarySync.dir) || app.getPath('documents'),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) return ok({ canceled: true, ...libSyncStatus() });
    const settings = normalizeSettings({
      ...cur,
      librarySync: { ...(cur.librarySync || {}), dir: res.filePaths[0], auto: true },
    }, DEFAULTS.settings);
    store.set('settings', settings);
    return ok({ ...libSyncStatus(), settings });
  });
  h('library-sync:disconnect', () => {
    const cur = store.get('settings') || {};
    const settings = normalizeSettings({ ...cur, librarySync: { ...(cur.librarySync || {}), dir: '' } }, DEFAULTS.settings);
    store.set('settings', settings);
    return ok({ ...libSyncStatus(), settings });
  });
  h('library-sync:setAuto', (_e, on) => {
    const cur = store.get('settings') || {};
    const settings = normalizeSettings({ ...cur, librarySync: { ...(cur.librarySync || {}), auto: !!on } }, DEFAULTS.settings);
    store.set('settings', settings);
    return ok({ ...libSyncStatus(), settings });
  });
  h('library-sync:now', async (_e, payload) => {
    const cur = store.get('settings') || {};
    const ls = cur.librarySync || {};
    const incoming = libSyncMergeIncoming(payload);
    if (!ls.dir) {
      const merged = librarySync.mergeLibrary(librarySync.buildPayload(store), incoming);
      librarySync.applyMerged(store, merged, normalizeLocalPlaylists);
      return ok({ ok: true, localOnly: true, merged, counts: librarySync.summarize(merged), ...libSyncStatus() });
    }
    const r = await librarySync.syncWithDir(ls.dir, store, incoming);
    if (!r.ok) return ok({ ok: false, error: r.error || '同步失败', ...libSyncStatus() });
    librarySync.applyMerged(store, r.merged, normalizeLocalPlaylists);
    const now = Date.now();
    const settings = normalizeSettings({ ...cur, librarySync: { ...ls, lastSyncAt: now } }, DEFAULTS.settings);
    store.set('settings', settings);
    return ok({ ok: true, dir: ls.dir, filePath: r.filePath, merged: r.merged, counts: r.counts, syncedAt: now, fileExisted: r.fileExisted, ...libSyncStatus() });
  });
  h('library-sync:export', async (_e, payload) => {
    const d = new Date();
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    const res = await dialog.showSaveDialog(win, {
      title: '导出 Fairy Music 音乐库备份',
      defaultPath: path.join(app.getPath('documents'), `fairy-music-library-${stamp}.json`),
      filters: [{ name: 'Fairy Music 音乐库备份', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePath) return ok({ canceled: true });
    const merged = librarySync.mergeLibrary(librarySync.buildPayload(store), libSyncMergeIncoming(payload));
    const out = { schema: librarySync.SYNC_SCHEMA, updatedAt: Date.now(), ...merged };
    await librarySync.writeJsonAtomic(res.filePath, out);
    return ok({ ok: true, filePath: res.filePath, counts: librarySync.summarize(out) });
  });
  h('library-sync:import', async (_e, payload) => {
    const res = await dialog.showOpenDialog(win, {
      title: '导入 Fairy Music 音乐库备份',
      defaultPath: app.getPath('documents'),
      properties: ['openFile'],
      filters: [{ name: 'Fairy Music 音乐库备份', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) return ok({ canceled: true });
    const data = await librarySync.readJson(res.filePaths[0]);
    if (!data) return ok({ ok: false, error: '备份文件格式不正确，无法导入', ...libSyncStatus() });
    let merged = librarySync.mergeLibrary(librarySync.buildPayload(store), data);
    merged = librarySync.mergeLibrary(merged, libSyncMergeIncoming(payload));
    librarySync.applyMerged(store, merged, normalizeLocalPlaylists);
    return ok({ ok: true, filePath: res.filePaths[0], merged, counts: librarySync.summarize(merged), ...libSyncStatus() });
  });
  h('library-sync:openDir', async () => {
    const cur = store.get('settings') || {};
    const dir = (cur.librarySync && cur.librarySync.dir) || '';
    if (!dir) return ok({ ok: false, error: '尚未选择同步文件夹' });
    const err = await shell.openPath(dir);
    return ok({ ok: !err, error: err || '' });
  });

  // v5.59.3：本地自建歌单保存（整表校验后落盘，返回归一化结果供渲染层同步）
  h('db:localPlaylistsSave', (_e, list) => {
    const localPlaylists = normalizeLocalPlaylists(list);
    store.set('localPlaylists', localPlaylists);
    return ok({ localPlaylists });
  });

  /* v5.36：历史听歌（带来源：来自哪个歌单 / 每日推荐 / 搜索等），最新在前，最多保留 settings.historyMax 条 */
  h('db:historyAdd', (_e, entry) => {
    if (!entry || !entry.song || !entry.song.uid) return ok({ history: store.get('history') || [] });
    const max = Math.max(100, Math.min(3000, Number(store.get('settings').historyMax) || 1000));
    let history = Array.isArray(store.get('history')) ? store.get('history') : [];
    const uid = String(entry.song.uid);
    // 同一首歌连续播放只更新时间与来源，不刷屏；不同来源重复出现则保留最新一条
    history = history.filter((x) => x && x.uid !== uid);
    history.unshift({
      uid,
      song: entry.song,
      at: Number(entry.at) || Date.now(),
      src: entry.src && typeof entry.src === 'object' ? {
        type: String(entry.src.type || 'single').slice(0, 24),
        id: String(entry.src.id || '').slice(0, 120),
        name: String(entry.src.name || '').slice(0, 120),
        platform: String(entry.src.platform || entry.song.platform || '').slice(0, 24),
      } : { type: 'single', id: '', name: '单曲播放', platform: String(entry.song.platform || '') },
    });
    if (history.length > max) history = history.slice(0, max);
    store.set('history', history);
    return ok({ history });
  });
  h('db:historyRemove', (_e, uid) => {
    const list = Array.isArray(uid) ? uid.map((x) => String(x)) : [String(uid)];
    const drop = new Set(list);
    const history = (store.get('history') || []).filter((x) => x && !drop.has(String(x.uid)));
    store.set('history', history);
    return ok({ history });
  });
  h('db:historyClear', () => { store.set('history', []); return ok({ history: [] }); });

  h('db:favToggle', (_e, song) => {
    let favs = store.get('favorites') || [];
    const exists = favs.some((x) => x.uid === song.uid);
    if (exists) favs = favs.filter((x) => x.uid !== song.uid);
    else favs = [song, ...favs];
    store.set('favorites', favs);
    return ok({ favorites: favs, favorited: !exists });
  });

  h('db:recentAdd', (_e, song) => {
    let recent = store.get('recent') || [];
    recent = recent.filter((x) => x.uid !== song.uid);
    recent.unshift(song);
    if (recent.length > 100) recent = recent.slice(0, 100);
    store.set('recent', recent);
    return ok({ recent });
  });
  h('db:recentClear', () => { store.set('recent', []); return ok(); });

  h('db:recentSearchAdd', (_e, keyword) => {
    const kw = String(keyword || '').trim();
    if (!kw) return ok({ recentSearches: store.get('settings').recentSearches });
    const settings = store.get('settings');
    let list = (settings.recentSearches || []).filter((x) => x !== kw);
    list.unshift(kw);
    list = list.slice(0, 12);
    settings.recentSearches = list;
    store.set('settings', settings);
    return ok({ recentSearches: list });
  });
  h('db:recentSearchClear', () => {
    const settings = store.get('settings');
    settings.recentSearches = [];
    store.set('settings', settings);
    return ok({ recentSearches: [] });
  });

  h('settings:set', async (_e, patch) => {
    // 先完成异步目录创建，再同步读取-合并-写回，避免并发设置互相覆盖（例如选目录时同时切主题）
    if (patch && typeof patch.downloadDir === 'string' && patch.downloadDir) {
      await fsp.mkdir(patch.downloadDir, { recursive: true });
    }
    const cur = store.get('settings');
    const merged = { ...cur, ...(patch || {}) };
    const settings = normalizeSettings(merged, DEFAULTS.settings);
    store.set('settings', settings);
    refreshTrayMenu();
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'smartResource') && governor) {
      try { governor.setEnabled(settings.smartResource !== false); } catch { /* ignore */ }
    }
    // v5.53：主题色 / 字体 / 明暗等设置变更后，立即同步到托盘面板与桌面小组件
    try { pushTrayPanelState(); } catch { /* ignore */ }
    try { pushWidgetState(); } catch { /* ignore */ }
    return ok({ settings });
  });

  h('settings:pickDir', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: '选择下载目录',
      defaultPath: store.get('settings').downloadDir,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths?.[0]) return ok({ canceled: true, settings: store.get('settings') });
    const settings = { ...store.get('settings'), downloadDir: res.filePaths[0] };
    store.set('settings', settings);
    return ok({ settings });
  });

  // ---------- 音频输出（WASAPI 独占助手） ----------
  app.on('before-quit', () => { try { if (audioHost) audioHost.stopWatch(); } catch { /* ignore */ } });
  h('audio:devices', async () => {
    if (!audioHost.available) return ok({ devices: [], available: false });
    // v6.0：首次读取时同时启动设备监听（输出设备插拔 / 默认设备切换时通知渲染层）
    if (!deviceWatchStarted) {
      deviceWatchStarted = true;
      audioHost.startWatch(() => {
        try {
          for (const w of BrowserWindow.getAllWindows()) {
            if (!w.isDestroyed()) w.webContents.send('audio:devices-changed');
          }
        } catch { /* ignore */ }
      });
    }
    const devices = await audioHost.listDevices();
    return ok({ devices, available: true });
  });

  // v6.0：Peace / Equalizer APO 设备调音方案扫描与导入（只读本机配置，不改动 Peace 文件）
  h('audio:peaceScan', async (_e, opts = {}) => {
    try {
      const r = peaceEq.scanPeaceDir(String(opts.dir || ''), Array.isArray(opts.extraDirs) ? opts.extraDirs : []);
      return ok({ dirs: r.dirs, presets: r.presets, errors: r.errors });
    } catch (err) {
      return ok({ dirs: [], presets: [], errors: [(err && err.message) || '读取 Peace 配置失败'] });
    }
  });

  h('audio:peaceImport', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: '导入 Peace / Equalizer APO 调音方案',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Peace / APO 调音方案 (.peace / .txt)', extensions: ['peace', 'txt'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    if (res.canceled || !res.filePaths || !res.filePaths.length) return ok({ canceled: true, presets: [], errors: [] });
    const presets = [];
    const errors = [];
    for (const fp of res.filePaths) {
      try {
        const list = peaceEq.parseImportedFile(fp);
        if (!list.length) errors.push(`${require('node:path').basename(fp)}: 没有可用的均衡滤波段`);
        presets.push(...list);
      } catch (err) {
        errors.push(`${require('node:path').basename(fp)}: ${(err && err.message) || '解析失败'}`);
      }
    }
    return ok({ canceled: false, presets, errors });
  });

  // v6.0：OPRA 开源耳机方案库搜索（按耳机型号搜索；首次搜索下载并缓存，支持中文品牌名）
  h('audio:opraSearch', async (_e, opts = {}) => {
    try {
      const r = await opraEq.search(app.getPath('userData'), {
        query: String(opts.query || ''),
        limit: Number(opts.limit) || 36,
        force: !!opts.force,
      });
      return ok(r);
    } catch (err) {
      return ok({ ok: false, query: String(opts.query || ''), items: [], total: 0, error: (err && err.message) || '在线方案库暂时不可用' });
    }
  });

  h('audio:exclusiveStart', async (_e, opts = {}) => {
    const rawUrl = String(opts.url || '');
    let filePath = String(opts.filePath || '');
    if (!filePath && rawUrl) {
      try { filePath = streamServer.resolveFileUrl(rawUrl) || ''; } catch { filePath = ''; }
    }
    if (filePath && !fs.existsSync(filePath)) filePath = '';
    const info = await audioHost.start({
      deviceId: String(opts.deviceId || ''),
      url: rawUrl,
      filePath,
      mode: opts.mode === 'shared' ? 'shared' : 'exclusive',
      volume: Number(opts.volume),
      start: Number(opts.start) || 0,
      paused: !!opts.paused,
      meta: opts.meta && typeof opts.meta === 'object' ? opts.meta : null,
      mirrorDeviceId: String(opts.mirrorDeviceId || ''),
      channels: [2, 4, 6, 8].includes(Number(opts.channels)) ? Number(opts.channels) : 0,
    });
    return ok({ info });
  });

  h('audio:exclusiveControl', async (_e, { action, value } = {}) => {
    switch (action) {
      case 'pause':
        audioHost.pause();
        return ok();
      case 'resume':
        audioHost.resume();
        return ok();
      case 'volume':
        audioHost.setVolume(value);
        return ok();
      case 'seek': {
        const okSeek = await audioHost.seek(value);
        return ok({ seeked: okSeek });
      }
      case 'stop':
        audioHost.stop('STOPPED');
        return ok();
      default:
        throw new Error('未知的音频控制命令');
    }
  });

  // ---------- 主题皮肤（v5.38：Poweramp 风格皮肤导入） ----------
  h('themes:pickSkin', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: '导入扁平风主题皮肤',
      properties: ['openFile'],
      filters: [
        { name: '主题皮肤 (json / zip / apk / xml)', extensions: ['json', 'zip', 'apk', 'xml'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) return ok({ canceled: true });
    try {
      const skin = await powerampSkin.parseSkinFile(res.filePaths[0]);
      return ok({ canceled: false, skin });
    } catch (err) {
      throw new Error((err && err.message) || '解析皮肤失败');
    }
  });

  h('open:external', async (_e, url) => {
    if (!/^https?:\/\//i.test(url || '')) throw new Error('无效的链接');
    await shell.openExternal(url);
    return ok();
  });

  // v5.92：分享歌曲复制文案 / 链接（由主进程写系统剪贴板，窗口失焦时也能复制成功）
  h('clipboard:write', (_e, text) => {
    clipboard.writeText(String(text || ''));
    return ok();
  });

  // v5.93：一起听进行中时保持渲染进程全速运行（最小化/托盘不节流、不清理低内存），退出房间后恢复原后台策略
  ipcMain.on('together:active', (ev, active) => {
    try {
      if (win && !win.isDestroyed() && ev.sender !== win.webContents) return;
      const on = !!active;
      if (togetherActive === on) return;
      togetherActive = on;
      applyBackgroundThrottle();
      if (!inBackground) return;
      const s = (store && store.get('settings')) || {};
      const lowMemory = s.backgroundLowMemory !== false && !togetherActive;
      sendToWin('bg:change', {
        active: true,
        reason: bgReason || 'background',
        lowMemory,
        hidden: (bgReason || 'background') === 'tray',
        keepPlatforms: trayKeepSettings(),
        hasDesktopLyric: !!(lyricWin && !lyricWin.isDestroyed() && lyricWin.isVisible()),
      });
      scheduleBackgroundTrim(lowMemory);
      try { if (governor) governor.setBackground(!togetherActive); } catch { /* ignore */ }
    } catch { /* ignore */ }
  });

  // ---------- 窗口控制 ----------
  h('win:min', () => { win?.minimize(); return ok(); });
  // v5.72：主题切换后同步窗口底色，避免缩放窗口时露出旧底色
  ipcMain.on('win:setBg', (_e, color) => {
    try {
      if (win && !win.isDestroyed() && /^#[0-9a-fA-F]{6}$/.test(String(color || ''))) win.setBackgroundColor(String(color));
    } catch { /* ignore */ }
  });
  h('win:maxToggle', () => {
    if (!win) return ok();
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
    return ok();
  });
  h('win:close', () => { win?.close(); return ok(); });
  h('win:isMax', () => ok({ maximized: !!win?.isMaximized() }));

  /* v5.26：托盘迷你播放器面板 IPC（任务栏方形面板与托盘经典面板共用，仅接受这两个面板窗口发来的控制） */
  const isMiniPanelSender = (sender) => !!(
    (trayPanel && !trayPanel.isDestroyed() && sender === trayPanel.webContents) ||
    (trayClassic && !trayClassic.isDestroyed() && sender === trayClassic.webContents)
  );
  h('trayPanel:getState', (e) => {
    if (!isMiniPanelSender(e.sender)) return ok({});
    return ok(buildTrayPanelState());
  });
  h('trayPanel:control', (e, action) => {
    if (!isMiniPanelSender(e.sender)) return ok({ ignored: true });
    const act = String(action || '');
    if (act === 'open-main') { hideAllMiniPanels(); showMainWindow(); }
    else if (act === 'close-panel') {
      if (trayPanel && !trayPanel.isDestroyed() && e.sender === trayPanel.webContents) hideTrayPanel();
      else if (trayClassic && !trayClassic.isDestroyed() && e.sender === trayClassic.webContents) hideClassicTray();
    }
    else if (act === 'quit') { hideAllMiniPanels(); quitApp(); }
    else if (act === 'prev' || act === 'next' || act === 'play-pause' || act === 'fav-current' || act === 'like-platform' || act === 'like-both') {
      if (win && !win.isDestroyed() && win.webContents) win.webContents.send('tray:action', { type: act });
    }
    return ok();
  });

  /* v5.39：桌面悬浮小组件 IPC（插件通过 window.sona.widget 调用；仅接受小组件窗口自身发来的控制） */
  h('widget:setEnabled', (e, on) => {
    const s = store.get('settings');
    s.desktopWidget = !!on;
    store.set('settings', s);
    if (!on) { widgetDismissed = false; hideWidget(); }
    else {
      widgetDismissed = false;
      // v5.59：开启后立即可见，不再要求先收进后台
      showWidget();
    }
    return ok({
      enabled: !!on,
      settings: {
        desktopWidget: s.desktopWidget === true,
        widgetOpacity: Number.isFinite(Number(s.widgetOpacity)) ? Math.max(0.55, Math.min(1, Number(s.widgetOpacity))) : 1,
        widgetW: widgetSize().width,
        widgetH: widgetSize().height,
        widgetStyle: s.widgetStyle === 'immersive' ? 'immersive' : 'card',
      },
    });
  });
  h('widget:setOptions', (e, opts) => {
    const s = store.get('settings');
    const o = opts && typeof opts === 'object' ? opts : {};
    if (o.style === 'card' || o.style === 'immersive') {
      s.widgetStyle = o.style;
      store.set('settings', s);
    }
    if (o.opacity != null) {
      const op = Math.max(0.55, Math.min(1, Number(o.opacity)));
      if (Number.isFinite(op)) {
        s.widgetOpacity = op;
        store.set('settings', s);
        if (widgetWin && !widgetWin.isDestroyed()) { try { widgetWin.setOpacity(op); } catch { /* ignore */ } }
      }
    }
    if (o.preset && WIDGET_PRESETS[o.preset]) {
      const [w, h] = WIDGET_PRESETS[o.preset];
      s.widgetW = w; s.widgetH = h;
      store.set('settings', s);
      if (widgetWin && !widgetWin.isDestroyed()) {
        const b = widgetWin.getBounds();
        setWidgetBoundsClamped({ x: b.x, y: b.y, width: w, height: h });
      }
      sendToWin('widget:size', { width: s.widgetW, height: s.widgetH });
    } else if (o.width != null) {
      const cur = widgetSize();
      const size = clampWidgetSize(o.width, o.height != null ? o.height : cur.height);
      s.widgetW = size.width; s.widgetH = size.height;
      store.set('settings', s);
      if (widgetWin && !widgetWin.isDestroyed()) {
        const b = widgetWin.getBounds();
        setWidgetBoundsClamped({ x: b.x, y: b.y, width: size.width, height: size.height });
      }
      sendToWin('widget:size', size);
    }
    if (o.resetPos) {
      delete s.widgetBounds;
      s.widgetW = WIDGET_W; s.widgetH = WIDGET_H;
      store.set('settings', s);
      if (widgetWin && !widgetWin.isDestroyed()) {
        try {
          const wa = screen.getPrimaryDisplay().workArea;
          setWidgetBoundsClamped({ width: WIDGET_W, height: WIDGET_H, x: wa.x + wa.width - WIDGET_W - 24, y: wa.y + wa.height - WIDGET_H - 24 });
        } catch { /* ignore */ }
      }
      sendToWin('widget:size', { width: WIDGET_W, height: WIDGET_H });
    }
    pushWidgetState();
    scheduleWidgetTextSample(220);
    return ok({ settings: { desktopWidget: s.desktopWidget === true, widgetOpacity: Number.isFinite(Number(s.widgetOpacity)) ? Number(s.widgetOpacity) : 1, widgetW: widgetSize().width, widgetH: widgetSize().height, widgetStyle: s.widgetStyle === 'immersive' ? 'immersive' : 'card' } });
  });
  h('widget:getState', (e) => {
    if (!widgetWin || widgetWin.isDestroyed() || e.sender !== widgetWin.webContents) return ok({});
    return ok(buildWidgetState());
  });
  h('widget:control', (e, action, value) => {
    if (!widgetWin || widgetWin.isDestroyed() || e.sender !== widgetWin.webContents) return ok({ ignored: true });
    const act = String(action || '');
    if (act === 'open-main') { widgetDismissed = false; showMainWindow(); }
    else if (act === 'quit') { quitApp(); }
    else if (act === 'hide-widget') { widgetDismissed = true; hideWidget(); }
    else if (act === 'open-main' || act === 'toggle-open-main') { widgetDismissed = false; showMainWindow(); }
    else if (act === 'preset-size' && WIDGET_PRESETS[value]) {
      const [w, h] = WIDGET_PRESETS[value];
      const s = store.get('settings');
      s.widgetW = w; s.widgetH = h;
      store.set('settings', s);
      if (widgetWin && !widgetWin.isDestroyed()) {
        const b = widgetWin.getBounds();
        setWidgetBoundsClamped({ x: b.x, y: b.y, width: w, height: h });
      }
      sendToWin('widget:size', { width: w, height: h });
      pushWidgetState();
    }
    else if (act === 'prev' || act === 'next' || act === 'play-pause' || act === 'fav-current' || act === 'shuffle-toggle' || act === 'repeat-cycle' || act === 'mute-toggle' || act === 'set-volume') {
      if (win && !win.isDestroyed() && win.webContents) {
        const payload = { type: act };
        if (act === 'set-volume') payload.value = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
        win.webContents.send('tray:action', payload);
      }
    }
    return ok();
  });
  /* v5.59：自绘拖动（无系统边框方框）与自由调整大小 */
  ipcMain.on('widget:drag', (e, phase) => {
    if (!widgetWin || widgetWin.isDestroyed() || e.sender !== widgetWin.webContents) return;
    const now = Date.now();
    if (phase === 'start') {
      try { widgetDrag = { cx: screen.getCursorScreenPoint().x, cy: screen.getCursorScreenPoint().y, bounds: widgetWin.getBounds(), at: now }; } catch { widgetDrag = null; }
    } else if (now - (widgetMoveTimer || 0) < 16) {
      // 16ms 节流
    } else if (widgetDrag) {
      widgetMoveTimer = now;
      try {
        const p = screen.getCursorScreenPoint();
        const nx = widgetDrag.bounds.x + (p.x - widgetDrag.cx);
        const ny = widgetDrag.bounds.y + (p.y - widgetDrag.cy);
        widgetWin.setBounds({ x: Math.round(nx), y: Math.round(ny), width: widgetDrag.bounds.width, height: widgetDrag.bounds.height });
      } catch { /* ignore */ }
    }
  });
  ipcMain.on('widget:dragEnd', (e) => {
    if (!widgetWin || widgetWin.isDestroyed() || e.sender !== widgetWin.webContents) return;
    // 放置后吸附到当前显示器工作区并保存位置
    try {
      const b = widgetWin.getBounds();
      setWidgetBoundsClamped(b);
    } catch { /* ignore */ }
    widgetDrag = null;
    saveWidgetBounds();
    scheduleWidgetTextSample(240);
  });
  ipcMain.on('widget:resize', (e, phase) => {
    if (!widgetWin || widgetWin.isDestroyed() || e.sender !== widgetWin.webContents) return;
    const now = Date.now();
    if (phase === 'start') {
      try { widgetResize = { cx: screen.getCursorScreenPoint().x, cy: screen.getCursorScreenPoint().y, bounds: widgetWin.getBounds(), at: now }; } catch { widgetResize = null; }
    } else if (phase === 'move') {
      if (!widgetResize || now - widgetResize.at < 16) return;
      widgetResize.at = now;
      try {
        const p = screen.getCursorScreenPoint();
        const size = clampWidgetSize(widgetResize.bounds.width + (p.x - widgetResize.cx), widgetResize.bounds.height + (p.y - widgetResize.cy));
        setWidgetBoundsClamped({ x: widgetResize.bounds.x, y: widgetResize.bounds.y, width: size.width, height: size.height });
      } catch { /* ignore */ }
    } else if (phase === 'end') {
      widgetResize = null;
      saveWidgetSize();
      pushWidgetState();
      scheduleWidgetTextSample(240);
    }
  });

  /* v5.59：渲染层上报当前主题风格 / 明暗 / 主题色解析快照，立即同步托盘迷你播放器 */
  ipcMain.on('tray:theme', (e, payload) => {
    if (!win || win.isDestroyed() || e.sender !== win.webContents) return;
    const info = normalizeTrayThemeInfo(payload);
    if (!info) return;
    trayThemeInfo = info;
    refreshTrayMenu();
    pushTrayPanelState();
    pushWidgetState(); // v5.58：悬浮小组件同步主题变化
  });

  /* v5.26：渲染层同步当前播放状态（驱动托盘提示文字与迷你播放器面板） */
  ipcMain.on('tray:state', (e, payload) => {
    if (!win || win.isDestroyed() || e.sender !== win.webContents) return;
    if (!payload || typeof payload !== 'object') return;
    trayPlayback = {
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
    const sig = trayMetaSignature(trayPlayback);
    if (sig !== lastTrayMetaSig) {
      // 切歌 / 播放暂停 / 收藏爱心 / 模式 / 歌词开关变化：立即刷新托盘 tooltip 与可见面板（零延迟反馈）
      lastTrayMetaSig = sig;
      if (trayMenuTimer) { clearTimeout(trayMenuTimer); trayMenuTimer = 0; }
      applyTrayMenu();
    } else {
      // 纯进度变化：由面板本地 250ms 时钟补间显示，这里只做 2s 低频对时，消除每秒十几次的无效 IPC
      if (widgetStateThrottle) widgetStateThrottle.push(1);
      if (trayPanelProgressThrottle) trayPanelProgressThrottle.push(1);
    }
  });

  /* v5.59：超级性能模式 —— 进程资源读数与应用重启 */
  h('perf:metrics', async (e) => {
    let memoryMB = 0, rendererMB = 0, mainMB = 0, cpu = 0;
    const procs = [];
    try {
      for (const m of app.getAppMetrics()) {
        const mem = Math.round(((m.memory && (m.memory.workingSetSize || m.memory.privateBytes)) || 0) / 1024);
        const c = Number((m.cpu && m.cpu.percentCPUUsage) || 0);
        memoryMB += mem;
        cpu += c;
        if (m.type === 'Tab' || m.type === 'renderer') rendererMB += mem;
        if (m.type === 'Browser') mainMB += mem;
        procs.push({ type: m.type || m.serviceName || 'process', pid: m.pid, memoryMB: mem, cpu: Math.round(c * 10) / 10 });
      }
    } catch { /* ignore */ }
    let heapMB = 0;
    try { heapMB = (e && e.sender) ? await e.sender.executeJavaScript('(performance && performance.memory) ? Math.round(performance.memory.usedJSHeapSize/1048576) : 0', true).catch(() => 0) : 0; } catch { heapMB = 0; }
    return ok({ memoryMB, rendererMB, mainMB, heapMB, cpu: Math.round(cpu * 10) / 10, processes: procs, superPerfBoot: superPerfBoot || gpuFallbackActive, gpuAccelerated: !gpuFallbackActive, gpuFallback: gpuFallbackActive, totalMB: Math.round((process.memoryUsage().rss || 0) / 1048576), resource: governor ? governor.getStatus() : null,
      boot: {
        bootMs: lastBootStats ? lastBootStats.bootMs : (mainShownAt ? mainShownAt - BOOT_START_MS : 0),
        paintMs: mainPaintAt ? mainPaintAt - BOOT_START_MS : 0,
        rendererMs: rendererReadyAt ? rendererReadyAt - BOOT_START_MS : 0,
        lastBootMs: (store.get('bootStats') || {}).bootMs || 0,
        forcedReveal: lastBootStats ? lastBootStats.bootMs >= 2400 : false,
      } });
  });
  h('resource:get', () => ok({ status: governor ? governor.getStatus() : null }));
  h('perf:relaunch', () => {
    try { app.relaunch(); } catch { /* ignore */ }
    setTimeout(() => { try { app.exit(0); } catch { /* ignore */ } }, 120);
    return ok();
  });
}

app.on('before-quit', () => {
  appQuitting = true;
  clearTimeout(trayPanelParkDisposeTimer);
  trayPanelParkDisposeTimer = 0;
  clearTimeout(gpuCleanClearTimer);
  gpuCleanClearTimer = 0;
  for (const t of [audioPosThrottle, downloadsThrottle, localProgressThrottle, widgetStateThrottle, trayPanelProgressThrottle, dlProgressThrottle]) {
    try { if (t) t.dispose(); } catch { /* ignore */ }
  }
  try { stopTrayHoverWatch(); } catch { /* ignore */ }
  try { stopTaskbarHelper(); } catch { /* ignore */ }
  clearTimeout(trayMenuTimer);
  clearTimeout(bgTrimTimer);
  clearTimeout(bgTrimTimer2);
  trayMenuTimer = 0;
  bgTrimTimer = 0;
  bgTrimTimer2 = 0;
  clearTimeout(governorTrimTimer);
  governorTrimTimer = 0;
  try { if (governor) governor.stop(); } catch { /* ignore */ }
  try { if (tray) { tray.destroy(); tray = null; } } catch { /* ignore */ }
  try { if (trayPanel && !trayPanel.isDestroyed()) trayPanel.destroy(); } catch { /* ignore */ }
  trayPanel = null;
  try { if (trayClassic && !trayClassic.isDestroyed()) trayClassic.destroy(); } catch { /* ignore */ }
  trayClassic = null;
  try { if (widgetWin && !widgetWin.isDestroyed()) widgetWin.destroy(); } catch { /* ignore */ }
  widgetWin = null;
  clearTimeout(widgetMoveTimer);
  widgetMoveTimer = 0;
  try { globalShortcut.unregisterAll(); } catch { /* ignore */ }
  try { if (lyricWin && !lyricWin.isDestroyed()) lyricWin.destroy(); } catch { /* ignore */ }
  try { audioHost?.dispose(); } catch { /* ignore */ }
  try { store?.saveNow(); } catch { /* ignore */ }
});

app.on('window-all-closed', () => {
  app.quit();
});