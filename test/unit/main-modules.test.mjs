import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const Module = require('node:module');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MAIN_DIR = path.join(ROOT, 'main');
const ipcContract = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/unit/fixtures/main-ipc-channels.json'), 'utf8'));

function listMainJsFiles() {
  return fs.readdirSync(MAIN_DIR).filter((f) => f.endsWith('.js')).map((f) => path.join(MAIN_DIR, f));
}

/** 在受控窗口内拦截 require('electron')，使纯注册/装配逻辑可在 Node 单测进程内真实执行 */
async function withMockElectron(fn) {
  const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'sona-main-test-'));
  const originalLoad = Module._load;
  const electronMock = {
    app: {
      on() {}, once() {}, off() {}, removeListener() {},
      whenReady: () => new Promise(() => {}),
      isReady: () => false,
      getPath: () => tmpUserData,
      setPath() {},
      getAppPath: () => ROOT,
      setAppUserModelId() {},
      commandLine: { appendSwitch() {} },
      quit() {}, exit() {}, relaunch() {},
      requestSingleInstanceLock: () => true,
      disableHardwareAcceleration() {}
    },
    BrowserWindow: Object.assign(function BrowserWindow() {}, { fromWebContents: () => null, getAllWindows: () => [] }),
    ipcMain: { handle() {}, on() {}, removeHandler() {}, removeListener() {}, removeAllListeners() {} },
    shell: { openExternal: async () => {}, showItemInFolder() {} },
    dialog: { showOpenDialog: async () => ({ canceled: true }), showSaveDialog: async () => ({ canceled: true }) },
    Menu: { buildFromTemplate: () => ({ popup() {}, closePopup() {} }), setApplicationMenu() {} },
    session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, webRequest: { onBeforeSendHeaders() {} } } },
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 }, size: { width: 1920, height: 1080 }, scaleFactor: 1 }), getCursorScreenPoint: () => ({ x: 0, y: 0 }), on() {}, getAllDisplays: () => [] },
    globalShortcut: { register: () => true, unregister() {}, unregisterAll() {}, isRegistered: () => false },
    Tray: function Tray() { return { on() {}, setImage() {}, setContextMenu() {}, destroy() {} }; },
    nativeImage: {
      createFromPath: () => ({ isEmpty: () => true, resize: () => ({ toPNG: () => Buffer.alloc(0) }), toDataURL: () => '', toPNG: () => Buffer.alloc(0) }),
      createFromDataURL: () => ({ isEmpty: () => true, resize: () => ({ toPNG: () => Buffer.alloc(0) }) }),
      createEmpty: () => ({ isEmpty: () => true })
    },
    nativeTheme: { on() {}, shouldUseDarkColors: true, themeSource: 'dark' },
    desktopCapturer: { getSources: async () => [] },
    clipboard: { writeText() {}, readText: () => '' }
  };
  const touchedCacheKeys = [];
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return electronMock;
    const exp = originalLoad.call(this, request, parent, isMain);
    try {
      if (parent && parent.filename && parent.filename.startsWith(MAIN_DIR) && request.startsWith('.')) {
        const resolved = Module._resolveFilename(request, parent);
        if (resolved.startsWith(MAIN_DIR) && !touchedCacheKeys.includes(resolved)) touchedCacheKeys.push(resolved);
      }
    } catch { /* ignore */ }
    return exp;
  };
  const loadMain = (rel) => {
    const full = path.join(MAIN_DIR, rel);
    if (!touchedCacheKeys.includes(full)) touchedCacheKeys.push(full);
    return require(full);
  };
  try {
    return await fn({ electronMock, loadMain, tmpUserData });
  } finally {
    Module._load = originalLoad;
    for (const k of touchedCacheKeys) delete require.cache[k];
    try { fs.rmSync(tmpUserData, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

test('主进程拆分后 main.js 保持精简且启动引导关键顺序不变', () => {
  const mainJs = fs.readFileSync(path.join(MAIN_DIR, 'main.js'), 'utf8');
  assert.ok(Buffer.byteLength(mainJs, 'utf8') < 40 * 1024, 'main.js 应收敛为引导与装配入口（<40KB）');
  assert.ok(mainJs.split('\n').length < 600, 'main.js 行数应 < 600');

  const pos = (needle) => {
    const i = mainJs.indexOf(needle);
    assert.ok(i >= 0, 'main.js 缺少关键片段：' + needle);
    return i;
  };
  const iUvPool = pos('BOOT_UV_POOL =');
  const iUvEnv = pos('process.env.UV_THREADPOOL_SIZE = String(ctx.BOOT_UV_POOL)');
  const iExposeGc = pos("'--expose-gc'");
  const iGpuGuard = pos('app.disableHardwareAcceleration()');
  const iFirstInstall = pos('installSharedHelpers(ctx)');
  const iBootstrapFn = pos('async function bootstrap()');
  const iWhenReady = pos('app.whenReady().then(bootstrap)');
  const iRegisterAllInBootstrap = pos('registerAllIpc()');
  const iCreateWindowInBootstrap = pos('ctx.createWindow()');

  assert.ok(iUvPool < iUvEnv, 'BOOT_UV_POOL 必须先计算再写入 UV_THREADPOOL_SIZE');
  assert.ok(iUvEnv < iFirstInstall, 'UV_THREADPOOL_SIZE 必须在任何模块装配/异步 I/O 前设置');
  assert.ok(iExposeGc < iFirstInstall, '--expose-gc 必须在模块装配前设置');
  assert.ok(iGpuGuard < iFirstInstall, 'GPU 回退禁用硬件加速分支必须保持在启动引导阶段');
  assert.ok(iBootstrapFn < iWhenReady, 'bootstrap 必须在 whenReady 注册前定义（函数声明亦提升）');
  assert.ok(iRegisterAllInBootstrap < iCreateWindowInBootstrap, 'bootstrap 内必须先 registerIpc 再 createWindow');
  assert.ok(iFirstInstall > pos('process.env.UV_THREADPOOL_SIZE'), '模块装配必须在启动引导环境变量设置之后');

  // 所有原顶层共享状态变量都必须在模块装配之前完成顶层 ctx 初始化赋值（防漏拼初始化语句）
  const stateSection = mainJs.slice(mainJs.indexOf('const ctx = Object.create(null);'), iFirstInstall);
  const stateAssigns = [...stateSection.matchAll(/\bctx\.([A-Za-z_$][\w$]*)\s*=\s/g)].map((m) => m[1]);
  for (const key of ['win', 'lyricWin', 'tray', 'trayPlayback', 'widgetWin', 'store', 'streamServer', 'downloader', 'audioHost', 'accounts', 'plugins', 'updater', 'localLib', 'governor', 'coversDir', 'TRAY_PANEL_W', 'WIDGET_PRESETS', 'DL_SIZES', 'BOOT_FLAT_PRESETS', 'WEB_LOGIN_CONFIG']) {
    assert.ok(stateAssigns.includes(key), `main.js 缺少顶层状态初始化：ctx.${key}`);
  }
  assert.ok(stateAssigns.length >= 100, `顶层 ctx 状态初始化数量应 >= 100（实际 ${stateAssigns.length}）`);

  // bootstrap 内部关键初始化顺序红线
  const bootSlice = mainJs.slice(iBootstrapFn, mainJs.indexOf('// ===== 顶层生命周期'));
  const orderNeedles = [
    'ctx.coversDir =', 'ctx.store = new Store(', 'ctx.bootThemeCache = ctx.computeBootTheme()',
    'ctx.governor = new ResourceGovernor(', 'ctx.streamServer = new StreamServer(', 'ctx.updater = new Updater(',
    'new AudioHost(', 'ctx.accounts = new Accounts(', 'ctx.downloader = new DownloadManager(',
    'ctx.plugins = new PluginManager(', 'ctx.localLib = new LocalLibrary(',
    'ctx.setupPermissions()', 'registerAllIpc()', 'ctx.createWindow()', 'ctx.createTray()', 'ctx.setupDevHooks()'
  ];
  let prev = -1;
  for (const n of orderNeedles) {
    const idx = bootSlice.indexOf(n);
    assert.ok(idx > prev, `bootstrap 初始化顺序被破坏：${n}（未找到或顺序早于前项）`);
    prev = idx;
  }
});

test('生命周期与领域模块纯装配可挂载全部跨模块函数到同一 ctx', () => {
  withMockElectron(({ loadMain }) => {
    const ctx = Object.create(null);
    ctx.STREAM_PREFETCH_TTL_MS = 60000;
    ctx.streamPrefetchCache = new Map();
    const installers = [
      ['shared-helpers.js', 'installSharedHelpers'],
      ['window-manager.js', 'installWindowManager'],
      ['tray-manager.js', 'installTrayManager'],
      ['widget-manager.js', 'installWidgetManager'],
      ['lyric-window.js', 'installLyricWindow'],
      ['platform-login.js', 'installPlatformLogin'],
      ['dev-hooks.js', 'installDevHooks']
    ];
    for (const [file, name] of installers) {
      const mod = loadMain(file);
      assert.equal(typeof mod[name], 'function', `${file} 必须导出 ${name}`);
      mod[name](ctx);
    }
    const fnKeys = Object.keys(ctx).filter((k) => typeof ctx[k] === 'function');
    assert.ok(fnKeys.length >= 120, `应挂载至少 120 个业务函数到 ctx（实际 ${fnKeys.length}）`);
    for (const required of ['createWindow', 'computeBootTheme', 'revealMainIfReady', 'createTray', 'showTrayPanel', 'hideAllMiniPanels', 'ensureWidget', 'createLyricWindow', 'setDesktopLyricVisible', 'openPlatformWebLogin', 'armGpuCleanClearTimer', 'quitApp']) {
      assert.equal(typeof ctx[required], 'function', `ctx.${required} 未挂载`);
    }
    // 同模块函数间引用也经 ctx 解析：streamPrefetchKey -> takePrefetchedStream 共享同一 ctx 状态
    ctx.streamPrefetchCache.set('netease:123', { at: Date.now(), stream: { url: 'u' } });
    const hit = ctx.takePrefetchedStream({ platform: 'netease', id: '123' });
    assert.ok(hit && hit.stream.url === 'u', 'takePrefetchedStream 应读到 ctx.streamPrefetchCache 中的同一状态');
    assert.deepEqual(ctx.ok({ x: 1 }), { ok: true, x: 1 });
  });
});

test('全部 153 个 IPC 通道（138 handle + 15 on）按域注册且与契约快照完全一致', async () => {
  await withMockElectron(async ({ electronMock, loadMain }) => {
    const handleCalls = [];
    const onCalls = [];
    const appListeners = [];
    electronMock.ipcMain.handle = (ch, fn) => handleCalls.push([ch, fn]);
    electronMock.ipcMain.on = (ch, fn) => onCalls.push([ch, fn]);
    electronMock.app.on = (ev, fn) => { appListeners.push([ev, fn]); return electronMock.app; };

    const ctx = Object.create(null);
    // 与 main.js 的模块装配一致
    const { installSharedHelpers } = loadMain('shared-helpers.js');
    const { installWindowManager } = loadMain('window-manager.js');
    installSharedHelpers(ctx);
    installWindowManager(ctx);

    const { initIpcShared } = loadMain('ipc-shared.js');
    initIpcShared(ctx);

    const regOrder = [
      ['ipc-system.js', 'registerSystemIpc'],
      ['ipc-account.js', 'registerAccountIpc'],
      ['ipc-player.js', 'registerPlayerIpc'],
      ['ipc-search.js', 'registerSearchIpc'],
      ['ipc-plugins.js', 'registerPluginsIpc'],
      ['ipc-lyrics.js', 'registerLyricsIpc'],
      ['ipc-library.js', 'registerLibraryIpc'],
      ['ipc-window.js', 'registerWindowIpc']
    ];
    for (const [file, fn] of regOrder) {
      loadMain(file)[fn](ctx);
    }

    assert.equal(handleCalls.length, 138, 'ipcMain.handle 注册数必须为 138');
    assert.equal(onCalls.length, 15, 'ipcMain.on 注册数必须为 15');
    assert.equal(new Set(handleCalls.map((x) => x[0])).size, 138, 'handle 通道不得重复');
    assert.equal(new Set(onCalls.map((x) => x[0])).size, 15, 'on 通道不得重复');

    const actualHandle = handleCalls.map((x) => x[0]).sort();
    const expectedHandle = [...ipcContract.handleChannels].sort();
    assert.deepEqual(actualHandle, expectedHandle, 'handle 通道集合必须与拆分前契约快照一致');

    const actualOn = onCalls.map((x) => x[0]).sort();
    const expectedOn = [...ipcContract.onChannels].sort();
    assert.deepEqual(actualOn, expectedOn, 'on 通道集合必须与拆分前契约快照一致');

    for (const [, fn] of [...handleCalls, ...onCalls]) assert.equal(typeof fn, 'function', '每个 IPC 处理器必须是函数');
    const beforeQuitInIpc = appListeners.filter(([ev]) => ev === 'before-quit');
    assert.equal(beforeQuitInIpc.length, 1, 'registerIpc 内原有的 before-quit（audioHost.stopWatch）监听必须恰好注册 1 次');

    // 真实调用本地 handler：验证跨模块 ctx.store / ctx.governor 为实时引用而非快照
    const handleMap = new Map(handleCalls);
    const fakeData = new Map([
      ['settings', { superPerf: false, themeColor: '#336699' }],
      ['favorites', [{ id: 's1', title: '测试收藏' }]]
    ]);
    ctx.store = { get: (k) => fakeData.get(k), set: (k, v) => fakeData.set(k, v) };

    const dbGet = await handleMap.get('db:get')({}, undefined);
    assert.ok(dbGet && dbGet.ok === true, 'db:get 应返回 ok:true');
    assert.equal(dbGet.settings.themeColor, '#336699', 'db:get 应读到 ctx.store 实时数据');
    assert.equal(dbGet.favorites.length, 1);

    // 修改 ctx.governor 后，先前已注册的 handler 也必须实时读到新值（证明闭包引用 ctx 而非局部变量快照）
    assert.deepEqual(await handleMap.get('resource:get')(), { ok: true, status: null });
    ctx.governor = { getStatus: () => ({ cpu: 12, mode: 'balanced' }) };
    assert.deepEqual(await handleMap.get('resource:get')(), { ok: true, status: { cpu: 12, mode: 'balanced' } });

    // ctx.ipc 内部缓存 helper 跨域共享测试
    const r1 = await ctx.ipc.searchCached('k:test', async () => ({ songs: [1, 2] }));
    const r2 = await ctx.ipc.searchCached('k:test', async () => ({ songs: [999] }));
    assert.deepEqual(r1, { songs: [1, 2] });
    assert.deepEqual(r2, { songs: [1, 2] }, 'ctx.ipc.searchCached 应命中同一 searchCache');
    assert.equal(ctx.ipc.searchCache.size, 1);
  });
});
