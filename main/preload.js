'use strict';

const { contextBridge, ipcRenderer, webFrame } = require('electron');

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);
// v5.72：同步读取主进程保存的首帧主题（由 renderer/theme-boot.js 在任何样式表之前应用）
let bootTheme = null;
try { bootTheme = ipcRenderer.sendSync('boot:theme'); } catch { bootTheme = null; }
contextBridge.exposeInMainWorld('__fairyBootTheme', bootTheme || null);

const on = (channel, cb) => {
  const listener = (_event, data) => cb(data);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

/* 窗口节流桥（主窗口与桌面歌词窗共用本 preload）：
   DOM class 与 DOM CustomEvent 在主世界与隔离世界之间共享；window 自定义属性在隔离世界间不共享，故不走 window */
let winAnimPaused = false;
function applyWinAnimPausedClass() {
  const el = document.documentElement;
  if (el) el.classList.toggle('win-anim-paused', winAnimPaused);
}
ipcRenderer.on('win:throttle', (_e, data) => {
  winAnimPaused = !!(data && data.paused);
  applyWinAnimPausedClass();
  try { document.dispatchEvent(new CustomEvent('win:throttle', { detail: { paused: winAnimPaused } })); } catch { /* ignore */ }
});
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', applyWinAnimPausedClass, { once: true });

contextBridge.exposeInMainWorld('sona', {
  bootstrap: () => invoke('app:bootstrap'),
  // v5.72：首屏已渲染完成，通知主进程显示主窗口
  appReady: () => ipcRenderer.send('app:ready'),

  search: (platform, keyword, page = 1, limit) => invoke('search', { platform, keyword, page, limit }),
  // v5.41：搜索词联想（首页搜索框下拉）
  suggestSearch: (keyword, scope = 'all') => invoke('search:suggest', { keyword, scope }),
  aggregateSearch: (keyword, limit = 6) => invoke('search:aggregate', { keyword, limit }),
  // v5.21：歌单 / 专辑搜索与公开详情
  searchExt: (platform, type, keyword, page = 1, limit) => invoke('search:ext', { platform, type, keyword, page, limit }),
  aggregateSearchExt: (keyword, type, limit) => invoke('search:aggregateExt', { keyword, type, limit }),
  albumSongs: (platform, id, meta) => invoke('album:songs', { platform, id, meta }),
  // v5.32：歌手歌曲；v5.36：第三参数 opts.sort = 'hot' | 'new'
  artistSongs: (platform, id, meta, sort) => invoke('artist:songs', { platform, id, meta, sort }),
  playlistPublic: (platform, id, meta) => invoke('playlist:public', { platform, id, meta }),
  // v5.36：平台歌曲评论
  getComments: (platform, song, opts) => invoke('song:comments', { platform, song, ...(opts || {}) }),
  resolveStream: (song, opts) => invoke('stream:resolve', song, opts || {}),
  registerStream: (payload) => invoke('stream:register', payload || {}),
  // v2 第二阶段：播放失败自动换源（同曲置信度评分，仅用于兜底）
  streamFallback: (song) => invoke('stream:fallback', song),
  // v2 第二阶段：在线流响度增益缓存（uid + 音质档位）
  loudnessGet: (uid, tier) => invoke('loudness:get', { uid, tier }),
  loudnessSet: (payload) => invoke('loudness:set', payload || {}),
  loudnessBatchGet: (items) => invoke('loudness:batchGet', items || []),
  // v5.82：下一首预解析 + 预缓冲（后台调用，失败不影响播放）
  prefetchStream: (song, opts) => invoke('stream:prefetch', song, opts || {}),
  // v5.73：MV / B 站视频检索与解析
  media: {
    mvSearch: (opts) => invoke('media:mvSearch', opts || {}),
    mvResolve: (item, opts) => invoke('media:mvResolve', item || {}, opts || {}),
    mvForSong: (song, opts) => invoke('media:mvForSong', song || {}, opts || {}),
  },
  getLyric: (song) => invoke('lyric', song),
  saveCover: (payload) => invoke('cover:save', payload),
  coverPalette: (src) => invoke('cover:palette', src),
  // v5.69：一起听临时 TURN 中继凭据
  getTurnCreds: (force = false) => invoke('turn:creds', { force: !!force }),
  annotateLyric: (lines, mode) => invoke('lyric:annotate', { lines, mode }),

  downloads: {
    list: () => invoke('downloads:list'),
    // v5.32：opts = { quality, format } —— 下载前在弹窗里选定的音质档位与格式
    add: (song, opts) => invoke('downloads:add', song, opts),
    pause: (id) => invoke('downloads:pause', id),
    resume: (id) => invoke('downloads:resume', id),
    cancel: (id) => invoke('downloads:cancel', id),
    retry: (id) => invoke('downloads:retry', id),
    remove: (id) => invoke('downloads:remove', id),
    clearFinished: () => invoke('downloads:clearFinished'),
    openFolder: (filePath) => invoke('downloads:openFolder', filePath),
  },
  onDownloads: (cb) => on('downloads:update', cb),

  library: {
    list: () => invoke('library:list'),
    remove: (uid, deleteFile) => invoke('library:remove', uid, deleteFile),
    openFolder: (filePath) => invoke('library:openFolder', filePath),
  },

  // v5.38：本地音乐
  local: {
    list: () => invoke('local:list'),
    pickFolders: () => invoke('local:pickFolders'),
    addFolders: (folders) => invoke('local:addFolders', folders),
    removeFolder: (dir) => invoke('local:removeFolder', dir),
    rescan: () => invoke('local:rescan'),
    remove: (uid) => invoke('local:remove', uid),
    match: (uid, force) => invoke('local:match', uid, !!force),
    matchMissing: () => invoke('local:matchMissing'),
  setLoudness: (uid, lufs) => invoke('local:setLoudness', uid, lufs),
    openFolder: (uid) => invoke('local:openFolder', uid),
    onProgress: (cb) => on('local:progress', cb),
    onUpdate: (cb) => on('local:update', cb),
    onDone: (cb) => on('local:done', cb),
    onTranscode: (cb) => on('local:transcode', cb),
  },

  // v5.38：主题皮肤
  themes: {
    pickSkin: () => invoke('themes:pickSkin'),
  },

  // v6.0：个人音乐库跨端同步
  librarySync: {
    status: () => invoke('library-sync:status'),
    pickDir: () => invoke('library-sync:pickDir'),
    disconnect: () => invoke('library-sync:disconnect'),
    setAuto: (on) => invoke('library-sync:setAuto', !!on),
    now: (payload) => invoke('library-sync:now', payload || {}),
    exportBackup: (payload) => invoke('library-sync:export', payload || {}),
    importBackup: (payload) => invoke('library-sync:import', payload || {}),
    openDir: () => invoke('library-sync:openDir'),
  },

  db: {
    get: () => invoke('db:get'),
    favToggle: (song) => invoke('db:favToggle', song),
    // v5.59.3：本地自建歌单（我的歌多列歌单）
    localPlaylistsSave: (list) => invoke('db:localPlaylistsSave', list),
    recentAdd: (song) => invoke('db:recentAdd', song),
    recentClear: () => invoke('db:recentClear'),
    recentSearchAdd: (keyword) => invoke('db:recentSearchAdd', keyword),
    recentSearchClear: () => invoke('db:recentSearchClear'),
    // v5.36：历史听歌（带来源歌单）
    historyAdd: (entry) => invoke('db:historyAdd', entry),
    historyRemove: (uid) => invoke('db:historyRemove', uid),
    historyClear: () => invoke('db:historyClear'),
    // v5.60：听歌统计
    statsGet: () => invoke('db:statsGet'),
    statsAdd: (entry) => invoke('db:statsAdd', entry),
    statsReset: () => invoke('db:statsReset'),
  },

  // v6.9.8：上次播放会话记忆（重启 / 重装后恢复歌曲与进度）
  session: {
    save: (payload, opts) => invoke('session:save', payload, opts || {}),
    saveSync: (payload) => ipcRenderer.send('session:saveSync', payload || null),
  },

  // v5.71：一键更新（同时推送下载/安装状态）
  update: {
    info: () => invoke('update:info'),
    setFeed: (feed) => invoke('update:setFeed', feed),
    auto: (feed) => invoke('update:auto', feed),
    check: (feed) => invoke('update:check', feed),
    apply: () => invoke('update:apply'),
    rollback: () => invoke('update:rollback'),
    restart: () => invoke('update:restart'),
    openInstaller: () => invoke('update:openInstaller'),
    onState: (cb) => {
      if (typeof cb !== 'function') return () => {};
      const listener = (_e, info) => { try { cb(info); } catch { /* ignore */ } };
      ipcRenderer.on('update:state', listener);
      return () => { try { ipcRenderer.removeListener('update:state', listener); } catch { /* ignore */ } };
    },
  },

  settings: {
    set: (patch) => invoke('settings:set', patch),
    pickDir: () => invoke('settings:pickDir'),
  },

  accounts: {
    status: () => invoke('account:status'),
    qrStart: (platform) => invoke('account:qrStart', platform),
    qrPoll: (platform, key) => invoke('account:qrPoll', platform, key),
    cookieLogin: (platform, cookie) => invoke('account:cookieLogin', platform, cookie),
    webLogin: (platform) => invoke('account:webLogin', platform),
    logout: (platform) => invoke('account:logout', platform),
    playlists: (platform) => invoke('account:playlists', platform),
    playlistSongs: (platform, id, opts) => invoke('account:playlistSongs', platform, id, opts),
    prefetchPlaylist: (platform, id) => invoke('account:prefetchPlaylist', platform, id),
    playlistPreview: (platform, id, limit, cover) => invoke('account:playlistPreview', platform, id, limit || 2, cover || ''),
    exportCredential: (platform) => invoke('account:exportCredential', platform),
    dailyRecommend: (platform, opts) => invoke('account:dailyRecommend', platform, opts),
    radio: (platform, opts) => invoke('account:radio', platform, opts),
    likeStatus: (platform, song) => invoke('account:likeStatus', platform, song),
    likeStatusBatch: (platform, songs) => invoke('account:likeStatusBatch', platform, songs),
    likeToggle: (platform, song, like) => invoke('account:likeToggle', platform, song, like),
    onUpdate: (cb) => on('accounts:update', cb),
    onWebLogin: (cb) => on('account:web-login', cb),
  },

  // v5.33：首页聚合 / 搜索页猜你喜欢
  homeFeed: (opts) => invoke('home:feed', opts || {}),
  homeMaybe: (opts) => invoke('home:maybe', opts || {}),

  // v5.32：插件模块
  plugins: {
    list: () => invoke('plugins:list'),
    get: (id) => invoke('plugins:get', id),
    setEnabled: (id, on) => invoke('plugins:setEnabled', id, !!on),
    remove: (id) => invoke('plugins:remove', id),
    installZip: () => invoke('plugins:installZip'),
    installFolder: () => invoke('plugins:installFolder'),
    dataGet: (id) => invoke('plugins:dataGet', id),
    dataSet: (id, data) => invoke('plugins:dataSet', id, data),
    openDir: () => invoke('plugins:openDir'),
    exportTemplate: () => invoke('plugins:exportTemplate'),
  },

  openExternal: (url) => invoke('open:external', url),
  copyText: (text) => invoke('clipboard:write', text),

  audio: {
    devices: () => invoke('audio:devices'),
    exclusiveStart: (opts) => invoke('audio:exclusiveStart', opts),
    exclusiveControl: (action, value) => invoke('audio:exclusiveControl', { action, value }),
    onHostEvent: (cb) => on('audio:host-event', cb),
    // v6.0：输出设备变化通知 + Peace / Equalizer APO 调音方案读取
    onDevicesChanged: (cb) => on('audio:devices-changed', cb),
    peaceScan: (opts) => invoke('audio:peaceScan', opts || {}),
    peaceImport: () => invoke('audio:peaceImport'),
    opraSearch: (opts) => invoke('audio:opraSearch', opts || {}),
  },

  win: {
    min: () => invoke('win:min'),
    maxToggle: () => invoke('win:maxToggle'),
    close: () => invoke('win:close'),
    isMax: () => invoke('win:isMax'),
    // v5.72：主题切换后同步窗口底色，避免缩放 / 调整大小时露出旧底色
    setBackground: (color) => ipcRenderer.send('win:setBg', color),
    onMaximized: (cb) => on('win:maximized', cb),
  },

  // v5.39：桌面悬浮小组件（由「桌面悬浮小组件」插件调用）
  widget: {
    setEnabled: (on) => invoke('widget:setEnabled', !!on),
    setOptions: (opts) => invoke('widget:setOptions', opts || {}),
      onSize: (cb) => on('widget:size', cb),
  },

  // v5.25：系统托盘 ↔ 主界面
  perf: {
    metrics: () => invoke('perf:metrics'),
    relaunch: () => invoke('perf:relaunch'),
    onGpuFallback: (cb) => on('gpu:fallback', cb),
  },
  // v6.8：诊断日志与一键导出诊断包
  diag: {
    event: (event, data) => invoke('diag:event', { event: String(event || ''), data: data && typeof data === 'object' ? data : {} }),
    export: () => invoke('diag:export'),
  },
  // v5.61：智能资源调度状态与内存压力回调
  resource: {
    get: () => invoke('resource:get'),
    // on() 已将事件第一参数解包为 data，这里不能再按 Electron 的 (_event, data) 签名接参
    onState: (cb) => on('resource:state', (st) => { try { cb(st); } catch { /* ignore */ } }),
    onPressure: (cb) => on('resource:pressure', (p) => { try { cb(p); } catch { /* ignore */ } }),
  },
  tray: {
    setState: (payload) => ipcRenderer.send('tray:state', payload),
    // v5.56：主题风格 / 明暗 / 主题色解析结果同步到托盘迷你播放器
    setTheme: (payload) => ipcRenderer.send('tray:theme', payload),
    onAction: (cb) => on('tray:action', cb),
    onPlatformBg: (cb) => on('tray:platform-bg', cb),
  },

  // v5.93：一起听激活状态通知主进程，避免后台节流影响房间同步
  together: {
    setActive: (on) => ipcRenderer.send('together:active', !!on),
    lanStartHost: (room) => ipcRenderer.invoke('tg-lan:start-host', room),
    lanStopHost: () => ipcRenderer.invoke('tg-lan:stop-host'),
    lanDiscover: (room, timeoutMs) => ipcRenderer.invoke('tg-lan:discover', room, timeoutMs),
  },

  // v5.25：后台低内存模式
  background: {
    onMode: (cb) => on('bg:change', cb),
    // 清理渲染进程图片/资源内存缓存，并让 V8 有机会回收（返回是否成功执行）
    trim: () => {
      let cleared = false;
      try {
        if (webFrame && typeof webFrame.clearCache === 'function') {
          webFrame.clearCache();
          cleared = true;
        }
      } catch { /* ignore */ }
      return cleared;
    },
    gc: () => {
      try {
        if (typeof window.gc === 'function') {
          window.gc();
          return true;
        }
      } catch { /* ignore */ }
      return false;
    },
  },

  desktopLyric: {
    setVisible: (on) => invoke('dl:setVisible', !!on),
    setLock: (on) => invoke('dl:setLock', !!on),
    setSize: (size) => invoke('dl:setSize', size),
    setScale: (scale) => invoke('dl:setScale', scale),
    setOpacity: (opacity) => invoke('dl:setOpacity', opacity),
    setFont: (font) => invoke('dl:setFont', font),
    // v5.80：落点（center / top / bottom / custom）与固定位置模式
    setPlacement: (place) => invoke('dl:setPlacement', place),
    setFixed: (on) => invoke('dl:setFixed', !!on),
    // v5.36：桌面歌词文字颜色（mode: 'cover' | 'custom'，color: '#rrggbb'）
    setColor: (mode, color) => invoke('dl:setColor', mode, color),
    update: (payload) => ipcRenderer.send('dl:update', payload),
    // v5.37：逐字进度轻量通道（只传 0–1 的数字）
    progress: (p) => ipcRenderer.send('dl:progress', p),
    action: (name, data) => ipcRenderer.send('dl:action', name, data),
    ready: () => ipcRenderer.send('dl:ready'),
    // v5.4：贴合歌词尺寸 / 命中区域 / 拖动
    hot: (on) => ipcRenderer.send('dl:hot', !!on),
    // v5.15：锁定状态下歌词旁解锁小按钮的命中状态
    unlockHot: (on) => ipcRenderer.send('dl:unlockHot', !!on),
    fit: (w, h) => invoke('dl:fit', { w, h }),
    move: (x, y) => ipcRenderer.send('dl:move', { x, y }),
    dragStart: () => ipcRenderer.send('dl:dragStart'),
    moveEnd: () => ipcRenderer.send('dl:moveEnd'),
    onUpdate: (cb) => on('desktop:update', cb),
    onProgress: (cb) => on('desktop:progress', cb),
    onAction: (cb) => on('desktop:action', cb),
    onAux: (cb) => on('desktop:aux', cb),
    onClosed: (cb) => on('desktop:closed', cb),
  },
  // v6.10.0 新能力桥接（统一走 v610 命名空间，不影响既有接口）
  v610: {
    chorus: (song) => invoke('song:chorus', { song }),
    biliSkipSegments: (bvid, opts) => invoke('bili:skipSegments', { bvid, ...(opts || {}) }),
    discoverPlaylists: (opts) => invoke('playlist:discover', opts || {}),
    importPlaylistLink: (text) => invoke('playlist:importLink', { text: String(text || '') }),
    i18nFetch: (lang) => invoke('i18n:fetchPack', { lang }),
    i18nLoad: (lang) => invoke('i18n:loadPack', { lang }),
    heavyGuardGet: () => invoke('heavy-guard:get'),
    heavyGuardSet: (on) => invoke('heavy-guard:set', !!on),
    onHeavyGuard: (cb) => on('heavy-guard:state', cb),
  },
});