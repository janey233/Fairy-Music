'use strict';
// 第二阶段按 IPC 域行为等价拆分自 main/main.js registerIpc：应用启动信息、自动更新、设置、主题、外部链接/剪贴板与性能资源 IPC。
// 通道注册数：17。原 registerIpc 的局部 helper 通过 ctx.ipc 共享，节流引用挂回 ctx。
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
const { defaultExportName, writeDiagnosticZip, redactText } = require('./diag-log');

function readRuntimeFingerprint() {
  try {
    const base = path.join(process.resourcesPath || '', 'update-base.json');
    if (fs.existsSync(base)) {
      const j = JSON.parse(fs.readFileSync(base, 'utf8'));
      if (j && j.runtimeHash) return String(j.runtimeHash);
    }
  } catch { /* ignore */ }
  try {
    const rel = path.join(__dirname, '..', 'release', 'manifest.json');
    if (fs.existsSync(rel)) {
      const j = JSON.parse(fs.readFileSync(rel, 'utf8'));
      if (j && j.runtimeHash) return String(j.runtimeHash);
    }
  } catch { /* ignore */ }
  return '';
}

function collectDiagSummary(ctx, app) {
  let enabledPlugins = null;
  try {
    const list = ctx.plugins && typeof ctx.plugins.list === 'function' ? ctx.plugins.list() : [];
    enabledPlugins = list.filter((p) => p && p.enabled).length;
  } catch { /* ignore */ }
  let theme = '';
  let themeColor = '';
  try {
    const s = (ctx.store && ctx.store.get('settings')) || {};
    theme = String(s.theme || 'dark') + ' / ' + String(s.themeStyle || 'glass') + (s.themeStyle === 'flat' ? ' / ' + String(s.flatSkin || 'sand') : '');
    themeColor = String(s.themeColor || '');
  } catch { /* ignore */ }
  let cpuModel = '';
  try { cpuModel = (os.cpus()[0] && os.cpus()[0].model) || ''; } catch { /* ignore */ }
  return {
    appVersion: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    isPackaged: app.isPackaged,
    osVersion: `${os.type()} ${os.release()} (${os.version ? os.version() : ''})`.trim(),
    cpuModel,
    cpuCores: (os.availableParallelism && os.availableParallelism()) || os.cpus().length,
    totalMem: os.totalmem(),
    freeMem: os.freemem(),
    electron: process.versions.electron || '',
    chrome: process.versions.chrome || '',
    node: process.versions.node || '',
    v8: process.versions.v8 || '',
    runtimeFingerprint: readRuntimeFingerprint(),
    gpuFallback: !!(ctx.gpuFallbackActive || ctx.bootGpuFallback),
    gpuReason: (ctx.gpuFallbackActive ? (ctx.gpuFallbackReason || '运行期 GPU 崩溃后降级') : (ctx.bootGpuFallback ? '启动保护期软件渲染' : '')),
    audioOutputMode: ctx.diagAudioMode || '共享输出 / 未播放（WebAudio 或系统混音器）',
    enabledPlugins,
    theme,
    themeColor: redactText(themeColor),
    logsDir: ctx.diag && ctx.diag.dir ? ctx.diag.dir : '',
  };
}

function registerSystemIpc(ctx) {
  const h = ctx.ipc.h;
h('app:bootstrap', () => ctx.ok({
    port: ctx.streamServer.port,
    base: ctx.streamServer.base,
    version: app.getVersion(),
    downloadDir: ctx.store.get('settings').downloadDir,
    glass: ctx.glassEnabled,
    accounts: ctx.accounts ? ctx.accounts.status() : {},
    qualityTiers: PLATFORMS,
    // v5.32：下载格式补丁（音质 × 格式 兼容矩阵）
    formatPatch: formatPatch.PATCH,
    formatLabels: formatPatch.FORMAT_LABEL,
    formatAll: formatPatch.ALL_FORMATS,
    // v5.36：热补丁 / 在线更新状态
    update: ctx.updater ? ctx.updater.info() : null,
    bootStats: ctx.store.get('bootStats') || null,
    // v5.87：本地曲库（约 900KB）不再随首屏 bootstrap 同步传输；渲染层改为界面显示后再异步拉取
  }));
h('update:info', () => ctx.ok({ update: ctx.updater.info() }));
h('update:setFeed', (_e, feed) => {
    const raw = String(feed == null ? '' : feed).trim().slice(0, 400);
    const cur = ctx.store.get('settings');
    cur.updateFeed = raw;
    ctx.store.set('settings', normalizeSettings(cur, DEFAULTS.settings));
    return ctx.ok({ update: ctx.updater.info() });
  });
h('update:auto', async (_e, feed) => {
    const info = await ctx.updater.autoUpdate(feed);
    try {
      if (ctx.diag) ctx.diag.info('update.auto', { status: info && info.state && info.state.status, error: info && info.state && info.state.error, latest: info && info.remote && info.remote.version, version: info && info.version });
    } catch { /* ignore */ }
    return ctx.ok({ update: info });
  });
h('update:check', async (_e, feed) => {
    if (feed !== undefined) {
      const raw = String(feed == null ? '' : feed).trim().slice(0, 400);
      const cur = ctx.store.get('settings');
      cur.updateFeed = raw;
      ctx.store.set('settings', normalizeSettings(cur, DEFAULTS.settings));
    }
    const info = await ctx.updater.check();
    try {
      if (ctx.diag) ctx.diag.info('update.check', { status: info && info.state && info.state.status, error: info && info.state && info.state.error, latest: info && info.remote && info.remote.version, hasUpdate: !!(info && info.state && info.state.hasUpdate) });
    } catch { /* ignore */ }
    return ctx.ok({ update: info });
  });
h('update:apply', () => ctx.ok({ update: ctx.updater.info() }));
h('update:rollback', () => ctx.ok({ update: ctx.updater.info() }));
h('update:restart', () => {
    setTimeout(() => ctx.quitApp(), 120);
    return ctx.ok();
  });
h('update:openInstaller', async () => {
    const url = ctx.updater.remote && ctx.updater.remote.installerUrl;
    if (!url || !/^https?:\/\//i.test(url)) throw new Error('更新清单里没有完整安装包地址');
    await shell.openExternal(url);
    return ctx.ok();
  });
h('settings:set', async (_e, patch) => {
    // 先完成异步目录创建，再同步读取-合并-写回，避免并发设置互相覆盖（例如选目录时同时切主题）
    if (patch && typeof patch.downloadDir === 'string' && patch.downloadDir) {
      await fsp.mkdir(patch.downloadDir, { recursive: true });
    }
    const cur = ctx.store.get('settings');
    const merged = { ...cur, ...(patch || {}) };
    const settings = normalizeSettings(merged, DEFAULTS.settings);
    ctx.store.set('settings', settings);
    ctx.refreshTrayMenu();
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'smartResource') && ctx.governor) {
      try { ctx.governor.setEnabled(settings.smartResource !== false); } catch { /* ignore */ }
    }
    // v5.53：主题色 / 字体 / 明暗等设置变更后，立即同步到托盘面板与桌面小组件
    if (Object.prototype.hasOwnProperty.call(patch || {}, 'taskbarSuppressPreview') && typeof ctx.setTaskbarSuppressPreview === 'function') {
      try { ctx.setTaskbarSuppressPreview(settings.taskbarSuppressPreview !== false); } catch { /* ignore */ }
    }
    try { ctx.pushTrayPanelState(); } catch { /* ignore */ }
    try { ctx.pushWidgetState(); } catch { /* ignore */ }
    return ctx.ok({ settings });
  });
h('settings:pickDir', async () => {
    const res = await dialog.showOpenDialog(ctx.win, {
      title: '选择下载目录',
      defaultPath: ctx.store.get('settings').downloadDir,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths?.[0]) return ctx.ok({ canceled: true, settings: ctx.store.get('settings') });
    const settings = { ...ctx.store.get('settings'), downloadDir: res.filePaths[0] };
    ctx.store.set('settings', settings);
    return ctx.ok({ settings });
  });
h('themes:pickSkin', async () => {
    const res = await dialog.showOpenDialog(ctx.win, {
      title: '导入扁平风主题皮肤',
      properties: ['openFile'],
      filters: [
        { name: '主题皮肤 (json / zip / apk / xml)', extensions: ['json', 'zip', 'apk', 'xml'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) return ctx.ok({ canceled: true });
    try {
      const skin = await powerampSkin.parseSkinFile(res.filePaths[0]);
      return ctx.ok({ canceled: false, skin });
    } catch (err) {
      throw new Error((err && err.message) || '解析皮肤失败');
    }
  });
h('open:external', async (_e, url) => {
    if (!/^https?:\/\//i.test(url || '')) throw new Error('无效的链接');
    await shell.openExternal(url);
    return ctx.ok();
  });
h('clipboard:write', (_e, text) => {
    clipboard.writeText(String(text || ''));
    return ctx.ok();
  });
// v6.8 诊断日志：渲染层错误/关键事件上报（主进程统一脱敏写盘）
h('diag:event', (_e, payload = {}) => {
    try {
      const ev = String((payload && payload.event) || 'renderer.event').slice(0, 80).replace(/[^a-zA-Z0-9_.:-]/g, '_');
      const data = payload && payload.data && typeof payload.data === 'object' ? payload.data : {};
      if (ev === 'audio.mode') ctx.diagAudioMode = String(data.mode || '').slice(0, 120);
      if (ctx.diag) ctx.diag.info(ev, data);
      return ctx.ok();
    } catch (err) {
      return ctx.ok({ logged: false });
    }
  });
// v6.8 一键导出诊断包（zip：summary.txt + README.txt + logs/）
h('diag:export', async () => {
    const now = new Date();
    let dir = app.getPath('downloads') || app.getPath('documents') || app.getPath('userData');
    try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
    const res = await dialog.showSaveDialog(ctx.win, {
      title: '导出诊断包',
      defaultPath: path.join(dir, defaultExportName(now)),
      filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
    });
    if (res.canceled || !res.filePath) return ctx.ok({ canceled: true });
    let out = res.filePath;
    if (!/\.zip$/i.test(out)) out += '.zip';
    const summary = collectDiagSummary(ctx, app);
    const r = writeDiagnosticZip(out, ctx.diag, summary, { date: now });
    try { if (ctx.diag) ctx.diag.info('diag.export', { bytes: r.bytes, entries: r.entries }); } catch { /* ignore */ }
    return ctx.ok({ canceled: false, path: r.path, bytes: r.bytes });
  });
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
    return ctx.ok({ memoryMB, rendererMB, mainMB, heapMB, cpu: Math.round(cpu * 10) / 10, processes: procs, superPerfBoot: ctx.superPerfBoot || ctx.gpuFallbackActive, gpuAccelerated: !ctx.gpuFallbackActive, gpuFallback: ctx.gpuFallbackActive, totalMB: Math.round((process.memoryUsage().rss || 0) / 1048576), resource: ctx.governor ? ctx.governor.getStatus() : null,
      boot: {
        bootMs: ctx.lastBootStats ? ctx.lastBootStats.bootMs : (ctx.mainShownAt ? ctx.mainShownAt - ctx.BOOT_START_MS : 0),
        paintMs: ctx.mainPaintAt ? ctx.mainPaintAt - ctx.BOOT_START_MS : 0,
        rendererMs: ctx.rendererReadyAt ? ctx.rendererReadyAt - ctx.BOOT_START_MS : 0,
        lastBootMs: (ctx.store.get('bootStats') || {}).bootMs || 0,
        forcedReveal: ctx.lastBootStats ? ctx.lastBootStats.bootMs >= 2400 : false,
      } });
  });
h('resource:get', () => ctx.ok({ status: ctx.governor ? ctx.governor.getStatus() : null }));
h('perf:relaunch', () => {
    try { app.relaunch(); } catch { /* ignore */ }
    setTimeout(() => { try { app.exit(0); } catch { /* ignore */ } }, 120);
    return ctx.ok();
  });
}

module.exports = { registerSystemIpc };
