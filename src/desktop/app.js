/* ==========================================================================
   Fairy Music — 桌面端 ESM 入口（由 renderer/js/app.js 拆分迁移）
   纯逻辑与公共 UI 组件来自 shared/，原生桥统一经 shared/platform.js 适配层访问。
   ========================================================================== */
import { platform as fairyPlatform } from '../../shared/platform.js';
import { setSharedSlice } from '../../shared/app-store.js';
import * as SharedLyrics from '../../shared/lyrics.js';
import * as SharedQueue from '../../shared/queue.js';
import * as SharedSearch from '../../shared/search.js';
import * as SharedLibrary from '../../shared/library.js';
import * as SharedUtils from '../../shared/utils.js';
import { createStackToastController } from '../../shared/ui/toast.js';
import * as SharedMenu from '../../shared/ui/context-menu.js';
import * as SharedVirtualList from '../../shared/ui/virtual-list.js';
import { initPowerampStylesheetLoader } from './poweramp-theme.js';
import { initStudioStylesheetLoader, registerStudioThemes } from './studio-themes.js';
import * as TogetherCore from '../../shared/together-core.js';
import * as IdentityCore from '../../shared/identity-core.js';
import { IdentitySyncManager } from '../../shared/identity-sync.js';

/* ==========================================================================
   Fairy Music — 渲染进程主逻辑
   ========================================================================== */
(function () {
  'use strict';

  initPowerampStylesheetLoader();
  initStudioStylesheetLoader();

  const U = window.Util;
  const icon = window.icon;
  const api = fairyPlatform.getDesktopBridge();
  const Engine = window.SonaEngine;
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  /* v5.40：新增 汽水音乐 / YouTube Music / Spotify / Apple Music */
  const PLATFORM_ORDER = ['netease', 'qq', 'kugou', 'bilibili', 'qishui', 'youtube', 'spotify', 'apple'];
  const ROUTE_TITLES = { home: '首页', mymusic: '我的音乐', playlist: '歌单', downloads: '下载管理', library: '已下载', local: '本地音乐', favorites: '我的歌', history: '历史听歌', stats: '听歌统计', settings: '设置' };
  const HOT_SEARCHES = ['周杰伦', '林俊杰', '晴天', '起风了', '邓紫棋', '陈奕迅', '稻香', '薛之谦', '五月天', '孤勇者', '告白气球', '夜曲', '海阔天空', '富士山下', '后来', '演员'];
  const TASK_ACTIVE = ['queued', 'downloading', 'paused'];
  /* 各平台单页可返回的最大条数（搜索「加载更多」时逐页翻，直到平台返回空） */
  const PAGE_SIZE = { netease: 100, qq: 60, kugou: 50, bilibili: 50, qishui: 30, youtube: 30, spotify: 30, apple: 30, all: 6 };
  const MAX_SEARCH_PAGES = 20;
  const QUALITY_PLATFORMS = U.QUALITY_PLATFORM_IDS;
  const PLATFORM_ACCOUNT_INFO = {
    netease: { name: '网易云音乐', color: '#e5423e', id: 'netease', methods: ['qr', 'cookie'], web: true, hint: '用网易云音乐 App 扫码，或粘贴 music.163.com 的 Cookie。' },
    qq: { name: 'QQ音乐', color: '#1fb56f', id: 'qq', methods: ['cookie'], hint: '登录 y.qq.com 后，在浏览器控制台复制 document.cookie 全文粘贴到下方。' },
    kugou: { name: '酷狗音乐', color: '#2f8fff', id: 'kugou', methods: ['cookie'], hint: '登录 kugou.com 后，复制 www.kugou.com 的 Cookie（需包含 userid 与 t）粘贴到下方。' },
    bilibili: { name: '哔哩哔哩', color: '#fb7299', id: 'bilibili', methods: ['qr', 'cookie'], hint: '用哔哩哔哩 App 扫码，或粘贴包含 SESSDATA 的 Cookie。' },
    /* —— v5.40 新平台 —— */
    qishui: { name: '汽水音乐', color: '#1fc36b', id: 'qishui', methods: ['web', 'cookie'], web: true, hint: '点击「官方网页登录」打开抖音/汽水音乐网页扫码登录；也可以粘贴包含 sessionid 的 Cookie。未登录也能搜索和播放试听。' },
    youtube: { name: 'YouTube Music', color: '#ff0033', id: 'youtube', methods: ['cookie'], hint: '登录 music.youtube.com 后复制 Cookie（需包含 SAPISID / SID 等）粘贴到下方；需要能访问 YouTube 的网络环境。未登录也能搜索和播放。', emptyNote: '未读取到 YouTube Music 歌单：请确认 Cookie 有效，且当前网络能访问 YouTube Music。' },
    spotify: { name: 'Spotify', color: '#1ed760', id: 'spotify', methods: ['cookie'], hint: '粘贴 Spotify 应用凭证（client_id=...; client_secret=...）或 access_token=...；受官方限制只能搜索与试听 30 秒片段。', emptyNote: '没有读取到 Spotify 歌单：只有粘贴 access_token 的登录才能读取个人歌单；仅填 client_id / client_secret 时只支持搜索与试听。' },
    apple: { name: 'Apple Music', color: '#fa2d48', id: 'apple', methods: ['enable'], hint: 'Apple Music 免登录：点击「启用」即可搜索歌曲、专辑与歌手，并试听 30 秒片段（FairPlay 限制无法播放完整曲目）。', emptyNote: 'Apple Music 不提供网页歌单同步：可以在首页搜索里搜歌曲、专辑和歌手，并试听 30 秒片段。' },
  };
  const EQ_FREQ_LABELS = ['31', '62', '125', '250', '500', '1K', '2K', '4K', '8K', '16K'];
  const DEVICE_KIND_LABEL = { usb: 'USB 声卡', bluetooth: '蓝牙', hdmi: 'HDMI 输出', builtin: '内置声卡', virtual: '虚拟声卡', other: '其他' };

  /* v5.20：左侧栏可自定义排序 / 移除的导航项（设置项固定在最底部）
     v5.21：去掉各平台搜索入口与「我的音乐」总入口；平台入口只在关联该平台账号后出现，点击进入该平台的「我的音乐」
     v5.41：全局搜索并入首页（不再占独立导航项） */
  const NAV_DEFS = [
    // v5.33：全新首页（已同步平台 / 继续播放 / 私人雷达 / 雷达歌单 / 每日推荐 / 为你推荐）；v5.41：首页常驻搜索与联想
    { key: 'home', cat: '', label: '首页', route: 'home', icon: 'home' },
    { key: 'plat-netease', cat: '我的音乐', label: '网易云音乐', route: 'mymusic', platform: 'netease', icon: 'netease', plat: true, color: '#e5423e', dynamic: 'account' },
    { key: 'plat-qq', cat: '我的音乐', label: 'QQ音乐', route: 'mymusic', platform: 'qq', icon: 'qq', plat: true, color: '#17b26a', dynamic: 'account' },
    { key: 'plat-kugou', cat: '我的音乐', label: '酷狗音乐', route: 'mymusic', platform: 'kugou', icon: 'kugou', plat: true, color: '#2f8fff', dynamic: 'account' },
    { key: 'plat-bilibili', cat: '我的音乐', label: '哔哩哔哩', route: 'mymusic', platform: 'bilibili', icon: 'bilibili', plat: true, color: '#fb7299', dynamic: 'account' },
    { key: 'plat-qishui', cat: '我的音乐', label: '汽水音乐', route: 'mymusic', platform: 'qishui', icon: 'qishui', plat: true, color: '#1fc36b', dynamic: 'account' },
    { key: 'plat-youtube', cat: '我的音乐', label: 'YouTube Music', route: 'mymusic', platform: 'youtube', icon: 'youtube', plat: true, color: '#ff0033', dynamic: 'account' },
    { key: 'plat-spotify', cat: '我的音乐', label: 'Spotify', route: 'mymusic', platform: 'spotify', icon: 'spotify', plat: true, color: '#1ed760', dynamic: 'account' },
    { key: 'plat-apple', cat: '我的音乐', label: 'Apple Music', route: 'mymusic', platform: 'apple', icon: 'apple', plat: true, color: '#fa2d48', dynamic: 'account' },
    { key: 'downloads', cat: '资料库', label: '下载管理', route: 'downloads', icon: 'download', badge: 'dl' },
    { key: 'library', cat: '资料库', label: '已下载', route: 'library', icon: 'headset' },
    // v5.38：本地音乐（扫描本机文件夹，软件内播放，自动跨平台匹配封面与歌词）
    { key: 'local', cat: '资料库', label: '本地音乐', route: 'local', icon: 'folder' },
    { key: 'favorites', cat: '资料库', label: '我的歌', route: 'favorites', icon: 'heart' },
    // v5.36：历史听歌（参考网易云「最近播放」，可按来源歌单 / 每日推荐等筛选）
    { key: 'history', cat: '资料库', label: '历史听歌', route: 'history', icon: 'history' },
    // v5.60：听歌统计（累计时长 / 次数 / 趋势 / 时段 / 平台 / 常听歌曲）
    { key: 'stats', cat: '资料库', label: '听歌统计', route: 'stats', icon: 'chart' },
  ];
  const NAV_DEFAULT_ORDER = NAV_DEFS.map((d) => d.key);
  const NAV_DEF_MAP = Object.fromEntries(NAV_DEFS.map((d) => [d.key, d]));
  /* 全局搜索结果类型：综合 / 歌曲 / 歌手 / 专辑 / 歌单 */
  // v5.63：恢复专辑搜索，并把专辑排序延伸到平台与「我的歌」收藏
  const SEARCH_TYPES = ['all', 'song', 'artist', 'album', 'playlist'];
  /* v5.20：歌词页悬浮按钮 / 音量条无操作 15s 后自动淡出到界面外 */
  const NP_IDLE_MS = 15000;
  /* v5.63：右侧「列表 + 音量」控件独立计时——进入歌词页后固定 5s 自动吸附；之后只有触碰右缘热区才唤回 */
  const NP_SIDE_IDLE_MS = 5000;
  /* v5.24：歌单 / 已下载 / 我喜欢的长列表分块渲染令牌，切换页面或重新渲染时让旧队列自动作废 */
  let rowFeedToken = 0;
  /* v5.25：后台低内存 / 托盘联动状态 */
  let bgState = { active: false, lowMemory: false, hidden: false };
  let bgClearedViews = [];
  let bgReleasedPlatforms = [];
  let bgPendingAccountUpdate = false;
  let trayStateTimer = 0;
  /* v5.61：智能资源调度状态（由主进程按 CPU / 内存压力推送） */
  let resourceState = {
    enabled: true, level: 0, levelName: '从容', cpu: 0, memoryMB: 0,
    limits: { metadata: 2, match: 2, network: 2, prefetch: true },
    threads: { v8: 0, uv: 0, raster: 0 }, actions: 0,
  };
  let lastResourcePressureAt = 0;
  let resourceCleanupCount = 0;
  // v5.65：只限制后台预取任务，不再拦截任何用户可见的列表/页面渲染。
  // 资源调度进入承压档或后台低内存时，主界面、搜索、队列、我的歌等仍会立即绘制已有数据。
  function prefetchBlocked() {
    return (bgState.active && bgState.lowMemory) || (resourceState.enabled && resourceState.level >= 2);
  }

  /* ------------------------------------------------------------------ 状态 */
  const state = {
    base: '',
    port: 0,
    version: '',
    route: 'home',
    scope: 'all',
    keyword: '',
    lastQuery: '',
    resultsKey: '',
    searching: false,
    searchingScope: '',
    // v5.64：聚合搜索逐平台流式到达
    searchStreaming: false,
    searchPending: 0,
    results: null,
    searchError: '',
    searchType: 'all',
    searchExt: { playlists: null, albums: null, artists: null },
    extCache: new Map(),
    extMeta: { playlist: new Map(), album: new Map(), artist: new Map() },
    // v5.32：下载格式补丁（bootstrap 返回）与下载弹窗临时选择
    formatPatch: null,
    formatLabels: {},
    formatAll: [],
    dlPick: null,
    // v5.32：我的音乐 → 歌手分类里的歌手搜索（本页歌单聚合 + 各平台歌手）
    myArtistKw: '',
    myArtistExt: null,
    myArtistExtLoading: false,
    myArtistExtError: '',
    myArtistSeq: 0,
    // v5.63：我的音乐 → 专辑搜索与专辑排序；我的歌收藏里的专辑视图
    myAlbumKw: '',
    myAlbumExt: null,
    myAlbumExtLoading: false,
    myAlbumExtError: '',
    myAlbumSeq: 0,
    myAlbumSort: 'count-desc',
    favView: 'grid',
    favAlbumKw: '',
    favAlbumSort: 'count-desc',
    searchSeq: 0,
    searchPage: 1,
    searchHasMore: false,
    searchMoreLoading: false,
    cache: new Map(),
    // v5.33：首页 / 猜你喜欢 的歌曲列表缓存（wireLists 用 data-src 取对应歌曲数组）
    customSongs: new Map(),
    homeFeed: null,
    homeLoading: false,
    homeError: '',
    homeSeq: 0,
    // v5.49：首页「已同步的平台」默认收起，点击展开
    homeSyncOpen: false,
    maybeLike: null,
    maybeLikeLoading: false,
    maybeLikeError: '',
    maybeLikeSeq: 0,
    // v5.26：本次会话内已打开过的歌单快照（再次进入秒开，进入后台 / 切换账号时清空）
    plCache: new Map(),
    // v5.50：歌单卡片后层歌曲封面预览缓存 / 请求去重
    plPreviewCache: new Map(),
    plPreviewPending: new Set(),
    songIndex: new Map(),
    favorites: [],
    // v5.59.3：本地自建歌单与「我的歌」多列歌单视图状态
    localPlaylists: [],
    favDetailId: '',
    platformLikes: { netease: new Map(), qq: new Map(), kugou: new Map(), bilibili: new Map(), qishui: new Map(), youtube: new Map(), spotify: new Map(), apple: new Map() },
    likeBusy: new Set(),
    waveReady: false,
    waveSeeking: false,
    recent: [],
    // v5.36：历史听歌 [{ uid, song, at, src:{ type, id, name, platform } }]
    history: [],
    historyFilter: 'all',
    historyLimit: 120,
    // v5.60：听歌统计（累计时长 / 次数 / 按天 / 时段 / 平台 / 单曲）
    stats: { version: 1, totalMs: 0, totalPlays: 0, completedPlays: 0, firstAt: 0, lastAt: 0, songs: {}, daily: {}, platforms: {}, hoursMs: [], hoursPlays: [], updatedAt: 0 },
    statsRange: '30d',
    statsLoading: false,
    // v5.36：多选模式 { on, sel:Set<uid>, src, label }
    ms: { on: false, sel: new Set(), src: '', label: '' },
    library: [],
    libraryMap: {},
    tasks: [],
    notifiedDone: new Set(),
    dlSignature: '',
    dlTab: '',
    settings: {
      theme: 'dark',
      downloadDir: '',
      volume: 0.85,
      recentSearches: [],
      quality: { netease: 'auto', qq: 'auto', kugou: 'auto', bilibili: 'auto', qishui: 'auto', youtube: 'auto', spotify: 'auto', apple: 'auto' },
      downloadQuality: { netease: 'same', qq: 'same', kugou: 'same', bilibili: 'same', qishui: 'same', youtube: 'same', spotify: 'same', apple: 'same' },
      eq: { enabled: true, preset: 'flat', preamp: 0, bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], bass: 0, sub: 0, treble: 0, clarity: 0, air: 0, stereo: 0, reverb: 0, balance: 0, limiter: true },
      outputDeviceId: '',
      exclusive: false,
      // v5.31：独占播放时保持壁纸引擎联动（系统媒体会话 + 音频镜像到虚拟输出设备）
      weMirror: true,
      mirrorDeviceId: '',
      // v5.50：声道布局（auto 自动 / stereo 2.0 / quad 4.0 / surround51 5.1 / surround71 7.1）
      channelLayout: 'auto',
      motion: 'full',
      // v5.53：全局界面字体（空字符串 = 默认系统字体）；桌面歌词默认跟随，可单独覆盖
      uiFont: '',
      lyricSize: 'md',
      lyricScale: 0.9,
      lyricTrans: true,
      lyricKaraoke: true,
      lyricRuby: 'off',
      desktopLyric: false,
      desktopLyricLock: false,
      desktopLyricSize: 'md',
      desktopLyricScale: 1,
      desktopLyricOpacity: 1,
      desktopLyricFont: '',
      desktopLyricPlacement: 'bottom',
      desktopLyricFixed: false,
      desktopLyricColorMode: 'cover',
      desktopLyricColor: '#ffffff',
      updateFeed: '',
      navOrder: NAV_DEFAULT_ORDER.slice(),
      navHidden: [],
      // v5.25：后台与托盘
      closeToTray: true,
      minimizeToTray: false,
      backgroundLowMemory: true,
      platformBackground: { netease: true, qq: true, kugou: true, bilibili: true, qishui: true, youtube: true, spotify: true, apple: true },
      trayHintShown: false,
      myView: 'grid',
      myAlbumSort: 'count-desc',
      // v5.32
      lyricViewLines: 'one',
      desktopLyricLines: 'three',
      glassLevel: 'full',
      startRoute: 'last',
      lastRoute: 'home',
      pluginsEnabled: {},
      // v5.33：主题色（主色 / 副色）
      accentPrimary: '#fa2d48',
      accentSecondary: '#ff5f73',
      // v5.59.3：保存的主题配色 / 歌词配色
      savedThemeColors: [],
      savedLyricColors: [],
      // v5.38：主题风格（glass 默认液态玻璃，其余由主题插件注册）
      themeStyle: 'glass',
      // v5.52：本机身份（一起听昵称与在线发现 id）与历史一起听好友
      profileId: '',
      profileName: '',
      togetherFriends: [],
      // v5.59：悬浮小组件尺寸 / 歌曲界面封面形状 / 收起布局 / 超级性能模式
      desktopWidget: false,
      widgetOpacity: 1,
      widgetW: 364,
      widgetH: 174,
      widgetStyle: 'card',
      coverShape: 'square',
      npFocusLayout: 'classic',
      lyricsSpec: true,
      lyricsSpecMode: 'bottom',
      lyricsSpecOpacity: 0.92,
      lyricsSpecHeight: 1,
      lyricsSpecFocus: true,
      superPerf: false,
    reduceMotion: false,
    },
    // v5.38：本地音乐（主进程 LocalLibrary 的镜像）
    local: { loaded: false, folders: [], songs: [], scanning: false, matching: false, progress: null, filter: '', folder: 'all', byUid: new Map() },
    systemFonts: null,
    npFocus: false,
    npToolsOpen: false,
    navEditing: false,
    accounts: {},
    myPlatform: 'netease',
    myTab: 'playlists',
    myView: 'grid',
    platformSongs: {},
    myPlaylists: null,
    myLoading: false,
    myError: '',
    myRefreshing: false,
    myLoadedAt: 0,
    mySeq: 0,
    plPrefetchSig: {},
    playlist: null,
    // v5.31：歌单视图的排序与「只看已下载」筛选（只影响显示顺序，不改 state.playlist.songs 原序）
    plSort: 'default',
    plOnlyDl: false,
    paletteUid: '',
    bgKey: '',
    bgFront: 0,
    lyricRaf: 0,
    // v6.0：启动耗时 / 慢启动自适应标记（由主进程 bootStats 提供上次启动指标）
    bootStats: null,
    bootSlowLast: false,
    bootCostMs: 0,
    settingsTab: 'appearance',
    qualityPlatform: 'netease',
    lyricSegs: [],
    rubyKey: '',
    dlTimer: 0,
    dlSig: '',
    acctPlatform: '',
    acctQrKey: '',
    acctPollTimer: null,
    acctMode: 'qr',
    acctRelink: false,
    muted: false,
    resumeAt: 0,
    devices: [],
    devicesLoaded: false,
    devicesError: '',
    chromiumSinks: [],
    exclusiveActive: false,
    exInfo: null,
    eqBuilt: false,
    // v6.0：Peace 设备调音方案（扫描结果 / 当前生效方案 / 加载状态）
    peace: {
      presets: [], dirs: [], loading: false, loaded: false, error: '', resolvedId: '',
      query: '', results: [], searchQuery: '', searchLoading: false, searchError: '', searchTotal: 0, searchSeq: 0, searchTimer: 0,
    },
    queue: [],
    queueIndex: -1,
    repeat: 'off',
    shuffle: false,
    current: null,
    currentStream: null,
    loading: false,
    isPlaying: false,
    recovering: false,
    recoveredFor: '',
    wantPlay: false,
    autoSkip: 0,
    duration: 0,
    currentTime: 0,
    seeking: false,
    loadSeq: 0,
    // v6.0 统一播放内核：会话历史、起播耗时、错误自愈计数与预取状态
    playbackKernel: {
      startedAt: Date.now(), loadStartAt: 0, lastStartMs: 0, lastStartAt: 0, lastMode: '',
      errors: 0, lastError: '', recoveries: 0, history: [], prefetchAt: 0, prefetchUid: '',
      stalls: 0, stallRecovered: 0,
    },
    lyricLines: [],
    lyricIndex: -1,
    lyricView: null,
    npOpen: false,
    queueOpen: false,
    npToolsPanelOpen: false,
    npToolsTab: 'lyric',
    /* v5.51：一起听（host 房主 / guest 听众） */
    together: {
    role: '', room: '', peer: null, conn: null, call: null, calls: new Map(), guests: new Map(),
    audio: null, silentStream: null, silentCtx: null, state: null, recvAt: 0, status: '', statusType: '',
    connected: false, tick: 0, broadcast: 0, busy: false, peerName: '', settings: null, members: [],
    queue: null, qRev: 0, rev: 0, votes: {}, chat: [], lastStateAt: 0, clockOffset: 0, clockSynced: false, rtt: 0,
    pingTimer: 0, watchdog: 0, hostOffline: false, reconnectAttempt: 0, reconnectTimer: 0,
    reconnecting: false, everConnected: false, gen: 0, linkGen: 0, hostId: '', selfId: '', selfName: '',
    lastQSig: '', lastQSigAt: 0,
  },
    /* v5.52：本机昵称身份 / 在线状态 / 历史一起听好友 / 收到的邀请 */
    profile: { id: '', name: '' },
    togetherFriends: [],
    presence: { peer: null, started: false, ready: false, online: {}, checking: false, checkedAt: 0, inviting: '', retry: 0, retryTimer: 0, pollTimer: 0, conns: new Set(), waiters: new Set(), dialer: null, dialerPromise: null, spawnSeq: 0, mqttBus: null, mqttReady: false, mqttStarted: false, mqttRetryTimer: 0, mqttPending: new Map() },
    togetherInvite: null,
    /* v5.51：封面查看器 */
    coverViewer: { open: false },
    /* v5.51：多设备登录配对 */
    pairing: { role: '', code: '', peer: null, conn: null, timer: 0, tick: 0, status: '', type: '', platform: '', busy: false },
  };

  const audio = new Audio();
  audio.preload = 'auto';
  audio.crossOrigin = 'anonymous';
  const mqDark = window.matchMedia('(prefers-color-scheme: dark)');

  /* v6.3：纯 UI 轮询统一调度器（所有任务共享一个底层定时器；窗口隐藏/暂停时自动跳过非关键 UI 轮询）。
     一起听广播、心跳、看门狗、音频同步等实时网络定时器仍保留原生 setInterval，不走这里。 */
  function winAnimPaused() {
    return !!(document.documentElement && document.documentElement.classList.contains('win-anim-paused'));
  }
  const uiScheduler = (window.FairyScheduler && typeof window.FairyScheduler.createScheduler === 'function')
    ? window.FairyScheduler.createScheduler({ isBackground: () => document.hidden || winAnimPaused() })
    : null;
  document.addEventListener('visibilitychange', () => { if (!document.hidden && uiScheduler) uiScheduler.poke(); });

  /* ------------------------------------------------------------------ 工具 */
  function cleanSong(song) {
    if (!song) return song;
    const { local, filePath, coverFile, ...rest } = song;
    return rest;
  }
  function isFav(uid) {
    return state.favorites.some((s) => s.uid === uid);
  }
  /* v5.39：三态心形 —— 软件收藏(黄) / 平台我喜欢(红) / 两者都有(绿) */
  const LIKE_PLATFORMS = ['netease', 'qq', 'kugou', 'bilibili', 'qishui'];
  const LIKE_COLOR = { local: '#ffcf3f', platform: '#ff4d6d', both: '#35d07f' };
  function heartStateOf(song) {
    if (!song) return 'none';
    const fav = isFav(song.uid);
    const liked = platformLiked(song);
    if (fav && liked) return 'both';
    if (liked) return 'platform';
    if (fav) return 'local';
    return 'none';
  }
  function heartTitleOf(st, hasPlatform) {
    if (st === 'both') return '已收藏并喜欢（绿心）· 短按取消收藏，双击取消平台喜欢，长按取消两者';
    if (st === 'platform') return '平台已喜欢（红心）· 短按收藏，双击取消平台喜欢，长按收藏并喜欢';
    if (st === 'local') return hasPlatform ? '已收藏（黄心）· 短按取消收藏，双击喜欢到平台，长按收藏并喜欢' : '已收藏（黄心）· 短按取消收藏';
    return hasPlatform
      ? '短按收藏（黄心）· 双击平台我喜欢（红心）· 长按两者都有（绿心）'
      : '短按收藏（黄心）';
  }
  function likeSongId(song) {
    if (!song) return '';
    if (song.id != null && String(song.id).trim() !== '') return String(song.id).trim();
    const uid = String(song.uid || '');
    const i = uid.indexOf(':');
    return i > 0 ? uid.slice(i + 1) : '';
  }
  function likePlatform(song) {
    if (!song) return '';
    const pf = song.platform || (String(song.uid || '').split(':')[0] || '');
    return LIKE_PLATFORMS.includes(pf) ? pf : '';
  }
  function likeIdFromUid(uid) {
    const s = String(uid || '');
    const i = s.indexOf(':');
    return i > 0 ? s.slice(i + 1) : '';
  }
  function platformLikeValue(pf, id) {
    const m = state.platformLikes && state.platformLikes[pf];
    if (!m || id == null) return undefined;
    return m.get(String(id));
  }
  function platformLikeKnown(song) {
    const pf = likePlatform(song);
    if (!pf) return false;
    return platformLikeValue(pf, likeSongId(song)) !== undefined;
  }
  function platformLiked(song) {
    const pf = likePlatform(song);
    if (!pf) return false;
    return platformLikeValue(pf, likeSongId(song)) === true;
  }
  function findTaskFor(uid) {
    return state.tasks.find((t) => t.song && t.song.uid === uid && TASK_ACTIVE.includes(t.status));
  }
  function rememberSongs(list) {
    if (!Array.isArray(list)) return;
    for (const s of list) if (s && s.uid) state.songIndex.set(s.uid, s);
  }

  /* v5.30：歌单总时长（归一化后 duration 单位为秒） */
  function totalDurationText(list) {
    if (!Array.isArray(list) || !list.length) return '';
    let sec = 0;
    let known = 0;
    for (const s of list) {
      const d = Number(s && s.duration) || 0;
      if (d > 0) { sec += d; known++; }
    }
    if (known < 2 || sec < 60) return '';
    const min = Math.round(sec / 60);
    const h = Math.floor(min / 60);
    const m = min % 60;
    if (h <= 0) return `${m} 分钟`;
    return m ? `${h} 小时 ${m} 分` : `${h} 小时`;
  }
  function rememberAggregate(results) {
    for (const id of PLATFORM_ORDER) {
      const r = results && results[id];
      if (r && r.ok) rememberSongs(r.list);
    }
  }
  function rebuildLibraryMap() {
    state.libraryMap = {};
    for (const e of state.library) if (e && e.uid) state.libraryMap[e.uid] = e;
  }
  function resolvePlayable(song) {
    if (!song) return null;
    if (song.local) return song;
    // v5.38：收藏 / 历史里的本地歌曲会被 cleanSong 去掉 filePath 等字段，需要按 uid 找回完整曲目
    if (song.platform === 'local') {
      const full = state.local.byUid.get(song.uid) || state.local.songs.find((s) => s && s.uid === song.uid);
      if (full) return full;
      return song;
    }
    const entry = state.libraryMap[song.uid];
    if (entry && entry.song) return entry.song;
    return song;
  }
  function setImg(el, src) {
    if (!el) return;
    const target = src || U.PLACEHOLDER;
    el.dataset.fallback = '1';
    if (el.getAttribute('src') !== target) el.src = target;
  }
  function clamp01(v) {
    return SharedUtils.clamp01(v);
  }

  /* ------------------------------------------------------------------ 音效 / 输出辅助 */
  function defaultEq() {
    return {
      enabled: true, preset: 'flat', preamp: 0, bands: Array.from({ length: Engine.BANDS.length }, () => 0),
      // v5.36：Poweramp 风格音效扩展；v5.54 增加超低音 / 清晰度 / 空气感
      bass: 0, sub: 0, treble: 0, clarity: 0, air: 0, stereo: 0, reverb: 0, balance: 0, limiter: true,
    };
  }
  const clampNum = (v, lo, hi, d) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d;
  };
  function ensureEq() {
    const eq = state.settings.eq && typeof state.settings.eq === 'object' ? state.settings.eq : defaultEq();
    const bands = Array.from({ length: Engine.BANDS.length }, (_, i) => {
      const v = Number(eq.bands && eq.bands[i]);
      return Number.isFinite(v) ? Math.max(-12, Math.min(12, v)) : 0;
    });
    state.settings.eq = {
      enabled: eq.enabled !== false,
      preset: eq.preset || 'flat',
      preamp: Math.max(-12, Math.min(12, Number(eq.preamp) || 0)),
      bands,
      bass: clampNum(eq.bass, 0, 100, 0),
      sub: clampNum(eq.sub, 0, 100, 0),
      treble: clampNum(eq.treble, 0, 100, 0),
      clarity: clampNum(eq.clarity, 0, 100, 0),
      air: clampNum(eq.air, 0, 100, 0),
      stereo: clampNum(eq.stereo, 0, 100, 0),
      reverb: clampNum(eq.reverb, 0, 100, 0),
      balance: clampNum(eq.balance, -100, 100, 0),
      limiter: eq.limiter !== false,
    };
    return state.settings.eq;
  }
  function defaultPeaceSettings() {
    return { enabled: false, mode: 'auto', presetId: '', map: {}, dir: '', imported: [] };
  }
  function ensurePeace() {
    const raw = state.settings.peace && typeof state.settings.peace === 'object' ? state.settings.peace : {};
    const out = defaultPeaceSettings();
    out.enabled = raw.enabled === true;
    out.mode = raw.mode === 'manual' ? 'manual' : 'auto';
    out.presetId = String(raw.presetId || '');
    out.dir = String(raw.dir || '');
    out.map = raw.map && typeof raw.map === 'object' ? { ...raw.map } : {};
    out.imported = Array.isArray(raw.imported) ? raw.imported.filter((p) => p && p.id && Array.isArray(p.filters)) : [];
    state.settings.peace = out;
    return out;
  }
  function allPeacePresets() {
    const p = ensurePeace();
    const map = new Map();
    for (const x of [...(state.peace.presets || []), ...(p.imported || [])]) {
      if (x && x.id && !map.has(x.id)) map.set(x.id, x);
    }
    return Array.from(map.values());
  }
  function peacePresetById(id) {
    if (!id) return null;
    return allPeacePresets().find((p) => p.id === id) || null;
  }
  function deviceGuidOf(dev) {
    const m = /\{([0-9a-f-]{36})\}/i.exec(String((dev && dev.id) || ''));
    return m ? `{${m[1].toLowerCase()}}` : '';
  }
  function peaceScoreForDevice(p, dev) {
    if (!p || !dev || !Array.isArray(p.filters) || !p.filters.length || p.test || p.lastConfig) return 0;
    const guid = deviceGuidOf(dev);
    if (p.deviceGuid && guid && p.deviceGuid.toLowerCase() === guid) return 100;
    // 系统设备端点 GUID 可能在重装驱动/换 USB 口后变化，此时按设备型号名兜底匹配；
    // 但不允许只凭“耳机/扬声器”这类泛词匹配，避免把别的设备的调音方案套上来
    const dn = String(dev.name || '').toLowerCase();
    const generic = new Set(['耳机', 'headphones', 'headphone', '扬声器', 'speakers', 'speaker', 'headset', 'high definition audio device', 'realtek', 'audio']);
    const tokens = String(p.device || '').split(',').map((s) => s.trim().toLowerCase()).filter((s) => s.length >= 2);
    let specific = 0;
    let genericHit = 0;
    for (const t of tokens) {
      if (!dn.includes(t)) continue;
      if (generic.has(t)) genericHit += 1;
      else specific += 1;
    }
    if (!specific) return 0;
    return 50 + specific * 20 + genericHit * 5;
  }
  function resolvePeacePreset(force = false) {
    const p = ensurePeace();
    if (!p.enabled && !force) return null;
    if (p.mode === 'manual') {
      const sel = peacePresetById(p.presetId);
      return sel && sel.filters.length ? sel : null;
    }
    const dev = displayOutputDevice();
    if (!dev) return null;
    const guid = deviceGuidOf(dev);
    const mappedId = p.map[guid] || p.map[dev.id];
    if (mappedId) {
      const mp = peacePresetById(mappedId);
      if (mp && mp.filters.length) return mp;
    }
    let best = null;
    let bestScore = 0;
    for (const cand of allPeacePresets()) {
      if (cand.source === 'live' && cand.matched) continue;
      const s = peaceScoreForDevice(cand, dev);
      if (s > bestScore || (s === bestScore && s > 0 && best && ((cand.live && !best.live) || (cand.live === best.live && best.lastConfig && !cand.lastConfig)))) {
        best = cand;
        bestScore = s;
      }
    }
    return best;
  }
  /** 送给音频引擎的完整音效配置：在普通 EQ 上附加按设备解析出的 Peace 参数均衡 */
  function effectiveEqConfig() {
    const eq = ensureEq();
    const peq = resolvePeacePreset();
    const out = { ...eq, bands: eq.bands.slice() };
    if (peq && peq.filters && peq.filters.length) {
      // Peace 自带独立开关：即使普通音效总开关关闭，也能单独用 Peace 参数均衡
      out.enabled = true;
      out.peq = {
        enabled: true,
        name: peq.name || '',
        preamp: Number(peq.preamp) || 0,
        filters: peq.filters.slice(0, Engine.PEQ_MAX || 20).map((f) => ({ ...f })),
      };
      state.peace.resolvedId = peq.id;
    } else {
      state.peace.resolvedId = '';
    }
    return out;
  }
  function effectiveVolume() {
    return state.muted ? 0 : clamp01(state.settings.volume);
  }
  function currentPos() {
    // v5.71：一起听听众端 —— 按房主广播的位置 + 时钟偏移 / 本地经过时间推进；听众自己放歌时用本地播放器进度
    if (state.together.role === 'guest' && !state.together.selfDj && state.together.state) return tgGuestPositionSec();
    return state.exclusiveActive ? state.currentTime || 0 : audio.currentTime || 0;
  }
  function ensureEngine() {
    try {
      const ok = Engine.ensure(audio);
      if (ok) Engine.resume();
      return ok;
    } catch {
      return false;
    }
  }
  /** v5.78：在首次用户手势时提前建立并恢复共享音频上下文，避免异步加载流后 AudioContext 被自动播放策略挂起 */
  function bindSharedAudioUnlock() {
    if (bindSharedAudioUnlock.done) return;
    bindSharedAudioUnlock.done = true;
    const unlock = () => {
      try {
        if (state.settings.exclusive && !state.together.role) return;
        ensureEngine();
        Engine.resume();
      } catch { /* ignore */ }
    };
    try {
      document.addEventListener('pointerdown', unlock, { capture: true, passive: true });
      document.addEventListener('keydown', unlock, { capture: true });
      window.addEventListener('focus', unlock);
    } catch { /* ignore */ }
  }
  /** v5.78：共享播放开始后确认音频上下文确实在运行；若被挂起则再恢复一次并提示 */
  function watchSharedContext(seq) {
    if (!Engine.ctx) return;
    Engine.ensureRunning(700).then((ok) => {
      if (ok || seq !== state.loadSeq || state.settings.exclusive || state.together.role === 'guest') return;
      if (!state.wantPlay || audio.paused) return;
      try { Engine.ctx.resume().catch(() => {}); } catch { /* ignore */ }
      toast('共享输出未能启动：请点击播放按钮重试，或在设置中切换输出设备', 'warn', null, 3800);
    }).catch(() => {});
  }
  function pushEngineState() {
    const eq = effectiveEqConfig();
    Engine.setEq(eq);
    Engine.setVolume(clamp01(state.settings.volume));
    Engine.setMuted(state.muted || state.settings.volume <= 0);
  }
  function applyVolume() {
    pushEngineState();
    if (state.exclusiveActive) api.audio.exclusiveControl('volume', effectiveVolume()).catch(() => {});
    // v5.51：一起听听众端远程音频跟随本机音量
    try {
      if (state.together.audio && state.together.audio._inEngineGraph) { state.together.audio.volume = 1; try { Engine.setVolume(Math.max(0, Math.min(1, effectiveVolume()))); } catch { /* ignore */ } } else if (state.together.audio) state.together.audio.volume = effectiveVolume();
    } catch { /* ignore */ }
    updateVolumeUI();
    try { pushTrayState(true); } catch { /* ignore */ }
  }
  // v5.54：音效调节采用 240ms 防抖持久化；期间若发生其他设置写入，必须把待保存的 eq 一并带上，
  // 否则服务端返回的旧 eq 会覆盖本地尚未落盘的音效改动（调完音效马上动音量/切页时必现）。
  let eqRev = 0;
  let persistSeq = 0;
  function persistSettings(patch) {
    const outPatch = patch ? { ...patch } : {};
    if (!('eq' in outPatch) && commitEq.timer) {
      clearTimeout(commitEq.timer);
      commitEq.timer = 0;
      outPatch.eq = JSON.parse(JSON.stringify(ensureEq()));
    }
    const revAt = eqRev;
    const seq = ++persistSeq;
    return api.settings.set(outPatch).then((r) => {
      // 连续快速切换多个设置时，旧请求的响应可能晚到；只有最后一次请求才回写服务端规范化结果
      if (r && r.ok && seq === persistSeq) {
        const serverSettings = r.settings || {};
        const newerLocalEq = eqRev !== revAt ? state.settings.eq : null;
        state.settings = { ...state.settings, ...serverSettings };
        if (newerLocalEq) state.settings.eq = newerLocalEq;
      }
      return r;
    }).catch(() => null);
  }

  /* ------------------------------------------------------------------ 图标 & 主题 */
  function hydrateIcons(root = document) {
    $$('[data-icon]', root).forEach((el) => {
      const name = el.dataset.icon;
      el.removeAttribute('data-icon');
      if (el.childElementCount === 0 && !el.textContent.trim()) el.innerHTML = icon(name);
      else el.insertAdjacentHTML('afterbegin', icon(name));
    });
  }

  function applyTheme() {
    const pref = state.settings.theme || 'dark';
    let base = pref;
    if (pref === 'auto') base = mqDark.matches ? 'dark' : 'light';
    if (!['dark', 'light'].includes(base)) base = 'dark';
    const root = document.documentElement;
    // dataset.theme 是最终的视觉主题（dark / light）；themePref 记录明暗偏好
    root.dataset.theme = base;
    root.dataset.themePref = pref;
    root.dataset.scheme = base;
    // v5.33：主题色跟随明暗切换重新计算透明底（浅色 / 深色下 --accent-soft 浓度不同）
    applyAccentColors();
    applyUiFont();
    pushDesktopLyric(false);
    // v5.72：主题切换后同步主窗口底色，避免缩放 / 调整窗口时露出旧明暗底色
    try {
      const cs = getComputedStyle(root);
      const flatBg = root.dataset.fairyThemeKind === 'poweramp' ? cs.getPropertyValue('--pa-bg').trim() : '';
      const wbg = /^#[0-9a-fA-F]{6}$/.test(flatBg) ? flatBg : (root.dataset.theme === 'light' ? '#eceef4' : '#0b0b0e');
      if (api.win && typeof api.win.setBackground === 'function') api.win.setBackground(wbg);
    } catch { /* ignore */ }
  }

  /* ------------------------------------------------------------------ v5.53：全局字体 & 桌面歌词独立字体 */
  const UI_FONT_FALLBACK = '"SF Pro Display", "SF Pro Text", -apple-system, BlinkMacSystemFont, "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", "Segoe UI Variable Text", "Segoe UI", sans-serif';
  const FONT_GENERIC_FALLBACK = '"Microsoft YaHei UI", "Segoe UI", sans-serif';

  function cleanFontName(v) {
    return String(v == null ? '' : v).replace(/[\r\n]/g, '').trim().slice(0, 80);
  }
  function fontFamilyValue(name, fallback = UI_FONT_FALLBACK) {
    const f = cleanFontName(name);
    if (!f) return '';
    const safe = f.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return `"${safe}", ${fallback}`;
  }
  function uiFontName() {
    return cleanFontName(state.settings && state.settings.uiFont);
  }
  function desktopLyricFontName() {
    return cleanFontName(state.settings && state.settings.desktopLyricFont);
  }
  /** 桌面歌词最终生效的字体：单独指定优先，否则跟随全局字体 */
  function effectiveDesktopLyricFont() {
    return desktopLyricFontName() || uiFontName();
  }
  /** 把全局字体写入根元素 --font；歌词页、弹窗与所有控件都继承这一个变量 */
  function applyUiFont() {
    const root = document.documentElement;
    const name = uiFontName();
    if (name) {
      root.dataset.uiFont = 'custom';
      root.style.setProperty('--font', fontFamilyValue(name));
    } else {
      delete root.dataset.uiFont;
      root.style.removeProperty('--font');
    }
  }
  function syncGlobalFontControls() {
    const name = uiFontName();
    const fname = $('#gfFontName');
    if (fname) {
      fname.textContent = name || '默认（跟随系统）';
      fname.style.fontFamily = name ? fontFamilyValue(name, FONT_GENERIC_FALLBACK) : '';
    }
    const st = $('#setUiFontState');
    if (st) st.textContent = name || '默认';
    const reset = $('#gfFontReset');
    if (reset) reset.hidden = !name;
    const btn = $('#gfFontBtn');
    if (btn) btn.title = name ? `当前全局字体：${name}（点击更换）` : '选择全局字体';
  }

  /* ------------------------------------------------------------------ v5.33：主题色（主色 + 副色可自定义） */
  const ACCENT_PRESETS = [
    { id: 'red', name: '绯红', sub: 'Fairy Red', primary: '#fa2d48', secondary: '#ff5f73' },
    { id: 'teal', name: '青绿', sub: 'Jade Teal', primary: '#0fb5a3', secondary: '#58e2cb' },
    { id: 'sky', name: '天蓝', sub: 'Sky Blue', primary: '#2f8bfd', secondary: '#6fc0ff' },
  ];
  const ACCENT_DEFAULT = { primary: ACCENT_PRESETS[0].primary, secondary: ACCENT_PRESETS[0].secondary };
  const HEX6_RE = /^#[0-9a-fA-F]{6}$/;
  function normHex(v, fb) {
    const s = String(v == null ? '' : v).trim();
    return HEX6_RE.test(s) ? s.toLowerCase() : fb;
  }
  function hexToRgb(hex) {
    return SharedUtils.hexToRgbObject(hex);
  }
  function mixHex(hex, target, ratio) {
    const c = hexToRgb(hex);
    const ch = (a, b) => Math.round(a + (b - a) * ratio).toString(16).padStart(2, '0');
    return `#${ch(c.r, target[0])}${ch(c.g, target[1])}${ch(c.b, target[2])}`;
  }
  function accentColors() {
    const s = state.settings || {};
    return {
      primary: normHex(s.accentPrimary, ACCENT_DEFAULT.primary),
      secondary: normHex(s.accentSecondary, ACCENT_DEFAULT.secondary),
    };
  }
  function matchAccentPreset(c) {
    return ACCENT_PRESETS.find((p) => p.primary === c.primary && p.secondary === c.secondary) || null;
  }
  /* v5.56：把当前主题风格 / 明暗 / 主题色解析成快照同步给托盘迷你播放器与桌面悬浮小组件 */
  const TRAY_THEME_VAR_KEYS = [
    '--accent', '--accent-2', '--accent-rgb', '--accent-deep', '--accent-soft', '--accent-glow',
    '--pa-bg', '--pa-bg2', '--pa-accent', '--pa-accent2', '--pa-card', '--pa-border',
    '--pa-text', '--pa-text2', '--pa-on-accent', '--pa-radius', '--pa-accent-soft', '--pa-accent-glow',
    '--pa-font', '--pa-icon-stroke', '--pa-gap',
  ];
  function pushTrayTheme() {
    try {
      const root = document.documentElement;
      const cs = getComputedStyle(root);
      const vars = {};
      for (const key of TRAY_THEME_VAR_KEYS) {
        const val = cs.getPropertyValue(key).trim();
        if (val) vars[key] = val;
      }
      const FT = window.FairyThemes;
      const style = (FT && FT.getActive && FT.getActive()) || 'glass';
      const def = FT && typeof FT.get === 'function' ? FT.get(style) : null;
      api.tray.setTheme({
        style,
        kind: root.dataset.fairyThemeKind || (def && def.kind) || 'glass',
        tone: root.dataset.fairyThemeTone || (def && def.tone) || '',
        name: def && def.name ? def.name : '',
        vars,
      });
    } catch (e) { /* 忽略：托盘不可用时不影响主界面 */ }
  }
  function syncGlassTintUi() {
    const level = (state.settings && ['light', 'standard', 'rich'].includes(state.settings.glassTint)) ? state.settings.glassTint : 'standard';
    document.documentElement.dataset.glassTint = level;
    document.querySelectorAll('[data-glass-tint]').forEach((b) => {
      const on = b.dataset.glassTint === level;
      b.classList.toggle('btn-accent', on);
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-checked', String(on));
    });
  }
  function applyAccentColors() {
    const root = document.documentElement;
    const c = accentColors();
    const p = hexToRgb(c.primary);
    const s = hexToRgb(c.secondary);
    const kindNow = root.dataset.fairyThemeKind || '';
    const forcedTone = (['poweramp', 'hifi', 'paper', 'vinyl'].includes(kindNow) && root.dataset.fairyThemeTone) ? root.dataset.fairyThemeTone : '';
    const dark = (forcedTone || root.dataset.theme) !== 'light';
    syncGlassTintUi();
    root.style.setProperty('--accent', c.primary);
    root.style.setProperty('--accent-2', c.secondary);
    root.style.setProperty('--accent-rgb', `${p.r}, ${p.g}, ${p.b}`);
    root.style.setProperty('--accent-2-rgb', `${s.r}, ${s.g}, ${s.b}`);
    root.style.setProperty('--accent-soft', `rgba(${p.r}, ${p.g}, ${p.b}, ${dark ? 0.17 : 0.11})`);
    root.style.setProperty('--accent-deep', mixHex(c.primary, [0, 0, 0], 0.24));
    root.style.setProperty('--accent-glow', `rgba(${p.r}, ${p.g}, ${p.b}, ${dark ? 0.42 : 0.34})`);
    // 背景光晕也跟着主题色走，控件和背景不再撞色
    root.style.setProperty('--amb-1', `rgba(${s.r}, ${s.g}, ${s.b}, ${dark ? 0.44 : 0.5})`);
    root.style.setProperty('--amb-2', `rgba(${p.r}, ${p.g}, ${p.b}, ${dark ? 0.42 : 0.46})`);
    // v5.38：主题风格（液态玻璃 / 扁平风皮肤）在主题色之后重新套用
    try { if (window.FairyThemes && window.FairyThemes.reapply) window.FairyThemes.reapply(); } catch (e) {}
    // v5.58：扁平风皮肤自带明暗基调，data-theme 与皮肤基调保持一致（滚动条、原生控件、托盘同步都跟着变）
    if (['poweramp', 'hifi', 'paper', 'vinyl'].includes(root.dataset.fairyThemeKind) && root.dataset.fairyThemeTone) {
      root.dataset.theme = root.dataset.fairyThemeTone;
      root.dataset.scheme = root.dataset.fairyThemeTone;
    }
    // v5.56：主题色、明暗或主题风格变化后同步托盘迷你播放器与桌面悬浮小组件
    pushTrayTheme();
  }

  /* ------------------------------------------------------------------ v5.58：扁平风主题（原 Poweramp 皮肤转正） */
  const FlatSkins = window.FlatSkins;
  function flatImportedSkins() {
    return FlatSkins ? FlatSkins.normalizeImported(state.settings && state.settings.flatSkins) : [];
  }
  function flatSkinList() {
    return FlatSkins ? FlatSkins.all(flatImportedSkins()) : [];
  }
  function currentFlatSkin() {
    const id = (state.settings && state.settings.flatSkin) || 'sand';
    const list = flatSkinList();
    return list.find((s) => s.id === id) || list[0] || null;
  }
  function flatThemeDef(sk) {
    return {
      id: 'flat',
      name: '扁平风主题',
      author: 'Fairy Music',
      description: `${sk.name} · ${sk.description || (sk.light ? '浅色扁平界面' : '深色扁平界面')}`,
      kind: 'poweramp',
      tone: sk.light ? 'light' : 'dark',
      swatch: [sk.bg, sk.card, sk.accent, sk.text],
      builtin: true,
      vars: FlatSkins.themeVars(sk, true),
    };
  }
  function changeFlatSkin(id, opts) {
    if (!FlatSkins) return;
    const list = flatSkinList();
    const sk = list.find((s) => s.id === id);
    if (!sk) return;
    const FT = window.FairyThemes;
    if (!FT) return;
    const o = opts || {};
    const cur = currentFlatSkin();
    if (!o.force && cur && cur.id === sk.id && FT.getActive() === 'flat' && state.settings.flatSkin === sk.id) return;
    state.settings.flatSkin = sk.id;
    const def = flatThemeDef(sk);
    document.documentElement.dataset.flatSkin = sk.id;
    if (FT.get('flat')) FT.update(def); else FT.register(def);
    if (FT.getActive() !== 'flat') FT.setActive('flat');
    persistSettings({ flatSkin: sk.id });
    if (!o.silent) toast(`扁平风主题已切换为「${sk.name}」`, 'ok', null, 2000);
  }
  async function importFlatSkin() {
    if (!FlatSkins || !api.themes || typeof api.themes.pickSkin !== 'function') {
      toast('当前版本不支持导入皮肤', 'warn');
      return;
    }
    try {
      const r = await api.themes.pickSkin();
      if (!r || r.canceled) return;
      if (!r.ok) { toast((r.error && r.error.message) || '导入皮肤失败', 'err'); return; }
      const sk = FlatSkins.enrich(r.skin || {}, true);
      if (!sk || !r.skin) { toast('没有从文件里读到可用的配色', 'warn'); return; }
      if (!/^pa-[a-zA-Z0-9_-]{2,40}$/.test(String(sk.id))) sk.id = 'pa-imported';
      const next = FlatSkins.normalizeImported(flatImportedSkins().filter((x) => x.id !== sk.id).concat([sk]));
      if (!next.some((x) => x.id === sk.id)) { toast('皮肤数据无效，无法导入', 'err'); return; }
      state.settings.flatSkins = next;
      persistSettings({ flatSkins: next });
      await changeFlatSkin(sk.id, { force: true, silent: true });
      toast(`已导入扁平风皮肤「${sk.name}」`, 'ok', null, 2400);
    } catch (e) {
      toast('导入皮肤失败：' + ((e && e.message) || '文件无法解析'), 'err');
    }
  }
  function removeFlatSkin(id) {
    if (!FlatSkins) return;
    const list = flatImportedSkins();
    if (!list.some((s) => s.id === id)) return;
    const next = list.filter((s) => s.id !== id);
    state.settings.flatSkins = next;
    persistSettings({ flatSkins: next });
    const FT = window.FairyThemes;
    const active = FT && FT.getActive() === 'flat';
    if (active && ((state.settings.flatSkin || '') === id)) {
      changeFlatSkin('sand', { force: true, silent: true });
      toast('已移除导入的皮肤，并切回暖沙唱片', 'ok', null, 2200);
    } else {
      if ((state.settings.flatSkin || '') === id) { state.settings.flatSkin = 'sand'; persistSettings({ flatSkin: 'sand' }); }
      renderThemeStyles();
      toast('已移除导入的皮肤', 'ok', null, 2000);
    }
  }

  /* ------------------------------------------------------------------ v5.38 / v5.58：主题风格（正式主题 + 主题插件） */
  function renderThemeStyles() {
    const box = $('#setThemeStyles');
    if (!box) return;
    const FT = window.FairyThemes;
    const list = FT ? FT.list() : [];
    if (!list.length) { box.innerHTML = ''; return; }
    const kindLabel = (t) => {
      if (t.id === 'glass') return '默认';
      if (t.id === 'flat') return '正式';
      if (t.id === 'poweramp' || t.kind === 'poweramp') return '皮肤';
      if (t.builtin) return '内置';
      return '插件';
    };
    box.innerHTML = list.map((t) => {
      const sw = (Array.isArray(t.swatch) && t.swatch.length ? t.swatch : ['#1a1a1e', '#2a2a30']).slice(0, 4)
        .map((c) => `<i style="background:${U.esc(String(c))}"></i>`).join('');
      return `<button type="button" class="ts-card${t.active ? ' is-active' : ''}" data-theme-style="${U.esc(t.id)}" role="radio" aria-checked="${t.active ? 'true' : 'false'}">
        <span class="ts-sw" aria-hidden="true">${sw}</span>
        <span class="ts-tx">
          <span class="ts-head"><b>${U.esc(t.name || t.id)}</b><em class="ts-kind">${kindLabel(t)}</em></span>
          <i>${U.esc(t.description || '')}</i>
        </span>
        <span class="ts-check" aria-hidden="true">${icon('check')}</span>
      </button>`;
    }).join('');
    hydrateIcons(box);
    const active = list.find((t) => t.active) || list[0];
    const st = $('#setThemeStyleState');
    if (st) st.textContent = active ? active.name : '玻璃风格';
    syncThemeDependentSettings();
  }
  function renderFlatSkinPanel() {
    const box = $('#flatSkinPanel');
    if (!box) return;
    const FT = window.FairyThemes;
    const active = !!(FT && FT.getActive() === 'flat' && FlatSkins);
    box.hidden = !active;
    if (!active) { box.innerHTML = ''; return; }
    const list = flatSkinList();
    const cur = currentFlatSkin();
    const cards = list.map((sk) => {
      const on = !!(cur && cur.id === sk.id);
      const sub = sk.imported ? `导入皮肤${sk.author ? ' · ' + sk.author : ''}` : (sk.description || '内置皮肤');
      return `<div class="pa-skin${on ? ' is-active' : ''}" data-flat-skin="${U.esc(sk.id)}" role="button" tabindex="0" aria-pressed="${on ? 'true' : 'false'}" title="${U.esc(sk.description || sk.name)}">
        <span class="pa-skin-sw" aria-hidden="true"><i style="background:${U.esc(sk.bg)}"></i><i style="background:${U.esc(sk.card)}"></i><i style="background:${U.esc(sk.accent)}"></i></span>
        <span class="pa-skin-tx"><b>${U.esc(sk.name)}${on ? '<span class="fs-cur">当前</span>' : ''}</b><i>${U.esc(sub)}</i></span>
        ${sk.imported ? `<span class="pa-skin-act"><button type="button" class="pa-btn is-danger" data-flat-remove="${U.esc(sk.id)}" title="移除这个导入的皮肤">移除</button></span>` : ''}
      </div>`;
    }).join('');
    box.innerHTML = `<div class="flat-skin-head"><span class="fs-title">扁平风皮肤 · 当前 ${U.esc(cur ? cur.name : '暖沙唱片')}</span><span class="fs-actions"><button type="button" class="pa-btn is-primary" id="flatSkinImport" title="导入 Poweramp 皮肤文件">导入皮肤文件</button></span></div><div class="pa-grid">${cards}</div><div class="pa-note">内置暖沙唱片 / 琥珀电台 / 深海蓝调 / 墨黑磁带；也可导入 Poweramp 皮肤文件（.apk / .zip / .json / .xml），自动读取配色、圆角、字体风格、图标线条与背景图。</div>`;
  }
  /* v5.38.1 / v5.58：按当前主题风格显示 / 隐藏 / 禁用只对某类主题有效的设置项
     - 主题色：液态玻璃生效（扁平风使用皮肤自带强调色）
     - 毛玻璃效果：仅液态玻璃生效
     - 明暗模式：扁平风皮肤自带明暗基调，控件置灰并说明原因 */
  function syncThemeDependentSettings() {
    const root = document.documentElement;
    const kind = root.dataset.fairyThemeKind || 'glass';
    const FT = window.FairyThemes;
    const activeId = (FT && FT.getActive && FT.getActive()) || 'glass';
    const isFlat = activeId === 'flat';
    const showAccent = kind !== 'poweramp';
    const showGlass = kind === 'glass';
    $$('.set-group-accent').forEach((el) => el.classList.toggle('is-theme-hidden', !showAccent));
    $$('.set-group-glass').forEach((el) => el.classList.toggle('is-theme-hidden', !showGlass));
    const row = $('#setThemeModeRow');
    const seg = $('#setTheme');
    if (row) row.classList.toggle('is-disabled', isFlat);
    if (seg) seg.querySelectorAll('button').forEach((b) => { b.disabled = isFlat; b.title = isFlat ? '扁平风皮肤自带明暗基调' : ''; });
    const modeState = $('#setThemeModeState');
    if (modeState) modeState.textContent = isFlat ? '跟随皮肤' : '';
    const modeDesc = $('#setThemeModeDesc');
    if (modeDesc) {
      modeDesc.textContent = isFlat
        ? '扁平风皮肤自带明暗基调，切换皮肤即可改变明暗；换回玻璃风格后可自由选择浅色、深色或自动。'
        : '浅色、深色或跟随系统。';
    }
    renderFlatSkinPanel();
  }
  function changeThemeStyle(id) {
    const FT = window.FairyThemes;
    if (!FT || !id) return;
    const cur = FT.getActive();
    if (cur === id) return;
    if (id === 'flat') {
      // 扁平风：确保当前皮肤的配色先写入主题定义
      const sk = currentFlatSkin();
      if (sk) {
        const def = flatThemeDef(sk);
        if (FT.get('flat')) FT.update(def); else FT.register(def);
        document.documentElement.dataset.flatSkin = sk.id;
      }
    }
    const ok = FT.setActive(id);
    if (!ok) {
      toast('该主题尚未启用，请先在「插件」中开启对应的主题插件', 'warn', null, 2800);
      return;
    }
    const t = FT.list().find((x) => x.active);
    toast(id === 'flat' && currentFlatSkin() ? `主题风格已切换为「扁平风主题 · ${currentFlatSkin().name}」` : `主题风格已切换为「${t ? t.name : id}」`, 'ok', null, 2000);
  }
  function initThemeManager() {
    const FT = window.FairyThemes;
    if (!FT || FT.__configured) return;
    const s = state.settings;
    let dirty = false;
    const imported = flatImportedSkins();
    if (JSON.stringify(imported) !== JSON.stringify(Array.isArray(s.flatSkins) ? s.flatSkins : [])) { s.flatSkins = imported; dirty = true; }
    // v5.58：旧 Poweramp 主题风格（pa-preset-* / 导入的 pa-xxx）迁移为正式扁平风主题
    const legacy = String(s.themeStyle || '');
    if (legacy && legacy !== 'glass' && legacy !== 'flat' && /^pa-/.test(legacy)) {
      const mapped = FlatSkins ? FlatSkins.fromLegacyStyle(legacy, imported) : '';
      s.themeStyle = 'flat';
      s.flatSkin = mapped || 'sand';
      dirty = true;
    }
    if (!s.themeStyle) { s.themeStyle = 'glass'; dirty = true; }
    // v5.58：扁平风主题是正式主题，无论当前是否激活都先注册，设置里的主题卡片才会显示
    {
      const list = flatSkinList();
      let sk = list.find((x) => x.id === s.flatSkin) || list[0];
      if (!sk && FlatSkins) sk = FlatSkins.enrich(FlatSkins.PRESETS[0], false);
      if (sk) {
        if (s.themeStyle === 'flat' && s.flatSkin !== sk.id) { s.flatSkin = sk.id; dirty = true; }
        FT.register(flatThemeDef(sk));
        if (s.themeStyle === 'flat') document.documentElement.dataset.flatSkin = sk.id;
      }
    }
    if (dirty) persistSettings({ themeStyle: s.themeStyle, flatSkin: s.flatSkin || 'sand', flatSkins: imported });
    registerStudioThemes(FT);
    FT.configure({
      initial: s.themeStyle || 'glass',
      persist: (id) => { state.settings.themeStyle = id; persistSettings({ themeStyle: id }); },
      onChange: (id) => {
        state.settings.themeStyle = id;
        if (id === 'flat') {
          const sk = currentFlatSkin();
          if (sk) document.documentElement.dataset.flatSkin = sk.id;
          applyAccentColors();
          renderThemeStyles();
          return;
        }
        delete document.documentElement.dataset.flatSkin;
        // 切回液态玻璃 / 其它主题：applyTheme 会重新按明暗偏好套用主题色、字体并同步托盘
        applyTheme();
        renderThemeStyles();
      },
    });
    FT.__configured = true;
  }
  function renderAccentSetting() {
    const c = accentColors();
    const preset = matchAccentPreset(c);
    $$('#setAccentPresets button').forEach((b) => {
      const on = !!preset && b.dataset.accentPreset === preset.id;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-checked', String(on));
    });
    const pi = $('#setAccentPrimary');
    const si = $('#setAccentSecondary');
    if (pi && document.activeElement !== pi) pi.value = c.primary;
    if (si && document.activeElement !== si) si.value = c.secondary;
    const ph = $('#setAccentPrimaryHex');
    const sh = $('#setAccentSecondaryHex');
    if (ph) ph.textContent = c.primary.toUpperCase();
    if (sh) sh.textContent = c.secondary.toUpperCase();
    const st = $('#setAccentState');
    if (st) st.textContent = preset ? preset.name : '自定义';
    renderSavedThemeColors();
  }
  let accentSaveTimer = 0;
  function commitAccent(primary, secondary, opts = {}) {
    const prev = accentColors();
    const next = {
      primary: normHex(primary, prev.primary),
      secondary: normHex(secondary, prev.secondary),
    };
    state.settings.accentPrimary = next.primary;
    state.settings.accentSecondary = next.secondary;
    applyAccentColors();
    renderAccentSetting();
    clearTimeout(accentSaveTimer);
    const save = () => {
      accentSaveTimer = 0;
      persistSettings({ accentPrimary: next.primary, accentSecondary: next.secondary });
    };
    if (opts.immediate) save();
    else accentSaveTimer = setTimeout(save, 160);
    if (opts.toast) toast(opts.toast, 'ok', null, 2000);
  }
  function applyAccentPreset(id) {
    const p = ACCENT_PRESETS.find((x) => x.id === id);
    if (!p) return;
    const cur = accentColors();
    if (cur.primary === p.primary && cur.secondary === p.secondary) return;
    commitAccent(p.primary, p.secondary, { immediate: true, toast: `主题色已切换为「${p.name}」` });
  }
  function resetAccentColors() {
    const cur = accentColors();
    if (cur.primary === ACCENT_DEFAULT.primary && cur.secondary === ACCENT_DEFAULT.secondary) return;
    commitAccent(ACCENT_DEFAULT.primary, ACCENT_DEFAULT.secondary, { immediate: true, toast: '已恢复默认主题色「绯红」' });
  }

  /* ------------------------------------------------------------------ v5.59.3：保存 / 一键套用配色 */
  function newSavedColorId(prefix) {
    return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  }
  function savedColorList(key) {
    const list = state.settings && Array.isArray(state.settings[key]) ? state.settings[key] : [];
    return list.filter((it) => it && it.id && it.name);
  }
  function renderSavedThemeColors() {
    const box = $('#setSavedThemeColors');
    if (!box) return;
    const list = savedColorList('savedThemeColors');
    if (!list.length) {
      box.innerHTML = '<div class="color-save-empty">还没有保存的主题配色，调好上面的主色与副色后点「保存当前配色」。</div>';
      return;
    }
    const cur = accentColors();
    box.innerHTML = list.map((it) => {
      const on = cur.primary === it.primary && cur.secondary === it.secondary;
      return `<div class="color-chip${on ? ' is-active' : ''}" role="button" tabindex="0" data-saved-theme="${U.esc(it.id)}" title="套用「${U.esc(it.name)}」">
        <span class="color-chip-sw"><i style="background:${U.esc(it.primary)}"></i><i style="background:${U.esc(it.secondary)}"></i></span>
        <span class="color-chip-name">${U.esc(it.name)}</span>
        ${on ? '<span class="color-chip-on">当前</span>' : ''}
        <button class="color-chip-x" type="button" data-del-theme-color="${U.esc(it.id)}" title="删除这个配色">${icon('close')}</button>
      </div>`;
    }).join('');
  }
  function renderSavedLyricColors() {
    const box = $('#setSavedLyricColors');
    if (!box) return;
    const list = savedColorList('savedLyricColors');
    if (!list.length) {
      box.innerHTML = '<div class="color-save-empty">还没有保存的歌词配色，切到「自定义」调好颜色后点「保存当前歌词色」。</div>';
      return;
    }
    const mode = dlColorMode();
    const col = dlColorValue();
    box.innerHTML = list.map((it) => {
      const on = mode === 'custom' && col === it.color;
      return `<div class="color-chip${on ? ' is-active' : ''}" role="button" tabindex="0" data-saved-lyric="${U.esc(it.id)}" title="套用「${U.esc(it.name)}」">
        <span class="color-chip-sw is-one"><i style="background:${U.esc(it.color)}"></i></span>
        <span class="color-chip-name">${U.esc(it.name)}</span>
        ${on ? '<span class="color-chip-on">当前</span>' : ''}
        <button class="color-chip-x" type="button" data-del-lyric-color="${U.esc(it.id)}" title="删除这个配色">${icon('close')}</button>
      </div>`;
    }).join('');
  }
  function openSaveThemeColorDialog() {
    const c = accentColors();
    const list = savedColorList('savedThemeColors');
    const dup = list.find((it) => it.primary === c.primary && it.secondary === c.secondary);
    if (dup) { toast(`当前配色已经保存为「${dup.name}」`, 'info', null, 2000); return; }
    if (list.length >= 24) { toast('最多保存 24 组主题配色，请先删除不用的配色', 'info', null, 2400); return; }
    const defName = `我的配色 ${list.length + 1}`;
    openPromptDialog({
      title: '保存主题配色', icon: 'palette',
      desc: `保存当前主色 ${c.primary.toUpperCase()} 与副色 ${c.secondary.toUpperCase()}，之后在设置里点一下色卡就能套用。`,
      label: '配色名称', value: defName, maxLength: 24, placeholder: '例如：晚霞 / 薄荷夏日',
      confirmText: '保存配色', emptyTip: '请给这套配色起个名字',
      onSubmit: (name) => {
        const item = { id: newSavedColorId('tc_'), name: String(name).trim().slice(0, 24) || defName, primary: c.primary, secondary: c.secondary };
        const next = [...savedColorList('savedThemeColors'), item].slice(0, 24);
        state.settings.savedThemeColors = next;
        renderSavedThemeColors();
        persistSettings({ savedThemeColors: next }).then(() => renderSavedThemeColors()).catch(() => {});
        toast(`已保存主题配色「${item.name}」`, 'ok', null, 2000);
      },
    });
  }
  function applySavedThemeColor(id) {
    const it = savedColorList('savedThemeColors').find((x) => x.id === id);
    if (!it) return;
    commitAccent(it.primary, it.secondary, { immediate: true, toast: `已套用主题配色「${it.name}」` });
  }
  function deleteSavedThemeColor(id) {
    const it = savedColorList('savedThemeColors').find((x) => x.id === id);
    const next = savedColorList('savedThemeColors').filter((x) => x.id !== id);
    state.settings.savedThemeColors = next;
    renderSavedThemeColors();
    persistSettings({ savedThemeColors: next }).then(() => renderSavedThemeColors()).catch(() => {});
    toast(it ? `已删除主题配色「${it.name}」` : '已删除保存的配色', 'ok', null, 1800);
  }
  function openSaveLyricColorDialog() {
    if (dlColorMode() !== 'custom') {
      toast('请先切到「自定义」并调好歌词颜色，再保存', 'info', null, 2400);
      return;
    }
    const col = dlColorValue();
    const list = savedColorList('savedLyricColors');
    const dup = list.find((it) => it.color === col);
    if (dup) { toast(`当前歌词颜色已经保存为「${dup.name}」`, 'info', null, 2000); return; }
    if (list.length >= 24) { toast('最多保存 24 组歌词配色，请先删除不用的配色', 'info', null, 2400); return; }
    const defName = `歌词色 ${list.length + 1}`;
    openPromptDialog({
      title: '保存歌词配色', icon: 'palette',
      desc: `保存当前歌词颜色 ${col.toUpperCase()}，之后在设置里点一下色卡就能恢复到桌面歌词。`,
      label: '配色名称', value: defName, maxLength: 24, placeholder: '例如：奶油白 / 薄荷绿',
      confirmText: '保存歌词色', emptyTip: '请给这个歌词颜色起个名字',
      onSubmit: (name) => {
        const item = { id: newSavedColorId('lc_'), name: String(name).trim().slice(0, 24) || defName, color: col };
        const next = [...savedColorList('savedLyricColors'), item].slice(0, 24);
        state.settings.savedLyricColors = next;
        renderSavedLyricColors();
        persistSettings({ savedLyricColors: next }).then(() => renderSavedLyricColors()).catch(() => {});
        toast(`已保存歌词配色「${item.name}」`, 'ok', null, 2000);
      },
    });
  }
  function applySavedLyricColor(id) {
    const it = savedColorList('savedLyricColors').find((x) => x.id === id);
    if (!it) return;
    setDlColor('custom', it.color);
    renderSavedLyricColors();
    toast(`已套用歌词配色「${it.name}」`, 'ok', null, 2000);
  }
  function deleteSavedLyricColor(id) {
    const it = savedColorList('savedLyricColors').find((x) => x.id === id);
    const next = savedColorList('savedLyricColors').filter((x) => x.id !== id);
    state.settings.savedLyricColors = next;
    renderSavedLyricColors();
    persistSettings({ savedLyricColors: next }).then(() => renderSavedLyricColors()).catch(() => {});
    toast(it ? `已删除歌词配色「${it.name}」` : '已删除保存的配色', 'ok', null, 1800);
  }

  /* ------------------------------------------------------------------ Toast / 菜单 */
  var desktopToastCtrl = null;
  function toast(text, type = 'info', action = null, duration = 2800) {
    if (!desktopToastCtrl) desktopToastCtrl = createStackToastController({ getLayer: () => $('#toastLayer'), iconHtml: (name) => icon(name), escapeHtml: (s) => U.esc(s), doc: document });
    return desktopToastCtrl.show(text, type, action, duration);
  }

  function closeMenu() {
    const layer = $('#menuLayer');
    layer.classList.remove('open');
    layer.innerHTML = '';
  }

  /** items: [{icon,label,meta,checked,fn,danger} | {sep:true}] */
  function openMenu(x, y, items) {
    const layer = $('#menuLayer');
    layer.innerHTML = '';
    layer.classList.add('open');
    const menu = document.createElement('div');
    menu.className = 'popmenu';
    for (const it of items) {
      if (it.sep) {
        const s = document.createElement('div');
        s.className = 'menu-sep';
        menu.appendChild(s);
        continue;
      }
      const b = document.createElement('button');
      b.className = SharedMenu.menuItemClassName(it);
      b.innerHTML = SharedMenu.menuItemInnerHtml(it, icon, (s) => U.esc(s));
      b.addEventListener('click', (ev) => {
        ev.stopPropagation();
        closeMenu();
        try { if (it.fn) it.fn(); } catch (e) { console.error(e); }
      });
      menu.appendChild(b);
    }
    layer.appendChild(menu);
    const mw = menu.offsetWidth;
    const mh = menu.offsetHeight;
    const placement = SharedMenu.computeMenuPlacement(x, y, mw, mh, window.innerWidth, window.innerHeight);
    menu.classList.toggle('is-up', placement.up);
    menu.style.left = `${placement.left}px`;
    menu.style.top = `${placement.top}px`;
  }

  /* ------------------------------------------------------------------ v5.20 侧边栏：自定义排序 / 移除（可随时恢复） */
  function navState() {
    const s = state.settings || {};
    const rawOrder = Array.isArray(s.navOrder) ? s.navOrder : [];
    const order = [];
    for (const k of rawOrder) if (NAV_DEF_MAP[k] && !order.includes(k)) order.push(k);
    // v5.33：老用户第一次拿到「首页」时放到最上面，其余保持原顺序
    if (!order.includes('home')) order.unshift('home');
    for (const k of NAV_DEFAULT_ORDER) if (!order.includes(k)) order.push(k);
    const rawHidden = Array.isArray(s.navHidden) ? s.navHidden : [];
    const hidden = new Set(rawHidden.filter((k) => NAV_DEF_MAP[k]));
    return { order, hidden };
  }

  function persistNav() {
    const { order, hidden } = navState();
    state.settings.navOrder = order;
    state.settings.navHidden = Array.from(hidden);
    persistSettings({ navOrder: order, navHidden: state.settings.navHidden });
  }

  /* v5.21：平台入口只在关联对应账号后可见（编辑模式与「已移除」托盘同样过滤） */
  function navRenderable(d) {
    if (!d) return false;
    if (d.dynamic === 'account') return !!acctOf(d.platform).loggedIn;
    return true;
  }

  function syncNavActive() {
    const pl = state.playlist;
    const plFromMy = state.route === 'playlist' && pl && (pl.origin || 'mymusic') === 'mymusic';
    $$('.nav-item').forEach((b) => {
      if (!b.dataset || !b.dataset.route) return;
      let active = false;
      // v5.41：搜索已并入首页，搜索态下高亮首页
      if (b.dataset.route === 'home') active = state.route === 'home' || state.route === 'search';
      else if (b.dataset.route === 'mymusic') {
        const pf = b.dataset.platform;
        active = (state.route === 'mymusic' && pf === state.myPlatform) || (plFromMy && pf === pl.platform);
      } else active = b.dataset.route === state.route;
      b.classList.toggle('active', active);
    });
  }

  function navItemHTML(d, editing) {
    const badge = d.badge === 'dl' ? '<span class="nav-badge" id="navDlBadge" hidden></span>' : '';
    const remove = editing
      ? `<span class="nav-edit-remove" role="button" data-nav-remove="${d.key}" title="从侧边栏移除" aria-label="移除 ${U.esc(d.label)}">${icon('x')}</span>`
      : '';
    return `<button class="nav-item" type="button" data-nav-key="${d.key}" data-route="${d.route}"${d.platform ? ` data-platform="${d.platform}"` : ''}>
      <span class="nav-edit-grip" aria-hidden="true">${icon('grip')}</span>
      <span class="nav-ic${d.plat ? ' nav-plat' : ''}"${d.plat ? ` style="--pc:${d.color}"` : ''}>${icon(d.icon)}</span>
      <span class="nav-text">${U.esc(d.label)}</span>${badge}${remove}
    </button>`;
  }

  function navHiddenTrayHTML(order, hidden) {
    const items = order.filter((k) => hidden.has(k)).map((k) => NAV_DEF_MAP[k]).filter((d) => navRenderable(d));
    if (!items.length) return '';
    return `<div class="nav-hidden" id="navHidden">
      <div class="nav-hidden-head"><span>已移除</span><span class="nav-hidden-tip">点按恢复到侧边栏</span></div>
      <div class="nav-hidden-list">${items
        .map(
          (d) => `<button class="nav-hidden-chip" type="button" data-nav-restore="${d.key}" title="恢复「${U.esc(d.label)}」到侧边栏">${icon(d.icon)}<span class="nav-hidden-name">${U.esc(d.label)}</span><span class="nav-hidden-plus" aria-hidden="true">+</span></button>`
        )
        .join('')}</div>
    </div>`;
  }

  function renderNav() {
    const nav = $('#nav');
    if (!nav) return;
    const { order, hidden } = navState();
    const editing = !!state.navEditing;
    const hasDyn = NAV_DEFS.some((d) => d.dynamic === 'account' && navRenderable(d));
    let html = '';
    if (editing) {
      const visible = order.filter((k) => !hidden.has(k) && navRenderable(NAV_DEF_MAP[k]));
      if (!visible.length) html += '<div class="nav-empty-tip">侧边栏已清空<br>点上方「恢复默认」可以全部找回</div>';
      html += visible.map((k) => navItemHTML(NAV_DEF_MAP[k], true)).join('');
      if (!hasDyn) html += '<div class="nav-empty-tip nav-dyn-tip">关联音乐平台账号后<br>该平台的入口会自动出现在这里</div>';
      html += navHiddenTrayHTML(order, hidden);
    } else {
      let lastCat = '';
      for (const k of order) {
        if (hidden.has(k)) continue;
        const d = NAV_DEF_MAP[k];
        if (!navRenderable(d)) continue;
        if (d.cat && d.cat !== lastCat) {
          html += `<div class="nav-label">${U.esc(d.cat)}</div>`;
          lastCat = d.cat;
        }
        html += navItemHTML(d, false);
      }
      if (!html) html = '<div class="nav-empty-tip">侧边栏项目已全部移除<br>点品牌右侧的列表按钮可重新整理或恢复</div>';
    }
    nav.innerHTML = html;
    nav.classList.add('nav-relayout');
    requestAnimationFrame(() => requestAnimationFrame(() => nav.classList.remove('nav-relayout')));
    syncNavActive();
    updateNavBadge();
  }

  /* 重排 / 隐藏 / 恢复时让剩余项目平滑滑到新位置，新出现的项目轻轻浮入 */
  function withNavFlip(mutate) {
    const nav = $('#nav');
    if (!nav) {
      mutate();
      return;
    }
    const prev = new Map();
    $$('.nav-item[data-nav-key]', nav).forEach((el) => prev.set(el.dataset.navKey, el.getBoundingClientRect()));
    mutate();
    if (reduceMotion()) return;
    $$('.nav-item[data-nav-key]', nav).forEach((el) => {
      const before = prev.get(el.dataset.navKey);
      const after = el.getBoundingClientRect();
      if (!before) {
        try {
          el.animate(
            [
              { opacity: 0, transform: 'translateY(8px) scale(0.97)' },
              { opacity: 1, transform: 'translateY(0) scale(1)' },
            ],
            { duration: MOTION.base, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
          );
        } catch { /* ignore */ }
        return;
      }
      const dy = before.top - after.top;
      const dx = before.left - after.left;
      if (Math.abs(dy) > 0.5 || Math.abs(dx) > 0.5) {
        try {
          el.animate(
            [
              { transform: `translate(${dx}px, ${dy}px)` },
              { transform: 'translate(0, 0)' },
            ],
            { duration: MOTION.slow, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
          );
        } catch { /* ignore */ }
      }
    });
  }

  function setNavEditing(on) {
    on = !!on;
    if (!!state.navEditing === on) return;
    if (navDrag) endNavDrag(null, false);
    state.navEditing = on;
    const sb = $('#sidebar');
    const btn = $('#navEditBtn');
    const bar = $('#navEditBar');
    if (sb) sb.classList.toggle('nav-editing', on);
    if (btn) {
      btn.classList.toggle('is-on', on);
      btn.setAttribute('aria-pressed', String(on));
      btn.title = on ? '完成编辑' : '自定义侧边栏';
      btn.setAttribute('aria-label', btn.title);
      btn.innerHTML = icon(on ? 'check' : 'list');
    }
    if (bar) bar.hidden = !on;
    withNavFlip(() => renderNav());
  }

  function removeNavItem(key) {
    const d = NAV_DEF_MAP[key];
    if (!d) return;
    const { hidden } = navState();
    if (hidden.has(key)) return;
    state.settings.navHidden = Array.from(new Set([...hidden, key]));
    withNavFlip(() => renderNav());
    persistNav();
    toast(`已从侧边栏移除「${d.label}」`, 'info', { text: '撤销', fn: () => restoreNavItem(key) }, 3000);
  }

  function restoreNavItem(key) {
    if (!NAV_DEF_MAP[key]) return;
    const { hidden } = navState();
    if (!hidden.has(key)) return;
    hidden.delete(key);
    state.settings.navHidden = Array.from(hidden);
    withNavFlip(() => renderNav());
    persistNav();
  }

  function resetNavLayout() {
    state.settings.navOrder = NAV_DEFAULT_ORDER.slice();
    state.settings.navHidden = [];
    withNavFlip(() => renderNav());
    persistNav();
    toast('侧边栏已恢复默认排序', 'ok', null, 2000);
  }

  function mergeVisibleOrder(visibleKeys) {
    const { order, hidden } = navState();
    let i = 0;
    return order.map((k) => (hidden.has(k) ? k : visibleKeys[i++] || k));
  }

  /* ----- 拖动排序：按住项目上下拖动，跨过相邻项目中线时实时换位（其余项目 FLIP 让位） ----- */
  let navDrag = null;

  function onNavPointerDown(e) {
    if (!state.navEditing || e.button !== 0) return;
    if (e.target.closest('.nav-edit-remove')) return;
    const nav = $('#nav');
    const item = e.target.closest('.nav-item[data-nav-key]');
    if (!nav || !item || !nav.contains(item)) return;
    // v5.20.1：阻止按下时聚焦按钮 / 选中文字；否则拖拽中 DOM 换位会让已聚焦按钮触发 blur，
    // 冒泡到 window 的捕获监听后误判成“窗口失焦”，导致拖动刚跨过一项就被提前结束
    if (e.cancelable) e.preventDefault();
    const rect = item.getBoundingClientRect();
    navDrag = {
      item,
      pointerId: e.pointerId,
      startY: e.clientY,
      lastY: e.clientY,
      grabOffset: e.clientY - rect.top,
      active: false,
      curTy: 0,
      raf: 0,
    };
    window.addEventListener('pointermove', onNavPointerMove, true);
    window.addEventListener('pointerup', onNavPointerUp, true);
    window.addEventListener('pointercancel', onNavPointerUp, true);
    window.addEventListener('blur', onNavWindowBlur, true);
  }

  function onNavPointerMove(e) {
    if (!navDrag || e.pointerId !== navDrag.pointerId) return;
    const dy = e.clientY - navDrag.startY;
    if (!navDrag.active) {
      if (Math.abs(dy) < 5) return;
      startNavDrag();
    }
    if (e.cancelable) e.preventDefault();
    navDrag.lastY = e.clientY;
    maybeReorderNav(e.clientY);
    syncDragGhost();
  }

  function onNavPointerUp(e) {
    if (!navDrag) return;
    if (e && e.pointerId !== undefined && e.pointerId !== navDrag.pointerId) return;
    endNavDrag(e, true);
  }

  function onNavWindowBlur(e) {
    // 只响应窗口本身失焦；忽略拖拽换位时按钮失焦冒泡上来的元素级 blur
    if (e && e.target && e.target !== window && e.target !== document) return;
    if (navDrag) endNavDrag(null, true);
  }

  function startNavDrag() {
    if (!navDrag) return;
    navDrag.active = true;
    const item = navDrag.item;
    item.classList.add('is-dragging');
    item.style.transition = 'none';
    item.style.willChange = 'transform';
    item.style.transform = 'translateY(0px)';
    $('#sidebar')?.classList.add('nav-reordering');
    const tick = () => {
      if (!navDrag || !navDrag.active) return;
      const nav = $('#nav');
      if (nav) {
        const nr = nav.getBoundingClientRect();
        let delta = 0;
        if (navDrag.lastY < nr.top + 36) delta = -7;
        else if (navDrag.lastY > nr.bottom - 36) delta = 7;
        if (delta) {
          const before = nav.scrollTop;
          nav.scrollTop += delta;
          if (nav.scrollTop !== before) {
            maybeReorderNav(navDrag.lastY);
            syncDragGhost();
          }
        }
      }
      navDrag.raf = requestAnimationFrame(tick);
    };
    navDrag.raf = requestAnimationFrame(tick);
  }

  function syncDragGhost() {
    if (!navDrag || !navDrag.active) return;
    const item = navDrag.item;
    let ty = 0;
    const tr = getComputedStyle(item).transform;
    if (tr && tr !== 'none') {
      try { ty = new DOMMatrixReadOnly(tr).m42; } catch { ty = 0; }
    }
    const baseTop = item.getBoundingClientRect().top - ty;
    const ghostTop = navDrag.lastY - navDrag.grabOffset;
    const next = ghostTop - baseTop;
    navDrag.curTy = next;
    item.style.transform = `translateY(${next.toFixed(2)}px)`;
  }

  function maybeReorderNav(clientY) {
    if (!navDrag || !navDrag.active) return;
    const nav = $('#nav');
    if (!nav) return;
    const item = navDrag.item;
    const others = $$('.nav-item[data-nav-key]', nav).filter((el) => el !== item);
    let before = null;
    for (const s of others) {
      const r = s.getBoundingClientRect();
      if (clientY < r.top + r.height / 2) {
        before = s;
        break;
      }
    }
    const next = item.nextElementSibling;
    const correct = before ? next === before : !next || !next.classList.contains('nav-item');
    if (correct) return;
    const prevTop = new Map();
    for (const el of others) prevTop.set(el, el.getBoundingClientRect().top);
    const anchor = before || $('.nav-hidden', nav) || null;
    nav.insertBefore(item, anchor);
    if (reduceMotion()) return;
    for (const el of others) {
      const dy = prevTop.get(el) - el.getBoundingClientRect().top;
      if (Math.abs(dy) > 0.5) {
        try {
          el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }], {
            duration: MOTION.base,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          });
        } catch { /* ignore */ }
      }
    }
  }

  function endNavDrag(e, persist) {
    if (!navDrag) return;
    const d = navDrag;
    navDrag = null;
    window.removeEventListener('pointermove', onNavPointerMove, true);
    window.removeEventListener('pointerup', onNavPointerUp, true);
    window.removeEventListener('pointercancel', onNavPointerUp, true);
    window.removeEventListener('blur', onNavWindowBlur, true);
    cancelAnimationFrame(d.raf);
    $('#sidebar')?.classList.remove('nav-reordering');
    const item = d.item;
    item.classList.remove('is-dragging');
    item.style.transition = '';
    item.style.willChange = '';
    if (!d.active) return;
    if (!persist) {
      item.style.transform = '';
      return;
    }
    if ($('#nav')?.contains(item)) {
      const visibleKeys = $$('.nav-item[data-nav-key]', $('#nav')).map((b) => b.dataset.navKey);
      const merged = mergeVisibleOrder(visibleKeys);
      const changed = merged.join('|') !== navState().order.join('|');
      if (changed) {
        state.settings.navOrder = merged;
        persistNav();
      }
    }
    const curTy = d.curTy || 0;
    if (reduceMotion() || Math.abs(curTy) <= 0.5) {
      item.style.transform = '';
      return;
    }
    try {
      item.animate([{ transform: `translateY(${curTy}px)` }, { transform: 'translateY(0)' }], {
        duration: MOTION.base,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
      });
    } catch { /* ignore */ }
    item.style.transform = '';
  }

  function bindNav() {
    const sb = $('#sidebar');
    const nav = $('#nav');
    if (!sb || !nav) return;
    sb.addEventListener('click', (e) => {
      const rm = e.target.closest('.nav-edit-remove');
      if (rm && nav.contains(rm)) {
        e.preventDefault();
        e.stopPropagation();
        removeNavItem(rm.dataset.navRemove);
        return;
      }
      const restore = e.target.closest('[data-nav-restore]');
      if (restore && nav.contains(restore)) {
        e.preventDefault();
        restoreNavItem(restore.dataset.navRestore);
        return;
      }
      const b = e.target.closest('.nav-item');
      if (!b || !sb.contains(b)) return;
      if (state.navEditing) return; // 编辑模式下不触发页面跳转
      const route = b.dataset.route;
      if (!route) return;
      if (route === 'mymusic') {
        // v5.21：侧栏平台入口直接进入该平台的「我的音乐」
        const p = b.dataset.platform;
        if (!U.PLATFORMS[p] || !acctOf(p).loggedIn) return;
        if (state.myPlatform !== p) {
          state.myPlatform = p;
          state.myTab = 'playlists';
        }
        routeTo('mymusic');
      } else {
        if (route === 'favorites') state.favDetailId = '';
        routeTo(route);
      }
    });
    nav.addEventListener('pointerdown', onNavPointerDown);
    nav.addEventListener('contextmenu', (e) => {
      if (state.navEditing) return;
      const b = e.target.closest('.nav-item[data-nav-key]');
      if (!b) return;
      const d = NAV_DEF_MAP[b.dataset.navKey];
      if (!d) return;
      e.preventDefault();
      openMenu(e.clientX, e.clientY, [
        { icon: 'list', label: '自定义侧边栏', meta: '拖动排序', fn: () => setNavEditing(true) },
        { icon: 'x', label: `从侧边栏移除「${d.label}」`, danger: true, fn: () => removeNavItem(d.key) },
      ]);
    });
    const editBtn = $('#navEditBtn');
    if (editBtn) editBtn.addEventListener('click', () => setNavEditing(!state.navEditing));
    const editDone = $('#navEditDone');
    if (editDone) editDone.addEventListener('click', () => setNavEditing(false));
    const editReset = $('#navEditReset');
    if (editReset) editReset.addEventListener('click', resetNavLayout);
  }

  /* ------------------------------------------------------------------ 路由 */
  const TOP_ROUTES = ['home', 'search', 'mymusic', 'downloads', 'library', 'local', 'favorites', 'history', 'stats'];
  /* ------------------------------------------------------------------ v5.82：视图空闲预热（页面切换零等待） */
  const VIEW_PREWARM_ROUTES = ['downloads', 'library', 'local', 'favorites', 'history', 'settings'];
  const viewWarmAt = new Map();
  let viewWarmRefreshToken = 0;
  let viewPrewarmStarted = false;
  let viewPrewarmTimer = 0;
  function renderRouteContent(route) {
    if (route === 'downloads') { renderDownloads(); return true; }
    if (route === 'library') { renderLibrary(); return true; }
    if (route === 'local') { renderLocal(); return true; }
    if (route === 'favorites') { renderFavorites(); return true; }
    if (route === 'history') { renderHistory(); return true; }
    if (route === 'settings') { renderSettings(); return true; }
    return false;
  }
  function refreshWarmView(route) {
    if (state.route !== route) return;
    try { renderRouteContent(route); } catch { /* ignore */ }
    viewWarmAt.set(route, Date.now());
  }
  /** 先立即展示预渲染好的 DOM 完成切换动画，再在下一帧空闲时刷新数据，避免同步重建 DOM 卡住过渡 */
  function scheduleWarmRefresh(route) {
    const tok = viewWarmRefreshToken;
    const run = () => {
      if (tok !== viewWarmRefreshToken || state.route !== route) return;
      refreshWarmView(route);
    };
    const kick = () => {
      if (tok !== viewWarmRefreshToken || state.route !== route) return;
      if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(run, { timeout: 150 });
      else setTimeout(run, 40);
    };
    if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(kick);
    else setTimeout(kick, 30);
  }
  function pumpPrewarmViews() {
    viewPrewarmTimer = 0;
    if (document.visibilityState === 'hidden') return; // 后台 / 最小化时不预热，回到前台由 visibilitychange 续上
    const next = VIEW_PREWARM_ROUTES.find((r) => !viewWarmAt.has(r) && state.route !== r);
    if (!next) return;
    try { renderRouteContent(next); } catch { /* ignore */ }
    if (state.route === next) { viewWarmAt.delete(next); return; } // 用户刚好切进来了，不标记为预热
    viewWarmAt.set(next, Date.now());
    viewPrewarmTimer = setTimeout(pumpPrewarmViews, 1000);
  }
  /** 启动稳定后按空闲节奏逐个预热主页面（下载 / 已下载 / 本地 / 收藏 / 历史 / 设置） */
  function schedulePrewarmViews(delay) {
    if (viewPrewarmStarted) return;
    // v6.0：上次启动超过 2.8 秒时，本次跳过整页预热，把 CPU 留给首屏与播放
    if (state.bootSlowLast) return;
    viewPrewarmStarted = true;
    setTimeout(() => { pumpPrewarmViews(); }, delay || 2400);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && !viewPrewarmTimer && VIEW_PREWARM_ROUTES.some((r) => !viewWarmAt.has(r))) {
        pumpPrewarmViews();
      }
    });
  }
  /* 调试 / 自动化测试用只读快照（不参与业务） */
  try {
    window.__fairyPrewarm = () => ({ warm: Array.from(viewWarmAt.keys()), started: viewPrewarmStarted, covers: coverWarmMap.size });
    window.__fairyWarmImage = warmImageUrl;
  } catch { /* ignore */ }

  function routeTo(route, platform) {
    rowFeedToken++;
    viewWarmRefreshToken++;
    if (route === 'home') {
      state.route = 'home';
      // v5.41：回到首页推荐时清空搜索态（下次搜索从「全部」开始）
      state.keyword = '';
      state.lastQuery = '';
      state.scope = 'all';
      const si = $('#searchInput');
      if (si) si.value = '';
      const sc = $('#searchClear');
      if (sc) sc.hidden = true;
    } else if (route === 'search') {
      if (platform) state.scope = platform;
      state.route = 'search';
    } else {
      if (route === 'downloads') state.dlTab = '';
      state.route = route;
    }
    closeSuggest();
    // v5.32：记住上次停留的主页面，供「启动后打开：上次的页面」使用
    if (state.booted && TOP_ROUTES.includes(state.route) && state.settings.lastRoute !== state.route) {
      state.settings.lastRoute = state.route;
      if (api && api.settings) api.settings.set({ lastRoute: state.route }).catch(() => {});
      if (window.FairyPlugins && window.FairyPlugins.emit) window.FairyPlugins.emit('route', { route: state.route });
    }
    // v5.41：搜索态也展示首页容器（#view-home），由 syncHomeSearchMode 切换推荐区 / 搜索结果区
    const prevActiveView = document.querySelector('#content .view.active');
    $$('.view').forEach((v) =>
      v.classList.toggle('active', v.id === `view-${state.route}` || (v.id === 'view-home' && state.route === 'search'))
    );
    // v6.5.2：主页面切换补充平滑上浮淡入转场（仅 transform，合成器执行，结束后回归 CSS transform:none，全主题通用）
    const nextActiveView = document.querySelector('#content .view.active');
    if (
      nextActiveView && nextActiveView !== prevActiveView && state.booted && !reduceMotion() &&
      document.documentElement.dataset.perf !== 'super' && !document.documentElement.classList.contains('perf-mode')
    ) {
      try {
        nextActiveView.animate(
          [{ transform: 'translate3d(0, 12px, 0)' }, { transform: 'translate3d(0, 0, 0)' }],
          { duration: 300, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
        );
      } catch { /* ignore */ }
    }
    syncHomeSearchMode();
    syncNavActive();
    updateTopbarTitle();
    syncTopbarScroll();
    closeQueuePanel();
    // v5.82：命中空闲预热过的页面 → DOM 已就绪，立即显示并播放淡入过渡，下一帧空闲再刷新数据
    const warmHit = state.booted && viewWarmAt.has(state.route) && VIEW_PREWARM_ROUTES.includes(state.route);
    if (warmHit) {
      // 与未预热时同步重建页面的行为一致：重新进入页面从顶部开始（在淡入前归零，避免先露出旧滚动位置再跳回顶部）
      const wv = $(`#view-${state.route}`);
      if (wv) wv.scrollTop = 0;
      if (state.route === 'settings') refreshDevices();
      scheduleWarmRefresh(state.route);
    } else if (state.route === 'home') renderHomeView();
    else if (state.route === 'search') renderSearchView();
    else if (state.route === 'mymusic') enterMyMusic();
    else if (state.route === 'playlist') {
      const pv = $('#view-playlist');
      if (pv && pv.dataset.resetScroll === '1') {
        pv.scrollTop = 0;
        delete pv.dataset.resetScroll;
      }
      renderPlaylistView();
    }
    else if (state.route === 'downloads') renderDownloads();
    else if (state.route === 'library') renderLibrary();
    else if (state.route === 'local') renderLocal();
    else if (state.route === 'favorites') renderFavorites();
    else if (state.route === 'history') renderHistory();
    else if (state.route === 'stats') openStatsView();
    else if (state.route === 'settings') {
      renderSettings();
      refreshDevices();
    }
    if (!warmHit && state.booted && VIEW_PREWARM_ROUTES.includes(state.route)) {
      // 正常同步渲染过的页面同样标记为「已预热」，避免空闲任务重复构建
      viewWarmAt.set(state.route, Date.now());
    }
    // 切换页面时退出多选，避免选中集跨列表错位
    if (msActive() && !(state.route === 'playlist' && state.ms.src === 'playlist')) msExit();
    // v5.68：离开设置页时停止性能指标轮询，回到后台与性能页再恢复
    startPerfMetricsPolling();
  }

  function updateTopbarTitle() {
    let t;
    if (state.route === 'search') t = state.scope === 'all' ? '搜索' : U.platformName(state.scope);
    else if (state.route === 'playlist') t = (state.playlist && state.playlist.name) || '歌单';
    else t = ROUTE_TITLES[state.route] || '';
    const titleEl = $('#topbar-title');
    const titleChanged = titleEl.textContent !== t;
    titleEl.textContent = t;
    if (titleChanged && state.booted && !reduceMotion() && document.documentElement.dataset.perf !== 'super') {
      try {
        titleEl.animate(
          [{ opacity: 0.25, transform: 'translateY(-4px)' }, { opacity: 1, transform: 'translateY(0)' }],
          { duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
        );
      } catch { /* ignore */ }
    }
  }

  /* v5.6：顶栏标题只在页面滚动后才淡入（未滚动时与大标题重复），像 iOS 的大标题收起效果 */
  function syncTopbarScroll() {
    const tb = $('#topbar');
    const v = document.querySelector('#content .view.active');
    if (tb) tb.classList.toggle('is-scrolled', !!v && v.scrollTop > 26);
  }

  /* ------------------------------------------------------------------ v5.33：全新首页 */
  function homeRecentList() {
    return (state.recent || []).filter((s) => s && s.uid && s.title).slice(0, 12);
  }
  function renderHomeHead() {
    const now = new Date();
    const wd = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'][now.getDay()];
    const h = now.getHours();
    const greet = h < 5 ? '夜深了' : h < 9 ? '早上好' : h < 12 ? '上午好' : h < 14 ? '中午好' : h < 18 ? '下午好' : '晚上好';
    const kicker = $('#homeKicker');
    if (kicker) kicker.innerHTML = `<span class="home-kicker-dot"></span>${now.getMonth() + 1}月${now.getDate()}日 · ${wd}`;
    const title = $('#homeTitle');
    if (title) title.textContent = greet;
    const sub = $('#homeSub');
    const logged = loggedPlatforms();
    if (sub) {
      sub.textContent = logged.length
        ? `已同步 ${logged.map((p) => U.platformName(p)).join('、')} · 每天都有新的推荐`
        : '关联你的音乐平台账号，在这里一站式收听每日推荐、私人雷达与歌单';
    }
  }
  function renderHomeSync() {
    const box = $('#homeSync');
    if (!box) return;
    const logged = loggedPlatforms();
    const open = !!state.homeSyncOpen;
    box.classList.toggle('is-open', open);
    const peek = logged.length
      ? `<span class="hs-peek" aria-hidden="true">${logged.slice(0, 5).map((p) => {
          const info = PLATFORM_ACCOUNT_INFO[p] || { name: U.platformName(p), color: U.platformColor(p) };
          const a = acctOf(p);
          const inner = a.avatar
            ? `<img src="${U.esc(U.imgProxy(a.avatar, p))}" alt="" loading="lazy" decoding="async" data-fallback="1" draggable="false">`
            : icon(p);
          return `<span class="hs-peek-i" style="--pc:${info.color}" title="${U.esc(info.name)}">${inner}</span>`;
        }).join('')}${logged.length > 5 ? `<span class="hs-peek-more">+${logged.length - 5}</span>` : ''}</span>`
      : '';
    const cards = PLATFORM_ORDER.map((p) => {
      const info = PLATFORM_ACCOUNT_INFO[p] || { name: U.platformName(p), color: U.platformColor(p) };
      const a = acctOf(p);
      if (a.loggedIn) {
        const av = a.avatar
          ? `<img class="hs-ava-img" src="${U.esc(U.imgProxy(a.avatar, p))}" alt="" data-fallback="1" draggable="false">`
          : `<span class="hs-ava-ph">${U.esc((a.nickname || info.name || '?').slice(0, 1))}</span>`;
        const subTxt = [a.nickname || '已同步', a.vip && a.vipLabel ? a.vipLabel : ''].filter(Boolean).join(' · ');
        return `<div class="hs-card is-on" style="--pc:${info.color}">
          <button class="hs-card-main" type="button" data-act="home-open-plat" data-platform="${p}" title="进入${U.esc(info.name)} · 我的音乐">
            <span class="hs-ava">${av}<span class="hs-plat">${icon(p)}</span></span>
            <span class="hs-tx"><span class="hs-name">${U.esc(info.name)}</span><span class="hs-sub">${U.esc(subTxt)}</span></span>
          </button>
          <span class="hs-on-dot" title="已同步" aria-label="已同步"></span>
        </div>`;
      }
      const offLabel = (PLATFORM_ACCOUNT_INFO[p]?.methods || []).includes('enable') ? '未启用 · 点击启用' : '未关联 · 点击关联';
      return `<button class="hs-card is-off" type="button" data-act="acct-open" data-platform="${p}" style="--pc:${info.color}" title="关联${U.esc(info.name)}账号">
        <span class="hs-ava hs-ava-off">${icon(p)}</span>
        <span class="hs-tx"><span class="hs-name">${U.esc(info.name)}</span><span class="hs-sub">${offLabel}</span></span>
        <span class="hs-plus">${icon('plus')}</span>
      </button>`;
    }).join('');
    box.innerHTML = `<div class="hs-head"><button class="hs-toggle" id="homeSyncToggle" type="button" data-act="home-sync-toggle" aria-expanded="${open}" title="${open ? '收起已同步的平台' : '展开已同步的平台'}">
        <span class="hs-title">已同步的平台</span>${peek}
        <span class="hs-count">${logged.length ? `已关联 ${logged.length} / ${PLATFORM_ORDER.length}` : '还没有关联平台账号'}</span>
        <span class="hs-toggle-tx">${open ? '收起' : '展开'}</span>
        <span class="hs-chev">${icon('chevron-right')}</span>
      </button></div><div class="hs-collapse"><div class="hs-collapse-inner"><div class="hs-grid">${cards}</div></div></div>`;
  }
  /* v5.49：展开 / 收起首页「已同步的平台」 */
  function toggleHomeSync() {
    state.homeSyncOpen = !state.homeSyncOpen;
    const box = $('#homeSync');
    if (!box) return;
    const open = state.homeSyncOpen;
    box.classList.toggle('is-open', open);
    const btn = $('#homeSyncToggle', box);
    if (btn) {
      btn.setAttribute('aria-expanded', String(open));
      btn.title = open ? '收起已同步的平台' : '展开已同步的平台';
      const tx = btn.querySelector('.hs-toggle-tx');
      if (tx) tx.textContent = open ? '收起' : '展开';
    }
  }
  function homeSecHTML(ic, title, sub, inner, cls = '') {
    return `<section class="home-sec ${cls}">
      <div class="home-sec-head"><div class="home-sec-title"><span class="home-sec-ic">${icon(ic)}</span><h2>${title}</h2></div>${sub ? `<span class="home-sec-sub">${sub}</span>` : ''}</div>
      ${inner}
    </section>`;
  }
  /* v5.48：首页横向滑动栏目（继续播放 / 雷达歌单）统一使用左右两侧的毛玻璃箭头 */
  function homeCarouselHTML(trackCls, inner, extraCls = '', label = '横向列表') {
    return `<div class="home-carousel${extraCls ? ` ${extraCls}` : ''}">
      <button class="home-car-btn car-prev" type="button" data-act="home-carousel-scroll" data-dir="-1" title="向左滑动" aria-label="${U.esc(label)}向左滑动">${icon('chevron-right')}</button>
      <div class="${trackCls} home-car-track">${inner}</div>
      <button class="home-car-btn car-next" type="button" data-act="home-carousel-scroll" data-dir="1" title="向右滑动" aria-label="${U.esc(label)}向右滑动">${icon('chevron-right')}</button>
    </div>`;
  }
  function updateHomeCarousel(car) {
    if (!car) return;
    const track = car.querySelector('.home-car-track');
    if (!track) return;
    const max = Math.max(0, track.scrollWidth - track.clientWidth);
    const staticMode = max <= 2;
    car.classList.toggle('is-static', staticMode);
    const x = track.scrollLeft;
    const prev = car.querySelector('.car-prev');
    const next = car.querySelector('.car-next');
    if (prev) prev.disabled = staticMode || x <= 2;
    if (next) next.disabled = staticMode || x >= max - 2;
  }
  function wireHomeCarousels(root) {
    if (!root || !root.querySelectorAll) return;
    root.querySelectorAll('.home-carousel').forEach((car) => {
      const track = car.querySelector('.home-car-track');
      if (!track) return;
      if (track.dataset.carWired !== '1') {
        track.dataset.carWired = '1';
        let raf = 0;
        track.addEventListener('scroll', () => {
          if (raf) return;
          raf = requestAnimationFrame(() => {
            raf = 0;
            updateHomeCarousel(car);
          });
        }, { passive: true });
      }
      updateHomeCarousel(car);
      requestAnimationFrame(() => updateHomeCarousel(car));
    });
  }
  function syncHomeCarousels() {
    $$('#homeBody .home-carousel').forEach(updateHomeCarousel);
  }
  function scrollHomeCarousel(btn) {
    const car = btn && btn.closest('.home-carousel');
    const track = car && car.querySelector('.home-car-track');
    if (!track) return;
    const dir = Number(btn.dataset.dir) || 1;
    const max = Math.max(0, track.scrollWidth - track.clientWidth);
    if (max <= 2) return;
    const first = track.firstElementChild;
    const cs = getComputedStyle(track);
    const gap = parseFloat(cs.columnGap || cs.gap) || 0;
    const cardW = first ? first.getBoundingClientRect().width : 0;
    let step = Math.round(track.clientWidth * 0.82);
    if (cardW > 0) {
      const per = Math.max(1, Math.floor((track.clientWidth + gap) / (cardW + gap)));
      step = Math.max(cardW + gap, per * (cardW + gap) - gap);
    }
    const target = Math.max(0, Math.min(max, track.scrollLeft + dir * step));
    const reduced = document.documentElement.dataset.motion === 'reduced' || reduceMotion();
    track.scrollTo({ left: target, behavior: reduced ? 'auto' : 'smooth' });
  }
  function homeContinueHTML() {
    const cur = state.current;
    const rec = homeRecentList();
    if (!cur && !rec.length) {
      return homeSecHTML('clock', '继续播放', '', '<div class="home-empty-line">还没有播放记录，从下面的推荐里挑一首喜欢的歌开始吧。</div>', 'hc-sec');
    }
    let hero = '';
    if (cur) {
      const pct = state.duration > 0 ? Math.min(100, Math.max(0, ((state.currentTime || 0) / state.duration) * 100)) : 0;
      const cover = U.coverSrc(cur);
      const playLabel = state.isPlaying ? '暂停' : ((state.currentTime || 0) > 1 ? '继续播放' : '播放');
      hero = `<div class="hc-card${state.isPlaying ? ' is-playing' : ''}" style="--pc:${U.platformColor(cur.platform)}">
        <button class="hc-cover" type="button" data-act="home-open-np" title="打开播放界面"><img src="${U.esc(cover)}" alt="" decoding="async" data-fallback="1" draggable="false"><span class="hc-cover-veil"></span><span class="hc-cover-play">${icon('play')}</span></button>
        <div class="hc-main">
          <div class="hc-kicker"><span class="hc-eq" aria-hidden="true"><i></i><i></i><i></i></span>${state.isPlaying ? '正在播放' : '上次听到这里'}</div>
          <div class="hc-title">${U.esc(cur.title || '未知歌曲')}</div>
          <div class="hc-sub">${U.esc(cur.artist || '未知歌手')}</div>
          <div class="hc-progress"><div class="hc-bar"><i style="width:${pct.toFixed(2)}%"></i></div><div class="hc-times"><span>${U.fmtTime(state.currentTime || 0)}</span><span>${state.duration > 0 ? U.fmtTime(state.duration) : '--:--'}</span></div></div>
          <div class="hc-actions">
            <button class="btn btn-accent btn-sm" type="button" data-act="home-continue-toggle">${icon(state.isPlaying ? 'pause' : 'play')}<span>${playLabel}</span></button>
            <button class="btn btn-sm" type="button" data-act="home-next" data-icon="next">下一首</button>
            <button class="btn btn-sm btn-quiet" type="button" data-act="home-open-np" data-icon="lyrics">歌词界面</button>
          </div>
        </div>
      </div>`;
    }
    rememberSongs(rec);
    const recentHtml = rec.length
      ? homeCarouselHTML('hc-recent', rec.map((s, i) => `<button class="hc-mini" type="button" data-act="home-recent-play" data-index="${i}" style="--pc:${U.platformColor(s.platform)}" title="${U.esc(s.title)} — ${U.esc(s.artist || '')}">
          <span class="hc-mini-cover"><img src="${U.esc(U.coverSrc(s, 96))}" alt="" loading="lazy" decoding="async" data-fallback="1" draggable="false"><span class="hc-mini-play">${icon('play')}</span></span>
          <span class="hc-mini-tx"><b>${U.esc(s.title)}</b><i>${U.esc(s.artist || '未知歌手')}</i></span>
        </button>`).join(''), 'hc-recent-car', '继续播放')
      : '';
    return homeSecHTML('clock', '继续播放', rec.length ? `最近听过 · ${rec.length} 首` : '', `${hero}${recentHtml}`, 'hc-sec');
  }
  function refreshHomeContinue() {
    if (state.route !== 'home') return;
    const box = $('#homeContinueBox');
    if (!box) return;
    box.innerHTML = homeContinueHTML();
    wireLists(box);
    refreshAllRowStates();
  }
  function syncHomeContinueLive() {
    if (state.route !== 'home') return;
    const card = $('#homeBody .hc-card');
    if (!card || !state.current) return;
    const btn = card.querySelector('[data-act="home-continue-toggle"]');
    if (btn) {
      const want = state.loading ? 'loader' : state.isPlaying ? 'pause' : 'play';
      const label = state.isPlaying ? '暂停' : ((state.currentTime || 0) > 1 ? '继续播放' : '播放');
      btn.innerHTML = `${icon(want, state.loading ? 'spin' : '')}<span>${label}</span>`;
    }
    const kicker = card.querySelector('.hc-kicker');
    if (kicker) kicker.innerHTML = `<span class="hc-eq" aria-hidden="true"><i></i><i></i><i></i></span>${state.isPlaying ? '正在播放' : '上次听到这里'}`;
    card.classList.toggle('is-playing', !!state.isPlaying);
  }
  function syncHomeProgress(t, d) {
    if (state.route !== 'home') return;
    const bar = $('#homeBody .hc-bar > i');
    if (!bar) return;
    const pct = d > 0 ? Math.min(100, Math.max(0, (t / d) * 100)) : 0;
    bar.style.width = `${pct.toFixed(2)}%`;
    const times = $('#homeBody .hc-times');
    if (times) times.innerHTML = `<span>${U.fmtTime(t || 0)}</span><span>${d > 0 ? U.fmtTime(d) : '--:--'}</span>`;
  }
  function homeRadarSectionHTML(feed) {
    const r = feed && feed.radar;
    if (!r) return '';
    const songs = r.songs || [];
    const cover = r.cover || (songs[0] && songs[0].cover) || '';
    const dateTxt = r.date ? String(r.date).replace(/^\d{4}-(\d{2})-(\d{2})$/, '$1月$2日') : '';
    const preview = songs.slice(0, 3).map((s, i) => `<li><span class="hr-idx">${String(i + 1).padStart(2, '0')}</span><span class="hr-pv-tx"><b>${U.esc(s.title)}</b><i>${U.esc(s.artist || '')}</i></span></li>`).join('');
    const p = r.platform || 'netease';
    return `<section class="home-sec hr-sec">
      <div class="hr-card" style="--pc:${U.platformColor(p)}">
        <button class="hr-cover" type="button" data-act="home-radar-open" title="打开私人雷达">
          ${cover ? `<img src="${U.esc(U.imgProxy(cover, p, 240))}" alt="" loading="lazy" decoding="async" data-fallback="1" draggable="false">` : `<span class="hr-cover-ph">${icon('radar')}</span>`}
          <span class="hr-cover-veil"></span>
          <span class="hr-cover-play">${icon('play')}</span>
        </button>
        <div class="hr-main">
          <div class="hr-kicker">${icon('radar')}<span>私人雷达${dateTxt ? ` · ${dateTxt}` : ''}</span></div>
          <h2 class="hr-title">${U.esc(r.title || '私人雷达')}</h2>
          <div class="hr-sub">${U.esc(r.subtitle || '根据你的听歌记录为你打造')}</div>
          ${preview ? `<ul class="hr-preview">${preview}</ul>` : ''}
          <div class="hr-actions">
            <button class="btn btn-accent btn-sm" type="button" data-act="home-radar-play">${icon('play')}<span>播放雷达</span></button>
            <button class="btn btn-sm" type="button" data-act="home-radar-open">${icon('list')}<span>查看 ${songs.length || r.total || 0} 首</span></button>
          </div>
        </div>
      </div>
    </section>`;
  }
  /* v5.49：每日推荐改为整宽栏目，框内用横向堆叠的歌曲封面展示，点击封面直接播放 */
  function homeDailyHTML(feed) {
    const list = (feed && feed.daily) || [];
    if (!list.length) {
      return homeSecHTML('sparkle', '每日推荐', '', '<div class="home-empty-line">关联平台账号后，这里会显示每个平台今天的每日推荐。</div>', 'hd-sec');
    }
    const rows = list.map((d) => {
      const p = d.platform;
      const info = PLATFORM_ACCOUNT_INFO[p] || { name: U.platformName(p), color: U.platformColor(p) };
      if (d.error || !(d.songs && d.songs.length)) {
        return `<div class="hd-row is-error" style="--pc:${info.color}">
          <span class="hd-mark">${icon(p)}</span>
          <span class="hd-info-tx"><span class="hd-plat">${U.esc(info.name)}</span><b>每日推荐</b><i>${U.esc(d.error || '暂时没有内容')}</i></span>
        </div>`;
      }
      const dateTxt = d.date ? String(d.date).replace(/^\d{4}-(\d{2})-(\d{2})$/, '$1月$2日') : '';
      const total = d.total || d.songs.length;
      const stack = d.songs.slice(0, 8);
      const covers = stack.map((s, i) => {
        const src = U.coverSrc(s, 224);
        return `<button class="hd-stk" type="button" data-act="home-daily-track" data-platform="${p}" data-index="${i}" style="--i:${i};z-index:${i + 1}" title="${U.esc(s.title || '未知歌曲')} — ${U.esc(s.artist || '')}（点击播放）">
          ${src ? `<img src="${U.esc(src)}" alt="" loading="lazy" decoding="async" data-fallback="1" draggable="false">` : `<span class="hd-stk-ph">${icon(p)}</span>`}
          <span class="hd-stk-play">${icon('play')}</span>
        </button>`;
      }).join('');
      const more = d.songs.length > stack.length
        ? `<button class="hd-more" type="button" data-act="home-daily-open" data-platform="${p}" title="查看全部 ${total} 首">+${total - stack.length}</button>`
        : '';
      return `<div class="hd-row" style="--pc:${info.color}">
        <button class="hd-info" type="button" data-act="home-daily-open" data-platform="${p}" title="打开${U.esc(info.name)}每日推荐">
          <span class="hd-mark">${icon(p)}</span>
          <span class="hd-info-tx"><span class="hd-plat">${U.esc(info.name)}</span><b>每日推荐</b><i>${dateTxt ? dateTxt + ' · ' : ''}${total} 首</i></span>
        </button>
        <div class="hd-stack" aria-label="${U.esc(info.name)}每日推荐歌曲封面">${covers}${more}</div>
        <button class="hd-play" type="button" data-act="home-daily-play" data-platform="${p}" title="播放${U.esc(info.name)}每日推荐" aria-label="播放${U.esc(info.name)}每日推荐">${icon('play')}</button>
      </div>`;
    }).join('');
    return homeSecHTML('sparkle', '每日推荐', '各平台今天为你准备的歌 · 点击封面直接播放', `<div class="hd-panel">${rows}</div>`, 'hd-sec');
  }
  /* v5.49：心动电波从平台页搬到首页，与私人雷达并排 */
  function homeRadioPlatform() {
    const logged = loggedPlatforms();
    for (const p of PICK_RADIO_PLATFORMS) if (logged.includes(p)) return p;
    return '';
  }
  /* v5.59：首页心动电波改为「圆环弧线 + 弧线波浪」——不再是直角 ECG 心电折线 */
  function homeRadioHTML() {
    const p = homeRadioPlatform();
    if (!p) return '';
    const info = PLATFORM_ACCOUNT_INFO[p] || { name: U.platformName(p), color: U.platformColor(p) };
    // 平滑弧线波浪（每个波段都是圆弧过渡，无尖角）
    const wave = 'M0 17 C 12 3 28 3 40 17 S 68 31 80 17 S 108 3 120 17 S 148 31 160 17 S 188 3 200 17 S 228 31 240 17 S 268 3 280 17 S 308 31 320 17 S 348 3 360 17 S 388 31 400 17 S 428 3 440 17 S 468 31 480 17 S 508 3 520 17 S 548 31 560 17 S 588 3 600 17';
    const ring = '<svg class="hw-ring-svg" viewBox="0 0 24 24" aria-hidden="true"><circle class="hw-ring-track" cx="12" cy="12" r="8.2"/><circle class="hw-ring-arc" cx="12" cy="12" r="8.2" pathLength="100"/><circle class="hw-ring-core" cx="12" cy="12" r="2.1"/></svg>';
    return `<button class="hw-line hw-arc-line" type="button" data-act="home-radio-open" data-platform="${p}" style="--pc:${info.color}" title="心动电波 · ${U.esc(info.name)}｜点击接收今日电波" aria-label="心动电波：${U.esc(info.name)}，点击接收今日电波">
      <span class="hw-line-head">
        <span class="hw-line-ic hw-arc-ic">${ring}</span>
        <span class="hw-line-tx"><b>心动电波</b><i>${U.esc(info.name)} · 点击接收</i></span>
      </span>
      <span class="hw-line-wave" aria-hidden="true">
        <svg class="hw-ecg hw-arc-wave" viewBox="0 0 600 34" preserveAspectRatio="none">
          <path class="hw-ecg-base" pathLength="600" d="${wave}"/>
          <path class="hw-ecg-live" pathLength="600" d="${wave}"/>
        </svg>
      </span>
      <span class="hw-line-go">${icon('chevron-right')}</span>
    </button>`;
  }
  function homeRadarPlsHTML(feed) {
    const list = (feed && feed.radarPlaylists) || [];
    if (!list.length) return '';
    const cards = list.map((pl, i) => {
      const cover = pl.cover ? U.imgProxy(pl.cover, 'netease') : '';
      const meta = [pl.creator || '网易云音乐', pl.songCount ? `${pl.songCount} 首` : ''].filter(Boolean).join(' · ');
      return `<button class="hr-pl" type="button" data-act="home-radar-pl" data-index="${i}" style="--pc:${U.platformColor('netease')}" title="${U.esc(pl.name)}">
        <span class="hr-pl-cover">${cover ? `<img src="${U.esc(cover)}" alt="" loading="lazy" decoding="async" data-fallback="1" draggable="false">` : `<span class="hr-pl-ph">${icon('radar')}</span>`}<span class="hr-pl-play">${icon('play')}</span></span>
        <span class="hr-pl-name">${U.esc(pl.name)}</span>
        <span class="hr-pl-meta">${U.esc(meta)}</span>
      </button>`;
    }).join('');
    return homeSecHTML('wave', '雷达歌单', '顺着你的口味蔓延出的歌单', homeCarouselHTML('hr-pl-row', cards, '', '雷达歌单'), 'hpl-sec');
  }
  function homeForYouHTML(feed) {
    const songs = (feed && feed.forYou) || [];
    if (!songs.length) return '';
    state.customSongs.set('home-foryou', songs);
    rememberSongs(songs);
    const show = songs.slice(0, 10);
    return homeSecHTML('sparkle', '为你推荐', '根据你的收藏、最近收听与每日推荐挑选', `<div class="home-foryou-panel"><div class="song-list" data-src="home-foryou">${show.map((s, i) => songRowHTML(s, i, { showPill: true, local: false })).join('')}</div></div>`, 'hfy-sec');
  }
  function homeGuestHTML() {
    const cards = PLATFORM_ORDER.map((p) => {
      const info = PLATFORM_ACCOUNT_INFO[p];
      return `<button class="hg-plat" type="button" data-act="acct-open" data-platform="${p}" style="--pc:${info.color}"><span class="hg-plat-ic">${icon(p)}</span><span class="hg-plat-tx"><b>${U.esc(info.name)}</b><i>点击关联账号</i></span><span class="hg-plat-go">${icon('chevron-right')}</span></button>`;
    }).join('');
    return `<section class="home-sec hg-sec">
      <div class="hg-head"><span class="hg-ic">${icon('sparkle')}</span><div><h2>关联账号后解锁全部推荐</h2><p>每日推荐、私人雷达、雷达歌单与为你推荐会按你关联的平台自动同步，不需要手动刷新。</p></div></div>
      <div class="hg-grid">${cards}</div>
    </section>`;
  }
  function homeSkeletonHTML() {
    const skRow = Array.from({ length: 5 }, () => '<div class="skel-row"><i class="skel sq"></i><i class="skel-line"></i><i class="skel-line short"></i></div>').join('');
    return `<div class="home-skel">
      <div class="home-skel-grid">
        <div class="skel hs-skel-radar"></div>
        <div class="skel hs-skel-radio"></div>
      </div>
      <div class="skel hs-skel-daily-row"></div>
      <div class="skel-rows">${skRow}</div>
    </div>`;
  }
  async function loadHomeFeed(force) {
    if (state.homeLoading) return;
    if (!force && state.homeFeed) return;
    if (!api || typeof api.homeFeed !== 'function') return;
    const seq = ++state.homeSeq;
    state.homeLoading = true;
    state.homeError = '';
    renderHomeBody();
    try {
      const r = await api.homeFeed({ force: !!force });
      if (seq !== state.homeSeq) return;
      if (r && r.ok) {
        state.homeFeed = r;
        rememberSongs(r.forYou || []);
        if (r.radar && r.radar.songs) rememberSongs(r.radar.songs);
        (r.daily || []).forEach((d) => rememberSongs(d.songs || []));
        state.customSongs.set('home-foryou', r.forYou || []);
      } else {
        state.homeError = (r && r.error && r.error.message) || '推荐内容读取失败';
      }
    } catch (err) {
      if (seq === state.homeSeq) state.homeError = (err && err.message) || '推荐内容读取失败';
    } finally {
      if (seq === state.homeSeq) {
        state.homeLoading = false;
        const rb = $('#homeRefreshBtn');
        if (rb) { rb.disabled = false; rb.classList.remove('is-loading'); }
        renderHomeBody();
      }
    }
  }
  function renderHomeBody() {
    const box = $('#homeBody');
    if (!box) return;
    const logged = loggedPlatforms();
    const feed = state.homeFeed;
    let html = '';
    if (!logged.length) {
      html += homeGuestHTML();
      html += `<div id="homeContinueBox">${homeContinueHTML()}</div>`;
      box.innerHTML = html;
      wireLists(box);
      refreshAllRowStates();
      return;
    }
    if (!feed) {
      if (state.homeError) {
        html += `<div class="empty-state"><div class="empty-ic">${icon('info')}</div><div class="empty-title">推荐内容读取失败</div><div class="empty-desc">${U.esc(state.homeError)}</div><button class="btn btn-accent" type="button" data-act="home-retry">${icon('retry')}重新加载</button></div>`;
        html += `<div id="homeContinueBox">${homeContinueHTML()}</div>`;
        box.innerHTML = html;
        wireLists(box);
        refreshAllRowStates();
        return;
      }
      box.innerHTML = homeSkeletonHTML();
      if (!state.homeLoading) loadHomeFeed(false);
      return;
    }
    html += `<div id="homeContinueBox">${homeContinueHTML()}</div>`;
    const radarHtml = homeRadarSectionHTML(feed);
    const radioHtml = homeRadioHTML();
    if (radarHtml) html += `<div class="home-radar-grid is-single">${radarHtml}</div>`;
    if (radioHtml) html += radioHtml;
    html += homeDailyHTML(feed);
    html += homeRadarPlsHTML(feed);
    html += homeForYouHTML(feed);
    box.innerHTML = html;
    wireLists(box);
    refreshAllRowStates();
    // v5.66：首页「为你推荐」直接拼行，不走 renderSongRowsChunked，单独补一次平台喜欢状态同步
    const forYouSongs = state.customSongs.get('home-foryou');
    if (forYouSongs && forYouSongs.length) ensurePlatformLikesBatch(forYouSongs).catch(() => {});
  }
  function renderHomeView() {
    renderHomeHead();
    renderHomeSync();
    renderHomeBody();
  }

  /* ------------------------------------------------------------------ v5.41：首页搜索态 + 搜索引擎式联想 */
  const SUGGEST_HOT = HOT_SEARCHES.slice(0, 8);
  const sug = { open: false, index: -1, nav: [], list: [], pending: false, ignoreFocus: false };
  let suggestSeq = 0;
  let suggestTimer = 0;
  let suggestComposing = false;
  const suggestCache = new Map();

  /** 首页容器在「推荐态 / 搜索态」之间切换 */
  function syncHomeSearchMode() {
    const view = $('#view-home');
    if (!view) return;
    const searching = state.route === 'search';
    view.classList.toggle('is-searching', searching);
    const head = $('#homeHead');
    if (head) head.hidden = searching;
    const dash = $('#homeDash');
    if (dash) dash.hidden = searching;
    const meta = $('#homeSearchResults');
    if (meta) meta.hidden = !searching;
    const body = $('#searchBody');
    if (body) body.hidden = !searching;
    if (!searching) requestAnimationFrame(() => syncHomeCarousels());
  }

  /** 高亮匹配片段（先转义再包裹 <mark>） */
  function hlMatch(text, q) {
    const t = String(text || '');
    const query = String(q || '').trim();
    if (!query) return U.esc(t);
    const low = t.toLowerCase();
    const ql = query.toLowerCase();
    let i = 0;
    let out = '';
    while (i < t.length) {
      const idx = low.indexOf(ql, i);
      if (idx < 0) {
        out += U.esc(t.slice(i));
        break;
      }
      out += U.esc(t.slice(i, idx)) + '<mark>' + U.esc(t.slice(idx, idx + query.length)) + '</mark>';
      i = idx + query.length;
    }
    return out;
  }

  function suggestScope() {
    return state.route === 'search' ? state.scope || 'all' : 'all';
  }

  /** 组装下拉列表：首项固定为「直接搜索关键词」 */
  function buildSuggestItems(q, list) {
    const out = [{ text: q, type: 'search', sub: '', tag: '', platform: '' }];
    const seen = new Set([q.replace(/\s+/g, '').toLowerCase()]);
    for (const it of list || []) {
      const t = String((it && it.text) || '').replace(/\s+/g, ' ').trim();
      if (!t) continue;
      const k = t.replace(/\s+/g, '').toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ text: t, type: it.type || 'keyword', sub: it.sub || '', tag: it.tag || '', platform: it.platform || '' });
      if (out.length >= 9) break;
    }
    return out;
  }

  /** 联想请求返回前的即时本地兜底：最近搜索 + 热门词中命中当前输入的词 */
  function localSuggest(q) {
    const ql = q.toLowerCase();
    const pool = [...(state.settings.recentSearches || []), ...HOT_SEARCHES];
    const seen = new Set();
    const out = [];
    for (const k of pool) {
      const t = String(k || '').trim();
      if (!t) continue;
      const low = t.toLowerCase();
      if (seen.has(low)) continue;
      if (!low.includes(ql)) continue;
      seen.add(low);
      out.push({ text: t, type: 'keyword', tag: '热词', platform: '' });
      if (out.length >= 6) break;
    }
    return out;
  }

  function closeSuggest() {
    clearTimeout(suggestTimer);
    suggestSeq++;
    sug.open = false;
    sug.index = -1;
    sug.pending = false;
    const panel = $('#searchSuggest');
    if (panel) panel.hidden = true;
    const field = $('#searchField');
    if (field) field.classList.remove('has-suggest');
    const inp = $('#searchInput');
    if (inp) inp.setAttribute('aria-expanded', 'false');
  }

  /** 渲染联想下拉：空输入显示最近搜索 + 热门榜，有输入显示直接搜索 + 多平台联想词 */
  function renderSuggestPanel() {
    const panel = $('#searchSuggest');
    const field = $('#searchField');
    const input = $('#searchInput');
    if (!panel) return;
    if (!sug.open) {
      panel.hidden = true;
      if (field) field.classList.remove('has-suggest');
      if (input) input.setAttribute('aria-expanded', 'false');
      return;
    }
    panel.hidden = false;
    if (field) field.classList.add('has-suggest');
    if (input) input.setAttribute('aria-expanded', 'true');
    const q = (input ? input.value : '').trim();
    let html = '';
    if (!q) {
      const recent = (state.settings.recentSearches || []).filter(Boolean).slice(0, 4);
      sug.nav = [...recent, ...SUGGEST_HOT];
      if (recent.length) {
        html += `<div class="sug-sec"><div class="sug-sec-head"><span>最近搜索</span><button type="button" class="sug-clear-recent" data-sug-act="clear-recent">清空</button></div>`;
        html += recent
          .map(
            (k, i) =>
              `<button type="button" class="sug-row" role="option" data-sug-index="${i}"><span class="sug-ic">${icon('history')}</span><span class="sug-text">${U.esc(k)}</span></button>`
          )
          .join('');
        html += '</div>';
      }
      html += `<div class="sug-sec"><div class="sug-sec-head"><span>热门搜索</span></div><div class="sug-hot-grid">`;
      html += SUGGEST_HOT.map((k, i) => {
        const idx = recent.length + i;
        return `<button type="button" class="sug-hot" role="option" data-sug-index="${idx}"><span class="sug-rank${i < 3 ? ' top' : ''}">${i + 1}</span><span class="sug-text">${U.esc(k)}</span></button>`;
      }).join('');
      html += '</div></div>';
    } else {
      const items = sug.list.length ? sug.list : buildSuggestItems(q, []);
      sug.nav = items.map((x) => x.text);
      if (sug.index >= sug.nav.length) sug.index = -1;
      html += '<div class="sug-list">';
      html += items
        .map((it, i) => {
          const isDirect = it.type === 'search';
          const ic = isDirect ? 'search' : it.type === 'artist' ? 'user' : it.type === 'song' ? 'note' : 'search';
          const label = isDirect ? `搜索 “${U.esc(q)}”` : hlMatch(it.text, q);
          const tag = isDirect ? '' : it.tag || (it.type === 'song' ? '单曲' : it.type === 'artist' ? '歌手' : '');
          return `<button type="button" class="sug-row${i === sug.index ? ' active' : ''}" role="option" id="sugOpt${i}" aria-selected="${i === sug.index}" data-sug-index="${i}">
            <span class="sug-ic">${icon(ic)}</span>
            <span class="sug-text">${label}</span>
            ${tag ? `<span class="sug-tag">${U.esc(tag)}</span>` : ''}
          </button>`;
        })
        .join('');
      html += '</div>';
      if (sug.pending && items.length <= 1) html += '<div class="sug-loading"><span class="sug-spin"></span>正在联想…</div>';
      html += '<div class="sug-foot"><span><span class="sug-kbd">↑↓</span> 选择</span><span><span class="sug-kbd">Enter</span> 搜索</span><span><span class="sug-kbd">Esc</span> 关闭</span></div>';
    }
    panel.innerHTML = html;
    if (sug.index >= 0) syncSuggestActive();
  }

  function syncSuggestActive() {
    const panel = $('#searchSuggest');
    if (!panel) return;
    panel.querySelectorAll('.active').forEach((el) => el.classList.remove('active'));
    if (sug.index < 0) return;
    const el = panel.querySelector(`[data-sug-index="${sug.index}"]`);
    if (el) {
      el.classList.add('active');
      try {
        el.scrollIntoView({ block: 'nearest' });
      } catch { /* ignore */ }
    }
  }

  function moveSuggest(delta) {
    if (!sug.open) openSuggest();
    const n = sug.nav.length;
    if (!n) return;
    if (delta > 0) sug.index = sug.index >= n - 1 ? 0 : sug.index + 1;
    else sug.index = sug.index <= 0 ? n - 1 : sug.index - 1;
    syncSuggestActive();
  }

  function openSuggest() {
    if (!sug.open) {
      sug.open = true;
      sug.index = -1;
      renderSuggestPanel();
    }
  }

  async function fetchSuggestions(q, scope) {
    const seq = ++suggestSeq;
    const ck = `${scope}|${q.toLowerCase()}`;
    let list = [];
    try {
      const r = api && api.suggestSearch ? await api.suggestSearch(q, scope) : null;
      if (r && r.ok && Array.isArray(r.list)) list = r.list;
    } catch {
      list = [];
    }
    if (suggestCache.size > 120) suggestCache.delete(suggestCache.keys().next().value);
    suggestCache.set(ck, list);
    if (seq !== suggestSeq) return;
    const input = $('#searchInput');
    const cur = input ? input.value.trim() : '';
    if (!sug.open || cur !== q || suggestScope() !== scope) return;
    sug.list = buildSuggestItems(q, list);
    sug.nav = sug.list.map((x) => x.text);
    sug.index = -1;
    sug.pending = false;
    renderSuggestPanel();
  }

  function queueSuggest(q) {
    clearTimeout(suggestTimer);
    if (!q) {
      sug.list = [];
      sug.nav = [];
      sug.index = -1;
      sug.pending = false;
      renderSuggestPanel();
      return;
    }
    const scope = suggestScope();
    const ck = `${scope}|${q.toLowerCase()}`;
    if (suggestCache.has(ck)) {
      sug.list = buildSuggestItems(q, suggestCache.get(ck));
      sug.nav = sug.list.map((x) => x.text);
      sug.index = -1;
      sug.pending = false;
      renderSuggestPanel();
      return;
    }
    sug.list = buildSuggestItems(q, localSuggest(q));
    sug.nav = sug.list.map((x) => x.text);
    sug.index = -1;
    sug.pending = true;
    renderSuggestPanel();
    suggestTimer = setTimeout(() => fetchSuggestions(q, scope), 130);
  }

  /** 提交搜索：首页推荐区切换为搜索结果区 */
  function submitSearch(keyword, opts = {}) {
    const q = String(keyword == null ? '' : keyword).replace(/\s+/g, ' ').trim();
    if (!q) return;
    clearTimeout(suggestTimer);
    sug.open = false;
    sug.index = -1;
    sug.pending = false;
    const input = $('#searchInput');
    if (input) input.value = q;
    const clear = $('#searchClear');
    if (clear) clear.hidden = false;
    if (!opts.keepType && state.searchType !== 'all') {
      state.searchType = 'all';
      syncSearchTypeTabs();
    }
    state.keyword = q;
    if (state.route !== 'search') {
      // routeTo('search') → renderSearchView 会同步输入框并调用 runSearch
      routeTo('search', state.scope || 'all');
    } else {
      runSearch(q);
    }
    const view = $('#view-home');
    if (view) view.scrollTop = 0;
    if (input) input.blur();
  }

  /* ------------------------------------------------------------------ 搜索 */
  function syncSearchTypeTabs() {
    $$('#searchTypes button').forEach((b) => b.classList.toggle('active', b.dataset.stype === state.searchType));
  }

  function resetSearchExt() {
    state.searchExt = { playlists: null, albums: null, artists: null };
    state.extMeta = { playlist: new Map(), album: new Map(), artist: new Map() };
  }

  function renderSearchView() {
    syncHomeSearchMode();
    $$('#scopes button').forEach((b) => b.classList.toggle('active', b.dataset.scope === state.scope));
    syncSearchTypeTabs();
    const input = $('#searchInput');
    if (input && input.value !== state.keyword) input.value = state.keyword;
    const clearBtn = $('#searchClear');
    if (clearBtn) clearBtn.hidden = !(input && input.value);
    const kw = state.keyword.trim();
    if (!kw) {
      state.lastQuery = '';
      state.searching = false;
      state.results = null;
      state.searchError = '';
      resetSearchExt();
      renderSearchBody();
      return;
    }
    const key = `${state.scope}|${kw}`;
    if (state.resultsKey === key && (state.searching || state.results !== null || state.searchError)) {
      renderSearchBody();
      return;
    }
    runSearch(kw);
  }

  function setScope(scope) {
    if (!U.PLATFORMS[scope]) return;
    if (state.route !== 'search') {
      state.scope = scope;
      routeTo('search', scope);
      const si = $('#searchInput');
      if (si) si.focus();
      return;
    }
    if (state.scope === scope) return;
    state.scope = scope;
    $$('#scopes button').forEach((b) => b.classList.toggle('active', b.dataset.scope === scope));
    syncNavActive();
    updateTopbarTitle();
    const kw = state.keyword.trim();
    if (kw) runSearch(kw);
    else renderSearchBody();
  }

  /* v5.21：歌单搜索；v5.32：加歌手搜索（与歌曲搜索并行，互不阻塞）；v5.63：恢复专辑搜索；v5.64：逐平台流式到达 */
  let searchBodyRaf = 0;
  function scheduleSearchBodyRender() {
    if (searchBodyRaf) return;
    searchBodyRaf = requestAnimationFrame(() => {
      searchBodyRaf = 0;
      if (state.route === 'search') renderSearchBody();
    });
  }
  function startSearchExt(kw, scope, seq) {
    state.searchExt = {
      playlists: { loading: true, results: null },
      albums: { loading: true, results: null },
      artists: { loading: true, results: null },
    };
    state.extMeta = { playlist: new Map(), album: new Map(), artist: new Map() };
    const kinds = [['playlists', 'playlist'], ['albums', 'album'], ['artists', 'artist']];
    for (const [slot, type] of kinds) {
      const ck = `${scope}|${kw}|${type}`;
      if (state.extCache.has(ck)) {
        state.searchExt[slot] = { loading: false, results: state.extCache.get(ck) };
        continue;
      }
      if (scope === 'all') {
        // v5.64：不再等最慢平台，每个平台返回后立即补进对应分类
        const lim = type === 'artist' ? 8 : type === 'album' ? 10 : 12;
        const cur = { loading: true, results: {}, pending: PLATFORM_ORDER.length };
        state.searchExt[slot] = cur;
        const alive = () => seq === state.searchSeq && state.keyword.trim() === kw && state.scope === scope && state.searchExt && state.searchExt[slot] === cur;
        const settle = (id, entry) => {
          if (!alive()) return;
          cur.results[id] = entry;
          cur.pending = Math.max(0, (cur.pending || 1) - 1);
          if (cur.pending === 0) {
            cur.loading = false;
            state.extCache.set(ck, cur.results);
            if (state.extCache.size > 48) state.extCache.delete(state.extCache.keys().next().value);
          }
          scheduleSearchBodyRender();
        };
        for (const id of PLATFORM_ORDER) {
          let task;
          try { task = api.searchExt(id, type, kw, 1, lim); } catch (err) { task = Promise.reject(err); }
          Promise.resolve(task).then((r) => {
            if (r && r.ok) settle(id, { ok: true, list: r.list || [], unsupported: !!r.unsupported });
            else settle(id, { ok: false, list: [], error: (r && r.error && r.error.message) || '该平台暂时无法连接' });
          }).catch((err) => {
            settle(id, { ok: false, list: [], error: (err && err.message) || '该平台暂时无法连接' });
          });
        }
        continue;
      }
      state.searchExt[slot] = { loading: true, results: null };
      (async () => {
        let results = {};
        try {
          const r = await api.searchExt(scope, type, kw, 1, 30);
          if (r && r.ok) results = { [scope]: { ok: true, list: r.list || [], unsupported: !!r.unsupported } };
          else results = { [scope]: { ok: false, list: [], error: (r && r.error && r.error.message) || '该平台暂时无法连接' } };
        } catch (err) {
          results = { [scope]: { ok: false, list: [], error: (err && err.message) || '搜索失败' } };
        }
        state.extCache.set(ck, results);
        if (state.extCache.size > 48) state.extCache.delete(state.extCache.keys().next().value);
        if (seq !== state.searchSeq || state.keyword.trim() !== kw || state.scope !== scope) return;
        if (!state.searchExt || !state.searchExt[slot]) return;
        state.searchExt[slot] = { loading: false, results };
        if (state.route === 'search') scheduleSearchBodyRender();
      })();
    }
  }

  function cancelSearchSkeletonTimer() {
    if (state._searchSkelTimer) { clearTimeout(state._searchSkelTimer); state._searchSkelTimer = 0; }
  }

  async function runSearch(keyword) {
    const kw = String(keyword == null ? '' : keyword).trim();
    const scope = state.scope;
    const key = `${scope}|${kw}`;
    // v5.75：同一关键词正在搜索或已有结果时直接复用，不再清空结果、重铺骨架或重复请求（消除点歌名/重复回车时的整页闪烁）
    if (kw && state.resultsKey === key && (state.searching || state.searchStreaming)) {
      state.keyword = kw;
      renderSearchBody();
      return;
    }
    if (kw && state.resultsKey === key && state.results !== null && !state.searchError) {
      state.keyword = kw;
      state.lastQuery = kw;
      renderSearchBody();
      return;
    }
    state.keyword = kw;
    cancelSearchSkeletonTimer();
    const seq = ++state.searchSeq;
    state.searchStreaming = false;
    state.searchPending = 0;
    if (!kw) {
      state.lastQuery = '';
      state.searching = false;
      state.results = null;
      state.searchError = '';
      state.resultsKey = '';
      resetSearchExt();
      renderSearchBody();
      return;
    }
    state.lastQuery = kw;
    state.resultsKey = key;
    if (state.cache.has(key)) {
      const cached = state.cache.get(key);
      state.results = cached;
      state.searching = false;
      state.searchError = '';
      state.searchPage = scope === 'all' ? 1 : Math.max(1, Math.ceil((cached ? cached.length : 0) / PAGE_SIZE[scope]));
      state.searchHasMore = scope !== 'all' && !!cached && cached.length > 0 && cached.length % PAGE_SIZE[scope] === 0 && state.searchPage < MAX_SEARCH_PAGES;
      state.searchMoreLoading = false;
      startSearchExt(kw, scope, seq);
      renderSearchBody();
      recordRecentSearch(kw);
      return;
    }
    state.searching = true;
    state.searchingScope = scope;
    state.results = null;
    state.searchError = '';
    state.searchPage = 1;
    state.searchHasMore = false;
    state.searchMoreLoading = false;
    startSearchExt(kw, scope, seq);
    renderSearchBody();
    const view = $('#view-home');
    if (view) view.scrollTop = 0;

    // v5.64：聚合搜索不再等全部平台，逐个平台返回就逐个补进结果；首个平台成功即撤下整页骨架
    if (scope === 'all') {
      state.searchStreaming = true;
      state.searchPending = PLATFORM_ORDER.length;
      let okCount = 0;
      let gotFirst = false;
      const alive = () => seq === state.searchSeq && state.scope === scope && state.keyword.trim() === kw;
      const settle = (id, entry) => {
        if (!alive()) return;
        if (!state.results) state.results = {};
        state.results[id] = entry;
        state.searchPending = Math.max(0, state.searchPending - 1);
        if (entry.ok) {
          okCount += 1;
          rememberSongs(entry.list);
          if (!gotFirst) { gotFirst = true; state.searching = false; }
        }
        if (state.searchPending === 0) {
          state.searching = false;
          state.searchStreaming = false;
          if (okCount === 0) {
            state.searchError = '各平台暂时都无法连接，请检查网络后重试';
          } else {
            state.cache.set(key, state.results);
            if (state.cache.size > 24) state.cache.delete(state.cache.keys().next().value);
          }
        }
        scheduleSearchBodyRender();
      };
      for (const id of PLATFORM_ORDER) {
        let task;
        try { task = api.search(id, kw, 1, PAGE_SIZE.all); } catch (err) { task = Promise.reject(err); }
        Promise.resolve(task).then((r) => {
          settle(id, SharedSearch.buildAggregateSettleEntry(r));
        }).catch((err) => {
          settle(id, { ok: false, list: [], error: SharedSearch.errorMessageOr(err, '搜索失败，请稍后重试') });
        });
      }
      recordRecentSearch(kw);
      return;
    }

    let result = null;
    let error = '';
    let hasMore = false;
    try {
      const r = await api.search(scope, kw, 1, PAGE_SIZE[scope]);
      if (r && r.ok) {
        result = r.list;
        hasMore = result.length >= PAGE_SIZE[scope];
        rememberSongs(result);
      } else error = (r && r.error && r.error.message) || '搜索失败，请稍后重试';
    } catch (err) {
      error = (err && err.message) || '搜索失败，请稍后重试';
    }
    if (seq !== state.searchSeq || state.scope !== scope || state.keyword.trim() !== kw) return;
    state.searching = false;
    state.searchHasMore = hasMore;
    if (error) {
      state.searchError = error;
      state.results = null;
    } else {
      state.results = result || (scope === 'all' ? {} : []);
      state.cache.set(key, state.results);
      if (state.cache.size > 24) state.cache.delete(state.cache.keys().next().value);
    }
    renderSearchBody();
    if (!error) recordRecentSearch(kw);
  }

  function recordRecentSearch(kw) {
    api.db.recentSearchAdd(kw).then((r) => {
      if (r && r.ok) state.settings.recentSearches = r.recentSearches || [];
    }).catch(() => {});
  }

  /* v5.21：从歌词页的歌曲名 / 歌手名 / 专辑名发起全局搜索；v5.63：点击专辑名直接进入专辑搜索结果 */
  function searchFromNowPlaying(kw, type) {
    const q = String(kw || '').trim();
    if (!q) return;
    state.keyword = q;
    state.searchType = type === 'album' ? 'album' : 'all';
    state.scope = 'all';
    const input = $('#searchInput');
    if (input) input.value = q;
    const clear = $('#searchClear');
    if (clear) clear.hidden = false;
    if (state.npOpen && typeof closeNowPlaying === 'function') closeNowPlaying();
    closeSuggest();
    sug.ignoreFocus = true;
    if (state.route !== 'search') routeTo('search', 'all');
    else { syncSearchTypeTabs(); runSearch(q); }
    const inp = $('#searchInput');
    if (inp) setTimeout(() => {
      try { inp.focus({ preventScroll: true }); } catch { /* ignore */ }
      sug.ignoreFocus = false;
    }, 220);
  }

  /* v5.75：搜索结果增量更新 —— 按卡片 key 比对，只插入/替换有变化的平台区块；已显示的歌曲行、封面不动，避免流式到达时整页闪动 */
  function seedSearchPatchSigs(root) {
    for (const child of root.children) {
      if (!child.dataset) continue;
      if (child.dataset.patchZone === '1') { seedSearchPatchSigs(child); continue; }
      if (child.dataset.pk && !child.__pkSig) child.__pkSig = child.outerHTML;
    }
  }
  function reconcileSearchChildren(container, freshChildren) {
    let changed = false;
    const existing = new Map();
    for (const child of container.children) {
      const pk = child.dataset && child.dataset.pk;
      if (pk) existing.set(pk, child);
    }
    const desired = [];
    const keep = new Set();
    for (const fresh of freshChildren) {
      const pk = fresh.dataset ? fresh.dataset.pk : '';
      const old = pk ? existing.get(pk) : null;
      const isZone = fresh.dataset && fresh.dataset.patchZone === '1';
      if (old && isZone && old.dataset.patchZone === '1') {
        if (old.className !== fresh.className) { old.className = fresh.className; changed = true; }
        if (reconcileSearchChildren(old, [...fresh.children])) changed = true;
        desired.push(old);
        keep.add(old);
        continue;
      }
      const sig = fresh.outerHTML;
      if (old && old.__pkSig === sig) { desired.push(old); keep.add(old); continue; }
      fresh.__pkSig = sig;
      desired.push(fresh);
      changed = true;
    }
    for (const child of [...container.children]) {
      if (!keep.has(child)) { child.remove(); changed = true; }
    }
    desired.forEach((node, i) => {
      const cur = container.children[i];
      if (cur !== node) { container.insertBefore(node, cur || null); changed = true; }
    });
    return changed;
  }
  function applySearchBodyHTML(html, stateName = 'results') {
    const body = $('#searchBody');
    if (!body) return false;
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    const changed = reconcileSearchChildren(body, [...tpl.content.children]);
    seedSearchPatchSigs(body);
    body.dataset.searchState = html ? stateName : 'blank';
    return changed;
  }

  function renderSearchBody() {
    const body = $('#searchBody');
    const kw = state.keyword.trim();
    if (!kw) {
      body.dataset.searchState = 'idle';
      body.innerHTML = idleHTML();
      // v5.33：搜索空闲态展示「我可能喜欢的歌曲和歌手」
      const ml = $('#maybeLikeBox');
      if (ml) {
        wireMaybeLike(ml);
        loadMaybeLike(false);
      }
      return;
    }
    // 歌单 / 歌手 / 专辑单独页：只依赖对应分类结果，不被歌曲搜索阻塞
    if (state.searchType === 'playlist' || state.searchType === 'artist' || state.searchType === 'album') {
      cancelSearchSkeletonTimer();
      const changed = applySearchBodyHTML(extSectionsHTML(state.searchType, { combined: false }));
      if (changed) refreshAllRowStates();
      return;
    }
    if (state.searching) {
      if (body.dataset.searchState === 'skeleton') return;
      // v5.75：骨架延迟 150ms 再出现 —— 首个平台通常 100ms 内返回，点击歌名/回车时旧结果直接换新结果，不再闪一次骨架
      const skelSeq = state.searchSeq;
      const skelScope = state.searchingScope || state.scope;
      const skelType = state.searchType;
      if (!state._searchSkelTimer) {
        state._searchSkelTimer = setTimeout(() => {
          state._searchSkelTimer = 0;
          if (state.searchSeq !== skelSeq || state.searchType !== skelType || !state.searching || state.results !== null || state.route !== 'search') return;
          const b = $('#searchBody');
          if (!b) return;
          b.innerHTML = skeletonHTML(skelScope);
          b.dataset.searchState = 'skeleton';
        }, 150);
      }
      return;
    }
    cancelSearchSkeletonTimer();
    if (state.searchError) {
      applySearchBodyHTML(errorStateHTML(state.searchError), 'error');
      return;
    }
    if (state.results === null) {
      if (body.dataset.searchState !== 'blank' || body.children.length) {
        body.innerHTML = '';
        body.dataset.searchState = 'blank';
      }
      return;
    }
    const extAny = state.searchType === 'all' && (
      extHasAny('playlist') || extHasAny('album') || extHasAny('artist') ||
      extIsLoading('playlist') || extIsLoading('album') || extIsLoading('artist')
    );
    let html = '';
    if (state.scope === 'all') {
      html = aggregateHTML(state.results, { allowEmpty: extAny, streaming: state.searchStreaming && state.searchPending > 0 });
      if (state.searchType === 'all') {
        html += extSectionsHTML('artist', { combined: true });
        html += extSectionsHTML('album', { combined: true });
        html += extSectionsHTML('playlist', { combined: true });
      }
    } else if (state.searchType === 'song') {
      html = singleHTML(state.results || []);
    } else {
      html = singleHTML(state.results || [], { allowEmpty: extAny });
      html += extSectionsHTML('artist', { combined: true });
      html += extSectionsHTML('album', { combined: true });
      html += extSectionsHTML('playlist', { combined: true });
    }
    const changed = applySearchBodyHTML(html);
    if (changed) {
      wireLists(body);
      refreshAllRowStates();
    }
    if (!changed) return;
    // v5.66：搜索结果同样对齐平台喜欢状态，收藏过的平台喜欢歌显示绿心而不是黄心
    const sr = state.results;
    const songResults = Array.isArray(sr)
      ? sr
      : (sr && typeof sr === 'object'
        ? PLATFORM_ORDER.flatMap((p) => (sr[p] && sr[p].ok && Array.isArray(sr[p].list) ? sr[p].list : (Array.isArray(sr[p]) ? sr[p] : [])))
        : []);
    if (songResults.length) ensurePlatformLikesBatch(songResults).catch(() => {});
  }

  function idleHTML() {
    const recent = state.settings.recentSearches || [];
    // v5.6：搜索首页改版 —— 四个音乐平台入口卡片（带品牌图标与账号关联状态）+ 热门搜索 / 最近搜索两栏
    const tiles = PLATFORM_ORDER.map((p) => {
      const a = acctOf(p);
      const sub = a.loggedIn
        ? `已关联${a.vipLabel ? ' · ' + U.esc(a.vipLabel) : ''}`
        : '未关联账号 · 点击搜索';
      const cur = state.scope === p ? ' is-cur' : '';
      return `<button class="browse-tile${cur}" data-act="scope-pick" data-platform="${p}" style="--pc:${U.platformColor(p)}">
        <span class="bt-ic">${icon(p)}</span>
        <span class="bt-main"><span class="bt-name">${U.esc(U.platformName(p))}</span><span class="bt-sub"><span class="bt-dot${a.loggedIn ? ' is-on' : ''}"></span><span class="bt-sub-text">${sub}</span></span></span>
        <span class="bt-go">${icon('chevron-right')}</span>
      </button>`;
    }).join('');
    let html = '<div class="idle">';
    html += `<div class="browse"><h2>音乐平台</h2><div class="browse-grid">${tiles}</div></div>`;
    // v5.33：搜索空闲态展示「我可能喜欢的歌曲和歌手」
    html += `<div class="maybe-like" id="maybeLikeBox">${maybeLikeHTML()}</div>`;
    html += '<div class="idle-cols">';
    html += `<section class="idle-section hot"><h2>热门搜索</h2><div class="chips">${HOT_SEARCHES.map((k) => `<button class="chip" data-act="chip" data-kw="${U.esc(k)}">${U.esc(k)}</button>`).join('')}</div></section>`;
    if (recent.length) {
      html += `<section class="idle-section"><div class="idle-head"><h2>最近搜索</h2><button class="link-btn" data-act="clear-recent-search">清除</button></div><div class="chips">${recent.map((k) => `<button class="chip" data-act="chip" data-kw="${U.esc(k)}">${U.esc(k)}</button>`).join('')}</div></section>`;
    }
    html += '</div>';
    html += `<div class="idle-tip">${icon('info')}<div>顶部可切换搜索来源；点击歌曲行播放，点行尾按钮下载。</div></div>`;
    html += '</div>';
    return html;
  }

  /* ------------------------------------------------------------------ v5.33：搜索页「猜你喜欢」 */
  function maybeArtistBtnHTML(a) {
    const p = a.platform || 'netease';
    const cover = a.cover ? U.imgProxy(a.cover, p) : '';
    const avatar = cover
      ? `<img src="${U.esc(cover)}" alt="" loading="lazy" decoding="async" data-fallback="1" draggable="false">`
      : `<span class="ma-ph">${icon('user')}</span>`;
    const sub = a.alias ? String(a.alias).slice(0, 16) : (a.songCount ? `${fmtCount(a.songCount)} 首歌曲` : '歌手');
    return `<button class="maybe-artist" type="button" data-act="maybe-artist" data-name="${U.esc(a.name)}" data-platform="${U.esc(p)}" data-id="${U.esc(a.id || '')}" data-cover="${U.esc(a.cover || '')}" data-alias="${U.esc(a.alias || '')}" data-songcount="${Number(a.songCount) || 0}" data-albumcount="${Number(a.albumCount) || 0}" style="--pc:${U.platformColor(p)}" title="打开歌手：${U.esc(a.name)}">
      <span class="ma-avatar">${avatar}<span class="ma-plat">${icon(p)}</span></span>
      <span class="ma-name">${U.esc(a.name)}</span>
      <span class="ma-sub">${U.esc(sub)}</span>
    </button>`;
  }
  function maybeLikeHTML() {
    const logged = loggedPlatforms();
    const d = state.maybeLike;
    const head = (sub, extra) => `<div class="ml-head"><div class="ml-head-main"><span class="ml-ic">${icon('sparkle')}</span><h2>猜你喜欢</h2><span class="ml-sub">${U.esc(sub)}</span></div>${extra || ''}</div>`;
    if (state.maybeLikeLoading && !d) {
      const sk = Array.from({ length: 4 }, () => '<div class="ml-sk-row"><i class="ml-sk sq sk"></i><i class="ml-sk l1 sk"></i><i class="ml-sk l2 sk"></i></div>').join('');
      return `<section class="ml-sec">${head('正在根据你的口味挑选歌曲和歌手…')}<div class="ml-songs">${sk}</div></section>`;
    }
    if (!d && state.maybeLikeError) {
      return `<section class="ml-sec">${head('暂时没能读到你的口味', '<button class="link-btn ml-retry" type="button" data-act="maybe-refresh">重新试试</button>')}</section>`;
    }
    const songs = (d && d.songs) || [];
    const artists = (d && d.artists) || [];
    if (!songs.length && !artists.length) {
      return `<section class="ml-sec">${head('关联平台账号或收藏几首歌之后，这里会出现你可能会喜欢的歌曲和歌手。')}</section>`;
    }
    state.customSongs.set('maybe-songs', songs);
    rememberSongs(songs);
    const sub = d.source === 'platform' ? '根据你的收藏、最近收听与平台每日推荐' : '根据你的收藏与最近收听';
    let inner = '';
    if (artists.length) {
      inner += `<div class="ml-block"><div class="ml-block-title"><span>你可能喜欢的歌手</span><i></i></div><div class="ml-artists">${artists.map(maybeArtistBtnHTML).join('')}</div></div>`;
    }
    if (songs.length) {
      inner += `<div class="ml-block"><div class="ml-block-title"><span>你可能喜欢的歌曲</span><i></i></div><div class="song-list ml-song-list" data-src="maybe-songs">${songs.map((s, i) => songRowHTML(s, i, { showPill: true, local: false })).join('')}</div></div>`;
    }
    const extra = `<button class="link-btn ml-refresh" type="button" data-act="maybe-refresh">${icon('retry')}<span>换一批</span></button>`;
    return `<section class="ml-sec">${head(sub, extra)}${inner}</section>`;
  }
  function wireMaybeLike(box) {
    if (!box) return;
    wireLists(box);
    refreshAllRowStates();
    const songs = state.customSongs.get('maybe-songs') || (state.maybeLike && state.maybeLike.songs) || [];
    if (songs.length) ensurePlatformLikesBatch(songs).catch(() => {});
  }
  function renderMaybeLikeBox() {
    if (state.route !== 'search' || state.keyword.trim()) return;
    const ml = $('#maybeLikeBox');
    if (!ml) return;
    ml.innerHTML = maybeLikeHTML();
    wireMaybeLike(ml);
  }
  async function loadMaybeLike(force) {
    if (state.maybeLikeLoading) return;
    if (!force && state.maybeLike) return;
    if (!api || typeof api.homeMaybe !== 'function') return;
    const seq = ++state.maybeLikeSeq;
    state.maybeLikeLoading = true;
    state.maybeLikeError = '';
    renderMaybeLikeBox();
    try {
      const r = await api.homeMaybe({ force: !!force });
      if (seq !== state.maybeLikeSeq) return;
      if (r && r.ok) {
        state.maybeLike = r;
        rememberSongs(r.songs || []);
        state.customSongs.set('maybe-songs', r.songs || []);
      } else {
        state.maybeLikeError = (r && r.error && r.error.message) || '猜你喜欢暂时不可用';
      }
    } catch (err) {
      if (seq === state.maybeLikeSeq) state.maybeLikeError = (err && err.message) || '猜你喜欢暂时不可用';
    } finally {
      if (seq === state.maybeLikeSeq) {
        state.maybeLikeLoading = false;
        renderMaybeLikeBox();
      }
    }
  }

  function skeletonHTML(scope) {
    const section = (n) =>
      `<div class="sk-section"><div class="sk-block sk-head"></div>${Array.from({ length: n })
        .map(() => '<div class="sk-row"><div class="sk-block sk-cover"></div><div class="sk-lines"><div class="sk-block sk-line"></div><div class="sk-block sk-line short"></div></div></div>')
        .join('')}</div>`;
    return scope === 'all' ? section(4) + section(4) : section(8);
  }

  function errorStateHTML(msg) {
    return `<div class="empty-state"><div class="empty-ic">${icon('info')}</div><div class="empty-title">搜索遇到问题</div><div class="empty-desc">${U.esc(msg)}</div><button class="btn btn-accent" data-act="retry-search">${icon('retry')}重试</button></div>`;
  }

  /* v5.9：空状态支持带一个引导按钮（去搜索页找歌），让空页面有下一步可做 */
  function emptyState(title, desc, icName, actionLabel) {
    const btn = actionLabel ? `<button class="btn" data-act="go-search" data-icon="search">${U.esc(actionLabel)}</button>` : '';
    return `<div class="empty-state"><div class="empty-ic">${icon(icName || 'note')}</div><div class="empty-title">${U.esc(title)}</div><div class="empty-desc">${U.esc(desc)}</div>${btn}</div>`;
  }

  function aggregateHTML(results, opts = {}) {
    const streaming = !!opts.streaming;
    const okCount = PLATFORM_ORDER.filter((id) => results[id] && results[id].ok).length;
    if (okCount === 0) {
      if (streaming) return `<div class="res-streaming-tip" data-pk="tip"><span class="search-live-note">正在从各平台搜索…</span></div>`;
      return errorStateHTML('各平台暂时都无法连接，请检查网络后重试');
    }
    if (opts.allowEmpty && !PLATFORM_ORDER.some((id) => results[id] && results[id].ok && (results[id].list || []).length)) return '';
    let html = '';
    let total = 0;
    PLATFORM_ORDER.forEach((id, idx) => {
      const r = results[id];
      if (!r) return;
      const meta = U.PLATFORMS[id];
      const count = r.ok ? r.list.length : 0;
      total += count;
      html += `<section class="res-section" data-pk="song:${id}" style="animation-delay:${Math.min(idx * 55, 330)}ms">`;
      html += `<div class="res-head"><span class="res-dot" style="background:${meta.color}"></span><h2>${meta.name}</h2><span class="res-count">${r.ok ? count + ' 条' : ''}</span>${r.ok && count ? `<button class="res-more" data-act="scope-more" data-platform="${id}">查看全部${icon('chevron-right')}</button>` : ''}</div>`;
      if (!r.ok) html += `<div class="res-error">${icon('info')}<span>${U.esc(r.error || '该平台暂时无法连接')}</span></div>`;
      else if (!count) html += `<div class="res-error">${icon('info')}<span>这个平台没有找到相关结果</span></div>`;
      else html += `<div class="song-list" data-src="${id}">${r.list.map((s, i) => songRowHTML(s, i, { showPill: false, local: false })).join('')}</div>`;
      html += '</section>';
    });
    if (streaming) html += `<div class="res-streaming-tip" data-pk="tip"><span class="search-live-note">正在搜索其余平台…</span></div>`;
    if (okCount > 0 && total === 0 && !streaming) {
      return emptyState('没有找到相关内容', state.searchType === 'all' ? '没有搜到相关歌曲、歌手、专辑或歌单，换个关键词试试。' : '换个关键词试试，或者切换到其他平台单独搜索。', 'search');
    }
    return html;
  }

  function singleHTML(list, opts = {}) {
    const meta = U.PLATFORMS[state.scope];
    if (!list.length) {
      if (opts.allowEmpty) return '';
      return emptyState('没有找到相关歌曲', `在${meta.name}中没有搜到「${state.lastQuery}」，换个关键词或平台试试。`, 'search');
    }
    return `<section class="res-section" data-pk="song:${state.scope}"><div class="res-head"><span class="res-dot" style="background:${meta.color}"></span><h2>${meta.name}</h2><span class="res-count">${list.length} 条结果</span></div><div class="song-list" data-src="${state.scope}">${list
      .map((s, i) => songRowHTML(s, i, { showPill: false, local: false }))
      .join('')}</div>${searchFootHTML(list.length)}</section>`;
  }

  /* ----- v5.21：歌单 / 专辑搜索结果；v5.32：歌手搜索结果 ----- */
  function extSlot(type) {
    if (!state.searchExt) return null;
    return state.searchExt[type === 'album' ? 'albums' : type === 'artist' ? 'artists' : 'playlists'];
  }

  function extIsLoading(type) {
    const st = extSlot(type);
    return !!(st && st.loading);
  }

  function extHasAny(type) {
    const st = extSlot(type);
    if (!st || !st.results) return false;
    return PLATFORM_ORDER.some((id) => {
      const r = st.results[id];
      return r && r.ok && Array.isArray(r.list) && r.list.length > 0;
    });
  }

  function fmtCount(n) {
    return SharedUtils.formatCompactCount(n);
  }

  function extMetaKey(type, platform, item) {
    const map = state.extMeta[type];
    const k = `${platform}:${item.id}`;
    map.set(k, { ...item, platform });
    return k;
  }

  function extCardHTML(type, item) {
    const p = item.platform || state.scope;
    const k = extMetaKey(type, p, item);
    const coverSrc = item.cover ? U.imgProxy(item.cover, p, 240) : '';
    const isArtist = type === 'artist';
    const fallbackIc = isArtist ? 'user' : type === 'album' ? 'album' : 'list';
    const fallbackBg = isArtist ? 'linear-gradient(140deg, hsl(var(--h1) 60% 58%), hsl(var(--h2) 62% 46%))' : `background:${U.gradientFor(p + item.id)}`;
    const cover = coverSrc
      ? `<img src="${U.esc(coverSrc)}" alt="" loading="lazy" decoding="async" data-fallback="1" draggable="false">`
      : `<span class="pl-ph" style="${isArtist ? 'background:' + fallbackBg : fallbackBg}">${icon(fallbackIc)}</span>`;
    const metaParts = [];
    const sub = item.creator || item.artist || '';
    if (sub) metaParts.push(sub);
    if (isArtist) {
      if (item.alias) metaParts.push(String(item.alias).slice(0, 18));
      if (item.songCount) metaParts.push(`${fmtCount(item.songCount)} 首`);
      if (item.albumCount) metaParts.push(`${fmtCount(item.albumCount)} 张专辑`);
    } else {
      if (item.songCount) metaParts.push(`${item.songCount} 首`);
      if (type === 'playlist' && item.playCount) metaParts.push(`${fmtCount(item.playCount)} 播放`);
    }
    const act = isArtist ? 'ext-artist' : type === 'album' ? 'ext-album' : 'ext-playlist';
    return `<button class="pl-card ext-card${type === 'album' ? ' is-album' : ''}${isArtist ? ' is-artist' : ''}" type="button" data-act="${act}" data-ext="${U.esc(k)}" style="--pc:${U.platformColor(p)}" title="${U.esc(item.name)}">
      <div class="pl-card-cover">${cover}<span class="pl-card-play">${icon(isArtist ? 'play' : 'play')}</span><span class="ext-badge" title="${U.esc(U.platformName(p))}">${icon(p)}</span></div>
      <div class="pl-card-name">${U.esc(item.name)}</div>
      <div class="pl-card-meta">${U.esc(metaParts.join(' · ') || (isArtist ? '歌手' : type === 'album' ? '专辑' : '歌单'))}</div>
    </button>`;
  }

  function extPlatformBlock(type, id, r) {
    const meta = U.PLATFORMS[id];
    const list = r && r.ok && Array.isArray(r.list) ? r.list.filter((x) => x && x.id) : [];
    const kindTxt = type === 'album' ? '专辑' : type === 'artist' ? '歌手' : '歌单';
    const head = `<div class="res-head"><span class="res-dot" style="background:${meta.color}"></span><h2>${meta.name}</h2><span class="res-count">${list.length ? list.length + ' 条' : ''}</span><span class="res-kind">${kindTxt}</span></div>`;
    if (!r || !r.ok) return `${head}<div class="res-error">${icon('info')}<span>${U.esc((r && r.error) || '该平台暂时无法连接')}</span></div>`;
    if (!list.length) {
      const why = r.unsupported ? `${meta.name}暂不支持${kindTxt}搜索` : `没有找到相关${kindTxt}`;
      return `${head}<div class="res-error"><span>${U.esc(why)}</span></div>`;
    }
    return `${head}<div class="pl-grid ext-grid${type === 'artist' ? ' is-artist' : ''}">${list.map((it) => extCardHTML(type, { ...it, platform: id })).join('')}</div>`;
  }

  function extSectionsHTML(type, { combined = false } = {}) {
    const title = type === 'album' ? '专辑' : type === 'artist' ? '歌手' : '歌单';
    const st = extSlot(type);
    const scope = state.scope;
    const wrap = (inner) => `<div class="ext-zone${combined ? '' : ' ext-page'}${type === 'artist' ? ' is-artist' : ''}" data-pk="ext:${type}" data-patch-zone="1" data-ext-type="${type}">${inner}</div>`;
    if (!st || (st.loading && !(st.results && Object.keys(st.results).length))) {
      const cards = Array.from({ length: combined ? 4 : 6 }, () => `<div class="pl-card ext-card${type === 'artist' ? ' is-artist' : ''} is-skel"><div class="pl-card-cover skel"></div><div class="pl-card-name skel-line"></div><div class="pl-card-meta skel-line short"></div></div>`).join('');
      return wrap(`<section class="res-section ext-section is-loading" data-pk="loading"><div class="res-head"><span class="res-dot"></span><h2>${title}</h2><span class="res-count">正在搜索${title}…</span></div><div class="pl-grid ext-grid${type === 'artist' ? ' is-artist' : ''}">${cards}</div></section>`);
    }
    const res = st.results || {};
    if (scope !== 'all') {
      const r = res[scope] || { ok: true, list: [], unsupported: false };
      return wrap(`<section class="res-section ext-section" data-pk="p:${scope}">${extPlatformBlock(type, scope, r)}</section>`);
    }
    let secs = '';
    PLATFORM_ORDER.forEach((id, idx) => {
      const r = res[id];
      if (!r) return;
      const list = r.ok && Array.isArray(r.list) ? r.list.filter((x) => x && x.id) : [];
      // 聚合 / 综合页只展示有结果的平台，不支持或为空的平台不占版面
      if (!list.length) return;
      secs += `<section class="res-section ext-section" data-pk="p:${id}" style="animation-delay:${idx * 55}ms">${extPlatformBlock(type, id, { ...r, list })}</section>`;
    });
    // v5.64：还有平台没返回时保留轻量占位，已到达的结果先展示
    if (st.loading) {
      const cards = Array.from({ length: combined ? 3 : 4 }, () => `<div class="pl-card ext-card${type === 'artist' ? ' is-artist' : ''} is-skel"><div class="pl-card-cover skel"></div><div class="pl-card-name skel-line"></div><div class="pl-card-meta skel-line short"></div></div>`).join('');
      secs += `<section class="res-section ext-section is-loading" data-pk="loading"><div class="res-head"><h2>${title}</h2><span class="res-count search-live-note">正在搜索其余平台…</span></div><div class="pl-grid ext-grid${type === 'artist' ? ' is-artist' : ''}">${cards}</div></section>`;
      return wrap(secs);
    }
    if (!secs) {
      if (combined) return wrap('');
      return wrap(emptyState(`没有找到相关${title}`, '换个关键词试试，或者切换到其他平台 / 搜索歌曲。', type === 'album' ? 'album' : 'list'));
    }
    return wrap(secs);
  }

  /* 单平台搜索的底部状态栏：加载更多 / 加载中 / 已到平台返回上限 */
  function searchFootHTML(count) {
    const meta = U.PLATFORMS[state.scope] || { short: '' };
    let inner;
    if (state.searchMoreLoading) inner = `<span class="res-loading">${icon('loader', 'spin')}正在加载下一页…</span>`;
    else if (state.searchHasMore && state.searchPage < MAX_SEARCH_PAGES) inner = `<span class="res-hint">已加载 ${count} 条，还有更多</span><button class="btn res-more-btn" data-act="search-more">${icon('chevron-down')}加载更多</button>`;
    else inner = `<span class="res-end">${state.searchPage >= MAX_SEARCH_PAGES ? `已加载 ${count} 条` : `已到${meta.short || meta.name}的返回上限`} · 共 ${count} 条</span>`;
    return `<div class="res-foot" id="resFoot">${inner}</div>`;
  }

  function refreshSingleSearchSig() {
    if (!state.scope || state.scope === 'all') return;
    const sec = document.querySelector('#searchBody > section[data-pk^="song:"]');
    if (!sec) return;
    const tpl = document.createElement('template');
    tpl.innerHTML = singleHTML(state.results || [], { allowEmpty: state.searchType !== 'song' });
    const fresh = tpl.content.firstElementChild;
    if (fresh) sec.__pkSig = fresh.outerHTML;
  }

  function syncSearchFoot() {
    const old = $('#resFoot');
    if (!old || state.scope === 'all' || !Array.isArray(state.results)) return;
    old.outerHTML = searchFootHTML(state.results.length);
    refreshSingleSearchSig();
  }

  /* 继续翻页：各平台按自己的单页上限逐页向后取，直到返回空 */
  async function loadMoreResults() {
    const scope = state.scope;
    const kw = state.keyword.trim();
    if (!kw || scope === 'all' || state.searching || state.searchMoreLoading) return;
    if (!state.searchHasMore || state.searchPage >= MAX_SEARCH_PAGES) return;
    const seq = state.searchSeq;
    const page = (state.searchPage || 1) + 1;
    const key = `${scope}|${kw}`;
    state.searchMoreLoading = true;
    syncSearchFoot();
    let list = null;
    let error = '';
    try {
      const r = await api.search(scope, kw, page, PAGE_SIZE[scope]);
      if (r && r.ok) list = r.list || [];
      else error = (r && r.error && r.error.message) || '加载更多失败，请稍后重试';
    } catch (err) {
      error = (err && err.message) || '加载更多失败，请稍后重试';
    }
    if (seq !== state.searchSeq || state.scope !== scope || state.keyword.trim() !== kw) return;
    state.searchMoreLoading = false;
    if (error) {
      toast(error, 'err', null, 2600);
      syncSearchFoot();
      return;
    }
    state.searchPage = page;
    state.searchHasMore = list.length >= PAGE_SIZE[scope];
    const fresh = SharedSearch.filterFreshSearchItems(list, state.results);
    if (fresh.length) {
      const base = state.results.length;
      rememberSongs(list);
      state.results = state.results.concat(fresh);
      state.cache.set(key, state.results);
      const songList = $('#searchBody .song-list');
      const resCount = $('#searchBody .res-count');
      if (songList && songList.children.length === base) {
        songList.insertAdjacentHTML('beforeend', fresh.map((s, i) => songRowHTML(s, base + i, { showPill: false, local: false })).join(''));
        wireLists($('#searchBody'));
        refreshAllRowStates();
        ensurePlatformLikesBatch(fresh).catch(() => {});
      } else {
        renderSearchBody();
      }
      if (resCount) resCount.textContent = `${state.results.length} 条结果`;
      refreshSingleSearchSig();
    }
    syncSearchFoot();
  }

  function songRowHTML(song, index, opts = {}) {
    const showPill = !!opts.showPill;
    // v5.38：收藏 / 历史里的本地歌曲（已被 cleanSong 去掉 coverFile）按 uid 取回本地封面
    let coverSong = song;
    if (song && song.platform === 'local' && !song.coverFile && state.local.byUid.size) {
      const full = state.local.byUid.get(song.uid);
      if (full && full.coverFile) coverSong = full;
    }
    const cover = U.coverSrc(coverSong, 112);
    const vip = song.vip ? '<span class="badge-vip">VIP</span>' : '';
    const pill = showPill ? `<span class="src-pill" style="--c:${U.platformColor(song.platform)}">${U.esc(U.platformShort(song.platform))}</span>` : '';
    const album = song.album && song.album !== '哔哩哔哩视频' ? song.album : '';
    const sub = [song.artist, album].filter(Boolean).map(U.esc).join(' · ');
    // v5.31：歌单行内「已下载」标记（扁平纯文字，状态由 refreshRow 实时切换）
    const dlTag = opts.dlBadge ? '<span class="dl-tag" hidden>已下载</span>' : '';
    // v5.38：本地音乐歌曲不需要下载按钮
    const localMusic = !!opts.localMusic || song.platform === 'local';
    // v5.39：本地母带格式标记（DSD / APE / WV / AIFF 等）
    const fmtTag = localMusic && song.dsd
      ? '<span class="fmt-tag is-dsd">DSD</span>'
      : (localMusic && song.ext && ['ape', 'wv', 'aiff', 'aif', 'alac', 'mka', 'tak', 'tta', 'mpc'].includes(String(song.ext).toLowerCase())
        ? `<span class="fmt-tag">${U.esc(String(song.ext).toUpperCase())}</span>` : '');
    const dlBtn = localMusic ? '' : `<button data-act="dl" data-mode="idle" title="下载">${icon('download')}</button>`;
    return `<div class="song-row" data-uid="${U.esc(song.uid)}" data-index="${index}" data-local="${opts.local ? '1' : '0'}" data-local-music="${localMusic ? '1' : '0'}" role="button">
      <button class="ms-check" data-act="ms-check" tabindex="-1" aria-label="选择"><span class="ms-box">${icon('check')}</span></button>
      <button class="row-play" data-act="row-play" title="播放">
        <span class="idx">${index + 1}</span>
        <span class="rp-play" data-state="play">${icon('play')}</span>
        <span class="rp-eq"><span class="eq"><i></i><i></i><i></i></span></span>
      </button>
      <img class="row-cover" src="${U.esc(cover)}" alt="" loading="lazy" decoding="async" data-fallback="1" draggable="false">
      <div class="row-main">
        <div class="row-title"><span class="row-title-text">${U.esc(song.title)}</span>${vip}</div>
        <div class="row-sub">${sub}</div>
      </div>
      <div class="row-meta">${fmtTag}${dlTag}${pill}<span class="dur">${U.fmtTime(song.duration)}</span></div>
      <div class="row-actions">
        <button data-act="fav" class="row-fav" data-on="false" title="短按收藏（黄）· 双击平台喜欢（红）· 长按两者（绿）">${icon('heart')}</button>
        ${dlBtn}
        <button data-act="more" title="更多">${icon('more')}</button>
      </div>
    </div>`;
  }

  function wireLists(container) {
    $$('.song-list', container).forEach((el) => {
      const src = el.dataset.src;
      if (src === 'library') el.__songs = state.library.map((e) => e.song);
      else if (src === 'local') el.__songs = localFilteredSongs();
      else if (src === 'favorites') el.__songs = state.favorites;
      else if (src === 'localpl') el.__songs = currentFavDetailSongs();
      else if (src === 'history' || src === 'history-filtered') el.__songs = historyFilteredSongs();
      else if (src === 'playlist') el.__songs = playlistViewSongs(state.playlist);
      else if (state.customSongs.has(src)) el.__songs = state.customSongs.get(src) || [];
      else if (state.scope === 'all') el.__songs = (state.results && state.results[src] && state.results[src].list) || [];
      else el.__songs = state.results || [];
    });
    wireHomeCarousels(container);
  }

  /* ------------------------------------------------------------------ v5.36：多选 */
  function msActive() {
    return !!(state.ms && state.ms.on);
  }
  function msListKey(src) {
    if (src === 'library') return 'library';
    if (src === 'local') return 'local';
    if (src === 'favorites') return 'favorites';
    if (src === 'localpl') return 'localpl';
    if (src === 'history' || src === 'history-filtered') return 'history';
    if (src === 'playlist') return 'playlist';
    return '';
  }
  function msLabelFor(key) {
    if (key === 'localpl') return currentFavDetailName() || '我的歌单';
    return { library: '已下载', local: '本地音乐', favorites: '我的歌', history: '历史听歌', playlist: '歌单' }[key] || '当前列表';
  }
  function msEnter(key, listEl) {
    if (msActive()) msExit();
    state.ms.on = true;
    state.ms.sel = new Set();
    state.ms.src = key || 'list';
    state.ms.label = msLabelFor(state.ms.src);
    document.body.classList.add('ms-mode');
    $$('.song-list').forEach((el) => {
      const k = msListKey(el.dataset.src);
      el.classList.toggle('ms-on', !!k && k === state.ms.src && (!listEl || el === listEl || true));
    });
    // 同步行高亮（清掉上一轮残留）
    $$('.song-row.ms-sel').forEach((r) => r.classList.remove('ms-sel'));
    renderMsBar();
  }
  function msExit() {
    state.ms.on = false;
    state.ms.sel = new Set();
    state.ms.src = '';
    state.ms.label = '';
    document.body.classList.remove('ms-mode');
    $$('.song-list.ms-on').forEach((el) => el.classList.remove('ms-on'));
    $$('.song-row.ms-sel').forEach((r) => r.classList.remove('ms-sel'));
    renderMsBar();
  }
  function msSourceSongs(src) {
    // v5.59：多选全选以「数据源」为准，不再受列表分批渲染到 DOM 的数量限制（之前大歌单只能选到已渲染的前 100 首）
    const uniq = (arr) => SharedSearch.dedupeSongsByUid(arr);
    if (src === 'playlist') {
      const pl = state.playlist;
      if (pl && Array.isArray(pl.songs)) return uniq(pl.songs);
      return [];
    }
    if (src === 'favorites') return uniq(state.favorites || []);
    if (src === 'localpl') return uniq(currentFavDetailSongs());
    if (src === 'history' || src === 'history-filtered') { try { return uniq(historyFilteredSongs()); } catch { return []; } }
    if (src === 'library') {
      return uniq((state.library || []).filter((s) => s && (!(s.taskId) || (state.tasks || []).some((t) => t.id === s.taskId && t.status === 'done'))));
    }
    return null;
  }
  function msListSongs() {
    const src = state.ms && state.ms.src;
    // 当多选 DOM 与当前数据源对应时，直接返回数据源的完整歌曲列表
    if (src && src !== 'local') {
      const direct = msSourceSongs(src);
      if (direct && direct.length) {
        const els = $$('.song-list.ms-on').filter((el) => el.offsetParent !== null);
        if (els.some((el) => el.dataset.src === src)) return direct;
      }
    }
    const els = $$('.song-list.ms-on').filter((el) => el.offsetParent !== null);
    const out = [];
    const seen = new Set();
    for (const el of els) {
      SharedSearch.pushUniqueSongsByUid(out, seen, el.__songs || []);
    }
    return out;
  }
  function msSelectedSongs() {
    const map = new Map();
    for (const s of msListSongs()) map.set(s.uid, s);
    const out = [];
    for (const uid of state.ms.sel) {
      const s = map.get(uid) || state.songIndex.get(uid);
      if (s) out.push(s);
    }
    return out;
  }
  function msToggleRow(row, force) {
    if (!row) return;
    const uid = row.dataset.uid;
    if (!uid) return;
    const has = state.ms.sel.has(uid);
    const want = force === undefined ? !has : !!force;
    if (want) state.ms.sel.add(uid);
    else state.ms.sel.delete(uid);
    row.classList.toggle('ms-sel', want);
    const chk = row.querySelector('.ms-check');
    if (chk) chk.setAttribute('aria-pressed', String(want));
    renderMsBar();
  }
  async function msSelectAll() {
    // v5.39：歌单还没拉完时先拉全再全选，避免「全选」只选中已加载的前 100 首
    const pl = state.playlist;
    const needFull = !!(pl && pl.kind === 'playlist' && (pl.more || (Number(pl.total) || Number(pl.count) || 0) > (pl.songs || []).length));
    if (state.ms.src === 'playlist' && needFull) {
      const btn = $('#msAll');
      if (btn) { btn.disabled = true; btn.textContent = '正在加载全部歌曲…'; }
      try { await ensurePlaylistFullyLoaded(pl); } catch { /* ignore */ }
      if (btn) btn.disabled = false;
      if (state.route === 'playlist') renderPlaylistView();
      if (msActive() && state.ms.src === 'playlist') msRefreshRows();
    }
    const songs = msListSongs();
    const allSel = songs.length > 0 && songs.every((s) => state.ms.sel.has(s.uid));
    if (allSel) {
      state.ms.sel = new Set();
      $$('.song-list.ms-on .song-row.ms-sel').forEach((r) => {
        r.classList.remove('ms-sel');
        const c = r.querySelector('.ms-check');
        if (c) c.setAttribute('aria-pressed', 'false');
      });
    } else {
      state.ms.sel = new Set(songs.map((s) => s.uid));
      $$('.song-list.ms-on .song-row').forEach((r) => {
        r.classList.add('ms-sel');
        const c = r.querySelector('.ms-check');
        if (c) c.setAttribute('aria-pressed', 'true');
      });
    }
    renderMsBar();
  }
  function renderMsBar() {
    const bar = $('#msBar');
    if (!bar) return;
    const on = msActive();
    bar.classList.toggle('open', on);
    bar.hidden = !on;
    if (!on) return;
    const total = msListSongs().length;
    const n = state.ms.sel.size;
    const cnt = $('#msCount');
    if (cnt) cnt.textContent = n ? `已选 ${n} 首` : `未选择 · ${state.ms.label} 共 ${total} 首`;
    const allBtn = $('#msAll');
    if (allBtn) allBtn.textContent = total > 0 && n >= total ? '取消全选' : '全选';
    for (const id of ['#msPlay', '#msDownload', '#msFav', '#msAddPl', '#msRemove']) {
      const b = $(id);
      if (b) b.disabled = n === 0;
    }
    // 「移除」仅对可移除来源显示：我的歌 / 已下载 / 历史听歌 / 自建歌单
    const rm = $('#msRemove');
    if (rm) {
      const key = state.ms.src;
      const can = key === 'favorites' || key === 'localpl' || key === 'library' || key === 'local' || key === 'history' || key === 'playlist';
      rm.hidden = !can;
    }
  }
  function msRefreshRows() {
    $$('.song-list.ms-on .song-row').forEach((r) => {
      const on = state.ms.sel.has(r.dataset.uid);
      r.classList.toggle('ms-sel', on);
      const c = r.querySelector('.ms-check');
      if (c) c.setAttribute('aria-pressed', String(on));
    });
    renderMsBar();
  }
  async function msBatchFav() {
    const songs = msSelectedSongs();
    if (!songs.length) return;
    let added = 0;
    for (const s of songs) {
      if (isFav(s.uid)) continue;
      try {
        const r = await api.db.favToggle(cleanSong(s));
        if (r && r.ok) {
          state.favorites = r.favorites || state.favorites;
          added++;
        }
      } catch { /* ignore */ }
    }
    updateFavoriteUI();
    refreshAllRowStates();
    if (state.route === 'favorites') renderFavorites();
    msRefreshRows();
    toast(added ? `已收藏 ${added} 首到「我的歌」` : '所选歌曲已全部收藏', 'ok', null, 2200);
  }
  async function msBatchDownload() {
    const songs = msSelectedSongs();
    if (!songs.length) return;
    let started = 0;
    for (const s of songs) {
      if (s.platform === 'local' || s.local) continue;
      if (state.libraryMap[s.uid] || findTaskFor(s.uid)) continue;
      try {
        if (typeof submitDownload === 'function') {
          const ok = await submitDownload(s, {});
          if (ok) started++;
        }
      } catch { /* ignore */ }
    }
    if (started) toast(`已加入下载队列 ${started} 首`, 'ok', null, 2400);
    else toast('所选歌曲均已下载或正在下载', 'info', null, 2200);
    msExit();
  }
  async function msBatchRemove() {
    const songs = msSelectedSongs();
    if (!songs.length) return;
    const key = state.ms.src;
    if (key === 'favorites') {
      for (const s of songs) {
        if (!isFav(s.uid)) continue;
        try {
          const r = await api.db.favToggle(cleanSong(s));
          if (r && r.ok) state.favorites = r.favorites || state.favorites;
        } catch { /* ignore */ }
      }
      updateFavoriteUI();
      refreshAllRowStates();
      if (state.route === 'favorites') renderFavorites();
      toast(`已从「我的歌」移除 ${songs.length} 首`, 'ok', null, 2200);
      msExit();
    } else if (key === 'localpl') {
      // v5.59.3：从当前自建歌单移除所选歌曲（仅移出歌单，不影响收藏与平台）
      const id = state.favDetailId;
      const n = await removeSongsFromLocalPlaylist(id, songs.map((s) => s.uid));
      if (n) msExit();
    } else if (key === 'library') {
      for (const s of songs) {
        try { await api.library.remove(s.uid, false); } catch { /* ignore */ }
      }
      await refreshLibrary();
      toast(`已从「已下载」移除 ${songs.length} 首`, 'ok', null, 2200);
      msExit();
    } else if (key === 'local') {
      // v5.38：只从本地曲库移除索引，不删除磁盘上的源文件
      let last = null;
      for (const s of songs) {
        try { last = await api.local.remove(s.uid); } catch { /* ignore */ }
      }
      if (last && last.ok) applyLocalState(last);
      if (state.route === 'local') renderLocal();
      toast(`已从本地音乐移除 ${songs.length} 首（源文件仍保留）`, 'ok', null, 2400);
      msExit();
    } else if (key === 'history') {
      try {
        const r = await api.db.historyRemove(songs.map((s) => s.uid));
        if (r && r.ok) state.history = r.history || [];
      } catch { /* ignore */ }
      if (state.route === 'history') renderHistory();
      msRefreshRows();
      state.ms.sel = new Set();
      state.ms.src = 'history';
      msRefreshRows();
      toast(`已从历史听歌移除 ${songs.length} 条`, 'ok', null, 2200);
    } else if (key === 'playlist') {
      const pl = state.playlist;
      if (pl && (pl.kind === 'custom' || pl.kind === 'playlist') && pl.local) {
        toast('内置歌单暂不支持批量移除', 'info', null, 2200);
      } else {
        toast('平台歌单内的歌曲请前往平台管理', 'info', null, 2400);
      }
    }
  }
  function msBatchPlay() {
    const songs = msSelectedSongs();
    if (!songs.length) return;
    rememberSongs(songs);
    const src = { type: 'multi', id: `multi:${state.ms.src}`, name: `多选 · ${state.ms.label}`, platform: '' };
    playSongAt(songs, 0, { src });
    msExit();
  }

  /* ------------------------------------------------------------------ 行状态 */
  /* v5.24：改为一趟遍历行内元素，并用 dataset 记住上一次的图标 / 颜色，
     避免每次播放、暂停、收藏都对 500 行反复 querySelector + 重建 SVG */
  function refreshRow(row) {
    const uid = row.dataset.uid;
    if (!uid) return;
    const isCur = !!(state.current && state.current.uid === uid);
    const playingNow = isCur && state.isPlaying && !state.loading;
    // v5.36：多选高亮状态（仅多选模式下同步，普通模式无开销）
    if (state.ms && state.ms.on) {
      const msel = state.ms.sel.has(uid);
      if (row.classList.contains('ms-sel') !== msel) row.classList.toggle('ms-sel', msel);
    } else if (row.classList.contains('ms-sel')) {
      row.classList.remove('ms-sel');
    }
    if (row.classList.contains('playing') !== isCur) row.classList.toggle('playing', isCur);
    const paused = isCur && !playingNow;
    if (row.classList.contains('paused') !== paused) row.classList.toggle('paused', paused);
    const rp = row.querySelector('.rp-play');
    if (rp) {
      const st = playingNow ? 'pause' : 'play';
      if (rp.dataset.state !== st) {
        rp.dataset.state = st;
        rp.innerHTML = icon(st);
      }
    }
    const actions = row.getElementsByClassName('row-actions')[0];
    if (!actions) return;
    const btns = actions.children;
    for (let i = 0; i < btns.length; i++) {
      const btn = btns[i];
      const act = btn.dataset.act;
      if (act === 'fav') {
        // v5.39：行内心形三态——黄=软件收藏、红=平台我喜欢、绿=两者都有
        const fav = isFav(uid);
        const pf = likePlatform({ platform: String(uid).split(':')[0] });
        const lid = pf ? likeIdFromUid(uid) : '';
        const raw = pf && lid ? platformLikeValue(pf, lid) : undefined;
        const liked = raw === true;
        const busy = !!(pf && lid && state.likeBusy.has(`${pf}:${lid}`));
        const active = fav || liked;
        const st = fav && liked ? 'both' : liked ? 'platform' : fav ? 'local' : 'none';
        btn.classList.toggle('is-on', fav);
        btn.classList.toggle('is-platform', liked);
        btn.classList.toggle('is-both', st === 'both');
        btn.classList.toggle('is-busy', busy);
        btn.classList.toggle('is-unknown', !!pf && raw === undefined);
        btn.style.setProperty('--like-color', LIKE_COLOR[st] || (pf && U.platformColor(pf)) || LIKE_COLOR.local);
        const key = active ? 'heart-fill' : 'heart';
        if (btn.dataset.iconKey !== key) {
          btn.dataset.iconKey = key;
          btn.innerHTML = icon(key);
        }
        btn.title = heartTitleOf(st, !!pf);
        btn.setAttribute('aria-pressed', String(active));
      } else if (act === 'dl') {
        const local = row.dataset.local === '1';
        const entry = state.libraryMap[uid];
        const task = findTaskFor(uid);
        let mode;
        if (local || entry) mode = 'done';
        else if (task) mode = 'task';
        else mode = 'idle';
        if (btn.dataset.mode !== mode) {
          btn.dataset.mode = mode;
          if (mode === 'done') btn.innerHTML = icon('check');
          else if (mode === 'task') btn.innerHTML = icon('loader', 'spin');
          else btn.innerHTML = icon('download');
        }
        btn.classList.toggle('act-done', mode === 'done');
        btn.classList.toggle('act-task', mode === 'task');
        btn.title = mode === 'done' ? '已下载' : mode === 'task' ? (task.status === 'paused' ? '下载已暂停' : '正在下载') : '下载';
      }
    }
    // v5.31：行内「已下载」标记跟随下载状态实时更新
    const dlt = row.getElementsByClassName('dl-tag')[0];
    if (dlt) {
      const done = row.dataset.local === '1' || !!state.libraryMap[uid];
      if (dlt.hidden !== !done) dlt.hidden = !done;
    }
  }

  function refreshAllRowStates() {
    $$('.song-row').forEach(refreshRow);
  }

  /* v5.29：只刷新指定歌曲的行（收藏 / 喜欢变化时不再扫全表 500 行） */
  function refreshRowsByUid(uid) {
    if (!uid) return;
    let rows = [];
    try { rows = $$(`.song-row[data-uid="${CSS.escape(String(uid))}"]`); } catch { rows = []; }
    for (const r of rows) refreshRow(r);
  }

  /* v5.24：长列表分块渲染
     - 先同步渲染首屏几十行，其余在浏览器空闲时逐批追加，避免一次性插入 500 行（1.7 万节点）造成半秒长帧
     - 每批只刷新新行的状态；切走页面或重新渲染时令牌失效，旧队列自动停止
     - 如果歌单已经滚动过（如「加载更多」后重渲染），首屏数量按原滚动位置计算并恢复 scrollTop */
  function renderSongRowsChunked(box, songs, opts, listSrc, tailHtml = '') {
    const token = ++rowFeedToken;
    const scroller = box.closest('.view');
    const prevScroll = scroller ? scroller.scrollTop : 0;
    const ROW_H = 68;
    const total = songs.length;
    const first = SharedVirtualList.computeInitialRenderCount(total, prevScroll, !!scroller, scroller ? scroller.clientHeight : 0, ROW_H, 36);
    const rowsHTML = (from, to) => {
      let h = '';
      for (let i = from; i < to; i++) h += songRowHTML(songs[i], i, opts);
      return h;
    };
    box.innerHTML = `<div class="song-list" data-src="${listSrc}">${rowsHTML(0, first)}</div>${tailHtml}`;
    const listEl = box.querySelector('.song-list');
    if (!listEl) return;
    wireLists(box);
    hydrateIcons(box);
    const applyMsSel = (listEl, listSrc, row) => {
      if (!row || !listEl || listSrc !== 'playlist' || !msActive() || state.ms.src !== 'playlist') return;
      const on = state.ms.sel.has(row.dataset.uid);
      if (!on) return;
      row.classList.add('ms-sel');
      const c = row.querySelector('.ms-check');
      if (c) c.setAttribute('aria-pressed', 'true');
    };
    const kids = listEl.children;
    for (let i = 0; i < first; i++) { refreshRow(kids[i]); applyMsSel(listEl, listSrc, kids[i]); }
    // v5.66：所有歌曲列表统一对齐平台喜欢状态（缓存优先、只补查未知项），
    // 避免「平台与软件都收藏」在首页 / 歌单 / 搜索 / 本地自建歌单里停在黄心
    ensurePlatformLikesBatch(songs).catch(() => {});
    if (prevScroll > 0 && scroller) scroller.scrollTop = prevScroll;
    if (first >= total) return;
    let idx = first;
    const alive = () => token === rowFeedToken && listEl.isConnected && listEl.parentNode === box;
    const schedule = () => {
      if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(step, { timeout: 180 });
      else setTimeout(() => step(null), 16);
    };
    const step = (deadline) => {
      if (!alive()) return;
      let guard = 0;
      do {
        const end = SharedVirtualList.computeBatchEnd(idx, total, 30);
        listEl.insertAdjacentHTML('beforeend', rowsHTML(idx, end));
        const c = listEl.children;
        for (let i = idx; i < end; i++) { refreshRow(c[i]); applyMsSel(listEl, listSrc, c[i]); }
        idx = end;
        guard++;
        if (idx >= total) return;
        if (deadline && deadline.didTimeout) break;
      } while (deadline && deadline.timeRemaining() > 14 && guard < 3);
      schedule();
    };
    schedule();
  }

  /* ------------------------------------------------------------------ 收藏（星标）+ 平台喜欢（爱心）同步 */
  function playLikeFx(btn, kind, on) {
    if (!btn) return;
    btn.classList.remove('like-bounce', 'like-bounce-off');
    void btn.offsetWidth;
    btn.classList.add(on ? 'like-bounce' : 'like-bounce-off');
    if (!on || reduceMotion()) return;
    const r = btn.getBoundingClientRect();
    if (r.width < 4) return;
    const cs = getComputedStyle(btn);
    const color = LIKE_COLOR[kind] || cs.getPropertyValue('--like-color').trim() || LIKE_COLOR.platform;
    const n = 7;
    for (let i = 0; i < n; i++) {
      const sp = document.createElement('span');
      sp.className = 'like-spark';
      const size = 3 + Math.random() * 3.5;
      sp.style.cssText = `left:${r.left + r.width / 2}px;top:${r.top + r.height / 2}px;width:${size}px;height:${size}px;background:${color};color:${color};`;
      document.body.appendChild(sp);
      const ang = (Math.PI * 2 * i) / n + (Math.random() - 0.5) * 0.5 - Math.PI / 2;
      const dist = 20 + Math.random() * 17;
      const dx = Math.cos(ang) * dist;
      const dy = Math.sin(ang) * dist;
      try {
        const anim = sp.animate(
          [
            { transform: 'translate(-50%, -50%) scale(0.45)', opacity: 1 },
            { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(0)`, opacity: 0 },
          ],
          { duration: MOTION.slow + Math.random() * MOTION.fast, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }
        );
        anim.onfinish = () => sp.remove();
        anim.oncancel = () => sp.remove();
      } catch { sp.remove(); }
    }
  }

  function likeButtonsForSong(song, kind) {
    if (!song) return [];
    const out = new Set();
    // v5.29：行内同一颗心同时承担收藏与平台喜欢，两种动效都落在它上面
    try {
      $$(`[data-uid="${CSS.escape(song.uid)}"] [data-act="fav"]`).forEach((b) => out.add(b));
      if (kind !== 'local') {
        $$(`[data-uid="${CSS.escape(song.uid)}"] [data-act="like"]`).forEach((b) => out.add(b));
      }
    } catch { /* ignore */ }
    if (state.current && state.current.uid === song.uid) {
      // v5.28：三个位置都是同一颗心，收藏与喜欢的动效都落在它上面
      for (const id of HEART_IDS) { const b = $(id); if (b) out.add(b); }
    }
    return Array.from(out);
  }

  function playLikeFxOnSong(song, kind, on) {
    for (const b of likeButtonsForSong(song, kind)) playLikeFx(b, kind, on);
  }
  /* v5.39：按三态心形当前状态着色播放动效（黄 / 红 / 绿） */
  function playHeartFxOnSong(song, st, on) {
    const kind = st === 'both' ? 'both' : st === 'platform' ? 'platform' : 'local';
    for (const b of likeButtonsForSong(song, kind)) {
      if (kind === 'both') b.style.setProperty('--like-color', LIKE_COLOR.both);
      playLikeFx(b, kind, on);
    }
  }

  function setLikeButtonsBusy(song, busy) {
    if (!song) return;
    for (const b of likeButtonsForSong(song, 'platform')) b.classList.toggle('is-busy', !!busy);
  }

  async function setLocalFavorite(song, target, opts = {}) {
    if (!song) return false;
    const want = !!target;
    if (isFav(song.uid) === want) return true;
    try {
      const r = await api.db.favToggle(cleanSong(song));
      if (!r || !r.ok) {
        if (!opts.silent) toast((r && r.error && r.error.message) || '操作失败', 'err');
        return false;
      }
      state.favorites = r.favorites || [];
      updateFavoriteUI();
      refreshAllRowStates();
      if (state.route === 'favorites') renderFavorites();
      if (!opts.silent) {
        toast(want ? '已收藏到「我的歌」' : '已取消「我的歌」', 'ok', null, 1500);
        playHeartFxOnSong(song, heartStateOf(song), want);
      }
      return true;
    } catch (err) {
      if (!opts.silent) toast('操作失败，请重试', 'err');
      return false;
    }
  }

  /** 调用平台接口切换「喜欢」并更新本地状态缓存；不直接改软件内星标（由调用方按需同步） */
  async function syncPlatformLike(song, target, opts = {}) {
    const pf = likePlatform(song);
    if (!pf) return { ok: false, error: '这首歌曲不支持同步平台喜欢' };
    const id = likeSongId(song);
    if (!id) return { ok: false, error: '这首歌没有可同步的平台编号' };
    if (!acctOf(pf).loggedIn) return { ok: false, needLogin: true, error: `请先关联${U.platformName(pf)}账号` };
    const key = `${pf}:${id}`;
    if (state.likeBusy.has(key)) return { ok: false, busy: true };
    state.likeBusy.add(key);
    setLikeButtonsBusy(song, true);
    try {
      const r = await api.accounts.likeToggle(pf, cleanSong(song), !!target);
      if (!r || !r.ok) {
        if (r && r.error && r.error.code === 'NOT_LOGGED_IN') return { ok: false, needLogin: true, error: r.error.message };
        return { ok: false, error: (r && r.error && r.error.message) || '平台同步失败' };
      }
      if (!state.platformLikes[pf]) state.platformLikes[pf] = new Map();
      state.platformLikes[pf].set(String(id), !!target);
      updatePlatformLikeUI();
      refreshRowsByUid(song.uid);
      if (!opts.silent) playLikeFxOnSong(song, 'platform', !!target);
      return { ok: true, liked: !!target };
    } catch (err) {
      return { ok: false, error: (err && err.message) || '平台同步失败' };
    } finally {
      state.likeBusy.delete(key);
      setLikeButtonsBusy(song, false);
    }
  }

  /** 查询这首歌在平台账号里的喜欢状态（只读，不改软件收藏——v5.39 起两者独立） */
  async function ensurePlatformLike(song, opts = {}) {
    const pf = likePlatform(song);
    if (!pf || !song) return { ok: false };
    const id = likeSongId(song);
    if (!id) return { ok: false };
    if (!acctOf(pf).loggedIn) { updatePlatformLikeUI(); return { ok: false, needLogin: true }; }
    const cur = platformLikeValue(pf, id);
    if (!opts.force && cur !== undefined) {
      updatePlatformLikeUI();
      refreshRowsByUid(song.uid);
      return { ok: true, liked: cur === true };
    }
    try {
      const r = await api.accounts.likeStatus(pf, cleanSong(song));
      if (!r || !r.ok) return { ok: false, error: (r && r.error && r.error.message) || '读取喜欢状态失败' };
      if (r.loggedIn === false) { updatePlatformLikeUI(); return { ok: false, needLogin: true }; }
      if (r.error) return { ok: false, error: r.error };
      if (r.unknown) {
        // 平台没有返回明确结果（例如 B 站接口 Web 风控）：不写入缓存，保持“未知”态，点击时按未喜欢处理
        updatePlatformLikeUI();
        refreshAllRowStates();
        return { ok: true, liked: false, unknown: true };
      }
      if (!state.platformLikes[pf]) state.platformLikes[pf] = new Map();
      state.platformLikes[pf].set(String(id), !!r.liked);
      updatePlatformLikeUI();
      refreshRowsByUid(song.uid);
      return { ok: true, liked: !!r.liked };
    } catch (err) {
      return { ok: false, error: (err && err.message) || '读取喜欢状态失败' };
    }
  }

  /** v5.59：批量同步平台喜欢状态（「我的歌」/ 歌单列表一次性查询，三态心形不再只显示黄心） */
  const likeBatchCache = new Map();
  async function ensurePlatformLikesBatch(songs, opts = {}) {
    const groups = new Map();
    for (const song of Array.isArray(songs) ? songs : []) {
      const pf = likePlatform(song);
      const id = likeSongId(song);
      if (!pf || !id) continue;
      if (!state.platformLikes[pf]) state.platformLikes[pf] = new Map();
      const m = state.platformLikes[pf];
      if (!opts.force && m.get(String(id)) !== undefined) continue;
      if (state._likeUnknown && state._likeUnknown.has(`${pf}:${id}`)) continue;
      if (state._likeUnsupported && state._likeUnsupported.has(pf)) continue;
      if (!acctOf(pf).loggedIn) continue;
      if (!groups.has(pf)) groups.set(pf, []);
      groups.get(pf).push(song);
    }
    let changed = false;
    for (const [pf, list] of groups) {
      // 同一平台同一批只跑一次（短时间内的重复渲染复用同一个 Promise）
      const key = pf + '|' + list.map((s) => likeSongId(s)).sort().join(',');
      let p = likeBatchCache.get(key);
      if (!p || opts.force) {
        p = (async () => {
          try {
            if (!api.accounts || typeof api.accounts.likeStatusBatch !== 'function') return { ok: false };
            const r = await api.accounts.likeStatusBatch(pf, list.map(cleanSong));
            return r || { ok: false };
          } catch (err) {
            return { ok: false, error: (err && err.message) || '读取喜欢状态失败' };
          }
        })();
        likeBatchCache.set(key, p);
        setTimeout(() => { if (likeBatchCache.get(key) === p) likeBatchCache.delete(key); }, 12000);
      }
      const r = await p;
      if (!r || !r.ok || !Array.isArray(r.items)) continue;
      if (r.unsupported) { if (!state._likeUnsupported) state._likeUnsupported = new Set(); state._likeUnsupported.add(pf); continue; }
      if (r.loggedIn === false) continue;
      if (!state.platformLikes[pf]) state.platformLikes[pf] = new Map();
      const m = state.platformLikes[pf];
      for (const it of r.items) {
        if (!it || it.unknown) { if (!state._likeUnknown) state._likeUnknown = new Set(); state._likeUnknown.add(`${pf}:${it && it.id}`); continue; }
        if (m.get(String(it.id)) !== !!it.liked) changed = true;
        m.set(String(it.id), !!it.liked);
      }
    }
    if (changed) {
      updatePlatformLikeUI();
      refreshAllRowStates();
      syncPlaybarHeartUI();
    }
    return changed;
  }

  /** v5.39：软件「我的歌」——只切换软件收藏（黄心），不再自动同步平台。v5.59：「我的歌」 */
  async function toggleFavorite(song, opts = {}) {
    if (!song) return undefined;
    let r;
    try {
      r = await api.db.favToggle(cleanSong(song));
    } catch (err) {
      if (!opts.silent) toast('操作失败，请重试', 'err');
      return undefined;
    }
    if (!r || !r.ok) {
      if (!opts.silent) toast((r && r.error && r.error.message) || '操作失败', 'err');
      return undefined;
    }
    state.favorites = r.favorites || [];
    const nowFav = !!r.favorited;
    updateFavoriteUI();
    refreshRowsByUid(song.uid);
    if (state.route === 'favorites') renderFavorites();
    if (!opts.silent) playHeartFxOnSong(song, heartStateOf(song), nowFav);
    scheduleLibrarySyncSoon();
    if (!opts.silent) {
      if (nowFav) toast('已收藏到「我的歌」（黄心）', 'ok', null, 1500);
      else toast('已取消「我的歌」', 'ok', null, 1500);
    }
    return nowFav;
  }

  /** v5.39：平台「喜欢」——只切换平台喜欢（红心），不再改动软件收藏 */
  async function togglePlatformLike(song, opts = {}) {
    const pf = likePlatform(song);
    if (!pf) {
      if (!opts.silent) toast('这首歌不支持同步平台喜欢', 'info', null, 2000);
      return { ok: false };
    }
    if (!acctOf(pf).loggedIn) {
      if (!opts.silent) {
        toast(`请先关联${U.platformName(pf)}账号，再同步平台喜欢`, 'info', null, 2400);
        openAccountModal(pf);
      }
      return { ok: false, needLogin: true };
    }
    const id = likeSongId(song);
    if (!id) { if (!opts.silent) toast('这首歌没有可同步的平台编号', 'err'); return { ok: false }; }
    const key = `${pf}:${id}`;
    if (state.likeBusy.has(key)) return { ok: false, busy: true };
    let cur = platformLikeValue(pf, id);
    if (cur === undefined) {
      const st = await ensurePlatformLike(song, { silent: true, force: true });
      if (!st || !st.ok) {
        if (!opts.silent && st && !st.needLogin) toast(st.error || '读取平台喜欢状态失败', 'err', null, 2400);
        return { ok: false };
      }
      cur = platformLikeValue(pf, id);
    }
    const target = opts.force !== undefined ? !!opts.force : cur !== true;
    if (cur === target && !opts.force) return { ok: true, liked: target };
    const res = await syncPlatformLike(song, target, { silent: true });
    if (!res || !res.ok) {
      if (!opts.silent && res && !res.busy) toast(res.error || '同步失败', 'err', null, 2800);
      return res || { ok: false };
    }
    if (!opts.silent) {
      playHeartFxOnSong(song, heartStateOf(song), target);
      if (target) toast(`已喜欢（${U.platformName(pf)} · 红心）`, 'ok', null, 1600);
      else toast(`已取消${U.platformName(pf)}喜欢`, 'ok', null, 1600);
    }
    return res;
  }

  /** v5.39：长按心形 = 两者都有（绿心）；若两者都已开启，再长按则同时取消 */
  async function toggleBothLike(song) {
    if (!song) return;
    const fav = isFav(song.uid);
    const pf = likePlatform(song);
    const liked = platformLiked(song);
    if (fav && liked) {
      await setLocalFavorite(song, false, { silent: true });
      if (pf) await togglePlatformLike(song, { silent: true, force: false });
      const st = heartStateOf(song);
      playHeartFxOnSong(song, st, false);
      updateFavoriteUI();
      refreshRowsByUid(song.uid);
      if (state.route === 'favorites') renderFavorites();
      toast('已取消收藏与平台喜欢', 'ok', null, 1600);
      return;
    }
    if (!fav) await setLocalFavorite(song, true, { silent: true });
    if (pf) {
      if (!acctOf(pf).loggedIn) {
        // 未登录平台：先完成软件收藏，再提示登录
        updateFavoriteUI();
        refreshRowsByUid(song.uid);
        playHeartFxOnSong(song, heartStateOf(song), true);
        toast(`已收藏到「我的歌」（黄心）· 关联${U.platformName(pf)}账号后可长按同时喜欢`, 'info', null, 2800);
        openAccountModal(pf);
        return;
      }
      if (!platformLiked(song)) await togglePlatformLike(song, { silent: true, force: true });
    }
    const st = heartStateOf(song);
    updateFavoriteUI();
    refreshRowsByUid(song.uid);
    if (state.route === 'favorites') renderFavorites();
    playHeartFxOnSong(song, st, true);
    if (st === 'both') toast(`已收藏并喜欢（${U.platformName(pf)} · 绿心）`, 'ok', null, 1900);
    else toast('已收藏到「我的歌」（黄心）', 'ok', null, 1600);
  }

  function updateFavoriteUI() {
    // v5.28：星标与平台爱心合并为单心形，统一由 syncPlaybarHeartUI 刷新
    syncPlaybarHeartUI();
    pushTrayState();
  }

  /* v5.39：播放栏 / 歌词页 / 收起态 HUD 共用同一颗心，三态显示：
   - 黄色 = 软件「我的歌」（短按一次）
   - 红色 = 平台「我喜欢」（短按两次 / 双击）
   - 绿色 = 两者都有（长按） */
  let rowFavLongAt = 0;
  let rowFavClickTimer = 0;
  let rowFavClickCount = 0;
  let rowFavPendingSong = null;
  let rowFavPendingRow = null;
  function queueRowHeartClick(song, row) {
    if (!song) return;
    rowFavClickCount++;
    rowFavPendingSong = song;
    rowFavPendingRow = row;
    if (rowFavClickTimer) clearTimeout(rowFavClickTimer);
    if (rowFavClickCount >= 2) {
      rowFavClickCount = 0;
      rowFavClickTimer = 0;
      const target = rowFavPendingSong;
      const tr = rowFavPendingRow;
      rowFavPendingSong = null;
      rowFavPendingRow = null;
      Promise.resolve(togglePlatformLike(target, {})).then(() => { if (tr && tr.isConnected) refreshRow(tr); });
      return;
    }
    rowFavClickTimer = setTimeout(() => {
      rowFavClickTimer = 0;
      rowFavClickCount = 0;
      const target = rowFavPendingSong;
      const tr = rowFavPendingRow;
      rowFavPendingSong = null;
      rowFavPendingRow = null;
      if (!target) return;
      Promise.resolve(toggleFavorite(target, {})).then(() => { if (tr && tr.isConnected) refreshRow(tr); });
    }, 260);
  }
  const HEART_IDS = ['#pbHeart', '#npHeart', '#npFHeart'];
  function syncPlaybarHeartUI() {
    const s = state.current;
    const fav = !!(s && isFav(s.uid));
    const pf = likePlatform(s);
    const liked = !!(pf && platformLiked(s));
    const busy = !!(pf && s && state.likeBusy.has(`${pf}:${likeSongId(s)}`));
    const st = fav && liked ? 'both' : liked ? 'platform' : fav ? 'local' : 'none';
    const active = st !== 'none';
    const title = heartTitleOf(st, !!pf);
    const key = active ? 'heart-fill' : 'heart';
    for (const id of HEART_IDS) {
      const b = $(id);
      if (!b) continue;
      b.classList.toggle('is-on', fav);
      b.classList.toggle('is-platform', liked);
      b.classList.toggle('is-both', st === 'both');
      b.classList.toggle('is-busy', busy);
      b.style.setProperty('--like-color', LIKE_COLOR[st] || U.platformColor(pf) || LIKE_COLOR.platform);
      if (b.dataset.iconKey !== key) {
        b.dataset.iconKey = key;
        b.innerHTML = icon(key);
      }
      b.title = title;
      b.setAttribute('aria-pressed', String(active));
      b.setAttribute('aria-label', title);
    }
    // v5.66：心形三态随平台喜欢状态异步解析 / 切换而变化，托盘迷你面板与悬浮组件共用同一份状态
    pushTrayState();
  }

  function bindPlaybarHeart() {
    for (const id of HEART_IDS) bindHeartButton($(id));
  }

  function bindHeartButton(b) {
    if (!b) return;
    let pressTimer = 0;
    let pressing = false;
    let longFired = false;
    let sx = 0;
    let sy = 0;
    let clickTimer = 0;
    let clickCount = 0;
    let pendingSong = null;
    const clear = () => { if (pressTimer) { clearTimeout(pressTimer); pressTimer = 0; } };
    b.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      if (!state.current) return;
      pressing = true;
      longFired = false;
      sx = e.clientX;
      sy = e.clientY;
      clear();
      pressTimer = setTimeout(() => {
        pressTimer = 0;
        if (!pressing || !state.current) return;
        longFired = true;
        clickCount = 0;
        if (clickTimer) { clearTimeout(clickTimer); clickTimer = 0; }
        pendingSong = null;
        b.classList.remove('pb-long-press');
        void b.offsetWidth;
        b.classList.add('pb-long-press');
        setTimeout(() => b.classList.remove('pb-long-press'), 560);
        toggleBothLike(state.current);
      }, 520);
    });
    b.addEventListener('pointermove', (e) => {
      if (!pressing) return;
      if (Math.abs(e.clientX - sx) > 8 || Math.abs(e.clientY - sy) > 8) {
        pressing = false;
        clear();
      }
    });
    const endPress = () => { pressing = false; clear(); };
    b.addEventListener('pointerup', endPress);
    b.addEventListener('pointercancel', endPress);
    b.addEventListener('pointerleave', endPress);
    b.addEventListener('click', (e) => {
      if (longFired) {
        longFired = false;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const song = state.current;
      if (!song) return;
      clickCount++;
      pendingSong = song;
      if (clickTimer) clearTimeout(clickTimer);
      if (clickCount >= 2) {
        // 短按两次（双击）→ 平台「我喜欢」（红心）
        clickCount = 0;
        clickTimer = 0;
        const targetSong = pendingSong;
        pendingSong = null;
        togglePlatformLike(targetSong, {});
        return;
      }
      clickTimer = setTimeout(() => {
        clickTimer = 0;
        clickCount = 0;
        const targetSong = pendingSong;
        pendingSong = null;
        if (targetSong) toggleFavorite(targetSong, {});
      }, 260);
    });
    b.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  function updatePlatformLikeUI() {
    // v5.28：平台喜欢与软件收藏共用同一颗心，状态一起同步
    syncPlaybarHeartUI();
  }

  /* ------------------------------------------------------------------ 播放器 */
  /* v5.28：切歌 / 播放暂停时只刷新「上一首」和「当前首」两行，
     不再对 500 行做全量 refreshRow，也不重建队列面板（面板关闭时只记脏） */
  function syncPlayingRows() {
    const uid = state.current ? state.current.uid : '';
    const prev = state.rowPlayUid || '';
    state.rowPlayUid = uid;
    const uids = [];
    if (prev) uids.push(prev);
    if (uid && uid !== prev) uids.push(uid);
    for (const u of uids) {
      let rows = [];
      try { rows = $$(`.song-row[data-uid="${CSS.escape(u)}"]`); } catch { rows = []; }
      for (const r of rows) refreshRow(r);
    }
  }

  function updatePlayUI() {
    const name = state.loading ? 'loader' : state.isPlaying ? 'pause' : 'play';
    for (const id of ['#pbPlay', '#npPlay', '#npFPlay']) {
      const b = $(id);
      if (!b) continue;
      const key = `${name}${state.loading ? ' spin' : ''}`;
      if (b.dataset.key !== key) {
        b.dataset.key = key;
        b.innerHTML = icon(name, state.loading ? 'spin' : '');
      }
    }
    syncPlayingRows();
    syncQueueCurrentMarker();
    if (state.route === 'home') syncHomeContinueLive();
    if (window.Visual) window.Visual.setPlaying(!!(state.isPlaying && !state.loading));
    if (window.FairySpectrum) {
      try { window.FairySpectrum.setPlaying(!!(state.isPlaying && !state.loading)); } catch { /* ignore */ }
    }
    syncNpMvPlayback();
    // v5.37：歌词逐字进度只在「歌词页打开 + 正在播放」时跑 rAF；暂停 / 切歌加载时立刻停下
    if (state.npOpen) {
      if (state.isPlaying && !state.loading) startLyricTick();
      else stopLyricTick();
    }
    try {
      if ('mediaSession' in navigator) navigator.mediaSession.playbackState = state.isPlaying ? 'playing' : 'paused';
    } catch { /* ignore */ }
    pushDesktopLyric(false);
    pushTrayState();
    if (window.FairyPlugins && typeof window.FairyPlugins.emit === 'function') {
      window.FairyPlugins.emit('state', { playing: !!(state.isPlaying && !state.loading) });
    }
    // v5.51：房主播放状态变化立即同步给一起听好友
    if (state.together.role === 'host') { try { tgBroadcastSoon(); } catch { /* ignore */ } }
  }

  /* 队列面板已打开时只移动 current 标记与迷你均衡器，不重建列表 */
  function syncQueueCurrentMarker() {
    if (!state.queueOpen) return;
    const view = tgQueueView();
    const curIndex = view.indexLocal;
    const songs = view.songs || [];
    for (const id of ['#qpList', '#npQpList']) {
      const box = $(id);
      if (!box || !box.children.length) continue;
      const cur = box.querySelector('.qp-item.current');
      if (cur) {
        const idx = Number(cur.dataset.index);
        if (idx === curIndex) {
          const eq = cur.querySelector('.qp-eq');
          if (eq) {
            const want = state.isPlaying && !state.loading ? 'eq' : 'pause';
            if (eq.dataset.k !== want) {
              eq.dataset.k = want;
              eq.innerHTML = want === 'eq' ? '<span class="eq"><i></i><i></i><i></i></span>' : icon('pause');
            }
          }
          continue;
        }
      }
      const items = box.children;
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (!it.classList || !it.classList.contains('qp-item')) continue;
        const on = Number(it.dataset.index) === curIndex;
        it.classList.toggle('current', on);
        const badge = it.querySelector('.qp-eq, .qp-dur');
        if (badge) {
          const s = songs[Number(it.dataset.index)];
          if (on) {
            badge.outerHTML = `<span class="qp-eq" data-k="eq"><span class="eq"><i></i><i></i><i></i></span></span>`;
          } else if (badge.classList.contains('qp-eq')) {
            badge.outerHTML = `<span class="qp-dur">${U.fmtTime(s ? s.duration : 0)}</span>`;
          }
        }
      }
    }
  }

  let lastPosStateAt = 0;
  let lastTrayProgAt = 0;
  function updateProgressUI() {
    const d = state.duration || 0;
    const t = state.currentTime || 0;
    const p = d > 0 ? Math.max(0, Math.min(1000, Math.round((t / d) * 1000))) : 0;
    for (const [seekId, curId, durId] of [
      ['#pbSeek', '#pbCur', '#pbDur'],
      ['#npSeek', '#npCur', '#npDur'],
    ]) {
      const slider = $(seekId);
      if (!slider) continue;
      if (!(document.activeElement === slider && state.seeking) && slider.value !== String(p)) slider.value = p;
      slider.style.setProperty('--p', `${p / 10}%`);
      $(curId).textContent = U.fmtTime(t);
      $(durId).textContent = d > 0 ? U.fmtTime(d) : '0:00';
    }
    if (!state.waveSeeking) updateWaveProgress(p, t, d);
    if (state.route === 'home') syncHomeProgress(t, d);
    // v5.37：系统媒体会话（SMTC / 壁纸引擎联动）的进度只需要秒级精度，
    // 之前每次 timeupdate（约 4 次/秒）都跨进程推送一次，这里压到 1 次/秒
    try {
      const now = performance.now();
      if ('mediaSession' in navigator && 'setPositionState' in navigator.mediaSession && d > 0 && (now - lastPosStateAt >= 1000 || !state.isPlaying)) {
        lastPosStateAt = now;
        navigator.mediaSession.setPositionState({ duration: d, playbackRate: 1, position: Math.min(t, d) });
      }
      // v5.59：播放时每秒向主进程同步一次进度，驱动悬浮小组件的时间与进度条
      if (now - lastTrayProgAt >= 900 && (state.isPlaying || (d > 0 && Math.abs(d - t) < 1.5))) {
        lastTrayProgAt = now;
        pushTrayState();
      }
    } catch { /* ignore */ }
  }

  /* ------------------------------------------------------------------ v5.63 收起态：液态玻璃流体播放条（玻璃胶囊 + 柔和音流 + 发光液面） */
  const WAVE_VB = { w: 44, h: 640 };

  function waveAmplitudeAt(y) {
    const u = y / WAVE_VB.h;
    const env = 0.34 + 0.66 * Math.pow(Math.max(0, Math.sin(Math.PI * u)), 0.6);
    return 2.6 * env;
  }
  function waveXAt(y) {
    const u = y / WAVE_VB.h;
    return WAVE_VB.w / 2 + waveAmplitudeAt(y) * Math.sin(u * Math.PI * 2 * 1.65 + 0.35);
  }
  function buildNpWave() {
    const base = $('#npWaveBase');
    if (!base) return;
    const pts = [];
    for (let y = 0; y <= WAVE_VB.h; y += 4) pts.push(`${waveXAt(y).toFixed(2)} ${y}`);
    const d = `M ${pts.join(' L ')}`;
    for (const id of ['#npWaveBase', '#npWaveGlow', '#npWaveFill']) {
      const el = $(id);
      if (el) el.setAttribute('d', d);
    }
    state.waveReady = true;
  }
  function updateWaveProgress(p, t, d) {
    if (!state.waveReady) buildNpWave();
    const rail = $('#npWaveRail');
    if (!rail) return;
    const ratio = Math.max(0, Math.min(1, (Number(p) || 0) / 1000));
    const clip = $('#npWaveClipRect');
    const dot = $('#npWaveDot');
    const y = WAVE_VB.h * (1 - ratio);
    if (clip) {
      clip.setAttribute('y', y.toFixed(2));
      clip.setAttribute('height', Math.max(0, WAVE_VB.h - y).toFixed(2));
    }
    if (dot) {
      dot.setAttribute('cx', waveXAt(y).toFixed(2));
      dot.setAttribute('cy', y.toFixed(2));
      dot.classList.toggle('is-live', d > 0);
    }
    rail.style.setProperty('--wp', `${(ratio * 100).toFixed(2)}%`);
    rail.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
    rail.setAttribute('aria-valuetext', `${U.fmtTime(t)} / ${d > 0 ? U.fmtTime(d) : '0:00'}`);
    const cur = $('#npWaveCur');
    const dur = $('#npWaveDur');
    if (cur) cur.textContent = U.fmtTime(t);
    if (dur) dur.textContent = d > 0 ? U.fmtTime(d) : '0:00';
  }
  /* v5.19：按实际可用空间摆放波浪线旁的悬浮控制胶囊——默认竖排在波浪线左侧（不压歌词、远离封面）；
     若左侧会被歌词栏占用，则改为横置在波浪线下方；下方超出窗口时再翻到波浪线上方 */
  let waveHudRaf = 0;
  function placeWaveHud() {
    const el = $('#nowplaying'), wave = $('#npWave'), rail = $('#npWaveRail'), hud = $('#npWaveHud');
    if (!el || !wave || !rail || !hud) return;
    wave.classList.remove('hud-below', 'hud-above');
    wave.style.removeProperty('--hud-cx');
    if (!el.classList.contains('np-focus') || !el.classList.contains('open')) return;
    // v5.59：轴心 / 舞台 / 角落布局由歌词模块样式（归并后位于 lyrics.css）固定 HUD 位置，不再走左侧竖排的避让计算
    if (['axis', 'stage', 'corner'].includes(el.dataset.focusLayout || 'classic')) return;
    const rr = rail.getBoundingClientRect();
    if (rr.width < 4 || rr.height < 4) return;
    const col = el.querySelector('.np-right');
    const colRight = col ? col.getBoundingClientRect().right : 0;
    const vw = window.innerWidth, vh = window.innerHeight;
    const w = hud.offsetWidth, h = hud.offsetHeight;
    if (!w || !h) return;
    // 1) 左侧竖排：胶囊右缘与波浪线留 10px。歌词栏在收起态右侧已内缩 48px，当前行放大 1.08 倍后
    //    实际字形最右也只到栏右缘内约 16px，这里以「栏右缘 - 16px」作为歌词可见边界，再要求 10px 呼吸距离
    const textRight = colRight - 16;
    const leftEdge = rr.left - 10 - w;
    if (leftEdge >= textRight + 10 && leftEdge >= 12) return;
    // 2) 横置候选：量取横排真实尺寸，检查与歌词栏、封面和窗口边缘的关系
    wave.classList.add('hud-below');
    const hw = hud.offsetWidth, hh = hud.offsetHeight;
    const art = $('#npArt');
    const artR = art ? art.getBoundingClientRect() : null;
    const cx = rr.left + rr.width / 2;
    const safeL = Math.max(colRight + 10, 16);
    const waveLeft = wave.getBoundingClientRect().left;
    const bandCenter = (top) => {
      const bottom = top + hh;
      if (top < 14 || bottom > vh - 14) return null;
      let rightLimit = vw - 16;
      if (artR && artR.width > 8 && top < artR.bottom + 8 && bottom > artR.top - 8) {
        rightLimit = Math.min(rightLimit, artR.left - 10);
      }
      if (rightLimit - safeL < hw) return null;
      return Math.max(safeL + hw / 2, Math.min(rightLimit - hw / 2, cx));
    };
    // 2) 横置在下方（当前时刻标签下方，留 42px）
    const belowTop = rr.bottom + 42;
    let center = bandCenter(belowTop);
    if (center !== null) {
      wave.style.setProperty('--hud-cx', `${(center - waveLeft).toFixed(1)}px`);
      return;
    }
    // 3) 下方放不下：翻到上方
    wave.classList.remove('hud-below');
    wave.classList.add('hud-above');
    center = bandCenter(rr.top - 42 - hh);
    if (center !== null) {
      wave.style.setProperty('--hud-cx', `${(center - waveLeft).toFixed(1)}px`);
      return;
    }
    // 4) 极端矮窗：回到下方横置，保证至少不超出窗口
    wave.classList.remove('hud-above');
    wave.classList.add('hud-below');
    const fallback = Math.max(16 + hw / 2, Math.min(vw - 16 - hw / 2, cx));
    wave.style.setProperty('--hud-cx', `${(fallback - waveLeft).toFixed(1)}px`);
  }
  function schedulePlaceWaveHud() {
    if (waveHudRaf) cancelAnimationFrame(waveHudRaf);
    waveHudRaf = requestAnimationFrame(() => {
      waveHudRaf = 0;
      placeWaveHud();
    });
  }
  function waveRatioFromEvent(e) {
    const svg = $('#npWaveRail .np-wave-svg');
    if (!svg) return 0;
    const r = svg.getBoundingClientRect();
    const el = $('#nowplaying');
    // v5.59：轴心 / 舞台布局下波浪线横置（顺时针旋转 90°，左端为 0、右端为 1）
    if (el && el.classList.contains('np-focus') && (el.dataset.focusLayout === 'axis' || el.dataset.focusLayout === 'stage')) {
      if (r.width <= 0) return 0;
      return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    }
    if (r.height <= 0) return 0;
    return Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height));
  }
  function bindNpWave() {
    buildNpWave();
    updateWaveProgress(0, 0, 0);
    const rail = $('#npWaveRail');
    const svg = $('#npWaveRail .np-wave-svg');
    if (!rail || !svg) return;
    let dragId = null;
    // v5.19：悬停 / 聚焦 / 按下前先按当前窗口宽度决定控制胶囊的摆放方向
    rail.addEventListener('pointerenter', schedulePlaceWaveHud);
    rail.addEventListener('focus', schedulePlaceWaveHud);
    const applyDrag = (e) => {
      const d = state.duration || 0;
      if (d <= 0) return;
      const ratio = waveRatioFromEvent(e);
      state.waveSeeking = true;
      updateWaveProgress(ratio * 1000, ratio * d, d);
    };
    const endDrag = (e, commit) => {
      if (dragId === null) return;
      dragId = null;
      try { rail.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
      const d = state.duration || 0;
      const ratio = waveRatioFromEvent(e);
      state.waveSeeking = false;
      if (commit && d > 0) seekTo(ratio * d);
      updateProgressUI();
    };
    rail.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (!(state.duration > 0)) return;
      e.preventDefault();
      dragId = e.pointerId;
      try { rail.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      rail.classList.add('is-dragging');
      applyDrag(e);
    });
    rail.addEventListener('pointermove', (e) => {
      if (dragId === null || e.pointerId !== dragId) return;
      applyDrag(e);
    });
    rail.addEventListener('pointerup', (e) => {
      if (dragId === null || e.pointerId !== dragId) return;
      rail.classList.remove('is-dragging');
      endDrag(e, true);
    });
    rail.addEventListener('pointercancel', (e) => {
      if (dragId === null || e.pointerId !== dragId) return;
      rail.classList.remove('is-dragging');
      endDrag(e, false);
    });
    rail.addEventListener('keydown', (e) => {
      const d = state.duration || 0;
      if (d <= 0) return;
      let target = null;
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') target = Math.min(d, state.currentTime + 5);
      else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') target = Math.max(0, state.currentTime - 5);
      else if (e.key === 'Home') target = 0;
      else if (e.key === 'End') target = d;
      else if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); togglePlay(); return; }
      if (target === null) return;
      e.preventDefault();
      seekTo(target);
    });
  }

  function updateVolumeUI() {
    const v = effectiveVolume();
    const val = Math.round(v * 100);
    for (const id of ['#pbVolume', '#npVolume']) {
      const slider = $(id);
      if (!slider) continue;
      if (slider.value !== String(val)) slider.value = val;
      slider.style.setProperty('--p', `${val}%`);
    }
    for (const id of ['#pbVolBtn', '#npVolBtn']) {
      const btn = $(id);
      if (!btn) continue;
      const name = v === 0 ? 'volume-x' : 'volume';
      if (btn.dataset.key !== name) {
        btn.dataset.key = name;
        btn.innerHTML = icon(name);
      }
      btn.title = v === 0 ? '取消静音' : '静音';
    }
  }

  function updateExclusiveBadge() {
    const active = !!state.exclusiveActive;
    const armed = !!state.settings.exclusive || active;
    const info = state.exInfo;
    const nativeShared = !!(active && info && info.native && info.mode === 'shared');
    const titleOf = () => {
      if (nativeShared && info && info.sampleRate) {
        const khz = (info.sampleRate / 1000).toFixed(1).replace(/\.0$/, '');
        return `原生解码直出 · ${khz}kHz / ${info.bits}bit / ${channelLayoutName(info.channels)} · ${info.device || ''} · ${info.decoder || ''}`;
      }
      if (active && info && info.sampleRate) {
        const khz = (info.sampleRate / 1000).toFixed(1).replace(/\.0$/, '');
        return `WASAPI 独占直通 · ${khz}kHz / ${info.bits}bit / ${channelLayoutName(info.channels)}${info.upmix ? '（上混）' : ''} · ${info.device || ''}`;
      }
      if (active) return nativeShared ? '原生解码直出' : 'WASAPI 独占直通';
      if (armed) return 'WASAPI 独占直通已开启 · 播放时直接驱动声卡';
      return 'WASAPI 独占直通未开启 · 可在 设置 → 音频输出 中开启';
    };
    // 主界面播放条：仅在真正进入独占输出或原生解码时显示
    const pb = $('#pbExclusive');
    if (pb) {
      pb.hidden = !active;
      if (active) {
        pb.textContent = nativeShared ? '原生' : '独占';
        pb.title = titleOf();
      }
    }
    // v5.46：歌词页独占直通移到歌手名 / 专辑名下方，始终展示状态（开启主题色 / 未开启灰色）
    const np = $('#npExclusive');
    if (np) {
      np.hidden = false;
      np.textContent = nativeShared ? '原生解码' : '独占直通';
      np.classList.toggle('is-on', armed || nativeShared);
      np.classList.toggle('is-live', active);
      np.title = titleOf();
      np.setAttribute('aria-label', nativeShared
        ? '原生解码直出（本地母带格式）'
        : (armed ? (active ? '独占直通已开启（正在独占输出）' : '独占直通已开启，等待播放') : '独占直通未开启'));
    }
    try { renderDeviceMonitor(); } catch { /* ignore */ }
  }

  function updateNpDownloadButton() {
    const b = $('#npDownload');
    if (!b) return;
    const s = state.current;
    // v5.38.1：本地文件没有「下载」概念，隐藏沉浸页的下载按钮
    const isLocal = !!(s && (s.local || s.platform === 'local'));
    b.hidden = isLocal;
    if (isLocal) { b.classList.remove('is-done', 'act-task'); b.dataset.key = ''; return; }
    b.classList.remove('is-done', 'act-task');
    let key = 'idle';
    let name = 'download';
    let title = '下载';
    if (!s) {
      key = 'idle';
    } else if (state.libraryMap[s.uid]) {
      key = 'done'; name = 'check'; title = '已下载'; b.classList.add('is-done');
    } else if (findTaskFor(s.uid)) {
      key = 'task'; name = 'loader'; title = '正在下载'; b.classList.add('act-task');
    }
    if (b.dataset.key !== key) {
      b.dataset.key = key;
      b.dataset.iconKey = `${key}:${name}`;
      // v5.84：按钮收进「更多」分类菜单后保留文字标签，只替换左侧图标
      const ic = b.querySelector('.np-more-ic');
      if (ic) ic.innerHTML = icon(name, key === 'task' ? 'spin' : '');
      else b.innerHTML = icon(name, key === 'task' ? 'spin' : '');
      b.title = title;
    }
  }

  /* 播放页背景：两层封面虚化图交叉淡入淡出；没有封面时用按歌名生成的渐变
     v5.28：只在沉浸页打开时才换图——关闭状态下每首歌都替换整屏 56px 模糊层的背景，
     会强制浏览器重新光栅化整张全屏图层（切歌卡顿的主要来源之一），这里先记账、打开时再落地 */
  // 封面离屏预模糊：小画布三遍箱式模糊近似高斯核，把模糊烘进像素后运行时只做亮度/饱和度微调
  const preblurCache = new Map();
  const preblurInflight = new Map();
  function preblurCoverUrl(url) {
    if (!url) return Promise.resolve(null);
    if (preblurCache.has(url)) return Promise.resolve(preblurCache.get(url));
    if (preblurInflight.has(url)) return preblurInflight.get(url);
    const p = new Promise((resolve) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => {
        try {
          const S = 160, K = 24;
          const nw = img.naturalWidth || img.width, nh = img.naturalHeight || img.height;
          if (!nw || !nh) { resolve(null); return; }
          const sw = Math.min(nw, nh), sx = (nw - sw) / 2, sy = (nh - sw) / 2;
          const small = document.createElement('canvas'); small.width = K; small.height = K;
          const sc = small.getContext('2d');
          sc.drawImage(img, sx, sy, sw, sw, 0, 0, K, K);
          const out = document.createElement('canvas'); out.width = S; out.height = S;
          const oc = out.getContext('2d');
          oc.imageSmoothingEnabled = true; oc.imageSmoothingQuality = 'high';
          oc.drawImage(small, 0, 0, S, S);
          // 三遍可分离箱式模糊（半径 5，等价 sigma≈4.8px@160，放大到全屏约等于原 blur(56px)）
          let px = oc.getImageData(0, 0, S, S);
          for (let pass = 0; pass < 3; pass++) px = boxBlurRGBA(px, S, S, 5);
          oc.putImageData(px, 0, 0);
          const dataUrl = out.toDataURL('image/jpeg', 0.84);
          preblurCache.set(url, dataUrl);
          while (preblurCache.size > 8) preblurCache.delete(preblurCache.keys().next().value);
          resolve(dataUrl);
        } catch (_) {
          // 跨域未带 CORS 导致 canvas 污染时优雅回退：保持原封面 + CSS 模糊
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = url;
    }).finally(() => { preblurInflight.delete(url); });
    preblurInflight.set(url, p);
    return p;
  }

  function boxBlurRGBA(src, w, h, r) {
    const tmp = new Uint8ClampedArray(src.data.length);
    const dst = new ImageData(w, h);
    const d = dst.data, sd = src.data;
    const span = r * 2 + 1, norm = 1 / span;
    // 水平
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let c = 0; c < 4; c++) {
        let sum = 0;
        for (let k = -r; k <= r; k++) sum += sd[(row + Math.min(w - 1, Math.max(0, k))) * 4 + c];
        for (let x = 0; x < w; x++) {
          tmp[(row + x) * 4 + c] = sum * norm;
          const addX = Math.min(w - 1, x + r + 1), remX = Math.max(0, x - r);
          sum += sd[(row + addX) * 4 + c] - sd[(row + remX) * 4 + c];
        }
      }
    }
    // 垂直
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < 4; c++) {
        let sum = 0;
        for (let k = -r; k <= r; k++) sum += tmp[(Math.min(h - 1, Math.max(0, k)) * w + x) * 4 + c];
        for (let y = 0; y < h; y++) {
          d[(y * w + x) * 4 + c] = sum * norm;
          const addY = Math.min(h - 1, y + r + 1), remY = Math.max(0, y - r);
          sum += tmp[(addY * w + x) * 4 + c] - tmp[(remY * w + x) * 4 + c];
        }
      }
    }
    return dst;
  }

  function setNpBackdrop(s, force) {
    const layers = [$('#npBgA'), $('#npBgB')].filter(Boolean);
    if (!layers.length) return;
    if (!s) {
      layers.forEach((l) => l.classList.remove('is-front'));
      state.bgFront = 0;
      state.bgKey = '';
      state.bgApplied = '';
      return;
    }
    const key = s.uid || s.title || 'sona';
    if (state.bgKey !== key) {
      state.bgKey = key;
      state.bgFront = state.bgFront || 0;
    }
    if (state.bgApplied === key) return;
    if (!state.npOpen && !force) return;
    state.bgApplied = key;
    const cover = U.coverSrc(s, 128);
    const hasArt = !!(s.cover || s.coverFile);
    const front = layers[state.bgFront % layers.length];
    const next = layers[(state.bgFront + 1) % layers.length];
    next.dataset.bgTargetKey = key;
    next.classList.remove('is-preblurred');
    next.style.backgroundImage = hasArt ? `url("${cover}")` : U.gradientFor(s.uid);
    void next.offsetWidth; // 让新图先完成布局，再从透明淡入
    next.classList.add('is-front');
    if (hasArt) {
      // 先用原封面平滑交叉淡入，预模糊位图生成后无缝切到零 blur 图层；带目标 key 校验防快速切歌串图
      preblurCoverUrl(cover).then((dataUrl) => {
        if (!dataUrl || !next.isConnected) return;
        if (next.dataset.bgTargetKey !== key || state.bgApplied !== key) return;
        next.style.backgroundImage = `url("${dataUrl}")`;
        next.classList.add('is-preblurred');
      });
    }
    front.classList.remove('is-front');
    state.bgFront = (state.bgFront + 1) % layers.length;
    // v5.37：交叉淡入淡出结束后释放旧背景层的大尺寸模糊贴图，播放时只保留当前这一张全屏虚化底图
    clearTimeout(state.bgIdleTimer);
    state.bgIdleTimer = setTimeout(() => {
      state.bgIdleTimer = 0;
      if (!state.npOpen) return;
      const cur = layers[state.bgFront % layers.length];
      for (const l of layers) {
        if (l !== cur && !l.classList.contains('is-front')) l.style.backgroundImage = 'none';
      }
    }, 760);
  }

  function renderCurrent() {
    const s = state.current;
    const cover = s ? U.coverSrc(s) : '';
    setImg($('#pbCover'), cover);
    setImg($('#npCover'), cover);
    // v5.79：主界面播放栏左侧恢复双行排版 —— 上行歌名（粗体）/ 下行歌手名（细体），并同步 title 方便悬停查看完整文字
    const pbt = $('#pbTitle');
    if (pbt) {
      pbt.textContent = s ? (s.title || '未知歌曲') : '搜索一首歌开始吧';
      pbt.title = s ? (s.title || '') : '';
    }
    const pba = $('#pbArtist');
    if (pba) {
      pba.textContent = s ? (s.artist || '未知歌手') : 'Fairy Music';
      pba.title = s ? (s.artist || '') : '';
    }
    /* v5.21：歌词页的歌曲名与歌手名可点击，直接去全局搜索 */
    const npTitle = $('#npTitle');
    const npArtist = $('#npArtist');
    if (s) {
      npTitle.textContent = s.title || '—';
      npTitle.dataset.kw = s.title || '';
      npTitle.classList.toggle('is-searchable', !!(s.title && String(s.title).trim()));
      npTitle.title = '点击搜索这首歌';
      // 多歌手（如「周杰伦 / 温岚 / 吴宗宪」）取第一位搜索，整串当关键词在各平台几乎搜不到结果
      const mainArtist = splitArtists(s.artist)[0] || (s.artist || '');
      npArtist.textContent = s.artist || '—';
      npArtist.dataset.kw = mainArtist;
      npArtist.classList.toggle('is-searchable', !!String(mainArtist).trim());
      npArtist.title = '点击搜索这位歌手';
    } else {
      npTitle.textContent = '—';
      npTitle.dataset.kw = '';
      npTitle.classList.remove('is-searchable');
      npTitle.removeAttribute('title');
      npArtist.textContent = '—';
      npArtist.dataset.kw = '';
      npArtist.classList.remove('is-searchable');
      npArtist.removeAttribute('title');
    }
    setNpBackdrop(s);
    const albumParts = [];
    const albumKw = s && s.album && s.album !== '哔哩哔哩视频' ? String(s.album).trim() : '';
    if (s) {
      if (albumKw) albumParts.push(albumKw);
      // v5.28：播放栏不再显示来源平台（专辑行只留专辑名；本地文件保留标记）
      if (s.local) albumParts.push('本地文件');
    }
    const albumEl = $('#npAlbum');
    albumEl.textContent = albumParts.join(' · ');
    albumEl.style.display = albumParts.length ? '' : 'none';
    // v5.63：专辑名也可点击，直接搜索这张专辑
    albumEl.dataset.kw = albumKw;
    albumEl.classList.toggle('is-searchable', !!albumKw);
    if (albumKw) albumEl.title = '点击搜索这张专辑';
    else albumEl.removeAttribute('title');

    const srcBtn = $('#npSource');
    if (srcBtn) {
      // v5.28：来源标签已移除（播放栏只保留心形 / 下载 / 音质）
      srcBtn.hidden = true;
      srcBtn.style.display = 'none';
    }

    const q = $('#pbQuality');
    const st = state.currentStream;
    const qText = (st && st.quality) || '';
    q.hidden = !qText;
    if (q.dataset.text !== qText) {
      q.dataset.text = qText;
      q.textContent = qText;
    }
    const curPlatform = (s && s.platform) || 'netease';
    const tierOf = (st && st.qualityTier) || '';
    const kindOf = tierOf === 'local' ? 'local' : U.qualityKind(curPlatform, tierOf);
    const hiRes = kindOf === 'hires' || kindOf === 'master';
    if (st) {
      q.classList.toggle('is-hires', hiRes);
      q.classList.toggle('is-master', kindOf === 'master');
      q.classList.toggle('is-fallback', !!st.fallback && !st.auto);
      const parts = [`实际音质：${st.qualityDetail || qText || '未知'}`];
      if (st.trial) parts.push('当前为试听片段');
      if (st.auto && st.topTier && tierOf && st.topTier !== tierOf && tierOf !== 'local') {
        parts.push(`已自动选择当前可用最高档（曲目最高标注 ${U.qualityName(curPlatform, st.topTier)}）`);
      } else if (st.fallback && st.requestedTier && st.requestedTier !== 'local' && tierOf !== 'local') {
        parts.push(`请求档位「${U.qualityName(curPlatform, st.requestedTier)}」当前不可用，已回退到「${U.qualityName(curPlatform, tierOf)}」`);
        if (curPlatform === 'netease' && (st.requestedTier === 'jymaster' || st.requestedTier === 'sky')) {
          const na = acctOf('netease');
          if (na.loggedIn && !na.svip) {
            parts.push(`当前网易云账号为${na.vipLabel || '黑胶 VIP'}，${st.requestedTier === 'jymaster' ? '超清母带' : '沉浸声'}需要黑胶 SVIP`);
          }
        }
      }
      parts.push('点击切换音质');
      q.title = parts.join(' · ');
    }

    const npQ = $('#npQuality');
    if (npQ) {
      npQ.hidden = !qText;
      const npIc = kindOf === 'master' ? 'sparkle' : hiRes ? 'disc' : 'wave';
      const sig = `${qText}|${npIc}|${hiRes ? 1 : 0}`;
      if (npQ.dataset.text !== sig) {
        npQ.dataset.text = sig;
        npQ.innerHTML = `${icon(npIc)}<span>${U.esc(qText)}</span>`;
      }
      npQ.className = `np-quality${hiRes ? ' is-hires' : ''}${kindOf === 'master' ? ' is-master' : ''}${st && st.fallback && !st.auto ? ' is-fallback' : ''}`;
      npQ.title = q.title;
    }

    const npTopSrc = $('#npTopSource');
    if (npTopSrc) {
      // v5.28：顶栏只保留「正在播放」，不再显示来源平台
      npTopSrc.textContent = '';
    }

    if (window.Visual && s && state.paletteUid !== s.uid) {
      state.paletteUid = s.uid;
      window.Visual.setCover(cover, s.uid);
    }
    updateExclusiveBadge();

    document.title = s ? `${s.title} — ${s.artist} · Fairy Music` : 'Fairy Music';
    updateFavoriteUI();
    updatePlatformLikeUI();
    updateNpDownloadButton();
    // v5.33：歌曲信息按钮可用状态；面板开着时随切歌 / 播放状态同步刷新
    {
      const siBtn = $('#npInfo');
      if (siBtn) {
        siBtn.disabled = !s;
        siBtn.title = s ? '歌曲信息（专辑、音质等）' : '暂无播放歌曲';
      }
      const siLayer = $('#songInfoLayer');
      if (siLayer && siLayer.classList.contains('open')) {
        if (s) fillSongInfo(s);
        else closeSongInfo();
      }
      const shLayer = $('#shareLayer');
      if (shLayer && shLayer.classList.contains('open')) {
        if (s) fillShare(s);
        else closeShare();
      }
    }
    syncNpMv();
    updatePlayUI();
    updateProgressUI();
    if (state.route === 'home') refreshHomeContinue();
    updateMediaSessionMeta();
    // 平台歌曲：后台查询平台账号里的喜欢状态，已喜欢则同步点亮软件星标
    if (s && likePlatform(s) && acctOf(likePlatform(s)).loggedIn) {
      ensurePlatformLike(s).catch(() => {});
    }
    if (window.FairyPlugins && typeof window.FairyPlugins.emit === 'function') {
      window.FairyPlugins.emit('track', { song: s ? { uid: s.uid, title: s.title, artist: s.artist, platform: s.platform || '', cover: cover } : null });
    }
  }

  function updateMediaSessionMeta() {
    if (!('mediaSession' in navigator) || typeof window.MediaMetadata !== 'function') return;
    const s = state.current;
    try {
      if (!s) {
        navigator.mediaSession.metadata = null;
        return;
      }
      navigator.mediaSession.metadata = new window.MediaMetadata({
        title: s.title,
        artist: s.artist,
        album: s.album && s.album !== '哔哩哔哩视频' ? s.album : '',
        artwork: (s.cover || s.coverFile) ? [{ src: U.coverSrc(s), sizes: '300x300', type: 'image/jpeg' }] : [],
      });
    } catch { /* ignore */ }
  }

  function setupMediaSession() {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.setActionHandler('play', () => togglePlay());
      navigator.mediaSession.setActionHandler('pause', () => togglePlay());
      navigator.mediaSession.setActionHandler('previoustrack', () => prevTrack());
      navigator.mediaSession.setActionHandler('nexttrack', () => nextTrack());
      navigator.mediaSession.setActionHandler('seekto', (d) => {
        if (d && typeof d.seekTime === 'number') seekTo(d.seekTime);
      });
    } catch { /* ignore */ }
  }

  function playSongAt(list, index, opts = {}) {
    if (!list || !list[index]) return;
    if (state.together.role === 'guest') {
      // v5.91：房主开启「允许听众播放自己的歌」后，听众可以从自己的曲库点歌，音频推给房主并由房主转发给其他人
      togetherGuestPlayOwn(list, index, opts);
      return;
    }
    if (state.current && list[index] && String(state.current.uid) !== String(list[index].uid || '')) pkHistoryPush(state.current.uid);
    state.queue = list.slice();
    state.queueIndex = index;
    state.autoSkip = 0;
    // v5.36：记录这一批队列来自哪里（历史听歌按来源歌单筛选的依据）
    state.queueSrc = opts && opts.src ? opts.src : inferPlaySrc();
    loadCurrent(true, opts);
  }

  /* v5.36：推断当前正在播放的队列来自哪个页面 / 歌单 */
  function inferPlaySrc() {
    const route = state.route;
    const pl = state.playlist;
    if (route === 'playlist' && pl) {
      const platform = pl.platform || '';
      const name = pl.name || '歌单';
      if (pl.kind === 'daily') return { type: 'daily', id: `${platform}:daily`, name: `${U.platformName(platform)}每日推荐`, platform };
      if (pl.kind === 'radar') return { type: 'radar', id: `${platform}:radar`, name: '私人雷达', platform };
      if (pl.kind === 'radio') return { type: 'radio', id: `${platform}:radio`, name: '心动电波', platform };
      if (pl.kind === 'album') return pl.origin === 'favorites'
        ? { type: 'favorites', id: 'favorites', name: `专辑《${name}》`, platform: '' }
        : { type: 'album', id: `${platform}:${pl.id}`, name: `专辑《${name}》`, platform };
      if (pl.kind === 'artist') return { type: 'artist', id: `${platform}:${pl.id}`, name: `歌手 ${name}`, platform };
      return { type: 'playlist', id: `${platform}:${pl.id}`, name, platform };
    }
    if (route === 'favorites') {
      if (state.favDetailId && state.favDetailId !== '__favorites__') {
        return { type: 'playlist', id: `local:${state.favDetailId}`, name: currentFavDetailName() || '我的歌单', platform: '' };
      }
      return { type: 'favorites', id: 'favorites', name: '我的歌', platform: '' };
    }
    if (route === 'library') return { type: 'library', id: 'library', name: '已下载', platform: '' };
    if (route === 'local') return { type: 'local', id: 'local', name: '本地音乐', platform: 'local' };
    if (route === 'history') return { type: 'history', id: 'history', name: '历史听歌', platform: '' };
    if (route === 'home') return { type: 'home', id: 'home', name: '首页推荐', platform: '' };
    if (route === 'mymusic') return { type: 'mymusic', id: 'mymusic', name: '我的音乐', platform: state.myPlatform || '' };
    if (route === 'search') {
      const q = String(state.lastQuery || state.keyword || '').trim();
      return { type: 'search', id: q ? `search:${q}` : 'search', name: q ? `搜索「${q}」` : '搜索', platform: state.scope === 'all' ? '' : (state.scope || '') };
    }
    return { type: 'single', id: 'single', name: '单曲播放', platform: '' };
  }

  /* ----- 独占输出（WASAPI） ----- */
  function stopSharedAudio() {
    try {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    } catch { /* ignore */ }
  }

  function exclusiveErrorText(err) {
    const raw = (err && (err.detail || err.message)) || '';
    const code = err && err.code;
    if (code === 'NO_HELPER' || code === 'HELPER') return '独占组件不可用';
    if (/0x8889000A|device in use|正在使用|占用/i.test(raw)) return '设备正被其他程序占用';
    if (/0x88890004|not found|找不到/i.test(raw)) return '找不到所选设备';
    if (/0x88890008|not supported|不支持/i.test(raw)) return '设备不支持该音频格式';
    if (/Unsupported Wave Format/i.test(raw)) return '设备不支持当前声道布局或音频格式';
    if (/0x88890003|0x88890001/i.test(raw)) return '无法初始化所选设备';
    const first = String(raw).split(/[\r\n]/)[0].trim();
    return first ? first.slice(0, 64) : '未知错误';
  }

  function renderExclusiveUi() {
    updateExclusiveBadge();
    if (typeof renderSettingsOutput === 'function') renderSettingsOutput();
  }

  async function startExclusive(seq, stream, autoplay, mode = 'exclusive', startAt = null) {
    // v5.76：若上一首的独占停止请求仍在途中，先等它释放设备再启动新的独占会话
    if (exclusiveStopPending) { try { await exclusiveStopPending; } catch { /* ignore */ } }
    state.exclusiveActive = false;
    state.exInfo = null;
    renderExclusiveUi();
    stopSharedAudio();
    try {
      const r = await api.audio.exclusiveStart({
        deviceId: state.settings.outputDeviceId || '',
        url: stream.url,
        filePath: stream.localPath || '',
        mode: stream.localPath ? mode : 'exclusive',
        volume: effectiveVolume(),
        start: startAt != null ? startAt : (state.resumeAt || 0),
        paused: !autoplay,
        meta: exclusiveMetaFor(state.current),
        mirrorDeviceId: mode === 'exclusive' ? mirrorDeviceForExclusive() : '',
        channels: channelLayoutChannels(state.settings.channelLayout),
      });
      if (seq !== state.loadSeq) {
        if (r && r.ok) api.audio.exclusiveControl('stop').catch(() => {});
        return 'stale';
      }
      if (!r || !r.ok) {
        const e = new Error((r && r.error && r.error.message) || '独占输出失败');
        e.code = r && r.error && r.error.code;
        if (e.code === 'STOPPED' || e.code === 'DISPOSED') return 'stale';
        throw e;
      }
      state.exInfo = r.info || null;
      state.exclusiveActive = true;
      state.loading = false;
      state.autoSkip = 0;
      state.isPlaying = !!autoplay;
      state.wantPlay = !!autoplay;
      if (state.exInfo && state.exInfo.duration > 0) state.duration = state.exInfo.duration;
      renderCurrent();
      renderExclusiveUi();
      return 'ok';
    } catch (err) {
      if (seq !== state.loadSeq) return 'stale';
      state.exclusiveActive = false;
      state.exInfo = null;
      renderExclusiveUi();
      // v7：本地母带格式必须由原生引擎播放，独占失败时改走原生共享直出，绝不回落到 <audio>
      if (stream && stream.nativeOnly && mode === 'exclusive') {
        const retry = await startExclusive(seq, stream, autoplay, 'shared');
        if (retry === 'ok') toast(`独占输出失败：${exclusiveErrorText(err)}，已改用原生共享直出`, 'warn', null, 4200);
        return retry;
      }
      if (stream && stream.nativeOnly) {
        toast(`原生音频解码失败：${exclusiveErrorText(err)}`, 'warn', null, 4800);
        return 'native-failed';
      }
      toast(`独占输出失败：${exclusiveErrorText(err)}，已回退到共享播放`, 'warn', null, 4600);
      return 'fallback';
    }
  }

  /** 独占播放中途出错：尽量从当前进度回退到共享播放 */
  async function fallbackToShared(reason) {
    const t = state.currentTime || 0;
    const wasPlaying = state.wantPlay || state.isPlaying;
    state.exclusiveActive = false;
    state.exInfo = null;
    state.isPlaying = false;
    renderExclusiveUi();
    try { await api.audio.exclusiveControl('stop'); } catch { /* ignore */ }
    toast(`独占输出中断${reason ? '：' + reason : ''}，已回退到共享播放`, 'warn', null, 4200);
    if (!state.current || !state.currentStream) return;
    // v7：原生母带格式中途失败时以原生共享直出续播，不尝试 <audio>
    if (state.currentStream.nativeOnly && state.currentStream.localPath) {
      const seq = state.loadSeq;
      const outcome = await startExclusive(seq, state.currentStream, wasPlaying, 'shared', t);
      if (outcome !== 'ok' && outcome !== 'stale') {
        handlePlayError(state.current, new Error('原生音频解码中断'), {}, seq);
      }
      return;
    }
    try {
      ensureEngine();
      audio.src = state.currentStream.url;
      audio.load();
      state.currentTime = t;
      if (t > 0) {
        audio.addEventListener('loadedmetadata', () => { try { audio.currentTime = t; } catch { /* ignore */ } }, { once: true });
      }
      if (wasPlaying) { try { await audio.play(); } catch { /* ignore */ } }
    } catch { /* ignore */ }
  }

  let exclusiveStopPending = null;
  async function stopExclusive() {
    const had = state.exclusiveActive || !!state.exInfo;
    state.exclusiveActive = false;
    state.exInfo = null;
    renderExclusiveUi();
    if (had) {
      // v5.76：跟踪停止请求，避免 stopPlayback() 未 await 时后续 stopExclusive() 立即返回，
      // 导致一起听听众端在 SonaAudio 尚未释放设备前就开始播放远端流。
      const p = (async () => {
        try { await api.audio.exclusiveControl('stop'); } catch { /* ignore */ }
      })();
      exclusiveStopPending = p;
      try { await p; } finally { if (exclusiveStopPending === p) exclusiveStopPending = null; }
    } else if (exclusiveStopPending) {
      try { await exclusiveStopPending; } catch { /* ignore */ }
    }
  }

  function bindAudioHost() {
    if (!api.audio || !api.audio.onHostEvent) return;
    api.audio.onHostEvent((ev) => {
      if (!ev || !ev.event) return;
      if (ev.event === 'ready') {
        if (!state.exclusiveActive) return;
        state.exInfo = ev;
        renderExclusiveUi();
        return;
      }
      if (ev.event === 'state') {
        if (!state.exclusiveActive) return;
        state.isPlaying = ev.state === 'playing';
        if (state.isPlaying) state.loading = false;
        updatePlayUI();
        renderSettingsOutput();
        return;
      }
      if (ev.event === 'pos') {
        if (!state.exclusiveActive || state.seeking) return;
        state.currentTime = Number(ev.position) || 0;
        statsTick(state.currentTime, !!state.isPlaying);
        updateProgressUI();
        updateLyric();
        return;
      }
      if (ev.event === 'ended') {
        if (!state.exclusiveActive) return;
        state.exclusiveActive = false;
        state.exInfo = null;
        state.isPlaying = false;
        statsMarkComplete();
        renderExclusiveUi();
        nextTrack({ auto: true });
        return;
      }
      if (ev.event === 'error') {
        if (!state.exclusiveActive) return;
        fallbackToShared(exclusiveErrorText(ev));
        return;
      }
      // v5.31：独占播放时由 SonaAudio 发布系统媒体会话，这里响应 Windows 媒体控件 / 壁纸引擎发来的操作
      if (ev.event === 'smtc-button') {
        if (!state.exclusiveActive) return;
        const b = ev.button;
        if (b === 'play') {
          if (!state.isPlaying) togglePlay();
        } else if (b === 'pause' || b === 'stop') {
          if (state.isPlaying) togglePlay();
        } else if (b === 'next') {
          nextTrack();
        } else if (b === 'prev') {
          prevTrack();
        }
        return;
      }
      if (ev.event === 'smtc-seek') {
        if (!state.exclusiveActive) return;
        const p = Number(ev.position);
        if (isFinite(p) && p >= 0) seekTo(p);
        return;
      }
    });
  }

  /* ------------------------------------------------------------------ v6.0：统一播放内核（可观察 / 自愈 / 历史回溯） */
  function pkModeLabel(mode) {
    const m = mode || state.playbackKernel.lastMode;
    if (m === 'exclusive') return '独占直通';
    if (m === 'together') return '一起听实时流';
    if (m === 'local') return '本地音频';
    if (m === 'shared') return '共享输出';
    return '待命';
  }
  function pkCurrentMode(song, stream) {
    if (state.exclusiveActive) return 'exclusive';
    if (state.together.role === 'guest' && !state.together.selfDj) return 'together';
    if (stream && stream.together) return 'together';
    if (song && song.local) return 'local';
    return 'shared';
  }
  function pkHistoryPush(uid) {
    const K = state.playbackKernel;
    const id = String(uid || '');
    if (!id) return;
    if (K.history[K.history.length - 1] === id) return;
    K.history.push(id);
    if (K.history.length > 60) K.history.splice(0, K.history.length - 60);
  }
  function pkRecordStart(song, seq, stream) {
    const K = state.playbackKernel;
    if (seq !== state.loadSeq) return;
    if (K.loadStartAt) K.lastStartMs = Math.max(0, Math.round(performance.now() - K.loadStartAt));
    K.lastStartAt = Date.now();
    K.lastMode = pkCurrentMode(song, stream);
    K.errors = 0;
    K.lastError = '';
    K.recoveries = 0;
    K.stalls = 0;
    K.stallRecovered = 0;
    K.loadStartAt = 0;
    if (song && song.uid) pkHistoryPush(song.uid);
    try { window.dispatchEvent(new CustomEvent('fairy:playback')); } catch { /* ignore */ }
  }
  function pkRecordError(song, err) {
    const K = state.playbackKernel;
    K.errors = (Number(K.errors) || 0) + 1;
    K.lastError = String((err && err.message) || err || '无法播放这首歌').slice(0, 120);
    try { window.dispatchEvent(new CustomEvent('fairy:playback')); } catch { /* ignore */ }
  }
  function playbackKernelSnapshot() {
    const K = state.playbackKernel;
    return {
      mode: pkModeLabel(),
      lastStartMs: K.lastStartMs,
      lastStartAt: K.lastStartAt,
      errors: K.errors,
      lastError: K.lastError,
      recoveries: K.recoveries,
      queueLength: state.queue.length,
      queueIndex: state.queueIndex,
      currentUid: state.current ? state.current.uid : '',
      shuffle: !!state.shuffle,
      repeat: state.repeat,
      history: K.history.slice(-20),
      prefetchUid: K.prefetchUid,
      prefetchAt: K.prefetchAt,
      loading: !!state.loading,
      playing: !!state.isPlaying,
      togetherRole: state.together.role || '',
    };
  }
  try { window.__fairyPlaybackKernel = playbackKernelSnapshot; } catch { /* ignore */ }

  async function loadCurrent(autoplay = true, opts = {}) {
    if (state.together.role === 'host' && state.together.guestDj && !opts.fromTogether) {
      tgHostEndGuestDj('host-takeover', { restoreHost: false, silent: true });
    }
    if (state.together.role === 'guest' && !opts.fromTogether && !opts.fromGuestDj && !state.together.selfDj) {
      toast('正在一起听，播放由房主控制；等房主开启「允许听众播放自己的歌」后可以从自己的曲库点歌', 'info', null, 2800);
      return;
    }
    const raw = state.queue[state.queueIndex];
    if (!raw) {
      stopPlayback();
      return;
    }
    const song = resolvePlayable(raw);
    const seq = ++state.loadSeq;
    state.playbackKernel.loadStartAt = performance.now();
    state.current = song;
    state.currentStream = null;
    state.loading = true;
    state.isPlaying = false;
    state.wantPlay = autoplay;
    state.duration = song.duration || 0;
    state.currentTime = opts.resumeAt || 0;
    state.resumeAt = opts.resumeAt || 0;
    state.seeking = false;
    state.lyricLines = [];
    state.lyricSegs = [];
    state.rubyKey = '';
    state.lyricIndex = -1;
    state.recoveredFor = '';
    state.lyricView.setMessage('正在播放', '歌词加载中…');
    pushDesktopLyric(true);
    updateFavoriteUI();
    renderCurrent();
    renderQueuePanel();
    loadLyric(song, seq);

    try {
      const r = await api.resolveStream(song);
      if (seq !== state.loadSeq) return;
      if (!r.ok) {
        const e = new Error((r.error && r.error.message) || '无法播放这首歌');
        e.code = r.error && r.error.code;
        throw e;
      }
      state.currentStream = r.stream;
      const nativeOnly = !!(r.stream && r.stream.nativeOnly && r.stream.localPath);
      const exclusiveWanted = !!state.settings.exclusive && !(state.together.role === 'guest' && state.together.selfDj);
      if (exclusiveWanted || nativeOnly) {
        const hostMode = exclusiveWanted ? 'exclusive' : 'shared';
        const outcome = await startExclusive(seq, r.stream, autoplay, hostMode);
        if (seq !== state.loadSeq) return;
        if (outcome === 'ok') {
          finishLoaded(song, seq);
          return;
        }
        if (outcome === 'native-failed') {
          const ne = new Error('原生音频解码失败，无法播放该本地母带文件');
          ne.code = 'NATIVE_FAILED';
          throw ne;
        }
        // 'fallback'：Chromium 可解码格式的独占失败，继续走下面的共享播放
      } else {
        await stopExclusive();
        if (seq !== state.loadSeq) return;
      }
      state.loading = false;
      state.autoSkip = 0;
      ensureEngine();
      const startAt = state.resumeAt || 0;
      audio.src = r.stream.url;
      audio.load();
      if (startAt > 0) {
        state.currentTime = startAt;
        audio.addEventListener('loadedmetadata', () => { try { audio.currentTime = startAt; } catch { /* ignore */ } }, { once: true });
      }
      if (autoplay) {
        try {
          await audio.play();
        } catch (err) {
          /* 被新的加载打断或自动播放被拦截，忽略 */
        }
        watchSharedContext(seq);
      }
      if (seq !== state.loadSeq) return;
      renderCurrent();
      finishLoaded(song, seq);
    } catch (err) {
      if (seq !== state.loadSeq) return;
      state.loading = false;
      state.isPlaying = false;
      state.currentStream = null;
      stopSharedAudio();
      await stopExclusive();
      renderCurrent();
      handlePlayError(song, err, opts, seq);
    }
  }

  /* v5.60：听歌统计采集 —— 以实际播放推进的时间为准（暂停 / 拖动进度不计入） */
  const statsTracker = { uid: '', song: null, lastPos: -1, pendingMs: 0, playCounted: false, playSent: false, completed: false, completedSent: false };
  function statsLiteSong(song) {
    const s = song || {};
    const uid = String(s.uid || '');
    return {
      uid,
      title: s.title || '未知歌曲',
      artist: s.artist || '',
      album: s.album || '',
      platform: s.platform || uid.split(':')[0] || 'unknown',
      cover: s.cover || '',
      duration: Number(s.duration) || 0,
    };
  }
  function statsFlush() {
    if (!statsTracker.uid || !statsTracker.song) return;
    const ms = Math.max(0, Math.round(statsTracker.pendingMs));
    // 播放次数 / 完播每首歌只上报一次：分段落盘只累计时长，不重复计次
    const play = statsTracker.playCounted && !statsTracker.playSent ? 1 : 0;
    const completed = statsTracker.completed && !statsTracker.completedSent ? 1 : 0;
    if (!ms && !play && !completed) return;
    const payload = { song: statsTracker.song, ms, play, completed, at: Date.now() };
    statsTracker.pendingMs = 0;
    if (play) statsTracker.playSent = true;
    if (completed) statsTracker.completedSent = true;
    if (!api || !api.db || typeof api.db.statsAdd !== 'function') return;
    api.db.statsAdd(payload).then((res) => {
      if (res && res.ok && !res.skipped && state.stats) {
        state.stats.totalMs = Number(res.totalMs) || ((Number(state.stats.totalMs) || 0) + ms);
        state.stats.totalPlays = Number(res.totalPlays) || ((Number(state.stats.totalPlays) || 0) + play);
        state.stats.completedPlays = Number(res.completedPlays) || ((Number(state.stats.completedPlays) || 0) + completed);
        if (!state.stats.firstAt) state.stats.firstAt = payload.at;
        state.stats.lastAt = payload.at;
      }
    }).catch(() => {});
  }
  function statsTick(pos, playing) {
    const song = state.current;
    const p = Math.max(0, Number(pos) || 0);
    if (!song || !song.uid) {
      if (statsTracker.uid) statsEndSession();
      return;
    }
    const uid = String(song.uid);
    if (statsTracker.uid !== uid) {
      statsFlush();
      statsTracker.uid = uid;
      statsTracker.song = statsLiteSong(song);
      statsTracker.lastPos = p;
      statsTracker.pendingMs = 0;
      statsTracker.playCounted = false;
      statsTracker.playSent = false;
      statsTracker.completed = false;
      statsTracker.completedSent = false;
    } else if (!statsTracker.song || statsTracker.song.uid !== uid) {
      statsTracker.song = statsLiteSong(song);
    } else if (!statsTracker.song.cover && song.cover) {
      statsTracker.song.cover = song.cover;
    }
    if (!playing) {
      statsTracker.lastPos = p;
      return;
    }
    const prev = statsTracker.lastPos;
    statsTracker.lastPos = p;
    if (prev < 0) return;
    const delta = p - prev;
    // 正常播放推进才计入；拖动进度条 / 跳转 / 一起听大跨度同步造成的跳变忽略
    if (delta > 0.04 && delta <= 3) {
      statsTracker.pendingMs += delta * 1000;
      if (!statsTracker.playCounted && statsTracker.pendingMs >= 400) statsTracker.playCounted = true;
    }
    if (statsTracker.pendingMs >= 15000) statsFlush();
  }
  function statsMarkComplete() {
    if (statsTracker.uid) statsTracker.completed = true;
    statsFlush();
  }
  function statsEndSession() {
    statsFlush();
    statsTracker.uid = '';
    statsTracker.song = null;
    statsTracker.lastPos = -1;
    statsTracker.pendingMs = 0;
    statsTracker.playCounted = false;
    statsTracker.playSent = false;
    statsTracker.completed = false;
    statsTracker.completedSent = false;
  }

  /* ------------------------------------------------------------------ v5.82：下一首预解析 / 预缓冲 + 封面解码预热 */
  let nextPrefetchTimer = 0;
  let nextPrefetchSeq = 0;
  // v6.3：封面预热从 320 张无界 FIFO 改为 64 条上限的 LRU（命中即刷新热度，超限自动淘汰最久未用项）
  const coverWarmMap = (window.FairyLRU && typeof window.FairyLRU.createByteLru === 'function')
    ? window.FairyLRU.createByteLru({ maxEntries: 64, sizeOf: () => 0 })
    : new Map();
  /** 把封面图放进常驻 Image 引用并异步解码，切歌 / 切页时封面不再重新下载或卡顿解码 */
  function warmImageUrl(url) {
    const u = String(url || '');
    if (!u || u.length < 6) return;
    try {
      if (coverWarmMap.get(u)) return; // LRU get 命中同时刷新最近使用顺序
      const img = new Image();
      img.decoding = 'async';
      img.src = u;
      coverWarmMap.set(u, img);
      if (typeof img.decode === 'function') img.decode().catch(() => {});
      if (typeof coverWarmMap.trim !== 'function' && coverWarmMap.size > 64) {
        coverWarmMap.delete(coverWarmMap.keys().next().value); // 仅回退 Map 分支使用
      }
    } catch { /* ignore */ }
  }
  function warmSongArt(song) {
    if (!song) return;
    try { warmImageUrl(U.coverSrc(song)); } catch { /* ignore */ }
  }
  function prefetchNextSong() {
    if (!state.current || !state.queue.length) return;
    if (state.together && state.together.role === 'guest') return;
    if (state.repeat === 'one' || state.shuffle) return; // 单曲循环 / 随机播放的下一首不确定，不预取
    let idx = state.queueIndex + 1;
    if (idx >= state.queue.length) idx = state.repeat === 'all' ? 0 : -1;
    if (idx < 0) return;
    const raw = state.queue[idx];
    if (!raw) return;
    const song = resolvePlayable(raw);
    if (!song || !song.uid || song.uid === (state.current && state.current.uid)) return;
    warmSongArt(song);
    const K = state.playbackKernel;
    K.prefetchUid = String(song.uid || '');
    K.prefetchAt = Date.now();
    if (song.local || !api || typeof api.prefetchStream !== 'function') return;
    try { api.prefetchStream(song).catch(() => {}); } catch { /* ignore */ }
  }
  function scheduleNextPrefetch() {
    clearTimeout(nextPrefetchTimer);
    const seq = ++nextPrefetchSeq;
    // 等当前歌曲起播稳定 1.6 秒后再在后台预解析下一首，避免和当前歌曲抢带宽
    nextPrefetchTimer = setTimeout(() => {
      nextPrefetchTimer = 0;
      if (seq !== nextPrefetchSeq) return;
      prefetchNextSong();
    }, 1600);
  }
  function cancelNextPrefetch() {
    clearTimeout(nextPrefetchTimer);
    nextPrefetchTimer = 0;
    nextPrefetchSeq++;
  }

  function finishLoaded(song, seq) {
    if (seq !== state.loadSeq) return;
    pkRecordStart(song, seq, state.currentStream);
    // v5.60：切歌前先把上一首尚未落盘的收听时长写回
    statsFlush();
    renderCurrent();
    renderSettingsOutput();
    api.db.recentAdd(cleanSong(song)).then((res) => {
      if (res && res.ok) state.recent = res.recent || [];
    }).catch(() => {});
    // v5.36：写入历史听歌（带来源歌单 / 每日推荐等），供「历史听歌」按来源筛选
    try {
      const src = state.queueSrc || inferPlaySrc();
      const at = Date.now();
      api.db.historyAdd({ song: cleanSong(song), src, at }).then((res) => {
        if (res && res.ok) {
          state.history = res.history || [];
          if (state.route === 'history' && !bgState.active) renderHistory();
        }
      }).catch(() => {});
    } catch { /* ignore */ }
    // v5.82：起播稳定后预解析 + 预缓冲下一首（流 + 封面），切歌时直接吃预缓冲秒开
    scheduleNextPrefetch();
    // v5.91：听众自己当 DJ 放歌时，起播/切歌后把最新歌曲和进度同步给房主
    if (state.together.role === 'guest' && state.together.selfDj) {
      try {
        const st = Engine.captureStream(true);
        const tr = st && st.getAudioTracks ? st.getAudioTracks()[0] : null;
        if (tr) tgGuestReplaceOutTrack(tr);
      } catch { /* ignore */ }
      setTimeout(() => { if (state.together.selfDj && seq === state.loadSeq) tgGuestDjSendState('start'); }, 70);
      setTimeout(() => { if (state.together.selfDj && seq === state.loadSeq) tgGuestDjSendState('sync'); }, 460);
    }
  }

  function handlePlayError(song, err, opts, seq) {
    pkRecordError(song, err);
    if (opts && opts.auto && state.autoSkip < 3 && state.queue.length > 1) {
      state.autoSkip++;
      setTimeout(() => {
        if (seq === state.loadSeq) nextTrack({ auto: true });
      }, 420);
      return;
    }
    const msg = (err && err.message) || '无法播放这首歌';
    if (song && song.url) {
      toast(`${msg}，可在官方页面收听`, 'warn', { text: '打开官方页面', fn: () => api.openExternal(song.url) }, 5600);
    } else {
      toast(msg, 'warn', null, 4200);
    }
  }

  function stopPlayback() {
    if (state.together.role === 'host' && state.together.guestDj) {
      tgHostEndGuestDj('host-stop', { restoreHost: false, silent: true });
    }
    // v5.82：停止播放时取消尚未发出的下一首预取
    cancelNextPrefetch();
    // v5.60：停止播放前保存本次收听统计
    statsEndSession();
    ++state.loadSeq;
    stopSharedAudio();
    stopExclusive();
    state.current = null;
    state.currentStream = null;
    state.loading = false;
    state.isPlaying = false;
    state.currentTime = 0;
    state.duration = 0;
    state.resumeAt = 0;
    state.lyricLines = [];
    state.lyricSegs = [];
    state.rubyKey = '';
    state.lyricIndex = -1;
    state.queue = [];
    state.queueIndex = -1;
    state.lyricView.setMessage('未在播放', '在搜索页选择一首歌曲开始播放');
    renderCurrent();
    renderQueuePanel();
    pushDesktopLyric(true);
    // v5.94：房主主动停播/清空当前歌曲后同步给房间，避免听众一直停留在旧歌曲的“播放中”状态
    if (state.together.role === 'host' && !state.together.guestDj && state.together.room) {
      try { tgBroadcastSoon(); } catch { /* ignore */ }
    }
  }

  function togglePlay() {
    if (state.together.role === 'host' && state.together.guestDj) {
      tgHostForwardToDj('toggle');
      return;
    }
    if (state.together.role === 'guest' && !state.together.selfDj) {
      tgGuestSendControl(state.isPlaying ? 'pause' : 'play');
      return;
    }
    if (!state.current) {
      toast('先搜索并选择一首歌曲吧', 'info', null, 2000);
      return;
    }
    if (state.loading) return;
    if (!state.currentStream) {
      loadCurrent(true);
      return;
    }
    state.resumeAt = 0;
    if (state.exclusiveActive) {
      if (state.isPlaying) {
        state.wantPlay = false;
        api.audio.exclusiveControl('pause').catch(() => {});
      } else {
        state.wantPlay = true;
        api.audio.exclusiveControl('resume').catch(() => {});
      }
      return;
    }
    if (audio.paused) {
      state.wantPlay = true;
      ensureEngine();
      audio.play().catch(() => {
        toast('播放失败，请重试', 'err');
      });
    } else {
      state.wantPlay = false;
      audio.pause();
    }
  }

  function seekTo(seconds) {
    if (state.together.role === 'host' && state.together.guestDj) {
      const d = state.duration || 0;
      const t = Math.max(0, Math.min(Number(seconds) || 0, d || Number(seconds) || 0));
      if (tgHostForwardToDj('seek', { pos: t })) {
        state.together.guestDj.position = t;
        state.together.guestDj.ts = Date.now();
        state.currentTime = t;
        updateProgressUI();
        updateLyric(true);
      }
      return;
    }
    if (state.together.role === 'guest' && !state.together.selfDj) {
      if (!state.together.state) return;
      const d = state.duration || 0;
      const t = Math.max(0, Math.min(Number(seconds) || 0, d || Number(seconds) || 0));
      if (!tgGuestSendControl('seek', { pos: t })) return;
      // 立即反馈进度条；房主确认前的旧快照不会把进度拉回去
      state.together.state = { ...state.together.state, position: t, ts: tgClockNow() };
      state.together.recvAt = Date.now();
      state.currentTime = t;
      updateProgressUI();
      updateLyric(true);
      return;
    }
    if (!state.current || !state.currentStream) return;
    const d = state.duration || 0;
    const t = Math.max(0, Math.min(Number(seconds) || 0, d || Number(seconds) || 0));
    state.resumeAt = 0;
    lastPosStateAt = 0; // 拖动进度后立即向系统媒体会话同步一次新位置
    if (state.exclusiveActive) {
      state.currentTime = t;
      updateProgressUI();
      updateLyric(true);
      api.audio.exclusiveControl('seek', t).catch(() => {});
      if (state.together.role === 'host') tgBroadcastSoon();
      return;
    }
    try { audio.currentTime = t; } catch { /* ignore */ }
    state.currentTime = t;
    updateProgressUI();
    updateLyric(true);
    if (state.together.role === 'host') tgBroadcastSoon();
    else if (state.together.role === 'guest' && state.together.selfDj) tgGuestDjSendState('seek');
  }

  function randomOtherIndex(cur, len) {
    return SharedQueue.randomOtherIndex(cur, len);
  }

  function restartCurrent() {
    if (state.together.role === 'host' && state.together.guestDj) {
      if (tgHostForwardToDj('restart')) {
        if (state.together.guestDj) { state.together.guestDj.position = 0; state.together.guestDj.ts = Date.now(); state.together.guestDj.playing = true; }
        state.currentTime = 0;
        state.isPlaying = true;
        updateProgressUI(); updatePlayUI(); updateLyric(true);
        tgBroadcastSoon();
      }
      return;
    }
    if (state.together.role === 'guest' && !state.together.selfDj) {
      const wasPlaying = state.isPlaying;
      if (!tgGuestSendControl('seek', { pos: 0 })) return;
      state.together.state = { ...state.together.state, position: 0, ts: tgClockNow(), playing: wasPlaying };
      state.together.recvAt = Date.now();
      state.currentTime = 0;
      updateProgressUI();
      updateLyric(true);
      if (!wasPlaying) {
        tgGuestClearPendingCmd(false);
        tgGuestSendControl('play');
      }
      return;
    }
    state.wantPlay = true;
    if (state.exclusiveActive) {
      state.currentTime = 0;
      updateProgressUI();
      updateLyric(true);
      api.audio.exclusiveControl('seek', 0)
        .then(() => api.audio.exclusiveControl('resume'))
        .catch(() => {});
      return;
    }
    if (!state.currentStream) return;
    ensureEngine();
    try { audio.currentTime = 0; } catch { /* ignore */ }
    state.currentTime = 0;
    updateProgressUI();
    updateLyric(true);
    audio.play().catch(() => {});
    if (state.together.role === 'guest' && state.together.selfDj) tgGuestDjSendState('seek');
  }

  function nextTrack(opts = {}) {
    if (state.together.role === 'host' && state.together.guestDj) {
      if (!opts.auto) tgHostForwardToDj('next');
      return;
    }
    if (state.together.role === 'guest' && !state.together.selfDj) {
      tgGuestSendControl('next');
      return;
    }
    if (!state.queue.length) return;
    if (state.repeat === 'one' && opts.auto) {
      restartCurrent();
      return;
    }
    const nextPlan = SharedQueue.resolveNextTrackIndex(state.queue.length, state.queueIndex, state.shuffle, state.repeat, () => randomOtherIndex(state.queueIndex, state.queue.length));
    if (nextPlan.endOfQueue) {
      if (opts.auto) {
        state.isPlaying = false;
        updatePlayUI();
        if (state.together.role === 'guest' && state.together.selfDj) tgGuestDjSendState('ended');
        else if (state.together.role === 'host' && !state.together.guestDj) tgBroadcastSoon();
      }
      return;
    }
    const idx = nextPlan.index;
    if (state.current && state.queue[state.queueIndex] && String(state.current.uid) !== String(state.queue[state.queueIndex].uid || '')) pkHistoryPush(state.current.uid);
    state.queueIndex = idx;
    loadCurrent(true, { auto: !!opts.auto });
  }

  function prevTrack() {
    if (state.together.role === 'host' && state.together.guestDj) {
      tgHostForwardToDj('prev');
      return;
    }
    if (state.together.role === 'guest' && !state.together.selfDj) {
      if (currentPos() > 3) tgGuestSendControl('seek', { pos: 0 });
      else tgGuestSendControl('prev');
      return;
    }
    if (!state.queue.length) return;
    if (state.currentStream && currentPos() > 3) {
      seekTo(0);
      return;
    }
    const idx = SharedQueue.resolvePrevTrackIndex(state.queue, state.queueIndex, state.shuffle, state.repeat, state.playbackKernel.history, state.current, () => randomOtherIndex(state.queueIndex, state.queue.length));
    if (idx === state.queueIndex) {
      seekTo(0);
      return;
    }
    if (state.current && state.queue[state.queueIndex] && String(state.current.uid) !== String(state.queue[state.queueIndex].uid || '')) pkHistoryPush(state.current.uid);
    state.queueIndex = idx;
    loadCurrent(true);
  }

  function toggleShuffle() {
    state.shuffle = !state.shuffle;
    updateModeButtons();
  }

  function cycleRepeat() {
    state.repeat = SharedQueue.nextRepeatMode(state.repeat);
    updateModeButtons();
  }

  function updateModeButtons() {
    for (const id of ['#pbShuffle', '#npShuffle']) $(id).classList.toggle('is-on', state.shuffle);
    for (const id of ['#pbRepeat', '#npRepeat']) {
      const b = $(id);
      b.classList.toggle('is-on', state.repeat !== 'off');
      const name = state.repeat === 'one' ? 'repeat1' : 'repeat';
      if (b.dataset.key !== name) {
        b.dataset.key = name;
        b.innerHTML = icon(name);
      }
      b.title = state.repeat === 'one' ? '单曲循环' : state.repeat === 'all' ? '列表循环' : '循环关闭';
    }
  }

  function setVolume(v, opts = {}) {
    v = clamp01(v);
    state.muted = false;
    state.settings.volume = v;
    applyVolume();
    if (opts.persist) persistSettings({ volume: v });
  }

  function toggleMute() {
    if (effectiveVolume() === 0) {
      state.muted = false;
      if (!(state.settings.volume > 0)) {
        state.settings.volume = 0.5;
        persistSettings({ volume: state.settings.volume });
      }
    } else {
      state.muted = true;
    }
    applyVolume();
  }

  /* ----- 歌词 ----- */
  async function loadLyric(song, seq) {
    let data = { lrc: '', tlyric: '' };
    try {
      const r = await api.getLyric(song);
      if (r && r.ok && r.lyric) data = r.lyric;
    } catch { /* ignore */ }
    if (seq !== state.loadSeq || !state.current || state.current.uid !== song.uid) return;
    const lines = window.Lyrics.parse(data.lrc, data.tlyric);
    state.lyricLines = lines;
    state.lyricSegs = [];
    state.rubyKey = '';
    state.lyricIndex = -1;
    if (lines.length) {
      state.lyricView.setLines(lines);
      updateLyric(true);
      applyRuby(true);
    } else {
      // v5.39：无歌词统一文案（纯音乐 / 未匹配到歌词都使用这一句）
      state.lyricView.setMessage('纯音乐，无歌词，享受旋律的优美吧', '');
      pushDesktopLyric(true);
    }
  }

  function updateLyric(force = false) {
    const lines = state.lyricLines;
    if (!lines.length) return;
    const t = (state.currentTime || 0) + 0.18;
    let lo = 0;
    let hi = lines.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid].t <= t) {
        ans = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    if (ans !== state.lyricIndex || force) {
      state.lyricIndex = ans;
      state.lyricView.setActive(ans);
      // 切行 / 拖动进度 / 暂停时对齐一次当前行点亮进度（播放中的连续推进交给 lyricTick）
      if (state.npOpen) state.lyricView.setProgress(lyricProgressValue());
      pushDesktopLyric(true);
      if (window.FairyPlugins && typeof window.FairyPlugins.emit === 'function') {
        const ln = ans >= 0 && lines[ans] ? lines[ans] : null;
        window.FairyPlugins.emit('lyric', { index: ans, text: ln ? (ln.text || '') : '', trans: ln ? (ln.trans || '') : '' });
      }
    }
  
    setSharedSlice('lyrics', { count: (state.lyricLines || []).length, index: state.lyricIndex, duration: state.duration || 0 });
  }

  /* 当前行从开始到下一行的时长（秒），供播放页与桌面歌词的逐字进度共用 */
  function lyricLineDur() {
    return SharedLyrics.computeLyricLineDur(state.lyricLines, state.lyricIndex, state.duration);
  }

  /* 播放页打开时用 rAF 平滑推进当前行的逐字点亮进度（按行时长均分到每个字） */
  function lyricProgressValue() {
    return SharedLyrics.computeLyricProgressValue(state.lyricLines, state.lyricIndex, state.duration, currentPos());
  }

  /* 播放页打开时用 rAF 平滑推进当前行的逐字点亮进度（按行时长均分到每个字）。
     v5.37：改为按需运行并限到 ~30fps —— 暂停 / 窗口不可见时彻底停下（之前暂停后仍在 120/144Hz 空转），
     逐字点亮按 32ms 节拍已经足够跟手，高刷屏上不必每帧回调。 */
  const LYRIC_TICK_MS = 32;
  let lyricTickAt = 0;

  function lyricTick(ts) {
    state.lyricRaf = 0;
    if (!state.npOpen) return;
    if (!state.isPlaying || document.hidden || winAnimPaused()) return;
    const now = typeof ts === 'number' ? ts : performance.now();
    if (now - lyricTickAt < LYRIC_TICK_MS - 2) {
      state.lyricRaf = requestAnimationFrame(lyricTick);
      return;
    }
    lyricTickAt = now;
    state.lyricRaf = requestAnimationFrame(lyricTick);
    const p = lyricProgressValue();
    if (state.lyricView) state.lyricView.setProgress(p);
    // v5.39.1：桌面歌词改由自己的悬浮窗按「行时长 + 起播进度」本地插值推进，不再依赖主窗口的 rAF / 进度 IPC
  }

  function startLyricTick() {
    if (state.lyricRaf) return;
    if (!state.npOpen || !state.isPlaying || document.hidden || winAnimPaused()) return;
    lyricTickAt = 0;
    state.lyricRaf = requestAnimationFrame(lyricTick);
  }

  function stopLyricTick() {
    if (state.lyricRaf) cancelAnimationFrame(state.lyricRaf);
    state.lyricRaf = 0;
  }

  // 窗口重新可见时（最小化恢复 / 从遮挡后回来）如果歌词页还开着且在播放，续上进度动画
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.npOpen && state.isPlaying && !state.loading) startLyricTick();
  });
  // 主进程窗口级暂停（隐藏 / 最小化，含 togetherActive 定时器豁免场景）：显式停掉装饰 rAF，恢复时按最新进度续上
  document.addEventListener('win:throttle', (e) => {
    const paused = (e && e.detail && typeof e.detail.paused === 'boolean') ? e.detail.paused : winAnimPaused();
    if (paused || winAnimPaused()) {
      stopLyricTick();
    } else {
      if (state.npOpen && state.isPlaying && !state.loading) startLyricTick();
      if (uiScheduler) uiScheduler.poke();
      try { pushTrayState(true); } catch { /* ignore */ }
    }
  });

  // v5.37：窗口切到后台（用户在用别的软件）时，暂停纯装饰性的环境光团 / 流光动画，
  // 只保留必要的播放进度与歌词推进；回到窗口自动恢复。减少挂机听歌时的 GPU 合成与 CPU 唤醒。
  {
    const syncWinFocus = () => {
      const focused = document.hasFocus();
      document.documentElement.classList.toggle('win-blur', !focused);
    };
    window.addEventListener('focus', syncWinFocus);
    window.addEventListener('blur', syncWinFocus);
    syncWinFocus();
  }

  /* ----- 音乐事件 ----- */
  function bindAudio() {
    audio.addEventListener('playing', () => {
      if (state.exclusiveActive) return;
      state.isPlaying = true;
      state.loading = false;
      state.recovering = false;
      state.wantPlay = true;
      updatePlayUI();
      renderSettingsOutput();
      if (state.together.role === 'guest' && state.together.selfDj) tgGuestDjSendState('play');
      else if (state.together.role === 'host' && !state.together.guestDj) tgBroadcastSoon();
    });
    audio.addEventListener('pause', () => {
      if (state.recovering || state.exclusiveActive) return;
      state.isPlaying = false;
      statsFlush();
      updatePlayUI();
      if (state.together.role === 'guest' && state.together.selfDj && !state.loading && state.currentStream) tgGuestDjSendState('pause');
      else if (state.together.role === 'host' && !state.together.guestDj && !state.loading) tgBroadcastSoon();
    });
    audio.addEventListener('timeupdate', () => {
      if (state.exclusiveActive || state.seeking) return;
      state.currentTime = audio.currentTime || 0;
      if (Number.isFinite(audio.duration) && audio.duration > 0 && Math.abs(audio.duration - state.duration) > 0.8) {
        state.duration = audio.duration;
      }
      statsTick(state.currentTime, !audio.paused && !audio.ended);
      updateProgressUI();
      updateLyric();
    });
    audio.addEventListener('loadedmetadata', () => {
      if (state.exclusiveActive) return;
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        state.duration = audio.duration;
        updateProgressUI();
        if (state.together.role === 'host' && !state.together.guestDj) tgBroadcastSoon();
      }
    });
    audio.addEventListener('ended', () => {
      if (state.exclusiveActive) return;
      state.isPlaying = false;
      statsMarkComplete();
      nextTrack({ auto: true });
    });
    audio.addEventListener('error', () => {
      if (state.exclusiveActive) return;
      handleAudioError();
    });
    // v6.0：共享输出卡顿自愈 —— 等待数据超过 6 秒时轻量续推一次，并记录指标供「后台与性能」展示
    let stallTimer = 0;
    audio.addEventListener('waiting', () => {
      if (state.exclusiveActive || state.together.role === 'guest') return;
      clearTimeout(stallTimer);
      const K = state.playbackKernel;
      K.stalls = (Number(K.stalls) || 0) + 1;
      const seq = state.loadSeq;
      stallTimer = setTimeout(() => {
        if (seq !== state.loadSeq || state.loading || !state.currentStream || audio.ended) return;
        if (audio.readyState < 3 && !audio.paused) {
          try { audio.play().catch(() => {}); K.stallRecovered = (Number(K.stallRecovered) || 0) + 1; } catch { /* ignore */ }
        }
      }, 6000);
    });
    audio.addEventListener('playing', () => { clearTimeout(stallTimer); });
    // v5.60：隐藏到后台 / 关闭窗口前落盘当前收听时长
    window.addEventListener('pagehide', () => statsFlush());
    window.addEventListener('beforeunload', () => statsFlush());
    document.addEventListener('visibilitychange', () => { if (document.hidden) statsFlush(); });
  }

  async function handleAudioError() {
    const song = state.current;
    if (!song || !state.currentStream || state.recovering) return;
    if (state.recoveredFor === song.uid) {
      toast('播放出错，请重试或换一首', 'err');
      return;
    }
    state.recoveredFor = song.uid;
    state.recovering = true;
    state.playbackKernel.recoveries = (Number(state.playbackKernel.recoveries) || 0) + 1;
    const seq = state.loadSeq;
    const resumeAt = state.currentTime || 0;
    const wasPlaying = state.wantPlay || state.isPlaying;
    try {
      const r = await api.resolveStream(song);
      if (seq !== state.loadSeq || !state.current) return;
      if (r.ok) {
        state.currentStream = r.stream;
        audio.src = r.stream.url;
        audio.load();
        const onMeta = () => {
          audio.removeEventListener('loadedmetadata', onMeta);
          try { audio.currentTime = resumeAt; } catch { /* ignore */ }
          if (wasPlaying) audio.play().catch(() => {});
        };
        audio.addEventListener('loadedmetadata', onMeta);
        renderCurrent();
      }
    } catch { /* ignore */ } finally {
      state.recovering = false;
    }
  }

  /* ----- 正在播放视图（占满整个窗口的沉浸层） ----- */
  // v5.71：与 motion.css 的 --motion-* 令牌保持同一套节奏（CSS 变量不可用时回退默认毫秒）
  const MOTION = (() => {
    try {
      const cs = getComputedStyle(document.documentElement);
      const read = (name, fallback) => {
        const v = parseFloat(cs.getPropertyValue(name));
        return Number.isFinite(v) && v > 0 ? v : fallback;
      };
      return { fast: read('--motion-fast', 140), base: read('--motion-base', 200), slow: read('--motion-slow', 300), page: read('--motion-page', 360) };
    } catch {
      return { fast: 140, base: 200, slow: 300, page: 360 };
    }
  })();
  function systemPrefersReducedMotion() {
    try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
  }
  function reduceMotion() {
    return !!(state.settings && (state.settings.reduceMotion === true || state.settings.motion === 'reduced')) || systemPrefersReducedMotion();
  }

  /* v5.20：歌词页悬浮按钮（桌面歌词 / 收起界面 / 工具面板 / 顶部返回）与右侧音量 Dock
     在 15s 无操作后淡出并收回到屏幕外；此时屏幕右缘露出一条细长透明条，鼠标移上去或按下按键即可唤回 */
  let npIdleTimer = 0;
  let npLastActivity = 0;
  /* v5.84：歌词页「更多」分类收纳菜单（歌曲 / 歌词与音效 / 互动） */
  function npMoreMenuOpen() {
    const menu = $('#npMoreMenu');
    return !!(menu && menu.classList.contains('open'));
  }
  function openNpMoreMenu() {
    if (!state.npOpen) return;
    const menu = $('#npMoreMenu');
    const btn = $('#npMoreBtn');
    if (!menu || !btn) return;
    menu.classList.add('open');
    menu.setAttribute('aria-hidden', 'false');
    btn.classList.add('is-on');
    btn.setAttribute('aria-expanded', 'true');
    wakeNpChrome();
  }
  function closeNpMoreMenu() {
    const menu = $('#npMoreMenu');
    const btn = $('#npMoreBtn');
    if (!menu) return;
    menu.classList.remove('open');
    menu.setAttribute('aria-hidden', 'true');
    if (btn) {
      btn.classList.remove('is-on');
      btn.setAttribute('aria-expanded', 'false');
    }
  }
  function toggleNpMoreMenu() {
    if (npMoreMenuOpen()) closeNpMoreMenu();
    else openNpMoreMenu();
  }
  function npChromeHovered() {
    for (const sel of ['#npTopActions', '#npSideDock', '#npVolDock', '#npQueueBtn', '#npToolsBtn', '#npQueue', '#npToolsPanel', '#npRestoreBtn', '#npMoreBtn', '#npMoreMenu', '#npHeart', '#npInfo', '#npQuality']) {
      const el = $(sel);
      if (el && el.matches(':hover')) return true;
    }
    return false;
  }
  function npChromePinned() {
    if (!state.npOpen) return true;
    if (state.npToolsOpen) return true;
    if (state.queueOpen) return true;
    if (state.npToolsPanelOpen) return true;
    if (npMoreMenuOpen()) return true;
    if (state.waveSeeking) return true;
    const vol = $('#npVolume');
    if (vol && vol.matches(':active')) return true;
    return false;
  }
  /* v5.42：歌词列尺寸变化时合并到下一帧重新对齐当前歌词行 */
  let npLyRealignRaf = 0;
  function realignNpLyricsNow() {
    if (!state.npOpen || !state.lyricView) return;
    try { state.lyricView.realign(); } catch { /* ignore */ }
  }
  function scheduleNpLyricRealign() {
    // 先同步对齐一次（窗口被遮挡 / 不可见时 rAF 会暂停，仍能立即校正），下一帧再补一次
    realignNpLyricsNow();
    if (npLyRealignRaf) cancelAnimationFrame(npLyRealignRaf);
    npLyRealignRaf = requestAnimationFrame(() => {
      npLyRealignRaf = 0;
      realignNpLyricsNow();
    });
  }
  function scheduleNpChromeHide(delay = NP_IDLE_MS) {
    clearTimeout(npIdleTimer);
    npIdleTimer = setTimeout(() => {
      npIdleTimer = 0;
      const el = $('#nowplaying');
      if (!el || !state.npOpen || !el.classList.contains('open')) return;
      // 鼠标正停在按钮 / 音量条上、工具面板或队列打开、正在拖动进度/音量时暂不收
      if (npChromePinned() || npChromeHovered()) {
        scheduleNpChromeHide(2400);
        return;
      }
      el.classList.add('np-chrome-idle');
    }, delay);
  }
  function wakeNpChrome() {
    const el = $('#nowplaying');
    if (!el) return;
    if (el.classList.contains('np-chrome-idle')) el.classList.remove('np-chrome-idle');
    if (state.npOpen) {
      npLastActivity = performance.now();
      scheduleNpChromeHide();
    }
  }
  function noteNpChromeActivity() {
    if (!state.npOpen) return;
    const el = $('#nowplaying');
    if (!el) return;
    const now = performance.now();
    if (el.classList.contains('np-chrome-idle')) {
      wakeNpChrome();
      return;
    }
    if (now - npLastActivity > 160) {
      npLastActivity = now;
      scheduleNpChromeHide();
    }
  }
  function stopNpChromeIdle() {
    clearTimeout(npIdleTimer);
    npIdleTimer = 0;
    const el = $('#nowplaying');
    if (el) el.classList.remove('np-chrome-idle');
  }

  /* v5.63：右侧控件（播放列表 + 音量）独立吸附状态，不再随全局鼠标移动唤醒，也不影响右上角收起控件 */
  let npSideIdleTimer = 0;
  function npSideDockPinned() {
    if (!state.npOpen || state.npFocus) return true;
    if (state.queueOpen || state.npToolsPanelOpen) return true;
    const dock = $('#npSideDock');
    if (dock && dock.matches(':hover')) return true;
    const vol = $('#npVolume');
    if (vol && vol.matches(':active')) return true;
    const ae = document.activeElement;
    if (ae && dock && dock.contains(ae)) return true;
    return false;
  }
  function stopNpSideDockTimer() {
    clearTimeout(npSideIdleTimer);
    npSideIdleTimer = 0;
  }
  function scheduleNpSideDock(delay = NP_SIDE_IDLE_MS) {
    clearTimeout(npSideIdleTimer);
    npSideIdleTimer = setTimeout(() => {
      npSideIdleTimer = 0;
      const el = $('#nowplaying');
      if (!el || !state.npOpen || !el.classList.contains('open') || state.npFocus) return;
      if (npSideDockPinned()) {
        scheduleNpSideDock(1600);
        return;
      }
      el.classList.add('np-side-idle');
    }, Math.max(0, delay));
  }
  function resetNpSideDock(delay = NP_SIDE_IDLE_MS) {
    const el = $('#nowplaying');
    if (el) el.classList.remove('np-side-idle');
    stopNpSideDockTimer();
    if (state.npOpen) scheduleNpSideDock(delay);
  }
  function wakeNpSideDock() {
    const el = $('#nowplaying');
    if (!el || !state.npOpen || state.npFocus) return;
    el.classList.remove('np-side-idle');
    scheduleNpSideDock(NP_SIDE_IDLE_MS);
  }

  /* v5.17：沉浸歌词界面的「收起界面」模式——只留「左歌词 + 右封面」：
     隐藏顶栏、右上角悬浮按钮（桌面歌词 / 收起界面 / 工具面板）、竖排快捷条，以及封面下的歌曲信息 / 播放键 / 进度条；
     歌词沿用原版左侧排列留在左栏，封面放大移到右栏；右上角保留一个小恢复按钮，Esc 先恢复界面再关闭 */
  function setNpFocus(on) {
    const el = $('#nowplaying');
    if (!el) return;
    closeNpMoreMenu();
    on = !!on;
    const changed = state.npFocus !== on;
    const art = $('#npArt');
    const from = changed && art ? art.getBoundingClientRect() : null;
    state.npFocus = on;
    if (on) {
      setNpToolsOpen(false);
      toggleNpToolsPanel(false);
      if (state.queueOpen) toggleQueuePanel(false);
    }
    el.classList.toggle('np-focus', on);
    // FLIP：让封面在左右栏之间平滑滑到新位置
    if (from && art && from.width > 8 && !reduceMotion()) {
      const to = art.getBoundingClientRect();
      if (to.width > 8) {
        const sx = from.width / to.width;
        const sy = from.height / to.height;
        const dx = (from.left + from.width / 2) - (to.left + to.width / 2);
        const dy = (from.top + from.height / 2) - (to.top + to.height / 2);
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2 || Math.abs(sx - 1) > 0.02) {
          try {
            art.animate(
              [
                { transform: `translate(${dx}px, ${dy}px) scale(${Math.min(sx, sy)})`, borderRadius: '30px', offset: 0 },
                { transform: 'translate(0, 0) scale(1)', borderRadius: '34px', offset: 1 }
              ],
              { duration: MOTION.slow, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
            );
          } catch { /* ignore */ }
        }
      }
    }
    const rb = $('#npRestoreBtn');
    if (rb) {
      rb.setAttribute('aria-hidden', String(!on));
      rb.tabIndex = on ? 0 : -1;
    }
    const fb = $('#npFocusBtn');
    if (fb) fb.setAttribute('aria-pressed', String(on));
    const waveEl = $('#npWave');
    const waveRail = $('#npWaveRail');
    if (waveEl) waveEl.setAttribute('aria-hidden', String(!on));
    if (waveRail) {
      waveRail.tabIndex = on ? 0 : -1;
      if (!on) { try { waveRail.blur(); } catch { /* ignore */ } }
    }
    if (on) requestAnimationFrame(() => { updateProgressUI(); schedulePlaceWaveHud(); });
    if (on) setTimeout(schedulePlaceWaveHud, 680);
    if (!on) waveEl?.classList.remove('hud-below', 'hud-above');
    if (on && state.queueOpen) toggleQueuePanel(false);
    if (changed && state.npOpen && state.lyricView) {
      const realign = () => {
        if (!state.npOpen || !state.lyricView) return;
        try { state.lyricView.realign(); } catch { /* ignore */ }
      };
      requestAnimationFrame(realign);
      // 布局切换结束后再对齐一次当前歌词行
      setTimeout(realign, 220);
      setTimeout(realign, 660);
    }
    if (state.npOpen) {
      if (on) {
        stopNpSideDockTimer();
        el.classList.remove('np-side-idle');
      } else {
        resetNpSideDock();
      }
      wakeNpChrome();
    }
  }

  /* v5.16：右上角歌词与界面浮动面板开合（悬浮按钮点开后才显示翻译 / 注音 / 逐字 / 字号滑块） */
  function setNpToolsOpen(on) {
    const lt = $('#npLt');
    if (!lt) return;
    on = !!on;
    state.npToolsOpen = on;
    lt.classList.toggle('open', on);
    const fab = $('#npLtFab');
    if (fab) fab.setAttribute('aria-expanded', String(on));
    const panel = $('#npLtPanel');
    if (panel) panel.setAttribute('aria-hidden', String(!on));
    if (state.npOpen) wakeNpChrome();
  }

  function openNowPlaying(ev) {
    const el = $('#nowplaying');
    if (state.npOpen) return;
    // FLIP：记录被点击封面的位置，让全屏封面从它“展开”过去
    let fromEl = null;
    if (ev && ev.currentTarget && ev.currentTarget.querySelector) fromEl = ev.currentTarget.querySelector('img');
    if (!fromEl) fromEl = $('#pbCover');
    const from = fromEl && fromEl.getBoundingClientRect ? fromEl.getBoundingClientRect() : null;
    if (state.queueOpen) toggleQueuePanel(false);
    stopNpChromeIdle();
    el.classList.add('open');
    el.setAttribute('aria-hidden', 'false');
    el.classList.remove('np-focus');
    state.npFocus = false;
    setNpToolsOpen(false);
    const fb = $('#npFocusBtn');
    if (fb) fb.setAttribute('aria-pressed', 'false');
    const restoreBtn = $('#npRestoreBtn');
    if (restoreBtn) { restoreBtn.setAttribute('aria-hidden', 'true'); restoreBtn.tabIndex = -1; }
    state.npOpen = true;
    // 背景虚化层与封面取色都在打开时才真正落地（切歌时不重绘整屏模糊层）
    setNpBackdrop(state.current, true);
    syncNpMv();
    document.body.classList.add('np-open');
    npLastActivity = performance.now();
    scheduleNpChromeHide();
    resetNpSideDock();
    syncNpLyricTools();
    updateExclusiveBadge();
    if (window.Visual) { window.Visual.setOpen(true); window.Visual.pulse(); }
    const art = $('#npArt');
    if (art && from && from.width > 8 && !reduceMotion()) {
      const to = art.getBoundingClientRect();
      if (to.width > 8) {
        const sx = from.width / to.width;
        const sy = from.height / to.height;
        const dx = (from.left + from.width / 2) - (to.left + to.width / 2);
        const dy = (from.top + from.height / 2) - (to.top + to.height / 2);
        try {
          art.animate(
            [
              { transform: `translate(${dx}px, ${dy}px) scale(${Math.min(sx, sy)})`, borderRadius: '12px', offset: 0 },
              { transform: `translate(${dx * 0.28}px, ${dy * 0.28}px) scale(${(Math.min(sx, sy) + 1) / 2 + 0.03})`, borderRadius: '22px', offset: 0.55 },
              { transform: 'translate(0, 0) scale(1)', borderRadius: '30px', offset: 1 },
            ],
            { duration: MOTION.slow, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
          );
        } catch { /* ignore */ }
      }
    }
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        state.lyricView.realign();
        updateProgressUI();
        // 先按当前播放位置对齐一次逐字进度（暂停时打开也能看到已唱到的位置），播放中再启动 rAF
        state.lyricView.setProgress(lyricProgressValue());
        startLyricTick();
      });
    });
  }

  function closeNowPlaying() {
    const el = $('#nowplaying');
    if (!state.npOpen && !el.classList.contains('open')) return;
    closeNpMoreMenu();
    if (document.activeElement && el.contains(document.activeElement)) document.activeElement.blur();
    el.classList.remove('open');
    el.classList.remove('np-focus');
    state.npFocus = false;
    setNpToolsOpen(false);
    const fb = $('#npFocusBtn');
    if (fb) fb.setAttribute('aria-pressed', 'false');
    const restoreBtn = $('#npRestoreBtn');
    if (restoreBtn) { restoreBtn.setAttribute('aria-hidden', 'true'); restoreBtn.tabIndex = -1; }
    el.setAttribute('aria-hidden', 'true');
    state.npOpen = false;
    syncNpMv();
    stopNpChromeIdle();
    stopNpSideDockTimer();
    el.classList.remove('np-side-idle');
    document.body.classList.remove('np-open');
    stopLyricTick();
    if (state.queueOpen) toggleQueuePanel(false);
    toggleNpToolsPanel(false);
    el.classList.remove('np-side-open');
    if (window.Visual) window.Visual.setOpen(false);
    // v5.28：收起后把两张全屏封面虚化层的贴图释放掉（下次打开时按当前封面重新铺），
    // 关闭状态下不再常驻两张 1707×1067 的 56px 模糊图层，省显存与合成内存
    clearTimeout(state.npBackdropTimer);
    state.npBackdropTimer = setTimeout(() => {
      if (state.npOpen) return;
      for (const id of ['#npBgA', '#npBgB']) {
        const l = $(id);
        if (!l) continue;
        l.classList.remove('is-front');
        l.classList.remove('is-preblurred');
        l.style.backgroundImage = 'none';
      }
      state.bgApplied = '';
      state.bgFront = 0;
    }, 620);
  }

  /* ----- 播放队列（主界面玻璃面板 + 沉浸歌词页独立播放列表面板共用同一份数据） ----- */
  function syncNpSidePanels() {
    const np = $('#nowplaying');
    if (!np) return;
    // v5.45：歌词调节改为居中弹窗，不再挤压歌词列；只有右侧播放列表面板展开时才收窄歌词列
    const sideOpen = !!state.queueOpen;
    if (!sideOpen && document.activeElement && np.contains(document.activeElement)) {
      const ae = document.activeElement;
      if (ae.closest('#npQueue, #npToolsPanel')) ae.blur();
    }
    np.classList.toggle('np-side-open', sideOpen);
    // v5.42：侧栏面板开合会改变歌词列宽度，合到下一帧对齐当前行，避免多段歌词整体上移
    scheduleNpLyricRealign();
    requestAnimationFrame(scheduleNpLyricRealign);
    clearTimeout(state.npSideRealignTimer);
    state.npSideRealignTimer = setTimeout(scheduleNpLyricRealign, 480);
  }
  function toggleQueuePanel(force, fromNp) {
    const open = force === undefined ? !state.queueOpen : !!force;
    if (open && state.npToolsPanelOpen) toggleNpToolsPanel(false, true);
    state.queueOpen = open;
    // v5.79：主界面与歌词页各自只有一份播放队列。旧逻辑同时给 #queuePanel 与 #npQueue 加 .open，
    // 而 #npQueue 位于 #nowplaying 内并通过 .open 强行 visibility:visible / pointer-events:auto，
    // 在歌词页关闭时仍以透明层盖在主界面队列上方，导致列表点不到、滚不动（npQpList 还是空的）。
    const inNp = !!state.npOpen;
    const p = $('#queuePanel');
    if (p) {
      const showMain = open && !inNp;
      p.classList.toggle('open', showMain);
      p.setAttribute('aria-hidden', String(!showMain));
    }
    const nq = $('#npQueue');
    if (nq) {
      const showNp = open && inNp;
      nq.classList.toggle('open', showNp);
      nq.setAttribute('aria-hidden', String(!showNp));
    }
    for (const id of ['#pbQueueBtn', '#npQueueBtn']) {
      const b = $(id);
      if (!b) continue;
      b.classList.toggle('is-on', open);
      b.setAttribute('aria-pressed', String(open));
      b.setAttribute('aria-expanded', String(open));
    }
    if (state.npOpen) {
      syncNpSidePanels();
      if (open) wakeNpSideDock();
      else scheduleNpSideDock(NP_SIDE_IDLE_MS);
      wakeNpChrome();
    }
    // v5.65：主界面底部播放栏的队列面板同样要在打开时立即渲染；
    // 旧逻辑只在歌词页打开时填充列表，导致主界面点开「播放队列」只有标题、没有歌曲。
    if (open) renderQueuePanel(state.npOpen ? (fromNp ? '#npQpList' : null) : null);
  }
  function closeQueuePanel() {
    if (state.queueOpen) toggleQueuePanel(false);
  }
  /* v5.42：歌词调节面板（独立于播放列表，与列表、竖排音量控件并立） */
  /* ----- v5.54：歌词调节弹窗 — 顶部滑块切换双页（歌词调节 / 音效调整） ----- */
  function toggleNpToolsPanel(force, silent) {
    const open = force === undefined ? !state.npToolsPanelOpen : !!force;
    if (open) closeNpMoreMenu();
    if (open && state.queueOpen) toggleQueuePanel(false, true);
    state.npToolsPanelOpen = open;
    const panel = $('#npToolsPanel');
    if (panel) {
      panel.classList.toggle('open', open);
      panel.setAttribute('aria-hidden', String(!open));
    }
    // v5.45：居中弹窗的半透明遮罩，点击遮罩关闭
    const backdrop = $('#npToolsBackdrop');
    if (backdrop) {
      backdrop.classList.toggle('open', open);
      backdrop.setAttribute('aria-hidden', String(!open));
    }
    const btn = $('#npToolsBtn');
    if (btn) {
      btn.classList.toggle('is-on', open);
      btn.setAttribute('aria-pressed', String(open));
      btn.setAttribute('aria-expanded', String(open));
    }
    if (open) {
      buildNpFxPanel();
      switchNpToolsTab(state.npToolsTab || 'lyric', true);
      renderNpFxPanel();
    }
    if (state.npOpen) {
      if (!silent) syncNpSidePanels();
      if (!open) scheduleNpSideDock(NP_SIDE_IDLE_MS);
      wakeNpChrome();
    }
  }

  function switchNpToolsTab(tab, silent = false) {
    const key = tab === 'fx' ? 'fx' : 'lyric';
    state.npToolsTab = key;
    const panel = $('#npToolsPanel');
    if (!panel) return;
    panel.dataset.tab = key;
    panel.setAttribute('aria-label', key === 'fx' ? '音效调整' : '歌词调节');
    $$('.np-tools-tab', panel).forEach((b) => {
      const active = b.dataset.toolsTab === key;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', String(active));
      b.tabIndex = active ? 0 : -1;
    });
    const lyricPage = $('#npToolsPageLyric');
    const fxPage = $('#npToolsPageFx');
    if (lyricPage) lyricPage.hidden = key !== 'lyric';
    if (fxPage) fxPage.hidden = key !== 'fx';
    const title = $('#npToolsTitle');
    if (title) title.textContent = key === 'fx' ? '音效调整' : '歌词调节';
    if (key === 'fx') {
      buildNpFxPanel();
      renderNpFxPanel();
    }
  }

  function renderQueuePanel(scrollTarget) {
    const view = tgQueueView();
    const count = view.total ? `${view.total} 首` : '';
    const c1 = $('#qpCount');
    if (c1) c1.textContent = count;
    const c2 = $('#npQpCount');
    if (c2) c2.textContent = count;
    // v5.28：面板没打开时只更新计数，不再每次切歌都重建上千个队列节点
    if (!state.queueOpen) {
      queuePanelDirty = true;
      return;
    }
    buildQueuePanel(scrollTarget);
  }

  function queueItemHTML(s, i, view) {
    const v = view || tgQueueView();
    const cur = i === v.indexLocal;
    const eq = cur
      ? `<span class="qp-eq">${state.isPlaying && !state.loading ? '<span class="eq"><i></i><i></i><i></i></span>' : icon('pause')}</span>`
      : `<span class="qp-dur">${U.fmtTime(s.duration)}</span>`;
    const T = state.together;
    const canDrag = !!v.canReorder;
    const abs = (Number(v.base) || 0) + i;
    const uid = String((s && s.uid) || '');
    let vote = '';
    if (uid && T.role && v.mode !== 'local') {
      const vc = tgVoteCount(uid);
      if (T.role === 'guest' && v.mode === 'room') {
        const voted = tgIHaveVoted(uid);
        vote = `<span class="qp-vote${voted ? ' is-on' : ''}" role="button" tabindex="-1" data-tg-vote="${U.esc(uid)}" aria-pressed="${voted ? 'true' : 'false'}" title="${voted ? '取消想听' : '点歌：想听这首'}">${icon('heart')}<em>${vc || ''}</em></span>`;
      } else if (vc > 0) {
        vote = `<span class="qp-vote is-static" title="${vc} 票想听">${icon('heart')}<em>${vc}</em></span>`;
      }
    }
    return `<button class="qp-item${cur ? ' current' : ''}" data-act="queue-jump" data-index="${i}" data-abs="${abs}"${canDrag ? ' draggable="true"' : ''}>
      ${canDrag ? `<span class="qp-grip" aria-hidden="true">${icon('grip')}</span>` : ''}
      <img src="${U.esc(U.coverSrc(s, 112))}" data-fallback="1" alt="" loading="lazy" decoding="async" draggable="false">
      <div class="qp-info"><div class="qp-name">${U.esc(s.title)}</div><div class="qp-artist">${U.esc(s.artist)}</div></div>
      ${vote}
      ${eq}
    </button>`;
  }

  /* v5.28：队列只渲染当前可见的那一个列表，并分帧追加：
     - 另一份面板的 DOM 直接清空，省下成几千个节点和对应封面图
     - 首屏 60 条先落地，其余每帧 120 条，切歌/开面板都不再出现长帧 */
  let queuePanelDirty = true;
  let queueFeedToken = 0;
  let queueDragState = null;
  function buildQueuePanel(scrollTarget) {
    const np = state.npOpen;
    const target = np ? $('#npQpList') : $('#qpList');
    if (!target) return;
    const other = np ? $('#qpList') : $('#npQpList');
    if (other) other.innerHTML = '';
    const token = ++queueFeedToken;
    queuePanelDirty = false;
    const view = tgQueueView();
    const songs = view.songs || [];
    if (!songs.length) {
      target.innerHTML = `<div class="qp-empty">${state.together.role === 'guest' && view.mode === 'room' ? '房间播放列表还是空的，去搜索一首歌添加进来吧' : '还没有播放队列，去搜索一首歌吧'}</div>`;
      return;
    }
    const total = songs.length;
    const first = Math.min(total, 60);
    let html = '';
    for (let i = 0; i < first; i++) html += queueItemHTML(songs[i], i, view);
    target.innerHTML = html;
    const jumpToCur = () => {
      const curEl = target.querySelector('.qp-item.current');
      if (!curEl) return;
      const box = scrollTarget ? $(scrollTarget) : target;
      if (!box || box !== target) return;
      const h = curEl.offsetHeight || 52;
      target.scrollTop = Math.max(0, (view.indexLocal - 2) * h);
    };
    if (scrollTarget) jumpToCur();
    let i = first;
    const step = () => {
      if (token !== queueFeedToken || !state.queueOpen) return;
      const end = Math.min(total, i + 120);
      let chunk = '';
      for (; i < end; i++) chunk += queueItemHTML(songs[i], i, view);
      target.insertAdjacentHTML('beforeend', chunk);
      if (i < total) requestAnimationFrame(step);
    };
    if (i < total) requestAnimationFrame(step);
  }

  /* ------------------------------------------------------------------ 下载 */
  /* ----- v5.32：下载前询问音质与格式（平台格式补丁：音质 × 格式 不匹配则置灰） ----- */
  function dlpTierList(platform) {
    return U.qualityTiers(platform) || [];
  }
  function dlpFmtLabel(f) {
    return (state.formatLabels && state.formatLabels[f]) || String(f || '').toUpperCase();
  }
  function dlpTierFormats(platform, tier) {
    const row = state.formatPatch && state.formatPatch[platform] && state.formatPatch[platform][tier];
    return Array.isArray(row) ? row.slice() : [];
  }
  function dlpPlatformFormats(platform) {
    const set = new Set();
    const patch = (state.formatPatch && state.formatPatch[platform]) || {};
    for (const arr of Object.values(patch)) if (Array.isArray(arr)) for (const f of arr) set.add(f);
    const order = Array.isArray(state.formatAll) && state.formatAll.length ? state.formatAll : ['flac', 'm4a', 'mp3', 'ogg', 'ape', 'wav'];
    const out = order.filter((f) => set.has(f));
    return out.length ? out : ['mp3'];
  }
  function dlpIsCompat(platform, tier, fmt) {
    const row = dlpTierFormats(platform, tier);
    if (!row.length) return true;
    const f = String(fmt || '').toLowerCase();
    return !f || row.includes(f) || (f === 'mp4' && row.includes('m4a'));
  }
  function dlpIsLossless(fmt) {
    return ['flac', 'ape', 'wav'].includes(String(fmt || '').toLowerCase());
  }
  function dlpDefaultTier(platform) {
    const tiers = dlpTierList(platform);
    const set = downloadQualityFor(platform);
    if (set !== 'same' && tiers.some((t) => t.id === set)) return set;
    const st = state.currentStream;
    if (st && st.qualityTier && st.qualityTier !== 'local' && tiers.some((t) => t.id === st.qualityTier)) return st.qualityTier;
    return tiers[0] ? tiers[0].id : '';
  }
  function dlpVipNote(platform) {
    const a = (typeof acctOf === 'function' && acctOf(platform)) || {};
    if (!a.loggedIn) return `未关联${U.platformName(platform)}账号：高音质档位会按平台规则回退或失败`;
    if (a.vipLabel) return `已关联${U.platformName(platform)}：${a.nickname || ''} · ${a.vipLabel}`;
    if (a.svip) return `已关联${U.platformName(platform)}：${a.nickname || ''} · SVIP`;
    if (a.vip) return `已关联${U.platformName(platform)}：${a.nickname || ''} · VIP`;
    return `已关联${U.platformName(platform)}：${a.nickname || ''}（未检测到会员）`;
  }

  /* ------------------------------------------------------------------ v5.33：歌曲信息面板（v5.60 扩展：完整音频规格 / 创作信息 / 本地文件与匹配信息） */
  let songInfoSong = null;
  function siFmtSampleRate(v) {
    const n = Number(v) || 0;
    if (!n) return '';
    if (n >= 1000000) {
      const lab = n === 2822400 ? 'DSD64' : n === 5644800 ? 'DSD128' : n === 11289600 ? 'DSD256' : n === 22579200 ? 'DSD512' : '';
      const mhz = String(Math.round((n / 1000000) * 100) / 100);
      return `${lab ? `${lab} · ` : ''}${mhz} MHz`;
    }
    const khz = n / 1000;
    return `${Number.isInteger(khz) ? khz : khz.toFixed(1)} kHz`;
  }
  function siFmtPublish(v) {
    if (v == null || v === '') return '';
    const s = String(v).trim();
    if (/^(19|20)\d{6}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
    if (/^\d{13}$/.test(s) || /^\d{10}$/.test(s)) {
      const n = Number(s);
      const d = new Date(s.length === 10 ? n * 1000 : n);
      if (!isNaN(d.getTime()) && d.getFullYear() > 1900 && d.getFullYear() < 2200) {
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      }
      return '';
    }
    if (/^(19|20)\d{2}[-/.]\d{1,2}([-/.]\d{1,2})?/.test(s)) return s.replace(/[/.]/g, '-').slice(0, 10);
    if (/^(19|20)\d{2}$/.test(s)) return s;
    return '';
  }
  function siFmtCount(n) {
    const v = Number(n) || 0;
    if (!v) return '';
    if (v >= 100000000) return `${Math.round((v / 100000000) * 10) / 10} 亿`;
    if (v >= 10000) return `${Math.round((v / 10000) * 10) / 10} 万`;
    return v.toLocaleString('zh-CN');
  }
  function siChannelsLabel(n) {
    return ({ 1: ' · 单声道', 2: ' · 立体声', 4: ' · 4.0 声道', 6: ' · 5.1 声道', 8: ' · 7.1 声道' })[Number(n)] || '';
  }
  function siChannelsSpec(n) {
    return ({ 1: '单声道', 2: '立体声', 4: '4.0 声道', 6: '5.1 声道', 8: '7.1 声道' })[Number(n)] || `${Number(n)} 声道`;
  }
  function siSourceLabel(src, meta) {
    const k = String(src || '').toLowerCase();
    if (k === 'embedded') return '内嵌元数据';
    if (k === 'sidecar') return '同目录外挂文件';
    if (k === 'match') {
      const pf = meta && meta.platform ? (U.platformName(meta.platform) || meta.platform) : '';
      return pf ? `平台自动匹配（${pf}）` : '平台自动匹配';
    }
    if (k === 'cache') return '本地缓存';
    return String(src || '');
  }
  function songInfoData(song) {
    const s = song || {};
    const p = s.platform || '';
    const info = U.PLATFORMS[p] || null;
    const isLocal = !!s.local || p === 'local';
    const isCur = !!(state.current && state.current.uid === s.uid);
    const album = s.album && s.album !== '哔哩哔哩视频' ? String(s.album).trim() : '';
    const rows = [];
    const push = (group, k, v, opts = {}) => {
      if (v === undefined || v === null) return;
      const text = String(v);
      if (!text.trim()) return;
      rows.push({ group, k, v: text, accent: !!opts.accent, mono: !!opts.mono, searchAlbum: opts.searchAlbum || '' });
    };
    const platformName = isLocal ? '本地音乐' : (info ? info.name : (p || '未知'));
    const dur = isCur && state.duration > 0 ? state.duration : Number(s.duration) || 0;
    const extText = String(s.ext || '').toUpperCase();
    const bitrateText = Number(s.bitrate) > 0 ? `${Math.round(Number(s.bitrate))} kbps` : '';
    const srText = siFmtSampleRate(s.sampleRate);
    const bitDepthText = Number(s.bitDepth) > 0 ? `${Number(s.bitDepth)} bit` : '';
    const chanText = Number(s.channels) > 0 ? `${Number(s.channels)} 声道${siChannelsLabel(s.channels)}` : '';
    const lossTags = [];
    if (s.dsd) lossTags.push('DSD');
    if (s.lossless || s.dsd) lossTags.push('无损');
    const localFormat = [extText, lossTags.join(' / '), bitrateText].filter(Boolean).join(' · ');
    let qv = '';
    if (isCur && state.currentStream) {
      const st = state.currentStream;
      qv = st.qualityDetail || st.quality || '';
      if (st.trial) qv += qv ? ' · 试听片段' : '试听片段';
    }
    if (!qv && isLocal) qv = '本地文件';
    if (isLocal && (!qv || qv === '已下载到本地' || qv === '本地文件')) qv = localFormat || '本地文件';
    if (!qv) qv = '播放时自动匹配最高可用音质';
    const playCount = Number(s.playCount || (s.extra && s.extra.playCount) || 0);

    // —— 基本信息
    push('基本信息', '专辑', album || '暂无专辑信息', { accent: !!album, searchAlbum: album || '' });
    push('基本信息', '歌手', s.artist || '未知歌手');
    if (s.albumArtist && s.albumArtist !== s.artist) push('基本信息', '专辑艺人', s.albumArtist);
    push('基本信息', '来源平台', platformName);
    if (dur > 0) push('基本信息', '时长', U.fmtTime(dur));
    const pub = siFmtPublish(s.publishTime != null && s.publishTime !== '' ? s.publishTime : (s.extra && (s.extra.publishTime != null && s.extra.publishTime !== '' ? s.extra.publishTime : s.extra.pubTime)));
    if (pub) push('基本信息', '发行时间', pub);
    if (s.genre) push('基本信息', '曲风', s.genre);
    const trackBits = [];
    if (Number(s.trackNo) > 0) trackBits.push(`第 ${Number(s.trackNo)}${Number(s.trackOf) > 0 ? ` / ${Number(s.trackOf)}` : ''} 首`);
    if (Number(s.discNo) > 0) trackBits.push(`Disc ${Number(s.discNo)}${Number(s.discOf) > 0 ? ` / ${Number(s.discOf)}` : ''}`);
    if (trackBits.length) push('基本信息', '曲目', trackBits.join(' · '));
    if (!isLocal && s.extra && s.extra.reason) push('基本信息', '推荐理由', String(s.extra.reason));

    // —— 音频规格
    push('音频规格', '音质', qv, { accent: true });
    if (isLocal) {
      if (bitrateText) push('音频规格', '码率', bitrateText);
      if (srText) push('音频规格', '采样率', srText);
      if (bitDepthText) push('音频规格', '位深', bitDepthText);
      if (chanText) push('音频规格', '声道', chanText);
      const fmtBits = [];
      const lowExt = String(s.ext || '').toLowerCase();
      if (extText) fmtBits.push(extText);
      if (s.container && String(s.container).toUpperCase() !== extText && String(s.container).toLowerCase() !== lowExt) fmtBits.push(String(s.container));
      if (s.codec && String(s.codec).toUpperCase() !== extText && String(s.codec).toLowerCase() !== lowExt) fmtBits.push(String(s.codec));
      if (fmtBits.length) push('音频规格', '音频格式', fmtBits.join(' · '));
      const typeBits = [];
      if (s.lossless || s.dsd) typeBits.push('无损音频');
      if (s.dsd) typeBits.push('DSD 母带');
      else if (s.master) typeBits.push('母带规格');
      if (typeBits.length) push('音频规格', '音源类型', typeBits.join(' · '));
      if (Number(s.size) > 0) push('音频规格', '文件大小', U.fmtBytes(s.size));
    } else if (bitrateText) {
      push('音频规格', '码率', bitrateText);
    }

    // —— 创作与发行
    if (s.lyricist) push('创作与发行', '作词', s.lyricist);
    if (s.composer) push('创作与发行', '作曲', s.composer);
    if (s.publisher) push('创作与发行', '唱片公司', s.publisher);

    if (isLocal) {
      // —— 文件与记录（本地曲库）
      if (s.filePath) push('文件与记录', '文件位置', String(s.filePath), { mono: true });
      if (s.fileName) push('文件与记录', '文件名', String(s.fileName));
      if (s.coverSource) push('文件与记录', '封面来源', siSourceLabel(s.coverSource, s.matchMeta));
      if (s.hasLyric || s.lyricSource) push('文件与记录', '歌词来源', s.hasLyric ? siSourceLabel(s.lyricSource || 'cache', s.matchMeta) : '暂无歌词');
      const mm = s.matchMeta;
      if (mm && (mm.title || mm.id)) {
        const pf = mm.platform ? (U.platformName(mm.platform) || mm.platform) : '';
        const matched = [mm.title, mm.artist].filter(Boolean).join(' — ');
        const sc = Number(mm.score) > 0 ? ` · 匹配度 ${Math.round(Number(mm.score) * 100)}%` : '';
        push('文件与记录', '匹配歌曲', `${[pf, matched].filter(Boolean).join(' · ')}${sc}`);
        if (mm.album) push('文件与记录', '匹配专辑', mm.album);
        if (mm.at) push('文件与记录', '匹配时间', statsFmtDateTime(mm.at));
      }
      if (s.addedAt) push('文件与记录', '收录时间', statsFmtDateTime(s.addedAt));
      if (s.updatedAt) push('文件与记录', '信息更新', statsFmtDateTime(s.updatedAt));
      if (s.id) push('文件与记录', '曲库标识', String(s.id), { mono: true });
    } else {
      // —— 平台信息
      if (s.id) push('平台信息', '歌曲编号', String(s.id), { mono: true });
      if (playCount > 0) push('平台信息', '播放热度', siFmtCount(playCount));
      if (s.vip) push('平台信息', '会员标记', 'VIP 专属');
    }

    const specs = [];
    if (isLocal) {
      if (extText) specs.push({ t: extText, hot: true });
      if (s.dsd) specs.push({ t: 'DSD 无损' });
      else if (s.lossless) specs.push({ t: '无损' });
      if (bitrateText) specs.push({ t: bitrateText });
      if (srText) specs.push({ t: srText });
      if (bitDepthText) specs.push({ t: bitDepthText });
      if (chanText) specs.push({ t: siChannelsSpec(s.channels) });
      if (Number(s.size) > 0) specs.push({ t: U.fmtBytes(s.size) });
    } else {
      if (qv && qv !== '播放时自动匹配最高可用音质') specs.push({ t: qv, hot: true });
      if (dur > 0) specs.push({ t: U.fmtTime(dur) });
      if (playCount > 0) specs.push({ t: `${siFmtCount(playCount)} 热度` });
    }

    const tags = [];
    if (isCur) tags.push({ t: state.isPlaying ? '正在播放' : '已暂停', hot: true });
    if (isLocal) tags.push({ t: '本地曲库' });
    else if (state.libraryMap && state.libraryMap[s.uid]) tags.push({ t: '已下载' });
    if (isFav(s.uid)) tags.push({ t: '已收藏' });
    if (s.dsd) tags.push({ t: 'DSD' });
    else if (s.lossless) tags.push({ t: '无损' });
    if (s.master && !s.dsd) tags.push({ t: '母带' });
    if (s.vip && !isLocal) tags.push({ t: 'VIP' });
    if (s.extra && s.extra.radio) tags.push({ t: '心动电波推荐' });
    if (s.extra && s.extra.fresh) tags.push({ t: '新歌推荐' });
    return { s, p, info, album, rows, tags, specs, isLocal, isCur };
  }
  function fillSongInfo(song) {
    songInfoSong = song || null;
    const d = songInfoData(song);
    const s = d.s || {};
    const cover = $('#siCover');
    if (cover) {
      const src = U.coverSrc(s);
      if (src) { cover.src = src; cover.style.visibility = ''; } else { cover.removeAttribute('src'); cover.style.visibility = 'hidden'; }
    }
    const badge = $('#siBadge');
    if (badge) {
      if (d.p && d.info && !d.isLocal) {
        badge.hidden = false;
        badge.style.setProperty('--pc', d.info.color || '#fa2d48');
        badge.innerHTML = `${icon(d.p)}<span>${U.esc(d.info.name)}</span>`;
      } else {
        badge.hidden = true;
        badge.innerHTML = '';
      }
    }
    const k = $('#siKicker');
    if (k) k.innerHTML = `${icon('info')}<span>${d.isLocal ? '本地歌曲信息' : '歌曲信息'}</span>`;
    const t = $('#siTitle');
    if (t) t.textContent = s.title || '未知歌曲';
    const a = $('#siArtist');
    if (a) a.textContent = s.artist || '未知歌手';
    const tags = $('#siTags');
    if (tags) tags.innerHTML = d.tags.map((x) => `<span class="si-tag${x.hot ? ' is-hot' : ''}">${U.esc(x.t)}</span>`).join('');
    const specBox = $('#siSpecs');
    if (specBox) {
      if (d.specs && d.specs.length) {
        specBox.hidden = false;
        specBox.innerHTML = d.specs.map((x) => `<span class="si-spec${x.hot ? ' is-hot' : ''}">${U.esc(x.t)}</span>`).join('');
      } else {
        specBox.hidden = true;
        specBox.innerHTML = '';
      }
    }
    const box = $('#siRows');
    if (box) {
      let lastGroup = '';
      box.innerHTML = d.rows.map((r) => {
        let head = '';
        const group = r.group || '歌曲信息';
        if (group !== lastGroup) {
          head = `<div class="si-group-title">${U.esc(group)}</div>`;
          lastGroup = group;
        }
        const valHtml = r.searchAlbum
          ? `<button class="si-search-link" type="button" data-si-album="${U.esc(r.searchAlbum)}" title="搜索这张专辑"><span>${U.esc(r.v)}</span>${icon('search')}</button>`
          : U.esc(r.v);
        return `${head}<div class="si-row${r.accent ? ' is-accent' : ''}${r.mono ? ' is-mono' : ''}"><span class="si-k">${U.esc(r.k)}</span><span class="si-v" title="${U.esc(r.v)}">${valHtml}</span></div>`;
      }).join('');
    }
  }
  function openSongInfo(song) {
    if (!song) return;
    closeNpMoreMenu();
    const layer = $('#songInfoLayer');
    if (!layer) return;
    fillSongInfo(song);
    layer.classList.add('open');
    layer.setAttribute('aria-hidden', 'false');
    const npBtn = $('#npInfo');
    if (npBtn) npBtn.setAttribute('aria-pressed', 'true');
    const closeBtn = $('#siClose');
    if (closeBtn) setTimeout(() => { try { closeBtn.focus({ preventScroll: true }); } catch { /* ignore */ } }, 60);
  }
  function closeSongInfo() {
    const layer = $('#songInfoLayer');
    if (!layer || !layer.classList.contains('open')) return;
    layer.classList.remove('open');
    layer.setAttribute('aria-hidden', 'true');
    songInfoSong = null;
    const npBtn = $('#npInfo');
    if (npBtn) npBtn.setAttribute('aria-pressed', 'false');
  }
  function copySongInfo() {
    const s = songInfoSong || state.current;
    if (!s) return;
    const d = songInfoData(s);
    const lines = [`${s.title || '未知歌曲'} - ${s.artist || '未知歌手'}`];
    const skipCopy = new Set(['歌曲编号', '文件位置', '曲库标识', '收录时间', '信息更新']);
    for (const r of d.rows) if (!skipCopy.has(r.k)) lines.push(`${r.k}：${r.v}`);
    const text = lines.join('\n');
    const done = () => toast('歌曲信息已复制', 'ok', null, 1800);
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done).catch(() => {
          const ta = document.createElement('textarea');
          ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
          document.body.appendChild(ta); ta.select();
          try { document.execCommand('copy'); done(); } catch { /* ignore */ }
          ta.remove();
        });
      }
    } catch { /* ignore */ }
  }
  /* v5.92：分享歌曲（歌词页「更多 → 分享」） */
  let shareSong = null;
  function shareLinkFor(song) {
    const s = song || {};
    const usable = (u) => /^https?:\/\//i.test(String(u || '').trim()) ? String(u).trim() : '';
    const direct = usable(s.url);
    if (direct) return direct;
    const extra = s.extra || {};
    const mm = s.matchMeta || {};
    const p = String(s.platform || '').toLowerCase();
    const id = s.id != null ? String(s.id).trim() : '';
    if (p === 'netease' && id) return `https://music.163.com/#/song?id=${encodeURIComponent(id)}`;
    if (p === 'qq' && (extra.songmid || s.songmid || id)) return `https://y.qq.com/n/ryqq/songDetail/${encodeURIComponent(extra.songmid || s.songmid || id)}`;
    if (p === 'kugou' && (s.hash || extra.hash || id)) return `https://www.kugou.com/song/#hash=${encodeURIComponent(s.hash || extra.hash || id)}`;
    const localMatch = mm.platform ? String(mm.platform).toLowerCase() : '';
    if (mm && mm.id && localMatch === 'netease') return `https://music.163.com/#/song?id=${encodeURIComponent(String(mm.id))}`;
    if (mm && mm.id && localMatch === 'qq') return `https://y.qq.com/n/ryqq/songDetail/${encodeURIComponent(String(mm.songmid || mm.id))}`;
    if (mm && mm.id && localMatch === 'kugou') return `https://www.kugou.com/song/#hash=${encodeURIComponent(String(mm.hash || mm.id))}`;
    return '';
  }
  function shareTextFor(song) {
    const s = song || {};
    const title = String(s.title || '未知歌曲').trim() || '未知歌曲';
    const artist = String(s.artist || '未知歌手').trim() || '未知歌手';
    const link = shareLinkFor(s);
    return `我在听《${title}》—— ${artist}${link ? '\n' + link : ''}\n来自 Fairy Music`;
  }
  function copyShareText(text, okText) {
    const done = () => toast(okText || '已复制', 'ok', null, 1800);
    const fallback = () => {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        if (ok) done(); else toast('复制失败，请手动选择文案复制', 'warn', null, 2400);
      } catch { toast('复制失败，请手动选择文案复制', 'warn', null, 2400); }
    };
    try {
      if (api && typeof api.copyText === 'function') {
        api.copyText(text).then(done).catch(fallback);
        return;
      }
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done).catch(fallback);
      else fallback();
    } catch { fallback(); }
  }
  function fillShare(song) {
    shareSong = song || null;
    const s = shareSong || {};
    const cover = $('#shCover');
    if (cover) {
      const src = U.coverSrc(s);
      if (src) { cover.src = src; cover.style.visibility = ''; } else { cover.removeAttribute('src'); cover.style.visibility = 'hidden'; }
    }
    const t = $('#shTitle');
    if (t) t.textContent = s.title || '未知歌曲';
    const a = $('#shArtist');
    if (a) a.textContent = s.artist || '未知歌手';
    const k = $('#shKicker');
    if (k) k.innerHTML = `${icon('share')}<span>分享歌曲</span>`;
    const preview = $('#shPreview');
    if (preview) preview.textContent = shareTextFor(s);
    const link = shareLinkFor(s);
    const cl = $('#shCopyLink');
    if (cl) cl.hidden = !link;
    const op = $('#shOpen');
    if (op) op.hidden = !link;
  }
  function openShare(song) {
    closeNpMoreMenu();
    const s = song || state.current;
    if (!s) { toast('当前没有正在播放的歌曲', 'info', null, 2200); return; }
    const layer = $('#shareLayer');
    if (!layer) return;
    fillShare(s);
    layer.classList.add('open');
    layer.setAttribute('aria-hidden', 'false');
    const dialog = $('#shDialog');
    if (dialog) setTimeout(() => { try { dialog.focus({ preventScroll: true }); } catch { /* ignore */ } }, 60);
  }
  function closeShare() {
    const layer = $('#shareLayer');
    if (!layer || !layer.classList.contains('open')) return;
    layer.classList.remove('open');
    layer.setAttribute('aria-hidden', 'true');
    shareSong = null;
    if (state.npOpen) wakeNpChrome();
  }

  /* ------------------------------------------------------------------ v5.36：平台歌曲评论 */
  const cmtState = { song: null, tab: 'hot', page: 1, data: null, loading: false, error: '', lastKey: '' };
  const CMT_PAGE_SIZE = 20;
  function fmtCmtTime(ts) {
    const t = Number(ts) || 0;
    if (!t) return '';
    const d = new Date(t < 1e12 ? t * 1000 : t);
    const now = Date.now();
    const diff = Math.max(0, now - d.getTime());
    if (diff < 60000) return '刚刚';
    if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`;
    if (diff < 86400000 && d.getDate() === new Date().getDate()) return `${Math.floor(diff / 3600000)} 小时前`;
    const y = d.getFullYear();
    const md = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return y === new Date().getFullYear() ? md : `${y}-${md}`;
  }
  function cmtNumText(n) {
    const v = Number(n) || 0;
    if (v >= 10000) return `${(v / 10000).toFixed(v >= 100000 ? 0 : 1)}万`;
    return String(v);
  }
  function cmtItemHTML(c) {
    const av = c.avatar ? `<img class="cmt-av" src="${U.esc(c.avatar)}" alt="" loading="lazy" decoding="async" data-fallback="1">` : `<span class="cmt-av cmt-av-ph">${U.esc(String(c.user || '?').slice(0, 1))}</span>`;
    const reply = c.reply && c.reply.content ? `<div class="cmt-reply"><b>${U.esc(c.reply.user || '')}：</b>${U.esc(c.reply.content)}</div>` : '';
    const liked = c.liked ? ' is-liked' : '';
    return `<div class="cmt-item${liked}">
      ${av}
      <div class="cmt-main">
        <div class="cmt-user">${U.esc(c.user || '用户')}<span class="cmt-time">${U.esc(fmtCmtTime(c.time))}</span></div>
        <div class="cmt-text">${U.esc(c.content || '')}</div>
        ${reply}
      </div>
      <div class="cmt-like" title="点赞数"><span class="cmt-like-ic">${icon('heart')}</span><span>${cmtNumText(c.likes)}</span></div>
    </div>`;
  }
  function cmtListForTab() {
    const d = cmtState.data || {};
    if (cmtState.tab === 'hot') return Array.isArray(d.hot) && d.hot.length ? d.hot : (Array.isArray(d.list) ? d.list : []);
    return Array.isArray(d.list) ? d.list : [];
  }
  function renderComments() {
    const layer = $('#cmtLayer');
    if (!layer) return;
    const body = $('#cmtBody');
    const countEl = $('#cmtCount');
    const moreBtn = $('#cmtMore');
    $$('.cmt-tab', layer).forEach((b) => b.classList.toggle('active', b.dataset.tab === cmtState.tab));
    const d = cmtState.data;
    if (countEl) countEl.textContent = d && d.total ? `${cmtNumText(d.total)} 条评论` : '';
    if (cmtState.loading && !d) {
      body.innerHTML = `<div class="cmt-state"><span class="cmt-spin"></span>正在读取评论…</div>`;
      if (moreBtn) moreBtn.hidden = true;
      return;
    }
    if (cmtState.error && !d) {
      body.innerHTML = `<div class="cmt-state cmt-err">${U.esc(cmtState.error)}</div>`;
      if (moreBtn) moreBtn.hidden = true;
      return;
    }
    if (d && d.supported === false) {
      body.innerHTML = `<div class="cmt-state">${U.esc(d.reason || '这个平台暂时读不到评论')}</div>`;
      if (moreBtn) moreBtn.hidden = true;
      return;
    }
    const list = cmtListForTab();
    if (!list.length) {
      body.innerHTML = `<div class="cmt-state">${cmtState.loading ? '正在加载…' : '还没有评论，来听首歌吧'}</div>`;
      if (moreBtn) moreBtn.hidden = true;
      return;
    }
    body.innerHTML = list.map(cmtItemHTML).join('');
    if (moreBtn) {
      const canMore = cmtState.tab === 'all' && d && d.more;
      moreBtn.hidden = !canMore;
      moreBtn.disabled = !!cmtState.loading;
      moreBtn.textContent = cmtState.loading ? '加载中…' : '加载更多评论';
    }
  }
  function fillCommentsHeader(song) {
    const cover = $('#cmtCover');
    if (cover) cover.src = U.coverSrc(song);
    const t = $('#cmtTitle');
    if (t) t.textContent = song.title || '未知歌曲';
    const sub = $('#cmtSub');
    if (sub) sub.textContent = `${song.artist || '未知歌手'}${song.platform ? ' · ' + U.platformName(song.platform) : ''}`;
  }
  async function loadComments(append, force) {
    const song = cmtState.song;
    if (!song) return;
    if (cmtState.loading) return;
    const page = append ? cmtState.page + 1 : 1;
    if (!append && cmtState.data && !force && cmtState.loadedKey === `${song.uid}|${song.platform}`) {
      renderComments();
      return;
    }
    cmtState.loading = true;
    cmtState.error = '';
    if (!append) { cmtState.data = null; cmtState.page = 1; }
    renderComments();
    try {
      const r = await api.getComments(song.platform, song, { page, limit: CMT_PAGE_SIZE });
      if (!cmtState.song || cmtState.song.uid !== song.uid) return;
      if (!r || !r.ok) {
        const msg = (r && r.error && r.error.message) || '读取评论失败，请稍后再试';
        if (append) toast(msg, 'warn', null, 2200);
        else cmtState.error = msg;
        return;
      }
      const prev = append && cmtState.data ? cmtState.data : null;
      cmtState.data = {
        supported: r.supported !== false,
        reason: r.reason || '',
        hot: page === 1 ? (r.hot || []) : (prev ? prev.hot : []),
        list: append && prev ? (prev.list || []).concat(r.list || []) : (r.list || []),
        total: Number(r.total) || (prev ? prev.total : 0) || 0,
        more: !!r.more,
        source: r.source || '',
      };
      cmtState.page = page;
      cmtState.loadedKey = `${song.uid}|${song.platform}`;
      // 热门评论没有内容时自动切到全部
      if (page === 1 && cmtState.tab === 'hot' && !(cmtState.data.hot && cmtState.data.hot.length)) cmtState.tab = 'all';
    } catch (err) {
      if (!append) cmtState.error = '读取评论失败，请稍后再试';
    } finally {
      cmtState.loading = false;
      if (cmtState.song && cmtState.song.uid === song.uid) renderComments();
    }
  }
  function openComments(song) {
    if (!song) return;
    if (song.local) { toast('本地歌曲没有平台评论', 'info', null, 2000); return; }
    const pf = song.platform || '';
    if (!pf || !U.PLATFORMS[pf]) { toast('这首歌没有可查询评论的平台', 'info', null, 2000); return; }
    closeNpMoreMenu();
    const layer = $('#cmtLayer');
    if (!layer) return;
    cmtState.song = song;
    cmtState.tab = 'hot';
    cmtState.page = 1;
    cmtState.data = null;
    cmtState.error = '';
    cmtState.loadedKey = '';
    fillCommentsHeader(song);
    layer.classList.add('open');
    layer.setAttribute('aria-hidden', 'false');
    const nb = $('#npComments');
    if (nb) nb.setAttribute('aria-pressed', 'true');
    loadComments(false, true);
  }
  function closeComments() {
    const layer = $('#cmtLayer');
    if (!layer || !layer.classList.contains('open')) return;
    layer.classList.remove('open');
    layer.setAttribute('aria-hidden', 'true');
    cmtState.song = null;
    cmtState.data = null;
    const nb = $('#npComments');
    if (nb) nb.setAttribute('aria-pressed', 'false');
  }
  function setCmtTab(tab) {
    const next = tab === 'all' ? 'all' : 'hot';
    if (cmtState.tab === next) return;
    cmtState.tab = next;
    const body = $('#cmtBody');
    if (body) body.scrollTop = 0;
    renderComments();
  }

  function openDownloadPicker(song) {
    if (!song) return;
    if (song.local) {
      toast('这首歌已经在本地了', 'info', null, 1800);
      return;
    }
    const entry = state.libraryMap[song.uid];
    if (entry) {
      toast('这首歌已经下载过了', 'info', { text: '播放', fn: () => playDownloaded(song.uid) }, 2400);
      return;
    }
    const t = findTaskFor(song.uid);
    if (t) {
      toast(`《${song.title}》${t.status === 'paused' ? '已暂停' : '正在下载'}，可在「下载管理」查看进度`, 'info', { text: '查看', fn: () => routeTo('downloads') }, 2600);
      return;
    }
    const layer = $('#dlPickLayer');
    if (!layer) {
      submitDownload(song, {});
      return;
    }
    const platform = song.platform || 'netease';
    const tiers = dlpTierList(platform);
    const tier = dlpDefaultTier(platform);
    const formats = dlpPlatformFormats(platform);
    const row = dlpTierFormats(platform, tier);
    const format = row[0] || formats[0] || '';
    state.dlPick = { song, platform, tier, format, tiers, formats };
    renderDownloadPicker();
    layer.classList.add('open');
    layer.setAttribute('aria-hidden', 'false');
    const confirm = $('#dlpConfirm');
    if (confirm) setTimeout(() => { try { confirm.focus({ preventScroll: true }); } catch { /* ignore */ } }, 60);
  }

  function closeDownloadPicker() {
    const layer = $('#dlPickLayer');
    if (!layer || !layer.classList.contains('open')) return;
    layer.classList.remove('open');
    layer.setAttribute('aria-hidden', 'true');
    state.dlPick = null;
  }

  function renderDownloadPicker() {
    const d = state.dlPick;
    if (!d) return;
    const song = d.song;
    const p = d.platform;
    const info = U.PLATFORMS[p] || { color: '#888', name: p };
    const cover = $('#dlpCover');
    if (cover) {
      const src = U.coverSrc(song);
      if (src) { cover.src = src; cover.style.display = ''; } else { cover.removeAttribute('src'); cover.style.display = 'none'; }
    }
    const tt = $('#dlpTitle'); if (tt) tt.textContent = song.title || '未知歌曲';
    const ar = $('#dlpArtist'); if (ar) ar.textContent = [song.artist || '未知歌手', song.album || '', info.name].filter(Boolean).join(' · ');
    const hint = $('#dlpTierHint'); if (hint) hint.textContent = dlpVipNote(p);
    // 音质（高 → 低）
    const tiersBox = $('#dlpTiers');
    if (tiersBox) {
      tiersBox.innerHTML = d.tiers.slice().reverse().map((t) => {
        const on = t.id === d.tier;
        const fmts = dlpTierFormats(p, t.id).map(dlpFmtLabel).join(' / ');
        const badge = t.badge ? `<span class="dlp-badge${/SVIP/i.test(t.badge) ? ' is-svip' : ''}">${U.esc(t.badge)}</span>` : '';
        return `<button class="dlp-tier${on ? ' is-on' : ''}" type="button" role="radio" aria-checked="${on}" data-dlp-tier="${U.esc(t.id)}">
          <span class="dlp-radio" aria-hidden="true"></span>
          <span class="dlp-tier-main"><b>${U.esc(t.name)}</b><small>${U.esc(t.sub || '')}${fmts ? ` · ${U.esc(fmts)}` : ''}</small></span>
          ${badge}
        </button>`;
      }).join('');
    }
    // 格式（该平台支持的全部格式；与所选音质不匹配的置灰不可点）
    const fmtBox = $('#dlpFormats');
    if (fmtBox) {
      fmtBox.innerHTML = d.formats.map((f) => {
        const ok = dlpIsCompat(p, d.tier, f);
        const on = ok && f === d.format;
        const lossless = dlpIsLossless(f);
        const tierName = (d.tiers.find((x) => x.id === d.tier) || {}).name || '';
        const tip = ok ? `${dlpFmtLabel(f)} · 与「${tierName}」匹配` : `${dlpFmtLabel(f)} 与「${tierName}」不匹配，不可选择`;
        return `<button class="dlp-fmt${on ? ' is-on' : ''}${ok ? '' : ' is-off'}${lossless ? ' is-lossless' : ''}" type="button" role="radio" aria-checked="${on}" aria-disabled="${!ok}" ${ok ? '' : 'disabled'} data-dlp-fmt="${U.esc(f)}" title="${U.esc(tip)}">
          <b>${U.esc(dlpFmtLabel(f))}</b><small>${ok ? (lossless ? '无损' : '有损') : '不匹配'}</small>
        </button>`;
      }).join('');
    }
    const fn = $('#dlpFmtNote');
    if (fn) {
      const row = dlpTierFormats(p, d.tier);
      const defaultFmt = row[0] || '';
      const tier = d.tiers.find((x) => x.id === d.tier) || {};
      fn.textContent = row.length
        ? `「${tier.name || ''}」原生格式为 ${dlpFmtLabel(defaultFmt)}${row.length > 1 ? `，也可选 ${row.slice(1).map(dlpFmtLabel).join(' / ')}` : ''}；其余格式与所选音质不匹配，已置灰。`
        : '该档位暂无格式补丁数据，按平台实际返回的封装保存。';
    }
    const sum = $('#dlpSummary');
    if (sum) {
      const tier = d.tiers.find((x) => x.id === d.tier) || {};
      const ok = !!(d.tier && d.format && dlpIsCompat(p, d.tier, d.format));
      sum.innerHTML = ok
        ? `即将下载：<b>${U.esc(tier.name || d.tier)}</b>（${U.esc(tier.sub || '')}）· <b>${U.esc(dlpFmtLabel(d.format))}</b>`
        : '<b class="is-bad">当前音质与格式不匹配，无法下载</b>';
      sum.classList.toggle('is-bad', !ok);
    }
    const btn = $('#dlpConfirm');
    if (btn) btn.disabled = !(d.tier && d.format && dlpIsCompat(p, d.tier, d.format));
  }

  function pickDownloadTier(tierId) {
    const d = state.dlPick;
    if (!d || !d.tiers.some((t) => t.id === tierId)) return;
    d.tier = tierId;
    const row = dlpTierFormats(d.platform, tierId);
    // 当前格式仍匹配就保留，否则回落到该档位原生格式
    if (!dlpIsCompat(d.platform, tierId, d.format)) d.format = row[0] || d.formats.find((f) => dlpIsCompat(d.platform, tierId, f)) || '';
    if (!d.format || !dlpIsCompat(d.platform, tierId, d.format)) d.format = d.formats.find((f) => dlpIsCompat(d.platform, tierId, f)) || '';
    renderDownloadPicker();
  }

  function pickDownloadFormat(fmt) {
    const d = state.dlPick;
    if (!d || !d.formats.includes(fmt)) return;
    if (!dlpIsCompat(d.platform, d.tier, fmt)) {
      const tierName = (d.tiers.find((x) => x.id === d.tier) || {}).name || '';
      toast(`${dlpFmtLabel(fmt)} 与「${tierName}」不匹配，无法下载`, 'warn', null, 2000);
      return;
    }
    d.format = fmt;
    renderDownloadPicker();
  }

  function submitDownload(song, opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    return api.downloads.add(cleanSong(song), o).then((r) => {
      if (!r.ok) {
        toast((r.error && r.error.message) || '添加下载失败', 'err');
        return false;
      }
      if (r.existed) toast('这首歌已经在下载列表中了', 'info', null, 2000);
      else {
        const qn = o.quality ? ` · ${U.qualityName(song.platform || 'netease', o.quality)}` : '';
        const fn = o.format ? ` · ${dlpFmtLabel(o.format)}` : '';
        toast(`已开始下载《${song.title}》${qn}${fn}`, 'ok', { text: '查看', fn: () => routeTo('downloads') }, 2600);
      }
      return true;
    }).catch(() => { toast('添加下载失败', 'err'); return false; });
  }

  async function confirmDownloadPicker() {
    const d = state.dlPick;
    if (!d) return;
    if (!dlpIsCompat(d.platform, d.tier, d.format)) {
      const tierName = (d.tiers.find((x) => x.id === d.tier) || {}).name || '';
      toast(`${dlpFmtLabel(d.format)} 与「${tierName}」不匹配，不能下载`, 'warn', null, 2200);
      return;
    }
    const song = d.song;
    const opts = { quality: d.tier, format: d.format };
    closeDownloadPicker();
    await submitDownload(song, opts);
  }

  function handleDownloadClick(song) {
    openDownloadPicker(song);
  }

  function dlStatusText(t) {
    const pct = t.status === 'done' ? 100 : t.total > 0 ? Math.min(100, Math.round((t.received / t.total) * 100)) : 0;
    // v5.32：显示用户所选的音质档位与格式
    const songPlat = (t.song && t.song.platform) || 'netease';
    const wantBits = [];
    if (t.requestedTier && t.requestedTier !== 'local') wantBits.push(U.qualityName(songPlat, t.requestedTier));
    if (t.requestedFormat) wantBits.push(dlpFmtLabel(t.requestedFormat));
    const want = wantBits.join(' · ');
    if (t.status === 'queued') return `排队中…${want ? ` · ${want}` : ''}`;
    if (t.status === 'downloading') return `${pct}% · ${U.fmtBytes(t.received)}${t.total ? ` / ${U.fmtBytes(t.total)}` : ''}${t.speed ? ` · ${U.fmtSpeed(t.speed)}` : ''}${want ? ` · ${want}` : ''}`;
    if (t.status === 'paused') return `已暂停 · ${pct}%${t.received ? ` · ${U.fmtBytes(t.received)}` : ''}${want ? ` · ${want}` : ''}`;
    if (t.status === 'done') {
      const bits = [`已完成 · ${U.fmtBytes(t.total || t.received)}`];
      if (t.quality) bits.push(t.quality);
      else if (t.qualityDetail) bits.push(t.qualityDetail);
      if (t.formatNote) bits.push(t.formatNote);
      return bits.join(' · ');
    }
    if (t.status === 'error') return `下载失败：${t.error || '未知错误'}`;
    if (t.status === 'cancelled') return '已取消';
    return '';
  }

  function tasksSignature(tasks) {
    return tasks.map((t) => `${t.id}:${t.status}`).join('|');
  }

  function updateNavBadge() {
    const n = state.tasks.filter((t) => t.status === 'downloading' || t.status === 'queued' || t.status === 'paused').length;
    const badge = $('#navDlBadge');
    if (!badge) return;
    if (n <= 0) {
      badge.hidden = true;
      badge.textContent = '';
      return;
    }
    badge.hidden = false;
    badge.textContent = n > 99 ? '99+' : String(n);
  }

  function handleTasksUpdate(tasks) {
    const prevDone = new Set(state.tasks.filter((t) => t.status === 'done').map((t) => t.id));
    state.tasks = Array.isArray(tasks) ? tasks : [];
    let needLibrary = false;
    for (const t of state.tasks) {
      if (t.status === 'done' && !prevDone.has(t.id) && !state.notifiedDone.has(t.id)) {
        state.notifiedDone.add(t.id);
        needLibrary = true;
        toast(`《${(t.song && t.song.title) || '歌曲'}》下载完成`, 'ok', { text: '播放', fn: () => playDownloaded(t.song && t.song.uid) }, 3600);
      }
    }
    for (const id of Array.from(state.notifiedDone)) {
      if (!state.tasks.some((t) => t.id === id)) state.notifiedDone.delete(id);
    }
    updateNavBadge();
    if (state.route === 'downloads') {
      const sig = tasksSignature(state.tasks);
      if (sig !== state.dlSignature) renderDownloads();
      else patchDownloadsLive();
    }
    if (needLibrary) refreshLibrary();
    refreshAllRowStates();
    updateNpDownloadButton();
  }

  function patchDownloadsLive() {
    for (const t of state.tasks) {
      const el = $(`#dlList .dl-item[data-task="${t.id}"]`);
      if (!el) continue;
      const pct = t.status === 'done' ? 100 : t.total > 0 ? Math.min(100, Math.round((t.received / t.total) * 100)) : 0;
      const bar = el.querySelector('.dl-bar-in');
      if (bar) bar.style.width = `${pct}%`;
      const st = el.querySelector('.dl-status');
      if (st) st.textContent = dlStatusText(t);
    }
  }

  function syncDlTabs(tab, activeN, doneN) {
    const tabs = $('#dlTabs');
    if (!tabs) return;
    tabs.dataset.dltab = tab;
    $$('#dlTabs .dl-tab').forEach((b) => {
      const on = b.dataset.dltab === tab;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    const ac = $('#dlActiveCount');
    if (ac) { ac.hidden = activeN === 0; ac.textContent = activeN > 99 ? '99+' : String(activeN); }
    const dc = $('#dlDoneCount');
    if (dc) { dc.hidden = doneN === 0; dc.textContent = doneN > 99 ? '99+' : String(doneN); }
  }

  function renderDownloads() {
    const list = $('#dlList');
    if (!list) return;
    state.dlSignature = tasksSignature(state.tasks);
    const activeTasks = state.tasks.filter((t) => t.status !== 'done');
    const doneTasks = state.tasks.filter((t) => t.status === 'done');
    const doneCount = doneTasks.length;
    const tab = state.dlTab === 'done' || state.dlTab === 'active'
      ? state.dlTab
      : (activeTasks.length || !doneTasks.length ? 'active' : 'done');
    state.dlTab = tab;
    syncDlTabs(tab, activeTasks.length, doneCount);
    $('#dlSub').textContent = state.tasks.length ? `${state.tasks.length} 个任务 · ${activeTasks.length} 个进行中 · ${doneCount} 个已完成` : '还没有下载任务';
    $('#dlClear').disabled = !state.tasks.some((t) => t.status === 'done' || t.status === 'cancelled');
    if (!state.tasks.length) {
      list.innerHTML = emptyState('还没有下载任务', '在搜索结果里点下载按钮。', 'download', '去搜索歌曲');
      return;
    }
    const shown = tab === 'done' ? doneTasks : activeTasks;
    if (!shown.length) {
      list.innerHTML = tab === 'done'
        ? emptyState('还没有已完成的任务', '下载完成的歌曲会出现在这里，可离线播放。', 'headset', '去搜索歌曲')
        : emptyState('没有正在下载的任务', '在搜索结果或歌曲菜单里点下载，任务会出现在这里。', 'download', '去搜索歌曲');
      return;
    }
    list.innerHTML = shown.map(dlItemHTML).join('');
  }

  function dlItemHTML(t) {
    const s = t.song || {};
    const pct = t.status === 'done' ? 100 : t.total > 0 ? Math.min(100, Math.round((t.received / t.total) * 100)) : 0;
    const cls = t.status === 'done' ? ' is-done' : t.status === 'error' ? ' is-error' : t.status === 'paused' ? ' is-paused' : t.status === 'cancelled' ? ' is-cancelled' : '';
    const btns = [];
    if (t.status === 'downloading') {
      btns.push(['task-pause', 'pause', '暂停']);
      btns.push(['task-cancel', 'x', '取消']);
    } else if (t.status === 'queued') {
      btns.push(['task-cancel', 'x', '取消']);
    } else if (t.status === 'paused') {
      btns.push(['task-resume', 'play', '继续']);
      btns.push(['task-cancel', 'x', '取消']);
    } else if (t.status === 'error' || t.status === 'cancelled') {
      btns.push(['task-retry', 'retry', '重试']);
      btns.push(['task-remove', 'trash', '移除']);
    } else if (t.status === 'done') {
      if (state.libraryMap[s.uid]) btns.push(['task-play', 'play', '播放']);
      btns.push(['task-open', 'folder', '打开所在文件夹']);
      btns.push(['task-remove', 'trash', '移除记录']);
    }
    return `<div class="dl-item${cls}" data-task="${t.id}">
      <img class="dl-cover" src="${U.esc(U.coverSrc(s, 128))}" data-fallback="1" alt="" loading="lazy" decoding="async" draggable="false">
      <div class="dl-main">
        <div class="dl-title"><span class="src-pill" style="--c:${U.platformColor(s.platform)}">${U.esc(U.platformShort(s.platform))}</span><span class="dl-title-text">${U.esc(s.title || '未知歌曲')}</span></div>
        <div class="dl-sub">${U.esc(s.artist || '')}${t.quality ? `<span class="dl-q">${U.esc(t.quality)}</span>` : ''}</div>
        <div class="dl-bar"><div class="dl-bar-in" style="width:${pct}%"></div></div>
        <div class="dl-status">${U.esc(dlStatusText(t))}</div>
      </div>
      <div class="dl-side">${btns.map(([act, ic, title]) => `<button class="icon-btn" data-act="${act}" data-id="${t.id}" title="${title}">${icon(ic)}</button>`).join('')}</div>
    </div>`;
  }

  /* ------------------------------------------------------------------ 已下载 / 我的歌 */
  async function refreshLibrary() {
    try {
      const r = await api.library.list();
      if (!r || !r.ok) return;
      state.library = r.library || [];
      rebuildLibraryMap();
      rememberSongs(state.library.map((e) => e.song));
      if (state.route === 'library') renderLibrary();
      if (state.route === 'favorites') renderFavorites();
      refreshAllRowStates();
      updateNpDownloadButton();
      syncPlaylistWithLibrary();
    } catch { /* ignore */ }
  }

  function playDownloaded(uid) {
    const list = state.library.map((e) => e.song);
    const idx = state.library.findIndex((e) => e.uid === uid);
    if (idx < 0) {
      toast('没有找到这首歌的本地文件', 'warn');
      return;
    }
    playSongAt(list, idx);
  }

  function renderLibrary() {
    const box = $('#libList');
    const songs = state.library.map((e) => e.song);
    rememberSongs(songs);
    const totalSize = state.library.reduce((a, e) => a + (e.size || 0), 0);
    $('#libSub').textContent = state.library.length ? `${state.library.length} 首歌曲 · 共 ${U.fmtBytes(totalSize)} · 可离线播放` : '下载完成的歌曲会保存在这里';
    $('#libPlayAll').disabled = !songs.length;
    if (!songs.length) {
      box.innerHTML = emptyState('还没有下载的歌曲', '下载完成后可在这里离线收听。', 'headset', '去搜索歌曲');
      return;
    }
    renderSongRowsChunked(box, songs, { showPill: true, local: true }, 'library');
  }

  /* ------------------------------------------------------------------ v5.38：本地音乐 */
  let localFilterTimer = 0;
  function localHasApi() {
    return !!(fairyPlatform.getDesktopBridge() && fairyPlatform.getDesktopBridge().local) || !!(api && api.local);
  }
  function localApi() {
    return (api && api.local) || (fairyPlatform.getDesktopBridge() && fairyPlatform.getDesktopBridge().local) || null;
  }
  function localFolderMatch(file, folder) {
    return SharedLibrary.matchLocalFolder(file, folder);
  }
  function localFolderName(p) {
    return SharedLibrary.localFolderBasename(p);
  }
  function localFilteredSongs() {
    return SharedLibrary.filterLocalSongs(state.local, localFolderMatch);
  }
  function localCountMissing() {
    return SharedLibrary.countMissingLocalMeta(state.local.songs);
  }
  function rebuildLocalMap() {
    const m = new Map();
    for (const s of state.local.songs || []) if (s && s.uid) m.set(s.uid, s);
    state.local.byUid = m;
  }
  function applyLocalState(data) {
    if (!data || typeof data !== 'object') return;
    const L = state.local;
    if (Array.isArray(data.folders)) L.folders = data.folders;
    if (Array.isArray(data.songs)) {
      L.songs = data.songs;
      rebuildLocalMap();
      rememberSongs(data.songs);
    }
    if (typeof data.scanning === 'boolean') L.scanning = data.scanning;
    if (typeof data.matching === 'boolean') L.matching = data.matching;
    if ('progress' in data) L.progress = data.progress || null;
    L.loaded = true;
  }
  function localUpsertSong(song) {
    if (!song || !song.uid) return;
    const L = state.local;
    const i = (L.songs || []).findIndex((s) => s && s.uid === song.uid);
    if (i >= 0) L.songs[i] = song;
    else {
      L.songs = L.songs || [];
      L.songs.push(song);
    }
    rebuildLocalMap();
    state.songIndex.set(song.uid, song);
    // 列表里的行：更新封面与歌词标识
    try {
      const rows = $$(`.song-row[data-uid="${CSS.escape(String(song.uid))}"]`);
      for (const r of rows) {
        const img = r.querySelector('.row-cover');
        if (img && song.coverFile) setImg(img, U.coverSrc(song));
        for (const tx of r.querySelectorAll('.row-title, .row-artist')) {
          const f = tx.classList.contains('row-title') ? 'title' : 'artist';
          if (song[f]) tx.textContent = song[f];
        }
      }
    } catch { /* ignore */ }
    // v5.38.1：正在播放、播放队列、我的歌、历史听歌里的同一首歌一起换成最新元数据
    reconcileLocalRefs({ lyricChanged: !!(song.hasLyric) });
  }
  /* v5.38.1：把本地曲库里的最新元数据（匹配后的歌名 / 歌手 / 封面 / 歌词标记）同步到所有引用处。
     之前只更新当前曲目与队列里正在播的那一项，导致队列其他歌曲、我喜欢、历史听歌仍显示对调的歌名或占位封面。 */
  function absorbLocalMeta(s) {
    if (!s || !s.uid) return s;
    const n = state.local.byUid && state.local.byUid.get(s.uid);
    if (!n) return s;
    if (n.updatedAt && s.updatedAt && n.updatedAt <= s.updatedAt) return s;
    let changed = false;
    for (const k of ['title', 'artist', 'album', 'albumArtist', 'duration', 'coverFile', 'coverSource', 'hasLyric', 'lyricSource', 'matchSource', 'matchMeta', 'bitrate', 'sampleRate', 'bitDepth', 'channels', 'codec', 'container', 'lossless', 'dsd', 'master', 'year', 'genre', 'trackNo', 'trackOf', 'discNo', 'discOf', 'composer', 'lyricist', 'publisher', 'fromName', 'ext', 'size', 'updatedAt']) {
      if (n[k] !== undefined && n[k] !== s[k]) { changed = true; break; }
    }
    return changed ? { ...s, ...n } : s;
  }
  function reconcileLocalRefs(opts = {}) {
    let curUpdated = false;
    const cur = state.current;
    if (cur) {
      const n = absorbLocalMeta(cur);
      if (n !== cur) { state.current = n; curUpdated = true; }
    }
    let queueUpdated = false;
    if (Array.isArray(state.queue)) {
      for (let i = 0; i < state.queue.length; i++) {
        const n = absorbLocalMeta(state.queue[i]);
        if (n !== state.queue[i]) { state.queue[i] = n; queueUpdated = true; }
      }
    }
    let favUpdated = false;
    if (Array.isArray(state.favorites)) {
      for (let i = 0; i < state.favorites.length; i++) {
        const n = absorbLocalMeta(state.favorites[i]);
        if (n !== state.favorites[i]) { state.favorites[i] = n; favUpdated = true; }
      }
    }
    let histUpdated = false;
    if (Array.isArray(state.history)) {
      for (const e of state.history) {
        if (!e || !e.song) continue;
        const n = absorbLocalMeta(e.song);
        if (n !== e.song) { e.song = n; histUpdated = true; }
      }
    }
    if (queueUpdated) {
      queuePanelDirty = true;
      if (state.queueOpen) renderQueuePanel();
    }
    if (favUpdated && state.route === 'favorites') renderFavorites();
    if (histUpdated && state.route === 'history') renderHistory();
    if (curUpdated) {
      if (state.current && state.current.coverFile) state.paletteUid = ''; // 封面刚补全：让背景色随新封面重新取色
      renderCurrent();
      if (opts.lyricChanged || !state.lyricLines || !state.lyricLines.length) {
        loadLyric(state.current, state.loadSeq);
      }
    }
    return curUpdated;
  }
  function renderLocalProgress() {
    const box = $('#localProgress');
    if (!box) return;
    const L = state.local;
    const p = L.progress;
    const on = !!p && (p.phase === 'walk' || p.phase === 'parse' || p.phase === 'match');
    box.hidden = !on;
    box.classList.toggle('is-on', !!on);
    const scanning = L.scanning || (p && (p.phase === 'walk' || p.phase === 'parse'));
    const matching = L.matching || (p && p.phase === 'match');
    if (on) {
      const total = Number(p.total) || 0;
      const done = Math.min(total || 1e9, Number(p.done) || 0);
      const pct = total > 0 ? Math.max(3, Math.min(100, Math.round((done / total) * 100))) : 12;
      const title = p.phase === 'match' ? '正在匹配封面与歌词' : (p.phase === 'parse' ? '正在读取音频信息' : '正在查找音频文件');
      const detail = total > 0 ? `${done} / ${total}` : '';
      const fill = box.querySelector('.locp-fill');
      if (fill) fill.style.width = pct + '%';
      const t = box.querySelector('.locp-title');
      if (t) t.textContent = title;
      const d = box.querySelector('.locp-detail');
      if (d) d.textContent = detail;
      const c = box.querySelector('.locp-cur');
      if (c) c.textContent = p.current ? String(p.current) : '';
      box.classList.toggle('is-indet', !(total > 0));
    }
    const add = $('#localAddFolder');
    if (add) add.disabled = !!scanning;
    const rescan = $('#localRescan');
    if (rescan) { rescan.disabled = !!scanning || !!matching; rescan.classList.toggle('is-busy', !!scanning); }
    const match = $('#localMatchMissing');
    if (match) { match.disabled = !!scanning || !!matching || localCountMissing() === 0; match.classList.toggle('is-busy', !!matching); }
  }
  function renderLocalFolders() {
    const box = $('#localFolders');
    if (!box) return;
    const L = state.local;
    const folders = Array.isArray(L.folders) ? L.folders : [];
    if (!folders.length) { box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    const counts = new Map();
    for (const f of folders) counts.set(f, 0);
    for (const s of L.songs || []) {
      for (const f of folders) {
        if (localFolderMatch(s.filePath, f)) { counts.set(f, (counts.get(f) || 0) + 1); break; }
      }
    }
    const total = (L.songs || []).length;
    let html = `<button type="button" class="loc-folder${L.folder === 'all' ? ' is-active' : ''}" data-loc-folder="all">${icon('folder')}<span>全部</span><em>${total}</em></button>`;
    for (const f of folders) {
      const active = L.folder === f;
      html += `<button type="button" class="loc-folder${active ? ' is-active' : ''}" data-loc-folder="${U.esc(f)}" title="${U.esc(f)}">${icon('folder')}<span>${U.esc(localFolderName(f))}</span><em>${counts.get(f) || 0}</em><i class="loc-folder-x" data-loc-rm="${U.esc(f)}" role="button" title="移除这个文件夹（不删除文件）">${icon('x')}</i></button>`;
    }
    box.innerHTML = html;
    hydrateIcons(box);
  }
  function localHeadInfo() {
    const L = state.local;
    const total = (L.songs || []).length;
    const folders = (L.folders || []).length;
    const missing = localCountMissing();
    const sub = $('#localSub');
    if (sub) {
      if (!folders) sub.textContent = '添加电脑里的音乐文件夹，直接播放并自动补全封面与歌词';
      else if (L.scanning) sub.textContent = `${total ? `${total} 首歌曲 · ` : ''}正在扫描本地文件夹…`;
      else if (L.matching) sub.textContent = `${total} 首歌曲 · ${folders} 个文件夹 · 正在为 ${missing} 首歌曲匹配封面与歌词…`;
      else sub.textContent = `${total} 首歌曲 · ${folders} 个文件夹${missing ? ` · ${missing} 首待匹配封面或歌词` : ' · 封面与歌词已齐'}`;
    }
    const filtered = localFilteredSongs();
    const playAll = $('#localPlayAll');
    if (playAll) playAll.disabled = !filtered.length;
    const sel = $('#localSelect');
    if (sel) sel.disabled = !filtered.length;
    const match = $('#localMatchMissing');
    if (match) {
      match.disabled = !!L.scanning || !!L.matching || missing === 0;
      match.classList.toggle('is-busy', !!L.matching);
    }
    const rescan = $('#localRescan');
    if (rescan) { rescan.disabled = !!L.scanning || !!L.matching; rescan.classList.toggle('is-busy', !!L.scanning); }
    const add = $('#localAddFolder');
    if (add) add.disabled = !!L.scanning;
  }
  function renderLocal() {
    const box = $('#localList');
    if (!box) return;
    const L = state.local;
    rebuildLocalMap();
    renderLocalFolders();
    localHeadInfo();
    renderLocalProgress();
    const apiReady = !!localApi();
    if (!apiReady) {
      box.innerHTML = `<div class="loc-empty"><div class="loc-empty-ic">${icon('folder')}</div><div class="loc-empty-title">本地音乐模块未就绪</div><div class="loc-empty-desc">请重启 Fairy Music 后再试。</div></div>`;
      return;
    }
    if (!L.loaded && !(L.songs || []).length) {
      box.innerHTML = '<div class="loc-loading"><span class="spin"></span>正在读取本地曲库…</div>';
      return;
    }
    const folders = L.folders || [];
    const total = (L.songs || []).length;
    if (!folders.length) {
      box.innerHTML = `<div class="loc-empty">
        <div class="loc-empty-ic">${icon('folder')}</div>
        <div class="loc-empty-title">还没有添加本地音乐文件夹</div>
        <div class="loc-empty-desc">选择电脑里的音乐文件夹，软件会扫描其中的 MP3 / FLAC / WAV / M4A / AAC / OGG / OPUS 音频。<br>没有封面和歌词的歌曲会自动去网易云、QQ音乐、酷狗匹配补全。</div>
        <div class="loc-empty-acts"><button type="button" class="btn btn-primary" data-act="local-add">${icon('plus')}选择音乐文件夹</button></div>
      </div>`;
      hydrateIcons(box);
      return;
    }
    const songs = localFilteredSongs();
    if (!songs.length) {
      if (total === 0 && L.scanning) {
        box.innerHTML = `<div class="loc-empty loc-empty-scan"><div class="loc-empty-ic"><span class="spin"></span></div><div class="loc-empty-title">正在扫描本地音乐…</div><div class="loc-empty-desc">第一次扫描需要读取每个音频文件的标签与内嵌封面，请稍候。</div></div>`;
      } else if (total === 0) {
        box.innerHTML = `<div class="loc-empty"><div class="loc-empty-ic">${icon('note')}</div><div class="loc-empty-title">这些文件夹里没有找到音频文件</div><div class="loc-empty-desc">支持 MP3 / FLAC / WAV / M4A / AAC / OGG / OPUS，可以换个文件夹或重新扫描。</div><div class="loc-empty-acts"><button type="button" class="btn" data-act="local-add">${icon('plus')}添加文件夹</button><button type="button" class="btn" data-act="local-rescan">${icon('retry')}重新扫描</button></div></div>`;
      } else {
        box.innerHTML = `<div class="loc-empty"><div class="loc-empty-ic">${icon('search')}</div><div class="loc-empty-title">没有找到符合条件的本地歌曲</div><div class="loc-empty-desc">试试清空搜索关键词或切换到「全部」文件夹。</div></div>`;
      }
      hydrateIcons(box);
      return;
    }
    renderSongRowsChunked(box, songs, { showPill: true, local: true, localMusic: true }, 'local');
  }
  async function refreshLocal() {
    const LA = localApi();
    if (!LA) return;
    try {
      const r = await LA.list();
      if (r && r.ok) {
        applyLocalState(r);
        // v5.38.1：扫描 / 匹配结束后统一对齐当前曲目、队列、收藏与历史里的本地歌曲信息
        reconcileLocalRefs();
      }
    } catch { /* ignore */ }
    if (state.route === 'local') renderLocal();
  }
  async function localPickFolders() {
    const LA = localApi();
    if (!LA) return;
    try {
      const r = await LA.pickFolders();
      if (!r || !r.ok) { toast('无法打开文件夹选择窗口', 'err'); return; }
      applyLocalState(r);
      if (r.canceled) return;
      if (state.route === 'local') renderLocal();
      toast('已添加文件夹，正在扫描本地音乐…', 'ok', null, 2200);
    } catch { toast('添加文件夹失败', 'err'); }
  }
  async function localRescan() {
    const LA = localApi();
    if (!LA) return;
    try {
      const r = await LA.rescan();
      if (r && r.ok) {
        applyLocalState(r);
        state.local.scanning = true;
        if (state.route === 'local') renderLocal();
        toast('正在重新扫描本地音乐…', 'info', null, 1800);
      }
    } catch { toast('重新扫描失败', 'err'); }
  }
  async function localMatchMissing() {
    const LA = localApi();
    if (!LA) return;
    try {
      const r = await LA.matchMissing();
      if (!r || !r.ok) { toast('启动匹配失败', 'err'); return; }
      if (!r.queued) {
        toast('所有本地歌曲都已有封面和歌词', 'info', null, 2200);
        return;
      }
      state.local.matching = true;
      state.local.progress = { phase: 'match', done: 0, total: r.total || r.queued, current: '' };
      localHeadInfo();
      renderLocalProgress();
      toast(`正在为 ${r.queued} 首歌曲匹配封面与歌词`, 'ok', null, 2200);
    } catch { toast('启动匹配失败', 'err'); }
  }
  async function localMatchOne(uid, force) {
    const LA = localApi();
    if (!LA || !uid) return;
    const song = state.local.byUid.get(uid);
    toast(`正在重新匹配「${(song && song.title) || '歌曲'}」的封面与歌词…`, 'info', null, 1800);
    try {
      const r = await LA.match(uid, !!force);
      if (r && r.ok && r.song) {
        localUpsertSong(r.song);
        const okCover = !!r.song.coverFile;
        const okLyric = !!r.song.hasLyric;
        if (okCover || okLyric) toast(`匹配完成：${[okCover ? '封面' : '', okLyric ? '歌词' : ''].filter(Boolean).join(' + ')}已更新`, 'ok', null, 2200);
        else toast('没有匹配到合适的封面或歌词，可尝试把同名 .lrc / 封面图片放到歌曲旁', 'warn', null, 3200);
        if (state.route === 'local') renderLocal();
      } else {
        toast('没有匹配到合适的封面或歌词', 'warn', null, 2600);
      }
    } catch { toast('匹配失败，请检查网络后重试', 'err'); }
  }
  async function localRemoveSong(uid) {
    const LA = localApi();
    if (!LA || !uid) return;
    try {
      const r = await LA.remove(uid);
      if (r && r.ok) {
        applyLocalState(r);
        if (state.local.folder !== 'all' && state.route === 'local') renderLocal();
        else if (state.route === 'local') renderLocal();
        toast('已从本地音乐移除（磁盘上的源文件仍保留）', 'ok', null, 2400);
      }
    } catch { toast('移除失败', 'err'); }
  }
  async function localRemoveFolder(dir) {
    const LA = localApi();
    if (!LA || !dir) return;
    try {
      const r = await LA.removeFolder(dir);
      if (r && r.ok) {
        applyLocalState(r);
        if (state.local.folder === dir) state.local.folder = 'all';
        state.local.scanning = true;
        if (state.route === 'local') renderLocal();
        toast(`已移除文件夹「${localFolderName(dir)}」，正在刷新曲库…`, 'info', null, 2200);
      }
    } catch { toast('移除文件夹失败', 'err'); }
  }
  let localEventsBound = false;
  function bindLocalEvents() {
    const LA = localApi();
    if (!LA || localEventsBound) return;
    localEventsBound = true;
    const onP = LA.onProgress;
    if (typeof onP === 'function') onP((p) => {
      if (!p || typeof p !== 'object') return;
      const L = state.local;
      const wasScan = L.scanning;
      const wasMatch = L.matching;
      L.progress = p;
      if (p.phase === 'match') { L.matching = true; L.scanning = false; }
      else { L.scanning = true; }
      if (state.route === 'local') {
        localHeadInfo();
        renderLocalProgress();
        if (!wasScan && p.phase === 'walk' && !(L.songs || []).length) renderLocal();
      }
    });
    if (typeof LA.onUpdate === 'function') LA.onUpdate((song) => {
      localUpsertSong(song);
      if (state.route === 'local') localHeadInfo();
    });
    if (typeof LA.onTranscode === 'function') LA.onTranscode((ev) => {
      if (!ev || !state.current) return;
      const ext = (ev.ext || '').toLowerCase();
      if (!state.current.local) return;
      if (ev.phase === 'start') {
        state.lyricView.setMessage(`正在解码 ${ev.label || String(ext).toUpperCase()} 母带格式…`, '首次播放会转码为无损 FLAC 并缓存，请稍候');
        renderLyrics();
      } else if (ev.phase === 'done') {
        if (state.route) renderCurrent();
      }
    });
    if (typeof LA.onDone === 'function') LA.onDone((d) => {
      const L = state.local;
      if (!d || typeof d !== 'object') return;
      if (d.phase === 'match') {
        L.matching = false;
        if (!L.scanning) L.progress = null;
      } else {
        L.scanning = false;
        if (d.ok) {
          L.progress = L.matching ? L.progress : null;
        } else {
          L.progress = null;
          toast(`扫描本地音乐失败：${d.error || '未知错误'}`, 'err', null, 3200);
        }
      }
      if (state.route === 'local') { renderLocalProgress(); localHeadInfo(); }
      // v5.38.1：扫描 / 匹配结束后向主进程重新同步完整曲库（文件夹、歌曲与状态），避免只靠增量更新导致状态漂移
      refreshLocal();
    });
  }

  /* ------------------------------------------------------------------ v5.59.3：我的歌（多列歌单）+ 本地自建歌单 */
  function localPlayObj(id) {
    return (state.localPlaylists || []).find((p) => p && p.id === id) || null;
  }
  function favDetailIsFav() {
    return state.favDetailId === '__favorites__';
  }
  function favDetailIsCustom() {
    return !!(state.favDetailId && state.favDetailId !== '__favorites__');
  }
  function currentFavDetailSongs() {
    if (favDetailIsFav()) return state.favorites || [];
    const pl = localPlayObj(state.favDetailId);
    return pl && Array.isArray(pl.songs) ? pl.songs : [];
  }
  function currentFavDetailName() {
    if (favDetailIsFav()) return '我的歌';
    const pl = localPlayObj(state.favDetailId);
    return pl ? pl.name : '我的歌';
  }
  function firstSongCover(songs) {
    for (const s of songs || []) {
      const c = s && s.cover;
      if (c && typeof c === 'string' && !/placeholder/i.test(c)) return c;
    }
    return '';
  }
  function localPlaylistCards() {
    const favSongs = state.favorites || [];
    const favCover = firstSongCover(favSongs);
    const fav = {
      id: '__favorites__', platform: 'local', local: true, localFav: true,
      name: '我的歌', count: favSongs.length, cover: favCover, songs: favSongs,
    };
    const mine = (state.localPlaylists || []).map((p) => ({
      ...p, platform: 'local', local: true, mine: true,
      count: Array.isArray(p.songs) ? p.songs.length : 0,
      cover: firstSongCover(p.songs),
    }));
    return [fav, ...mine];
  }
  function newLocalPlId() {
    return 'lp_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }
  let localPlSaveChain = Promise.resolve();
  function persistLocalPlaylists() {
    scheduleLibrarySyncSoon();
    const snapshot = JSON.parse(JSON.stringify(state.localPlaylists || []));
    localPlSaveChain = localPlSaveChain.then(async () => {
      try {
        if (!api || !api.db || typeof api.db.localPlaylistsSave !== 'function') return null;
        const r = await api.db.localPlaylistsSave(snapshot);
        if (r && r.ok && Array.isArray(r.localPlaylists)) {
          // 只在不影响当前操作的情况下同步归一化后的数据
          state.localPlaylists = r.localPlaylists;
        }
        return r;
      } catch (e) { return null; }
    });
    return localPlSaveChain;
  }
  async function createLocalPlaylist(name, desc, songsToAdd) {
    const cleanName = String(name == null ? '' : name).replace(/[\r\n]/g, ' ').trim().slice(0, 40);
    if (!cleanName) { toast('请填写歌单名称', 'info', null, 1800); return null; }
    const now = Date.now();
    const pl = { id: newLocalPlId(), name: cleanName, desc: String(desc || '').replace(/[\r\n]/g, ' ').trim().slice(0, 160), songs: [], createdAt: now, updatedAt: now };
    const have = new Set();
    let added = 0;
    for (const s of songsToAdd || []) {
      if (!s || !s.uid || !s.title || have.has(s.uid)) continue;
      have.add(s.uid);
      pl.songs.push({ ...cleanSong(s), addedAt: now });
      added++;
    }
    state.localPlaylists = [...(state.localPlaylists || []), pl];
    await persistLocalPlaylists();
    toast(added ? `已新建「${pl.name}」并加入 ${added} 首歌曲` : `已新建歌单「${pl.name}」`, 'ok', null, 2200);
    if (state.route === 'favorites') renderFavorites();
    return pl;
  }
  async function updateLocalPlaylist(id, patch) {
    const pl = localPlayObj(id);
    if (!pl) return null;
    if (patch.name !== undefined) {
      const name = String(patch.name || '').replace(/[\r\n]/g, ' ').trim().slice(0, 40);
      if (!name) { toast('歌单名称不能为空', 'info', null, 1800); return null; }
      pl.name = name;
    }
    if (patch.desc !== undefined) pl.desc = String(patch.desc || '').replace(/[\r\n]/g, ' ').trim().slice(0, 160);
    pl.updatedAt = Date.now();
    state.localPlaylists = [...state.localPlaylists];
    await persistLocalPlaylists();
    if (state.route === 'favorites') renderFavorites();
    return pl;
  }
  async function deleteLocalPlaylist(id) {
    const pl = localPlayObj(id);
    if (!pl) return;
    state.localPlaylists = (state.localPlaylists || []).filter((p) => p.id !== id);
    if (state.favDetailId === id) state.favDetailId = '';
    if (msActive()) msExit();
    await persistLocalPlaylists();
    toast(`已删除歌单「${pl.name}」`, 'ok', null, 2000);
    if (state.route === 'favorites') renderFavorites();
  }
  async function addSongsToLocalPlaylist(id, songs) {
    const pl = localPlayObj(id);
    if (!pl) return 0;
    const have = new Set((pl.songs || []).map((s) => String(s.uid)));
    const now = Date.now();
    const next = [...(pl.songs || [])];
    let added = 0;
    for (const s of songs || []) {
      if (!s || !s.uid || !s.title || have.has(String(s.uid))) continue;
      have.add(String(s.uid));
      next.push({ ...cleanSong(s), addedAt: now });
      added++;
      if (next.length >= 5000) break;
    }
    if (!added) {
      toast(`所选歌曲都已经在「${pl.name}」里了`, 'info', null, 2000);
      return 0;
    }
    pl.songs = next;
    pl.updatedAt = now;
    state.localPlaylists = [...state.localPlaylists];
    await persistLocalPlaylists();
    toast(`已把 ${added} 首歌加入「${pl.name}」`, 'ok', null, 2200);
    if (state.route === 'favorites' && state.favDetailId === id) renderFavorites();
    return added;
  }
  async function removeSongsFromLocalPlaylist(id, uids) {
    const pl = localPlayObj(id);
    if (!pl) return 0;
    const set = new Set((uids || []).map((u) => String(u)));
    const before = (pl.songs || []).length;
    pl.songs = (pl.songs || []).filter((s) => !set.has(String(s.uid)));
    const removed = before - pl.songs.length;
    if (!removed) return 0;
    pl.updatedAt = Date.now();
    state.localPlaylists = [...state.localPlaylists];
    await persistLocalPlaylists();
    toast(`已从「${pl.name}」移除 ${removed} 首歌`, 'ok', null, 2000);
    if (state.route === 'favorites') renderFavorites();
    return removed;
  }
  function openFavDetail(id) {
    state.favDetailId = id || '__favorites__';
    if (msActive()) msExit();
    const view = $('#view-favorites');
    if (view) view.scrollTop = 0;
    renderFavorites();
  }
  function closeFavDetail() {
    state.favDetailId = '';
    if (msActive()) msExit();
    const view = $('#view-favorites');
    if (view) view.scrollTop = 0;
    renderFavorites();
  }

  /* v5.59.3：通用弹窗（新建 / 重命名歌单、加入歌单、删除确认、命名保存配色） */
  function lpLayerOpen() {
    const layer = $('#lpLayer');
    if (!layer) return null;
    layer.classList.add('open');
    layer.setAttribute('aria-hidden', 'false');
    return layer;
  }
  function closeLpDialog() {
    const layer = $('#lpLayer');
    if (!layer) return;
    layer.classList.remove('open');
    layer.setAttribute('aria-hidden', 'true');
    const body = $('#lpBody');
    if (body) body.innerHTML = '';
  }
  function lpSetHeader(title, iconName) {
    const t = $('#lpTitle');
    if (t) t.textContent = title || '';
    const ic = $('#lpIcon');
    if (ic) ic.innerHTML = icon(iconName || 'plus');
  }
  function openPromptDialog(opts) {
    const body = $('#lpBody');
    if (!body) return;
    lpSetHeader(opts.title || '保存配色', opts.icon || 'palette');
    body.innerHTML = `<div class="lp-form">
      ${opts.desc ? `<p class="tg-lead">${U.esc(opts.desc)}</p>` : ''}
      <label class="lp-field" for="lpTextInput"><span>${U.esc(opts.label || '名称')}</span>
        <input class="lp-input" id="lpTextInput" type="text" maxlength="${Number(opts.maxLength) || 24}" placeholder="${U.esc(opts.placeholder || '')}" autocomplete="off" spellcheck="false" value="${U.esc(opts.value || '')}">
      </label>
      ${opts.note ? `<div class="lp-note">${U.esc(opts.note)}</div>` : ''}
      <div class="lp-actions">
        <button class="btn" id="lpCancel" type="button">取消</button>
        <button class="btn btn-accent" id="lpConfirm" type="button">${U.esc(opts.confirmText || '保存')}</button>
      </div>
    </div>`;
    const inp = $('#lpTextInput');
    const submit = () => {
      const v = String(inp.value || '').trim();
      if (!v) {
        inp.classList.add('is-invalid');
        inp.focus();
        toast(opts.emptyTip || '请先填写内容', 'info', null, 1800);
        return;
      }
      const cb = opts.onSubmit;
      closeLpDialog();
      try { if (cb) cb(v); } catch (e) { console.error(e); }
    };
    const cancel = $('#lpCancel');
    if (cancel) cancel.onclick = closeLpDialog;
    const ok = $('#lpConfirm');
    if (ok) ok.onclick = submit;
    if (inp) {
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
      inp.addEventListener('input', () => inp.classList.remove('is-invalid'));
    }
    lpLayerOpen();
    setTimeout(() => { try { if (inp) { inp.focus(); inp.select(); } } catch { /* ignore */ } }, 60);
  }
  function openConfirmDialog(opts) {
    const body = $('#lpBody');
    if (!body) return;
    lpSetHeader(opts.title || '请确认', opts.icon || 'trash');
    body.innerHTML = `<div class="lp-form">
      <p class="tg-lead">${U.esc(opts.desc || '')}</p>
      <div class="lp-actions">
        <button class="btn" id="lpCancel" type="button">${U.esc(opts.cancelText || '取消')}</button>
        <button class="btn lp-danger" id="lpConfirm" type="button">${U.esc(opts.confirmText || '删除')}</button>
      </div>
    </div>`;
    const cancel = $('#lpCancel');
    if (cancel) cancel.onclick = closeLpDialog;
    const ok = $('#lpConfirm');
    if (ok) ok.onclick = () => { const cb = opts.onConfirm; closeLpDialog(); try { if (cb) cb(); } catch (e) { console.error(e); } };
    lpLayerOpen();
    setTimeout(() => { try { if (ok) ok.focus(); } catch { /* ignore */ } }, 60);
  }
  function openPlaylistEditor(opts = {}) {
    const body = $('#lpBody');
    if (!body) return;
    const editing = !!opts.pl;
    const pl = opts.pl || null;
    const adding = Array.isArray(opts.songsToAdd) ? opts.songsToAdd : null;
    lpSetHeader(editing ? '编辑歌单' : '新建歌单', editing ? 'edit' : 'plus');
    body.innerHTML = `<div class="lp-form">
      <p class="tg-lead">${editing
        ? '修改歌单名称和简介，里面的歌曲不会受影响。'
        : (adding && adding.length ? `新建一个空白歌单，并把所选的 ${adding.length} 首歌一起放进去。` : '给新歌单起个名字，创建后可以在歌曲的「更多」菜单或多选栏里添加歌曲。')}</p>
      <label class="lp-field" for="lpPlName"><span>歌单名称</span>
        <input class="lp-input" id="lpPlName" type="text" maxlength="40" placeholder="例如：深夜循环 / 通勤歌单" autocomplete="off" spellcheck="false" value="${U.esc(pl ? pl.name : '')}">
      </label>
      <label class="lp-field" for="lpPlDesc"><span>简介 <em>可选</em></span>
        <input class="lp-input" id="lpPlDesc" type="text" maxlength="160" placeholder="写一句这个歌单的心情或场景" autocomplete="off" spellcheck="false" value="${U.esc(pl ? (pl.desc || '') : '')}">
      </label>
      <div class="lp-actions">
        <button class="btn" id="lpCancel" type="button">取消</button>
        <button class="btn btn-accent" id="lpConfirm" type="button">${editing ? '保存修改' : '创建歌单'}</button>
      </div>
    </div>`;
    const nameInp = $('#lpPlName');
    const descInp = $('#lpPlDesc');
    const submit = () => {
      const name = String(nameInp.value || '').replace(/[\r\n]/g, ' ').trim();
      if (!name) {
        nameInp.classList.add('is-invalid');
        nameInp.focus();
        toast('请先给歌单起个名字', 'info', null, 1800);
        return;
      }
      const desc = String(descInp.value || '').replace(/[\r\n]/g, ' ').trim();
      closeLpDialog();
      if (editing) updateLocalPlaylist(pl.id, { name, desc });
      else createLocalPlaylist(name, desc, opts.songsToAdd || []);
    };
    const cancel = $('#lpCancel');
    if (cancel) cancel.onclick = closeLpDialog;
    const ok = $('#lpConfirm');
    if (ok) ok.onclick = submit;
    if (nameInp) {
      nameInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
      nameInp.addEventListener('input', () => nameInp.classList.remove('is-invalid'));
    }
    if (descInp) descInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
    lpLayerOpen();
    setTimeout(() => { try { if (nameInp) { nameInp.focus(); nameInp.select(); } } catch { /* ignore */ } }, 60);
  }
  function openAddToPlaylistDialog(songs) {
    const list = (songs || []).filter((s) => s && s.uid && s.title);
    if (!list.length) { toast('请先选择要加入歌单的歌曲', 'info', null, 1800); return; }
    const body = $('#lpBody');
    if (!body) return;
    const pls = state.localPlaylists || [];
    lpSetHeader(list.length === 1 ? '加入歌单' : `加入歌单（${list.length} 首）`, 'list');
    body.innerHTML = `<div class="lp-form">
      <p class="tg-lead">${list.length === 1 ? `把「${U.esc(list[0].title)}」加入哪个歌单？` : `把所选的 ${list.length} 首歌一起加入哪个歌单？`}</p>
      <div class="lp-pick-list">
        <button class="lp-pick lp-pick-new" type="button" data-lp-pick="__new__"><span class="lp-pick-ic">${icon('plus')}</span><span class="lp-pick-tx"><b>新建歌单</b><i>创建一个新歌单并立刻加入所选歌曲</i></span></button>
        ${pls.length ? pls.map((p) => {
          const have = new Set((p.songs || []).map((s) => String(s.uid)));
          const dup = list.filter((s) => have.has(String(s.uid))).length;
          const allDup = dup === list.length;
          return `<button class="lp-pick${allDup ? ' is-dup' : ''}" type="button" data-lp-pick="${U.esc(p.id)}">
            <span class="lp-pick-ic">${icon('list')}</span>
            <span class="lp-pick-tx"><b>${U.esc(p.name)}</b><i>${(p.songs || []).length} 首${dup ? ` · 其中 ${dup} 首已在歌单` : ''}</i></span>
          </button>`;
        }).join('') : `<div class="lp-empty">还没有自建歌单，点上面的「新建歌单」创建一个。</div>`}
      </div>
      <div class="lp-actions"><button class="btn" id="lpCancel" type="button">取消</button></div>
    </div>`;
    body.querySelectorAll('[data-lp-pick]').forEach((b) => {
      b.onclick = () => {
        const id = b.dataset.lpPick;
        closeLpDialog();
        if (id === '__new__') openPlaylistEditor({ songsToAdd: list });
        else addSongsToLocalPlaylist(id, list);
      };
    });
    const cancel = $('#lpCancel');
    if (cancel) cancel.onclick = closeLpDialog;
    lpLayerOpen();
  }

  function renderFavorites() {
    const head = $('#favIndexHead');
    const index = $('#favIndex');
    const detail = $('#favDetail');
    if (!head || !index || !detail) return;
    if (!state.favDetailId) {
      head.hidden = false;
      index.hidden = false;
      detail.hidden = true;
      renderFavoritesIndex();
      return;
    }
    head.hidden = true;
    index.hidden = true;
    detail.hidden = false;
    if (favDetailIsFav()) renderFavoritesDetailFav();
    else renderFavoritesDetailCustom();
  }

  /* v5.63：汇总「我的歌」收藏与自建歌单里的所有歌曲（按 uid 去重），供专辑集合搜索与排序使用 */
  function allFavoriteCollectionSongs() {
    const seen = new Set();
    const out = [];
    const push = (arr) => {
      for (const s of arr || []) {
        if (!s || !s.uid) continue;
        const k = String(s.uid);
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(s);
      }
    };
    push(state.favorites);
    for (const p of state.localPlaylists || []) push(p && p.songs);
    return out;
  }

  function favAlbumList() {
    const kw = String(state.favAlbumKw || '').trim().toLowerCase();
    let albums = aggregateAlbums(allFavoriteCollectionSongs(), state.favAlbumSort);
    if (kw) albums = albums.filter((a) => `${a.name || ''} ${a.artist || ''}`.toLowerCase().includes(kw));
    return albums;
  }

  function openFavAlbum(name) {
    const n = String(name || '').trim();
    if (!n) return;
    const songs = allFavoriteCollectionSongs().filter((s) => String(s.album || '').trim() === n);
    if (!songs.length) { toast('这张专辑里的歌曲已不在收藏中', 'info', null, 2000); return; }
    rememberSongs(songs);
    resetPlaylistView();
    state.playlist = {
      platform: 'local',
      id: `favalbum:${n}`,
      kind: 'album',
      origin: 'favorites',
      name: n,
      cover: firstSongCover(songs),
      desc: '',
      creator: songs[0].artist || '',
      count: songs.length,
      songs: songs.slice(),
      total: songs.length,
      loading: false,
      fetching: false,
      error: '',
      more: false,
      page: 1,
    };
    routeTo('playlist');
  }

  function renderFavoritesIndex() {
    const box = $('#favIndex');
    if (!box) return;
    const cards = localPlaylistCards();
    const view = state.favView === 'list' ? 'list' : state.favView === 'albums' ? 'albums' : 'grid';
    const customCount = (state.localPlaylists || []).length;
    const favCount = (state.favorites || []).length;
    $$('#favViewToggle button').forEach((b) => {
      const on = b.dataset.favview === view;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    const albumTools = $('#favAlbumTools');
    if (albumTools) albumTools.hidden = view !== 'albums';
    if (view === 'albums') {
      const albums = favAlbumList();
      const sub = $('#favIndexSub');
      if (sub) sub.textContent = `${albums.length} 张专辑 · 来自我的歌收藏与自建歌单 · ${albumSortLabel(state.favAlbumSort)}`;
      const sortBtn = $('#favAlbumSortBtn');
      if (sortBtn) {
        const lbl = sortBtn.querySelector('.mal-sort-label');
        if (lbl) lbl.textContent = albumSortLabel(state.favAlbumSort);
        sortBtn.classList.toggle('is-on', (state.favAlbumSort || 'count-desc') !== 'count-desc');
      }
      const inp = $('#favAlbumSearch');
      if (inp && document.activeElement !== inp && inp.value !== (state.favAlbumKw || '')) inp.value = state.favAlbumKw || '';
      const clr = $('#favAlbumSearchClear');
      if (clr) clr.hidden = !(state.favAlbumKw || '');
      box.classList.remove('is-list');
      if (!albums.length) {
        box.innerHTML = state.favAlbumKw && state.favAlbumKw.trim()
          ? emptyState('没有找到相关专辑', `收藏与自建歌单里没有匹配「${state.favAlbumKw.trim()}」的专辑，换个关键词试试。`, 'album')
          : emptyState('还没有可归类的专辑', '收藏几首歌，或把歌曲加入自建歌单后，这里会按专辑自动整理。', 'album', '去搜索歌曲');
        hydrateIcons(box);
        return;
      }
      box.innerHTML = `<div class="pl-grid album-grid">${albums.map((a) => albumCardHTML(a, { act: 'fav-album' })).join('')}</div>`;
      hydrateIcons(box);
      return;
    }
    const sub = $('#favIndexSub');
    if (sub) sub.textContent = `${customCount + 1} 个歌单 · 收藏 ${favCount} 首 · 自建 ${customCount} 个`;
    box.classList.toggle('is-list', view === 'list');
    if (view === 'list') {
      box.innerHTML = `<div class="pl-list">${cards.map((pl) => plRowHTML(pl)).join('')}</div>`;
    } else {
      const createCard = `<button class="pl-card lp-create-card" type="button" data-act="lp-new" title="新建歌单">
        <span class="pl-card-cover lp-create-cover"><span class="lp-create-ic">${icon('plus')}</span></span>
        <span class="pl-card-name">新建歌单</span>
        <span class="pl-card-meta">创建空白歌单，再往里面添歌</span>
      </button>`;
      box.innerHTML = `<div class="pl-grid pl-stack-grid">${cards.map((pl) => plCardHTML(pl)).join('')}${createCard}</div>`;
    }
    hydrateIcons(box);
  }

  function setFavHeroCover(coverSong, fallbackSeed, glyphName) {
    const coverWrap = $('#favCoverWrap');
    const coverImg = $('#favCover');
    const coverGlyph = $('#favCoverGlyph');
    if (!coverWrap || !coverImg || !coverGlyph) return;
    if (coverSong && coverSong.cover) {
      coverWrap.classList.remove('is-ph');
      coverWrap.style.background = '';
      const src = U.imgProxy(coverSong.cover, coverSong.platform);
      coverImg.dataset.fallback = '1';
      if (coverImg.getAttribute('src') !== src) coverImg.src = src;
      coverGlyph.style.display = 'none';
    } else {
      coverWrap.classList.add('is-ph');
      coverWrap.style.background = U.gradientFor(fallbackSeed || 'favorites');
      coverImg.removeAttribute('src');
      coverGlyph.style.display = '';
      coverGlyph.innerHTML = icon(glyphName || 'heart-fill');
    }
  }

  function renderFavoritesDetailFav() {
    const box = $('#favList');
    const songs = state.favorites || [];
    rememberSongs(songs);
    const renameBtn = $('#favRename');
    const delBtn = $('#favDelete');
    if (renameBtn) renameBtn.hidden = true;
    if (delBtn) delBtn.hidden = true;
    const back = $('#favBack');
    if (back) back.hidden = false;
    const durText = totalDurationText(songs);
    const metaEl = $('#favMeta');
    if (metaEl) metaEl.textContent = songs.length ? `${songs.length} 首歌曲${durText ? ' · ' + durText : ''} · 三态心形自动同步` : '还没有收藏歌曲 · 三态心形自动同步';
    const kindEl = $('#favKind');
    if (kindEl) kindEl.innerHTML = '<span class="res-dot" style="background:var(--accent)"></span>软件收藏 · 我的歌';
    const titleEl = $('#favTitle');
    if (titleEl) titleEl.textContent = '我的歌';
    const descEl = $('#favDesc');
    if (descEl) descEl.textContent = '短按心形收藏（黄）· 双击喜欢到平台（红）· 长按两者都有（绿）。';
    $('#favPlayAll').disabled = !songs.length;
    const shuffleBtn = $('#favShufflePlay');
    if (shuffleBtn) shuffleBtn.disabled = !songs.length;
    const selBtn = $('#favSelect');
    if (selBtn) selBtn.disabled = !songs.length;
    setFavHeroCover(songs.find((s) => s && s.cover && typeof s.cover === 'string' && !/placeholder/i.test(s.cover)), 'favorites', 'heart-fill');
    if (!songs.length) {
      box.innerHTML = emptyState('我的歌里还没有歌曲', '短按心形收藏（黄心）· 双击喜欢到平台（红心）· 长按两者都有（绿心）。', 'heart', '去搜索歌曲');
      return;
    }
    const footHtml = `<div class="pl-foot"><span>共 ${songs.length} 首</span>${durText ? `<i></i><span>${U.esc(durText)}</span>` : ''}</div>`;
    renderSongRowsChunked(box, songs, { showPill: true, local: false, dlBadge: true }, 'favorites', footHtml);
  }

  function renderFavoritesDetailCustom() {
    const lp = localPlayObj(state.favDetailId);
    if (!lp) {
      state.favDetailId = '';
      renderFavorites();
      return;
    }
    const box = $('#favList');
    const songs = lp.songs || [];
    rememberSongs(songs);
    const renameBtn = $('#favRename');
    const delBtn = $('#favDelete');
    if (renameBtn) renameBtn.hidden = false;
    if (delBtn) delBtn.hidden = false;
    const back = $('#favBack');
    if (back) back.hidden = false;
    const durText = totalDurationText(songs);
    const kindEl = $('#favKind');
    if (kindEl) kindEl.innerHTML = '<span class="res-dot" style="background:var(--accent)"></span>我的歌单 · 本地自建';
    const titleEl = $('#favTitle');
    if (titleEl) titleEl.textContent = lp.name;
    const metaEl = $('#favMeta');
    if (metaEl) metaEl.textContent = songs.length ? `${songs.length} 首歌曲${durText ? ' · ' + durText : ''} · 本地自建歌单` : '空歌单 · 本地自建';
    const descEl = $('#favDesc');
    if (descEl) descEl.textContent = lp.desc || '在任意歌曲的「更多」菜单里选「加入自建歌单…」，或在「我的歌」里多选后点「加入歌单」。';
    $('#favPlayAll').disabled = !songs.length;
    const shuffleBtn = $('#favShufflePlay');
    if (shuffleBtn) shuffleBtn.disabled = !songs.length;
    const selBtn = $('#favSelect');
    if (selBtn) selBtn.disabled = !songs.length;
    setFavHeroCover(songs.find((s) => s && s.cover && typeof s.cover === 'string' && !/placeholder/i.test(s.cover)), lp.id, 'list');
    if (!songs.length) {
      box.innerHTML = emptyState('这个歌单还是空的', '在任意歌曲的「更多」菜单里选「加入自建歌单…」，或在「我的歌」里多选后点「加入歌单」把歌放进来。', 'list', '去搜索歌曲');
      return;
    }
    const footHtml = `<div class="pl-foot"><span>共 ${songs.length} 首</span>${durText ? `<i></i><span>${U.esc(durText)}</span>` : ''}</div>`;
    renderSongRowsChunked(box, songs, { showPill: true, local: false, dlBadge: true }, 'localpl', footHtml);
  }

  /* ------------------------------------------------------------------ v5.36：历史听歌 */
  function historyEntries() {
    return Array.isArray(state.history) ? state.history.filter((e) => e && e.song && e.song.uid) : [];
  }
  function historySrcKey(src) {
    if (!src || typeof src !== 'object') return 'single|single';
    return `${src.type || 'single'}|${src.id || src.type || 'single'}`;
  }
  function historySources() {
    const map = new Map();
    for (const e of historyEntries()) {
      const key = historySrcKey(e.src);
      const src = e.src || {};
      let it = map.get(key);
      if (!it) {
        it = { key, name: String(src.name || '单曲播放'), type: String(src.type || 'single'), platform: String(src.platform || ''), count: 0 };
        map.set(key, it);
      }
      it.count++;
    }
    return Array.from(map.values()).sort((a, b) => b.count - a.count);
  }
  function historyFilteredEntries() {
    const all = historyEntries();
    const f = state.historyFilter || 'all';
    if (f === 'all') return all;
    return all.filter((e) => historySrcKey(e.src) === f);
  }
  function historyFilteredSongs() {
    return SharedLibrary.mapHistorySongsInLimit(historyFilteredEntries(), state.historyLimit);
  }
  function renderHistory() {
    const box = $('#histList');
    const sub = $('#histSub');
    const all = historyEntries();
    const sources = historySources();
    if (state.historyFilter !== 'all' && !sources.some((s) => s.key === state.historyFilter)) state.historyFilter = 'all';
    const entries = historyFilteredEntries();
    const songs = historyFilteredSongs();
    rememberSongs(songs);
    // 来源筛选分段
    const seg = $('#histSrcSeg');
    if (seg) {
      const cur = state.historyFilter || 'all';
      const items = [{ key: 'all', name: '全部', count: all.length }].concat(sources.slice(0, 12));
      seg.innerHTML = items.map((s) => {
        const on = s.key === cur;
        return `<button type="button" class="${on ? 'active' : ''}" data-key="${U.esc(s.key)}" aria-pressed="${on}" title="${U.esc(s.name)} · ${s.count} 首">${U.esc(s.name)}<span class="hist-src-n">${s.count}</span></button>`;
      }).join('');
      seg.hidden = !all.length;
    }
    const playBtn = $('#histPlayAll');
    if (playBtn) playBtn.disabled = !songs.length;
    const clr = $('#histClear');
    if (clr) clr.disabled = !all.length;
    const more = $('#histMore');
    if (more) more.hidden = entries.length <= songs.length;
    if (sub) {
      const nm = curSourceName(sources, state.historyFilter);
      sub.textContent = all.length ? `${all.length} 条记录 · ${sources.length} 个来源${state.historyFilter !== 'all' ? ` · 当前：${nm}（${entries.length} 条）` : ''}` : '听过的歌曲会按时间记录在这里，可按来源歌单筛选';
    }
    if (!all.length) {
      box.innerHTML = emptyState('还没有听歌历史', '开始播放后，这里会记录你听过的每一首歌。', 'history', '去搜索歌曲');
      return;
    }
    if (!songs.length) {
      box.innerHTML = emptyState('这个来源暂无记录', '换一个来源看看，或选择「全部」。', 'history', '');
      return;
    }
    renderSongRowsChunked(box, songs, { showPill: true, local: false }, 'history-filtered');
  }
  function curSourceName(sources, key) {
    if (!key || key === 'all') return '全部';
    const it = sources.find((s) => s.key === key);
    return it ? it.name : '全部';
  }
  async function historyClearAll() {
    if (!historyEntries().length) return;
    try {
      const r = await api.db.historyClear();
      if (r && r.ok) {
        state.history = [];
        state.historyFilter = 'all';
        if (state.route === 'history') renderHistory();
        toast('已清空历史听歌', 'ok', null, 1800);
      }
    } catch { toast('清空失败，请重试', 'err'); }
  }

  /* ------------------------------------------------------------------ v5.60：听歌统计 */
  let statsTopSongsCache = [];
  function statsPad2(n) { return String(n).padStart(2, '0'); }
  function statsDayKeyOf(d) { return `${d.getFullYear()}-${statsPad2(d.getMonth() + 1)}-${statsPad2(d.getDate())}`; }
  function statsDateFromKey(k) {
    const p = String(k || '').split('-').map(Number);
    return new Date(p[0] || 1970, (p[1] || 1) - 1, p[2] || 1, 12, 0, 0, 0);
  }
  function statsFmtDate(ts) {
    const n = Number(ts) || 0;
    if (!n) return '';
    const d = new Date(n);
    return `${d.getFullYear()}-${statsPad2(d.getMonth() + 1)}-${statsPad2(d.getDate())}`;
  }
  function statsFmtDateTime(ts) {
    const n = Number(ts) || 0;
    if (!n) return '';
    const d = new Date(n);
    return `${d.getMonth() + 1}月${d.getDate()}日 ${statsPad2(d.getHours())}:${statsPad2(d.getMinutes())}`;
  }
  function fmtListenDuration(ms) {
    const sec = Math.max(0, Math.round((Number(ms) || 0) / 1000));
    if (sec < 60) return sec ? `${sec} 秒` : '0 分钟';
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min} 分钟`;
    const h = Math.floor(min / 60);
    const m = min % 60;
    if (h < 100) return m ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
    return `${h.toLocaleString('zh-CN')} 小时`;
  }
  function fmtListenShort(ms) {
    const min = Math.round((Number(ms) || 0) / 60000);
    if (min < 1) return '<1 分钟';
    if (min < 60) return `${min} 分钟`;
    const h = min / 60;
    return h >= 10 ? `${Math.round(h)} 小时` : `${Math.round(h * 10) / 10} 小时`;
  }
  function statsPlatformLabel(p) {
    const k = String(p || '').toLowerCase();
    if (k === 'local') return '本地音乐';
    if (U.PLATFORMS && U.PLATFORMS[k] && U.PLATFORMS[k].name) return U.PLATFORMS[k].name;
    return k ? k.charAt(0).toUpperCase() + k.slice(1) : '未知来源';
  }
  function statsPlatformColor(p) {
    const k = String(p || '').toLowerCase();
    if (k === 'local') return 'var(--accent)';
    try {
      const c = U.platformColor ? U.platformColor(k) : '';
      return c || 'var(--accent)';
    } catch { return 'var(--accent)'; }
  }
  function statsLiveSong(uid) {
    const id = String(uid || '');
    if (!id) return null;
    try {
      if (state.local && state.local.byUid && state.local.byUid.has(id)) return state.local.byUid.get(id);
    } catch { /* ignore */ }
    if (state.songIndex && state.songIndex.has(id)) return state.songIndex.get(id);
    const fav = (state.favorites || []).find((s) => s && s.uid === id);
    if (fav) return fav;
    const he = (state.history || []).find((e) => e && e.uid === id && e.song);
    return he ? he.song : null;
  }
  function statsPlayableSong(it) {
    const live = statsLiveSong(it && it.uid);
    if (live) {
      return {
        ...live,
        title: (it && it.title) || live.title || '未知歌曲',
        artist: (it && it.artist) || live.artist || '',
        album: (it && it.album) || live.album || '',
        cover: live.cover || (it && it.cover) || '',
        duration: Number(live.duration) || Number(it && it.duration) || 0,
      };
    }
    const uid = String((it && it.uid) || '');
    const i = uid.indexOf(':');
    const platform = (it && it.platform) || (i > 0 ? uid.slice(0, i) : '');
    return {
      uid,
      id: i > 0 ? uid.slice(i + 1) : '',
      platform,
      title: (it && it.title) || '未知歌曲',
      artist: (it && it.artist) || '',
      album: (it && it.album) || '',
      cover: (it && it.cover) || '',
      duration: Number(it && it.duration) || 0,
    };
  }
  function statsStreak(daily) {
    if (!daily) return 0;
    const has = (d) => {
      const v = daily[statsDayKeyOf(d)];
      return !!(v && ((Number(v.ms) || 0) > 0 || (Number(v.plays) || 0) > 0));
    };
    const cur = new Date();
    cur.setHours(12, 0, 0, 0);
    if (!has(cur)) cur.setDate(cur.getDate() - 1);
    let n = 0;
    while (n < 3660 && has(cur)) { n++; cur.setDate(cur.getDate() - 1); }
    return n;
  }
  function statsTrendSeries(daily, range) {
    const map = daily && typeof daily === 'object' ? daily : {};
    const today = new Date();
    today.setHours(12, 0, 0, 0);
    if (range === 'all') {
      const keys = Object.keys(map).filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k) && map[k]).sort();
      if (!keys.length) return { series: [], mode: 'day', empty: true };
      const first = statsDateFromKey(keys[0]);
      const last = statsDateFromKey(keys[keys.length - 1]);
      const spanDays = Math.max(1, Math.round((last - first) / 86400000) + 1);
      if (spanDays <= 45) {
        const series = [];
        for (let i = 0; i < spanDays; i++) {
          const d = new Date(first);
          d.setDate(first.getDate() + i);
          const key = statsDayKeyOf(d);
          const v = map[key] || {};
          const wd = '日一二三四五六'[d.getDay()];
          series.push({
            label: `${d.getMonth() + 1}/${d.getDate()}`,
            full: `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 周${wd}`,
            ms: Number(v.ms) || 0,
            plays: Number(v.plays) || 0,
          });
        }
        return { series, mode: 'day', empty: false };
      }
      // 跨度较长时按月份聚合
      const mm = new Map();
      for (const k of keys) {
        const mk = k.slice(0, 7);
        const v = map[k] || {};
        const cur = mm.get(mk) || { ms: 0, plays: 0 };
        cur.ms += Number(v.ms) || 0;
        cur.plays += Number(v.plays) || 0;
        mm.set(mk, cur);
      }
      const mkeys = Array.from(mm.keys()).sort().slice(-24);
      return {
        series: mkeys.map((mk) => {
          const [y, m] = mk.split('-');
          const v = mm.get(mk) || {};
          return { label: `${Number(m)}月`, full: `${y}年${Number(m)}月`, ms: v.ms, plays: v.plays };
        }),
        mode: 'month',
        empty: false,
      };
    }
    const n = range === '7d' ? 7 : 30;
    const series = [];
    for (let i = n - 1; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(today.getDate() - i);
      const key = statsDayKeyOf(d);
      const v = map[key] || {};
      const wd = '日一二三四五六'[d.getDay()];
      series.push({
        label: n === 7 ? `周${wd}` : `${d.getMonth() + 1}/${d.getDate()}`,
        full: `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 周${wd}`,
        ms: Number(v.ms) || 0,
        plays: Number(v.plays) || 0,
      });
    }
    return { series, mode: 'day', empty: false };
  }
  function statsBarsHTML(series) {
    const max = Math.max(1, ...series.map((d) => Number(d.ms) || 0));
    let peak = -1;
    for (let i = 0; i < series.length; i++) if ((Number(series[i].ms) || 0) === max) { peak = i; break; }
    const n = series.length;
    const labelEvery = n <= 8 ? 1 : n <= 16 ? 2 : Math.max(1, Math.ceil(n / 8));
    const showVals = n <= 8;
    return `<div class="st-bars${n > 14 ? ' is-dense' : ''}" style="--cols:${n}">${series.map((d, i) => {
      const ms = Number(d.ms) || 0;
      const plays = Number(d.plays) || 0;
      const pct = ms > 0 ? Math.max(4, Math.round((ms / max) * 100)) : 0;
      const showLab = n <= 12 || i === 0 || i === n - 1 || i % labelEvery === 0;
      const tip = `${d.full} · ${ms ? fmtListenDuration(ms) : '0 分钟'}${plays ? ` · ${plays} 次播放` : ''}`;
      return `<div class="st-bar-col${ms > 0 ? ' has-val' : ''}${i === peak && ms > 0 ? ' is-peak' : ''}" title="${U.esc(tip)}">
        <div class="st-bar-track"><div class="st-bar-fill" style="height:${pct}%">${showVals && ms > 0 ? `<span class="st-bar-val">${U.esc(fmtListenShort(ms))}</span>` : ''}</div></div>
        <div class="st-bar-lab">${showLab ? U.esc(d.label) : ''}</div>
      </div>`;
    }).join('')}</div>`;
  }
  function renderStatsRangeButtons() {
    const seg = $('#statsRange');
    if (!seg) return;
    const cur = ['7d', '30d', 'all'].includes(state.statsRange) ? state.statsRange : '30d';
    seg.querySelectorAll('button[data-range]').forEach((b) => {
      const on = b.dataset.range === cur;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  function renderStats() {
    const box = $('#statsBody');
    if (!box) return;
    renderStatsRangeButtons();
    const st = state.stats && typeof state.stats === 'object' ? state.stats : {};
    const daily = st.daily && typeof st.daily === 'object' ? st.daily : {};
    const songsMap = st.songs && typeof st.songs === 'object' ? st.songs : {};
    const songList = Object.values(songsMap).filter((x) => x && x.uid);
    const totalMs = Math.max(0, Number(st.totalMs) || 0);
    const totalPlays = Math.max(0, Number(st.totalPlays) || 0);
    const completedPlays = Math.max(0, Number(st.completedPlays) || 0);
    const dayKeys = Object.keys(daily).filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k) && daily[k] && ((Number(daily[k].ms) || 0) > 0 || (Number(daily[k].plays) || 0) > 0));
    const activeDays = dayKeys.length;
    const sub = $('#statsSub');
    const resetBtn = $('#statsReset');
    if (resetBtn) resetBtn.disabled = !totalMs && !totalPlays && !songList.length;
    if (!totalMs && !totalPlays && !songList.length) {
      if (sub) sub.textContent = '每一次播放都算数，这里记录你的音乐足迹。';
      box.innerHTML = emptyState('还没有听歌统计', '开始播放歌曲后，软件会自动累计你的聆听时长、常听歌曲、收听时段与平台偏好。', 'chart', '去搜索歌曲');
      return;
    }
    if (sub) {
      const lastTxt = st.lastAt ? ` · 最近记录 ${statsFmtDateTime(st.lastAt)}` : '';
      sub.textContent = `累计 ${totalPlays} 次播放 · ${activeDays || 1} 个听歌日${lastTxt}`;
    }
    // 1. 概览卡片
    const streak = statsStreak(daily);
    const dailyVals = Object.values(daily).map((d) => (d && Number(d.ms)) || 0);
    const bestDayMs = dailyVals.length ? Math.max(...dailyVals) : 0;
    const avgMs = activeDays > 0 ? Math.round(totalMs / activeDays) : totalMs;
    const doneRate = totalPlays > 0 ? Math.round((completedPlays / totalPlays) * 100) : 0;
    const hero = `<div class="st-hero">
      <div class="st-stat is-primary">
        <span class="st-stat-ic">${icon('clock')}</span>
        <div class="st-stat-k">累计聆听时长</div>
        <div class="st-stat-v">${U.esc(fmtListenDuration(totalMs))}</div>
        <div class="st-stat-s">${st.firstAt ? `自 ${statsFmtDate(st.firstAt)} 开始记录` : '播放歌曲后自动累计'}</div>
      </div>
      <div class="st-stat">
        <span class="st-stat-ic">${icon('play')}</span>
        <div class="st-stat-k">累计播放次数</div>
        <div class="st-stat-v">${totalPlays}<small> 次</small></div>
        <div class="st-stat-s">完整听完 ${completedPlays} 次${totalPlays ? ` · 完播率 ${doneRate}%` : ''}</div>
      </div>
      <div class="st-stat">
        <span class="st-stat-ic">${icon('star')}</span>
        <div class="st-stat-k">听歌天数</div>
        <div class="st-stat-v">${activeDays}<small> 天</small></div>
        <div class="st-stat-s">${streak >= 2 ? `已连续听歌 ${streak} 天` : (activeDays ? '保持每天来听一首吧' : '今天开始记录')}</div>
      </div>
      <div class="st-stat">
        <span class="st-stat-ic">${icon('chart')}</span>
        <div class="st-stat-k">日均聆听时长</div>
        <div class="st-stat-v">${U.esc(fmtListenDuration(avgMs))}</div>
        <div class="st-stat-s">${bestDayMs ? `单日最高 ${U.esc(fmtListenShort(bestDayMs))}` : '按有记录的天数计算'} · ${songList.length} 首歌</div>
      </div>
    </div>`;
    // 2. 聆听趋势（分段控制图表窗口）
    const range = ['7d', '30d', 'all'].includes(state.statsRange) ? state.statsRange : '30d';
    const trend = statsTrendSeries(daily, range);
    const rangeLabel = range === '7d' ? '近 7 天' : range === '30d' ? '近 30 天' : '全部记录';
    const chartMs = trend.series.reduce((a, d) => a + (Number(d.ms) || 0), 0);
    const chartPlays = trend.series.reduce((a, d) => a + (Number(d.plays) || 0), 0);
    const trendDesc = range === 'all'
      ? (trend.mode === 'month' ? '按月份汇总的聆听时长（全部记录）' : '全部有记录日期的每日聆听时长')
      : `${rangeLabel}每天的聆听时长`;
    let trendInner;
    if (!trend.series.length) {
      trendInner = `<div class="st-chart-empty">${icon('wave')}<span>这个时间段还没有听歌记录，换个范围或开始播放吧</span></div>`;
    } else {
      const peakItem = trend.series.reduce((a, b) => ((Number(b.ms) || 0) > (Number(a.ms) || 0) ? b : a), trend.series[0]);
      trendInner = `${statsBarsHTML(trend.series)}<div class="st-chart-foot"><span>${rangeLabel}合计 <b>${U.esc(fmtListenDuration(chartMs))}</b> · ${chartPlays} 次播放</span>${peakItem && Number(peakItem.ms) > 0 ? `<span>峰值：${U.esc(peakItem.full)}（${U.esc(fmtListenShort(peakItem.ms))}）</span>` : ''}</div>`;
    }
    const trendCard = `<section class="st-card st-trend">
      <div class="st-card-head">
        <div><h2>聆听趋势</h2><p>${U.esc(trendDesc)}</p></div>
        <div class="st-chart-total"><span>${U.esc(rangeLabel)}</span><b>${U.esc(fmtListenDuration(range === 'all' ? chartMs : chartMs))}</b></div>
      </div>
      ${trendInner}
    </section>`;

    // 3. 平台占比
    const platRaw = st.platforms && typeof st.platforms === 'object' ? st.platforms : {};
    const platItems = Object.entries(platRaw).map(([key, v]) => ({
      key,
      name: statsPlatformLabel(key),
      color: statsPlatformColor(key),
      ms: Math.max(0, Number(v && v.ms) || 0),
      plays: Math.max(0, Number(v && v.plays) || 0),
    })).filter((x) => x.ms > 0 || x.plays > 0);
    platItems.forEach((x) => { x.weight = totalMs > 0 ? x.ms : x.plays; });
    platItems.sort((a, b) => b.weight - a.weight);
    const platSum = platItems.reduce((a, b) => a + b.weight, 0) || 1;
    const platStack = platItems.length
      ? `<div class="st-plat-stack" role="img" aria-label="各平台聆听占比">${platItems.map((x) => `<span style="width:${Math.max(1.5, (x.weight / platSum) * 100).toFixed(2)}%;background:${x.color}" title="${U.esc(x.name)} · ${Math.round((x.weight / platSum) * 100)}%"></span>`).join('')}</div>`
      : '';
    const platRows = platItems.length
      ? platItems.map((x) => {
          const pct = Math.round((x.weight / platSum) * 100);
          return `<div class="st-plat-row" title="${U.esc(x.name)}">
            <span class="st-dot" style="background:${x.color}"></span>
            <span class="st-plat-name">${U.esc(x.name)}</span>
            <span class="st-plat-bar"><i style="width:${Math.max(2, pct)}%;background:${x.color}"></i></span>
            <span class="st-plat-meta">${pct}% · ${x.ms ? U.esc(fmtListenShort(x.ms)) : x.plays + ' 次'}</span>
          </div>`;
        }).join('')
      : `<div class="st-chart-empty">${icon('disc')}<span>还没有平台来源记录</span></div>`;
    const platCard = `<section class="st-card st-plat">
      <div class="st-card-head"><div><h2>平台偏好</h2><p>累计在各平台的聆听占比</p></div></div>
      ${platStack}${platRows}
    </section>`;

    // 4. 听歌时段
    const hoursMs = Array.from({ length: 24 }, (_, i) => Math.max(0, Number((st.hoursMs || [])[i]) || 0));
    const hoursPl = Array.from({ length: 24 }, (_, i) => Math.max(0, Number((st.hoursPlays || [])[i]) || 0));
    const useMs = hoursMs.some((v) => v > 0);
    const hourVals = useMs ? hoursMs : hoursPl;
    let peakHour = -1;
    let peakVal = 0;
    hourVals.forEach((v, i) => { if (v > peakVal) { peakVal = v; peakHour = i; } });
    const hmax = Math.max(1, ...hourVals);
    const hoursHTML = hourVals.map((v, i) => {
      const pct = v > 0 ? Math.max(5, Math.round((v / hmax) * 100)) : 0;
      const tip = `${statsPad2(i)}:00 – ${statsPad2((i + 1) % 24)}:00 · ${v ? (useMs ? fmtListenDuration(v) : v + ' 次播放') : '暂无记录'}`;
      return `<div class="st-hour-col${v > 0 ? ' has-val' : ''}${i === peakHour ? ' is-peak' : ''}" title="${U.esc(tip)}">
        <div class="st-hour-track"><div class="st-hour-fill" style="height:${pct}%"></div></div>
        <div class="st-hour-lab">${i % 3 === 0 ? i : ''}</div>
      </div>`;
    }).join('');
    const hoursCard = `<section class="st-card st-hours-card">
      <div class="st-card-head"><div><h2>听歌时段</h2><p>一天 24 小时里的收听分布</p></div></div>
      ${peakHour >= 0 ? `<div class="st-hours-peak">${icon('clock')}<span>最常在 <b>${statsPad2(peakHour)}:00 – ${statsPad2((peakHour + 1) % 24)}:00</b> 听歌</span></div>` : ''}
      <div class="st-hours">${hoursHTML}</div>
    </section>`;

    // 5. 常听歌曲
    const topSongs = songList.slice().sort((a, b) => ((Number(b.ms) || 0) - (Number(a.ms) || 0)) || ((Number(b.plays) || 0) - (Number(a.plays) || 0))).slice(0, 10);
    statsTopSongsCache = topSongs;
    const topMs = topSongs.length ? Math.max(1, Number(topSongs[0].ms) || Number(topSongs[0].plays) || 1) : 1;
    const topSongsHTML = topSongs.map((it, i) => {
      const live = statsLiveSong(it.uid);
      const src = U.coverSrc(live || it) || '';
      const cover = src
        ? `<img src="${U.esc(src)}" alt="" data-fallback="1" loading="lazy" decoding="async" draggable="false">`
        : icon('note');
      const ms = Number(it.ms) || 0;
      const plays = Number(it.plays) || 0;
      const weight = ms > 0 ? ms : plays;
      const barPct = Math.max(3, Math.round((weight / topMs) * 100));
      return `<button class="st-song" type="button" data-st-song="${i}" title="播放 ${U.esc(it.title || '未知歌曲')}">
        <span class="st-rank${i < 3 ? ' is-top' : ''}">${i + 1}</span>
        <span class="st-cover">${cover}</span>
        <span class="st-song-main">
          <span class="st-song-title">${U.esc(it.title || '未知歌曲')}</span>
          <span class="st-song-sub">${U.esc(it.artist || '未知歌手')}${it.album ? ` · ${U.esc(it.album)}` : ''}</span>
          <span class="st-song-bar"><i style="width:${barPct}%"></i></span>
        </span>
        <span class="st-song-nums"><b>${ms ? U.esc(fmtListenShort(ms)) : plays + ' 次'}</b><small>${plays} 次播放</small></span>
      </button>`;
    }).join('');
    const songsCard = `<section class="st-card st-top-songs">
      <div class="st-card-head">
        <div><h2>常听歌曲</h2><p>按累计聆听时长排序 · 点击任意一首立即播放</p></div>
        ${topSongs.length ? `<button class="btn btn-sm" id="statsPlayTop" type="button" data-icon="play">播放常听</button>` : ''}
      </div>
      <div class="st-song-list">${topSongsHTML || `<div class="st-chart-empty">${icon('note')}<span>还没有单曲记录</span></div>`}</div>
    </section>`;

    // 6. 常听歌手
    const artistMap = new Map();
    for (const it of songList) {
      const name = String(it.artist || '').trim() || '未知歌手';
      const cur = artistMap.get(name) || { name, ms: 0, plays: 0, songs: 0 };
      cur.ms += Number(it.ms) || 0;
      cur.plays += Number(it.plays) || 0;
      cur.songs++;
      artistMap.set(name, cur);
    }
    const topArtists = Array.from(artistMap.values()).sort((a, b) => (b.ms - a.ms) || (b.plays - a.plays)).slice(0, 6);
    const artistMax = topArtists.length ? Math.max(1, topArtists[0].ms || topArtists[0].plays) : 1;
    const artistsHTML = topArtists.map((a, i) => {
      const pct = Math.max(4, Math.round(((a.ms || a.plays) / artistMax) * 100));
      const initial = String(a.name || '?').trim().slice(0, 1).toUpperCase() || '?';
      return `<div class="st-artist" title="${U.esc(a.name)}">
        <span class="st-rank${i < 3 ? ' is-top' : ''}">${i + 1}</span>
        <span class="st-ava">${U.esc(initial)}</span>
        <span class="st-artist-main">
          <span class="st-artist-top"><b>${U.esc(a.name)}</b><small>${a.ms ? U.esc(fmtListenShort(a.ms)) : a.plays + ' 次'}</small></span>
          <span class="st-artist-bar"><i style="width:${pct}%"></i></span>
          <span class="st-artist-sub">${a.plays} 次播放 · ${a.songs} 首歌</span>
        </span>
      </div>`;
    }).join('');
    const artistsCard = `<section class="st-card st-artists">
      <div class="st-card-head"><div><h2>常听歌手</h2><p>陪伴你最久的音乐人</p></div></div>
      <div class="st-artist-list">${artistsHTML || `<div class="st-chart-empty">${icon('user')}<span>还没有歌手记录</span></div>`}</div>
    </section>`;

    box.innerHTML = `${hero}${trendCard}<div class="st-grid">${platCard}${hoursCard}</div><div class="st-grid st-grid-2">${songsCard}${artistsCard}</div>`;
  }
  function openStatsView() {
    renderStats();
    if (!api || !api.db || typeof api.db.statsGet !== 'function') return;
    api.db.statsGet().then((r) => {
      if (r && r.ok && r.stats) {
        state.stats = r.stats;
        if (state.route === 'stats' && !bgState.active) renderStats();
      }
    }).catch(() => {});
  }
  function statsPlayFromCache(index) {
    const it = statsTopSongsCache[index];
    if (!it) return;
    const live = statsLiveSong(it.uid);
    if (it.platform === 'local' && !live) {
      toast('本地歌曲信息尚未载入，请先打开「本地音乐」', 'warn');
      return;
    }
    const list = statsTopSongsCache.filter((x) => x.platform !== 'local' || statsLiveSong(x.uid)).map(statsPlayableSong);
    const uid = String(it.uid);
    const idx = list.findIndex((s) => s.uid === uid);
    if (idx < 0) return;
    rememberSongs(list);
    playSongAt(list, idx, { src: { type: 'stats', id: 'top', name: '听歌统计 · 常听歌曲', platform: '' } });
  }
  function statsResetAll() {
    const st = state.stats || {};
    if (!((Number(st.totalMs) || 0) || (Number(st.totalPlays) || 0) || Object.keys(st.songs || {}).length)) return;
    openConfirmDialog({
      title: '清空听歌统计',
      icon: 'trash',
      desc: '确定清空全部听歌统计吗？累计聆听时长、播放次数、常听歌曲和时段分布都会归零，历史听歌和收藏不会受影响。',
      confirmText: '清空统计',
      onConfirm: async () => {
        try {
          const r = await api.db.statsReset();
          if (r && r.ok) {
            state.stats = r.stats || { version: 1, totalMs: 0, totalPlays: 0, completedPlays: 0, firstAt: 0, lastAt: 0, songs: {}, daily: {}, platforms: {}, hoursMs: [], hoursPlays: [], updatedAt: 0 };
            // 正在播放的歌曲从当前时刻重新累计
            if (statsTracker.uid) {
              statsTracker.pendingMs = 0;
              statsTracker.playCounted = false;
              statsTracker.playSent = false;
              statsTracker.completed = false;
              statsTracker.completedSent = false;
              statsTracker.lastPos = Number(state.currentTime) || 0;
            }
            if (state.route === 'stats') renderStats();
            toast('听歌统计已清空', 'ok', null, 1800);
          }
        } catch { toast('清空失败，请重试', 'err'); }
      },
    });
  }

  async function removeLibrary(uid, deleteFile) {
    try {
      const r = await api.library.remove(uid, !!deleteFile);
      if (!r.ok) {
        toast((r.error && r.error.message) || '操作失败', 'err');
        return;
      }
      const wasCurrent = !!(state.current && state.current.uid === uid && state.current.local);
      state.library = r.library || [];
      rebuildLibraryMap();
      rememberSongs(state.library.map((e) => e.song));
      if (wasCurrent && deleteFile && !state.libraryMap[uid]) stopPlayback();
      if (state.route === 'library') renderLibrary();
      if (state.route === 'favorites') renderFavorites();
      refreshAllRowStates();
      updateNpDownloadButton();
      syncPlaylistWithLibrary();
      toast(deleteFile ? '已删除歌曲文件' : '已从「已下载」移除', 'ok', null, 2000);
    } catch (err) {
      toast('操作失败，请重试', 'err');
    }
  }

  /* ------------------------------------------------------------------ 设置 */
  const ST_TABS = ['appearance', 'quality', 'sound', 'output', 'lyrics', 'sync', 'background', 'plugins', 'about'];

  /* v5.32：歌词行数（歌词界面 / 桌面歌词）与毛玻璃档位、启动页 */
  const LYRIC_VIEW_MODES = ['one', 'three', 'multi'];
  const LYRIC_VIEW_LABEL = { one: '一行歌词', three: '三行歌词', multi: '多段歌词' };
  function lyricViewLines() {
    return SharedLyrics.resolveLyricViewMode(state.settings.lyricViewLines, LYRIC_VIEW_MODES);
  }
  function desktopLyricLines() {
    return SharedLyrics.resolveDesktopLyricLines(state.settings.desktopLyricLines);
  }

  async function changeLyricViewLines(v) {
    const next = LYRIC_VIEW_MODES.includes(v) ? v : 'one';
    if (lyricViewLines() === next) return;
    state.settings.lyricViewLines = next;
    applyLyricSettings();
    renderLyricSettings();
    await persistSettings({ lyricViewLines: next });
    toast(`歌词界面：${LYRIC_VIEW_LABEL[next]}`, 'ok', null, 1800);
  }

  async function changeDesktopLyricLines(v) {
    const next = v === 'one' ? 'one' : 'three';
    if (desktopLyricLines() === next) return;
    state.settings.desktopLyricLines = next;
    renderLyricSettings();
    pushDesktopLyric(true);
    await persistSettings({ desktopLyricLines: next });
    toast(next === 'one' ? '桌面歌词：一段歌词' : '桌面歌词：三段歌词', 'ok', null, 1800);
  }

  /* ----- v5.32：毛玻璃效果档位 ----- */
  const GLASS_LEVELS = ['full', 'balanced', 'lite', 'off'];
  const GLASS_LEVEL_TEXT = { full: '完整', balanced: '均衡', lite: '轻量', off: '关闭' };
  const GLASS_LEVEL_TIP = {
    full: '毛玻璃效果已设为「完整」：液态折射 + 边缘透镜 + 背景模糊',
    balanced: '毛玻璃效果已设为「均衡」：降低折射位移与模糊',
    lite: '毛玻璃效果已设为「轻量」：关闭折射，仅保留轻度背景模糊',
    off: '毛玻璃效果已关闭：面板改为纯色，适合低性能设备',
  };
  function glassLevel() {
    const v = state.settings.glassLevel;
    return GLASS_LEVELS.includes(v) ? v : 'full';
  }
  function applyGlassLevel() {
    const lv = glassLevel();
    document.documentElement.dataset.glass = lv;
    if (window.SonaGlass && typeof window.SonaGlass.setLevel === 'function') window.SonaGlass.setLevel(lv);
    renderGlassSetting();
  }
  function renderGlassSetting() {
    const lv = glassLevel();
    $$('#setGlass button').forEach((b) => {
      const on = b.dataset.glass === lv;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-checked', String(on));
    });
    const st = $('#setGlassState');
    if (st) st.textContent = GLASS_LEVEL_TEXT[lv] || '完整';
  }
  async function changeGlassLevel(lv) {
    if (!GLASS_LEVELS.includes(lv) || glassLevel() === lv) return;
    state.settings.glassLevel = lv;
    applyGlassLevel();
    await persistSettings({ glassLevel: lv });
    toast(GLASS_LEVEL_TIP[lv], 'ok', null, 2200);
  }

  /* ----- v5.32：启动后打开的页面 ----- */
  const START_ROUTES = ['last', 'home', 'mymusic', 'downloads', 'library', 'local', 'favorites', 'stats'];
  const START_ROUTE_LABEL = { last: '上次离开的页面', home: '首页（含搜索）', mymusic: '我的音乐', downloads: '下载管理', library: '已下载', local: '本地音乐', favorites: '我的歌' };
  function startRouteValue() {
    const v = state.settings.startRoute;
    if (v === 'search') return 'home'; // v5.41：旧「搜索」启动项合并到首页
    return START_ROUTES.includes(v) ? v : 'last';
  }
  function renderStartRouteSetting() {
    const v = startRouteValue();
    $$('#setStartRoute button').forEach((b) => {
      const on = b.dataset.start === v;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-checked', String(on));
    });
    const st = $('#setStartRouteState');
    if (st) st.textContent = START_ROUTE_LABEL[v] || '上次离开的页面';
  }
  async function changeStartRoute(v) {
    if (!START_ROUTES.includes(v) || startRouteValue() === v) return;
    state.settings.startRoute = v;
    renderStartRouteSetting();
    await persistSettings({ startRoute: v });
    toast(v === 'last' ? '启动后将回到上次离开的页面' : `启动后将打开「${START_ROUTE_LABEL[v]}」`, 'ok', null, 2000);
  }
  function renderAppearanceSettings() {
    syncGlobalFontControls();
    renderAccentSetting();
    renderThemeStyles();
    renderGlassSetting();
    renderStartRouteSetting();
    renderCoverShapeSetting();
    renderLyricsSpecSetting();
  }
  /* v5.71：一键更新面板 */
  const upState = { info: null, busy: false };
  function renderUpdatePanel(info) {
    if (info) upState.info = info;
    const inf = upState.info || {};
    const st = inf.state || {};
    const verEl = $('#upPatchState');
    if (verEl) verEl.textContent = inf.version ? `当前版本 v${inf.version}` : '当前版本';
    const statusEl = $('#upStatus');
    if (statusEl) {
      let text = '尚未检查更新。';
      if (st.status === 'checking') text = st.message || '正在检查更新…';
      else if (st.status === 'downloading') text = `${st.message || '正在下载安装包…'}${st.progress ? ' ' + st.progress + '%' : ''}`;
      else if (st.status === 'installing') text = st.message || '下载完成，正在自动安装并重启…';
      else if (st.status === 'error') text = `${st.message || '更新失败'}${st.error ? '：' + st.error : ''}`;
      else if (st.status === 'latest') text = '当前已是最新版本';
      else if (st.status === 'available') text = st.message || `发现新版本 v${(st.latest || {}).version || ''}`;
      else if (st.message) text = st.message;
      statusEl.textContent = text;
      statusEl.classList.toggle('is-err', st.status === 'error');
      statusEl.classList.toggle('is-ok', st.status === 'latest' || st.status === 'available');
    }
    const latest = st.latest || inf.remote || null;
    const notesEl = $('#upNotes');
    if (notesEl) {
      const notes = latest && latest.notes ? String(latest.notes) : '';
      notesEl.hidden = !notes;
      if (notes && notesEl.textContent !== notes) notesEl.textContent = notes;
    }
    const busy = !!upState.busy || st.status === 'downloading' || st.status === 'installing' || st.status === 'checking';
    const autoBtn = $('#upAuto');
    if (autoBtn) {
      autoBtn.disabled = busy;
      autoBtn.textContent = st.status === 'checking' ? '正在检索最新版本…'
        : st.status === 'downloading' ? `正在下载 ${st.progress || 0}%`
        : st.status === 'installing' ? '正在安装并重启…'
        : '检查并更新';
    }
  }
  async function updateAuto() {
    if (upState.busy) return;
    upState.busy = true;
    renderUpdatePanel({ ...(upState.info || {}), state: { ...((upState.info || {}).state || {}), status: 'checking', message: '正在联网检索最新版本…', progress: 0 } });
    try {
      const r = await api.update.auto();
      upState.busy = false;
      if (r && r.ok) {
        const info = r.update || {};
        const st = info.state || {};
        renderUpdatePanel(info);
        if (st.status === 'latest') toast('当前已是最新版本', 'ok', null, 2200);
        else if (st.status === 'installing') toast('下载完成，正在自动安装并重启…', 'ok', null, 2600);
        else if (st.status === 'error') toast(`更新失败：${st.error || st.message || ''}`, 'err', null, 3600);
      } else {
        renderUpdatePanel();
        toast((r && r.error && r.error.message) || '更新失败，请检查网络后重试', 'err', null, 3000);
      }
    } catch (err) {
      upState.busy = false;
      renderUpdatePanel();
      toast('更新失败，请检查网络后重试', 'err', null, 3000);
    }
  }

  /* v5.32：插件面板由插件运行时渲染，这里只做桥接 */
  function renderPluginsPanel() {
    if (window.FairyPlugins && typeof window.FairyPlugins.renderPanel === 'function') window.FairyPlugins.renderPanel();
  }
  /* v5.2：歌词字号改为滑块数值（50%–140%，最小为旧「标准」的一半）；旧档位 lyricSize 作为兜底换算 */
  const LYRIC_SCALE_MIN = 0.5;
  const LYRIC_SCALE_MAX = 1.4;
  const LYRIC_SCALE_STEP = 0.02;
  const LYRIC_SCALE_DEFAULT = 0.9;
  const LYRIC_LEGACY = { md: 0.9, lg: 1.08, xl: 1.26 };

  function clampLyricScale(v) {
    return SharedLyrics.clampLyricScaleValue(v, LYRIC_SCALE_MIN, LYRIC_SCALE_MAX, LYRIC_SCALE_DEFAULT);
  }

  function lyricScale() {
    const raw = state.settings.lyricScale;
    if (raw !== undefined && raw !== null && raw !== '' && Number.isFinite(Number(raw))) return clampLyricScale(raw);
    return LYRIC_LEGACY[state.settings.lyricSize] || LYRIC_SCALE_DEFAULT;
  }

  function renderSettings() {
    closeAllFontPops();
    $$('#setTheme button').forEach((b) => b.classList.toggle('active', b.dataset.theme === (state.settings.theme || 'dark')));
    const dir = $('#setDownloadDir');
    if (dir) dir.textContent = state.settings.downloadDir || '—';
    const ver = $('#setVersion');
    if (ver) ver.textContent = state.version ? `v${state.version}` : '';
    buildQualityOptions();
    renderQuality();
    renderLyricSettings();
    renderMotionSetting();
    renderReduceMotionSetting();
    renderAppearanceSettings();
    renderPluginsPanel();
    renderAccountsSummary();
    applySettingsTab();
    buildEqPanel();
    renderEqPanel();
    renderSettingsOutput();
    renderBackgroundSettings();
    renderLibrarySyncSettings();
    renderUpdatePanel();
  }

  /* ----- v6.0：个人音乐库跨端同步 / 备份导入导出 ----- */
  let libSyncAutoTimer = 0;
  let libSyncDebounceTimer = 0;
  let libSyncBusy = false;
  function librarySyncPayload() {
    return {
      favorites: state.favorites || [],
      localPlaylists: state.localPlaylists || [],
      recent: state.recent || [],
      history: state.history || [],
    };
  }
  function librarySyncLocalCounts() {
    return {
      favorites: (state.favorites || []).length,
      playlists: (state.localPlaylists || []).length,
      recent: (state.recent || []).length,
      history: (state.history || []).length,
    };
  }
  function libSyncTimeText(ts) {
    if (!ts) return '尚未同步';
    const d = new Date(Number(ts));
    const p = (n) => String(n).padStart(2, '0');
    const now = new Date();
    const hm = `${p(d.getHours())}:${p(d.getMinutes())}`;
    if (d.toDateString() === now.toDateString()) return `已同步 ${hm}`;
    return `已同步 ${d.getMonth() + 1}/${d.getDate()} ${hm}`;
  }
  function renderLibrarySyncSettings(status) {
    const cur = state.settings.librarySync || {};
    const dir = status && status.dir !== undefined ? status.dir : (cur.dir || '');
    const auto = status && status.auto !== undefined ? status.auto !== false : cur.auto !== false;
    const lastSyncAt = status && status.lastSyncAt !== undefined ? Number(status.lastSyncAt) || 0 : Number(cur.lastSyncAt) || 0;
    if (status) state.settings.librarySync = { ...cur, dir, auto, lastSyncAt };
    const st = $('#setSyncState');
    if (st) st.textContent = dir ? '已连接' : '未设置';
    const dirEl = $('#setSyncDir');
    if (dirEl) {
      dirEl.textContent = dir || '选择 OneDrive、坚果云或网盘同步目录，多台电脑会自动合并收藏、歌单、最近播放与历史。';
      dirEl.title = dir || '';
    }
    const sw = $('#setSyncAuto');
    if (sw) { sw.classList.toggle('on', auto); sw.setAttribute('aria-checked', String(auto)); }
    const as = $('#setSyncAutoState');
    if (as) as.textContent = auto ? '已开启' : '已关闭';
    const last = $('#setSyncLast');
    if (last) last.textContent = dir ? libSyncTimeText(lastSyncAt) : '仅本机';
    const counts = (status && status.counts) || librarySyncLocalCounts();
    const cEl = $('#setSyncCounts');
    if (cEl) cEl.textContent = `收藏 ${counts.favorites || 0} 首 · 歌单 ${counts.playlists || 0} 个 · 最近 ${counts.recent || 0} 首 · 历史 ${counts.history || 0} 条`;
    const fileEl = $('#setSyncFile');
    if (fileEl) fileEl.textContent = dir ? `${dir}${/[\\/]$/.test(dir) ? '' : '\\'}fairy-music-library.json` : '选择同步文件夹后自动创建 fairy-music-library.json';
    const openBtn = $('#setSyncOpen');
    if (openBtn) openBtn.disabled = !dir;
  }
  async function refreshLibrarySyncStatus() {
    renderLibrarySyncSettings();
    if (!api.librarySync || typeof api.librarySync.status !== 'function') return;
    try {
      const r = await api.librarySync.status();
      if (r && r.ok !== false) renderLibrarySyncSettings(r);
    } catch { /* ignore */ }
  }
  function applyLibrarySyncMerged(r) {
    const m = r && r.merged;
    if (!m) return;
    if (Array.isArray(m.favorites)) state.favorites = m.favorites;
    if (Array.isArray(m.localPlaylists)) state.localPlaylists = m.localPlaylists;
    if (Array.isArray(m.recent)) state.recent = m.recent;
    if (Array.isArray(m.history)) state.history = m.history;
    try { updateFavoriteUI(); } catch { /* ignore */ }
    try { updateNavBadge(); } catch { /* ignore */ }
    try {
      if (state.route === 'favorites' && !state.favDetailId) renderFavorites();
      else if (state.route === 'favorites') renderFavorites();
      else if (state.route === 'history') renderHistory();
    } catch { /* ignore */ }
  }
  function scheduleLibrarySyncSoon(ms) {
    if (!state.booted) return;
    const ls = state.settings.librarySync || {};
    if (ls.auto === false || !ls.dir) return;
    clearTimeout(libSyncDebounceTimer);
    libSyncDebounceTimer = setTimeout(() => { runLibrarySync(false); }, Math.max(800, Number(ms) || 3600));
  }
  async function runLibrarySync(manual) {
    if (!api || !api.librarySync || typeof api.librarySync.now !== 'function') return null;
    if (libSyncBusy) {
      if (manual) toast('正在同步中，请稍候', 'info', null, 1600);
      return null;
    }
    const ls = state.settings.librarySync || {};
    if (!manual && (ls.auto === false || !ls.dir)) return null;
    libSyncBusy = true;
    try {
      const r = await api.librarySync.now(librarySyncPayload());
      if (!r || r.ok === false) {
        if (manual) toast((r && r.error) || '同步失败，请检查同步文件夹是否可写', 'err', null, 2800);
        return r;
      }
      if (r.merged) applyLibrarySyncMerged(r);
      if (r.settings) state.settings = { ...state.settings, ...r.settings };
      else if (ls.dir) state.settings.librarySync = { ...ls, auto: ls.auto !== false, lastSyncAt: Number(r.syncedAt) || Number(ls.lastSyncAt) || 0 };
      renderLibrarySyncSettings(r);
      if (manual) {
        const c = r.counts || {};
        toast(r.localOnly ? '已整理本机音乐库；选择同步文件夹后可跨电脑同步' : `已同步：收藏 ${c.favorites || 0} · 歌单 ${c.playlists || 0} · 历史 ${c.history || 0}`, 'ok', null, 2600);
      }
      return r;
    } catch (e) {
      if (manual) toast('同步失败，请检查同步文件夹是否可写', 'err', null, 2600);
      return null;
    } finally {
      libSyncBusy = false;
    }
  }
  function startLibrarySyncAuto() {
    if (uiScheduler) uiScheduler.unregister('library-sync-auto');
    clearInterval(libSyncAutoTimer);
    libSyncAutoTimer = 0;
    const poll = () => {
      const ls = state.settings.librarySync || {};
      if (state.booted && ls.auto !== false && ls.dir && !document.hidden) runLibrarySync(false);
    };
    if (uiScheduler) uiScheduler.register('library-sync-auto', poll, 45000);
    else libSyncAutoTimer = setInterval(poll, 45000);
    window.addEventListener('focus', () => scheduleLibrarySyncSoon(2600));
  }

  function renderAccountsSummary() {
    const el = $('#setAccountsSummary');
    if (!el) return;
    const list = loggedPlatforms();
    el.textContent = list.length
      ? `已关联：${list.map((p) => `${U.platformName(p)}${acctOf(p).nickname ? `（${acctOf(p).nickname}）` : ''}`).join('、')}。前往「我的音乐」查看歌单。`
      : '在「我的音乐」关联平台账号。';
  }

  /* ----- v5.25：后台与托盘设置 ----- */
  const BG_PLATFORMS = [
    { id: 'netease', name: '网易云音乐', color: '#e5423e', icon: 'netease', picks: '每日推荐 · 心动电波' },
    { id: 'qq', name: 'QQ音乐', color: '#1fb56f', icon: 'qq', picks: '每日推荐（今日私享）' },
    { id: 'kugou', name: '酷狗音乐', color: '#2f8fff', icon: 'kugou', picks: '每日推荐 · 猜你喜欢' },
    { id: 'bilibili', name: '哔哩哔哩', color: '#fb7299', icon: 'bilibili', picks: '首页推荐 · 相关推荐' },
    { id: 'qishui', name: '汽水音乐', color: '#1fc36b', icon: 'qishui', picks: '每日推荐' },
    { id: 'youtube', name: 'YouTube Music', color: '#ff0033', icon: 'youtube', picks: '搜索 · 歌单' },
    { id: 'spotify', name: 'Spotify', color: '#1ed760', icon: 'spotify', picks: '搜索 · 试听' },
    { id: 'apple', name: 'Apple Music', color: '#fa2d48', icon: 'apple', picks: '搜索 · 试听' },
  ];

  function platformBgMap() {
    const src = (state.settings && state.settings.platformBackground) || {};
    const out = {};
    for (const p of BG_PLATFORMS) out[p.id] = src[p.id] !== false;
    return out;
  }

  function renderBackgroundSettings() {
    const s = state.settings || {};
    const setSwitch = (id, on, stateId, textOn, textOff) => {
      const b = $(id);
      if (b) {
        b.classList.toggle('on', on);
        b.setAttribute('aria-checked', String(on));
      }
      const st = $(stateId);
      if (st) st.textContent = on ? textOn : textOff;
    };
    setSwitch('#setCloseToTray', s.closeToTray !== false, '#setCloseToTrayState', '已开启', '已关闭');
    setSwitch('#setMinToTray', s.minimizeToTray === true, '#setMinToTrayState', '已开启', '已关闭');
    setSwitch('#setBgLowMem', s.backgroundLowMemory !== false, '#setBgLowMemState', '已开启', '已关闭');
    // v5.58：桌面悬浮小组件正式内置（不再属于插件）
    setSwitch('#setDesktopWidget', s.desktopWidget === true, '#setDesktopWidgetState', '已开启', '已关闭');
    const wOp = Math.round(Math.max(0.55, Math.min(1, Number(s.widgetOpacity) || 1)) * 100);
    const wInput = $('#setWidgetOpacityInput');
    if (wInput && document.activeElement !== wInput) wInput.value = String(wOp);
    renderWidgetSizeSetting();
    renderWidgetStyleSetting();
    setSwitch('#setSmartResource', s.smartResource !== false, '#setSmartResourceState', '已开启', '已关闭');
    setSwitch('#setSuperPerf', s.superPerf === true, '#setSuperPerfState', '已开启', '已关闭');
    syncWidgetBarButton();
    const box = $('#setBgPlatforms');
    if (box) {
      const keep = platformBgMap();
      box.innerHTML = BG_PLATFORMS.map((p) => {
        const a = acctOf(p.id) || { loggedIn: false };
        const on = keep[p.id] !== false;
        const status = a.loggedIn
          ? `${a.nickname || '已关联'}${a.vip || a.svip ? ` · ${a.vipLabel || (a.svip ? 'SVIP' : 'VIP')}` : ''}`
          : '未关联账号';
        return `<div class="bg-plat-row${on ? '' : ' is-off'}" data-bgp="${p.id}" style="--pc:${p.color}">
          <span class="bg-plat-ic">${icon(p.icon)}</span>
          <span class="bg-plat-tx">
            <span class="bg-plat-name"><b>${U.esc(p.name)}</b><em class="bg-plat-status${a.loggedIn ? ' is-on' : ''}">${U.esc(status)}</em></span>
            <span class="bg-plat-desc">后台保持：歌单与歌曲缓存</span>
          </span>
          <span class="bg-plat-keep">后台保持</span>
          <button class="switch${on ? ' on' : ''}" data-bgpf="${p.id}" role="switch" aria-checked="${on}" title="后台保持${U.esc(p.name)}"><span class="switch-knob"></span></button>
        </div>`;
      }).join('');
      hydrateIcons(box);
    }
    const now = $('#setBgPlatNow');
    if (now) {
      const keep = platformBgMap();
      const kept = BG_PLATFORMS.filter((p) => keep[p.id] !== false).length;
      now.textContent = kept === BG_PLATFORMS.length ? `${BG_PLATFORMS.length} 个平台均保持` : `${kept} / ${BG_PLATFORMS.length} 个平台保持`;
    }
  }

  /* v5.58：播放栏小组件按钮状态（替代原「显示歌词界面」控件） */
  function syncWidgetBarButton() {
    const b = $('#pbWidgetBtn');
    if (!b) return;
    const on = !!(state.settings && state.settings.desktopWidget === true);
    b.classList.toggle('is-on', on);
    b.setAttribute('aria-pressed', String(on));
    b.title = on ? '桌面悬浮小组件：已开启（点击关闭）' : '桌面悬浮小组件：点击开启';
  }
  async function toggleDesktopWidget(on) {
    const want = !!on;
    try {
      const r = api.widget && typeof api.widget.setEnabled === 'function'
        ? await api.widget.setEnabled(want)
        : { ok: false };
      if (!r || r.ok === false) { toast('无法切换桌面悬浮小组件', 'err'); return; }
      if (r.settings) state.settings = { ...state.settings, ...r.settings };
      else state.settings.desktopWidget = want;
      renderBackgroundSettings();
      toast(want
        ? '已开启桌面悬浮小组件：桌面会立即显示播放控制条，无需收进后台'
        : '已关闭桌面悬浮小组件', 'ok', null, 2600);
    } catch (e) {
      toast('无法切换桌面悬浮小组件', 'err');
    }
  }
  let widgetOpacityTimer = 0;
  function previewWidgetOpacity(pct) {
    const n = Math.max(55, Math.min(100, Math.round(Number(pct) || 100)));
    state.settings.widgetOpacity = n / 100;
    const wInput = $('#setWidgetOpacityInput');
    if (wInput) wInput.value = String(n);
    syncWidgetBarButton();
    clearTimeout(widgetOpacityTimer);
    widgetOpacityTimer = setTimeout(() => {
      if (api.widget && typeof api.widget.setOptions === 'function') api.widget.setOptions({ opacity: n / 100 }).catch(() => {});
    }, 120);
  }
  function commitWidgetOpacityInput() {
    const wInput = $('#setWidgetOpacityInput');
    if (!wInput) return;
    const raw = String(wInput.value || '').replace(/[^\d]/g, '');
    const cur = Math.round(Math.max(55, Math.min(100, Number(state.settings.widgetOpacity) || 1) * 100));
    const n = raw === '' ? cur : Math.max(55, Math.min(100, parseInt(raw, 10)));
    wInput.value = String(n);
    previewWidgetOpacity(n);
  }
  async function resetWidgetPosition() {
    try {
      if (api.widget && typeof api.widget.setOptions === 'function') await api.widget.setOptions({ resetPos: true });
      toast('悬浮小组件已复位到主屏右下角', 'ok', null, 2000);
    } catch (e) { toast('复位失败', 'err'); }
  }

  let widgetSizeTimer = 0;
  function clampWidgetWidth(px) {
    return Math.max(220, Math.min(520, Math.round(Number(px) || 364)));
  }
  function previewWidgetSize(px) {
    const n = clampWidgetWidth(px);
    state.settings.widgetW = n;
    const inp = $('#setWidgetSizeInput');
    if (inp && document.activeElement !== inp) inp.value = String(n);
    clearTimeout(widgetSizeTimer);
    widgetSizeTimer = setTimeout(() => {
      if (api.widget && typeof api.widget.setOptions === 'function') api.widget.setOptions({ width: n }).catch(() => {});
    }, 90);
  }
  function commitWidgetSizeInput() {
    const inp = $('#setWidgetSizeInput');
    if (!inp) return;
    const raw = String(inp.value || '').replace(/[^\d]/g, '');
    const cur = Math.round(Number(state.settings.widgetW) || 364);
    const n = raw === '' ? cur : clampWidgetWidth(parseInt(raw, 10));
    inp.value = String(n);
    previewWidgetSize(n);
  }
  function renderWidgetSizeSetting() {
    const inp = $('#setWidgetSizeInput');
    if (inp && document.activeElement !== inp) inp.value = String(clampWidgetWidth(state.settings.widgetW));
  }
  /* v5.64：小组件显示形式（卡片 / 沉浸无背景） */
  function renderWidgetStyleSetting() {
    const style = state.settings.widgetStyle === 'immersive' ? 'immersive' : 'card';
    const st = $('#setWidgetStyleState');
    if (st) st.textContent = style === 'immersive' ? '沉浸' : '卡片';
    $$('#setWidgetStyleSeg button').forEach((b) => {
      const on = b.dataset.widgetStyle === style;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-checked', String(on));
    });
  }
  async function setWidgetStyle(style) {
    const next = style === 'immersive' ? 'immersive' : 'card';
    state.settings.widgetStyle = next;
    renderWidgetStyleSetting();
    try {
      const r = api.widget && typeof api.widget.setOptions === 'function' ? await api.widget.setOptions({ style: next }) : null;
      if (r && r.ok && r.settings) state.settings = { ...state.settings, ...r.settings };
    } catch (e) { /* ignore */ }
    renderWidgetStyleSetting();
  }

  /* v5.59：封面形状（方形 / 圆形 / 唱片 / 全屏封面） */
  /* ------------------------------------------------------------------ v5.73 封面形状：新增「动态 MV」 */
  const COVER_SHAPE_LABEL = { square: '方形', circle: '圆形', vinyl: '唱片', bg: '全屏封面', mv: '动态MV' };
  function applyCoverShape() {
    const shape = COVER_SHAPE_LABEL[state.settings.coverShape] ? state.settings.coverShape : 'square';
    // 动态 MV 沿用方形的版式与收起布局（data-cover-shape="square"），另用 data-cover-mode="mv" 开启 MV 封面层
    document.documentElement.dataset.coverShape = shape === 'mv' ? 'square' : shape;
    if (shape === 'mv') document.documentElement.dataset.coverMode = 'mv';
    else document.documentElement.removeAttribute('data-cover-mode');
    if (window.FairySpectrum) {
      try { window.FairySpectrum.refresh(); } catch { /* ignore */ }
    }
    // v5.88：切换封面形状后同步播放态，确保切到唱片时立即按当前播放状态旋转 / 停住
    if (window.Visual) window.Visual.setPlaying(!!(state.isPlaying && !state.loading));
    syncNpMv(true);
  }

  /* v5.73 动态 MV 封面：播放歌曲时在封面内静音循环歌曲 MV；没有 MV 时保留缓慢呼吸的动态封面 */
  function songMvKey(s) {
    if (!s) return '';
    return [s.platform || '', s.id || s.bvid || s.uid || '', s.title || '', s.artist || '', Math.round(Number(s.duration) || 0)].join('|');
  }
  function setNpMvBadge(text) {
    const badge = $('#npMvBadge');
    if (!badge) return;
    if (!text) { badge.hidden = true; return; }
    if (badge.dataset.text !== text) {
      badge.dataset.text = text;
      badge.innerHTML = `<i aria-hidden="true"></i>${U.esc(text)}`;
    }
    badge.hidden = false;
  }
  function stopNpMv() {
    const mv = state.npMv;
    if (mv) { mv.token = (mv.token || 0) + 1; mv.key = ''; mv.ready = false; mv.item = null; }
    const art = $('#npArt');
    const video = $('#npMvVideo');
    if (art) art.classList.remove('np-mv-ready', 'np-mv-fallback');
    if (video) {
      try { video.pause(); } catch { /* ignore */ }
      if (video.getAttribute('src')) {
        video.removeAttribute('src');
        try { video.load(); } catch { /* ignore */ }
      }
    }
    const badge = $('#npMvBadge');
    if (badge) { badge.hidden = true; badge.dataset.text = ''; }
  }
  function syncNpMvPlayback() {
    const video = $('#npMvVideo');
    if (!video) return;
    const mv = state.npMv;
    const isMv = state.settings.coverShape === 'mv';
    const canPlay = !!(isMv && mv && mv.ready && video.getAttribute('src') && state.npOpen && !document.hidden && state.isPlaying && !state.loading);
    if (canPlay) {
      try {
        const pr = video.play();
        if (pr && typeof pr.catch === 'function') pr.catch(() => {});
      } catch { /* ignore */ }
    } else {
      try { video.pause(); } catch { /* ignore */ }
    }
  }
  function syncNpMv(force) {
    const video = $('#npMvVideo');
    const art = $('#npArt');
    if (!video || !art) return;
    const s = state.current;
    const isMv = state.settings.coverShape === 'mv';
    if (!isMv || !s) { stopNpMv(); return; }
    if (!state.npOpen) { try { video.pause(); } catch { /* ignore */ } return; }
    if (!state.npMv) state.npMv = { key: '', token: 0, ready: false, item: null };
    const mv = state.npMv;
    const key = songMvKey(s);
    if (!force && mv.key === key && (mv.loading || mv.ready || mv.missed)) {
      syncNpMvPlayback();
      return;
    }
    mv.key = key;
    mv.token = (mv.token || 0) + 1;
    mv.ready = false;
    mv.loading = false;
    mv.missed = false;
    mv.item = null;
    const token = mv.token;
    // 先把旧 MV 淡出，回到呼吸动态封面兜底
    art.classList.remove('np-mv-ready');
    art.classList.add('np-mv-fallback');
    try { video.pause(); } catch { /* ignore */ }
    if (video.getAttribute('src')) {
      video.removeAttribute('src');
      try { video.load(); } catch { /* ignore */ }
    }
    setNpMvBadge('动态');
    const media = fairyPlatform.getDesktopBridge() && fairyPlatform.getDesktopBridge().media;
    if (!media || typeof media.mvForSong !== 'function') return;
    mv.loading = true;
    const payload = { title: s.title || '', artist: s.artist || '', duration: Number(s.duration) || 0, platform: s.platform || '', id: s.id || s.bvid || '', cover: s.cover || '', album: s.album || '' };
    media.mvForSong(payload, { prefer: 'normal' }).then((r) => {
      if (mv.token !== token) return;
      mv.loading = false;
      if (!r || !r.ok || !r.found || !r.stream || !r.stream.url) {
        mv.missed = true;
        setNpMvBadge('动态');
        return;
      }
      mv.item = r.item || null;
      video.muted = true;
      video.loop = true;
      video.playsInline = true;
      video.preload = 'auto';
      video.setAttribute('muted', '');
      const onReady = () => {
        if (mv.token !== token) return;
        mv.ready = true;
        art.classList.add('np-mv-ready');
        art.classList.remove('np-mv-fallback');
        setNpMvBadge('MV');
        syncNpMvPlayback();
      };
      video.addEventListener('loadeddata', onReady, { once: true });
      video.addEventListener('canplay', onReady, { once: true });
      video.addEventListener('error', () => {
        if (mv.token !== token) return;
        mv.ready = false;
        mv.missed = true;
        art.classList.remove('np-mv-ready');
        art.classList.add('np-mv-fallback');
        setNpMvBadge('动态');
      }, { once: true });
      video.src = r.stream.url;
      try { video.load(); } catch { /* ignore */ }
      syncNpMvPlayback();
    }).catch(() => {
      if (mv.token !== token) return;
      mv.loading = false;
      mv.missed = true;
      setNpMvBadge('动态');
    });
  }
  function renderCoverShapeSetting() {
    const shape = COVER_SHAPE_LABEL[state.settings.coverShape] ? state.settings.coverShape : 'square';
    const st = $('#setCoverShapeState');
    if (st) st.textContent = COVER_SHAPE_LABEL[shape];
    $$('#setCoverShape button').forEach((b) => {
      const on = b.dataset.coverShape === shape;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-checked', String(on));
    });
    if (typeof renderLyricsSpecSetting === 'function') renderLyricsSpecSetting();
  }
  function setCoverShape(shape) {
    if (!COVER_SHAPE_LABEL[shape]) return;
    state.settings.coverShape = shape;
    applyCoverShape();
    renderCoverShapeSetting();
    persistSettings({ coverShape: shape }).catch(() => {});
  }

  /* v5.73：歌词频谱（内置）设置面板 */
  function lyricsSpecCoverAllowed() {
    const shape = COVER_SHAPE_LABEL[state.settings.coverShape] ? state.settings.coverShape : 'square';
    return !(shape === 'vinyl' || shape === 'bg' || shape === 'mv');
  }
  function renderLyricsSpecSetting() {
    const group = $('#setLyricsSpecGroup');
    if (!group) return;
    const enabled = state.settings.lyricsSpec !== false;
    const mode = ['cover', 'bar'].includes(state.settings.lyricsSpecMode) ? state.settings.lyricsSpecMode : 'bottom';
    const focus = state.settings.lyricsSpecFocus !== false;
    const opRaw = Number(state.settings.lyricsSpecOpacity);
    const htRaw = Number(state.settings.lyricsSpecHeight);
    const op = Math.round(Math.max(0.15, Math.min(1, Number.isFinite(opRaw) ? opRaw : 0.92)) * 100);
    const ht = Math.round(Math.max(0.5, Math.min(1.8, Number.isFinite(htRaw) ? htRaw : 1)) * 100);
    const sw = $('#setLyricsSpec');
    if (sw) {
      sw.classList.toggle('on', enabled);
      sw.setAttribute('aria-checked', String(enabled));
    }
    const st = $('#setLyricsSpecState');
    if (st) st.textContent = enabled ? '开启' : '关闭';
    group.classList.toggle('is-off', !enabled);
    const allowCover = lyricsSpecCoverAllowed();
    $$('.spec-mode', group).forEach((btn) => {
      const m = btn.dataset.specMode;
      const on = m === mode;
      btn.classList.toggle('is-on', on);
      btn.setAttribute('aria-pressed', String(on));
      const dis = m === 'cover' && !allowCover;
      btn.disabled = dis;
      btn.title = dis ? '当前封面形状不支持封面内频谱' : '';
    });
    const focusChk = $('#setSpecFocus');
    if (focusChk) focusChk.checked = focus;
    const opRange = $('#setSpecOpacity');
    const opVal = $('#setSpecOpacityVal');
    if (opRange) opRange.value = String(op);
    if (opVal) opVal.textContent = `${op}%`;
    const htRange = $('#setSpecHeight');
    const htVal = $('#setSpecHeightVal');
    if (htRange) htRange.value = String(ht);
    if (htVal) htVal.textContent = `${ht}%`;
    const hint = $('#specHint');
    if (hint) {
      let base;
      if (!allowCover && mode === 'cover') base = '当前封面不支持封面内频谱，已临时显示在窗口底部。';
      else if (!allowCover) base = '当前封面不支持封面内频谱（唱片 / 全屏封面 / 动态 MV），切换为方形或圆形后可用。';
      else if (mode === 'cover') base = '频谱叠在封面底部，唱片 / 全屏封面 / 动态 MV 不可用。';
      else if (mode === 'bar') base = '频谱吸附在播放页歌曲进度条上方。';
      else base = '频谱铺满播放页窗口底部，无背景无边框。';
      hint.textContent = base + (focus
        ? ' 收起界面时排在封面下方或窗口底部安全区，不遮挡歌词。'
        : ' 收起界面时隐藏频谱。');
    }
  }
  function patchLyricsSpec(patch) {
    Object.assign(state.settings, patch);
    renderLyricsSpecSetting();
    if (window.FairySpectrum) {
      try { window.FairySpectrum.refresh(); } catch { /* ignore */ }
    }
    persistSettings(patch).catch(() => {});
  }

  /* v5.59：歌曲界面收起布局（classic / left / axis / corner / stage） */
  const FOCUS_LAYOUT_KEYS = ['classic', 'left', 'axis', 'corner', 'stage'];
  const FOCUS_LAYOUT_LABEL = { classic: '经典', left: '封左词右', axis: '中轴', corner: '角落沉浸', stage: '舞台' };
  function applyNpFocusLayout(layout, opts = {}) {
    const key = FOCUS_LAYOUT_KEYS.includes(layout) ? layout : 'classic';
    state.settings.npFocusLayout = key;
    const np = $('#nowplaying');
    if (np) {
      np.dataset.focusLayout = key;
      np.classList.remove('corner-cover-hover');
    }
    const st = $('#setNpLayoutState');
    if (st) st.textContent = FOCUS_LAYOUT_LABEL[key];
    $$('#setNpLayout button').forEach((b) => {
      const on = b.dataset.focusLayout === key;
      b.classList.toggle('is-active', on);
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    });
    syncFocusLyricMode();
    if (!opts.silent) {
      persistSettings({ npFocusLayout: key }).catch(() => {});
      if (np && np.classList.contains('np-focus')) {
        // 切换布局后重新对齐歌词与波浪控件
        requestAnimationFrame(() => {
          try { updateProgressUI(); } catch { /* ignore */ }
          schedulePlaceWaveHud();
          try { state.lyricView && state.lyricView.realign && state.lyricView.realign(); } catch { /* ignore */ }
        });
        setTimeout(() => { schedulePlaceWaveHud(); try { state.lyricView && state.lyricView.realign && state.lyricView.realign(); } catch { /* ignore */ } }, 420);
      }
    }
  }

  /* v5.59：中轴 / 角落沉浸布局固定为单行歌词；其余布局遵循用户的歌词行数设置 */
  function syncFocusLyricMode() {
    if (!state.lyricView || typeof state.lyricView.setMode !== 'function') return;
    const key = (state.settings.npFocusLayout || 'classic');
    if (key === 'axis' || key === 'corner') state.lyricView.setMode('one');
    else if (key === 'stage') state.lyricView.setMode('multi');
    else state.lyricView.setMode(lyricViewLines());
  }

  /* v5.59：角落沉浸布局 —— 鼠标移到左上角小封面时展开为「左封面 + 右歌词」 */
  function wireNpLayoutHover() {
    const np = $('#nowplaying');
    const col = document.querySelector('#nowplaying .np-art-col');
    if (!np || !col || col.dataset.hoverWired === '1') return;
    col.dataset.hoverWired = '1';
    col.addEventListener('pointerenter', () => { if (np.dataset.focusLayout === 'corner') np.classList.add('corner-cover-hover'); });
    col.addEventListener('pointerleave', () => np.classList.remove('corner-cover-hover'));
  }

  /* v5.59.1：左侧栏默认只显示图标；鼠标移入展开，移开收起。
     v5.61：用「展开区域 + 缓冲带」的指针阈值代替直接 pointerleave —— 展开动画期间指针即使在旧边界之外也不会收起，
     越过展开后的右边界 12px 并停留 150ms 才收起，彻底消除边界反复进出导致的抽搐。 */
  function wireSidebarExpand() {
    const sb = $('#sidebar');
    if (!sb || sb.dataset.expandWired === '1') return;
    sb.dataset.expandWired = '1';
    let openTimer = 0;
    let closeTimer = 0;
    let lastX = -1;
    let lastY = -1;
    const SIDE_W = 238;
    const bufferPx = 14;
    const openNow = () => {
      clearTimeout(openTimer);
      openTimer = 0;
      clearTimeout(closeTimer);
      closeTimer = 0;
      sb.classList.add('side-open');
    };
    const scheduleOpen = () => {
      if (sb.classList.contains('side-open')) return;
      clearTimeout(closeTimer);
      closeTimer = 0;
      if (openTimer) return;
      openTimer = setTimeout(() => {
        openTimer = 0;
        if (sb.matches(':hover') || sb.matches(':focus-within') || (lastX >= 0 && lastX <= 92 && lastY >= 0 && lastY <= window.innerHeight)) openNow();
      }, 70);
    };
    const closeEdgeX = () => {
      const r = sb.getBoundingClientRect();
      return Math.max(r.left + SIDE_W, 12 + SIDE_W) + bufferPx;
    };
    const scheduleClose = (delay = 150) => {
      clearTimeout(openTimer);
      openTimer = 0;
      if (closeTimer || !sb.classList.contains('side-open') || sb.classList.contains('nav-editing')) return;
      closeTimer = setTimeout(() => {
        closeTimer = 0;
        if (sb.classList.contains('nav-editing')) return;
        if (sb.matches(':hover') && lastX >= 0 && lastX <= closeEdgeX()) return;
        if (lastX >= 0 && lastX <= closeEdgeX() && lastY >= 0 && lastY <= window.innerHeight) return;
        sb.classList.remove('side-open');
        const a = document.activeElement;
        if (a && a !== sb && sb.contains(a) && typeof a.blur === 'function') {
          try { a.blur(); } catch { /* ignore */ }
        }
      }, delay);
    };
    sb.addEventListener('pointerenter', scheduleOpen);
    sb.addEventListener('pointermove', (e) => {
      lastX = e.clientX;
      lastY = e.clientY;
      if (closeTimer) { clearTimeout(closeTimer); closeTimer = 0; }
    });
    document.addEventListener('pointermove', (e) => {
      lastX = e.clientX;
      lastY = e.clientY;
      if (!sb.classList.contains('side-open') || sb.classList.contains('nav-editing')) return;
      if (e.clientX > closeEdgeX()) scheduleClose(150);
      else if (closeTimer) { clearTimeout(closeTimer); closeTimer = 0; }
    }, { passive: true });
    document.documentElement.addEventListener('pointerleave', () => { if (sb.classList.contains('side-open')) scheduleClose(120); });
    sb.addEventListener('focusin', (e) => {
      const t = e.target;
      if (t && t.matches && t.matches(':focus-visible')) openNow();
    });
    sb.addEventListener('focusout', () => {
      setTimeout(() => {
        if (sb.matches(':hover') || sb.classList.contains('nav-editing')) return;
        const a = document.activeElement;
        if (!a || !sb.contains(a) || !(a.matches && a.matches(':focus-visible'))) {
          clearTimeout(openTimer);
          openTimer = 0;
          sb.classList.remove('side-open');
        }
      }, 0);
    });
  }

  /* 超级性能模式：保留 GPU 合成，根节点 .perf-mode 去毛玻璃与发光、停用非必要动画；GPU 崩溃保护时也自动进入。
     立即生效、无需重启；不再调用 window.gc 强制全量回收（避免播放线程卡顿），内存整理交给后台既有低内存逻辑。 */
  let perfMetricsTimer = 0;
  let gpuRuntimeFallback = !!(window.__fairyBootTheme && window.__fairyBootTheme.perfMode && state.settings.superPerf !== true);
  function isPerfVisualOn() {
    return state.settings.superPerf === true || gpuRuntimeFallback;
  }
  function applySuperPerfRuntime() {
    const on = isPerfVisualOn();
    const root = document.documentElement;
    root.classList.toggle('perf-mode', on);
    root.classList.toggle('gpu-fallback', gpuRuntimeFallback);
    root.dataset.perf = on ? 'super' : 'off';
    if (on) {
      root.dataset.motion = 'reduced';
      try { if (window.SonaGlass && typeof window.SonaGlass.suspend === 'function') window.SonaGlass.suspend(); } catch { /* ignore */ }
      try { if (typeof coverWarmMap.trim === 'function') coverWarmMap.trim(0, 24); } catch { /* ignore */ }
      if (state.settings.superPerf === true) {
        try { if (state.plPreviewCache && state.plPreviewCache.clear) state.plPreviewCache.clear(); } catch { /* ignore */ }
        try { if (state.plCache && state.plCache.clear) state.plCache.clear(); } catch { /* ignore */ }
      }
    } else {
      applyMotion();
      try {
        if (window.SonaGlass) {
          applyGlassLevel(); // 同步档位（防 perf 期间改过玻璃档位），再显式 resume（处理 lv===prev 提前返回的边界）
          if (typeof window.SonaGlass.resume === 'function') window.SonaGlass.resume();
        }
      } catch { /* ignore */ }
      try { if (typeof coverWarmMap.trim === 'function') coverWarmMap.trim(0, 64); } catch { /* ignore */ }
    }
  }
  if (api.perf && typeof api.perf.onGpuFallback === 'function') {
    api.perf.onGpuFallback(() => {
      if (!gpuRuntimeFallback) {
        gpuRuntimeFallback = true;
        applySuperPerfRuntime();
      }
    });
  }
  async function refreshPerfMetrics() {
    const el = $('#perfMetrics');
    const btn = $('#perfRelaunch');
    if (!el || !api.perf || typeof api.perf.metrics !== 'function') return;
    try {
      const r = await api.perf.metrics();
      if (!r || !r.ok) return;
      const cpu = Number(r.cpu) || 0;
      el.textContent = `内存 ${r.memoryMB || 0} MB（界面 ${r.rendererMB || 0} MB） · CPU ${cpu.toFixed(1)}%${r.gpuFallback ? ' · GPU 异常保护（去模糊）' : ''}`;
      if (btn) btn.hidden = true; // 超级性能模式即时生效，不再提供「重启应用」入口（DOM 与 IPC 保留兼容）
      if (r.gpuFallback && !gpuRuntimeFallback) {
        gpuRuntimeFallback = true;
        applySuperPerfRuntime();
      }
      if (r.resource) applyResourceState(r.resource);
      renderPerfKernelMetrics(r.boot || null);
    } catch { /* ignore */ }
  }
  function renderPerfKernelMetrics(boot) {
    const K = playbackKernelSnapshot();
    const mode = $('#perfKernelMode');
    const kernel = $('#perfKernel');
    const bootEl = $('#perfBoot');
    if (mode) mode.textContent = K.mode;
    if (kernel) {
      const pref = K.prefetchUid ? '已排程' : '待排程';
      const err = K.errors ? ` · 错误 ${K.errors}` : '';
      kernel.textContent = `起播 ${K.lastStartMs || 0} ms · 队列 ${K.queueIndex >= 0 ? K.queueIndex + 1 : 0}/${K.queueLength} · 下一首预取 ${pref}${err}`;
    }
    if (bootEl) {
      const cur = Number(boot && boot.bootMs) || 0;
      const paint = Number(boot && boot.paintMs) || 0;
      const last = Number(boot && boot.lastBootMs) || 0;
      const parts = [];
      parts.push(cur ? `本次启动 ${(cur / 1000).toFixed(2)} s（首帧 ${(paint / 1000).toFixed(2)} s）` : '本次启动 —');
      if (last) parts.push(`上次 ${(last / 1000).toFixed(2)} s`);
      if (state.bootSlowLast) parts.push('已启用慢启动降级：跳过整页预热');
      else if (state.bootStats && state.bootStats.bootMs) parts.push(`上次记录 ${(Number(state.bootStats.bootMs) / 1000).toFixed(2)} s`);
      bootEl.textContent = parts.join(' · ');
    }
  }
  window.addEventListener('fairy:playback', () => {
    if (state.route === 'settings' && state.settingsTab === 'background') {
      try { renderPerfKernelMetrics(null); } catch { /* ignore */ }
    }
  });
  function startPerfMetricsPolling() {
    if (uiScheduler) uiScheduler.unregister('perf-metrics');
    clearInterval(perfMetricsTimer);
    perfMetricsTimer = 0;
    if (state.settingsTab !== 'background' || state.route !== 'settings' || document.hidden) return;
    refreshPerfMetrics();
    // v5.68 / v6.3：离开设置页或切到后台时自动停止轮询，并合并进统一调度器单 timer
    const tick = () => {
      if (state.route !== 'settings' || state.settingsTab !== 'background' || document.hidden) {
        if (uiScheduler) uiScheduler.unregister('perf-metrics');
        if (perfMetricsTimer) { clearInterval(perfMetricsTimer); perfMetricsTimer = 0; }
        return;
      }
      refreshPerfMetrics();
    };
    if (uiScheduler) uiScheduler.register('perf-metrics', tick, 3000);
    else perfMetricsTimer = setInterval(tick, 3000);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) startPerfMetricsPolling(); });
  async function toggleSuperPerf(on) {
    const want = !!on;
    state.settings.superPerf = want;
    applySuperPerfRuntime();
    const st = $('#setSuperPerfState');
    if (st) st.textContent = want ? '已开启' : '已关闭';
    const sw = $('#setSuperPerf');
    if (sw) { sw.classList.toggle('on', want); sw.setAttribute('aria-checked', String(want)); }
    try { await persistSettings({ superPerf: want }); } catch { /* ignore */ }
    refreshPerfMetrics();
    toast(want ? '已开启超级性能模式：已关闭毛玻璃模糊、发光阴影与多余动画（GPU 保持开启，立即生效）' : '已关闭超级性能模式', 'ok', null, 2600);
  }
  async function toggleSmartResource(on) {
    const want = !!on;
    state.settings.smartResource = want;
    applyResourceState({ ...resourceState, enabled: want, level: want ? resourceState.level : 0, levelName: want ? resourceState.levelName : '已关闭' });
    try { await persistSettings({ smartResource: want }); } catch { /* ignore */ }
    try { const r = await api.resource.get(); if (r && r.ok && r.status) applyResourceState(r.status); } catch { /* ignore */ }
    refreshPerfMetrics();
    toast(want ? '已开启资源调度' : '已关闭资源调度', 'ok', null, 2000);
  }

  async function toggleBackgroundOption(key, on) {
    if (!['closeToTray', 'minimizeToTray', 'backgroundLowMemory'].includes(key)) return;
    state.settings[key] = !!on;
    renderBackgroundSettings();
    await persistSettings({ [key]: !!on });
    if (key === 'closeToTray') {
      toast(on ? '已开启关闭到托盘：点 × 会隐藏到托盘继续播放' : '已关闭关闭到托盘：点 × 将退出软件', 'ok', null, 2400);
    } else if (key === 'minimizeToTray') {
      toast(on ? '已开启最小化到托盘' : '已关闭最小化到托盘：最小化仍留在任务栏，后台同样启用低内存', 'ok', null, 2200);
    } else {
      toast(on ? '已开启后台低内存模式' : '已关闭后台低内存模式：置于后台只暂停渲染节流', 'ok', null, 2400);
    }
  }

  async function togglePlatformBgLocal(pid, on) {
    if (!BG_PLATFORMS.some((p) => p.id === pid)) return;
    const next = { ...platformBgMap(), [pid]: !!on };
    state.settings.platformBackground = next;
    renderBackgroundSettings();
    await persistSettings({ platformBackground: next });
    const name = (BG_PLATFORMS.find((p) => p.id === pid) || {}).name || U.platformName(pid);
    toast(on ? `已开启${name}后台保持：收进托盘时保留该平台歌单与歌曲缓存` : `已关闭${name}后台保持：进入后台会释放该平台缓存以省内存`, 'ok', null, 2600);
  }

  function applySettingsTab() {
    const tab = ST_TABS.includes(state.settingsTab) ? state.settingsTab : 'appearance';
    $$('#stNav .st-nav-item').forEach((b) => {
      const on = b.dataset.st === tab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    });
    $$('#stPanels .st-panel').forEach((p) => p.classList.toggle('active', p.dataset.panel === tab));
    startPerfMetricsPolling();
  }

  function setSettingsTab(tab) {
    if (!ST_TABS.includes(tab) || state.settingsTab === tab) return;
    state.settingsTab = tab;
    applySettingsTab();
    const c = $('#view-settings') || $('#content');
    if (c && c.scrollTop > 0) c.scrollTo({ top: 0, behavior: state.settings.motion === 'reduced' ? 'auto' : 'smooth' });
  }

  async function changeTheme(theme) {
    if (!['light', 'dark', 'auto'].includes(theme)) return;
    state.settings.theme = theme;
    applyTheme();
    renderSettings();
    await persistSettings({ theme });
  }

  /* ----- 动态效果 ----- */
  function applyMotion() {
    const reduced = state.settings.motion === 'reduced' || state.settings.reduceMotion === true || systemPrefersReducedMotion();
    document.documentElement.dataset.motion = reduced ? 'reduced' : 'full';
    renderReduceMotionSetting();
  }

  function renderReduceMotionSetting() {
    const on = state.settings.reduceMotion === true;
    const btn = $('#setReduceMotion');
    if (btn) {
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-checked', String(on));
    }
    const st = $('#setReduceMotionState');
    if (st) st.textContent = on ? '已开启' : '已关闭';
  }

  async function toggleReduceMotion(on) {
    state.settings.reduceMotion = on === true;
    applyMotion();
    await persistSettings({ reduceMotion: state.settings.reduceMotion });
    toast(state.settings.reduceMotion ? '已开启减弱动态效果：已关闭非必要过渡动画' : (systemPrefersReducedMotion() ? '已关闭手动减弱动态效果（系统仍开启 prefers-reduced-motion）' : '已恢复默认动态效果'), 'ok', null, 2200);
  }
  try {
    const rmMq = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (rmMq && typeof rmMq.addEventListener === 'function') rmMq.addEventListener('change', () => applyMotion());
  } catch { /* ignore */ }

  function renderMotionSetting() {
    const on = state.settings.motion !== 'reduced';
    const btn = $('#setMotion');
    if (btn) {
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-checked', String(on));
    }
    const st = $('#setMotionState');
    if (st) st.textContent = on ? '完整' : '精简';
  }

  async function toggleMotion(on) {
    state.settings.motion = on ? 'full' : 'reduced';
    applyMotion();
    renderMotionSetting();
    renderReduceMotionSetting();
    await persistSettings({ motion: state.settings.motion });
    toast(on ? '动态效果已设为「完整」' : '动态效果已设为「精简」，只保留颜色渐变', 'ok', null, 2000);
  }

  /* ----- 歌词设置 ----- */
  function applyLyricSettings() {
    const sc = lyricScale();
    const root = document.documentElement;
    root.style.setProperty('--lyr-scale', String(sc));
    root.dataset.lyricSize = String(Math.round(sc * 100));
    const trans = state.settings.lyricTrans !== false;
    const karaoke = state.settings.lyricKaraoke !== false;
    for (const id of ['#nowplaying', '#lyricPreview']) {
      const el = $(id);
      if (!el) continue;
      el.classList.toggle('no-trans', !trans);
      el.classList.toggle('no-karaoke', !karaoke);
    }
    // v5.32：歌词界面一段 / 三段；v5.36：新增 multi 多段（整屏滚动）
    const lv = lyricViewLines();
    document.documentElement.dataset.lyricViewLines = lv;
    if (state.lyricView && typeof state.lyricView.setMode === 'function') syncFocusLyricMode();
    if (state.npOpen && state.lyricView && typeof state.lyricView.refresh === 'function') state.lyricView.refresh();
    pushDesktopLyric(false);
  }

  /* 同步字号数字输入框与加减档（设置页 + 歌词页右侧列表栏共用；v5.27 去掉滑块） */
  function syncLyricScaleControls() {
    const sc = lyricScale();
    const pct = Math.round(sc * 100);
    for (const id of ['#setLyricSizeInput', '#npLtSizeInput']) {
      const inp = $(id);
      if (!inp) continue;
      if (document.activeElement !== inp && Number(inp.value) !== pct) inp.value = String(pct);
      inp.title = `歌词字号 ${pct}%（50%–140%）`;
    }
    const down1 = $('#setLyricSizeDown');
    const up1 = $('#setLyricSizeUp');
    const down2 = $('#npLtSizeDown');
    const up2 = $('#npLtSizeUp');
    if (down1) down1.disabled = sc <= LYRIC_SCALE_MIN + 1e-6;
    if (down2) down2.disabled = sc <= LYRIC_SCALE_MIN + 1e-6;
    if (up1) up1.disabled = sc >= LYRIC_SCALE_MAX - 1e-6;
    if (up2) up2.disabled = sc >= LYRIC_SCALE_MAX - 1e-6;
  }

  /* v5.39：所有「加减档 + 数字栏」控件的通用输入逻辑 —— 支持直接键入数字、Enter 确认、
   ↑/↓ 微调、Esc 还原；输入过程只预览不落盘，确认后再保存 */
  function wireStepNumberInput(inp, opts) {
    if (!inp) return;
    const min = Number(opts.min) || 0;
    const max = Number(opts.max) || 100;
    const step = Number(opts.step) || 1;
    const clean = () => {
      const v = String(inp.value).replace(/[^\d]/g, '').slice(0, 3);
      if (v !== inp.value) inp.value = v;
      return v;
    };
    const commit = () => {
      clean();
      const raw = String(inp.value).trim();
      const n = Number(raw);
      if (!raw || !Number.isFinite(n)) {
        if (typeof opts.revert === 'function') opts.revert();
        return;
      }
      const pct = Math.max(min, Math.min(max, Math.round(n)));
      inp.value = String(pct);
      if (typeof opts.commit === 'function') opts.commit(pct);
    };
    inp.addEventListener('focus', () => {
      try { inp.select(); } catch { /* ignore */ }
    });
    inp.addEventListener('input', () => {
      const raw = clean();
      const n = Number(raw);
      if (raw && Number.isFinite(n) && n >= min && n <= max && typeof opts.preview === 'function') opts.preview(n);
    });
    inp.addEventListener('change', commit);
    inp.addEventListener('blur', commit);
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        commit();
        inp.blur();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (typeof opts.revert === 'function') opts.revert();
        inp.blur();
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        const cur = Number(inp.value);
        const base = Number.isFinite(cur) ? cur : min;
        const pct = Math.max(min, Math.min(max, base + (e.key === 'ArrowUp' ? 1 : -1) * step));
        inp.value = String(pct);
        if (typeof opts.commit === 'function') opts.commit(pct);
      }
    });
  }

  function bindLyricScaleInput(id) {
    const inp = $(id);
    if (!inp) return;
    wireStepNumberInput(inp, {
      min: Math.round(LYRIC_SCALE_MIN * 100),
      max: Math.round(LYRIC_SCALE_MAX * 100),
      step: LYRIC_SCALE_STEP * 100,
      preview: (pct) => setLyricScale(pct / 100, { save: false }),
      commit: (pct) => setLyricScale(pct / 100),
      revert: syncLyricScaleControls,
    });
  }

  function renderLyricSettings() {
    syncLyricScaleControls();
    const t = $('#setLyricTrans');
    if (t) {
      const on = state.settings.lyricTrans !== false;
      t.classList.toggle('on', on);
      t.setAttribute('aria-checked', String(on));
    }
    const k = $('#setLyricKaraoke');
    if (k) {
      const on = state.settings.lyricKaraoke !== false;
      k.classList.toggle('on', on);
      k.setAttribute('aria-checked', String(on));
    }
    const rb = rubyMode();
    $$('#setLyricRuby button').forEach((b) => {
      const on = b.dataset.ruby === rb;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    // v5.32：歌词界面 / 桌面歌词行数分段
    const lvl = lyricViewLines();
    $$('#setLyricViewLines button').forEach((b) => {
      const on = b.dataset.lines === lvl;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    const dll = desktopLyricLines();
    $$('#setDesktopLyricLines button').forEach((b) => {
      const on = b.dataset.lines === dll;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    renderDesktopLyricSettings();
    syncNpLyricTools();
  }

  /* ----- 沉浸歌词页右上角的歌词工具条（译 / 注 / 逐 / 字号），与设置页双向同步 ----- */
  const RUBY_TOOL_LABEL = { off: '关闭', ja: '罗马音', zh: '拼音', both: '全部' };

  function syncNpLyricTools() {
    const transOn = state.settings.lyricTrans !== false;
    const karaOn = state.settings.lyricKaraoke !== false;
    const rb = rubyMode();
    const setOn = (sel, on, tip) => {
      const el = $(sel);
      if (!el) return;
      el.classList.toggle('is-on', !!on);
      el.setAttribute('aria-pressed', String(!!on));
      if (tip) el.title = tip;
    };
    setOn('#npLtTrans', transOn, transOn ? '歌词翻译：开' : '歌词翻译：关');
    setOn('#npLtKaraoke', karaOn, karaOn ? '逐字点亮：开' : '逐字点亮：关');
    $$('#npRubySeg button').forEach((b) => {
      const on = b.dataset.ruby === rb;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    // v5.36：歌词页右侧列表栏的行数分段（一行 / 三行 / 多段）
    const lvl = lyricViewLines();
    $$('#npLineSeg button').forEach((b) => {
      const on = b.dataset.lines === lvl;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    syncLyricScaleControls();
  }

  function stepLyricSize(dir) {
    const next = clampLyricScale(lyricScale() + dir * LYRIC_SCALE_STEP);
    if (Math.abs(next - lyricScale()) > 1e-6) setLyricScale(next);
  }

  /* 设置字号（滑块拖动 / A−A+ 步进共用）：立即生效并重新对齐当前歌词行，随后持久化
     input 只预览不落盘，change 才落盘；拖动结束时值往往已由 input 写好，所以「值没变」也必须走保存 */
  let lyricScaleSaveTimer = 0;
  async function setLyricScale(v, opts) {
    const save = !opts || opts.save !== false;
    const next = clampLyricScale(v);
    const prev = lyricScale();
    if (Math.abs(next - prev) > 1e-6) {
      state.settings.lyricScale = next;
      applyLyricSettings();
      syncLyricScaleControls();
      if (state.npOpen && state.lyricView) state.lyricView.refresh();
    } else {
      syncLyricScaleControls();
    }
    if (!save) return;
    clearTimeout(lyricScaleSaveTimer);
    lyricScaleSaveTimer = setTimeout(async () => {
      const res = await api.settings.set({ lyricScale: next }).catch(() => null);
      // 只有界面仍停在这一个值时才回写，避免保存响应把用户随后拖动的新值覆盖回去
      if (res && res.ok && Math.abs(lyricScale() - next) < 1e-6) state.settings = { ...state.settings, ...res.settings };
    }, 220);
  }

  function openNpRubyMenu(anchor) {
    const rb = rubyMode();
    const r = anchor.getBoundingClientRect();
    const items = [
      { key: 'off', label: '关闭' },
      { key: 'ja', label: '日文 · 罗马音', meta: '君 → kimi' },
      { key: 'zh', label: '中文 · 拼音', meta: '晴 → qíng' },
      { key: 'both', label: '全部', meta: '日文 + 中文' },
    ].map((m) => ({
      icon: 'info',
      label: m.label,
      meta: m.meta,
      checked: rb === m.key,
      fn: () => changeRubyMode(m.key),
    }));
    openMenu(Math.min(r.left, window.innerWidth - 240), r.bottom + 8, items);
  }

  /* ----- 读音注释（日文罗马音 / 中文拼音，可带声调） ----- */
  function rubyMode() {
    const m = state.settings.lyricRuby;
    return ['off', 'ja', 'zh', 'both'].includes(m) ? m : 'off';
  }

  async function changeRubyMode(mode) {
    if (!['off', 'ja', 'zh', 'both'].includes(mode) || rubyMode() === mode) return;
    state.settings.lyricRuby = mode;
    renderLyricSettings();
    applyRuby(true);
    await persistSettings({ lyricRuby: mode });
    const tip = { off: '歌词读音注释已关闭', ja: '已为日文歌词标注罗马音', zh: '已为中文歌词标注拼音', both: '已为日文标注罗马音、中文标注拼音' };
    toast(tip[mode], 'ok', null, 1900);
  }

  /* 按当前模式给 state.lyricLines 生成注音分段，结果写进 state.lyricSegs 并刷新歌词视图 */
  async function applyRuby(force = false) {
    const mode = rubyMode();
    const song = state.current;
    const lines = state.lyricLines || [];
    const seq = state.loadSeq;
    const key = `${song ? song.uid : ''}|${mode}|${lines.length}`;
    if (!force && state.rubyKey === key) return;
    state.rubyKey = key;
    if (mode === 'off' || !lines.length) {
      state.lyricSegs = [];
      if (state.lyricView) state.lyricView.applySegs(null);
      pushDesktopLyric(true);
      return;
    }
    let segs = null;
    try {
      const r = await api.annotateLyric(lines.map((l) => l.text), mode);
      if (seq !== state.loadSeq || state.rubyKey !== key) return;
      if (r && r.ok && Array.isArray(r.lines)) segs = r.lines.map((x) => (x && Array.isArray(x.segs) ? x.segs : null));
    } catch { /* 注音失败时静默退回纯文本 */ }
    if (seq !== state.loadSeq || state.rubyKey !== key) return;
    const any = !!segs && segs.some((x) => Array.isArray(x));
    state.lyricSegs = any ? segs : [];
    if (state.lyricView) state.lyricView.applySegs(any ? segs : null);
    pushDesktopLyric(true);
  }

  /* ----- 桌面歌词 ----- */
  const DL_SCALE_MIN = 0.5;
  const DL_SCALE_MAX = 1.4;
  const DL_OPACITY_MIN = 0.2;

  function clampDlScale(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return 1;
    return Math.round(Math.max(DL_SCALE_MIN, Math.min(DL_SCALE_MAX, n)) * 100) / 100;
  }
  function dlScale() {
    const raw = state.settings.desktopLyricScale;
    if (raw !== undefined && raw !== null && raw !== '' && Number.isFinite(Number(raw))) return clampDlScale(raw);
    const legacy = { sm: 0.78, md: 1, lg: 1.27 };
    return legacy[state.settings.desktopLyricSize] || 1;
  }
  function clampDlOpacity(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return 1;
    return Math.round(Math.max(DL_OPACITY_MIN, Math.min(1, n)) * 100) / 100;
  }
  function dlOpacity() {
    const raw = state.settings.desktopLyricOpacity;
    return raw === undefined || raw === null || raw === '' ? 1 : clampDlOpacity(raw);
  }
  /* v5.80：桌面歌词落点（屏幕中间 / 顶部中间 / 底部中间 / 自由）与固定位置模式 */
  function dlPlacement() {
    const p = state.settings.desktopLyricPlacement;
    if (p === 'center' || p === 'top' || p === 'bottom' || p === 'custom') return p;
    return state.settings.desktopLyricPos ? 'custom' : 'bottom';
  }
  function dlPlacementLabel(p) {
    return { center: '屏幕中间', top: '顶部中间', bottom: '底部中间', custom: '自由位置' }[p] || '底部中间';
  }
  async function setDlPlacement(place) {
    if (!['center', 'top', 'bottom', 'custom'].includes(place)) return;
    try {
      const r = await api.desktopLyric.setPlacement(place);
      if (r && r.ok) {
        state.settings.desktopLyricPlacement = r.placement || place;
        if (state.settings.desktopLyricPlacement !== 'custom') state.settings.desktopLyricPos = null;
      } else {
        state.settings.desktopLyricPlacement = place;
      }
      syncDlControls();
      pushDesktopLyric(true);
      toast(`桌面歌词位置：${dlPlacementLabel(state.settings.desktopLyricPlacement)}`, 'ok', null, 1800);
    } catch (err) {
      toast('桌面歌词位置切换失败，请重试', 'err');
    }
  }
  async function setDlFixed(on) {
    try {
      const r = await api.desktopLyric.setFixed(!!on);
      if (r && r.ok) {
        state.settings.desktopLyricFixed = !!r.fixed;
        if (r.placement) state.settings.desktopLyricPlacement = r.placement;
      } else {
        state.settings.desktopLyricFixed = !!on;
      }
      syncDlControls();
      pushDesktopLyric(true);
      toast(state.settings.desktopLyricFixed ? '已开启固定位置：歌词切换时窗口不再移动' : '已关闭固定位置：窗口随歌词内容贴合', 'ok', null, 2200);
    } catch (err) {
      toast('固定位置切换失败，请重试', 'err');
    }
  }
  /* v5.36：桌面歌词文字颜色 —— cover 跟随封面取色 / custom 自定义 #rrggbb */
  function dlColorMode() {
    return state.settings.desktopLyricColorMode === 'custom' ? 'custom' : 'cover';
  }
  function dlColorValue() {
    const c = String(state.settings.desktopLyricColor || '').trim();
    return /^#[0-9a-fA-F]{6}$/.test(c) ? c.toLowerCase() : '#ffffff';
  }
  let dlColorSaveTimer = 0;
  async function setDlColor(mode, color, opts) {
    const save = !opts || opts.save !== false;
    const nextMode = mode === 'custom' ? 'custom' : 'cover';
    const rawColor = String(color || '').trim();
    const nextColor = /^#[0-9a-fA-F]{6}$/.test(rawColor) ? rawColor.toLowerCase() : dlColorValue();
    const changed = dlColorMode() !== nextMode || dlColorValue() !== nextColor;
    state.settings.desktopLyricColorMode = nextMode;
    state.settings.desktopLyricColor = nextColor;
    syncDlColorControls();
    // 立即推给桌面歌词窗口（input 拖动取色时也实时生效）
    try { api.desktopLyric.setColor(nextMode, nextColor); } catch { /* ignore */ }
    pushDesktopLyric(true);
    if (!save || !changed) return;
    clearTimeout(dlColorSaveTimer);
    dlColorSaveTimer = setTimeout(() => {
      persistSettings({ desktopLyricColorMode: nextMode, desktopLyricColor: nextColor }).catch(() => {});
    }, 180);
  }
  function syncDlColorControls() {
    const mode = dlColorMode();
    const col = dlColorValue();
    $$('#setDlColorMode button').forEach((b) => {
      const on = b.dataset.mode === mode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    const inp = $('#setDlColor');
    if (inp && document.activeElement !== inp && String(inp.value).toLowerCase() !== col) inp.value = col;
    const dot = $('#setDlColorDot');
    if (dot) dot.style.background = col;
    const wrap = $('#setDlColorWrap');
    if (wrap) wrap.classList.toggle('is-on', mode === 'custom');
    renderSavedLyricColors();
  }

  function syncDlControls() {
    const pct = Math.round(dlScale() * 100);
    const inp = $('#setDlScaleInput');
    if (inp) {
      if (document.activeElement !== inp && Number(inp.value) !== pct) inp.value = String(pct);
      inp.title = `桌面歌词字号 ${pct}%（50%–140%）`;
    }
    const d = $('#setDlScaleDown');
    const u = $('#setDlScaleUp');
    if (d) d.disabled = pct <= 50;
    if (u) u.disabled = pct >= 140;

    const op = Math.round(dlOpacity() * 100);
    const oFrac = Math.max(0, Math.min(100, ((op - 20) / 80) * 100));
    const or = $('#setDlOpacityRange');
    if (or) {
      if (Number(or.value) !== op) or.value = String(op);
      or.style.setProperty('--p', `${oFrac.toFixed(2)}%`);
      or.setAttribute('aria-valuetext', `${op}%`);
      or.title = `桌面歌词不透明度 ${op}%（20%–100%）`;
    }
    const ov = $('#setDlOpacityVal');
    if (ov) ov.textContent = `${op}%`;

    const place = dlPlacement();
    $$('#setDlPlacement button').forEach((b) => {
      const on = b.dataset.place === place;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    const fixed = state.settings.desktopLyricFixed === true;
    const fx = $('#setDlFixed');
    if (fx) {
      fx.classList.toggle('on', fixed);
      fx.setAttribute('aria-checked', String(fixed));
    }
    const fxs = $('#setDlFixedState');
    if (fxs) fxs.textContent = fixed ? '已开启' : '已关闭';

    const fname = $('#dlFontName');
    const curFont = desktopLyricFontName();
    const globalFont = uiFontName();
    if (fname) {
      fname.textContent = curFont || (globalFont ? `跟随全局（${globalFont}）` : '跟随全局字体（默认）');
      fname.style.fontFamily = curFont
        ? fontFamilyValue(curFont, FONT_GENERIC_FALLBACK)
        : globalFont ? fontFamilyValue(globalFont, FONT_GENERIC_FALLBACK) : '';
    }
    const dlFontBtn = $('#dlFontBtn');
    if (dlFontBtn) {
      dlFontBtn.title = curFont
        ? `桌面歌词当前使用「${curFont}」（独立于全局字体）`
        : `桌面歌词跟随全局字体${globalFont ? `「${globalFont}」` : '（默认）'}`;
    }
    syncDlColorControls();
  }

  function renderDesktopLyricSettings() {
    const on = !!state.settings.desktopLyric;
    const sw = $('#setDesktopLyric');
    if (sw) {
      sw.classList.toggle('on', on);
      sw.setAttribute('aria-checked', String(on));
    }
    const st = $('#setDesktopLyricState');
    if (st) st.textContent = on ? (state.settings.desktopLyricLock ? '已开启 · 已锁定' : '已开启') : '已关闭';
    const unlock = $('#dlUnlockBtn');
    if (unlock) unlock.hidden = !(on && state.settings.desktopLyricLock);
    syncDlControls();
    const pb = $('#pbDeskLyric');
    if (pb) {
      pb.classList.toggle('is-on', on);
      pb.title = on ? '关闭桌面歌词' : '开启桌面歌词';
      pb.setAttribute('aria-pressed', String(on));
    }
    const np = $('#npDeskLyric');
    if (np) {
      np.classList.toggle('is-on', on);
      np.title = on ? '关闭桌面歌词' : '开启桌面歌词';
      np.setAttribute('aria-pressed', String(on));
      np.setAttribute('aria-label', on ? '关闭桌面歌词' : '开启桌面歌词');
    }
    pushTrayState();
  }

  /** 把主进程实际注册成功的解锁快捷键显示到设置页（Ctrl+Alt+L 被占用时会自动降级为备选组合） */
  function applyDlAccel(accel) {
    const label = String(accel || '')
      .replace(/CommandOrControl/gi, 'Ctrl')
      .replace(/Control/gi, 'Ctrl')
      .replace(/\+/g, '+');
    if (!label) return;
    state.dlAccel = accel;
    const el = $('#dlShortcutHint');
    if (el) el.textContent = label;
  }

  async function toggleDesktopLyric(on) {
    try {
      const r = await api.desktopLyric.setVisible(!!on);
      const visible = r && r.ok ? !!r.visible : !!on;
      state.settings.desktopLyric = visible;
      state.settings.desktopLyricLock = false;
      renderDesktopLyricSettings();
      pushDesktopLyric(true);
      toast(visible ? `桌面歌词已开启（${dlPlacementLabel(dlPlacement())}）` : '桌面歌词已关闭', 'ok', null, 2200);
    } catch (err) {
      toast('桌面歌词切换失败，请重试', 'err');
    }
  }

  /** 解除桌面歌词锁定（设置页「解除锁定」按钮；全局快捷键失效时的兜底入口） */
  async function unlockDesktopLyric(btn) {
    if (!state.settings.desktopLyric || !state.settings.desktopLyricLock) return;
    if (btn) btn.disabled = true;
    try {
      const r = await api.desktopLyric.setLock(false);
      state.settings.desktopLyricLock = !!(r && r.locked);
      renderDesktopLyricSettings();
      pushDesktopLyric(true);
      if (!state.settings.desktopLyricLock) toast('已解除锁定：鼠标移到歌词文字上即可显示控制条', 'ok', null, 2400);
    } catch (err) {
      toast('解除锁定失败，请重试', 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  /* v5.15：桌面歌词字号 50%–140% 连续调节（与歌词界面同范围）；拖动时即时预览，松手后落盘 */
  let dlScaleSaveTimer = 0;
  function setDlScale(v, opts) {
    const save = !opts || opts.save !== false;
    const next = clampDlScale(v);
    const prev = dlScale();
    if (Math.abs(next - prev) > 1e-6) {
      state.settings.desktopLyricScale = next;
      syncDlControls();
      pushDesktopLyric(true);
    } else {
      syncDlControls();
    }
    if (!save) return;
    clearTimeout(dlScaleSaveTimer);
    dlScaleSaveTimer = setTimeout(async () => {
      try { await api.desktopLyric.setScale(next); } catch { /* ignore */ }
      // 只有界面仍停在这个值时才回写，避免保存响应覆盖随后拖动的新值
      if (Math.abs(dlScale() - next) < 1e-6) {
        state.settings.desktopLyricScale = next;
        pushDesktopLyric(true);
      }
    }, 160);
  }
  function stepDlScale(dir) {
    const next = clampDlScale(dlScale() + dir * 0.02);
    if (Math.abs(next - dlScale()) > 1e-6) setDlScale(next, { save: true });
  }

  /* 桌面歌词不透明度 20%–100% */
  let dlOpacitySaveTimer = 0;
  function setDlOpacity(v, opts) {
    const save = !opts || opts.save !== false;
    const next = clampDlOpacity(v);
    const prev = dlOpacity();
    if (Math.abs(next - prev) > 1e-6) {
      state.settings.desktopLyricOpacity = next;
      syncDlControls();
      pushDesktopLyric(true);
    } else {
      syncDlControls();
    }
    if (!save) return;
    clearTimeout(dlOpacitySaveTimer);
    dlOpacitySaveTimer = setTimeout(async () => {
      try { await api.desktopLyric.setOpacity(next); } catch { /* ignore */ }
      if (Math.abs(dlOpacity() - next) < 1e-6) state.settings.desktopLyricOpacity = next;
    }, 160);
  }

  /* v5.53：通用本机字体选择器（全局字体 + 桌面歌词独立字体） */
  async function ensureSystemFonts() {
    if (Array.isArray(state.systemFonts)) return state.systemFonts;
    let fams = [];
    try {
      if (typeof window.queryLocalFonts === 'function') {
        const list = await window.queryLocalFonts();
        const set = new Set();
        for (const f of list || []) {
          const fam = f && f.family ? String(f.family).trim() : '';
          if (!fam || fam.startsWith('.') || fam.startsWith('@')) continue;
          set.add(fam);
        }
        fams = Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-Hans-CN', { sensitivity: 'base' }));
      }
    } catch (err) {
      fams = [];
    }
    state.systemFonts = fams;
    return fams;
  }

  const FONT_PICKERS = {
    global: {
      pickSel: '#gfFontPick',
      btnSel: '#gfFontBtn',
      popSel: '#gfFontPop',
      searchSel: '#gfFontSearch',
      listSel: '#gfFontList',
      getValue: () => uiFontName(),
      defaultLabel: () => '默认（跟随系统）',
      emptyNoFonts: '没有读取到本机字体，将使用默认字体',
      choose: (value) => changeUiFont(value),
    },
    dl: {
      pickSel: '#dlFontPick',
      btnSel: '#dlFontBtn',
      popSel: '#dlFontPop',
      searchSel: '#dlFontSearch',
      listSel: '#dlFontList',
      getValue: () => desktopLyricFontName(),
      defaultLabel: () => {
        const g = uiFontName();
        return g ? `跟随全局字体（${g}）` : '跟随全局字体（默认）';
      },
      emptyNoFonts: '没有读取到本机字体，将跟随全局 / 默认字体',
      choose: (value) => changeDlFont(value),
    },
  };

  function fontPicker(kind) {
    return FONT_PICKERS[kind] || null;
  }
  function fontPickerEls(kind) {
    const cfg = fontPicker(kind);
    if (!cfg) return null;
    return { pick: $(cfg.pickSel), btn: $(cfg.btnSel), pop: $(cfg.popSel), search: $(cfg.searchSel), list: $(cfg.listSel) };
  }

  function renderFontList(kind, filter) {
    const cfg = fontPicker(kind);
    const els = fontPickerEls(kind);
    if (!cfg || !els || !els.list) return;
    const box = els.list;
    const cur = cfg.getValue();
    const kw = String(filter || '').trim().toLowerCase();
    const globalName = uiFontName();
    box.innerHTML = '';
    const mk = (label, value) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'font-pick-item' + (cur === value ? ' active' : '');
      b.dataset.font = value;
      b.setAttribute('role', 'option');
      b.setAttribute('aria-selected', String(cur === value));
      b.textContent = label;
      if (value) b.style.fontFamily = fontFamilyValue(value, FONT_GENERIC_FALLBACK);
      else if (kind === 'dl' && globalName) b.style.fontFamily = fontFamilyValue(globalName, FONT_GENERIC_FALLBACK);
      box.appendChild(b);
    };
    const defLabel = cfg.defaultLabel();
    if (!kw || defLabel.toLowerCase().includes(kw) || '默认跟随全局default'.includes(kw)) mk(defLabel, '');
    const fonts = state.systemFonts || [];
    let shown = 0;
    for (const name of fonts) {
      if (kw && !name.toLowerCase().includes(kw)) continue;
      mk(name, name);
      shown += 1;
    }
    if (shown === 0 && kw) {
      const empty = document.createElement('div');
      empty.className = 'font-pick-empty';
      empty.textContent = state.systemFonts ? '没有找到匹配的字体' : '本机字体尚未读取';
      box.appendChild(empty);
    } else if (shown === 0 && !fonts.length) {
      const empty = document.createElement('div');
      empty.className = 'font-pick-empty';
      empty.textContent = cfg.emptyNoFonts;
      box.appendChild(empty);
    }
  }

  /* v5.21：字体下拉挂到 body 顶层并按按钮位置 fixed 定位；下方放不下时向上翻转，不再被窗口底部裁切 */
  function positionFontPop(kind) {
    const els = fontPickerEls(kind);
    if (!els || !els.pop || !els.btn || els.pop.hidden) return;
    const pop = els.pop;
    const bw = els.btn.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pw = pop.offsetWidth || 292;
    const ph = pop.offsetHeight || 360;
    let left = bw.right - pw;
    left = Math.max(12, Math.min(left, vw - pw - 12));
    let isAbove = false;
    let top;
    const below = vh - bw.bottom - 10;
    const above = bw.top - 10;
    if (below >= ph || below >= above) {
      top = Math.max(12, Math.min(bw.bottom + 8, vh - ph - 12));
    } else {
      isAbove = true;
      top = Math.max(12, bw.top - ph - 8);
    }
    pop.classList.toggle('is-above', isAbove);
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }

  async function openFontPop(kind) {
    const els = fontPickerEls(kind);
    if (!els || !els.pop || !els.btn) return;
    for (const other of Object.keys(FONT_PICKERS)) {
      if (other !== kind) closeFontPop(other);
    }
    if (els.pop.parentElement !== document.body) document.body.appendChild(els.pop);
    els.pop.hidden = false;
    positionFontPop(kind);
    els.btn.setAttribute('aria-expanded', 'true');
    if (els.list && !state.systemFonts) els.list.innerHTML = '<div class="font-pick-empty">正在读取本机字体…</div>';
    if (els.search) els.search.value = '';
    await ensureSystemFonts();
    if (els.pop.hidden) return;
    renderFontList(kind, '');
    positionFontPop(kind);
    if (els.search) els.search.focus();
    requestAnimationFrame(() => {
      const act = els.list && els.list.querySelector('.font-pick-item.active');
      if (act) act.scrollIntoView({ block: 'center' });
    });
  }

  function closeFontPop(kind) {
    const els = fontPickerEls(kind);
    if (!els) return;
    if (els.pop) els.pop.hidden = true;
    if (els.btn) els.btn.setAttribute('aria-expanded', 'false');
    if (els.search) els.search.value = '';
  }

  function closeAllFontPops() {
    for (const kind of Object.keys(FONT_PICKERS)) closeFontPop(kind);
  }

  function chooseFromFontPicker(kind, value) {
    const cfg = fontPicker(kind);
    const els = fontPickerEls(kind);
    closeFontPop(kind);
    if (cfg) cfg.choose(value);
    if (els && els.btn) {
      try { els.btn.focus(); } catch { /* ignore */ }
    }
  }

  async function changeUiFont(font) {
    const next = cleanFontName(font);
    if (next === uiFontName()) return;
    state.settings.uiFont = next;
    applyUiFont();
    syncGlobalFontControls();
    syncDlControls();
    pushDesktopLyric(true);
    const res = await persistSettings({ uiFont: next });
    try { pushTrayState(true); } catch { /* ignore */ }
    if (res && res.ok) toast(next ? `全局字体已切换为「${next}」` : '已恢复默认全局字体', 'ok', null, 1800);
    else if (!res) toast('字体已应用，但保存失败', 'err', null, 2400);
  }

  async function changeDlFont(font) {
    const next = cleanFontName(font);
    if (next === desktopLyricFontName()) return;
    state.settings.desktopLyricFont = next;
    syncDlControls();
    pushDesktopLyric(true);
    try { await api.desktopLyric.setFont(next); } catch { /* ignore */ }
    toast(next ? `桌面歌词字体已改为「${next}」` : '桌面歌词已改为跟随全局字体', 'ok', null, 1800);
  }

  /* 桌面歌词悬浮窗发来的控制：上一首 / 播放暂停 / 下一首 */
  function onDesktopAction(action) {
    if (action === 'toggle') togglePlay();
    else if (action === 'prev') prevTrack();
    else if (action === 'next') nextTrack();
  }

  /* ------------------------------------------------------------------ v5.25：系统托盘联动 */
  function traySnapshot() {
    const s = state.current;
    return {
      hasSong: !!s,
      title: s ? s.title || '' : '',
      artist: s ? s.artist || '' : '',
      platform: s ? s.platform || '' : '',
      isPlaying: !!state.isPlaying,
      loading: !!state.loading,
      favorited: !!(s && isFav(s.uid)),
      // v5.66：悬浮组件 / 托盘面板三态心形（黄=我的歌 / 红=平台喜欢 / 绿=两者都有）
      heart: s ? heartStateOf(s) : 'none',
      desktopLyric: !!state.settings.desktopLyric,
      cover: s && (s.cover || s.coverFile) ? U.coverSrc(s) : '',
      volume: Math.round((state.muted ? 0 : clamp01(state.settings.volume)) * 100),
      muted: !!state.muted,
      currentTime: Number(state.currentTime) || 0,
      duration: Number(state.duration) || 0,
      // v5.65：悬浮小组件沉浸式两行布局需要同步随机 / 循环状态
      shuffle: !!state.shuffle,
      repeat: state.repeat === 'one' ? 'one' : state.repeat === 'all' ? 'all' : 'off',
    };
  }

  function pushTrayState(immediate) {
    if (!api.tray || typeof api.tray.setState !== 'function') return;
    const send = () => {
      trayStateTimer = 0;
      try { api.tray.setState(traySnapshot()); } catch { /* ignore */ }
    };
    if (immediate) {
      clearTimeout(trayStateTimer);
      send();
      return;
    }
    if (trayStateTimer) return;
    trayStateTimer = setTimeout(send, 80);
  }

  function openPlatformMyMusic(platform) {
    if (!U.PLATFORMS[platform]) return;
    if (!acctOf(platform).loggedIn) {
      openAccountModal(platform);
      return;
    }
    if (state.npOpen) closeNowPlaying();
    const modal = $('#accountLayer');
    if (modal && modal.classList.contains('open')) closeAccountModal();
    if (state.myPlatform !== platform) {
      state.myPlatform = platform;
      state.myTab = 'playlists';
    }
    if (bgState.active) {
      // 托盘在隐藏状态点了平台入口：主进程已先显示窗口，等背景模式退出后再渲染
      setTimeout(() => routeTo('mymusic'), 60);
    } else {
      routeTo('mymusic');
    }
  }

  function openTrayPick(platform, kind) {
    if (!U.PLATFORMS[platform]) return;
    const k = kind === 'radio' ? 'radio' : 'daily';
    if (k === 'radio' && !PICK_RADIO_PLATFORMS.includes(platform)) return;
    if (!acctOf(platform).loggedIn) {
      openAccountModal(platform);
      return;
    }
    if (state.npOpen) closeNowPlaying();
    const modal = $('#accountLayer');
    if (modal && modal.classList.contains('open')) closeAccountModal();
    const go = () => openPick(platform, k);
    if (bgState.active) setTimeout(go, 60);
    else go();
  }

  function handleTrayAction(act) {
    if (!act || typeof act !== 'object') return;
    const type = act.type;
    if (type === 'play-pause') {
      if (!state.current) return;
      togglePlay();
      setTimeout(() => pushTrayState(true), 120);
      setTimeout(() => pushTrayState(true), 650);
      return;
    }
    if (type === 'prev') {
      if (!state.current) return;
      prevTrack();
      setTimeout(() => pushTrayState(true), 300);
      return;
    }
    if (type === 'next') {
      if (!state.current) return;
      nextTrack();
      setTimeout(() => pushTrayState(true), 300);
      return;
    }
    if (type === 'shuffle-toggle') {
      toggleShuffle();
      pushTrayState(true);
      return;
    }
    if (type === 'repeat-cycle') {
      cycleRepeat();
      pushTrayState(true);
      return;
    }
    if (type === 'fav-current') {
      const s = state.current;
      if (!s) return;
      Promise.resolve(toggleFavorite(s)).catch(() => {}).finally(() => {
        setTimeout(() => pushTrayState(true), 260);
      });
      return;
    }
    /* v5.94.1：托盘 / 任务栏弹窗爱心与主界面统一三态手势 —— 双击平台喜欢（红心），长按两者都有（绿心） */
    if (type === 'like-platform') {
      const s = state.current;
      if (!s) return;
      Promise.resolve(togglePlatformLike(s, {})).catch(() => {}).finally(() => {
        pushTrayState(true);
        setTimeout(() => pushTrayState(true), 500);
      });
      return;
    }
    if (type === 'like-both') {
      const s = state.current;
      if (!s) return;
      Promise.resolve(toggleBothLike(s)).catch(() => {}).finally(() => {
        pushTrayState(true);
        setTimeout(() => pushTrayState(true), 500);
      });
      return;
    }
    if (type === 'mute-toggle') {
      toggleMute();
      pushTrayState(true);
      return;
    }
    if (type === 'set-volume') {
      const v = Math.max(0, Math.min(100, Number(act.value) || 0)) / 100;
      setVolume(v, { persist: true });
      pushTrayState(true);
      return;
    }
    if (type === 'toggle-desktop-lyric') {
      toggleDesktopLyric(!state.settings.desktopLyric);
      return;
    }
    if (type === 'open-mymusic') {
      openPlatformMyMusic(act.platform);
      return;
    }
    if (type === 'open-pick') {
      openTrayPick(act.platform, act.kind);
      return;
    }
    if (type === 'open-account') {
      if (PLATFORM_ACCOUNT_INFO[act.platform]) openAccountModal(act.platform);
      return;
    }
    if (type === 'open-settings') {
      routeTo('settings');
      return;
    }
  }

  function applyPlatformBgFromTray(payload) {
    if (!payload || !payload.platform) return;
    const next = { ...platformBgMap(), ...(payload.platformBackground || {}), [payload.platform]: payload.enabled !== false };
    state.settings.platformBackground = next;
    if (!(bgState.active && bgState.lowMemory)) {
      renderBackgroundSettings();
      toast(`${U.platformName(payload.platform)}后台保持已${payload.enabled !== false ? '开启' : '关闭'}`, 'ok', null, 2000);
    }
  }

  /* ------------------------------------------------------------------ v5.25：后台低内存模式 */
  function shrinkSongIndex() {
    const keep = new Set();
    const add = (s) => { if (s && s.uid) keep.add(s.uid); };
    add(state.current);
    if (Array.isArray(state.queue)) state.queue.forEach(add);
    if (Array.isArray(state.favorites)) state.favorites.forEach(add);
    if (Array.isArray(state.recent)) state.recent.forEach(add);
    if (Array.isArray(state.library)) state.library.forEach((e) => add(e && e.song));
    if (state.playlist && Array.isArray(state.playlist.songs)) state.playlist.songs.forEach(add);
    if (Array.isArray(state.results)) state.results.forEach(add);
    else if (state.results && typeof state.results === 'object') {
      for (const k of Object.keys(state.results)) {
        const r = state.results[k];
        if (r && Array.isArray(r.list)) r.list.forEach(add);
      }
    }
    if (state.searchExt && typeof state.searchExt === 'object') {
      for (const slot of ['playlists', 'albums']) {
        const obj = state.searchExt[slot] && state.searchExt[slot].results;
        if (!obj || typeof obj !== 'object') continue;
        for (const k of Object.keys(obj)) {
          const r = obj[k];
          if (r && Array.isArray(r.list)) r.list.forEach(add);
        }
      }
    }
    if (state.platformSongs && typeof state.platformSongs === 'object') {
      for (const p of Object.keys(state.platformSongs)) {
        const entry = state.platformSongs[p];
        if (entry && Array.isArray(entry.songs)) entry.songs.forEach(add);
      }
    }
    try {
      for (const uid of Array.from(state.songIndex.keys())) {
        if (!keep.has(uid)) state.songIndex.delete(uid);
      }
    } catch { /* ignore */ }
  }

  /** 进入后台时释放渲染层内存：暂停液态玻璃、清空缓存与长列表 DOM、按平台策略释放歌单缓存、清理图片缓存并 GC */
  function releaseBackgroundMemory(keepPlatforms) {
    bgClearedViews = [];
    try {
      if (window.SonaGlass && typeof window.SonaGlass.suspend === 'function') window.SonaGlass.suspend();
    } catch { /* ignore */ }
    // 搜索历史缓存与歌单 / 专辑扩展缓存
    try {
      state.cache.clear();
      state.extCache.clear();
      if (state.plCache) state.plCache.clear();
      if (state.plPreviewCache) state.plPreviewCache.clear();
      if (state.plPreviewPending) state.plPreviewPending.clear();
      if (state.extMeta && state.extMeta.playlist) state.extMeta.playlist.clear();
      if (state.extMeta && state.extMeta.album) state.extMeta.album.clear();
    } catch { /* ignore */ }
    // 清空长列表 DOM，恢复窗口时按当前页面重建（分块渲染）
    const wipe = (sel) => {
      const el = $(sel);
      if (el && el.childElementCount) {
        el.innerHTML = '';
        return true;
      }
      return false;
    };
    if (wipe('#plList')) bgClearedViews.push('playlist');
    if (wipe('#favList')) bgClearedViews.push('favorites');
    if (wipe('#libList')) bgClearedViews.push('library');
    if (wipe('#searchBody')) bgClearedViews.push('search');
    const mybox = $('#myPlaylists');
    if (mybox && mybox.childElementCount > 40) {
      mybox.innerHTML = '';
      bgClearedViews.push('mymusic');
    }
    // 各平台「后台保持」：关闭的平台在后台释放缓存，恢复时自动重读
    const keepMap = keepPlatforms && typeof keepPlatforms === 'object' ? keepPlatforms : platformBgMap();
    bgReleasedPlatforms = [];
    for (const p of LIKE_PLATFORMS) {
      if (keepMap[p] === false) {
        bgReleasedPlatforms.push(p);
        if (state.platformSongs && state.platformSongs[p]) delete state.platformSongs[p];
      }
    }
    if (bgReleasedPlatforms.length) {
      const curP = U.PLATFORMS[state.myPlatform] ? state.myPlatform : 'netease';
      if (bgReleasedPlatforms.includes(curP)) {
        state.myPlaylists = null;
        state.myLoadedAt = 0;
        state.myError = '';
        state.myLoading = false;
        state.myRefreshing = false;
      } else if (Array.isArray(state.myPlaylists)) {
        state.myPlaylists = state.myPlaylists.filter((x) => !(x && bgReleasedPlatforms.includes(x.platform)));
      }
    }
    shrinkSongIndex();
    // 先让字面量 / 闭包失效，再清渲染进程图片缓存并触发 V8 GC；主进程随后回收工作集
    setTimeout(() => {
      try { if (api.background && typeof api.background.trim === 'function') api.background.trim(); } catch { /* ignore */ }
      try { if (typeof window.gc === 'function') window.gc(); } catch { /* ignore */ }
      try {
        const cleared = api.background && typeof api.background.gc === 'function' ? api.background.gc() : false;
        if (!cleared && typeof window.gc === 'function') window.gc();
      } catch { /* ignore */ }
    }, 240);
    setTimeout(() => {
      try { if (typeof window.gc === 'function') window.gc(); } catch { /* ignore */ }
    }, 1000);
  }

  /** 退出后台后重建当前页面与玻璃滤镜 */
  function restoreAfterBackground() {
    bgState.active = false;
    bgState.lowMemory = false;
    bgState.hidden = false;
    try {
      if (!isPerfVisualOn() && window.SonaGlass && typeof window.SonaGlass.resume === 'function') window.SonaGlass.resume();
    } catch { /* ignore */ }
    try {
      if (state.route === 'search') renderSearchBody();
      else if (state.route === 'playlist' && state.playlist) renderPlaylistView();
      else if (state.route === 'mymusic') enterMyMusic();
      else if (state.route === 'favorites') renderFavorites();
      else if (state.route === 'library') renderLibrary();
      else if (state.route === 'downloads') renderDownloads();
      else if (state.route === 'settings') renderSettings();
    } catch (err) {
      console.error('restore view failed', err);
    }
    if (bgPendingAccountUpdate) {
      bgPendingAccountUpdate = false;
      try {
        updateAccountBadge();
        renderAccountsSummary();
        renderBackgroundSettings();
        if (state.route === 'mymusic') enterMyMusic();
        else if (loggedPlatforms().length && state.myPlaylists === null) loadMyPlaylists(true);
      } catch { /* ignore */ }
    }
    try { renderQueuePanel(); } catch { /* ignore */ }
    try { refreshAllRowStates(); } catch { /* ignore */ }
    try { updateFavoriteUI(); pushTrayState(true); } catch { /* ignore */ }
    if (state.npOpen && state.isPlaying && !state.loading) startLyricTick();
    try {
      if (!isPerfVisualOn() && window.SonaGlass && typeof window.SonaGlass.refresh === 'function') window.SonaGlass.refresh();
    } catch { /* ignore */ }
  }

  function applyBackgroundMode(info) {
    if (!info || typeof info !== 'object') return;
    const root = document.documentElement;
    if (info.active) {
      stopLyricTick(); // v5.37：最小化 / 收进托盘后停掉歌词逐字 rAF，恢复时再续上
      const low = info.lowMemory !== false;
      const hidden = !!info.hidden;
      if (!low) {
        // v5.93：一起听期间如果已经带上了后台低内存标记，先摘掉，保持界面和房间定时器完整运行
        root.classList.remove('bg-lowmem', 'bg-hidden');
        bgState = { active: true, lowMemory: false, hidden: false };
        return;
      }
      root.classList.add('bg-lowmem');
      root.classList.toggle('bg-hidden', hidden);
      if (bgState.active && bgState.lowMemory) {
        bgState.hidden = hidden;
        return;
      }
      bgState = { active: true, lowMemory: true, hidden };
      releaseBackgroundMemory(info.keepPlatforms || null);
      return;
    }
    if (uiScheduler) uiScheduler.poke();
    if (!bgState.active) {
      root.classList.remove('bg-lowmem', 'bg-hidden');
      return;
    }
    const wasLow = bgState.lowMemory;
    root.classList.remove('bg-lowmem', 'bg-hidden');
    bgState = { active: false, lowMemory: false, hidden: false };
    if (wasLow) restoreAfterBackground();
  }

  /* v5.61：智能资源调度 —— 把主进程的 CPU / 内存判断同步到界面与缓存策略 */
  function applyResourceState(st) {
    if (!st || typeof st !== 'object') return;
    resourceState = {
      ...resourceState,
      ...st,
      limits: { ...(resourceState.limits || {}), ...(st.limits || {}) },
      threads: { ...(resourceState.threads || {}), ...(st.threads || {}) },
    };
    const root = document.documentElement;
    if (!resourceState.enabled) root.removeAttribute('data-resource');
    else root.dataset.resource = ['calm', 'balanced', 'strained', 'critical'][Number(resourceState.level) || 0] || 'calm';
    const sw = $('#setSmartResource');
    if (sw) { sw.classList.toggle('on', !!resourceState.enabled); sw.setAttribute('aria-checked', String(!!resourceState.enabled)); }
    const swSt = $('#setSmartResourceState');
    if (swSt) swSt.textContent = resourceState.enabled ? '已开启' : '已关闭';
    const lvl = $('#perfLevel');
    if (lvl) {
      const level = Number(resourceState.level) || 0;
      lvl.dataset.level = resourceState.enabled ? String(level) : 'off';
      lvl.textContent = resourceState.enabled ? (resourceState.levelName || ['从容', '均衡', '承压', '紧张'][level] || '从容') : '已关闭';
    }
    const sch = $('#perfSchedule');
    if (sch) {
      if (!resourceState.enabled) {
        sch.textContent = '调度已关闭 · 使用默认线程池与后台并发';
      } else {
        const lim = resourceState.limits || {};
        const th = resourceState.threads || {};
        sch.textContent = `调度 ${resourceState.levelName || '从容'} · 并发：扫描 ${lim.metadata ?? '-'} / 匹配 ${lim.match ?? '-'} / 网络 ${lim.network ?? '-'} · 线程：V8 ${th.v8 || '-'} / IO ${th.uv || '-'} / 光栅 ${th.raster || '-'} · 已释放 ${resourceState.actions || 0} 次`;
      }
    }
  }

  function releaseRenderMemoryForPressure(p) {
    const now = Date.now();
    if (now - lastResourcePressureAt < 15000) return;
    lastResourcePressureAt = now;
    try {
      if (state.cache && state.cache.clear) state.cache.clear();
      if (state.extCache && state.extCache.clear) state.extCache.clear();
      if (state.plPreviewCache && state.plPreviewCache.clear) state.plPreviewCache.clear();
      if (state.plPreviewPending && state.plPreviewPending.clear) state.plPreviewPending.clear();
      if (state.extMeta && state.extMeta.playlist) state.extMeta.playlist.clear();
      if (state.extMeta && state.extMeta.album) state.extMeta.album.clear();
    } catch { /* ignore */ }
    resourceCleanupCount++;
    setTimeout(() => {
      // 只有内存确实偏高（或等级升到紧张）才清 Chromium 内存缓存，避免反复重下封面
      if (p && p.trim && (Number(p.level) >= 3 || p.reason === 'escalate')) {
        try { if (api.background && typeof api.background.trim === 'function') api.background.trim(); } catch { /* ignore */ }
      }
      try { if (typeof window.gc === 'function') window.gc(); } catch { /* ignore */ }
    }, 200);
  }

  function wireResourceScheduler() {
    if (!api.resource) return;
    if (typeof api.resource.onState === 'function') api.resource.onState((st) => applyResourceState(st));
    if (typeof api.resource.onPressure === 'function') {
      api.resource.onPressure((p) => {
        if (p) applyResourceState(p);
        if (!(bgState.active && bgState.lowMemory)) releaseRenderMemoryForPressure(p);
      });
    }
    if (typeof api.resource.get === 'function') {
      api.resource.get().then((r) => { if (r && r.ok && r.status) applyResourceState(r.status); }).catch(() => {});
    }
  }

  /* 把当前播放状态、主题、当前歌词行推给桌面歌词悬浮窗（节流：同一帧只发一次） */
  function buildDesktopPayload() {
    const s = state.current;
    const lines = state.lyricLines || [];
    const i = state.lyricIndex;
    let line = null;
    const segs = state.lyricSegs || [];
    if (lines.length && i >= 0 && lines[i]) {
      const cur = lines[i];
      line = {
        text: cur.text,
        trans: cur.trans || '',
        segs: Array.isArray(segs[i]) ? segs[i] : null,
      };
    }
    const cols = (window.Visual && window.Visual.colors) || null;
    const hsl = (c, fb) => (c ? `hsl(${Math.round(c.h)} ${Math.round(c.s)}% ${Math.round(c.l)}%)` : fb);
    const root = document.documentElement;
    return {
      theme: root.dataset.theme || 'dark',
      // v5.32：桌面歌词行数（一段 / 三段）
      lines: desktopLyricLines(),
      accent: hsl(cols && cols.c3, '#ff5f7a'),
      accentDeep: hsl(cols && cols.c1, '#d83a5f'),
      playing: !!(state.isPlaying && !state.loading),
      karaoke: state.settings.lyricKaraoke !== false,
      trans: state.settings.lyricTrans !== false,
      size: state.settings.desktopLyricSize || 'md',
      scale: dlScale(),
      opacity: dlOpacity(),
      // v5.53：桌面歌词独立字体覆盖 + 全局字体（覆盖为空时跟随全局）
      font: desktopLyricFontName(),
      globalFont: uiFontName(),
      // v5.36：桌面歌词文字颜色（跟随封面 / 自定义）
      colorMode: dlColorMode(),
      color: dlColorValue(),
      locked: !!state.settings.desktopLyricLock,
      hasSong: !!s,
      line,
      prev: i > 0 && lines[i - 1] ? lines[i - 1].text : '',
      next: i >= 0 && lines[i + 1] ? lines[i + 1].text : lines.length && i < 0 ? lines[0].text : '',
      progress: line ? lyricProgressValue() : 0,
      // v5.39.1：当前行时长（秒）→ 桌面歌词自己的悬浮窗据此本地推进逐字动画，主窗口最小化 / 进托盘 / 关闭歌词页都不会卡住
      lineDur: line ? lyricLineDur() : 0,
    };
  }

  function pushDesktopLyric(immediate) {
    if (!api.desktopLyric) return;
    // v5.6：桌面歌词没开启时不必每 60ms 序列化一次歌词并通过 IPC 发给主进程（主进程在开启时会补发最新快照）
    if (!state.settings.desktopLyric) {
      if (state.dlTimer) {
        clearTimeout(state.dlTimer);
        state.dlTimer = 0;
      }
      return;
    }
    if (immediate) {
      clearTimeout(state.dlTimer);
      state.dlTimer = 0;
      try { api.desktopLyric.update(buildDesktopPayload()); } catch { /* ignore */ }
      return;
    }
    if (state.dlTimer) return;
    state.dlTimer = setTimeout(() => {
      state.dlTimer = 0;
      try { api.desktopLyric.update(buildDesktopPayload()); } catch { /* ignore */ }
    }, 60);
  }

  async function toggleLyricTrans(on) {
    state.settings.lyricTrans = !!on;
    applyLyricSettings();
    renderLyricSettings();
    if (state.npOpen) state.lyricView.refresh();
    await persistSettings({ lyricTrans: !!on });
  }

  async function toggleLyricKaraoke(on) {
    state.settings.lyricKaraoke = !!on;
    applyLyricSettings();
    renderLyricSettings();
    await persistSettings({ lyricKaraoke: !!on });
  }

  /* ----- 音质（分平台档位 + 自动识别曲目最高可用） ----- */
  const PLATFORM_Q_NOTE = {
    netease: '网易云音乐：最高超清母带，无损及以上需要会员。',
    qq: 'QQ 音乐：最高 Hi-Res，档位取决于账号会员权限。',
    kugou: '酷狗音乐：最高无损 FLAC，需要酷狗会员。',
    bilibili: '哔哩哔哩：最高 Hi-Res，杜比与 Hi-Res 需要大会员。',
  };

  function curQPlatform() {
    return QUALITY_PLATFORMS.includes(state.qualityPlatform) ? state.qualityPlatform : 'netease';
  }

  function qualityFor(platform) {
    const map = state.settings.quality || {};
    const v = map[platform];
    return v && U.isValidQuality(platform, v) ? v : 'auto';
  }

  function downloadQualityFor(platform) {
    const map = state.settings.downloadQuality || {};
    const v = map[platform];
    return v && (v === 'same' || U.isValidQuality(platform, v)) ? v : 'same';
  }

  function qOptionHTML(id, name, sub, badge, attr) {
    let bc = '';
    if (badge) bc = /SVIP/i.test(badge) ? ' q-badge-svip' : ' q-badge-vip';
    return `<button class="q-opt" role="radio" aria-checked="false" ${attr}="${U.esc(id)}">
      <span class="q-radio" aria-hidden="true"></span>
      <span class="q-opt-main"><span class="q-opt-name">${U.esc(name)}</span><span class="q-opt-sub">${U.esc(sub)}</span></span>
      ${badge ? `<span class="q-badge${bc}">${U.esc(badge)}</span>` : ''}
    </button>`;
  }

  function buildQualityOptions() {
    const p = curQPlatform();
    const tiers = U.qualityTiers(p);
    const box = $('#setQuality');
    if (box) {
      const autoTip = {
        netease: '自动识别最高可用档位',
        qq: '按曲目与账号权限取最高',
        kugou: '按曲目与账号权限取最高',
        bilibili: '按曲目取最高，大会员可到 Hi-Res',
      }[p];
      const auto = `<button class="q-opt q-opt-auto" role="radio" aria-checked="false" data-quality="auto">
        <span class="q-radio" aria-hidden="true"></span>
        <span class="q-opt-main"><span class="q-opt-name">自动（最高可用）<span class="q-auto-tag">默认</span></span><span class="q-opt-sub">${U.esc(autoTip)}</span></span>
        <span class="q-badge q-badge-auto">AUTO</span>
      </button>`;
      box.innerHTML = auto + tiers.slice().reverse().map((t) => qOptionHTML(t.id, t.name, t.sub, t.badge, 'data-quality')).join('');
    }
    const dbox = $('#setDownloadQuality');
    if (dbox) {
      const items = [{ id: 'same', name: '与播放音质一致', sub: '跟随当前播放档位', badge: '' }].concat(tiers.slice().reverse());
      dbox.innerHTML = items.map((t) => qOptionHTML(t.id, t.name, t.sub, t.badge, 'data-dq')).join('');
    }
    $$('#setQualityPlatform button[data-qp]').forEach((b) => {
      const on = b.dataset.qp === p;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    });
  }

  function renderQuality() {
    const p = curQPlatform();
    const q = qualityFor(p);
    $$('#setQuality .q-opt').forEach((b) => {
      const on = b.dataset.quality === q;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    });
    const tier = q === 'auto' ? U.AUTO_TIER : U.qualityTier(p, q);
    const pn = U.platformName(p);
    const now = $('#setQualityNow');
    if (now) now.textContent = `${pn} · ${tier.name}${q === 'auto' ? '' : `（${tier.sub}）`}`;
    const tip = $('#setQualityAutoTip');
    if (tip) {
      let t = q === 'auto' ? '当前：自动取最高可用' : `当前：固定「${tier.name}」`;
      if (p === 'netease') {
        const a = acctOf('netease');
        if (a.loggedIn) {
          const maxLabel = a.svip ? '超清母带' : a.vip ? '高清臻音' : '极高';
          t += ` · 账号${a.vipLabel || (a.vip ? '黑胶 VIP' : '未开通会员')}，可用上限 ${maxLabel}`;
          if (q !== 'auto' && (q === 'jymaster' || q === 'sky') && !a.svip) {
            t += `（「${tier.name}」需黑胶 SVIP，播放时会回退到账号可用的最高档）`;
          }
        } else {
          t += ' · 未关联网易云账号，可用上限 极高（登录黑胶 VIP 可解锁无损 / Hi-Res / 高清臻音）';
        }
      }
      tip.textContent = t;
    }
    const d = $('#setQualityDesc');
    if (d) {
      d.textContent = q === 'auto'
        ? `${PLATFORM_Q_NOTE[p]}自动取最高，不可用时逐级回落。`
        : `${PLATFORM_Q_NOTE[p]}固定「${tier.name}」，不可用时自动回落。`;
    }
    renderDownloadQuality();
  }

  async function changeQuality(q) {
    const p = curQPlatform();
    if (!U.isValidQuality(p, q)) return;
    if (qualityFor(p) === q) return;
    state.settings.quality = { ...(state.settings.quality || {}), [p]: q };
    renderQuality();
    await persistSettings({ quality: state.settings.quality });
    const tier = q === 'auto' ? U.AUTO_TIER : U.qualityTier(p, q);
    const label = `${U.platformName(p)}「${tier.name}」`;
    const cur = state.current;
    const affectsNow = cur && !cur.local && cur.platform === p && state.currentStream && state.currentStream.qualityTier !== 'local';
    if (affectsNow) {
      const pos = state.currentTime || 0;
      const playing = state.wantPlay || state.isPlaying;
      toast(`音质已切换为 ${label}，正在重新取流…`, 'ok', null, 2200);
      loadCurrent(playing, { resumeAt: pos, qualitySwitch: true });
    } else {
      toast(`音质已切换为 ${label}${cur && !cur.local && cur.platform !== p ? '，播放该平台歌曲时生效' : ''}`, 'ok', null, 2200);
    }
  }

  function renderDownloadQuality() {
    const p = curQPlatform();
    const dq = downloadQualityFor(p);
    const playQ = qualityFor(p);
    $$('#setDownloadQuality .q-opt').forEach((b) => {
      const on = b.dataset.dq === dq;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    });
    const descEl = $('#setDownloadQualityDesc');
    if (descEl) {
      const playTier = playQ === 'auto' ? null : U.qualityTier(p, playQ);
      const dTier = dq === 'same' ? null : U.qualityTier(p, dq);
      const pn = U.platformName(p);
      if (dq === 'same') {
        descEl.textContent = playTier
          ? `按播放档位「${playTier.name}」下载。`
          : '按播放的自动档位下载，取最高可用。';
      } else {
        descEl.textContent = `固定按「${dTier.name}」下载，不可用时自动回落。`;
      }
    }
  }

  async function changeDownloadQuality(q) {
    const p = curQPlatform();
    if (q !== 'same' && !U.isValidQuality(p, q)) return;
    if (downloadQualityFor(p) === q) return;
    state.settings.downloadQuality = { ...(state.settings.downloadQuality || {}), [p]: q };
    renderDownloadQuality();
    await persistSettings({ downloadQuality: state.settings.downloadQuality });
    const name = q === 'same' ? '与播放音质一致' : U.qualityTier(p, q).name;
    toast(`${U.platformName(p)}下载音质已设为「${name}」，对新的下载任务生效`, 'ok', null, 2300);
  }

  function changeQualityPlatform(p) {
    if (!QUALITY_PLATFORMS.includes(p) || p === curQPlatform()) return;
    state.qualityPlatform = p;
    buildQualityOptions();
    renderQuality();
  }

  function qualityMenuItems(platform, current, fn) {
    const items = [{ icon: 'sparkle', label: '自动（最高可用）', meta: '自动识别音轨可切换的最高档位', checked: current === 'auto', fn: () => fn('auto') }];
    const tiers = U.qualityTiers(platform);
    for (let i = tiers.length - 1; i >= 0; i--) {
      const t = tiers[i];
      items.push({
        icon: t.kind === 'master' ? 'crown' : t.kind === 'hires' || t.kind === 'lossless' ? 'disc' : 'wave',
        label: t.name,
        meta: t.badge ? `${t.sub} · ${t.badge}` : t.sub,
        checked: current === t.id,
        fn: () => fn(t.id),
      });
    }
    return items;
  }

  /* 快捷菜单来自某一首歌的播放条：切换该曲目所属平台的音质档位 */
  async function changeQualityFor(q, platform) {
    if (!QUALITY_PLATFORMS.includes(platform)) return;
    if (curQPlatform() !== platform) {
      state.qualityPlatform = platform;
      buildQualityOptions();
      renderQuality();
    }
    await changeQuality(q);
  }

  function openQualityQuickMenu(anchorEl) {
    if (!anchorEl) return;
    const rect = anchorEl.getBoundingClientRect();
    const cur = state.current;
    const p = cur && !cur.local && QUALITY_PLATFORMS.includes(cur.platform) ? cur.platform : curQPlatform();
    const items = qualityMenuItems(p, qualityFor(p), (id) => changeQualityFor(id, p));
    openMenu(rect.right - 280, rect.top - 430, items);
  }

  /* ----- 均衡器 ----- */
  function fmtDb(v) {
    v = Number(v) || 0;
    return `${v > 0 ? '+' : ''}${v.toFixed(1)}`;
  }

  function buildEqPanel() {
    if (state.eqBuilt) return;
    const deck = $('#setFxDeck');
    if (!deck) return;
    deck.innerHTML = fxDeckMarkup();
    hydrateFxDeck(deck);
    bindFxEvents(deck);
    bindPeaceEvents(deck);
    state.eqBuilt = true;
  }

  const EQ_EXT_DEFS = [
    { key: 'sub', label: '超低音', min: 0, max: 100, fmt: (v) => `${v}%`, hint: '45Hz 低频下潜' },
    { key: 'bass', label: '低音增强', min: 0, max: 100, fmt: (v) => `${v}%`, hint: '90Hz 鼓点厚度' },
    { key: 'clarity', label: '清晰度', min: 0, max: 100, fmt: (v) => `${v}%`, hint: '3.2kHz 人声细节' },
    { key: 'treble', label: '高音增强', min: 0, max: 100, fmt: (v) => `${v}%`, hint: '7.5kHz 乐器亮度' },
    { key: 'air', label: '空气感', min: 0, max: 100, fmt: (v) => `${v}%`, hint: '12kHz 通透延伸' },
    { key: 'stereo', label: '立体声扩展', min: 0, max: 100, fmt: (v) => `${v}%`, hint: '声场宽度' },
    { key: 'reverb', label: '空间混响', min: 0, max: 100, fmt: (v) => `${v}%`, hint: '临场空间感' },
    { key: 'balance', label: '左右平衡', min: -100, max: 100, fmt: (v) => (v === 0 ? '居中' : v < 0 ? `左 ${-v}%` : `右 ${v}%`), hint: '声道居中或偏向' },
  ];

  function setEqExt(key, val) {
    const def = EQ_EXT_DEFS.find((d) => d.key === key);
    if (!def) return;
    const eq = ensureEq();
    eq[key] = Math.round(Math.max(def.min, Math.min(def.max, Number(val) || 0)));
    commitEq(true);
  }
  function setEqExtLimiter(on) {
    ensureEq().limiter = !!on;
    commitEq(true);
  }

  function renderEqPanel() {
    const eq = ensureEq();
    const enabled = eq.enabled !== false;
    const toggle = $('#setEqToggle');
    if (toggle) {
      toggle.classList.toggle('on', enabled);
      toggle.setAttribute('aria-checked', String(enabled));
    }
    const st = $('#setEqState');
    if (st) st.textContent = enabled ? '已开启' : '已关闭';
    // v5.54：设置页音效面板 = 与歌词弹窗同款的拟物调音台（共用状态与渲染）
    if (state.eqBuilt) {
      renderFxScope($('#setFxDeck'));
      renderPeaceCard();
    }
  }

  /* ----- v5.54：歌词弹窗内的拟物化音效调整页（Poweramp 风格旋钮 + 推子） ----- */
  const FX_KNOBS = [
    { key: 'bass', label: '低音', sub: 'BASS', min: 0, max: 100, step: 1, fmt: (v) => `${v}%` },
    { key: 'sub', label: '超低音', sub: 'SUB', min: 0, max: 100, step: 1, fmt: (v) => `${v}%` },
    { key: 'treble', label: '高音', sub: 'TREBLE', min: 0, max: 100, step: 1, fmt: (v) => `${v}%` },
    { key: 'clarity', label: '清晰度', sub: 'CLARITY', min: 0, max: 100, step: 1, fmt: (v) => `${v}%` },
    { key: 'stereo', label: '声场宽度', sub: 'STEREO', min: 0, max: 100, step: 1, fmt: (v) => `${v}%` },
    { key: 'reverb', label: '空间混响', sub: 'REVERB', min: 0, max: 100, step: 1, fmt: (v) => `${v}%` },
    { key: 'air', label: '空气感', sub: 'AIR', min: 0, max: 100, step: 1, fmt: (v) => `${v}%` },
    { key: 'balance', label: '左右平衡', sub: 'BALANCE', min: -100, max: 100, step: 1, fmt: (v) => (v === 0 ? '居中' : v < 0 ? `左 ${-v}%` : `右 ${v}%`) },
  ];

  function fxKnobTicksMarkup() {
    const cx = 44, cy = 44, r1 = 39.5, r2 = 43.5;
    let out = '';
    for (let i = 0; i <= 10; i++) {
      const a = ((-135 + i * 27) * Math.PI) / 180;
      const x1 = cx + Math.sin(a) * r1, y1 = cy - Math.cos(a) * r1;
      const x2 = cx + Math.sin(a) * r2, y2 = cy - Math.cos(a) * r2;
      out += `<line x1="${x1.toFixed(2)}" y1="${y1.toFixed(2)}" x2="${x2.toFixed(2)}" y2="${y2.toFixed(2)}"/>`;
    }
    return out;
  }

  const FX_TONE_KEYS = ['bass', 'sub', 'treble', 'clarity'];
  const FX_SPACE_KEYS = ['stereo', 'reverb', 'air', 'balance'];

  function fxKnobHtml(key) {
    const d = FX_KNOBS.find((k) => k.key === key);
    if (!d) return '';
    return `<div class="fx-knob" role="slider" tabindex="0" data-fx-knob="${d.key}" aria-label="${U.esc(d.label)}" aria-valuemin="${d.min}" aria-valuemax="${d.max}" aria-valuenow="0" title="上下拖动调节 · 双击归零">
      <div class="fx-knob-wrap">
        <svg class="fx-knob-ticks" viewBox="0 0 88 88" aria-hidden="true">${fxKnobTicksMarkup()}</svg>
        <span class="fx-knob-arc" aria-hidden="true"></span>
        <span class="fx-knob-cap" aria-hidden="true"><i></i></span>
      </div>
      <span class="fx-knob-val">—</span>
      <span class="fx-knob-name">${U.esc(d.label)}</span>
      <span class="fx-knob-sub">${d.sub}</span>
    </div>`;
  }

  function fxPresetsMarkup() {
    return Object.keys(Engine.PRESETS)
      .map((k) => `<button class="fx-preset" type="button" data-fx-preset="${k}">${U.esc(Engine.PRESETS[k].name)}</button>`)
      .join('');
  }

  function fxFadersMarkup() {
    return Engine.BANDS.map(
      (_f, i) => `<div class="fx-fader">
        <span class="fx-fader-val" data-fx-band-val="${i}">0</span>
        <div class="fx-fader-slot">
          <input class="fx-fader-input" type="range" min="-12" max="12" step="1" value="0" data-fx-band="${i}" aria-label="${EQ_FREQ_LABELS[i]}Hz 增益" orient="vertical">
        </div>
        <span class="fx-fader-freq">${EQ_FREQ_LABELS[i]}</span>
      </div>`
    ).join('');
  }

  function fxPreampMarkup() {
    return `<div class="fx-preamp-row">
      <span class="fx-preamp-label">前级</span>
      <input class="fx-preamp-range" data-fx-preamp type="range" min="-12" max="12" step="0.5" value="0" aria-label="前级增益">
      <span class="fx-preamp-val" data-fx-preamp-val>0.0 dB</span>
    </div>`;
  }

  function fxLimiterMarkup() {
    return `<div class="fx-limiter">
      <div class="fx-limiter-text">
        <b>防削波限幅</b>
        <small>大音量自动压低峰值，避免破音</small>
      </div>
      <button class="fx-switch on" data-fx-limiter type="button" role="switch" aria-checked="true" aria-label="防削波限幅"><span></span></button>
    </div>`;
  }

  function hydrateFxDeck(root) {
    if (!root) return;
    const tone = $('[data-fx-knobs="tone"]', root);
    if (tone) tone.innerHTML = FX_TONE_KEYS.map(fxKnobHtml).join('');
    const space = $('[data-fx-knobs="space"]', root);
    if (space) space.innerHTML = FX_SPACE_KEYS.map(fxKnobHtml).join('');
    const presets = $('[data-fx-presets]', root);
    if (presets) presets.innerHTML = fxPresetsMarkup();
    const faders = $('[data-fx-faders]', root);
    if (faders) faders.innerHTML = fxFadersMarkup();
  }

  // v5.54：设置 → 音效 → 宽版拟物调音台（与弹窗共用同一套控件和渲染）
  function fxDeckMarkup() {
    return `
      <div class="fx-deck-top">
        <div class="fx-deck-brand">
          <span class="fx-deck-badge">FX DECK</span>
          <span class="fx-deck-title">音色 · 声场 · 十段均衡器</span>
        </div>
        <button class="fx-reset-mini" data-fx-reset type="button" title="重置全部音效">重置全部</button>
      </div>
      <div class="fx-deck-pair">
        <section class="fx-section">
          <div class="fx-sec-head"><b>音色</b><small>TONE · 拖动旋钮 / 双击归零</small></div>
          <div class="fx-knob-grid" data-fx-knobs="tone"></div>
        </section>
        <section class="fx-section">
          <div class="fx-sec-head"><b>声场</b><small>SPACE · 宽度 / 混响 / 空气感 / 平衡</small></div>
          <div class="fx-knob-grid" data-fx-knobs="space"></div>
        </section>
      </div>
      <section class="fx-section fx-eq-section fx-deck-eq">
        <div class="fx-sec-head"><b>十段均衡器</b><small>GRAPHIC EQ · 31Hz – 16kHz · ±12dB</small></div>
        <div class="fx-presets" data-fx-presets></div>
        <div class="fx-faders" data-fx-faders></div>
        ${fxPreampMarkup()}
      </section>
      <div class="fx-foot fx-deck-foot">${fxLimiterMarkup()}</div>
      <div id="setPeaceCard" class="peace-card"></div>`;
  }

  function buildNpFxPanel() {
    if (state.fxBuilt) return;
    const body = $('#npFxBody');
    if (!body) return;
    body.innerHTML = `
      <div class="fx-top">
        <div class="fx-power">
          <span class="fx-power-label">音效引擎</span>
          <button class="fx-switch on" data-fx-toggle type="button" role="switch" aria-checked="true" aria-label="开启或关闭音效"><span></span></button>
          <span class="fx-power-state" data-fx-state>已开启</span>
        </div>
        <button class="fx-reset-mini" data-fx-reset type="button" title="重置全部音效">重置</button>
      </div>
      <div class="fx-note">独占直通输出时由声卡原声输出，不经过此处处理。</div>
      <section class="fx-section">
        <div class="fx-sec-head"><b>音色</b><small>TONE · 拖动旋钮 / 双击归零</small></div>
        <div class="fx-knob-grid" data-fx-knobs="tone"></div>
      </section>
      <section class="fx-section">
        <div class="fx-sec-head"><b>声场</b><small>SPACE · 宽度 / 混响 / 空气感 / 平衡</small></div>
        <div class="fx-knob-grid" data-fx-knobs="space"></div>
      </section>
      <section class="fx-section fx-eq-section">
        <div class="fx-sec-head"><b>十段均衡器</b><small>GRAPHIC EQ · 31Hz – 16kHz · ±12dB</small></div>
        <div class="fx-presets" data-fx-presets></div>
        <div class="fx-faders" data-fx-faders></div>
        ${fxPreampMarkup()}
      </section>
      <div class="fx-foot">${fxLimiterMarkup()}</div>
      <div class="peace-mini" id="npPeaceMini"></div>`;
    hydrateFxDeck(body);
    bindFxEvents(body);
    state.fxBuilt = true;
  }

  function renderFxScope(root) {
    if (!root) return;
    const eq = ensureEq();
    const enabled = eq.enabled !== false;
    root.classList.toggle('fx-off', !enabled);
    $$('[data-fx-toggle]', root).forEach((toggle) => {
      toggle.classList.toggle('on', enabled);
      toggle.setAttribute('aria-checked', String(enabled));
    });
    $$('[data-fx-state]', root).forEach((st) => {
      st.textContent = enabled ? '已开启' : '已关闭';
      st.classList.toggle('off', !enabled);
    });
    $$('[data-fx-knob]', root).forEach((el) => {
      const d = FX_KNOBS.find((k) => k.key === el.dataset.fxKnob);
      if (!d) return;
      const v = Math.max(d.min, Math.min(d.max, Number(eq[d.key]) || 0));
      const p = (v - d.min) / (d.max - d.min);
      el.style.setProperty('--ang', `${(-135 + p * 270).toFixed(1)}deg`);
      el.style.setProperty('--arc', `${(p * 270).toFixed(1)}deg`);
      el.setAttribute('aria-valuenow', String(v));
      el.setAttribute('aria-valuetext', d.fmt(v));
      const val = $('.fx-knob-val', el);
      if (val) val.textContent = d.fmt(v);
    });
    $$('[data-fx-preset]', root).forEach((b) => b.classList.toggle('active', b.dataset.fxPreset === eq.preset));
    $$('[data-fx-band]', root).forEach((sl) => {
      const i = Number(sl.dataset.fxBand);
      const v = eq.bands[i] || 0;
      if (sl.value !== String(v)) sl.value = String(v);
      sl.style.setProperty('--p', `${((v + 12) / 24) * 100}%`);
      const lab = $(`[data-fx-band-val="${i}"]`, root);
      if (lab) {
        lab.textContent = v > 0 ? `+${v}` : String(v);
        lab.classList.toggle('pos', v > 0);
        lab.classList.toggle('neg', v < 0);
      }
    });
    const pre = $('[data-fx-preamp]', root);
    if (pre) {
      const pv = eq.preamp || 0;
      if (pre.value !== String(pv)) pre.value = String(pv);
      pre.style.setProperty('--p', `${((pv + 12) / 24) * 100}%`);
    }
    $$('[data-fx-preamp-val]', root).forEach((el) => {
      el.textContent = `${fmtDb(eq.preamp)} dB`;
    });
    $$('[data-fx-limiter]', root).forEach((lim) => {
      const on = eq.limiter !== false;
      lim.classList.toggle('on', on);
      lim.setAttribute('aria-checked', String(on));
    });
    renderPeaceMini(root);
  }

  /* ----- v6.0：Peace 设备调音卡片（设置 → 音效） ----- */
  function fmtPeaceFilter(f) {
    const t = { peaking: 'PK', lowshelf: 'LSC', highshelf: 'HSC', lowpass: 'LP', highpass: 'HP', bandpass: 'BP', notch: 'NO', allpass: 'AP' }[f.type] || 'PK';
    const g = Number(f.gain) || 0;
    return `${t} ${Math.round(Number(f.freq) || 0)}Hz ${g > 0 ? '+' : ''}${g.toFixed(1)}dB Q${(Number(f.q) || 0.7).toFixed(2)}`;
  }
  function peacePresetMeta(p) {
    if (!p) return '';
    const parts = [`${(p.filters || []).length} 段`, `前级 ${fmtDb(p.preamp)} dB`];
    if (p.live) parts.push('当前生效');
    if (p.test) parts.push('测试用');
    return parts.join(' · ');
  }
  function peaceSourceLabel(x) {
    if (!x) return '';
    if (x.source === 'opra' || String(x.id || '').startsWith('opra:')) return 'OPRA 在线';
    if (x.source === 'peace') return '本机 Peace';
    if (x.source === 'live') return 'Peace 当前';
    if (x.source === 'import') return '已导入';
    return '方案';
  }
  function peaceUsablePresets() {
    return allPeacePresets().filter((x) => x && Array.isArray(x.filters) && x.filters.length);
  }
  function peaceLocalMatches(query) {
    const list = peaceUsablePresets();
    const q = String(query || '').trim().toLowerCase();
    if (!q) return list.slice(0, 40);
    const tokens = q.split(/\s+/).filter(Boolean);
    return list.filter((x) => {
      const hay = `${x.name || ''} ${x.device || ''} ${x.description || ''} ${peaceSourceLabel(x)}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    }).slice(0, 40);
  }
  function peaceResultMeta(x) {
    const bits = [peaceSourceLabel(x)];
    if (x.source === 'opra' || String(x.id || '').startsWith('opra:')) {
      if (x.description) bits.push(x.description);
    } else if (x.device) {
      bits.push(String(x.device).split(',')[0]);
    }
    bits.push(`${(x.filters || []).length} 段`);
    return bits.filter(Boolean).join(' · ');
  }
  function peaceResultRow(x, appliedId) {
    const active = appliedId && x.id === appliedId;
    return `<button type="button" class="peace-result${active ? ' active' : ''}" data-peace-apply="${U.esc(x.id)}" title="${U.esc(x.name)} · ${U.esc(peaceResultMeta(x))}">
      <span class="peace-res-main"><b class="peace-res-name">${U.esc(x.name)}</b><small class="peace-res-meta">${U.esc(peaceResultMeta(x))}</small></span>
      <span class="peace-res-go">${active ? '已应用' : '应用'}</span>
    </button>`;
  }
  function peaceResultsMarkup() {
    const p = ensurePeace();
    const q = String(state.peace.query || '').trim();
    const local = peaceLocalMatches(q);
    const online = (q && state.peace.searchQuery === q) ? (state.peace.results || []) : [];
    const rows = [];
    const seen = new Set();
    for (const x of local) {
      if (!x || !x.id || seen.has(x.id)) continue;
      seen.add(x.id);
      rows.push(peaceResultRow(x, p.mode === 'manual' ? p.presetId : ''));
    }
    for (const x of online) {
      if (!x || !x.id || seen.has(x.id)) continue;
      seen.add(x.id);
      rows.push(peaceResultRow(x, p.mode === 'manual' ? p.presetId : ''));
    }
    const hints = [];
    if (!q) {
      hints.push('本机与已导入方案 · 输入耳机型号可搜索 OPRA 在线方案库（6000+ 款耳机）');
    } else {
      if (state.peace.searchLoading) hints.push('正在搜索 OPRA 在线方案库…');
      else if (state.peace.searchError) hints.push(`在线搜索失败：${state.peace.searchError}`);
      else if (q.length < 2) hints.push('至少输入 2 个字符即可在线搜索耳机方案');
      else if (online.length) hints.push(`在线找到 ${state.peace.searchTotal || online.length} 个方案，显示前 ${online.length} 个`);
      else if (state.peace.searchQuery === q) hints.push('在线方案库没有匹配的型号，可换个英文型号或品牌再试');
    }
    const listHtml = rows.length
      ? rows.join('')
      : `<div class="peace-empty">${state.peace.searchLoading ? '正在加载在线方案库…' : (q ? '没有找到匹配的方案' : '本机暂无可用方案，可点击「导入方案」或直接搜索耳机型号')}</div>`;
    return `${listHtml}${hints.length ? `<div class="peace-note">${U.esc(hints.join(' · '))}</div>` : ''}`;
  }
  function renderPeaceResults() {
    const box = $('#peaceResults');
    if (!box) return;
    box.innerHTML = peaceResultsMarkup();
  }
  function peaceDeviceSearchName(dev) {
    let s = String((dev && dev.name) || '').trim();
    const m = /[（(]([^()（）]+)[)）]\s*$/.exec(s);
    if (m) s = m[1].trim();
    s = s.replace(/\b(high definition audio device|headphones?|headset|speakers?)\b/gi, '').replace(/\s+/g, ' ').trim();
    return s.slice(0, 60);
  }
  function peaceCardMarkup() {
    const p = ensurePeace();
    const presets = allPeacePresets().filter((x) => x && Array.isArray(x.filters));
    const resolved = resolvePeacePreset(true);
    const dev = displayOutputDevice();
    const devName = dev ? dev.name : (state.devicesLoaded ? '未发现输出设备' : '正在读取输出设备…');
    const usable = presets.filter((x) => x.filters.length > 0);
    const statusBits = [];
    if (state.peace.loading) statusBits.push('正在读取 Peace 配置…');
    else if (state.peace.error) statusBits.push(state.peace.error);
    else if (!state.peace.loaded) statusBits.push('尚未读取本机 Peace 配置');
    else if (!usable.length) statusBits.push('未找到本机 Peace 方案，可导入 .peace / AutoEQ 文本，或直接搜索在线方案');
    else statusBits.push(`已读取 ${usable.length} 个本机方案${state.peace.dirs && state.peace.dirs[0] ? ` · ${state.peace.dirs[0]}` : ''}`);
    const activeName = resolved ? resolved.name : '无匹配方案';
    const filters = resolved && resolved.filters ? resolved.filters : [];
    const filterLine = filters.length
      ? filters.slice(0, 5).map(fmtPeaceFilter).join(' · ') + (filters.length > 5 ? ` · … 共 ${filters.length} 段` : '')
      : '';
    const mapKey = dev ? (deviceGuidOf(dev) || dev.id) : '';
    const boundId = mapKey ? (p.map[mapKey] || '') : '';
    const bound = boundId ? peacePresetById(boundId) : null;
    const manual = p.mode === 'manual';
    const q = String(state.peace.query || '');
    return `
      <div class="peace-head">
        <div class="peace-title">
          <b>设备音效特调</b>
          <small>搜索耳机型号选择方案并应用，或读取本机 Peace / Equalizer APO 配置自动匹配</small>
        </div>
        <button class="fx-switch${p.enabled ? ' on' : ''}" data-peace-toggle type="button" role="switch" aria-checked="${p.enabled}" aria-label="开启或关闭设备音效特调"><span></span></button>
      </div>
      <div class="peace-grid">
        <div class="peace-row"><span class="peace-k">当前输出</span><b class="peace-v" title="${U.esc(devName)}">${U.esc(devName)}</b></div>
        <div class="peace-row"><span class="peace-k">匹配模式</span>
          <div class="peace-seg" role="tablist" aria-label="设备音效特调模式">
            <button type="button" class="${!manual ? 'active' : ''}" data-peace-mode="auto" role="tab" aria-selected="${!manual}">自动匹配设备</button>
            <button type="button" class="${manual ? 'active' : ''}" data-peace-mode="manual" role="tab" aria-selected="${manual}">自选方案</button>
          </div>
        </div>
        <div class="peace-row"><span class="peace-k">生效方案</span><b class="peace-v peace-active${resolved ? '' : ' off'}">${U.esc(activeName)}</b></div>
        ${resolved ? `<div class="peace-row"><span class="peace-k">方案参数</span><span class="peace-meta">${U.esc(peacePresetMeta(resolved))}</span></div>` : ''}
        ${!manual && bound ? `<div class="peace-row"><span class="peace-k">设备绑定</span><span class="peace-meta">${U.esc(bound.name)}</span></div>` : ''}
      </div>
      ${manual ? `<div class="peace-picker">
        <div class="peace-search-row">
          <span class="peace-search-ic">${icon('search')}</span>
          <input class="peace-search" data-peace-search type="search" autocomplete="off" spellcheck="false" placeholder="搜索耳机型号，如 HD 650 / AirPods / 水月雨" value="${U.esc(q)}" aria-label="搜索耳机调音方案">
          <button type="button" class="peace-btn ghost peace-search-cur" data-peace-search-device title="用当前输出设备名称搜索">搜当前设备</button>
        </div>
        <div class="peace-results" id="peaceResults">${peaceResultsMarkup()}</div>
      </div>` : ''}
      ${filterLine ? `<div class="peace-filters" title="${U.esc(filters.map(fmtPeaceFilter).join(' · '))}">${U.esc(filterLine)}</div>` : ''}
      <div class="peace-foot">
        <div class="peace-actions">
          ${!manual && resolved ? `<button type="button" class="peace-btn" data-peace-bind title="把这套方案固定绑定给当前输出设备">绑定到当前设备</button>` : ''}
          ${!manual ? `<button type="button" class="peace-btn" data-peace-browse>搜索并自选方案</button>` : ''}
          ${!manual && bound ? `<button type="button" class="peace-btn ghost" data-peace-unbind>解除绑定</button>` : ''}
          <button type="button" class="peace-btn ghost" data-peace-rescan>${state.peace.loading ? '读取中…' : '重新扫描'}</button>
          <button type="button" class="peace-btn ghost" data-peace-import>导入方案</button>
        </div>
        <div class="peace-status">${U.esc(statusBits.join(' · '))}${p.enabled && resolved ? ' · 参数均衡已接管音色 EQ（十段均衡与音调增强暂时让位）' : ''}${!p.enabled && resolved ? ' · 开关打开后生效' : ''}</div>
      </div>`;
  }
  function renderPeaceCard() {
    const el = $('#setPeaceCard');
    if (!el) return;
    el.innerHTML = peaceCardMarkup();
    el.classList.toggle('on', ensurePeace().enabled);
  }
  function renderPeaceMini(root) {
    const container = (root && $('#npPeaceMini', root)) || $('#npPeaceMini');
    if (!container) return;
    const p = ensurePeace();
    const peq = resolvePeacePreset();
    container.classList.toggle('on', !!(p.enabled && peq));
    container.innerHTML = p.enabled && peq
      ? `${icon('sliders')}<span>Peace 调音 · ${U.esc(peq.name)}（${(peq.filters || []).length} 段）</span>`
      : (p.enabled ? `${icon('sliders')}<span>Peace 调音已开启，当前设备暂无匹配方案</span>` : '');
    container.hidden = !p.enabled;
  }
  function schedulePeaceOnlineSearch(q, delay = 420) {
    const s = state.peace;
    if (s.searchTimer) { clearTimeout(s.searchTimer); s.searchTimer = 0; }
    const query = String(q || '').trim();
    if (query.length < 2) {
      s.searchSeq += 1;
      s.searchLoading = false;
      s.searchError = '';
      s.results = [];
      s.searchQuery = '';
      s.searchTotal = 0;
      return;
    }
    s.searchTimer = setTimeout(() => {
      s.searchTimer = 0;
      runPeaceOnlineSearch(query).catch(() => {});
    }, delay);
  }
  async function runPeaceOnlineSearch(q) {
    const s = state.peace;
    const query = String(q == null ? s.query : q).trim();
    if (query.length < 2) { renderPeaceResults(); return; }
    if (!api.audio || !api.audio.opraSearch) {
      s.searchError = '当前版本不支持在线方案搜索';
      s.searchLoading = false;
      renderPeaceResults();
      return;
    }
    const seq = ++s.searchSeq;
    s.searchLoading = true;
    s.searchError = '';
    s.searchQuery = query;
    s.results = [];
    s.searchTotal = 0;
    renderPeaceResults();
    let r = null;
    try { r = await api.audio.opraSearch({ query, limit: 36 }); } catch { r = null; }
    if (seq !== s.searchSeq) return;
    s.searchLoading = false;
    if (r && r.ok) {
      s.results = Array.isArray(r.items) ? r.items : [];
      s.searchTotal = Number(r.total) || s.results.length;
      s.searchError = '';
    } else {
      s.results = [];
      s.searchTotal = 0;
      s.searchError = (r && r.error) || '网络不可用';
    }
    if (String(s.query || '').trim() !== query) return;
    renderPeaceResults();
  }
  function applyPeacePreset(preset) {
    if (!preset || !Array.isArray(preset.filters) || !preset.filters.length) return;
    const isOpra = preset.source === 'opra' || String(preset.id || '').startsWith('opra:');
    const copy = {
      id: String(preset.id),
      source: isOpra ? 'opra' : (preset.source === 'import' ? 'import' : (preset.source || 'import')),
      file: String(preset.file || (isOpra ? 'OPRA 在线方案' : '')).slice(0, 120),
      name: String(preset.name || '调音方案').replace(/[\r\n<>]/g, '').trim().slice(0, 100),
      description: String(preset.description || '').replace(/[\r\n<>]/g, '').trim().slice(0, 180),
      device: String(preset.device || '').replace(/[\r\n<>]/g, '').trim().slice(0, 100),
      deviceGuid: preset.deviceGuid || '',
      preamp: Math.max(-30, Math.min(30, Number(preset.preamp) || 0)),
      filters: preset.filters.slice(0, Math.max(1, Engine.PEQ_MAX || 20)).map((f) => ({
        type: f.type || 'peaking',
        freq: Math.max(10, Math.min(24000, Number(f.freq) || 1000)),
        gain: Math.max(-30, Math.min(30, Number(f.gain) || 0)),
        q: Math.max(0.05, Math.min(30, Number(f.q) || 0.7)),
      })),
      test: false,
      lastConfig: false,
    };
    const exists = !!peacePresetById(copy.id);
    // 注意：peacePresetById 内部会规范化 state.settings.peace，必须在它之后再取引用
    const p = ensurePeace();
    if (!exists) {
      const imp = p.imported.filter((x) => x.id !== copy.id);
      imp.push(copy);
      p.imported = imp.slice(-40);
    }
    p.mode = 'manual';
    p.presetId = copy.id;
    p.enabled = true;
    commitPeace(true);
    toast(`已应用「${copy.name}」`, 'ok', null, 2400);
  }
  function bindPeaceEvents(root) {
    if (!root || root.dataset.peaceBound) return;
    root.dataset.peaceBound = '1';
    root.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      if (btn.hasAttribute('data-peace-toggle')) {
        const p = ensurePeace();
        p.enabled = !p.enabled;
        commitPeace(true);
        return;
      }
      const mode = btn.dataset.peaceMode;
      if (mode) {
        const p = ensurePeace();
        p.mode = mode === 'manual' ? 'manual' : 'auto';
        if (p.mode === 'manual' && !p.presetId) {
          const cur = state.peace.resolvedId || '';
          const first = allPeacePresets().find((x) => x.filters && x.filters.length && !x.test);
          const p2 = ensurePeace();
          p2.presetId = cur || (first ? first.id : '');
        }
        commitPeace(true);
        return;
      }
      if (btn.hasAttribute('data-peace-browse')) {
        const cur = state.peace.resolvedId || '';
        const first = allPeacePresets().find((x) => x.filters && x.filters.length && !x.test);
        const p = ensurePeace();
        p.mode = 'manual';
        if (!p.presetId) p.presetId = cur || (first ? first.id : '');
        commitPeace(true);
        setTimeout(() => { const inp = $('#setPeaceCard [data-peace-search]'); if (inp) { try { inp.focus(); } catch { /* ignore */ } } }, 40);
        return;
      }
      if (btn.hasAttribute('data-peace-search-device')) {
        const q = peaceDeviceSearchName(displayOutputDevice());
        state.peace.query = q;
        renderPeaceCard();
        if (q.length >= 2) {
          schedulePeaceOnlineSearch(q, 0);
        }
        const inp = $('#setPeaceCard [data-peace-search]');
        if (inp) { try { inp.focus(); inp.select(); } catch { /* ignore */ } }
        return;
      }
      if (btn.hasAttribute('data-peace-bind')) {
        const dev = displayOutputDevice();
        const pr = resolvePeacePreset(true);
        if (!dev || !pr) { toast('当前没有可绑定的输出设备或方案', 'warn', null, 2600); return; }
        // 注意：resolvePeacePreset 内部会重新规范化 state.settings.peace，必须在它之后再取引用
        const p = ensurePeace();
        const key = deviceGuidOf(dev) || dev.id;
        p.map[key] = pr.id;
        commitPeace(true);
        toast(`已将「${pr.name}」绑定到 ${dev.name}`, 'ok', null, 2800);
        return;
      }
      if (btn.hasAttribute('data-peace-unbind')) {
        const p = ensurePeace();
        const dev = displayOutputDevice();
        if (dev) {
          delete p.map[deviceGuidOf(dev)];
          delete p.map[dev.id];
        }
        commitPeace(true);
        toast('已解除当前设备的调音绑定', 'ok', null, 2200);
        return;
      }
      if (btn.hasAttribute('data-peace-apply')) {
        const id = btn.dataset.peaceApply || '';
        const hit = (state.peace.results || []).find((x) => x.id === id) || peacePresetById(id);
        if (hit) applyPeacePreset(hit);
        return;
      }
      if (btn.hasAttribute('data-peace-rescan')) { scanPeace(true); return; }
      if (btn.hasAttribute('data-peace-import')) { importPeacePresets(); return; }
    });
    root.addEventListener('input', (e) => {
      const inp = e.target.closest('[data-peace-search]');
      if (!inp) return;
      state.peace.query = inp.value;
      renderPeaceResults();
      schedulePeaceOnlineSearch(inp.value, 420);
    });
    root.addEventListener('keydown', (e) => {
      const inp = e.target.closest('[data-peace-search]');
      if (!inp) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        schedulePeaceOnlineSearch(inp.value, 0);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        if (inp.value) { inp.value = ''; state.peace.query = ''; renderPeaceResults(); schedulePeaceOnlineSearch('', 0); }
        else { try { inp.blur(); } catch { /* ignore */ } }
      }
    });
  }
  function commitPeace(persist = true) {
    ensurePeace();
    Engine.setEq(effectiveEqConfig());
    renderEqPanel();
    renderNpFxPanel();
    renderPeaceCard();
    renderDeviceMonitor();
    if (persist) persistSettings({ peace: JSON.parse(JSON.stringify(ensurePeace())) });
  }
  async function scanPeace(showToast = false) {
    const p = ensurePeace();
    if (!api.audio || !api.audio.peaceScan) return;
    state.peace.loading = true;
    renderPeaceCard();
    let r = null;
    try { r = await api.audio.peaceScan({ dir: p.dir || '' }); } catch { r = null; }
    state.peace.loading = false;
    state.peace.loaded = true;
    if (r && r.ok) {
      state.peace.presets = Array.isArray(r.presets) ? r.presets : [];
      state.peace.dirs = Array.isArray(r.dirs) ? r.dirs : [];
      state.peace.error = Array.isArray(r.errors) && r.errors.length ? r.errors.slice(0, 2).join('；') : '';
    } else {
      state.peace.error = '读取本机 Peace 配置失败';
    }
    Engine.setEq(effectiveEqConfig());
    renderEqPanel();
    renderNpFxPanel();
    renderPeaceCard();
    renderDeviceMonitor();
    if (showToast) {
      const n = state.peace.presets.filter((x) => x.filters && x.filters.length).length + p.imported.length;
      toast(n ? `Peace 方案已刷新：共 ${n} 个可用方案` : '未找到 Peace 方案，可点击「导入方案」选择 .peace 或 AutoEQ 文本', n ? 'ok' : 'info', null, 3000);
    }
  }
  async function importPeacePresets() {
    if (!api.audio || !api.audio.peaceImport) return;
    let r = null;
    try { r = await api.audio.peaceImport(); } catch { r = null; }
    if (!r || r.canceled || !r.ok) return;
    const p = ensurePeace();
    const incoming = Array.isArray(r.presets) ? r.presets : [];
    if (!incoming.length) {
      toast((r.errors && r.errors[0]) || '没有可导入的调音方案', 'warn', null, 3400);
      return;
    }
    const byId = new Map(p.imported.map((x) => [x.id, x]));
    for (const x of incoming) if (x && x.id) byId.set(x.id, x);
    p.imported = Array.from(byId.values()).slice(-40);
    p.enabled = true;
    if (p.mode === 'manual' && !p.presetId && incoming[0]) p.presetId = incoming[0].id;
    commitPeace(true);
    const errText = r.errors && r.errors.length ? `；${r.errors[0]}` : '';
    toast(`已导入 ${incoming.length} 个调音方案${errText}`, r.errors && r.errors.length ? 'warn' : 'ok', null, 3200);
  }

  function renderNpFxPanel() {
    if (!state.fxBuilt) return;
    renderFxScope($('#npFxBody'));
  }

  function bindFxEvents(root) {
    if (!root) return;
    const knobDef = (el) => (el ? FX_KNOBS.find((k) => k.key === el.dataset.fxKnob) : null);

    // 旋钮：上下（或左右）拖动调节，松手后防抖持久化
    root.addEventListener('pointerdown', (e) => {
      const knob = e.target.closest('[data-fx-knob]');
      if (!knob || (e.button !== undefined && e.button !== 0)) return;
      const def = knobDef(knob);
      if (!def) return;
      e.preventDefault();
      try { knob.focus({ preventScroll: true }); } catch { /* ignore */ }
      const startVal = Number(ensureEq()[def.key]) || 0;
      const startX = e.clientX, startY = e.clientY;
      let cur = startVal;
      knob.classList.add('dragging');
      document.body.classList.add('fx-knob-dragging');
      const onMove = (ev) => {
        const dy = startY - ev.clientY;
        const dx = ev.clientX - startX;
        const sens = ev.shiftKey ? 0.28 : 1;
        const delta = (dy + dx * 0.25) * ((def.max - def.min) / 170) * sens;
        const next = Math.round(Math.max(def.min, Math.min(def.max, startVal + delta)));
        if (next !== cur) {
          cur = next;
          setEqExt(def.key, next);
        }
      };
      const onUp = () => {
        knob.classList.remove('dragging');
        document.body.classList.remove('fx-knob-dragging');
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });

    // 双击旋钮归零
    root.addEventListener('dblclick', (e) => {
      const knob = e.target.closest('[data-fx-knob]');
      const def = knobDef(knob);
      if (!def) return;
      setEqExt(def.key, 0);
    });

    // 滚轮：每格 2（按住 Shift 为 1）
    root.addEventListener('wheel', (e) => {
      const knob = e.target.closest('[data-fx-knob]');
      const def = knobDef(knob);
      if (!def) return;
      e.preventDefault();
      const dir = e.deltaY < 0 ? 1 : -1;
      const cur = Number(ensureEq()[def.key]) || 0;
      setEqExt(def.key, cur + dir * (e.shiftKey ? def.step : def.step * 2));
    }, { passive: false });

    // 键盘：方向键步进、PageUp/Down 大步进、Home/End 到端点
    root.addEventListener('keydown', (e) => {
      const knob = e.target.closest('[data-fx-knob]');
      const def = knobDef(knob);
      if (!def) return;
      const cur = Number(ensureEq()[def.key]) || 0;
      const big = e.shiftKey ? 10 : 4;
      let next = cur;
      switch (e.key) {
        case 'ArrowUp': case 'ArrowRight': next = cur + def.step; break;
        case 'ArrowDown': case 'ArrowLeft': next = cur - def.step; break;
        case 'PageUp': next = cur + big; break;
        case 'PageDown': next = cur - big; break;
        case 'Home': next = def.min; break;
        case 'End': next = def.max; break;
        default: return;
      }
      e.preventDefault();
      setEqExt(def.key, next);
    });

    // 按钮（开关 / 预设 / 限幅 / 重置）
    root.addEventListener('click', (e) => {
      const preset = e.target.closest('[data-fx-preset]');
      if (preset) {
        setEqPreset(preset.dataset.fxPreset);
        return;
      }
      const btn = e.target.closest('button');
      if (!btn) return;
      if (btn.hasAttribute('data-fx-toggle')) setEqEnabled(!ensureEq().enabled);
      else if (btn.hasAttribute('data-fx-limiter')) setEqExtLimiter(ensureEq().limiter === false);
      else if (btn.hasAttribute('data-fx-reset')) {
        resetEq();
        toast('音效已重置');
      }
    });

    // 滑块（十段均衡推子 / 前级）
    root.addEventListener('input', (e) => {
      const band = e.target.closest('[data-fx-band]');
      if (band) {
        setEqBand(Number(band.dataset.fxBand), Number(band.value));
      } else if (e.target.closest('[data-fx-preamp]')) {
        setEqPreamp(Number(e.target.value));
      }
    });
  }

  function commitEq(persist = true) {
    eqRev++;
    const eq = ensureEq();
    Engine.setEq(effectiveEqConfig());
    renderEqPanel();
    renderNpFxPanel();
    if (persist) {
      clearTimeout(commitEq.timer);
      commitEq.timer = setTimeout(() => {
        commitEq.timer = 0;
        persistSettings({ eq: JSON.parse(JSON.stringify(ensureEq())) });
      }, 240);
    }
  }

  function setEqEnabled(on) {
    ensureEq().enabled = !!on;
    commitEq(true);
  }

  function setEqPreset(name) {
    const eq = ensureEq();
    const preset = Engine.PRESETS[name];
    if (!preset) return;
    eq.preset = name;
    eq.bands = preset.bands.slice();
    commitEq(true);
  }

  function setEqBand(i, val) {
    const eq = ensureEq();
    eq.bands[i] = Math.max(-12, Math.min(12, Math.round(Number(val) || 0)));
    const pr = Engine.PRESETS[eq.preset];
    if (!pr || pr.bands.some((v, idx) => v !== eq.bands[idx])) eq.preset = 'custom';
    commitEq(true);
  }

  function setEqPreamp(val) {
    ensureEq().preamp = Math.max(-12, Math.min(12, Number(val) || 0));
    commitEq(true);
  }

  function resetEq() {
    const eq = ensureEq();
    eq.preset = 'flat';
    eq.bands = Array.from({ length: Engine.BANDS.length }, () => 0);
    eq.preamp = 0;
    eq.sub = 0;
    eq.bass = 0;
    eq.clarity = 0;
    eq.treble = 0;
    eq.air = 0;
    eq.stereo = 0;
    eq.reverb = 0;
    eq.balance = 0;
    eq.limiter = true;
    commitEq(true);
  }

  /* ----- 音频输出设备 ----- */
  function fmtRate(sr) {
    if (!sr) return '';
    return `${(sr / 1000).toFixed(1).replace(/\.0$/, '')}kHz`;
  }
  function fmtDevSpec(d) {
    const p = [];
    if (d.sampleRate) p.push(`${fmtRate(d.sampleRate)}/${d.bits}bit`);
    if (d.channels) p.push(`${d.channels} 声道`);
    return p.join(' · ');
  }
  function deviceKindLabel(d) {
    return DEVICE_KIND_LABEL[d.kind] || '其他';
  }
  function findDevice(id) {
    return state.devices.find((d) => d.id === id) || null;
  }
  function defaultDevice() {
    return state.devices.find((d) => d.default) || state.devices[0] || null;
  }
  function selectedDevice() {
    return state.settings.outputDeviceId ? findDevice(state.settings.outputDeviceId) : null;
  }
  function displayOutputDevice() {
    return selectedDevice() || defaultDevice();
  }
  function deviceIconFor(dev) {
    if (!dev) return 'speaker';
    if (dev.kind === 'usb') return 'usb';
    if (dev.kind === 'bluetooth') return 'headset';
    if (dev.kind === 'builtin' && /耳机|headphone|earphone/i.test(String(dev.name || ''))) return 'headset';
    return 'speaker';
  }
  /** v6.0 设备监听：把当前正在发声的输出设备显示在播放栏与播放页 */
  function renderDeviceMonitor() {
    const sel = selectedDevice();
    const dev = sel || defaultDevice();
    const mode = state.together.role ? '一起听共享' : (state.settings.exclusive ? '独占直通' : '共享输出');
    const ic = deviceIconFor(dev);
    const pb = $('#pbDevice');
    if (pb) {
      pb.hidden = !dev;
      if (dev) {
        const nm = $('#pbDeviceName');
        if (nm) nm.textContent = dev.name;
        const pic = $('#pbDeviceIc');
        if (pic && pic.dataset.ic !== ic) { pic.dataset.ic = ic; pic.innerHTML = icon(ic); }
        const src = sel ? '手动指定' : '系统默认';
        pb.title = `当前输出设备：${dev.name}\n${src} · ${mode}${dev.kind ? ` · ${deviceKindLabel(dev)}` : ''}\n点击切换输出设备`;
        pb.classList.toggle('excl', !!state.settings.exclusive && !state.together.role);
      }
    }
    const np = $('#npDevice');
    if (np) {
      np.hidden = !dev;
      if (dev) {
        const nm = $('#npDeviceName');
        if (nm) nm.textContent = `正在使用 ${dev.name}`;
        const src = $('#npDeviceSrc');
        if (src) src.textContent = `${sel ? '手动指定' : '系统默认'} · ${mode}`;
        const nic = $('#npDeviceIc');
        if (nic && nic.dataset.ic !== ic) { nic.dataset.ic = ic; nic.innerHTML = icon(ic); }
      }
    }
  }

  /* ----- v5.50：多声道输出布局（共享跟随 Windows 扬声器配置；独占由 SonaAudio 直通 4.0 / 5.1 / 7.1） ----- */
  const CHANNEL_LAYOUTS = ['auto', 'stereo', 'quad', 'surround51', 'surround71'];
  function channelLayoutDef(layout) {
    switch (layout) {
      case 'stereo':
        return { label: '2.0 立体声', short: '2.0', channels: 2, desc: '强制立体声（FL / FR）。独占输出按 2.0 立体声格式直通；共享输出随系统立体声混音。' };
      case 'quad':
        return { label: '4.0 四声道', short: '4.0', channels: 4, desc: '4.0 四声道：独占输出时立体声源经矩阵上混为 FL / FR / BL / BR 后直通声卡；共享输出需在 Windows 扬声器配置中选择 4.0。' };
      case 'surround51':
        return { label: '5.1 环绕', short: '5.1', channels: 6, desc: '5.1 环绕：独占输出时上混为 FL / FR / C / LFE / BL / BR 并直通声卡；共享输出需在 Windows 扬声器配置中选择 5.1。' };
      case 'surround71':
        return { label: '7.1 环绕', short: '7.1', channels: 8, desc: '7.1 环绕：独占输出时上混为 FL / FR / C / LFE / BL / BR / SL / SR 并直通声卡；共享输出需在 Windows 扬声器配置中选择 7.1。' };
      default:
        return { label: '自动', short: '自动', channels: 0, desc: '自动：共享输出跟随 Windows 扬声器配置；独占输出按设备能力选择 4.0 / 5.1 / 7.1 或立体声，多声道不可用时回退立体声。' };
    }
  }
  function channelLayoutChannels(layout) {
    return channelLayoutDef(layout).channels;
  }
  function channelLayoutDesc(layout) {
    return channelLayoutDef(layout).desc;
  }
  function channelLayoutName(channels) {
    const ch = Number(channels) || 0;
    if (ch === 8) return '7.1 环绕';
    if (ch === 6) return '5.1 环绕';
    if (ch === 4) return '4.0 四声道';
    if (ch === 2) return '2.0 立体声';
    if (ch === 1) return '单声道';
    return `${ch} 声道`;
  }

  /* ----- 壁纸引擎联动（v5.31：独占模式的系统媒体会话 + 音频镜像） ----- */
  function mirrorRank(d) {
    const n = String(d.name || '');
    if (/Steam Streaming Speakers/i.test(n)) return 0;
    if (/NVIDIA Broadcast/i.test(n)) return 1;
    if (/CABLE|VB-?Audio|Virtual|虚拟/i.test(n)) return 2;
    if (/Steam Streaming Microphone/i.test(n)) return 9;
    return 5;
  }
  /** 可用的镜像设备：2 声道以上的虚拟输出设备，且不能是独占输出本身 */
  function mirrorCandidates() {
    const ex = displayOutputDevice();
    return state.devices
      .filter((d) => d && d.id && d.kind === 'virtual' && (d.channels || 0) >= 2 && (!ex || d.id !== ex.id))
      .map((d) => ({ d, rank: mirrorRank(d) }))
      .sort((a, b) => a.rank - b.rank);
  }
  /** 本次独占播放实际使用的镜像设备 id；关闭联动、或没有可用虚拟设备时返回空串 */
  function mirrorDeviceForExclusive() {
    if (state.settings.weMirror === false) return '';
    const ex = displayOutputDevice();
    const picked = state.settings.mirrorDeviceId ? findDevice(state.settings.mirrorDeviceId) : null;
    if (picked && picked.kind === 'virtual' && (!ex || picked.id !== ex.id)) return picked.id;
    const c = mirrorCandidates();
    return c.length ? c[0].d.id : '';
  }
  /** 交给 SonaAudio 发布到系统媒体会话的曲目信息 */
  function exclusiveMetaFor(song) {
    if (!song) return null;
    const cover = song.cover || song.coverFile ? U.coverSrc(song) : '';
    return {
      title: String(song.title || ''),
      artist: String(song.artist || ''),
      album: song.album && song.album !== '哔哩哔哩视频' ? String(song.album) : '',
      cover: cover && cover !== 'PLACEHOLDER' && /^https?:\/\//i.test(cover) ? cover : '',
    };
  }

  async function loadChromiumSinks() {
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
        state.chromiumSinks = [];
        return state.chromiumSinks;
      }
      const list = await navigator.mediaDevices.enumerateDevices();
      state.chromiumSinks = list.filter((d) => d.kind === 'audiooutput');
    } catch {
      state.chromiumSinks = [];
    }
    return state.chromiumSinks;
  }

  function normName(s) {
    // Chromium 的音频设备名会带 "Default - " / "Communications - " 前缀和 " (3302:339e)" 设备编号后缀
    return String(s || '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase()
      .replace(/^(default|communications)\s*-\s*/i, '')
      .replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, '')
      .trim();
  }

  function chromiumSinkIdFor(nativeDevice) {
    if (!nativeDevice) return '';
    const target = normName(nativeDevice.name);
    const cands = (state.chromiumSinks || []).filter(
      (d) => d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications' && normName(d.label) === target
    );
    // 同名多条（Default / Communications / 设备本身）时取不带前缀的那条
    const hit = cands.find((d) => !/^(default|communications)\s*-/i.test(String(d.label || '').trim())) || cands[0];
    return hit ? hit.deviceId : '';
  }

  async function resolveSelectedSinkId() {
    const dev = selectedDevice();
    let sinkId = chromiumSinkIdFor(dev);
    if (dev && !sinkId) {
      await loadChromiumSinks();
      sinkId = chromiumSinkIdFor(dev);
    }
    return { dev, sinkId };
  }

  async function applySharedSink(showToast) {
    const { dev, sinkId } = await resolveSelectedSinkId();
    if (dev && !sinkId) {
      if (showToast) toast(`共享模式下未能定位「${dev.name}」，仍使用系统默认输出`, 'warn', null, 3400);
      await Engine.setSink('');
      return;
    }
    const r = await Engine.setSink(sinkId);
    if (r && r.ok === false && showToast) {
      toast(r.unsupported ? '当前内核不支持共享模式切换输出设备，可改用独占输出' : r.message || '切换输出设备失败', 'warn', null, 3400);
    }
  }

  /** v5.76：一起听听众端的远端音频 <audio> 输出设备与「设置 → 输出设备」保持一致 */
  async function applyTogetherGuestSink(showToast) {
    const a = state.together.audio;
    if (!a) return false;
    if (typeof a.setSinkId !== 'function') {
      if (showToast) toast('当前内核不支持切换一起听输出设备，声音将从系统默认设备输出', 'warn', null, 3000);
      return false;
    }
    try {
      const { dev, sinkId } = await resolveSelectedSinkId();
      if (dev && !sinkId) {
        if (showToast) toast(`未能定位「${dev.name}」，一起听声音将从系统默认设备输出`, 'warn', null, 3200);
      }
      await a.setSinkId(sinkId || '');
      return true;
    } catch {
      // v5.78：切换失败时显式回退系统默认输出，避免远端音频停留在无效/静默设备
      try { await a.setSinkId(''); } catch { /* ignore */ }
      if (showToast) toast('一起听声音无法切换到所选设备，已回退到系统默认输出', 'warn', null, 3200);
      return false;
    }
  }

  async function refreshDevices() {
    try {
      const r = await api.audio.devices();
      if (r && r.ok && r.available) {
        state.devices = r.devices || [];
        state.devicesLoaded = true;
        state.devicesError = '';
      } else {
        state.devices = [];
        state.devicesLoaded = false;
        state.devicesError = '未找到独占输出组件（SonaAudio.exe）';
      }
    } catch {
      state.devices = [];
      state.devicesLoaded = false;
      state.devicesError = '读取系统音频设备失败';
    }
    // 已选设备被拔掉：回到系统默认
    if (state.settings.outputDeviceId && !findDevice(state.settings.outputDeviceId)) {
      state.settings.outputDeviceId = '';
      persistSettings({ outputDeviceId: '' });
      applySharedSink(false);
    }
    if (state.settings.mirrorDeviceId && !findDevice(state.settings.mirrorDeviceId)) {
      state.settings.mirrorDeviceId = '';
      persistSettings({ mirrorDeviceId: '' });
    }
    renderSettingsOutput();
    renderDeviceMonitor();
    // v6.0：输出设备变化后重新解析 Peace 自动匹配，并立即切换参数均衡
    const before = state.peace.resolvedId || '';
    const now = resolvePeacePreset();
    if ((now ? now.id : '') !== before) {
      Engine.setEq(effectiveEqConfig());
      renderPeaceCard();
      renderNpFxPanel();
    }
    return state.devices;
  }

  function renderSettingsOutput() {
    if (!state.eqBuilt) return;
    const inRoom = !!state.together.role;
    const sel = selectedDevice();
    const dev = sel || defaultDevice();
    const nameEl = $('#setDeviceName');
    if (nameEl) nameEl.textContent = sel ? sel.name : '系统默认';
    const descEl = $('#setDeviceDesc');
    if (descEl) {
      if (!state.devicesLoaded && !state.devicesError) descEl.textContent = '正在读取系统音频输出设备…';
      else if (state.devicesError) descEl.textContent = `${state.devicesError}，当前仅支持共享输出。`;
      else descEl.textContent = inRoom
        ? '一起听期间统一使用共享输出以保证听众端有声音；输出设备、音量与音效仍只影响本机。'
        : '选择从哪个声卡发声；默认跟随 Windows 当前的播放设备。独占输出时，音频只送往这里选定的设备。';
    }
    // v5.50：声道布局分段控件
    const curLayout = CHANNEL_LAYOUTS.includes(state.settings.channelLayout) ? state.settings.channelLayout : 'auto';
    const chSeg = $('#setChannelLayout');
    if (chSeg) {
      chSeg.querySelectorAll('button[data-ch]').forEach((b) => {
        const on = b.dataset.ch === curLayout;
        b.classList.toggle('active', on);
        b.setAttribute('aria-checked', String(on));
      });
    }
    const chDesc = $('#setChannelDesc');
    if (chDesc) chDesc.textContent = channelLayoutDesc(curLayout);
    const exBtn = $('#setExclusive');
    if (exBtn) {
      const on = !!state.settings.exclusive && !inRoom;
      exBtn.classList.toggle('on', on);
      exBtn.setAttribute('aria-checked', String(on));
      exBtn.disabled = inRoom || (!state.devicesLoaded && !state.settings.exclusive);
      exBtn.title = inRoom ? '一起听期间统一使用共享输出，退出房间后可开启独占直通' : '开启 / 关闭独占输出';
    }
    const tag = $('#setExclusiveTag');
    if (tag) {
      tag.classList.toggle('armed', !!state.settings.exclusive && !inRoom);
      tag.classList.toggle('live', !!state.exclusiveActive && !inRoom);
    }
    const status = $('#outStatus');
    const textEl = $('#outStatusText');
    const metaEl = $('#outStatusMeta');
    if (status && textEl) {
      const info = state.exInfo;
      let text = '';
      let meta = dev ? dev.name : '';
      if (inRoom) {
        text = '一起听中 · 共享输出（统一）';
      } else if (state.exclusiveActive && info && info.native && info.mode === 'shared') {
        text = info.sampleRate
          ? `原生解码直出 · ${fmtRate(info.sampleRate)} / ${info.bits}bit · ${channelLayoutName(info.channels)}`
          : '原生解码直出';
        meta = info.device || meta;
      } else if (state.settings.exclusive) {
        if (state.exclusiveActive && info && info.sampleRate) {
          text = `独占直通中 · ${fmtRate(info.sampleRate)} / ${info.bits}bit · ${channelLayoutName(info.channels)}${info.upmix ? ' · 上混' : ''}`;
          meta = info.device || meta;
        } else if (state.exclusiveActive) {
          text = '独占直通中';
        } else {
          text = '独占输出已开启 · 等待播放';
        }
      } else {
        text = '共享输出 · 经过 Windows 混音器';
      }
      status.classList.toggle('live', !inRoom && !!state.exclusiveActive);
      status.classList.toggle('armed', !inRoom && !!state.settings.exclusive);
      textEl.textContent = text;
      if (metaEl) metaEl.textContent = meta;
    }
    const note = $('#outNote');
    if (note) {
      if (inRoom) {
        note.textContent = '一起听期间统一使用共享输出，独占直通暂时关闭；音效、音量与输出设备只影响本机，退出房间后自动恢复你的独占设置。';
      } else if (state.devicesError) note.textContent = state.devicesError;
      else if (!dev) note.textContent = '未发现可用的音频输出设备';
      else {
        const bits = [dev.kind ? deviceKindLabel(dev) : '', fmtDevSpec(dev)].filter(Boolean).join(' · ');
        note.textContent = `当前设备：${dev.name} · ${bits}${dev.default ? ' · Windows 默认设备' : ''}。`;
      }
    }

    // v5.31：壁纸引擎联动
    const weOn = state.settings.weMirror !== false;
    const weBtn = $('#setWeMirror');
    if (weBtn) {
      weBtn.classList.toggle('on', weOn);
      weBtn.setAttribute('aria-checked', String(weOn));
      weBtn.disabled = !state.devicesLoaded && !state.settings.exclusive;
    }
    const cands = mirrorCandidates();
    const pickedMirror = state.settings.mirrorDeviceId ? findDevice(state.settings.mirrorDeviceId) : null;
    const autoMirror = cands.length ? cands[0].d : null;
    const mirrorDev = pickedMirror || autoMirror;
    const mNameEl = $('#setMirrorName');
    if (mNameEl) {
      mNameEl.textContent = pickedMirror ? pickedMirror.name : (autoMirror ? `自动 · ${autoMirror.name}` : '自动选择');
      mNameEl.title = mirrorDev ? mirrorDev.name : '';
    }
    const mDescEl = $('#setMirrorDesc');
    if (mDescEl) {
      mDescEl.textContent = state.settings.exclusive
        ? '独占播放的同一份音频会同步镜像到这台虚拟输出设备，供壁纸引擎采集频谱；选择「自动」时优先 Steam Streaming Speakers / NVIDIA Broadcast。'
        : '仅在独占输出时使用；共享输出时壁纸引擎直接采集系统声音，无需镜像。';
    }
    const weHint = $('#weHint');
    if (weHint) {
      weHint.classList.toggle('live', !!(state.settings.exclusive && state.exclusiveActive && weOn && mirrorDev));
      if (!state.settings.exclusive) {
        weHint.textContent = '共享输出：Windows 媒体控件与壁纸引擎会直接识别到 Fairy Music 的歌曲信息与声音，无需额外设置。';
      } else if (!weOn) {
        weHint.textContent = '已关闭联动：独占播放时壁纸引擎将收不到歌曲信息与频谱。';
      } else if (!mirrorDev) {
        weHint.textContent = '独占输出已开启，但未找到可用的虚拟输出设备（2 声道以上）。媒体信息仍会识别；音频频谱需安装或启用虚拟声卡（如 Steam Streaming Speakers、VB-Cable）后在壁纸引擎中采集。';
      } else {
        const info = state.exclusiveActive ? state.exInfo : null;
        const stateText = info && info.mirror
          ? (info.smtc ? '媒体会话与音频镜像已接管' : '音频镜像已接管')
          : (info ? '当前曲目以共享方式播放' : '开始播放后自动接管');
        weHint.textContent = `独占输出时：壁纸引擎「设置 → 常规 → 媒体 → 音频记录设备」请选择「${mirrorDev.name}」，媒体集成会自动识别歌曲信息。${stateText}。`;
      }
    }
  }

  function openMirrorMenu() {
    const btn = $('#setMirrorBtn');
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const selId = state.settings.mirrorDeviceId || '';
    const cands = mirrorCandidates();
    const autoName = cands.length ? cands[0].d.name : '';
    const items = [{
      icon: 'speaker',
      label: '自动选择',
      meta: autoName ? `优先 · ${autoName}` : '未发现虚拟设备',
      checked: !selId,
      fn: () => changeMirrorDevice(''),
    }];
    if (cands.length) items.push({ sep: true });
    for (const { d } of cands) {
      const meta = [fmtRate(d.sampleRate), '虚拟输出'].filter(Boolean).join(' · ');
      items.push({ icon: 'speaker', label: d.name, meta, checked: selId === d.id, fn: () => changeMirrorDevice(d.id) });
    }
    if (!cands.length) {
      items.push({ sep: true });
      items.push({ icon: 'info', label: '未发现可用的虚拟输出设备（需 2 声道以上）', fn: () => {} });
    }
    openMenu(rect.right - 330, rect.bottom + 6, items);
  }

  async function changeMirrorDevice(id) {
    id = id || '';
    if (id === (state.settings.mirrorDeviceId || '')) return;
    state.settings.mirrorDeviceId = id;
    renderSettingsOutput();
    await persistSettings({ mirrorDeviceId: id });
    const dev = id ? findDevice(id) : null;
    if (state.settings.exclusive && state.exclusiveActive && state.current && state.currentStream) {
      const pos = state.currentTime || 0;
      const playing = state.wantPlay || state.isPlaying;
      loadCurrent(playing, { resumeAt: pos });
    }
    toast(`音频镜像设备已设为${dev ? `「${dev.name}」` : '自动选择'}`, 'ok', null, 2400);
  }

  async function toggleWeMirror(on) {
    on = !!on;
    if ((state.settings.weMirror !== false) === on) return;
    state.settings.weMirror = on;
    renderSettingsOutput();
    await persistSettings({ weMirror: on });
    renderSettingsOutput();
    if (state.settings.exclusive && state.exclusiveActive && state.current && state.currentStream) {
      const pos = state.currentTime || 0;
      const playing = state.wantPlay || state.isPlaying;
      loadCurrent(playing, { resumeAt: pos });
    }
    toast(
      on ? '独占输出时会继续向壁纸引擎提供歌曲信息与音频频谱' : '已关闭独占模式下的壁纸引擎联动',
      'ok', null, 2600
    );
  }

  /** v5.50：切换声道布局（独占正在播放时立即按新布局重新打开独占流） */
  async function setChannelLayout(layout) {
    if (!CHANNEL_LAYOUTS.includes(layout)) layout = 'auto';
    if ((state.settings.channelLayout || 'auto') === layout) return;
    state.settings.channelLayout = layout;
    renderSettingsOutput();
    await persistSettings({ channelLayout: layout });
    renderSettingsOutput();
    const def = channelLayoutDef(layout);
    if (state.settings.exclusive && state.exclusiveActive && state.current && state.currentStream) {
      const pos = state.currentTime || 0;
      const playing = state.wantPlay || state.isPlaying;
      loadCurrent(playing, { resumeAt: pos });
      toast(`声道布局已切换为 ${def.label}，正在按新布局重新打开独占输出`, 'ok', null, 2800);
    } else if (layout !== 'auto' && layout !== 'stereo' && !state.settings.exclusive) {
      toast(`已选择 ${def.label}：开启「独占输出」后立即按该声道布局直通；共享输出请把 Windows 扬声器配置设为相同声道`, 'info', null, 4600);
    } else {
      toast(`声道布局已设为 ${def.label}`, 'ok', null, 2200);
    }
  }

  function openDeviceMenu(anchor) {
    const btn = anchor || $('#setDeviceBtn');
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const selId = state.settings.outputDeviceId || '';
    const items = [{ icon: 'speaker', label: '系统默认（跟随 Windows）', checked: !selId, fn: () => changeOutputDevice('') }];
    if (state.devices.length) items.push({ sep: true });
    for (const d of state.devices) {
      const tags = [];
      if (d.default) tags.push('默认');
      if (d.kind === 'usb') tags.push('USB');
      else if (d.kind === 'bluetooth') tags.push('蓝牙');
      const meta = [fmtRate(d.sampleRate), tags.join(' ')].filter(Boolean).join(' · ');
      items.push({ icon: 'speaker', label: d.name, meta, checked: selId === d.id, fn: () => changeOutputDevice(d.id) });
    }
    if (!state.devices.length) {
      items.push({ sep: true });
      items.push({ icon: 'info', label: state.devicesError || '未发现可用的输出设备', fn: () => {} });
    }
    if (anchor && anchor.id === 'pbDevice') openMenu(rect.right - 330, rect.top - 10, items);
    else openMenu(rect.right - 330, rect.bottom + 6, items);
  }

  async function changeOutputDevice(id) {
    id = id || '';
    if (id === (state.settings.outputDeviceId || '')) return;
    state.settings.outputDeviceId = id;
    renderSettingsOutput();
    renderDeviceMonitor();
    await persistSettings({ outputDeviceId: id });
    const dev = displayOutputDevice();
    const label = dev ? `「${dev.name}」` : '系统默认设备';
    if (state.settings.exclusive) {
      // 独占模式：正在播放或已加载曲目时，用新设备从当前位置重新打开
      if (state.current && state.currentStream) {
        const pos = state.currentTime || 0;
        const playing = state.wantPlay || state.isPlaying;
        loadCurrent(playing, { resumeAt: pos });
      }
      toast(`输出设备已切换为${label}`, 'ok', null, 2200);
    } else {
      await applySharedSink(true);
      // v5.76：听众端远端音频走独立 <audio>，需同步切换它的输出设备
      if (state.together.role === 'guest' || (state.together.role === 'host' && state.together.guestDj)) await applyTogetherGuestSink(true);
      toast(`输出设备已切换为${label}`, 'ok', null, 2200);
    }
  }

  async function toggleExclusive(on) {
    on = !!on;
    // v5.76：一起听期间统一使用共享输出（独占会绕过 WebAudio 音频捕获，导致听众无声）
    if (on && state.together.role) {
      toast('一起听期间统一使用共享输出，退出房间后才能开启独占直通', 'info', null, 3200);
      renderSettingsOutput();
      updateExclusiveBadge();
      return;
    }
    if (on) {
      if (!state.devicesLoaded) await refreshDevices();
      if (!state.devicesLoaded) {
        toast(state.devicesError || '未找到可用的输出设备信息，无法开启独占输出', 'warn', null, 3200);
        renderSettingsOutput();
        return;
      }
    }
    const prev = !!state.settings.exclusive;
    if (prev === on) return;
    state.settings.exclusive = on;
    renderSettingsOutput();
    updateExclusiveBadge();
    await persistSettings({ exclusive: on });
    renderSettingsOutput();
    updateExclusiveBadge();
    if (on) {
      toast('已开启独占输出：播放时将绕过 Windows 混音器，直接驱动所选声卡', 'ok', null, 3200);
      if (state.current && state.currentStream) {
        const pos = state.currentTime || 0;
        const playing = state.wantPlay || state.isPlaying;
        loadCurrent(playing, { resumeAt: pos });
      }
    } else {
      if (state.exclusiveActive || state.exInfo) {
        const pos = state.currentTime || 0;
        const playing = state.wantPlay || state.isPlaying;
        await stopExclusive();
        if (state.current && state.currentStream) loadCurrent(playing, { resumeAt: pos });
      }
      toast('已关闭独占输出，恢复共享播放', 'info', null, 2400);
    }
    renderSettings();
  }

  /* ------------------------------------------------------------------ 我的音乐 / 平台账号 */
  function acctOf(platform) {
    return (state.accounts && state.accounts[platform]) || { platform, loggedIn: false };
  }
  function loggedPlatforms() {
    return PLATFORM_ORDER.filter((p) => acctOf(p).loggedIn);
  }
  function setAccounts(map) {
    const prev = state.accounts || {};
    const acctSig = (m) => PLATFORM_ORDER.map((p) => (m && m[p] && m[p].loggedIn ? String(m[p].uid || m[p].nickname || '1') : '-')).join('|');
    const prevSig = acctSig(prev);
    if (map && typeof map === 'object') {
      for (const pf of LIKE_PLATFORMS) {
        const a = prev[pf] || {};
        const b = map[pf] || {};
        if (!!a.loggedIn !== !!b.loggedIn || (a.uid && b.uid && String(a.uid) !== String(b.uid))) {
          state.platformLikes[pf] = new Map();
        }
      }
      state.accounts = map;
    }
    // v5.33：登录状态 / 账号变化 → 首页与猜你喜欢缓存作废，重绘时重新拉取
    const acctChanged = !!(map && acctSig(map) !== prevSig);
    if (acctChanged) {
      state.homeFeed = null;
      state.homeLoading = false;
      state.homeSeq++;
      state.homeError = '';
      state.maybeLike = null;
      state.maybeLikeLoading = false;
      state.maybeLikeSeq++;
      state.maybeLikeError = '';
    }
    updateAccountBadge();
    renderAccountsSummary();
    updatePlatformLikeUI();
    refreshAllRowStates();
    if (acctChanged) {
      if (state.route === 'home' && typeof renderHomeView === 'function') renderHomeView();
      const ml = $('#maybeLikeBox');
      if (ml && state.route === 'search' && !state.keyword.trim()) {
        ml.innerHTML = maybeLikeHTML();
        wireMaybeLike(ml);
        loadMaybeLike(false);
      }
    }
    const cur = state.current;
    if (cur && likePlatform(cur) && acctOf(likePlatform(cur)).loggedIn) {
      ensurePlatformLike(cur).catch(() => {});
    }
  }
  /* v5.21：侧栏平台入口随登录状态动态出现 / 消失（登录平台签名变化时重绘侧栏） */
  let navAcctSig = null;
  function updateAccountBadge() {
    const sig = loggedPlatforms().join(',');
    if (sig === navAcctSig) return;
    navAcctSig = sig;
    renderNav();
  }

  function acctCardHTML(p) {
    const info = PLATFORM_ACCOUNT_INFO[p];
    const a = acctOf(p);
    if (a.loggedIn) {
      const avatar = a.avatar ? `<img class="acct-avatar" src="${U.esc(U.imgProxy(a.avatar, p))}" alt="" data-fallback="1" draggable="false">` : `<span class="acct-avatar acct-avatar-ph" style="--pc:${info.color}">${U.esc((a.nickname || info.name).slice(0, 1))}</span>`;
      const badges = [];
      if (a.vip) badges.push(`<span class="acct-vip"><span class="acct-vip-ic">${icon('crown')}</span>${U.esc(a.vipLabel || '会员')}</span>`);
      if (a.verified === false) badges.push('<span class="acct-vip acct-vip-soft">凭证已保存</span>');
      return `<div class="acct-card is-on" data-platform="${p}" style="--pc:${info.color}">
        <div class="acct-card-top">
          <span class="acct-dot"></span><span class="acct-card-name">${U.esc(info.name)}</span>
          <span class="acct-on-tag">已关联</span>
        </div>
        <div class="acct-profile">
          ${avatar}
          <div class="acct-profile-main">
            <div class="acct-nick">${U.esc(a.nickname || '已关联账号')}</div>
            <div class="acct-badges">${badges.join('')}</div>
          </div>
        </div>
        <div class="acct-actions">
          <button class="btn btn-sm" data-act="acct-open" data-platform="${p}" data-icon="link">切换账号</button>
          <button class="btn btn-sm btn-quiet" data-act="acct-logout" data-platform="${p}" data-icon="logout">断开</button>
        </div>
      </div>`;
    }
    const methodLabel = info.methods.includes('enable') ? '启用' : info.methods.includes('web') ? '官方登录 / Cookie 关联' : info.methods.includes('qr') ? '扫码或 Cookie 关联' : 'Cookie 关联';
    const methodIcon = info.methods.includes('enable') ? 'check' : info.methods.includes('qr') ? 'qr' : 'link';
    return `<div class="acct-card" data-platform="${p}" style="--pc:${info.color}">
      <div class="acct-card-top">
        <span class="acct-dot"></span><span class="acct-card-name">${U.esc(info.name)}</span>
        <span class="acct-off-tag">未关联</span>
      </div>
      <div class="acct-card-desc">${U.esc(info.hint)}</div>
      <div class="acct-actions">
        <button class="btn btn-accent btn-sm" data-act="acct-open" data-platform="${p}" data-icon="${methodIcon}">${methodLabel}</button>
      </div>
    </div>`;
  }

  /* 心动电波目前支持的平台（QQ 音乐暂无稳定接口） */
  const PICK_RADIO_PLATFORMS = ['netease', 'kugou', 'bilibili'];
  const PICK_DESC = {
    netease: { daily: '根据你的音乐口味量身定制 · 每天 30 首', radio: '以红心歌单与当前歌曲为电波源，持续接收合拍的歌' },
    qq: { daily: '「今日私享」· 每天为你准备的歌单' },
    kugou: { daily: '酷狗每日推荐 · 每天更新', radio: '猜你喜欢 · 根据你的口味持续推荐' },
    bilibili: { daily: '首页推荐 · 越刷越懂你', radio: '沿着相关推荐一路听下去' },
    qishui: { daily: '汽水每日推荐 · 根据你的口味每天更新' },
  };

  function myPlatformInfo() {
    const p = U.PLATFORMS[state.myPlatform] ? state.myPlatform : 'netease';
    return PLATFORM_ACCOUNT_INFO[p] || PLATFORM_ACCOUNT_INFO.netease;
  }

  function updateMyToolbar() {
    $$('#myTabs button').forEach((b) => b.classList.toggle('active', b.dataset.mytab === state.myTab));
    $$('#myViewToggle button').forEach((b) => b.classList.toggle('active', b.dataset.myview === state.myView));
    const toggle = $('#myViewToggle');
    if (toggle) toggle.hidden = state.myTab !== 'playlists';
    const head = $('#myListHead');
    if (head) head.textContent = state.myTab === 'artists' ? '歌手' : state.myTab === 'albums' ? '专辑' : '歌单';
    // v5.32：歌手分类下显示歌手搜索框；v5.63：专辑分类下显示专辑搜索框与专辑排序
    const isAlbums = state.myTab === 'albums';
    const searchable = state.myTab === 'artists' || isAlbums;
    const sw = $('#myArtistSearchWrap');
    if (sw) sw.hidden = !searchable;
    const inp = $('#myArtistSearch');
    const activeKw = isAlbums ? (state.myAlbumKw || '') : (state.myArtistKw || '');
    if (inp) {
      inp.placeholder = isAlbums
        ? '搜索专辑：先在当前歌单里找，同时搜索平台专辑…'
        : '搜索歌手：先在当前歌单里找，同时搜索各平台歌手…';
      inp.setAttribute('aria-label', isAlbums ? '搜索专辑' : '搜索歌手');
      if (document.activeElement !== inp && inp.value !== activeKw) inp.value = activeKw;
    }
    const clr = $('#myArtistSearchClear');
    if (clr) clr.hidden = !activeKw;
    const sortBtn = $('#myAlbumSortBtn');
    if (sortBtn) {
      sortBtn.hidden = !isAlbums;
      const lbl = sortBtn.querySelector('.mal-sort-label');
      if (lbl) lbl.textContent = albumSortLabel(state.myAlbumSort);
      sortBtn.classList.toggle('is-on', (state.myAlbumSort || 'count-desc') !== 'count-desc');
      sortBtn.title = isAlbums ? `专辑排序：${albumSortLabel(state.myAlbumSort)}` : '';
    }
  }

  /* v5.21：侧栏平台入口进入的是单个平台的「我的音乐」——账号卡、推荐、歌单 / 歌手 / 专辑都只看这个平台 */
  function renderMyMusic() {
    const box = $('#myAccounts');
    if (!box) return;
    const p = U.PLATFORMS[state.myPlatform] ? state.myPlatform : 'netease';
    state.myPlatform = p;
    // 切换平台时清空上一个平台的歌手搜索结果
    if (state.myArtistPlat !== p) {
      state.myArtistPlat = p;
      state.myArtistKw = '';
      state.myArtistExt = null;
      state.myArtistExtLoading = false;
      state.myArtistExtError = '';
      state.myArtistSeq++;
      state.myAlbumKw = '';
      state.myAlbumExt = null;
      state.myAlbumExtLoading = false;
      state.myAlbumExtError = '';
      state.myAlbumSeq++;
      const mInp = $('#myArtistSearch');
      if (mInp) mInp.value = '';
    }
    const info = myPlatformInfo();
    const view = $('#view-mymusic');
    if (view) view.style.setProperty('--pc', info.color);
    const title = $('#myTitle');
    if (title) title.textContent = `${info.name} · 我的音乐`;
    const kicker = $('#myKicker');
    if (kicker) kicker.innerHTML = `<span class="res-dot" style="background:${info.color}"></span>我的音乐`;
    box.innerHTML = acctCardHTML(p);
    hydrateIcons(box);
    updateMyToolbar();
    renderMyPlaylists();
    updateAccountBadge();
  }

  function mySubtitle() {
    const p = state.myPlatform;
    const a = acctOf(p);
    const info = PLATFORM_ACCOUNT_INFO[p] || { name: U.platformName(p) };
    if (!a.loggedIn) return `关联${info.name}账号，在 Fairy Music 里直接听自己的歌单与收藏`;
    const parts = [];
    if (a.nickname) parts.push(a.nickname);
    if (a.vip && a.vipLabel) parts.push(a.vipLabel);
    const list = (state.myPlaylists || []).filter((x) => x.platform === p);
    if (state.myPlaylists) parts.push(`${list.length} 个歌单`);
    parts.push('自动同步');
    return parts.join(' · ');
  }

  /* 进入平台的「我的音乐」时：有已关联账号就自动读取 / 同步歌单，无需手动刷新 */
  function enterMyMusic() {
    if (!U.PLATFORMS[state.myPlatform]) state.myPlatform = 'netease';
    renderMyMusic();
    if (!loggedPlatforms().length) {
      state.myPlaylists = [];
      state.myError = '';
      state.myLoading = false;
      state.myRefreshing = false;
      state.myLoadedAt = Date.now();
      renderMyPlaylists();
      return;
    }
    const stale = state.myPlaylists === null || Date.now() - (state.myLoadedAt || 0) > 120000;
    if (stale) loadMyPlaylists(true, { silent: state.myPlaylists !== null && !state.myError });
    else {
      prefetchTopPlaylists(state.myPlatform, state.myPlaylists);
      renderMyPlaylists();
    }
  }

  /* ------------------------------------------------------------------ v5.26：歌单秒开缓存与预热 */
  const PL_CACHE_MAX = 12;
  function plCacheKeyOf(platform, id, origin) {
    return `${origin || 'mymusic'}:${platform}:${String(id)}`;
  }

  function plCachePut(pl) {
    if (!pl || pl.kind !== 'playlist' || !pl.platform || !pl.id) return;
    const songs = Array.isArray(pl.songs) ? pl.songs : [];
    if (!songs.length) return;
    const key = plCacheKeyOf(pl.platform, pl.id, pl.origin);
    state.plCache.delete(key);
    state.plCache.set(key, {
      ts: Date.now(),
      info: {
        name: pl.name || '',
        cover: pl.cover || '',
        desc: pl.desc || '',
        creator: pl.creator || '',
        count: pl.count || 0,
      },
      songs,
      total: pl.total || songs.length,
      more: !!pl.more,
      page: pl.page || 1,
    });
    while (state.plCache.size > PL_CACHE_MAX) state.plCache.delete(state.plCache.keys().next().value);
  }

  /** 进入「我的音乐」后，后台静默预热当前平台最常点的几个歌单（我喜欢的音乐 + 最近歌单） */
  function prefetchTopPlaylists(platform, list) {
    if (!api.accounts || typeof api.accounts.prefetchPlaylist !== 'function') return;
    if (!platform || !acctOf(platform).loggedIn) return;
    const items = (list || []).filter((x) => x && x.platform === platform && x.id);
    if (!items.length) return;
    const picked = items.slice().sort((a, b) => (b.special ? 1 : 0) - (a.special ? 1 : 0)).slice(0, 4);
    const sig = picked.map((x) => String(x.id)).join(',');
    if (state.plPrefetchSig[platform] === sig) return;
    state.plPrefetchSig[platform] = sig;
    picked.forEach((pl, i) => {
      setTimeout(() => {
        if (!acctOf(platform).loggedIn) return;
        if (prefetchBlocked()) return;
        if (state.plCache && state.plCache.has(plCacheKeyOf(platform, pl.id, 'mymusic'))) return;
        try {
          const pr = api.accounts.prefetchPlaylist(platform, pl.id);
          if (pr && typeof pr.catch === 'function') pr.catch(() => {});
        } catch { /* ignore */ }
      }, 140 + i * 260);
    });
  }

  /* ------------------------------------------------------------------ v5.50：歌单卡片后层歌曲封面（一点透视扇形堆叠） */
  let plPreviewObserver = null;
  const plPreviewQueue = [];
  let plPreviewActive = 0;
  const PL_PREVIEW_TTL = 10 * 60 * 1000;
  const PL_PREVIEW_CONCURRENCY = 3;
  const PL_PREVIEW_FETCH = 12; // 主进程会先做 URL + 感知去重，多取几张保证后层与列表横向排列有足够不同的封面
  const PL_PREVIEW_KEEP = 8;

  function plPreviewKey(platform, id) {
    const uid = (acctOf(platform) && acctOf(platform).uid) || '';
    return `${platform}:${uid}:${String(id)}`;
  }

  /** 封面去重键：忽略协议 / 镜像域名 / 尺寸参数，识别同一张封面图 */
  function plCoverKey(url) {
    if (!url || typeof url !== 'string') return '';
    let s = url.trim().toLowerCase();
    try {
      const u = new URL(s, 'https://local.invalid');
      s = u.pathname || '';
    } catch { /* keep raw */ }
    s = s.split(/[?#]/)[0];
    // QQ 音乐同一张封面有 T002R300x300M000 / T002R500x500M000 等尺寸路径
    s = s.replace(/t002r\d+x\d+m000/g, 't002rm000').replace(/r\d+x\d+m000/g, 'rm000');
    // B 站封面缩放后缀
    if (s.includes('/bfs/')) s = s.replace(/@[^/]*$/, '');
    return s;
  }

  function plPreviewCoversFromSongs(songs, n = PL_PREVIEW_KEEP) {
    const out = [];
    const seen = new Set();
    for (const s of songs || []) {
      const c = s && s.cover;
      if (!c || typeof c !== 'string' || /placeholder/i.test(c)) continue;
      const k = plCoverKey(c) || c;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(c);
      if (out.length >= n) break;
    }
    return out;
  }

  /** 当前可立即显示的歌曲封面：优先预览缓存，其次已打开 / 预热的歌单快照 */
  function plPreviewDisplayCovers(pl) {
    if (!pl) return [];
    // v5.59.3：本地「我的歌」/ 自建歌单：封面直接取歌曲快照，无需走平台接口
    if (pl.local) return plPreviewCoversFromSongs(pl.songs || [], PL_PREVIEW_KEEP);
    if (!pl.platform || !pl.id) return [];
    const hit = state.plPreviewCache.get(plPreviewKey(pl.platform, pl.id));
    if (hit) return hit.covers || [];
    const snap = state.plCache && state.plCache.get(plCacheKeyOf(pl.platform, pl.id, 'mymusic'));
    if (snap && Array.isArray(snap.songs)) return plPreviewCoversFromSongs(snap.songs, PL_PREVIEW_KEEP);
    return [];
  }

  function plPreviewImgHTML(src, platform) {
    return `<img src="${U.esc(U.imgProxy(src, platform, 240))}" alt="" loading="lazy" decoding="async" data-fallback="1" draggable="false">`;
  }

  function plPlaceholderHTML(pl, seed = '') {
    const ic = (pl.localFav || pl.special) ? 'heart-fill' : (pl.mine ? 'list' : 'note');
    return `<span class="pl-ph" style="background:${U.gradientFor(pl.platform + pl.id + seed)}">${icon(ic)}</span>`;
  }

  /**
   * 决定三层堆叠分别显示哪张封面（去重，绝不出现重复的堆叠封面）：
   * - 歌单封面就是某首歌的封面 / 歌单无封面（以歌曲封面主导）：全部按歌曲顺序逐首排，前=第1首、近=第2首、远=第3首；
   * - 歌单有独立封面：前=歌单封面，后两层=第1、2首不重复且不同于歌单封面的歌曲封面。
   */
  function plStackLayers(pl, songCovers) {
    const songs = [];
    const seen = new Set();
    for (const c of songCovers || []) {
      if (!c || typeof c !== 'string') continue;
      const k = plCoverKey(c) || c;
      if (seen.has(k)) continue;
      seen.add(k);
      songs.push(c);
    }
    const plCover = (pl && pl.cover) || '';
    const pkey = plCoverKey(plCover);
    const hitIdx = pkey ? songs.findIndex((c) => plCoverKey(c) === pkey) : -1;
    if (hitIdx >= 0 || !plCover) {
      const front = hitIdx === 0 ? plCover : (songs[0] || plCover || '');
      return { songDriven: true, front, near: songs[1] || '', far: songs[2] || '' };
    }
    const behind = songs.filter((c) => plCoverKey(c) !== pkey);
    return { songDriven: false, front: plCover, near: behind[0] || '', far: behind[1] || '' };
  }

  function applyPlPreview(card, covers, platform) {
    if (!card) return;
    const pl = {
      platform,
      id: card.dataset.id || '',
      special: card.dataset.special === '1',
      cover: card.dataset.plCover || '',
    };
    const layers = plStackLayers(pl, Array.isArray(covers) ? covers : []);
    const swap = (el, html) => {
      el.classList.remove('is-empty');
      el.innerHTML = html;
      el.classList.remove('is-swapping');
      void el.offsetWidth;
      el.classList.add('is-swapping');
    };
    const front = card.querySelector('.pl-card-front');
    if (front && layers.front) {
      if (front.dataset.cover !== layers.front || !(front.firstElementChild && front.firstElementChild.tagName === 'IMG')) {
        front.dataset.cover = layers.front;
        swap(front, plPreviewImgHTML(layers.front, platform));
      }
    }
    const setSheet = (el, src) => {
      if (!el) return;
      if (!src) {
        el.classList.add('is-empty');
        el.innerHTML = '';
        el.dataset.cover = '';
        return;
      }
      if (el.dataset.cover === src && !el.classList.contains('is-empty') && el.firstElementChild && el.firstElementChild.tagName === 'IMG') return;
      el.dataset.cover = src;
      swap(el, plPreviewImgHTML(src, platform));
    };
    setSheet(card.querySelector('.pl-card-sheet.sheet-a'), layers.near);
    setSheet(card.querySelector('.pl-card-sheet.sheet-b'), layers.far);
    card.classList.toggle('has-song-covers', !!(layers.songDriven || layers.near || layers.far));
    // v5.59：列表形式（横向重叠封面）同步替换封面
    const stack = card.querySelector('.pl-row-stack');
    if (stack) {
      const ev = document.createElement('div');
      ev.innerHTML = plRowStackHTML(pl, plRowDisplayCovers(pl, Array.isArray(covers) ? covers : []), true);
      stack.innerHTML = ev.innerHTML;
      stack.classList.toggle('is-empty', !stack.firstElementChild);
    }
  }

  function pumpPlPreview() {
    while (plPreviewActive < PL_PREVIEW_CONCURRENCY && plPreviewQueue.length) {
      const item = plPreviewQueue.shift();
      plPreviewActive++;
      (async () => {
        let covers = [];
        try {
          if (api && api.accounts && typeof api.accounts.playlistPreview === 'function') {
            const r = await api.accounts.playlistPreview(item.platform, item.id, PL_PREVIEW_FETCH, item.cover || '');
            if (r && r.ok && Array.isArray(r.covers)) {
              const raw = r.covers.filter((c) => typeof c === 'string' && c).map((cover) => ({ cover }));
              covers = plPreviewCoversFromSongs(raw, PL_PREVIEW_KEEP);
            }
          }
        } catch { covers = []; }
        state.plPreviewPending.delete(item.key);
        if (acctOf(item.platform).loggedIn) {
          state.plPreviewCache.set(item.key, { ts: Date.now(), covers });
          while (state.plPreviewCache.size > 200) state.plPreviewCache.delete(state.plPreviewCache.keys().next().value);
          const sel = `[data-act="pl-open"][data-platform="${CSS.escape(item.platform)}"][data-id="${CSS.escape(String(item.id))}"]`;
          document.querySelectorAll(`#myPlaylists ${sel}`).forEach((card) => applyPlPreview(card, covers, item.platform));
        }
        plPreviewActive--;
        pumpPlPreview();
      })();
    }
  }

  /** 只为进入视口附近的歌单卡片请求后层歌曲封面（懒加载 + 并发 3），按卡片就地替换封面，不重绘整个网格 */
  function hydratePlaylistPreviews(container) {
    if (plPreviewObserver) {
      try { plPreviewObserver.disconnect(); } catch { /* ignore */ }
      plPreviewObserver = null;
    }
    if (!container) return;
    const cards = Array.from(container.querySelectorAll('[data-act="pl-open"]'));
    if (!cards.length) return;
    const seen = new Set();
    const schedule = (card) => {
      const platform = card.dataset.platform || '';
      const id = card.dataset.id || '';
      if (!platform || !id || platform === 'local') return;
      const key = plPreviewKey(platform, id);
      if (seen.has(key)) return;
      seen.add(key);
      if (state.plPreviewCache.has(key)) return;
      if (state.plPreviewPending.has(key)) return;
      state.plPreviewPending.add(key);
      plPreviewQueue.push({ key, platform, id, cover: card.dataset.plCover || '' });
      pumpPlPreview();
    };
    if (typeof IntersectionObserver !== 'function') {
      cards.forEach(schedule);
      return;
    }
    plPreviewObserver = new IntersectionObserver((entries) => {
      for (const ent of entries) {
        if (!ent.isIntersecting) continue;
        if (plPreviewObserver) {
          try { plPreviewObserver.unobserve(ent.target); } catch { /* ignore */ }
        }
        schedule(ent.target);
      }
    }, { root: null, rootMargin: '280px 0px' });
    cards.forEach((c) => plPreviewObserver.observe(c));
  }

  function plCardHTML(pl) {
    const tags = [];
    if (pl.localFav) tags.push('软件收藏');
    else if (pl.special) tags.push('我喜欢的音乐');
    else if (pl.mine) tags.push('我创建');
    if (pl.count) tags.push(`${pl.count} 首`);
    // v5.50：去重后的歌曲封面按顺序逐层堆叠（一点透视、近大远小）；未加载前只显示前层歌单封面，避免重复占位
    const songCovers = plPreviewDisplayCovers(pl);
    const layers = plStackLayers(pl, songCovers);
    const frontHTML = layers.front ? plPreviewImgHTML(layers.front, pl.platform) : plPlaceholderHTML(pl);
    const sheetAHtml = layers.near ? plPreviewImgHTML(layers.near, pl.platform) : '';
    const sheetBHtml = layers.far ? plPreviewImgHTML(layers.far, pl.platform) : '';
    const act = pl.local ? 'lp-open' : 'pl-open';
    return `<button class="pl-card${layers.songDriven || layers.near || layers.far ? ' has-song-covers' : ''}" data-act="${act}" data-platform="${U.esc(pl.platform || 'local')}" data-id="${U.esc(pl.id)}" data-pl-cover="${U.esc(pl.cover || '')}" data-special="${pl.special ? '1' : '0'}" data-local-fav="${pl.localFav ? '1' : '0'}" title="${U.esc(pl.name)}">
      <div class="pl-card-cover">
        <span class="pl-card-sheet sheet-b${layers.far ? '' : ' is-empty'}" data-cover="${U.esc(layers.far || '')}" aria-hidden="true">${sheetBHtml}</span>
        <span class="pl-card-sheet sheet-a${layers.near ? '' : ' is-empty'}" data-cover="${U.esc(layers.near || '')}" aria-hidden="true">${sheetAHtml}</span>
        <span class="pl-card-front" data-cover="${U.esc(layers.front || '')}" aria-hidden="true">${frontHTML}</span>
        <span class="pl-card-play">${icon('play')}</span>
      </div>
      <div class="pl-card-name">${U.esc(pl.name)}</div>
      <div class="pl-card-meta">${U.esc(tags.join(' · ') || '歌单')}</div>
    </button>`;
  }

  /* v5.59：列表形式歌单的横向重叠封面 —— 每日推荐同款排列
   * 有独立歌单封面：歌单封面在前 + 后面按顺序逐首去重歌曲封面；没有歌单封面或封面即歌曲封面：按歌曲一一排序去重 */
  function plRowDisplayCovers(pl, songCovers) {
    const out = [];
    const seen = new Set();
    const add = (c) => {
      if (!c || typeof c !== 'string' || /placeholder/i.test(c)) return;
      const k = plCoverKey(c) || c;
      if (seen.has(k)) return;
      seen.add(k);
      out.push(c);
    };
    const plCover = (pl && pl.cover) || '';
    const pkey = plCoverKey(plCover);
    if (plCover) add(plCover);
    for (const c of songCovers || []) {
      if (pkey && plCoverKey(c) === pkey) continue;
      add(c);
    }
    return out.slice(0, 8);
  }

  function plRowStackHTML(pl, covers, isLive) {
    const list = Array.isArray(covers) ? covers : [];
    if (!list.length) return '';
    const platform = pl.platform || 'netease';
    return list.map((c, i) => `<span class="pl-row-stk hd-stk is-live${isLive ? ' is-new' : ''}" style="--i:${i};z-index:${i + 1}" aria-hidden="true">${plPreviewImgHTML(c, platform)}</span>`).join('');
  }

  /* v5.21 / v5.59：列表视图的单行歌单（右侧改为每日推荐同款横向重叠封面） */
  function plRowHTML(pl) {
    const hasCover = !!pl.cover;
    const coverSrc = hasCover ? U.imgProxy(pl.cover, pl.platform || 'local') : '';
    const cover = hasCover
      ? `<img src="${U.esc(coverSrc)}" alt="" loading="lazy" data-fallback="1" draggable="false">`
      : `<span class="pl-ph" style="background:${U.gradientFor((pl.platform || 'local') + pl.id)}">${icon((pl.localFav || pl.special) ? 'heart-fill' : (pl.mine ? 'list' : 'note'))}</span>`;
    const tags = [];
    if (pl.localFav) tags.push('软件收藏');
    else if (pl.special) tags.push('我喜欢的音乐');
    else if (pl.mine) tags.push('我创建');
    if (pl.count) tags.push(`${pl.count} 首`);
    const songCovers = plPreviewDisplayCovers(pl);
    const stackCovers = plRowDisplayCovers(pl, songCovers);
    const stack = plRowStackHTML(pl, stackCovers, false);
    const act = pl.local ? 'lp-open' : 'pl-open';
    return `<div class="pl-row${stack ? ' has-row-stack' : ''}" role="button" tabindex="0" data-act="${act}" data-platform="${U.esc(pl.platform || 'local')}" data-id="${U.esc(pl.id)}" data-fav="${pl.isFav ? '1' : '0'}" data-pl-cover="${U.esc(pl.cover || '')}" title="${U.esc(pl.name)}">
      <span class="pl-row-cover">${cover}<span class="pl-row-play">${icon('play')}</span></span>
      <span class="pl-row-main"><span class="pl-row-name">${U.esc(pl.name)}</span><span class="pl-row-meta">${U.esc(tags.join(' · ') || '歌单')}</span></span>
      <span class="pl-row-stack hd-stack${stack ? '' : ' is-empty'}" aria-hidden="true">${stack}</span>
      <span class="pl-row-go">${icon('chevron-right')}</span>
    </div>`;
  }

  /* v5.21：切换歌单 / 歌手 / 专辑分类时，读取该平台歌单里的全部歌曲并聚合成歌手与专辑 */
  function platformSongsEntry(p) {
    const lists = (state.myPlaylists || []).filter((x) => x.platform === p);
    const sig = lists.map((x) => x.id).join(',');
    const cur = state.platformSongs[p];
    if (cur && cur.sig === sig) return cur;
    const entry = { loading: true, error: '', songs: [], sig, okCount: 0 };
    state.platformSongs[p] = entry;
    if (!lists.length) {
      entry.loading = false;
      return entry;
    }
    const picked = lists.slice().sort((a, b) => (b.special ? 1 : 0) - (a.special ? 1 : 0)).slice(0, 16);
    (async () => {
      const settled = await Promise.allSettled(picked.map((pl) => api.accounts.playlistSongs(p, pl.id, p === 'netease' ? { pageSize: 500 } : {})));
      if (state.platformSongs[p] !== entry) return;
      const songs = [];
      const seen = new Set();
      let okCount = 0;
      let lastErr = '';
      settled.forEach((r) => {
        if (r.status === 'fulfilled' && r.value && r.value.ok) {
          okCount++;
          for (const s of r.value.songs || []) {
            if (s && s.uid && !seen.has(s.uid)) {
              seen.add(s.uid);
              songs.push(s);
            }
          }
        } else {
          lastErr = (r.status === 'rejected' && r.reason && r.reason.message) || (r.value && r.value.error && r.value.error.message) || lastErr;
        }
      });
      entry.loading = false;
      entry.songs = songs;
      entry.okCount = okCount;
      entry.error = !okCount ? lastErr || '读取歌曲失败，请稍后再试' : '';
      if (songs.length) rememberSongs(songs);
      if (state.route === 'mymusic' && state.myPlatform === p && state.myTab !== 'playlists') renderMyPlaylists();
    })();
    return entry;
  }

  function splitArtists(name) {
    return String(name || '')
      .split(/\s*(?:\/|、|&|＆|,|，|;|；|\bfeat\.?\b|\bft\.?\b)\s*/i)
      .map((s) => s.trim())
      .filter((s) => s && s !== '未知歌手');
  }

  function aggregateArtists(songs) {
    const map = new Map();
    for (const s of songs) {
      for (const n of splitArtists(s.artist)) {
        let a = map.get(n);
        if (!a) {
          a = { name: n, count: 0, cover: '', songUids: new Set() };
          map.set(n, a);
        }
        if (s.uid && !a.songUids.has(s.uid)) {
          a.songUids.add(s.uid);
          a.count++;
          if (!a.cover && s.cover && s.cover !== U.PLACEHOLDER) a.cover = s.cover;
        }
      }
    }
    return Array.from(map.values()).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-Hans-CN'));
  }

  /* v5.63：专辑排序（平台「我的音乐」、专辑搜索结果与「我的歌」收藏通用） */
  const ALBUM_SORTS = [
    { id: 'count-desc', label: '歌曲最多' },
    { id: 'name-asc', label: '专辑名 A–Z' },
    { id: 'name-desc', label: '专辑名 Z–A' },
    { id: 'artist-asc', label: '歌手 A–Z' },
  ];
  function albumSortId(id) {
    return ALBUM_SORTS.some((s) => s.id === id) ? id : 'count-desc';
  }
  function albumSortLabel(id) {
    const hit = ALBUM_SORTS.find((s) => s.id === id);
    return hit ? hit.label : ALBUM_SORTS[0].label;
  }
  function sortAlbumItems(items, sort) {
    const mode = albumSortId(sort);
    const nameOf = (a) => String(a && a.name || '');
    const artistOf = (a) => String((a && (a.artist || a.creator)) || '');
    const countOf = (a) => Number(a && (a.count != null ? a.count : a.songCount)) || 0;
    const list = Array.isArray(items) ? items.slice() : [];
    const byName = (a, b) => nameOf(a).localeCompare(nameOf(b), 'zh-Hans-CN');
    list.sort((a, b) => {
      if (mode === 'name-asc') return byName(a, b);
      if (mode === 'name-desc') return byName(b, a);
      if (mode === 'artist-asc') return artistOf(a).localeCompare(artistOf(b), 'zh-Hans-CN') || byName(a, b);
      return countOf(b) - countOf(a) || byName(a, b);
    });
    return list;
  }
  function aggregateAlbums(songs, sort) {
    const map = new Map();
    for (const s of songs) {
      const name = String(s.album || '').trim();
      if (!name || name === '哔哩哔哩视频') continue;
      let a = map.get(name);
      if (!a) {
        a = { name, count: 0, cover: '', artist: '', platform: s.platform || 'local', songUids: new Set() };
        map.set(name, a);
      }
      if (s.cover && s.cover !== U.PLACEHOLDER && (!a.cover || (s.artist && !a.artist))) {
        a.cover = s.cover;
        a.platform = s.platform || a.platform;
      }
      if (!a.artist && s.artist) a.artist = s.artist;
      if (s.uid && !a.songUids.has(s.uid)) {
        a.songUids.add(s.uid);
        a.count++;
      }
    }
    return sortAlbumItems(Array.from(map.values()), sort || 'count-desc');
  }

  function artistCardHTML(a) {
    const cover = a.cover
      ? `<img src="${U.esc(U.imgProxy(a.cover, state.myPlatform, 240))}" alt="" loading="lazy" decoding="async" data-fallback="1" draggable="false">`
      : `<span class="artist-ph" style="background:${U.gradientFor(state.myPlatform + a.name)}">${U.esc(a.name.slice(0, 1))}</span>`;
    return `<button class="artist-card" type="button" data-act="my-artist" data-name="${U.esc(a.name)}" title="${U.esc(a.name)}">
      <span class="artist-avatar">${cover}</span>
      <span class="artist-name">${U.esc(a.name)}</span>
      <span class="artist-meta">${a.count} 首歌曲</span>
    </button>`;
  }

  function albumCardHTML(a, opts = {}) {
    const platform = opts.platform || a.platform || state.myPlatform;
    const coverSrc = a.cover ? U.imgProxy(a.cover, platform, 240) : '';
    const cover = coverSrc
      ? `<img src="${U.esc(coverSrc)}" alt="" loading="lazy" decoding="async" data-fallback="1" draggable="false">`
      : `<span class="pl-ph" style="background:${U.gradientFor(platform + a.name)}">${icon('album')}</span>`;
    const act = opts.act || 'my-album';
    return `<button class="pl-card album-card" type="button" data-act="${act}" data-name="${U.esc(a.name)}" data-platform="${U.esc(platform)}" title="${U.esc(a.name)}">
      <div class="pl-card-cover">${cover}<span class="pl-card-play">${icon('play')}</span></div>
      <div class="pl-card-name">${U.esc(a.name)}</div>
      <div class="pl-card-meta">${U.esc([a.artist, `${a.count} 首`].filter(Boolean).join(' · '))}</div>
    </button>`;
  }

  const MY_AGG_PAGE = 96;

  function renderMyPlaylists() {
    const box = $('#myPlaylists');
    const countEl = $('#myPlaylistCount');
    if (!box) return;
    if (plPreviewObserver) {
      try { plPreviewObserver.disconnect(); } catch { /* ignore */ }
      plPreviewObserver = null;
    }
    const sub = $('#mySub');
    if (sub) sub.textContent = mySubtitle();
    updateMyToolbar();
    const p = state.myPlatform;
    const info = PLATFORM_ACCOUNT_INFO[p] || { name: U.platformName(p), color: U.platformColor(p) };
    const infoFull = PLATFORM_ACCOUNT_INFO[p] || { methods: [] };
    const loggedIn = acctOf(p).loggedIn;
    const skelCard = '<div class="pl-card pl-card-skel"><div class="pl-card-cover skel"></div><div class="pl-card-name skel-line"></div><div class="pl-card-meta skel-line short"></div></div>';
    if (!loggedIn) {
      if (countEl) countEl.textContent = '';
      box.innerHTML = `<div class="my-empty"><div class="my-empty-ic">${icon('user-plus')}</div><div class="my-empty-title">关联${U.esc(info.name)}账号</div><div class="my-empty-desc">${U.esc(infoFull.hint || '')}</div><button class="btn btn-accent" data-act="acct-open" data-platform="${p}" data-icon="${infoFull.methods && infoFull.methods.includes('qr') ? 'qr' : 'link'}">关联${U.esc(info.name)}账号</button></div>`;
      hydrateIcons(box);
      return;
    }
    if (state.myLoading) {
      if (countEl) countEl.textContent = '读取中…';
      box.innerHTML = `<div class="pl-grid pl-stack-grid">${skelCard.repeat(8)}</div>`;
      return;
    }
    if (state.myError) {
      if (countEl) countEl.textContent = '';
      box.innerHTML = `<div class="my-empty"><div class="my-empty-ic">${icon('info')}</div><div class="my-empty-title">歌单读取失败</div><div class="my-empty-desc">${U.esc(state.myError)}</div><button class="btn" data-act="my-refresh" data-icon="retry">重试</button></div>`;
      hydrateIcons(box);
      return;
    }
    const list = (state.myPlaylists || []).filter((pl) => pl.platform === p);
    // v5.59.2：平台「我的音乐」只展示平台自己的歌单；软件收藏的「我的歌」单独在侧栏入口
    if (state.myTab === 'playlists') {
      if (countEl) countEl.textContent = state.myRefreshing ? '自动同步中…' : `${list.length} 个`;
      if (!list.length) {
        box.innerHTML = `<div class="my-empty"><div class="my-empty-ic">${icon('list')}</div><div class="my-empty-title">还没有读取到歌单</div><div class="my-empty-desc">${U.esc(info.name)}账号里暂时没有可显示的歌单；如果刚刚创建，可点重试刷新。</div><button class="btn" data-act="my-refresh" data-icon="retry">重试</button></div>`;
        hydrateIcons(box);
        return;
      }
      box.innerHTML = state.myView === 'list'
        ? `<div class="pl-list">${list.map(plRowHTML).join('')}</div>`
        : `<div class="pl-grid pl-stack-grid">${list.map(plCardHTML).join('')}</div>`;
      hydrateIcons(box);
      hydratePlaylistPreviews(box);
      return;
    }
    // 歌手 / 专辑分类：由该平台歌单里的歌曲聚合
    const entry = platformSongsEntry(p);
    // v5.32：歌手搜索 —— 歌单里的歌手先过滤，同时搜索当前平台的歌手库
    const artistKw = state.myTab === 'artists' ? (state.myArtistKw || '').trim() : '';
    if (artistKw) {
      renderMyArtistSearch(box, countEl, p, info, entry, artistKw);
      hydrateIcons(box);
      return;
    }
    // v5.63：专辑搜索 —— 歌单聚合出的专辑 + 当前平台专辑搜索结果
    const albumKw = state.myTab === 'albums' ? (state.myAlbumKw || '').trim() : '';
    if (albumKw) {
      renderMyAlbumSearch(box, countEl, p, info, entry, albumKw);
      hydrateIcons(box);
      return;
    }
    if (entry.loading) {
      if (countEl) countEl.textContent = '整理歌曲中…';
      box.innerHTML = `<div class="my-agg-loading"><span class="pl-spinner">${icon('loader', 'spin')}</span><span>正在读取${U.esc(info.name)}歌单里的歌曲，整理${state.myTab === 'artists' ? '歌手' : '专辑'}…</span></div><div class="pl-grid">${skelCard.repeat(8)}</div>`;
      hydrateIcons(box);
      return;
    }
    if (entry.error) {
      if (countEl) countEl.textContent = '';
      box.innerHTML = `<div class="my-empty"><div class="my-empty-ic">${icon('info')}</div><div class="my-empty-title">歌单歌曲读取失败</div><div class="my-empty-desc">${U.esc(entry.error)}</div><button class="btn" data-act="my-agg-retry" data-icon="retry">重试</button></div>`;
      hydrateIcons(box);
      return;
    }
    if (!entry.songs.length) {
      if (countEl) countEl.textContent = '';
      box.innerHTML = `<div class="my-empty"><div class="my-empty-ic">${icon(state.myTab === 'artists' ? 'user' : 'album')}</div><div class="my-empty-title">还读不到歌曲</div><div class="my-empty-desc">${list.length ? '这个平台歌单里的歌曲暂时无法读取，稍后再试。' : `还没有读取到${U.esc(info.name)}歌单。`}</div></div>`;
      hydrateIcons(box);
      return;
    }
    // 上千张卡片一次性渲染会卡顿，分批显示
    if (!state.myAggShown) state.myAggShown = { artists: MY_AGG_PAGE, albums: MY_AGG_PAGE };
    if (state.myTab === 'artists') {
      const artists = aggregateArtists(entry.songs);
      if (countEl) countEl.textContent = `${artists.length} 位歌手`;
      const shown = artists.slice(0, state.myAggShown.artists);
      const rest = artists.length - shown.length;
      box.innerHTML = `<div class="artist-grid">${shown.map(artistCardHTML).join('')}</div>${rest > 0 ? `<div class="my-more"><button class="btn" data-act="my-agg-more" data-icon="chevron-down">显示更多 · 还有 ${rest} 位歌手</button></div>` : ''}`;
    } else {
      const albums = aggregateAlbums(entry.songs, state.myAlbumSort);
      if (countEl) countEl.textContent = `${albums.length} 张专辑 · ${albumSortLabel(state.myAlbumSort)}`;
      const shown = albums.slice(0, state.myAggShown.albums);
      const rest = albums.length - shown.length;
      box.innerHTML = `<div class="pl-grid album-grid">${shown.map(albumCardHTML).join('')}</div>${rest > 0 ? `<div class="my-more"><button class="btn" data-act="my-agg-more" data-icon="chevron-down">显示更多 · 还有 ${rest} 张专辑</button></div>` : ''}`;
    }
    hydrateIcons(box);
  }

  /* v5.32：我的音乐 → 歌手搜索。歌单聚合出的歌手 + 当前平台歌手库接口同步显示 */
  function renderMyArtistSearch(box, countEl, p, info, entry, kw) {
    const k = kw.toLowerCase();
    let localAll = [];
    if (entry && Array.isArray(entry.songs) && entry.songs.length) localAll = aggregateArtists(entry.songs);
    const localHits = localAll.filter((a) => String(a.name || '').toLowerCase().includes(k));
    let extList = [];
    if (state.myArtistExt && Array.isArray(state.myArtistExt)) extList = state.myArtistExt.filter((x) => x && x.id);
    const extLoading = !!state.myArtistExtLoading;
    const extErr = state.myArtistExtError || '';
    const seen = new Set();
    const platCards = extList.filter((it) => {
      const key = `${it.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (countEl) countEl.textContent = extLoading ? '搜索中…' : `${localHits.length + platCards.length} 位歌手`;
    let html = '';
    // 1) 歌单里的歌手
    if (entry && entry.loading && !localAll.length) {
      html += `<div class="my-as-sec"><div class="my-as-head"><b>歌单里的歌手</b><span>正在读取歌单歌曲，同时搜索平台歌手…</span></div></div>`;
    } else if (localHits.length) {
      html += `<div class="my-as-sec"><div class="my-as-head"><b>歌单里的歌手</b><span>当前${U.esc(info.name)}歌单中匹配「${U.esc(kw)}」的 ${localHits.length} 位</span></div><div class="artist-grid">${localHits.slice(0, 60).map(artistCardHTML).join('')}</div></div>`;
    } else if (!entry || (!entry.loading && !entry.error)) {
      html += `<div class="my-as-sec"><div class="my-as-head"><b>歌单里的歌手</b><span>歌单里没有匹配「${U.esc(kw)}」的歌手</span></div></div>`;
    }
    // 2) 平台歌手
    const platHead = `<div class="my-as-head"><b>${U.esc(info.name)} · 平台歌手</b><span>${extLoading ? '正在搜索…' : extErr ? '搜索失败' : `${platCards.length} 位`}</span></div>`;
    if (extLoading) {
      const sk = '<div class="pl-card ext-card is-artist is-skel"><div class="pl-card-cover skel"></div><div class="pl-card-name skel-line"></div><div class="pl-card-meta skel-line short"></div></div>'.repeat(8);
      html += `<div class="my-as-sec">${platHead}<div class="pl-grid ext-grid is-artist">${sk}</div></div>`;
    } else if (extErr) {
      html += `<div class="my-as-sec">${platHead}<div class="res-error">${icon('info')}<span>${U.esc(extErr)}</span></div><div class="my-more"><button class="btn" type="button" data-act="my-artist-ext-retry" data-icon="retry">重试</button></div></div>`;
    } else if (platCards.length) {
      html += `<div class="my-as-sec">${platHead}<div class="pl-grid ext-grid is-artist">${platCards.map((it) => extCardHTML('artist', { ...it, platform: p })).join('')}</div></div>`;
    } else {
      html += `<div class="my-as-sec">${platHead}<div class="my-empty is-inline"><div class="my-empty-title">没有找到相关歌手</div><div class="my-empty-desc">换个关键词试试，或者去首页搜索里跨平台找。</div><button class="btn" type="button" data-act="my-artist-go-global" data-icon="search">在首页搜索中查找「${U.esc(kw)}」</button></div></div>`;
    }
    box.innerHTML = html;
  }

  let myArtistTimer = null;
  function onMyArtistInput(val) {
    state.myArtistKw = String(val || '');
    state.myArtistExtError = '';
    if (myArtistTimer) clearTimeout(myArtistTimer);
    updateMyToolbar();
    if (!state.myArtistKw.trim()) {
      state.myArtistSeq++;
      state.myArtistExtLoading = false;
      state.myArtistExt = null;
      renderMyPlaylists();
      return;
    }
    // 立即重画一次：先让歌单里的歌手即时过滤
    state.myArtistSeq++;
    state.myArtistExt = null;
    state.myArtistExtLoading = true;
    renderMyPlaylists();
    myArtistTimer = setTimeout(() => { runMyArtistSearch(state.myArtistKw.trim()); }, 260);
  }

  async function runMyArtistSearch(kw) {
    const seq = ++state.myArtistSeq;
    const p = state.myPlatform;
    state.myArtistExtLoading = true;
    state.myArtistExtError = '';
    try {
      const r = await api.searchExt(p, 'artist', kw, 1, 24);
      if (seq !== state.myArtistSeq) return;
      if (!r || !r.ok) {
        const e = new Error((r && r.error && r.error.message) || '搜索歌手失败');
        e.code = r && r.error && r.error.code;
        throw e;
      }
      state.myArtistExt = (r.list || []).filter((x) => x && x.id).map((x) => ({ ...x, platform: p }));
      state.myArtistExtError = '';
    } catch (err) {
      if (seq !== state.myArtistSeq) return;
      state.myArtistExt = null;
      state.myArtistExtError = (err && err.message) || '搜索歌手失败';
    }
    if (seq !== state.myArtistSeq) return;
    state.myArtistExtLoading = false;
    if (state.route === 'mymusic' && state.myTab === 'artists') renderMyPlaylists();
  }

  /* v5.63：我的音乐 → 专辑搜索（歌单聚合 + 当前平台专辑库）与专辑排序 */
  function renderMyAlbumSearch(box, countEl, p, info, entry, kw) {
    const k = String(kw || '').toLowerCase();
    let localAll = [];
    if (entry && Array.isArray(entry.songs) && entry.songs.length) localAll = aggregateAlbums(entry.songs, state.myAlbumSort);
    const localHits = localAll.filter((a) => `${a.name || ''} ${a.artist || ''}`.toLowerCase().includes(k));
    let extList = Array.isArray(state.myAlbumExt) ? state.myAlbumExt.filter((x) => x && x.id) : [];
    extList = sortAlbumItems(extList, state.myAlbumSort);
    const extLoading = !!state.myAlbumExtLoading;
    const extErr = state.myAlbumExtError || '';
    const seen = new Set();
    const platCards = extList.filter((it) => {
      const key = String(it.id);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (countEl) countEl.textContent = `${extLoading ? '搜索中…' : `${localHits.length + platCards.length} 张专辑`} · ${albumSortLabel(state.myAlbumSort)}`;
    let html = '';
    // 1) 歌单聚合里的专辑
    if (entry && entry.loading && !localAll.length) {
      html += `<div class="my-as-sec"><div class="my-as-head"><b>歌单里的专辑</b><span>正在读取歌单歌曲，同时搜索平台专辑…</span></div></div>`;
    } else if (localHits.length) {
      html += `<div class="my-as-sec"><div class="my-as-head"><b>歌单里的专辑</b><span>当前${U.esc(info.name)}歌单中匹配「${U.esc(kw)}」的 ${localHits.length} 张</span></div><div class="pl-grid album-grid">${localHits.slice(0, 60).map((a) => albumCardHTML(a, { platform: p, act: 'my-album' })).join('')}</div></div>`;
    } else if (!entry || (!entry.loading && !entry.error)) {
      html += `<div class="my-as-sec"><div class="my-as-head"><b>歌单里的专辑</b><span>歌单里没有匹配「${U.esc(kw)}」的专辑</span></div></div>`;
    }
    // 2) 平台专辑搜索
    const platHead = `<div class="my-as-head"><b>${U.esc(info.name)} · 平台专辑</b><span>${extLoading ? '正在搜索…' : extErr ? '搜索失败' : `${platCards.length} 张`}</span></div>`;
    if (extLoading) {
      const sk = '<div class="pl-card ext-card is-skel"><div class="pl-card-cover skel"></div><div class="pl-card-name skel-line"></div><div class="pl-card-meta skel-line short"></div></div>'.repeat(8);
      html += `<div class="my-as-sec">${platHead}<div class="pl-grid ext-grid">${sk}</div></div>`;
    } else if (extErr) {
      html += `<div class="my-as-sec">${platHead}<div class="res-error">${icon('info')}<span>${U.esc(extErr)}</span></div><div class="my-more"><button class="btn" type="button" data-act="my-album-ext-retry" data-icon="retry">重试</button></div></div>`;
    } else if (platCards.length) {
      html += `<div class="my-as-sec">${platHead}<div class="pl-grid ext-grid">${platCards.map((it) => extCardHTML('album', { ...it, platform: p })).join('')}</div></div>`;
    } else {
      html += `<div class="my-as-sec">${platHead}<div class="my-empty is-inline"><div class="my-empty-title">没有找到相关专辑</div><div class="my-empty-desc">换个关键词试试，或者去首页搜索里跨平台找。</div><button class="btn" type="button" data-act="my-album-go-global" data-icon="search">在首页搜索中查找「${U.esc(kw)}」</button></div></div>`;
    }
    box.innerHTML = html;
  }

  let myAlbumTimer = null;
  function onMyAlbumInput(val) {
    state.myAlbumKw = String(val || '');
    state.myAlbumExtError = '';
    if (myAlbumTimer) clearTimeout(myAlbumTimer);
    updateMyToolbar();
    if (!state.myAlbumKw.trim()) {
      state.myAlbumSeq++;
      state.myAlbumExtLoading = false;
      state.myAlbumExt = null;
      renderMyPlaylists();
      return;
    }
    state.myAlbumSeq++;
    state.myAlbumExt = null;
    state.myAlbumExtLoading = true;
    renderMyPlaylists();
    myAlbumTimer = setTimeout(() => { runMyAlbumSearch(state.myAlbumKw.trim()); }, 260);
  }

  async function runMyAlbumSearch(kw) {
    const seq = ++state.myAlbumSeq;
    const p = state.myPlatform;
    state.myAlbumExtLoading = true;
    state.myAlbumExtError = '';
    try {
      const r = await api.searchExt(p, 'album', kw, 1, 24);
      if (seq !== state.myAlbumSeq) return;
      if (!r || !r.ok) {
        const e = new Error((r && r.error && r.error.message) || '搜索专辑失败');
        e.code = r && r.error && r.error.code;
        throw e;
      }
      if (r.unsupported) {
        state.myAlbumExt = [];
        state.myAlbumExtError = `${U.platformName(p)}暂不支持专辑搜索`;
      } else {
        state.myAlbumExt = (r.list || []).filter((x) => x && x.id).map((x) => ({ ...x, platform: p }));
        state.myAlbumExtError = '';
      }
    } catch (err) {
      if (seq !== state.myAlbumSeq) return;
      state.myAlbumExt = null;
      state.myAlbumExtError = (err && err.message) || '搜索专辑失败';
    }
    if (seq !== state.myAlbumSeq) return;
    state.myAlbumExtLoading = false;
    if (state.route === 'mymusic' && state.myTab === 'albums') renderMyPlaylists();
  }

  function changeMyAlbumSort(id) {
    const next = albumSortId(id);
    if ((state.myAlbumSort || 'count-desc') === next) return;
    state.myAlbumSort = next;
    if (state.settings) state.settings.myAlbumSort = next;
    api.settings.set({ myAlbumSort: next }).catch(() => {});
    renderMyPlaylists();
  }

  function openMyAlbumSortMenu() {
    const btn = $('#myAlbumSortBtn');
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const items = ALBUM_SORTS.map((s) => ({
      icon: s.id === 'count-desc' ? 'sliders' : s.id.startsWith('name') ? 'album' : 'user',
      label: s.label,
      checked: albumSortId(state.myAlbumSort) === s.id,
      fn: () => { changeMyAlbumSort(s.id); },
    }));
    openMenu(Math.max(8, Math.min(rect.left, window.innerWidth - 220)), rect.bottom + 6, items);
  }

  async function loadMyPlaylists(force = false, opts = {}) {
    if (state.myLoading) return;
    if (state.myPlaylists !== null && !force) {
      renderMyPlaylists();
      return;
    }
    const platforms = loggedPlatforms();
    if (!platforms.length) {
      state.myPlaylists = [];
      state.myError = '';
      state.myRefreshing = false;
      state.myLoadedAt = Date.now();
      renderMyPlaylists();
      return;
    }
    const seq = ++state.mySeq;
    const silent = !!opts.silent && state.myPlaylists !== null && !state.myError;
    state.myRefreshing = silent;
    if (!silent) {
      state.myLoading = true;
      state.myError = '';
    }
    renderMyPlaylists();
    const settled = await Promise.allSettled(platforms.map((p) => api.accounts.playlists(p)));
    if (seq !== state.mySeq) return;
    const list = [];
    const errs = [];
    let okCount = 0;
    settled.forEach((r, i) => {
      const p = platforms[i];
      if (r.status === 'fulfilled' && r.value && r.value.ok) {
        okCount++;
        for (const pl of r.value.playlists || []) list.push({ ...pl, platform: p });
      } else {
        const msg = (r.status === 'rejected' && r.reason && r.reason.message) || (r.value && r.value.error && r.value.error.message) || '读取失败';
        errs.push(`${U.platformShort(p)}：${msg}`);
      }
    });
    state.myLoading = false;
    state.myRefreshing = false;
    state.myLoadedAt = Date.now();
    // 静默同步失败时保留原有列表，不把已显示的歌单清空
    if (silent && !okCount && state.myPlaylists && state.myPlaylists.length) {
      if (state.route === 'mymusic') renderMyPlaylists();
      return;
    }
    state.myPlaylists = list;
    if (!list.length && errs.length && okCount === 0) state.myError = errs.join('；');
    if (errs.length && okCount > 0) toast(`部分平台歌单读取失败：${errs[0]}`, 'warn', null, 3600);
    prefetchTopPlaylists(state.myPlatform, list);
    if (state.route === 'mymusic') renderMyPlaylists();
  }

  /* ----- 歌单 / 专辑详情 ----- */
  /* v5.31：歌单排序与「只看已下载」筛选（只改显示顺序，不动 pl.songs 原序；播放/队列跟着当前显示顺序走） */
  const PL_SORTS = [
    { id: 'default', label: '默认顺序' },
    { id: 'added-desc', label: '最近添加', need: 'added' },
    { id: 'added-asc', label: '最早添加', need: 'added' },
    { id: 'dur-desc', label: '时长 长→短' },
    { id: 'dur-asc', label: '时长 短→长' },
    { id: 'title', label: '歌名 A→Z' },
    { id: 'artist', label: '歌手 A→Z' },
  ];
  function plSortLabel(id) {
    const s = PL_SORTS.find((x) => x.id === id);
    return s ? s.label : '默认顺序';
  }
  function plHasAdded(songs) {
    for (const s of songs || []) if (s && Number(s.addedAt) > 0) return true;
    return false;
  }
  function plDownloadedCount(songs) {
    let n = 0;
    for (const s of songs || []) if (s && state.libraryMap[s.uid]) n++;
    return n;
  }
  let plCollator = null;
  function playlistViewSongs(pl) {
    if (!pl || !Array.isArray(pl.songs)) return [];
    const songs = pl.songs;
    const sort = state.plSort || 'default';
    const onlyDl = !!state.plOnlyDl;
    if (!onlyDl && sort === 'default') return songs;
    let list = onlyDl ? songs.filter((s) => s && state.libraryMap[s.uid]) : songs.slice();
    if (sort === 'default') return list;
    if (sort === 'added-desc') list = list.slice().sort((a, b) => (Number(b.addedAt) || 0) - (Number(a.addedAt) || 0));
    else if (sort === 'added-asc') list = list.slice().sort((a, b) => (Number(a.addedAt) || 0) - (Number(b.addedAt) || 0));
    else if (sort === 'dur-desc') list = list.slice().sort((a, b) => (Number(b.duration) || 0) - (Number(a.duration) || 0));
    else if (sort === 'dur-asc') list = list.slice().sort((a, b) => (Number(a.duration) || 0) - (Number(b.duration) || 0));
    else if (sort === 'title' || sort === 'artist') {
      if (!plCollator) {
        try { plCollator = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' }); } catch { plCollator = { compare: (a, b) => (a < b ? -1 : a > b ? 1 : 0) }; }
      }
      const f = sort === 'title' ? 'title' : 'artist';
      list = list.slice().sort((a, b) => plCollator.compare(String(a[f] || ''), String(b[f] || '')));
    }
    return list;
  }
  function resetPlaylistView() {
    state.plSort = 'default';
    state.plOnlyDl = false;
    // 打开新歌单时回到顶部；视图若还没切过来，先记个标记，等 routeTo 激活后再归零
    const v = $('#view-playlist');
    if (v) {
      if (v.classList.contains('active')) v.scrollTop = 0;
      else v.dataset.resetScroll = '1';
    }
  }
  function scrollPlaylistToTools() {
    const v = $('#view-playlist');
    const t = $('#plTools');
    if (!v || !t || t.hidden) return;
    const top = t.getBoundingClientRect().top - v.getBoundingClientRect().top + v.scrollTop - 10;
    if (top > 0 && Math.abs(top - v.scrollTop) > 24) {
      v.scrollTo({ top, behavior: reduceMotion() ? 'auto' : 'smooth' });
    }
  }
  function changePlSort(id) {
    const pl = state.playlist;
    if (!pl) return;
    if (id === 'added-desc' || id === 'added-asc') {
      if (!plHasAdded(pl.songs)) {
        toast('这个平台的歌单没有提供添加时间，换用时长的排序吧', 'info', null, 2600);
        return;
      }
    }
    if ((state.plSort || 'default') === id) return;
    state.plSort = id;
    const v = $('#view-playlist');
    if (v) v.dataset.sort = id;
    renderPlaylistView();
    scrollPlaylistToTools();
  }
  function openPlSortMenu() {
    const btn = $('#plSortBtn');
    const pl = state.playlist;
    if (!btn || !pl) return;
    const rect = btn.getBoundingClientRect();
    const hasAdded = plHasAdded(pl.songs);
    const items = PL_SORTS.map((s) => {
      const off = s.need === 'added' && !hasAdded;
      return {
        icon: s.need === 'added' ? 'clock' : 'sliders',
        label: s.label,
        meta: off ? '无添加时间' : '',
        checked: (state.plSort || 'default') === s.id,
        fn: () => { changePlSort(s.id); },
      };
    });
    openMenu(Math.max(8, rect.left), rect.bottom + 6, items);
  }
  function togglePlOnlyDl() {
    const pl = state.playlist;
    if (!pl) return;
    state.plOnlyDl = !state.plOnlyDl;
    renderPlaylistView();
    scrollPlaylistToTools();
  }
  // v5.31：同步歌单工具条（排序标签 / 只看已下载 / 计数 / 视图说明）
  function syncPlTools(pl, viewSongs) {
    const toolsEl = $('#plTools');
    if (!toolsEl || !pl) return;
    const showTools = pl.songs.length > 0;
    toolsEl.hidden = !showTools;
    if (!showTools) return;
    const view = viewSongs || (state.plOnlyDl ? playlistViewSongs(pl) : pl.songs);
    const sortLabelEl = $('#plSortLabel');
    if (sortLabelEl) sortLabelEl.textContent = plSortLabel(state.plSort);
    const sortBtnEl = $('#plSortBtn');
    if (sortBtnEl) sortBtnEl.classList.toggle('is-on', (state.plSort || 'default') !== 'default');
    const dlBtnEl = $('#plOnlyDl');
    if (dlBtnEl) {
      dlBtnEl.setAttribute('aria-pressed', String(!!state.plOnlyDl));
      dlBtnEl.classList.toggle('is-on', !!state.plOnlyDl);
    }
    const cntEl = $('#plDlCount');
    if (cntEl) cntEl.textContent = String(plDownloadedCount(pl.songs));
    // v5.36：歌手页显示「最受欢迎 / 最新」排序分段
    const asEl = $('#plArtistSort');
    if (asEl) {
      const isArtist = pl.kind === 'artist' && pl.artistSource === 'platform';
      asEl.hidden = !isArtist;
      if (isArtist) {
        const cur = pl.artistSort === 'new' ? 'new' : 'hot';
        $$('button[data-sort]', asEl).forEach((b) => {
          const on = b.dataset.sort === cur;
          b.classList.toggle('active', on);
          b.setAttribute('aria-pressed', String(on));
        });
      }
    }
    const infoEl = $('#plViewInfo');
    if (infoEl) {
      const sorting = (state.plSort || 'default') !== 'default';
      const bits = [];
      if (state.plOnlyDl) bits.push(`已下载 ${view.length} 首`);
      if (sorting) bits.push(`按${plSortLabel(state.plSort)}`);
      if (state.plOnlyDl || sorting) bits.push(`共 ${Math.max(pl.songs.length, pl.total || 0)} 首`);
      infoEl.textContent = bits.join(' · ');
    }
  }
  // v5.31：下载完成 / 移除已下载后，只局部刷新歌单工具条；筛选开启时重画列表
  function syncPlaylistWithLibrary() {
    const pl = state.playlist;
    if (state.route !== 'playlist' || !pl || pl.loading) return;
    syncPlTools(pl);
    if (state.plOnlyDl) renderPlaylistView();
  }
  async function openPlaylist(platform, id, opts = {}) {
    resetPlaylistView();
    const origin = opts.origin === 'search' ? 'search' : opts.origin === 'home' ? 'home' : 'mymusic';
    const meta = opts.meta || null;
    const mine = origin === 'mymusic' ? (state.myPlaylists || []).find((p) => p.platform === platform && String(p.id) === String(id)) : null;
    const basic = mine || {
      platform,
      id,
      name: (meta && meta.name) || '歌单',
      cover: (meta && meta.cover) || '',
      count: (meta && (meta.songCount || meta.count)) || 0,
      creator: (meta && (meta.creator || meta.nickname)) || '',
      desc: (meta && (meta.description || meta.desc)) || '',
      mine: origin === 'mymusic',
    };
    // v5.26：本次会话里已经打开过这个歌单 → 直接用缓存渲染，零等待
    const cacheKey = plCacheKeyOf(platform, id, origin);
    const cached = state.plCache.get(cacheKey);
    if (cached && Array.isArray(cached.songs) && cached.songs.length) {
      state.plCache.delete(cacheKey);
      state.plCache.set(cacheKey, cached);
      state.playlist = {
        ...basic,
        ...(cached.info || {}),
        platform,
        id,
        origin,
        meta,
        kind: 'playlist',
        songs: cached.songs,
        total: cached.total || cached.songs.length,
        loading: false,
        fetching: false,
        error: '',
        more: !!cached.more,
        page: cached.page || 1,
      };
      rememberSongs(cached.songs);
      routeTo('playlist');
      if (state.playlist.more || state.playlist.total > cached.songs.length) autoLoadRestOfPlaylist(state.playlist);
      if (origin === 'mymusic' && Date.now() - (cached.ts || 0) > 5 * 60 * 1000 && api.accounts && typeof api.accounts.prefetchPlaylist === 'function') {
        cached.ts = Date.now();
        try {
          const pr = api.accounts.prefetchPlaylist(platform, id);
          if (pr && typeof pr.catch === 'function') pr.catch(() => {});
        } catch { /* ignore */ }
      }
      return;
    }
    state.playlist = {
      ...basic,
      origin,
      meta,
      kind: 'playlist',
      songs: [],
      total: basic.count || 0,
      loading: true,
      fetching: false,
      error: '',
      more: false,
      page: 1,
    };
    routeTo('playlist');
    fetchPlaylistSongs(false, true);
  }

  function openAlbum(platform, id, meta = {}, opts = {}) {
    resetPlaylistView();
    state.playlist = {
      platform,
      id,
      kind: 'album',
      origin: opts.origin === 'mymusic' ? 'mymusic' : 'search',
      meta,
      name: meta.name || '专辑',
      cover: meta.cover || '',
      desc: meta.description || '',
      creator: meta.artist || '',
      count: meta.songCount || 0,
      songs: [],
      total: meta.songCount || 0,
      loading: true,
      fetching: false,
      error: '',
      more: false,
      page: 1,
    };
    routeTo('playlist');
    fetchPlaylistSongs(false, true);
  }

  /* 从平台「我的音乐」的歌手 / 专辑分类打开：直接用已聚合好的歌曲，不再请求接口 */
  function openVirtualDetail(kind, name) {
    const p = state.myPlatform;
    const entry = state.platformSongs[p];
    if (!entry || !entry.songs || !entry.songs.length) return;
    let songs;
    let cover = '';
    let creator = '';
    if (kind === 'artist') {
      songs = entry.songs.filter((s) => splitArtists(s.artist).includes(name));
      cover = (songs.find((s) => s.cover && s.cover !== U.PLACEHOLDER) || {}).cover || '';
    } else {
      songs = entry.songs.filter((s) => String(s.album || '').trim() === name);
      const first = songs[0] || {};
      cover = first.cover || '';
      creator = first.artist || '';
    }
    resetPlaylistView();
    state.playlist = {
      platform: p,
      id: `virtual:${kind}:${name}`,
      kind,
      origin: 'mymusic',
      backTab: kind === 'artist' ? 'artists' : 'albums',
      name,
      cover,
      desc: '',
      creator,
      count: songs.length,
      songs: songs.slice(),
      total: songs.length,
      loading: false,
      fetching: false,
      error: '',
      more: false,
      page: 1,
    };
    rememberSongs(songs);
    routeTo('playlist');
  }

  /* v5.32：从全局搜索（或我的音乐歌手搜索）打开平台歌手 */
  async function openArtist(platform, id, meta = {}, opts = {}) {
    resetPlaylistView();
    state.playlist = {
      platform,
      id: String(id),
      kind: 'artist',
      origin: opts.origin === 'mymusic' ? 'mymusic' : 'search',
      artistSource: 'platform',
      // v5.36：歌手歌曲排序 hot=最受欢迎 / new=最新
      artistSort: 'hot',
      backTab: 'artists',
      meta,
      name: meta.name || '歌手',
      cover: meta.cover || '',
      desc: meta.desc || '',
      creator: '',
      artistAlias: meta.alias || '',
      artistAlbums: meta.albumCount || 0,
      count: meta.songCount || 0,
      songs: [],
      total: meta.songCount || 0,
      loading: true,
      fetching: false,
      error: '',
      more: false,
      page: 1,
    };
    routeTo('playlist');
    fetchArtistSongs(true);
  }

  async function fetchArtistSongs(skipLoadingRender) {
    const pl = state.playlist;
    if (!pl || pl.kind !== 'artist' || pl.artistSource !== 'platform' || pl.fetching) return;
    pl.fetching = true;
    pl.loading = true;
    pl.error = '';
    if (!skipLoadingRender && state.route === 'playlist') renderPlaylistView();
    try {
      const sort = pl.artistSort === 'new' ? 'new' : 'hot';
      const r = await api.artistSongs(pl.platform, pl.id, pl.meta || {}, sort);
      if (state.playlist !== pl) return;
      if (!r || !r.ok) {
        const e = new Error((r && r.error && r.error.message) || '读取歌手歌曲失败');
        e.code = r && r.error && r.error.code;
        throw e;
      }
      const info = r.info || {};
      pl.name = info.name || pl.name;
      pl.cover = info.cover || pl.cover;
      pl.desc = info.desc || pl.desc || '';
      pl.artistAlias = info.alias || pl.artistAlias || '';
      pl.artistAlbums = info.albumCount || pl.artistAlbums || 0;
      pl.songs = Array.isArray(r.songs) ? r.songs : [];
      pl.total = info.songCount || pl.songs.length;
      rememberSongs(pl.songs);
    } catch (err) {
      if (state.playlist !== pl) return;
      pl.error = (err && err.message) || '读取歌手歌曲失败';
    } finally {
      if (state.playlist === pl) {
        pl.fetching = false;
        pl.loading = false;
        if (state.route === 'playlist') renderPlaylistView();
      }
    }
  }

  async function fetchPlaylistSongs(append, skipLoadingRender, opts = {}) {
    const pl = state.playlist;
    if (!pl || pl.fetching) return;
    if (pl.kind === 'artist') return;
    const silent = !!opts.silent;
    pl.fetching = true;
    pl.loading = true;
    if (!append) pl.error = '';
    // v5.24：openPlaylist/openAlbum 里 routeTo('playlist') 已按 loading 状态渲染过一次，
    // 这里不再重复渲染同一份骨架，避免点开歌单瞬间连续重建两次视图
    if (!skipLoadingRender && !silent && state.route === 'playlist') renderPlaylistView();
    try {
      const page = append ? (pl.page || 1) + 1 : 1;
      const isPublic = pl.origin === 'search';
      const isAlbum = pl.kind === 'album';
      let r;
      if (isAlbum) {
        r = await api.albumSongs(pl.platform, pl.id, pl.meta || {});
      } else if (isPublic) {
        r = await api.playlistPublic(pl.platform, pl.id, pl.meta || {});
      } else {
        r = await api.accounts.playlistSongs(pl.platform, pl.id, { page });
      }
      if (state.playlist !== pl) return;
      if (!r || !r.ok) {
        const e = new Error((r && r.error && r.error.message) || (isAlbum ? '读取专辑失败' : '读取歌单失败'));
        e.code = r && r.error && r.error.code;
        throw e;
      }
      if (isPublic) {
        // 公开歌单 / 专辑：info + songs + total
        const info = r.info || {};
        pl.name = info.name || pl.name;
        pl.cover = info.cover || pl.cover;
        pl.desc = info.description || info.desc || pl.desc || '';
        pl.creator = info.creator || info.artist || pl.creator || '';
        pl.count = info.songCount || pl.count || 0;
        pl.songs = r.songs || [];
        pl.total = r.total || info.songCount || pl.songs.length;
        pl.more = false;
        pl.page = 1;
      } else {
        if (r.playlist) {
          pl.name = r.playlist.name || pl.name;
          pl.cover = r.playlist.cover || pl.cover;
          pl.desc = r.playlist.desc || pl.desc || '';
          pl.creator = r.playlist.creator || pl.creator || '';
          pl.count = r.playlist.count || pl.count || 0;
        }
        const songs = r.songs || [];
        if (append) {
          // v5.39：分页续拉时按 uid 去重，避免平台分页漂移造成重复歌曲
          const seen = new Set((pl.songs || []).map((s) => s && s.uid));
          pl.songs = (pl.songs || []).concat(songs.filter((s) => s && !seen.has(s.uid)));
        } else {
          pl.songs = songs;
        }
        pl.total = Math.max(Number(r.total) || 0, pl.songs.length);
        pl.more = !!r.more;
        pl.page = r.page || page;
      }
      rememberSongs(pl.songs);
      if (pl.kind === 'playlist') plCachePut(pl);
    } catch (err) {
      if (state.playlist !== pl) return;
      if (!append) pl.error = (err && err.message) || '读取歌单失败';
      else if (!silent) toast((err && err.message) || '加载更多失败', 'warn');
    } finally {
      if (state.playlist === pl) {
        pl.fetching = false;
        pl.loading = false;
        if (!silent && state.route === 'playlist') renderPlaylistView();
        if (!append && !silent && !pl.error) autoLoadRestOfPlaylist(pl);
      }
    }
  }

  /* v5.39：歌单自动拉全（尤其是平台「我喜欢的音乐」等大歌单），保证多选「全选」能选中全部歌曲 */
  function ensurePlaylistFullyLoaded(pl) {
    if (!pl || pl.kind !== 'playlist') return Promise.resolve();
    if (pl._loadAllPromise) return pl._loadAllPromise;
    const run = (async () => {
      let guard = 0;
      let pages = 0;
      const targetCount = () => Math.max(Number(pl.total) || 0, Number(pl.count) || 0);
      const stillMore = () => pl.more || (pl.songs || []).length < targetCount();
      while (state.playlist === pl && stillMore() && guard < 400) {
        guard++;
        if (pl.fetching) {
          await new Promise((r) => setTimeout(r, 100));
          continue;
        }
        const before = (pl.songs || []).length;
        await fetchPlaylistSongs(true, true, { silent: true });
        pages++;
        if (pl.error) break;
        // 连续两页没有任何新增（接口异常 / 空页）就停止，防止死循环
        if ((pl.songs || []).length === before) {
          if (pages >= 2) break;
        }
        // 每拉 2 页让出主线程，避免大歌单拉取时界面卡顿
        if (pages % 2 === 0) await new Promise((r) => setTimeout(r, 20));
      }
      if (state.playlist === pl && pl.kind === 'playlist') plCachePut(pl);
    })().finally(() => {
      if (pl) pl._loadAllPromise = null;
      if (state.playlist === pl && state.route === 'playlist') {
        renderPlaylistView();
        if (msActive() && state.ms.src === 'playlist') {
          msRefreshRows();
        }
      }
    });
    pl._loadAllPromise = run;
    return run;
  }

  function autoLoadRestOfPlaylist(pl) {
    if (!pl || pl.kind !== 'playlist') return;
    const need = pl.more || (Number(pl.total) || Number(pl.count) || 0) > (pl.songs || []).length;
    if (!need) return;
    // 后台静默拉完剩余分页，不阻塞首屏渲染（大歌单首屏先显示前 100 首）
    setTimeout(() => {
      if (state.playlist !== pl || pl._loadAllPromise) return;
      if (!pl.more && (pl.songs || []).length >= Math.max(Number(pl.total) || 0, Number(pl.count) || 0)) return;
      ensurePlaylistFullyLoaded(pl).catch(() => {});
    }, 60);
  }

  /* ----- 每日推荐 / 心动电波 ----- */
  function openPick(platform, kind, seed, origin) {
    resetPlaylistView();
    state.playlist = {
      platform,
      id: kind,
      kind,
      name: kind === 'radio' ? '心动电波' : kind === 'radar' ? '私人雷达' : '每日推荐',
      cover: '',
      desc: '',
      creator: '',
      count: 0,
      songs: [],
      total: 0,
      loading: true,
      fetching: false,
      error: '',
      more: false,
      page: 1,
      date: '',
      seed: seed || null,
      source: '',
      usedSeeds: [],
      origin: origin || 'mymusic',
    };
    routeTo('playlist');
    fetchPick(false, true);
  }

  async function fetchPick(fresh, skipLoadingRender) {
    const pl = state.playlist;
    if (!pl || (pl.kind !== 'daily' && pl.kind !== 'radio' && pl.kind !== 'radar') || pl.fetching) return;
    pl.fetching = true;
    pl.loading = true;
    if (!fresh) pl.error = '';
    if (!skipLoadingRender && state.route === 'playlist') renderPlaylistView();
    const failMsg = pl.kind === 'radio' ? '心动电波接收失败' : pl.kind === 'radar' ? '私人雷达读取失败' : '读取每日推荐失败';
    try {
      let r;
      if (pl.kind === 'daily') {
        r = await api.accounts.dailyRecommend(pl.platform, {});
      } else if (pl.kind === 'radar') {
        const hf = await api.homeFeed({});
        if (state.playlist !== pl) return;
        if (!hf || !hf.ok) {
          const e = new Error((hf && hf.error && hf.error.message) || failMsg);
          e.code = hf && hf.error && hf.error.code;
          throw e;
        }
        r = hf.radar;
        if (!r || !(r.songs && r.songs.length)) {
          const e = new Error('今天的私人雷达还没有内容，过一会儿再试试');
          throw e;
        }
        r = Object.assign({}, r, { ok: true, title: r.title || '私人雷达', total: r.total || r.songs.length, subtitle: r.subtitle || '根据你的听歌记录为你打造' });
      } else {
        const opts = {};
        if (!fresh && pl.seed && pl.seed.id) {
          opts.seedId = pl.seed.id;
          opts.seed = pl.seed;
        }
        if (pl.usedSeeds && pl.usedSeeds.length) opts.exclude = pl.usedSeeds.slice();
        r = await api.accounts.radio(pl.platform, opts);
      }
      if (state.playlist !== pl) return;
      if (!r || !r.ok) {
        const e = new Error((r && r.error && r.error.message) || failMsg);
        e.code = r && r.error && r.error.code;
        throw e;
      }
      if (pl.kind === 'radar' && r.platform) pl.platform = r.platform;
      pl.name = r.title || pl.name;
      pl.desc = r.subtitle || '';
      pl.cover = r.cover || '';
      pl.date = r.date || '';
      pl.seed = r.seed || null;
      pl.source = r.source || '';
      pl.songs = r.songs || [];
      pl.total = r.total || pl.songs.length;
      pl.more = false;
      if (pl.kind === 'radio' && r.seed && r.seed.id && pl.usedSeeds.indexOf(String(r.seed.id)) < 0) pl.usedSeeds.push(String(r.seed.id));
      rememberSongs(pl.songs);
      pl.error = '';
    } catch (err) {
      if (state.playlist !== pl) return;
      const msg = (err && err.message) || failMsg;
      if (fresh && pl.songs.length) toast(msg, 'warn', null, 3000);
      else pl.error = msg;
    } finally {
      if (state.playlist === pl) {
        pl.fetching = false;
        pl.loading = false;
        if (state.route === 'playlist') renderPlaylistView();
      }
    }
  }

  function renderPlaylistView() {
    const view = $('#view-playlist');
    if (!view) return;
    const pl = state.playlist;
    const coverImg = $('#plCover');
    const coverWrap = view.querySelector('.pl-cover-wrap');
    const playBtn = $('#plPlayAll');
    const shuffleBtn = $('#plShuffle');
    const offBtn = $('#plOpenOfficial');
    const hero = $('#plHero');
    if (!pl) {
      $('#plName').textContent = '歌单';
      $('#plMeta').textContent = '';
      return;
    }
    const kind = pl.kind || 'playlist';
    // v5.31：该歌单没有添加时间数据时，排序回落到默认；viewSongs 是当前显示顺序（筛选 + 排序后的列表）
    if ((state.plSort === 'added-desc' || state.plSort === 'added-asc') && !plHasAdded(pl.songs)) state.plSort = 'default';
    const viewSongs = playlistViewSongs(pl);
    const info = PLATFORM_ACCOUNT_INFO[pl.platform] || { name: U.platformName(pl.platform), color: U.platformColor(pl.platform) };
    if (hero) {
      hero.dataset.kind = kind;
      hero.style.setProperty('--pc', info.color);
    }
    const kindEl = $('#plKind');
    const origin = pl.origin === 'search' ? 'search' : pl.origin === 'home' ? 'home' : pl.origin === 'favorites' ? 'favorites' : 'mymusic';
    const kindName =
      origin === 'favorites' ? '我的歌 · 专辑'
        : kind === 'daily' ? '每日推荐'
        : kind === 'radar' ? '私人雷达'
          : kind === 'radio' ? '心动电波'
            : kind === 'album' ? '专辑'
              : kind === 'artist' ? '歌手'
                : origin === 'search' ? '歌单' : (pl.mine ? '我的歌单' : '歌单');
    kindEl.innerHTML = `<span class="res-dot" style="background:${info.color}"></span>${U.esc(info.name)} · ${kindName}`;
    // v5.21：返回按钮跟着来源走（搜索结果 → 搜索页；首页推荐 → 首页；平台我的音乐 → 对应分类）
    const backBtn = $('#plBack');
    if (backBtn) {
      const backLabel = origin === 'search' ? '返回搜索' : origin === 'home' ? '返回首页' : origin === 'favorites' ? '返回我的歌' : `返回${info.name}`;
      if (backBtn.dataset.label !== backLabel) {
        backBtn.dataset.label = backLabel;
        backBtn.removeAttribute('data-icon');
        backBtn.innerHTML = `${icon('chevron-down')}<span>${U.esc(backLabel)}</span>`;
      }
    }
    $('#plName').textContent = pl.name || (kind === 'radio' ? '心动电波' : kind === 'radar' ? '私人雷达' : kind === 'daily' ? '每日推荐' : kind === 'album' ? '专辑' : kind === 'artist' ? '歌手' : '歌单');
    $('#plDesc').textContent = pl.desc || '';
    $('#plDesc').style.display = pl.desc ? '' : 'none';
    // v5.30：简介超过两行时给「展开 / 收起」，对齐主流播放器
    const descEl = $('#plDesc');
    let descToggle = view.querySelector('.pl-desc-toggle');
    if (!descToggle) {
      descToggle = document.createElement('button');
      descToggle.type = 'button';
      descToggle.className = 'pl-desc-toggle';
      descToggle.textContent = '展开';
      descToggle.addEventListener('click', () => {
        const open = descEl.classList.toggle('is-open');
        descToggle.textContent = open ? '收起' : '展开';
      });
      descEl.insertAdjacentElement('afterend', descToggle);
    }
    descEl.classList.remove('is-open');
    descToggle.textContent = '展开';
    descToggle.hidden = true;
    if (pl.desc) {
      requestAnimationFrame(() => {
        if (descEl.clientHeight > 0 && descEl.scrollHeight > descEl.clientHeight + 2) descToggle.hidden = false;
      });
    }
    const metaParts = [];
    // v5.30：补上同类软件都有的「总时长」，让人一眼知道这张歌单有多长
    const durText = totalDurationText(pl.songs);
    if (kind === 'playlist') {
      const partial = !!(pl.total && pl.total > pl.songs.length);
      if (pl.creator) metaParts.push(pl.creator);
      metaParts.push(`${pl.songs.length || pl.total || 0} 首${partial ? ` / 共 ${pl.total} 首` : ''}`);
      // 只加载了前几页时，总时长只代表已加载部分，先不显示，免得和总数对不上
      if (durText && !partial) metaParts.push(durText);
      metaParts.push(origin === 'search' ? `${info.name}公开歌单` : origin === 'home' ? `${info.name}推荐歌单` : '以你的账号权限播放');
    } else if (kind === 'album') {
      if (pl.creator) metaParts.push(pl.creator);
      metaParts.push(`${pl.songs.length || pl.total || 0} 首`);
      if (durText) metaParts.push(durText);
      metaParts.push(origin === 'search' ? `${info.name}专辑` : origin === 'favorites' ? '来自我的歌收藏与自建歌单' : `来自${info.name}歌单`);
    } else if (kind === 'artist') {
      if (pl.artistSource === 'platform') {
        metaParts.push(`${pl.songs.length || 0} 首歌曲`);
        if (durText) metaParts.push(durText);
        if (pl.artistAlbums) metaParts.push(`${pl.artistAlbums} 张专辑`);
        if (pl.artistAlias) metaParts.push(pl.artistAlias);
        metaParts.push(pl.origin === 'search' ? `来自${info.name}` : `${info.name} · 平台歌手`);
      } else {
        metaParts.push(`${pl.songs.length || 0} 首歌曲`);
        if (durText) metaParts.push(durText);
        metaParts.push(`来自${info.name}歌单`);
      }
    } else if (kind === 'daily') {
      if (pl.date) metaParts.push(pl.date);
      metaParts.push(`${pl.songs.length || 0} 首`);
      if (durText) metaParts.push(durText);
      metaParts.push('每天更新');
    } else if (kind === 'radar') {
      if (pl.date) metaParts.push(pl.date);
      metaParts.push(`${pl.songs.length || 0} 首`);
      if (durText) metaParts.push(durText);
      metaParts.push('根据你的口味每日更新');
    } else {
      if (pl.seed && pl.seed.title) metaParts.push(`电波源：${pl.seed.title}${pl.seed.artist ? ` — ${pl.seed.artist}` : ''}`);
      else if (pl.source) metaParts.push(`电波源：${pl.source}`);
      metaParts.push(`${pl.songs.length || 0} 首`);
      if (durText) metaParts.push(durText);
      metaParts.push('持续推荐');
    }
    $('#plMeta').textContent = metaParts.join(' · ');
    if (pl.cover) {
      coverWrap.classList.remove('is-ph');
      coverWrap.style.background = '';
      const src = U.imgProxy(pl.cover, pl.platform);
      coverImg.dataset.fallback = '1';
      if (coverImg.getAttribute('src') !== src) coverImg.src = src;
    } else {
      coverWrap.classList.add('is-ph');
      coverWrap.style.background = U.gradientFor(pl.platform + (pl.id || kind));
      coverImg.removeAttribute('src');
    }
    // 没有封面图时，在渐变底上放一个手绘图标（推荐星芒 / 电波 / 专辑 / 歌单）
    const phIcon = kind === 'daily' ? 'sparkle' : kind === 'radar' ? 'radar' : kind === 'radio' ? 'wave' : kind === 'album' ? 'album' : kind === 'artist' ? 'user' : 'list';
    const wantGlyph = coverWrap.classList.contains('is-ph');
    let glyphEl = coverWrap.querySelector('.pl-ph-glyph');
    if (wantGlyph) {
      if (!glyphEl) {
        glyphEl = document.createElement('span');
        glyphEl.className = 'pl-ph-glyph';
        coverWrap.appendChild(glyphEl);
      }
      glyphEl.innerHTML = icon(phIcon);
    } else if (glyphEl) {
      glyphEl.remove();
    }
    if (playBtn) playBtn.disabled = !viewSongs.length;
    // v5.30：随机播放（除了电波只给「换一批」）
    const shufflePlayBtn = $('#plShufflePlay');
    if (shufflePlayBtn) {
      shufflePlayBtn.hidden = kind === 'radio';
      shufflePlayBtn.disabled = !viewSongs.length || !!pl.loading;
    }
    if (shuffleBtn) {
      shuffleBtn.hidden = kind !== 'radio';
      if (kind === 'radio') {
        shuffleBtn.disabled = !!pl.fetching;
        shuffleBtn.innerHTML = `${icon(pl.fetching ? 'loader' : 'retry', pl.fetching ? 'spin' : '')}<span>${pl.fetching && pl.songs.length ? '正在接收…' : '换一批'}</span>`;
      }
    }
    if (offBtn) {
      const official = (kind === 'playlist' && pl.platform !== 'bilibili') || (kind === 'album' && origin === 'search' && (pl.platform === 'netease' || pl.platform === 'qq'));
      offBtn.hidden = !official;
      offBtn.title = '在官方 App / 网页中打开';
    }
    const box = $('#plList');
    if (!box) return;
    // v5.31：排序 / 只看已下载 工具条
    syncPlTools(pl, viewSongs);
    if (pl.error && !pl.songs.length) {
      const title = kind === 'radio' ? '心动电波暂时没有信号' : kind === 'radar' ? '私人雷达读取失败' : kind === 'daily' ? '每日推荐读取失败' : kind === 'album' ? '专辑内容读取失败' : kind === 'artist' ? '歌手歌曲读取失败' : '歌单内容读取失败';
      box.innerHTML = `<div class="my-empty"><div class="my-empty-ic">${icon('info')}</div><div class="my-empty-title">${title}</div><div class="my-empty-desc">${U.esc(pl.error)}</div><button class="btn" data-act="pl-retry" data-icon="retry">重试</button></div>`;
      hydrateIcons(box);
      return;
    }
    if (pl.loading && !pl.songs.length) {
      const text = kind === 'radio' ? '正在接收心动电波…' : kind === 'radar' ? '正在读取今天的私人雷达…' : kind === 'daily' ? '正在读取今天的推荐…' : kind === 'album' ? '正在读取专辑里的歌曲…' : kind === 'artist' ? '正在读取歌手的歌曲…' : '正在读取歌单里的歌曲…';
      box.innerHTML = `<div class="pl-loading"><span class="pl-spinner">${icon('loader', 'spin')}</span><span>${text}</span></div><div class="skel-rows">${Array.from({ length: 6 }, () => '<div class="skel-row"><i class="skel sq"></i><i class="skel-line"></i><i class="skel-line short"></i></div>').join('')}</div>`;
      hydrateIcons(box);
      return;
    }
    if (!pl.songs.length) {
      const title = kind === 'radio' ? '暂时没有收到电波' : kind === 'radar' ? '今天的私人雷达还没有内容' : kind === 'daily' ? '今天的推荐还没有内容' : kind === 'album' ? '这张专辑里还没有可播放的歌曲' : kind === 'artist' ? '这位歌手暂时没有可播放的歌曲' : '这个歌单里还没有可播放的歌曲';
      const desc =
        kind === 'playlist' || kind === 'album'
          ? '如果它在官方 App 里是空的，或全部为付费 / 失效内容，这里就不会显示歌曲。'
          : '过一会儿再试试，或者换一个平台看看。';
      box.innerHTML = `<div class="my-empty"><div class="my-empty-ic">${icon(kind === 'radio' ? 'wave' : 'note')}</div><div class="my-empty-title">${title}</div><div class="my-empty-desc">${desc}</div>${kind === 'radio' ? '<button class="btn" data-act="pl-retry" data-icon="retry">重新接收</button>' : ''}</div>`;
      hydrateIcons(box);
      return;
    }
    // v5.31：只看已下载，但当前歌单里还没有已下载的歌
    if (!viewSongs.length) {
      box.innerHTML = `<div class="my-empty"><div class="my-empty-ic">${icon('download')}</div><div class="my-empty-title">还没有已下载的歌曲</div><div class="my-empty-desc">点歌曲右侧的下载按钮，下载完成后会出现在这里。</div><button class="btn" data-act="pl-show-all" data-icon="list">查看全部歌曲</button></div>`;
      hydrateIcons(box);
      return;
    }
    const moreHtml =
      kind === 'playlist' && pl.more
        ? `<div class="pl-more"><button class="btn" data-act="pl-more" ${pl.fetching ? 'disabled' : ''} data-icon="${pl.fetching ? 'loader' : 'chevron-down'}">${pl.fetching ? '加载中…' : '加载更多'}</button></div>`
        : '';
    // v5.30：列表末尾补一行汇总，和主流播放器一致（v5.31：跟随当前筛选 / 排序后的显示列表，分页未拉完时标明已加载数）
    const viewDurText = totalDurationText(viewSongs);
    const filtered = viewSongs.length !== pl.songs.length;
    const partialTotal = pl.total && pl.total > pl.songs.length ? pl.total : 0;
    let footText = `共 ${viewSongs.length} 首`;
    if (filtered) footText = `共 ${viewSongs.length} 首 / 歌单${partialTotal ? `已加载 ${pl.songs.length} 首（全 ${partialTotal} 首）` : `共 ${pl.songs.length} 首`}`;
    else if (partialTotal) footText = `已加载 ${viewSongs.length} 首 / 共 ${partialTotal} 首`;
    const footDur = filtered || !partialTotal ? viewDurText : '';
    const footHtml = viewSongs.length
      ? `<div class="pl-foot"><span>${footText}</span>${footDur ? `<i></i><span>${U.esc(footDur)}</span>` : ''}</div>`
      : '';
    // v5.66：歌单内的心形也走三态。平台「我喜欢的音乐」里的歌天然是平台已喜欢，
    // 直接写入缓存（收藏过的立刻显示绿心，不再停留在黄心）；其他歌单 / 专辑 / 歌手批量对齐平台喜欢状态
    const specialLiked = kind === 'playlist' && !!pl.special && !!likePlatform({ platform: pl.platform }) && !!acctOf(pl.platform).loggedIn;
    let likedMarked = false;
    if (specialLiked) {
      const pf = likePlatform({ platform: pl.platform });
      if (!state.platformLikes[pf]) state.platformLikes[pf] = new Map();
      const lm = state.platformLikes[pf];
      for (const s of viewSongs) {
        const lid = likeSongId(s);
        if (!lid) continue;
        if (lm.get(String(lid)) !== true) {
          lm.set(String(lid), true);
          likedMarked = true;
        }
      }
      if (likedMarked && state.current) syncPlaybarHeartUI();
    }
    renderSongRowsChunked(box, viewSongs, { showPill: false, local: false, dlBadge: true }, 'playlist', moreHtml + footHtml);
  }

  /* ================================================================== v5.52：本机昵称 / 在线状态 / 历史一起听好友 */
  const PRESENCE_PREFIX = 'fairy-presence-v1-';
  function profileIdGen() {
    let s = '';
    try {
      const buf = new Uint8Array(8);
      crypto.getRandomValues(buf);
      for (let i = 0; i < buf.length; i++) s += buf[i].toString(16).padStart(2, '0');
    } catch {
      for (let i = 0; i < 16; i++) s += Math.floor(Math.random() * 16).toString(16);
    }
    return s;
  }
  function profileRandomName() {
    const A = ['晚风', '星尘', '雾海', '流萤', '月见', '白桃', '极光', '云杉', '苏打', '山茶', '青柠', '雪松', '海盐', '松果', '薄雾', '初晴'];
    const B = ['旅人', '听众', '唱片', '电台', '猫', '鲸鱼', '小鹿', '邮差', '漫游者', '拾音师', '放映员', '观测员', '收藏家', '夜航员'];
    let i = Math.floor(Math.random() * A.length);
    let j = Math.floor(Math.random() * B.length);
    try {
      const buf = new Uint32Array(2);
      crypto.getRandomValues(buf);
      i = buf[0] % A.length;
      j = buf[1] % B.length;
    } catch { /* ignore */ }
    return A[i] + B[j];
  }
  function sanitizeProfileName(raw) {
    return String(raw == null ? '' : raw).replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 16);
  }
  function profileInitial(name) {
    const s = String(name || '').trim();
    return s ? Array.from(s)[0].toUpperCase() : '♪';
  }
  function publicProfile() {
    return { id: state.profile.id || '', name: sanitizeProfileName(state.profile.name) || '听众' };
  }
  function ensureProfile() {
    let changed = false;
    if (!state.profile.id) {
      state.profile.id = profileIdGen();
      changed = true;
    }
    if (!state.profile.name && state.settings.profileName) {
      state.profile.name = sanitizeProfileName(state.settings.profileName);
    }
    if (state.profile.id !== state.settings.profileId) { state.settings.profileId = state.profile.id; changed = true; }
    if (state.profile.name !== state.settings.profileName) { state.settings.profileName = state.profile.name; changed = true; }
    if (changed) persistSettings({ profileId: state.profile.id, profileName: state.profile.name }).catch(() => {});
  }
  function setProfileName(next) {
    const name = sanitizeProfileName(next) || profileRandomName();
    state.profile.name = name;
    state.settings.profileName = name;
    persistSettings({ profileId: state.profile.id, profileName: name }).catch(() => {});
    syncBrandUser();
    const dlg = $('#tgDialog');
    if (dlg) dlg.dataset.sig = '';
    if (isTogetherModalOpen()) renderTogetherModal();
    return name;
  }
  /* v5.59：左上角图标处的用户昵称（与一起听昵称同步，所有主题共用同一套变量） */
  function syncBrandUser() {
    const name = sanitizeProfileName(state.profile.name) || '未命名';
    const tx = $('#brandUserName');
    if (tx) tx.textContent = name;
    const av = $('#brandUserAv');
    if (av) av.textContent = profileInitial(name);
    const mini = $('#brandUserMini');
    if (mini) mini.textContent = profileInitial(name);
    const btn = $('#brandUser');
    if (btn) btn.title = `一起听昵称：${name} · 点击修改`;
  }
  function closeProfileDialog() {
    const layer = $('#profileLayer');
    if (layer) layer.remove();
  }
  function openProfileDialog(opts = {}) {
    const first = !!opts.first;
    closeProfileDialog();
    ensureProfile();
    const layer = document.createElement('div');
    layer.id = 'profileLayer';
    layer.className = 'pf-layer';
    const initial = first ? profileRandomName() : (state.profile.name || profileRandomName());
    layer.innerHTML = `<div class="pf-backdrop"></div>
      <div class="pf-dialog" role="dialog" aria-modal="true" aria-label="${first ? '设置一起听昵称' : '修改昵称'}">
        <div class="pf-head">
          <span class="pf-ic">${icon('sparkle')}</span>
          <div class="pf-head-tx">
            <div class="pf-title">${first ? '怎么称呼你？' : '修改昵称'}</div>
            <div class="pf-sub">这个名字会显示在一起听房间里，方便好友认出你</div>
          </div>
        </div>
        <div class="pf-preview">
          <span class="pf-avatar" id="pfAvatar"></span>
          <div class="pf-preview-tx"><b id="pfPreviewName"></b><small>一起听中好友看到的名字</small></div>
        </div>
        <div class="pf-input-row">
          <input class="pf-input" id="pfInput" name="fairy-nickname" type="text" maxlength="16" autocomplete="one-time-code" autocapitalize="off" autocorrect="off" spellcheck="false" data-lpignore="true" data-1p-ignore="true" placeholder="输入 1–16 个字符">
          <button class="pf-random" id="pfRandom" type="button" title="随机生成一个名字">${icon('retry')}<span>随机</span></button>
        </div>
        <div class="pf-meta"><span>${first ? '可以用默认的随机名，也可以改成你喜欢的称呼' : '修改后，新邀请与在线状态里会显示新名字'}</span><span class="pf-count" id="pfCount">0/16</span></div>
        <div class="pf-foot">
          ${first ? '' : '<button class="tg-btn tg-btn-ghost" id="pfCancel" type="button">取消</button>'}
          <button class="tg-btn tg-btn-primary" id="pfSave" type="button">${first ? '开始使用' : '保存'}</button>
        </div>
      </div>`;
    document.body.appendChild(layer);
    const inp = $('#pfInput');
    const avatar = $('#pfAvatar');
    const pv = $('#pfPreviewName');
    const cnt = $('#pfCount');
    const sync = () => {
      const v = sanitizeProfileName(inp.value);
      const show = v || '你的昵称';
      avatar.textContent = profileInitial(show);
      pv.textContent = show;
      cnt.textContent = `${Array.from(v).length}/16`;
      pv.classList.toggle('is-empty', !v);
    };
    inp.value = initial;
    sync();
    // 防止 Chromium 自动填充/凭据管理器把账号名悄悄塞进昵称框：在用户真正操作（按键/点选/粘贴/输入法）之前，忽略任何输入变化并恢复预填值
    let lastGood = initial;
    let activated = false;
    const markActivated = () => { activated = true; };
    inp.addEventListener('pointerdown', markActivated);
    inp.addEventListener('keydown', markActivated);
    inp.addEventListener('compositionstart', markActivated);
    inp.addEventListener('paste', markActivated);
    inp.addEventListener('drop', markActivated);
    inp.addEventListener('cut', markActivated);
    const finish = () => {
      if (!activated && inp.value !== lastGood) inp.value = lastGood;
      const name = setProfileName(inp.value);
      closeProfileDialog();
      if (!first) toast(`昵称已改为「${name}」`, 'ok', null, 2000);
      if (typeof opts.after === 'function') opts.after(name);
    };
    $('#pfRandom').addEventListener('click', () => {
      const next = profileRandomName();
      inp.value = next;
      lastGood = next;
      sync();
      inp.focus();
      inp.select();
    });
    inp.addEventListener('input', () => {
      if (!activated) { if (inp.value !== lastGood) inp.value = lastGood; sync(); return; }
      lastGood = inp.value;
      sync();
    });
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); finish(); } });
    $('#pfSave').addEventListener('click', finish);
    const cancel = $('#pfCancel');
    if (cancel) cancel.addEventListener('click', closeProfileDialog);
    // v5.79：所有弹窗点击窗口内其余空白处均可关闭；首次引导的昵称弹窗点击空白等同「开始使用」（保留当前昵称）
    layer.querySelector('.pf-backdrop').addEventListener('click', () => {
      if (first) finish();
      else closeProfileDialog();
    });
    layer.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      if (first) finish();
      else closeProfileDialog();
    }, true);
    setTimeout(() => { try { inp.focus(); inp.select(); } catch { /* ignore */ } }, 60);
  }

  function presencePeerId(id) { return PRESENCE_PREFIX + String(id || ''); }
  function isTogetherModalOpen() {
    const layer = $('#togetherLayer');
    return !!(layer && layer.classList.contains('open'));
  }
  function presenceMqttReady() {
    const P = state.presence;
    return !!(P.mqttBus && P.mqttReady);
  }
  function resolvePresenceWaiters(ok) {
    const P = state.presence;
    if (!P.waiters) return;
    P.waiters.forEach((w) => { try { w(ok); } catch { /* ignore */ } });
    P.waiters.clear();
  }
  function waitPresenceReady(ms = 5000) {
    const P = state.presence;
    return new Promise((resolve) => {
      const anyReady = () => !!(P.ready || presenceMqttReady());
      if (anyReady()) { resolve(true); return; }
      if (!P.started) { resolve(false); return; }
      let done = false;
      let timer = 0;
      const w = (ok) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        P.waiters.delete(w);
        resolve(!!ok);
      };
      P.waiters.add(w);
      timer = setTimeout(() => w(anyReady()), ms);
    });
  }
  function schedulePresenceRetry(delay) {
    const P = state.presence;
    clearTimeout(P.retryTimer);
    P.retryTimer = setTimeout(() => { if (P.started) spawnPresencePeer(); }, delay || 8000);
  }
  function stopPresence() {
    const P = state.presence;
    clearTimeout(P.retryTimer);
    clearTimeout(P.mqttRetryTimer);
    if (uiScheduler) uiScheduler.unregister('presence-poll');
    clearInterval(P.pollTimer);
    P.pollTimer = 0;
    P.spawnSeq += 1;
    P.started = false;
    P.ready = false;
    P.mqttReady = false;
    P.mqttStarted = false;
    resolvePresenceWaiters(false);
    P.conns.forEach((c) => { try { c.close(); } catch { /* ignore */ } });
    P.conns.clear();
    try { if (P.peer) P.peer.destroy(); } catch { /* ignore */ }
    P.peer = null;
    try { if (P.dialer) P.dialer.destroy(); } catch { /* ignore */ }
    P.dialer = null;
    P.dialerPromise = null;
    const mb = P.mqttBus;
    P.mqttBus = null;
    if (mb) { try { mb.close(); } catch { /* ignore */ } }
    if (P.mqttPending && P.mqttPending.size) {
      for (const item of P.mqttPending.values()) {
        try { item.finish({ online: false, unavailable: true }, true); } catch { /* ignore */ }
      }
      P.mqttPending.clear();
    }
  }
  function showTogetherInvite(rawFrom, rawRoom) {
    const me = publicProfile();
    const from = cleanFriend(rawFrom) || { id: '', name: sanitizeProfileName(rawFrom && rawFrom.name) || '好友' };
    if (from.id && from.id === me.id) return;
    const room = String(rawRoom || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (room.length !== 6) return;
    state.togetherInvite = { from, room, at: Date.now() };
    const T = state.together;
    const suffix = T.role ? '（退出当前房间后可加入）' : '';
    toast(`${from.name} 邀请你一起听${suffix}`, 'info', { text: '查看', fn: () => openTogetherModal() }, 7000);
    if (isTogetherModalOpen()) {
      const dlg = $('#tgDialog');
      if (dlg) dlg.dataset.sig = '';
      renderTogetherModal();
    }
  }
  function handlePresenceData(msg, conn) {
    if (!msg || typeof msg !== 'object') return;
    const me = publicProfile();
    if (msg.t === 'ping') {
      try { conn.send({ t: 'pong', profile: me }); } catch { /* ignore */ }
      return;
    }
    if (msg.t === 'invite') {
      const from = cleanFriend(msg.from) || { id: '', name: sanitizeProfileName(msg.from && msg.from.name) || '好友' };
      if (from.id && from.id === me.id) return;
      try { conn.send({ t: 'invite-ack', from: me }); } catch { /* ignore */ }
      showTogetherInvite(from, msg.room);
    }
  }
  function presenceReqId() {
    return 'r' + tgRandomCode(10) + Date.now().toString(36).slice(-4);
  }
  function settlePresencePending(rid, res) {
    const P = state.presence;
    if (!rid || !P.mqttPending) return;
    const item = P.mqttPending.get(rid);
    if (!item) return;
    P.mqttPending.delete(rid);
    try { item.finish(res, true); } catch { /* ignore */ }
  }
  function handlePresenceMqtt(msg) {
    if (!msg || typeof msg !== 'object') return;
    const P = state.presence;
    const me = publicProfile();
    const from = cleanFriend(msg.from);
    if (msg.t === 'pong' || msg.t === 'invite-ack') {
      if (!msg.rid) return;
      const item = P.mqttPending.get(msg.rid);
      if (!item) return;
      if (from && from.id === me.id) return;
      if (!from) {
        // 兼容未携带完整资料的回应：只认请求发出的目标 id
        if (item.friendId && msg.to && msg.to !== item.friendId) return;
      }
      P.mqttPending.delete(msg.rid);
      const profile = from || { id: item.friendId, name: sanitizeProfileName(msg.from && msg.from.name) || '' };
      const res = msg.t === 'pong'
        ? { online: true, profile, via: 'mqtt' }
        : { online: true, profile, delivered: true, via: 'mqtt' };
      try { item.finish(res, true); } catch { /* ignore */ }
      return;
    }
    if (!from || from.id === me.id) return;
    const bus = P.mqttBus;
    if (!bus || typeof window.TgSignal !== 'object' || typeof window.TgSignal.presenceTopic !== 'function') return;
    const replyTopic = window.TgSignal.presenceTopic(from.id);
    if (!replyTopic) return;
    if (msg.t === 'ping') {
      try { bus.publishTo(replyTopic, { t: 'pong', from: me, to: from.id, rid: msg.rid || '', ts: Date.now() }); } catch { /* ignore */ }
    } else if (msg.t === 'invite') {
      try { bus.publishTo(replyTopic, { t: 'invite-ack', from: me, to: from.id, rid: msg.rid || '', ts: Date.now() }); } catch { /* ignore */ }
      showTogetherInvite(from, msg.room);
    }
  }
  function startPresenceMqtt() {
    const P = state.presence;
    if (!P.started || P.mqttBus || !state.profile.id) return;
    if (!window.TgSignal || typeof window.TgSignal.openPresence !== 'function') return;
    clearTimeout(P.mqttRetryTimer);
    let bus = null;
    try {
      bus = window.TgSignal.openPresence(state.profile.id, {
        onReady: () => {
          if (P.mqttBus !== bus) return;
          P.mqttReady = true;
          resolvePresenceWaiters(true);
          if (isTogetherModalOpen() && state.togetherFriends.length) refreshPresence(false);
        },
        onDown: () => {
          if (P.mqttBus !== bus) return;
          P.mqttReady = false;
        },
        onMessage: (msg) => {
          if (P.mqttBus !== bus) return;
          handlePresenceMqtt(msg);
        },
      });
    } catch {
      P.mqttRetryTimer = setTimeout(() => { if (P.started) startPresenceMqtt(); }, 7000);
      return;
    }
    P.mqttBus = bus;
    P.mqttStarted = true;
    P.mqttReady = !!bus.ready;
  }
  async function spawnPresencePeer() {
    const P = state.presence;
    clearTimeout(P.retryTimer);
    if (typeof window.Peer !== 'function' || !state.profile.id) return;
    const seq = ++P.spawnSeq;
    await ensureIceServers().catch(() => {});
    if (seq !== P.spawnSeq || !P.started) return;
    P.conns.forEach((c) => { try { c.close(); } catch { /* ignore */ } });
    P.conns.clear();
    try { if (P.peer) P.peer.destroy(); } catch { /* ignore */ }
    P.peer = null;
    P.ready = false;
    let peer;
    try {
      peer = new window.Peer(presencePeerId(state.profile.id), iceOptions());
    } catch {
      schedulePresenceRetry(10000);
      return;
    }
    P.peer = peer;
    peer.on('open', () => {
      if (P.peer !== peer) return;
      P.ready = true;
      P.retry = 0;
      resolvePresenceWaiters(true);
      if (isTogetherModalOpen()) {
        if (state.togetherFriends.length) refreshPresence(false);
        else { const dlg = $('#tgDialog'); if (dlg) dlg.dataset.sig = ''; renderTogetherModal(); }
      }
    });
    peer.on('connection', (conn) => {
      if (P.peer !== peer) { try { conn.close(); } catch { /* ignore */ } return; }
      P.conns.add(conn);
      conn.on('data', (msg) => { if (P.peer === peer) handlePresenceData(msg, conn); });
      conn.on('close', () => P.conns.delete(conn));
      conn.on('error', () => P.conns.delete(conn));
    });
    peer.on('error', (err) => {
      if (P.peer !== peer) return;
      P.ready = false;
      resolvePresenceWaiters(presenceMqttReady());
      P.retry += 1;
      // 在线身份 ID 是好友识别你的依据，绝不能因为一次连接冲突就换掉；
      // unavailable-id 通常只是旧连接还没从信令服务器释放（重载/短暂断网），等待后按原 ID 重试即可。
      const conflict = !!(err && err.type === 'unavailable-id');
      if (conflict) schedulePresenceRetry(Math.min(3000 + P.retry * 1200, 12000));
      else schedulePresenceRetry(P.retry < 4 ? 9000 : 30000);
    });
    peer.on('disconnected', () => {
      if (P.peer !== peer) return;
      P.ready = false;
      try { peer.reconnect(); } catch { /* ignore */ }
    });
  }
  function startPresence() {
    const P = state.presence;
    if (P.started || !state.profile.id) return;
    if (typeof window.Peer !== 'function' && !(window.TgSignal && window.TgSignal.openPresence)) return;
    P.started = true;
    P.retry = 0;
    // 稍等启动流程完成后注册在线身份，避免和首屏加载抢资源；MQTT 在线通道独立启动，互不阻塞
    clearTimeout(P.retryTimer);
    clearTimeout(P.mqttRetryTimer);
    P.mqttRetryTimer = setTimeout(() => { if (P.started) startPresenceMqtt(); }, 350);
    P.retryTimer = setTimeout(() => { if (P.started) spawnPresencePeer(); }, 900);
  }
  // 复用一个临时拨号 Peer：检测在线 / 发送邀请时不必每次都重新向信令服务器注册，首次之后基本都是秒连
  function getProbePeer(timeoutMs = 5000) {
    const P = state.presence;
    if (P.dialer && P.dialer.open && !P.dialer.destroyed) return Promise.resolve(P.dialer);
    if (P.dialerPromise) return P.dialerPromise;
    if (typeof window.Peer !== 'function') return Promise.resolve(null);
    P.dialerPromise = new Promise((resolve) => {
      let done = false;
      let timer = 0;
      const finish = (peer) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (!peer) P.dialerPromise = null;
        resolve(peer);
      };
      timer = setTimeout(() => finish(null), timeoutMs);
      let peer;
      try { peer = new window.Peer(undefined, iceOptions()); } catch { finish(null); return; }
      P.dialer = peer;
      peer.on('open', () => {
        if (P.dialer !== peer) { finish(null); return; }
        P.dialerPromise = null;
        finish(peer);
      });
      peer.on('error', () => {
        if (P.dialer === peer) { P.dialer = null; P.dialerPromise = null; }
        try { peer.destroy(); } catch { /* ignore */ }
        finish(null);
      });
      peer.on('disconnected', () => {
        if (P.dialer !== peer) return;
        try { peer.reconnect(); } catch { /* ignore */ }
      });
      peer.on('close', () => {
        if (P.dialer === peer) { P.dialer = null; P.dialerPromise = null; }
      });
    });
    return P.dialerPromise;
  }
  function presenceProbe(friend, msg, timeoutMs = 5000) {
    return new Promise((resolve) => {
      if (typeof window.Peer !== 'function' || !friend || !friend.id) { resolve({ online: false, unavailable: true }); return; }
      if (friend.id === state.profile.id) { resolve({ online: false }); return; }
      const payload = msg || { t: 'ping', from: publicProfile() };
      let done = false;
      let conn = null;
      let timer = 0;
      const finish = (res) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { if (conn) conn.close(); } catch { /* ignore */ }
        resolve(res || { online: false });
      };
      timer = setTimeout(() => finish({ online: false, unavailable: true }), timeoutMs);
      getProbePeer(Math.min(timeoutMs, 5000)).then((peer) => {
        if (done) return;
        if (!peer) { finish({ online: false, unavailable: true }); return; }
        try {
          conn = peer.connect(presencePeerId(friend.id), { reliable: true });
          conn.on('open', () => { try { conn.send(payload); } catch { /* ignore */ } });
          conn.on('data', (m) => {
            if (!m || typeof m !== 'object') return;
            if (payload.t === 'ping' && m.t === 'pong') finish({ online: true, profile: m.profile || null, via: 'peerjs' });
            else if (payload.t === 'invite' && (m.t === 'invite-ack' || m.t === 'pong')) finish({ online: true, profile: m.from || m.profile || null, delivered: true, via: 'peerjs' });
          });
          conn.on('error', (e) => {
            // peer-unavailable 说明信令服务器正常工作、对方确实没注册在线身份；其他错误视为该通道暂不可用
            if (e && e.type === 'peer-unavailable') finish({ online: false });
            else finish({ online: false, unavailable: true });
          });
          conn.on('close', () => { /* wait for timeout or earlier result */ });
        } catch { finish({ online: false, unavailable: true }); }
      });
    });
  }
  /* v5.91：MQTT 在线探测复用常驻自己的主题收回应答，不再每个好友新建连接。
     同一个 Broker 上任意一条消息都能到达；目标不在线时最多等 3 秒，和 PeerJS 并行探测、任一成功即在线。 */
  function presenceProbeMqtt(friend, msg, timeoutMs = 3000) {
    const P = state.presence;
    if (!friend || !friend.id || friend.id === state.profile.id) return Promise.resolve({ online: false });
    if (!P.mqttBus || !P.mqttStarted || typeof window.TgSignal !== 'object' || typeof window.TgSignal.presenceTopic !== 'function') {
      return Promise.resolve({ online: false, unavailable: true });
    }
    const payload = msg || { t: 'ping', from: publicProfile() };
    const rid = presenceReqId();
    const friendTopic = window.TgSignal.presenceTopic(friend.id);
    if (!friendTopic) return Promise.resolve({ online: false });
    return new Promise((resolve) => {
      let done = false, waitTimer = 0, retryTimer = 0, sent = 0, timer = 0;
      const finish = (res, fromHandler) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        clearTimeout(waitTimer);
        clearInterval(retryTimer);
        P.mqttPending.delete(rid);
        resolve(res || { online: false });
      };
      timer = setTimeout(() => finish(sent > 0 ? { online: false, timeout: true } : { online: false, unavailable: true }), timeoutMs);
      P.mqttPending.set(rid, { finish, friendId: friend.id, at: Date.now() });
      const send = () => {
        if (done || sent >= 3) return;
        const bus = P.mqttBus;
        if (!bus || !P.mqttReady) return;
        sent += 1;
        try {
          bus.publishTo(friendTopic, {
            t: payload.t || 'ping',
            from: payload.from || publicProfile(),
            room: payload.room || '',
            rid,
            ts: Date.now(),
          });
        } catch { /* ignore */ }
      };
      waitTimer = setTimeout(send, 40);
      retryTimer = setInterval(send, 900);
    });
  }
  function presenceProbeAny(friend, msg, timeoutMs = 4500) {
    if (!friend || !friend.id || friend.id === state.profile.id) return Promise.resolve({ online: false });
    const payload = msg || { t: 'ping', from: publicProfile() };
    const jobs = [];
    if (typeof window.Peer === 'function') jobs.push(presenceProbe(friend, payload, timeoutMs));
    if (state.presence.mqttStarted) jobs.push(presenceProbeMqtt(friend, payload, Math.min(4000, timeoutMs)));
    if (!jobs.length) return Promise.resolve({ online: false });
    return new Promise((resolve) => {
      let done = false, pending = jobs.length;
      const results = [];
      const finish = (res) => {
        if (done) return;
        done = true;
        resolve(res || { online: false });
      };
      const pick = () => {
        const delivered = results.find((r) => r && (r.delivered || (payload.t !== 'invite' && r.online)));
        if (delivered) return finish(delivered);
        const online = results.find((r) => r && r.online);
        if (online) return finish(online);
        // 只有所有通道都不可用才保留旧状态；只要有一条通道给出了明确否定（对方不在线），就按离线处理
        if (results.length && results.every((r) => r && r.unavailable)) return finish({ online: false, unavailable: true });
        const definite = results.find((r) => r && !r.unavailable);
        return finish(definite || { online: false, timeout: true });
      };
      const onOne = (res) => {
        results.push(res || { online: false });
        pending -= 1;
        if (res && res.online && (payload.t !== 'invite' || res.delivered)) { finish(res); return; }
        if (pending <= 0) pick();
      };
      for (const j of jobs) {
        Promise.resolve(j).then(onOne).catch(() => onOne({ online: false }));
      }
      setTimeout(() => finish(results.find((r) => r && r.online) || { online: false, timeout: true }), timeoutMs + 300);
    });
  }
  async function refreshPresence(force) {
    const P = state.presence;
    const list = state.togetherFriends.slice(0, 16);
    if (P.checking) return;
    if (!list.length) { P.checkedAt = Date.now(); return; }
    if (!force && Date.now() - (P.checkedAt || 0) < 12000) return;
    if (!P.started) { try { startPresence(); } catch { /* ignore */ } }
    P.checking = true;
    if (isTogetherModalOpen()) {
      const dlg = $('#tgDialog');
      if (dlg) dlg.dataset.sig = '';
      renderTogetherModal();
    }
    try {
      // 任一在线通道（PeerJS 或 MQTT）就绪后即可开始探测；MQTT 慢启动时不等 PeerJS 的 6 秒
      if (P.started && !P.ready && !presenceMqttReady()) {
        await waitPresenceReady(2800);
      }
      const results = [];
      let cursor = 0;
      const lane = async () => {
        while (cursor < list.length) {
          const f = list[cursor++];
          if (f.id === state.profile.id) { results.push({ id: f.id, res: { online: false } }); continue; }
          const res = await presenceProbeAny(f, { t: 'ping', from: publicProfile() }, 4200);
          results.push({ id: f.id, res });
        }
      };
      await Promise.all([lane(), lane(), lane(), lane()]);
      const next = {};
      const now = Date.now();
      for (const item of results) {
        const prev = P.online[item.id];
        const res = item.res || {};
        const isOnline = !!res.online;
        // 网络刚启动、两条探测通道都还没就绪时，保留上一次的在线结果，避免把在线好友误判成离线
        const unavailable = !isOnline && !!res.unavailable;
        next[item.id] = {
          online: unavailable && prev ? !!prev.online : isOnline,
          at: now,
          name: (res.profile && sanitizeProfileName(res.profile.name)) || (isOnline ? '' : (prev && prev.name) || ''),
          via: res.via || '',
        };
      }
      P.online = next;
      P.checkedAt = now;
    } finally {
      P.checking = false;
      if (isTogetherModalOpen()) {
        const dlg = $('#tgDialog');
        if (dlg) dlg.dataset.sig = '';
        renderTogetherModal();
      }
    }
  }
    function cleanFriend(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = String(raw.id || '').trim().slice(0, 48);
    if (!/^[A-Za-z0-9_-]{6,48}$/.test(id)) return null;
    if (id === state.profile.id) return null;
    const name = sanitizeProfileName(raw.name) || '好友';
    return { id, name };
  }
  let tgFriendsSaveTimer = 0;
  function persistTogetherFriends() {
    clearTimeout(tgFriendsSaveTimer);
    tgFriendsSaveTimer = setTimeout(() => {
      state.settings.togetherFriends = state.togetherFriends.slice(0, 20);
      persistSettings({ togetherFriends: state.settings.togetherFriends }).catch(() => {});
    }, 140);
  }
  function rememberTogetherFriend(raw, touch) {
    const f = cleanFriend(raw);
    if (!f) return;
    const list = state.togetherFriends.slice();
    const i = list.findIndex((x) => x.id === f.id);
    if (i >= 0) {
      const changed = list[i].name !== f.name;
      if (!changed && !touch) return;
      list[i] = { ...list[i], name: f.name, lastAt: touch ? Date.now() : (list[i].lastAt || Date.now()) };
    } else {
      list.unshift({ ...f, lastAt: Date.now() });
    }
    list.sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0));
    state.togetherFriends = list.slice(0, 20);
    if (f.name && state.presence.online[f.id]) state.presence.online[f.id].name = f.name;
    persistTogetherFriends();
    if (isTogetherModalOpen()) {
      const dlg = $('#tgDialog');
      if (dlg) dlg.dataset.sig = '';
      renderTogetherModal();
    }
  }
  function tgRelTime(ts) {
    const d = Math.max(0, Date.now() - (Number(ts) || 0));
    if (d < 60000) return '刚刚';
    if (d < 3600000) return `${Math.floor(d / 60000)} 分钟前`;
    if (d < 86400000) return `${Math.floor(d / 3600000)} 小时前`;
    if (d < 86400000 * 30) return `${Math.floor(d / 86400000)} 天前`;
    return '很久以前';
  }
  function tgMeStrip() {
    const me = publicProfile();
    const name = sanitizeProfileName(me.name) || '未命名听众';
    return `<div class="tg-me">
      <span class="tg-avatar" aria-hidden="true">${U.esc(profileInitial(name))}</span>
      <div class="tg-me-main"><b>${U.esc(name)}</b><small>你的昵称 · 好友会在邀请里看到</small></div>
      <button class="tg-me-edit" id="tgRename" type="button" title="修改昵称">${icon('sparkle')}<span>改名</span></button>
    </div>`;
  }
  function tgFriendsSig() {
    const P = state.presence;
    const T = state.together;
    return [
      state.profile.name || '',
      P.checking ? 1 : 0,
      P.inviting || '',
      T.role || '',
      T.connected ? 1 : 0,
      state.togetherFriends.map((f) => `${f.id}:${P.online[f.id] ? (P.online[f.id].online ? 1 : 0) : '?'}:${P.online[f.id] && P.online[f.id].name ? P.online[f.id].name : ''}`).join(','),
    ].join('|');
  }
  function tgFriendsBlock() {
    const list = state.togetherFriends || [];
    const P = state.presence;
    const T = state.together;
    let rows = '';
    if (!list.length) {
      rows = `<div class="tg-recent-empty">${icon('cupPhone')}<span>还没有一起听记录。和好友完成一次一起听后，会出现在这里，下次可以一键邀请。</span></div>`;
    } else {
      rows = list.map((f) => {
        const st = P.online[f.id];
        const known = !!st;
        const online = !!(st && st.online);
        const showName = sanitizeProfileName((st && st.name) || f.name) || '好友';
        const checking = !!P.checking;
        const inviting = P.inviting === f.id;
        let disabled = false;
        let label = '邀请';
        let tip = '发送一起听邀请';
        if (inviting) { disabled = true; label = '邀请中'; }
        else if (T.role === 'guest') { disabled = true; tip = '先退出当前房间，再邀请好友一起听'; }
        else if (T.role === 'host' && [...T.guests.values()].filter((g) => g.hello).length >= TG_MAX_GUESTS) { disabled = true; tip = '房间人数已满，先请部分听众离开再邀请'; }
        else if (checking) { disabled = true; label = '检测中'; tip = '正在检测对方是否在线'; }
        else if (!online) { disabled = true; label = '离线'; tip = '对方当前不在线，无法发送邀请'; }
        else if (P.inviting) { disabled = true; tip = '正在发送另一个邀请'; }
        const sub = inviting
          ? '正在发送邀请…'
          : checking
            ? '正在检测在线状态…'
            : known
              ? (online ? `在线 · 上次一起听 ${tgRelTime(f.lastAt)}` : `离线 · 上次一起听 ${tgRelTime(f.lastAt)}`)
              : `上次一起听 ${tgRelTime(f.lastAt)}`;
        return `<div class="tg-friend${online ? ' is-online' : ''}${disabled && !online ? ' is-off' : ''}" data-fid="${U.esc(f.id)}">
          <span class="tg-avatar" aria-hidden="true">${U.esc(profileInitial(showName))}<i class="tg-presence-dot" aria-hidden="true"></i></span>
          <div class="tg-friend-main"><b>${U.esc(showName)}</b><small>${U.esc(sub)}</small></div>
          <button class="tg-friend-btn" type="button" data-invite-fid="${U.esc(f.id)}" ${disabled ? 'disabled' : ''} title="${U.esc(tip)}">
            ${inviting ? `${icon('loader', 'spin')}<span>${label}</span>` : `<span>${label}</span>`}
          </button>
        </div>`;
      }).join('');
    }
    return `<div class="tg-block tg-recent">
      <div class="tg-block-title tg-recent-head">
        <span class="tg-recent-title">${icon('history')}<span>以前一起听过</span></span>
        <button class="tg-recent-refresh${P.checking ? ' is-busy' : ''}" id="tgRefreshPresence" type="button" title="重新检测好友在线状态" ${P.checking ? 'disabled' : ''}>${icon('retry')}<span>刷新</span></button>
      </div>
      <div class="tg-recent-list">${rows}</div>
      <div class="tg-recent-tip">只有对方也在线（打开着 Fairy Music）时才能发送邀请；点击在线好友的「邀请」即可一键邀请进入你的一起听房间。</div>
    </div>`;
  }
  function waitPeerOpen(peer, ms = 6000) {
    return new Promise((resolve) => {
      if (!peer) { resolve(false); return; }
      if (peer.open && !peer.destroyed) { resolve(true); return; }
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearInterval(tick);
        clearTimeout(to);
        resolve(ok);
      };
      const tick = setInterval(() => {
        if (peer.open && !peer.destroyed) finish(true);
        else if (peer.destroyed) finish(false);
      }, 80);
      const to = setTimeout(() => finish(!!(peer.open && !peer.destroyed)), ms);
      try { peer.on('open', () => finish(true)); } catch { /* ignore */ }
    });
  }
  async function togetherInviteFriend(friendId) {
    const P = state.presence;
    const T = state.together;
    if (P.inviting) return;
    const friend = state.togetherFriends.find((f) => f.id === friendId);
    if (!friend) return;
    if (T.role === 'guest') { toast('你正在和房主一起听，先退出当前房间再邀请好友', 'info', null, 2600); return; }
    if (T.role === 'host' && [...T.guests.values()].filter((g) => g.hello).length >= TG_MAX_GUESTS) { toast('房间人数已满，先请部分听众离开再邀请', 'info', null, 2600); return; }
    if (!sanitizeProfileName(state.profile.name)) { openProfileDialog({}); return; }
    if (state.togetherInvite) state.togetherInvite = null;
    P.inviting = friend.id;
    const dlg = $('#tgDialog');
    if (dlg) dlg.dataset.sig = '';
    renderTogetherModal();
    try {
      if (T.role !== 'host' || !T.room) {
        await togetherHostStart();
        if (state.together.role !== 'host' || !state.together.room) {
          const msg = state.together.status || '创建一起听房间失败，请稍后重试';
          toast(msg, 'err', null, 3000);
          return;
        }
      }
      const peerReady = await waitPeerOpen(state.together.peer, 4500);
      if (!peerReady && !state.together.mqttHostReady) {
        const roomCode = state.together.room || '';
        if (state.together.mqttHostBus) {
          toast(`当前网络无法使用在线邀请，请把房间码 ${roomCode} 直接告诉好友`, 'info', null, 4200);
        } else {
          toast('房间正在连接信令服务器，请稍后再点一次邀请', 'info', null, 3000);
        }
        return;
      }
      const room = state.together.room;
      const res = await presenceProbeAny(friend, { t: 'invite', from: publicProfile(), room }, 9000);
      const online = !!(res && res.online);
      const showName = sanitizeProfileName((res.profile && res.profile.name) || friend.name) || '好友';
      P.online[friend.id] = { online, at: Date.now(), name: online ? showName : '' };
      if (online && res.delivered) {
        toast(`已邀请「${showName}」加入一起听房间 ${room}`, 'ok', null, 3400);
      } else if (online) {
        toast(`已通知「${showName}」，但对方没有确认收到邀请`, 'info', null, 3000);
      } else {
        toast(`「${friend.name || '好友'}」当前不在线，无法发送邀请`, 'info', null, 2800);
      }
    } finally {
      P.inviting = '';
      const d2 = $('#tgDialog');
      if (d2) d2.dataset.sig = '';
      if (isTogetherModalOpen()) renderTogetherModal();
    }
  }

/* ================================================================== v5.71：一起听（多人房间 / 借鉴 NeriPlayer） */
  const TG_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const TG_MAX_GUESTS = 12;
  const TG_WATCHDOG_PAUSE_MS = 9000;
  const TG_WATCHDOG_DROP_MS = 18000;
  const TG_RECONNECT_MAX = 10;
  // v5.94：借鉴 NeriPlayer 的听众自检 / 请求确认 / 成员保活机制
  const TG_GUEST_SEEN_TIMEOUT_MS = 14000;
  const TG_AUDIO_STALL_MS = 7000;
  const TG_CMD_RETRY_MS = 1800;
  const TG_CMD_TTL_MS = 8500;
  function tgRandomCode(n = 6) {
    let out = '';
    try {
      const buf = new Uint32Array(n);
      crypto.getRandomValues(buf);
      for (let i = 0; i < n; i++) out += TG_ALPHABET[buf[i] % TG_ALPHABET.length];
    } catch {
      for (let i = 0; i < n; i++) out += TG_ALPHABET[Math.floor(Math.random() * TG_ALPHABET.length)];
    }
    return out;
  }
  /* v5.69：跨网络连接需要 TURN 中继。旧版只配置了 STUN，对称 NAT / 不同运营商之间无法直连；
     这里由主进程向 Cloudflare 获取临时 TURN 凭据（覆盖 UDP / TCP / TLS），缓存 40 分钟。 */
  const ICE_STUN_SERVERS = [
    { urls: 'stun:stun.cloudflare.com:3478' },
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun.miwifi.com:3478' },
    { urls: 'stun:stun.chat.bilibili.com:3478' },
  ];
  const iceTurnState = { servers: [], at: 0, inflight: null };
  async function ensureIceServers(force = false) {
    const TTL = 40 * 60 * 1000;
    const SOFT = 20 * 60 * 1000; // 21 分钟内拿到的凭据直接复用（force 也不例外），避免加入房间前卡在凭据请求上
    const age = iceTurnState.at ? Date.now() - iceTurnState.at : Infinity;
    if (iceTurnState.servers.length && age < TTL && (!force || age < SOFT)) return true;
    if (iceTurnState.inflight) return iceTurnState.inflight;
    const host = api || fairyPlatform.getDesktopBridge();
    const fetcher = host && typeof host.getTurnCreds === 'function' ? host.getTurnCreds : null;
    if (!fetcher) return false;
    iceTurnState.inflight = (async () => {
      try {
        const r = await fetcher.call(host, force);
        const list = r && r.ok && Array.isArray(r.iceServers)
          ? r.iceServers.filter((s) => s && s.urls && (Array.isArray(s.urls) ? s.urls.length : s.urls) && s.username && s.credential)
          : [];
        if (list.length) {
          iceTurnState.servers = list;
          iceTurnState.at = Date.now();
          return true;
        }
      } catch (e) { /* ignore */ }
      // 刷新失败时保留旧缓存（仍可能在有效期内），避免一次网络抖动就让后续连接失去中继
      return false;
    })();
    try { return await iceTurnState.inflight; } finally { iceTurnState.inflight = null; }
  }
  function iceOptions(policy) {
    const config = { iceServers: ICE_STUN_SERVERS.concat(iceTurnState.servers || []), iceCandidatePoolSize: 4 };
    if (policy) config.iceTransportPolicy = policy;
    return { debug: 0, config };
  }
  /* ---------- v5.71：一起听低延迟管线（同省目标 < 300ms） ---------- */
  // 1) SDP 调整 Opus：10ms 帧、关闭 DTX、开启带内 FEC、立体声 160kbps，降低打包 / 静音等待延迟
  function tgLowLatencySdp(sdp) {
    let out = String(sdp || '');
    if (!out) return out;
    const pts = [];
    out.replace(/a=rtpmap:(\d+)\s+opus\/48000(?:\/\d+)?/gi, (m, pt) => { pts.push(pt); return m; });
    const addParams = 'minptime=10;ptime=10;useinbandfec=1;usedtx=0;maxaveragebitrate=160000;stereo=1;sprop-stereo=1';
    for (const pt of pts) {
      const fmtpRe = new RegExp(`a=fmtp:${pt}\\s+([^\\r\\n]*)`, 'i');
      const fm = out.match(fmtpRe);
      if (fm) {
        const map = new Map();
        for (const part of String(fm[1] || '').split(';')) {
          const x = part.trim();
          if (!x) continue;
          const i = x.indexOf('=');
          if (i > 0) map.set(x.slice(0, i), x.slice(i + 1));
          else map.set(x, '');
        }
        map.set('minptime', '10');
        map.set('ptime', '10');
        map.set('useinbandfec', '1');
        map.set('usedtx', '0');
        map.set('maxaveragebitrate', '160000');
        map.set('stereo', '1');
        map.set('sprop-stereo', '1');
        const rebuilt = Array.from(map.entries()).map(([k, v]) => (v === '' ? k : `${k}=${v}`)).join(';');
        out = out.replace(fm[0], `a=fmtp:${pt} ${rebuilt}`);
      } else {
        const mapLine = new RegExp(`(a=rtpmap:${pt}\\s+[^\\r\\n]*)`, 'i');
        if (mapLine.test(out)) out = out.replace(mapLine, `$1\r\na=fmtp:${pt} ${addParams}`);
      }
    }
    if (/^a=ptime:\d+/mi.test(out)) out = out.replace(/^a=ptime:\d+/gmi, 'a=ptime:10');
    return out;
  }
  // 2) 接收端把 WebRTC 自适应抖动缓冲压到最低安全值；发送端标记音乐内容并拉高码率优先级
  function tgTunePeerConnection(pc) {
    if (!pc) return;
    const apply = () => {
      try {
        if (typeof pc.getReceivers === 'function') {
          for (const r of pc.getReceivers()) {
            try { if ('jitterBufferTarget' in r) r.jitterBufferTarget = 0; } catch { /* ignore */ }
            try { if ('playoutDelayHint' in r) r.playoutDelayHint = 0; } catch { /* ignore */ }
            try { if (r.track) r.track.contentHint = 'music'; } catch { /* ignore */ }
          }
        }
      } catch { /* ignore */ }
      try {
        if (typeof pc.getSenders === 'function') {
          for (const s of pc.getSenders()) {
            try { if (s.track) s.track.contentHint = 'music'; } catch { /* ignore */ }
            try {
              if (typeof s.getParameters === 'function' && typeof s.setParameters === 'function') {
                const p = s.getParameters();
                const enc = p && Array.isArray(p.encodings) ? p.encodings[0] : null;
                if (enc) {
                  let dirty = false;
                  if (!enc.maxBitrate || enc.maxBitrate < 160000) { enc.maxBitrate = 160000; dirty = true; }
                  if ('networkPriority' in enc && enc.networkPriority !== 'high') { enc.networkPriority = 'high'; dirty = true; }
                  if (dirty) { const pr = s.setParameters(p); if (pr && pr.catch) pr.catch(() => {}); }
                }
              }
            } catch { /* ignore */ }
          }
        }
      } catch { /* ignore */ }
    };
    apply();
    setTimeout(apply, 150);
    setTimeout(apply, 700);
    setTimeout(apply, 1800);
    try { if (typeof pc.addEventListener === 'function') { pc.addEventListener('track', apply); pc.addEventListener('connectionstatechange', apply); } } catch { /* ignore */ }
  }
  function tgBindCall(call) {
    if (!call) return;
    const tune = () => tgTunePeerConnection(call.peerConnection);
    tune();
    try { call.on('stream', tune); } catch { /* ignore */ }
    setTimeout(tune, 350);
    const pc = call.peerConnection;
    if (pc && !pc._tgIceHealBound && typeof pc.addEventListener === 'function') {
      pc._tgIceHealBound = true;
      let healTimer = 0, lastRestartAt = 0;
      pc.addEventListener('iceconnectionstatechange', () => {
        const st = pc.iceConnectionState;
        if (st === 'connected' || st === 'completed') {
          if (healTimer) { clearTimeout(healTimer); healTimer = 0; }
        } else if (st === 'disconnected' && !healTimer) {
          healTimer = setTimeout(() => {
            healTimer = 0;
            const now = Date.now();
            if (pc.connectionState === 'closed' || pc.iceConnectionState !== 'disconnected') return;
            if (now - lastRestartAt < 90000 || typeof pc.restartIce !== 'function') return;
            lastRestartAt = now;
            try { pc.restartIce(); } catch { /* ignore */ }
          }, 4000);
        }
      });
      try { call.on('close', () => { if (healTimer) { clearTimeout(healTimer); healTimer = 0; } }); } catch { /* ignore */ }
    }
  }
  // 保持 <audio> 低延迟直出（避免 Chromium 下 MediaStream 经 WebAudio 解码静默无声或增加缓冲延迟）；
  // 房主暂停时远端元素持续拉流并用 muted 静音，避免 a.pause() 造成 RTP 缓冲积压与恢复播放时进度漂移。
  function tgSetGuestPlaying(playing) {
    try {
      const a = state.together.audio;
      if (!a) return;
      if (playing) {
        tgRouteGuestAudio(a);
        a.muted = false;
        a.volume = effectiveVolume();
        if (a.paused) { const pr = a.play(); if (pr && pr.catch) pr.catch(() => {}); }
      } else if (a.srcObject) {
        a.muted = true;
      } else {
        a.muted = false;
        a.pause();
      }
    } catch { /* ignore */ }
  }
  function tgPauseGuestAudio() {
    try { if (state.together.audio) { state.together.audio.muted = false; state.together.audio.pause(); } } catch { /* ignore */ }
  }
  /* ---------- v5.75：一起听备用信令（公共 MQTT 总线 + 原生 RTCPeerConnection） ---------- */
  function tgConnShim(peerId) {
    const handlers = { open: [], data: [], close: [], error: [] };
    let dc = null, closeEmitted = false, opened = false;
    const shim = {
      peer: peerId || '', open: false, _closed: false,
      on(ev, fn) {
        if (!handlers[ev]) handlers[ev] = [];
        handlers[ev].push(fn);
        if (ev === 'open' && shim.open) setTimeout(() => { try { fn(); } catch { /* ignore */ } }, 0);
        return shim;
      },
      emit(ev, ...args) {
        for (const fn of (handlers[ev] || []).slice()) { try { fn(...args); } catch { /* ignore */ } }
      },
      send(obj) {
        if (!shim.open || !dc || dc.readyState !== 'open') throw new Error('data channel closed');
        dc.send(JSON.stringify(obj));
      },
      bufferedAmount() { try { return (dc && dc.bufferedAmount) || 0; } catch { return 0; } },
      close() {
        if (shim._closed) return;
        shim._closed = true;
        shim.open = false;
        try { if (dc) dc.close(); } catch { /* ignore */ }
      },
      _bind(channel) {
        dc = channel;
        try { dc.binaryType = 'arraybuffer'; } catch { /* ignore */ }
        const fireOpen = () => {
          if (opened || shim._closed) return;
          opened = true;
          shim.open = true;
          shim.emit('open');
        };
        dc.onopen = fireOpen;
        dc.onmessage = (ev) => {
          if (shim._closed) return;
          let msg = null;
          try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data)); } catch { return; }
          shim.emit('data', msg);
        };
        dc.onclose = () => {
          if (closeEmitted) return;
          closeEmitted = true;
          shim.open = false;
          shim.emit('close');
        };
        dc.onerror = (e) => { shim.emit('error', e); };
        if (dc.readyState === 'open') setTimeout(fireOpen, 0);
      },
    };
    return shim;
  }
  function tgHostActiveFor(T, code) {
    return !!T && state.together === T && T.role === 'host' && T.room === code;
  }
  function tgOpenRoomSignal(code, handlers, opts) {
    const S = window.TgSignal;
    const o = opts || {};
    if (S && typeof S.openMesh === 'function' && typeof S.roomTopic === 'function') {
      const topic = o.topic || S.roomTopic(code);
      if (o.cryptoKey) {
        const h = Object.assign({}, handlers, {
          encrypt: (obj) => TogetherCore.encryptJsonEnvelope(o.cryptoKey, obj, topic),
          decrypt: (wire) => TogetherCore.decryptJsonEnvelope(o.cryptoKey, wire, topic),
        });
        if (o.allowPlain === false) h.allowPlain = false;
        return (S.openHybridMesh || S.openMesh)(topic, h);
      }
      return (S.openHybridMesh || S.openMesh)(topic, handlers);
    }
    return S.openRoom(code, handlers, { topic: o.topic });
  }
  const _tgEngineSrcNodes = new WeakMap();
  function tgRouteGuestAudio(el) {
    const a = el || (state.together && state.together.audio);
    if (!a) return;
    // 若曾接入 Engine WebAudio 图，断开恢复原声直出，保证低延迟和可靠解码发声
    try {
      if (a._inEngineGraph && _tgEngineSrcNodes) {
        const src = _tgEngineSrcNodes.get(a);
        if (src) { try { src.disconnect(); } catch { /* ignore */ } }
      }
    } catch { /* ignore */ }
    a._inEngineGraph = false;
    a.muted = false;
    a.volume = effectiveVolume();
  }
  function tgDetachRoomAudioFromEngine() {
    try {
      const T = state.together;
      const a = T && T.audio;
      if (!a) return;
      if (a._inEngineGraph && typeof Engine !== 'undefined' && Engine.ctx) {
        const src = _tgEngineSrcNodes.get(a);
        if (src) { try { src.disconnect(); } catch { /* ignore */ } }
        a._inEngineGraph = false;
      }
      a.volume = effectiveVolume();
    } catch { /* ignore */ }
  }
  function tgHostMqttStop(T, graceMs) {
    if (!T) return;
    clearTimeout(T.peerRetryTimer);
    T.peerRetryTimer = 0;
    const bus = T.mqttHostBus;
    T.mqttHostBus = null;
    const secureBus = T.mqttSecureHostBus;
    T.mqttSecureHostBus = null;
    if (secureBus) { try { secureBus.close(); } catch { /* ignore */ } }
    T.mqttHostReady = false;
    const pcs = T.mqttHostPcs;
    T.mqttHostPcs = new Map();
    const room = T.room || '';
    const needBye = !!(bus && graceMs > 0 && pcs && pcs.size && room);
    if (needBye) {
      // v5.93：备用线路听众不会因为 WebRTC 连接关闭立刻退出，先通过 MQTT 发 directed bye，再留一点时间等消息发出
      for (const sig of pcs.keys()) {
        try { bus.publish({ v: 1, room, from: 'h', to: 'g:' + sig, kind: 'bye' }); } catch { /* ignore */ }
      }
    }
    const closeAll = () => {
      if (bus) { try { bus.close(); } catch { /* ignore */ } }
      if (pcs) {
        for (const s of pcs.values()) {
          s.closed = true;
          clearTimeout(s.deadline);
          try { if (s.conn) s.conn.close(); } catch { /* ignore */ }
          try { s.pc.close(); } catch { /* ignore */ }
        }
      }
    };
    if (needBye) setTimeout(closeAll, graceMs);
    else closeAll();
  }
  function tgHostMqttDrop(T, sig) {
    const s = T && T.mqttHostPcs ? T.mqttHostPcs.get(sig) : null;
    if (!s) return;
    T.mqttHostPcs.delete(sig);
    s.closed = true;
    clearTimeout(s.deadline);
    s.deadline = 0;
    try { s.pc.onicecandidate = null; s.pc.ondatachannel = null; s.pc.onconnectionstatechange = null; s.pc.close(); } catch { /* ignore */ }
    try { if (s.conn) s.conn.close(); } catch { /* ignore */ }
    const peerId = 'mqtt-' + sig;
    if (T.guests && T.guests.get(peerId)) tgRemoveGuest(peerId, { silent: false });
  }
  async function tgHostMqttOnMessage(T, code, bus, msg) {
    if (!msg || msg.v !== 1 || msg.to !== 'h') return;
    if (typeof msg.from !== 'string' || msg.from.indexOf('g:') !== 0) return;
    const sig = msg.from.slice(2);
    if (!/^[A-Z0-9]{6,14}$/.test(sig)) return;
    const sendTo = (to, kind, extra) => {
      try { bus.publish(Object.assign({ v: 1, room: code, from: 'h', to, kind }, extra || {})); } catch { /* ignore */ }
    };
    const resendSession = (sess, to) => {
      if (!sess || sess.closed) return;
      if (sess.answerSdp) sendTo(to, 'answer', { sdp: sess.answerSdp });
      for (const c of sess.cands || []) sendTo(to, 'ice', { candidate: c });
    };
    if (msg.kind === 'bye') { tgHostMqttDrop(T, sig); return; }
    if (msg.kind === 'ice') {
      const s = T.mqttHostPcs.get(sig);
      if (!s || s.closed || !msg.candidate) return;
      if (!s.remoteSet) { if (s.pending.length < 80) s.pending.push(msg.candidate); return; }
      try { await s.pc.addIceCandidate(msg.candidate); } catch { /* ignore */ }
      return;
    }
    if (msg.kind !== 'offer' || typeof msg.sdp !== 'string' || !msg.sdp) return;
    if (T.settings && T.settings.roomLocked) {
      sendTo(msg.from, 'room-locked', {});
      return;
    }
    const old = T.mqttHostPcs.get(sig);
    if (old && !old.closed) {
      // 听众没收到 answer / ICE 时会重发 offer（多 Broker 并发时也会收到同一份 offer 的副本）：
      // 复用现有会话并重发应答，不重复协商、不拆已建立的连接
      if (old.offerSdp === msg.sdp || old.remoteSdp === msg.sdp || (msg.sdp && old.remoteSdp === msg.sdp) || old.remoteSet) { resendSession(old, msg.from); return; }
      tgHostMqttDrop(T, sig);
    }
    const peerId = 'mqtt-' + sig;
    if (T.guests.size >= TG_MAX_GUESTS) {
      sendTo(msg.from, 'busy', { msg: '房间人数已满' });
      return;
    }
    let pc = null;
    try { pc = new RTCPeerConnection(iceOptions().config); } catch { return; }
    // v5.93：备用线路也启用低延迟抖动缓冲与音乐码率调优（之前只有 PeerJS 主线路设置了）
    try { tgTunePeerConnection(pc); } catch { /* ignore */ }
    const sess = { sig, peerId, pc, conn: null, pending: [], remoteSet: false, remoteSdp: msg.sdp || '', offerSdp: msg.sdp || '', answerSdp: '', cands: [], closed: false, deadline: 0, remoteStream: null };
    T.mqttHostPcs.set(sig, sess);
    const endSess = () => {
      if (sess.closed) return;
      sess.closed = true;
      clearTimeout(sess.deadline);
      sess.deadline = 0;
      if (T.mqttHostPcs.get(sig) === sess) T.mqttHostPcs.delete(sig);
      try { pc.onicecandidate = null; pc.ondatachannel = null; pc.onconnectionstatechange = null; pc.close(); } catch { /* ignore */ }
      if (sess.conn) { try { sess.conn.close(); } catch { /* ignore */ } }
      if (T.guests.get(peerId)) tgRemoveGuest(peerId, { silent: false });
    };
    // 半途而废的听众不会发 bye：18 秒内没连上就回收会话与音频轨，避免泄漏
    sess.deadline = setTimeout(() => {
      if (sess.closed) return;
      if (pc.connectionState !== 'connected') endSess();
    }, 18000);
    pc.onicecandidate = (e) => {
      if (!e.candidate || sess.closed) return;
      const c = e.candidate.toJSON ? e.candidate.toJSON() : { candidate: e.candidate.candidate };
      if (c && sess.cands.length < 48) sess.cands.push(c);
      sendTo(msg.from, 'ice', { candidate: c });
    };
    pc.ondatachannel = (e) => {
      const shim = tgConnShim(peerId);
      sess.conn = shim;
      shim._bind(e.channel);
      tgHostOnConn(shim);
    };
    pc.ontrack = (ev) => {
      if (sess.closed) return;
      const remote = (ev.streams && ev.streams[0]) || new MediaStream([ev.track]);
      sess.remoteStream = remote;
      const gg = T.guests.get(peerId);
      if (gg) gg.remoteStream = remote;
      if (T.guestDj && T.guestDj.peerId === peerId) tgHostAttachDjAudio();
    };
    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      if (st === 'connected') { clearTimeout(sess.deadline); sess.deadline = 0; return; }
      if (st === 'failed' || st === 'closed') endSess();
    };
    try {
      const stream = tgHostOutgoingStream();
      const track = stream && stream.getAudioTracks()[0];
      if (track) pc.addTrack(track, stream);
      await pc.setRemoteDescription({ type: 'offer', sdp: msg.sdp });
      sess.remoteSdp = msg.sdp;
      sess.remoteSet = true;
      for (const c of sess.pending.splice(0)) { try { await pc.addIceCandidate(c); } catch { /* ignore */ } }
      const answer = await pc.createAnswer();
      // v5.93：备用线路回答同样套用 10ms 帧长 / 立体声 / 160kbps / FEC 的低延迟 SDP
      await pc.setLocalDescription({ type: 'answer', sdp: tgLowLatencySdp(answer.sdp) });
      if (sess.closed || !pc.localDescription) return;
      sess.answerSdp = pc.localDescription.sdp;
      resendSession(sess, msg.from);
    } catch {
      endSess();
    }
  }
  function tgHostMqttStart(T, code) {
    if (!window.TgSignal) return;
    const old = T.mqttHostBus;
    if (old) { try { old.close(); } catch { /* ignore */ } T.mqttHostBus = null; }
    const oldSec = T.mqttSecureHostBus;
    if (oldSec) { try { oldSec.close(); } catch { /* ignore */ } T.mqttSecureHostBus = null; }
    if (!T.mqttHostPcs || !(T.mqttHostPcs instanceof Map)) T.mqttHostPcs = new Map();
    const bus = tgOpenRoomSignal(code, {
      onReady: () => {
        if (!tgHostActiveFor(T, code) || T.mqttHostBus !== bus) return;
        T.mqttHostReady = true;
        updateTogetherChrome();
        renderTogetherModal();
      },
      onDown: () => {
        if (T.mqttHostBus !== bus) return;
        T.mqttHostReady = T.mqttSecureHostBus ? !!(T.mqttSecureHostReady) : false;
      },
      onMessage: (msg) => {
        if (!tgHostActiveFor(T, code) || T.mqttHostBus !== bus) return;
        tgHostMqttOnMessage(T, code, bus, msg).catch(() => {});
      },
    });
    T.mqttHostBus = bus;
    if (T.roomKey) {
      const secureTopic = TogetherCore.secureRoomTopic(code, T.roomKey);
      const sbus = tgOpenRoomSignal(code, {
        onReady: () => {
          if (!tgHostActiveFor(T, code) || T.mqttSecureHostBus !== sbus) return;
          T.mqttSecureHostReady = true;
          T.mqttHostReady = true;
          updateTogetherChrome();
          renderTogetherModal();
        },
        onDown: () => {
          if (T.mqttSecureHostBus !== sbus) return;
          T.mqttSecureHostReady = false;
          if (T.mqttHostBus) T.mqttHostReady = true;
        },
        onMessage: (msg) => {
          if (!tgHostActiveFor(T, code) || T.mqttSecureHostBus !== sbus) return;
          tgHostMqttOnMessage(T, code, sbus, msg).catch(() => {});
        },
      }, { topic: secureTopic, cryptoKey: T.roomKey, allowPlain: false });
      T.mqttSecureHostBus = sbus;
    }
  }
  function tgHostSignalReissue(T, code, retry) {
    if (!tgHostActiveFor(T, code)) return;
    const nextCode = tgRandomCode(6);
    T.room = nextCode;
    T.peer = null;
    tgHostMqttStart(T, nextCode);
    tgHostStartPeer(T, nextCode, (retry || 0) + 1);
    toast(`房间码已更新为 ${nextCode}`, 'info', null, 2800);
    updateTogetherChrome();
    renderTogetherModal();
  }
  function tgHostStartPeer(T, code, retry) {
    if (!tgHostActiveFor(T, code)) return;
    if (typeof window.Peer !== 'function') return;
    let peer;
    try { peer = new window.Peer(`fairylisten-v1-${code}`, iceOptions()); } catch { return; }
    T.peer = peer;
    const alive = () => tgHostActiveFor(T, code) && T.peer === peer;
    const restartLater = (delay) => {
      if (!tgHostActiveFor(T, code)) return;
      clearTimeout(T.peerRetryTimer);
      T.peerRetryTimer = setTimeout(() => {
        T.peerRetryTimer = 0;
        if (!tgHostActiveFor(T, code)) return;
        if (T.peer && T.peer !== peer && !T.peer.destroyed && T.peer.open) return;
        if (T.peer === peer) {
          if (peer.open && !peer.disconnected && !peer.destroyed) return;
          T.peer = null;
          try { peer.destroy(); } catch { /* ignore */ }
        }
        tgHostStartPeer(T, code, (retry || 0) + 1);
      }, delay);
    };
    peer.on('open', () => {
      if (!alive()) return;
      clearTimeout(T.peerRetryTimer);
      T.peerRetryTimer = 0;
      T.peerDown = false;
      state.together.status = '';
      updateTogetherChrome();
      renderTogetherModal();
      tgStartBroadcast();
    });
    peer.on('connection', (conn) => {
      if (!alive()) { try { conn.close(); } catch { /* ignore */ } return; }
      tgHostOnConn(conn);
    });
    peer.on('call', (call) => {
      if (!alive()) { try { call.close(); } catch { /* ignore */ } return; }
      const pid = call.peer || '';
      const prev = pid ? state.together.calls.get(pid) : null;
      if (prev && prev !== call) { try { prev.close(); } catch { /* ignore */ } }
      if (pid) state.together.calls.set(pid, call);
      const g = pid ? state.together.guests.get(pid) : null;
      if (g) g.call = call;
      tgBindCall(call);
      const clean = () => {
        const cur = state.together;
        if (pid && cur.calls.get(pid) === call) cur.calls.delete(pid);
        const gg = pid ? cur.guests.get(pid) : null;
        if (gg && gg.call === call) gg.call = null;
        if (gg && gg.remoteStream && call._tgStream === gg.remoteStream) gg.remoteStream = null;
      };
      call.on('close', clean);
      call.on('stream', (remote) => {
        if (!remote) return;
        call._tgStream = remote;
        const cur = state.together;
        const gg = pid ? cur.guests.get(pid) : null;
        if (gg) gg.remoteStream = remote;
        if (cur.guestDj && cur.guestDj.peerId === pid) tgHostAttachDjAudio();
      });
      call.on('error', () => {});
      try {
        const answer = tgHostOutgoingStream();
        call.answer(answer, { sdpTransform: tgLowLatencySdp });
      } catch { try { call.close(); } catch { /* ignore */ } clean(); }
    });
    // 主信令的 WebSocket 掉线时 PeerJS 只重连信令，不会断开已建立的 WebRTC 音频/数据连接。
    // 这里主动重连并设一个兜底重建计时器，避免房主长时间收不到新听众的 PeerJS 邀请。
    peer.on('disconnected', () => {
      if (!alive()) return;
      T.peerDown = true;
      try { peer.reconnect(); } catch { /* ignore */ }
      restartLater(8000);
    });
    peer.on('close', () => {
      if (!alive()) return;
      T.peerDown = true;
      if (T.peer === peer) T.peer = null;
      restartLater(1200);
    });
    peer.on('error', (err) => {
      if (!alive()) return;
      const type = err && err.type;
      if (type === 'unavailable-id') {
        try { peer.destroy(); } catch { /* ignore */ }
        if (T.peer === peer) T.peer = null;
        if ((retry || 0) < 2) tgHostSignalReissue(T, code, retry || 0);
        else {
          T.status = '房间码冲突，请关闭房间后重试';
          T.statusType = 'err';
          renderTogetherModal();
        }
        return;
      }
      // 主信令异常不再直接关闭房间：已建立的会话与备用信令通道不受影响。
      // 旧版只在 peer.destroyed/disconnected 时才重试，很多人停留在半开状态导致永远不再重连；这里统一兜底。
      T.peerDown = true;
      if (!peer.open || peer.destroyed || peer.disconnected) restartLater(Math.min(12000, 1800 * Math.pow(1.6, Math.min(retry || 0, 4))));
    });
  }
    function tgFreshState(prev) {
    prev = prev || {};
    return {
      role: '', room: '', peer: null, conn: null, call: null, calls: new Map(), guests: new Map(),
      audio: prev.audio || null, silentStream: null, silentCtx: null,
      state: null, recvAt: 0,
      status: prev.status || '', statusType: prev.statusType || '', connected: false, tick: 0,
      broadcast: 0, busy: false, peerName: '', settings: null, members: [], queue: null,
      qRev: 0, rev: 0, votes: {}, chat: [], lastStateAt: 0, clockOffset: 0, clockSynced: false, rtt: 0,
      pingTimer: 0, watchdog: 0, hostOffline: false, reconnectAttempt: 0, reconnectTimer: 0,
      reconnecting: false, everConnected: false, gen: prev.gen || 0, linkGen: prev.linkGen || 0,
      hostId: '', selfId: '', selfName: '', lastQSig: '', lastQSigAt: 0,
      transport: '', prefTransport: '', attempt: 0, attemptTimeout: 0,
      peerDown: false, peerRetryTimer: 0,
      prevExclusive: false,
      mqttBus: null, mqttPc: null, mqttGuestSig: '',
      mqttHostBus: null, mqttHostPcs: new Map(), mqttHostReady: false, mqttSecureHostBus: null,
      roomKey: '', roomPassHash: '', passHash: '', banKeys: new Set(), rateLimiter: null, clockEst: null,
      playoutLagSec: 0, linkKind: '', linkStatsAt: 0, netTier: 'good', joinPassword: '', kicked: false, intentionalClose: false, selfDjGraceTimer: 0,
      guestDj: null, selfDj: false, hostSaved: null, selfDjRev: 0, hostHandover: false, djSyncTimer: 0,
      pendingCmd: null, cmdSeq: 0, lastSyncReqAt: 0, audioIssueSince: 0, djQueueSig: '', guestSweepAt: 0,
    };
  }
  function tgSanitizeSong(song) {
    if (!song) return null;
    return {
      uid: song.uid,
      platform: song.platform || '',
      id: song.id || '',
      title: song.title || '',
      artist: song.artist || '',
      album: song.album && song.album !== '哔哩哔哩视频' ? song.album : '',
      duration: Number(song.duration) || 0,
      cover: /^https?:\/\//i.test(String(song.cover || '')) ? song.cover : '',
    };
  }
  function tgDefaultSettings() {
    return { allowMemberControl: true, autoPauseOnMemberChange: false, shareQueue: true, allowGuestSongs: false, roomLocked: false };
  }
  function tgSanitizeSettings(raw) {
    const base = tgDefaultSettings();
    if (!raw || typeof raw !== 'object') return base;
    return {
      allowMemberControl: raw.allowMemberControl !== false,
      autoPauseOnMemberChange: !!raw.autoPauseOnMemberChange,
      shareQueue: raw.shareQueue !== false,
      allowGuestSongs: !!raw.allowGuestSongs,
      roomLocked: !!raw.roomLocked,
    };
  }
  /* v6.0 一起听 2.0：房间歌曲投票（按 uid 记录点歌听众，轮换队列后票数不丢失） */
  function tgSanitizeVotes(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object') return out;
    for (const key of Object.keys(raw).slice(0, 80)) {
      const uid = String(key || '').slice(0, 160);
      if (!uid) continue;
      const ids = [];
      for (const v of Array.isArray(raw[key]) ? raw[key] : []) {
        const id = String(v || '').slice(0, 80);
        if (id && !ids.includes(id)) ids.push(id);
        if (ids.length >= 16) break;
      }
      if (ids.length) out[uid] = ids;
    }
    return out;
  }
  function tgVoteCount(uid) {
    const arr = state.together.votes && state.together.votes[String(uid || '')];
    return Array.isArray(arr) ? arr.length : 0;
  }
  function tgIHaveVoted(uid) {
    const T = state.together;
    const arr = T.votes && T.votes[String(uid || '')];
    return !!(Array.isArray(arr) && arr.includes(String(T.selfId || '')));
  }
  function tgVotesSig() {
    const v = tgSanitizeVotes(state.together.votes);
    return Object.keys(v).sort().map((k) => `${k}:${v[k].length}`).join(',');
  }
  function tgDropVotesByVoter(voterId) {
    const T = state.together;
    const vid = String(voterId || '');
    if (!vid || !T.votes) return;
    let changed = false;
    for (const uid of Object.keys(T.votes)) {
      const arr = T.votes[uid];
      if (Array.isArray(arr) && arr.includes(vid)) {
        const next = arr.filter((x) => x !== vid);
        if (next.length) T.votes[uid] = next;
        else delete T.votes[uid];
        changed = true;
      }
    }
    return changed;
  }
  function tgHostOnVote(guest, msg, peerId) {
    const T = state.together;
    if (T.role !== 'host' || !guest) return;
    const s = tgSanitizeSettings(T.settings);
    if (!s.shareQueue) return;
    const uid = String((msg && msg.uid) || '').slice(0, 160);
    if (!uid) return;
    const q = tgQueueSharePayload();
    const exists = q.share !== false && Array.isArray(q.songs) && q.songs.some((x) => String(x.uid) === uid);
    if (!exists) return;
    const voter = String(guest.id || peerId || '');
    if (!voter) return;
    const rl = T.rateLimiter || (T.rateLimiter = new TogetherCore.RoomRateLimiter());
    if (!rl.allowCmd('vote:' + voter, 'other').ok) return;
    T.votes = TogetherCore.pruneVotesToQueue(T.votes, tgQueueSharePayload().songs || state.queue);
    if (msg.on === undefined) {
      T.votes = TogetherCore.toggleVoteIn(T.votes, uid, voter);
    } else {
      const cur = Array.isArray(T.votes[uid]) ? T.votes[uid].slice() : [];
      const idx = cur.indexOf(voter);
      if (msg.on && idx < 0) cur.push(voter);
      else if (!msg.on && idx >= 0) cur.splice(idx, 1);
      if (cur.length) T.votes[uid] = Array.from(new Set(cur)); else delete T.votes[uid];
    }
    tgBroadcastSoon();
    if (state.queueOpen) renderQueuePanel();
  }
  function tgGuestToggleVote(uid) {
    const T = state.together;
    if (T.role !== 'guest' || !T.connected || T.hostOffline) return;
    const s = tgSanitizeSettings(T.settings);
    if (!s.shareQueue) { toast('房主未开启共享歌单，暂时不能点歌', 'info', null, 2200); return; }
    const key = String(uid || '');
    if (!key) return;
    const on = !tgIHaveVoted(key);
    const voter = String(T.selfId || '');
    T.votes = tgSanitizeVotes(T.votes);
    const cur = Array.isArray(T.votes[key]) ? T.votes[key].slice() : [];
    const idx = cur.indexOf(voter);
    if (on && voter && idx < 0) cur.push(voter);
    else if (!on && idx >= 0) cur.splice(idx, 1);
    if (cur.length) T.votes[key] = cur;
    else delete T.votes[key];
    if (T.conn && T.conn.open) {
      try { T.conn.send({ t: 'vote', uid: key, on }); } catch { /* ignore */ }
    }
    if (state.queueOpen) renderQueuePanel();
  }
  function tgLinkInfo(rtt, transport, linkKind) {
    const ms = Math.max(0, Math.round(Number(rtt) || 0));
    let label = '检测中';
    let bars = 0;
    let cls = 'unknown';
    if (ms > 0) {
      if (ms <= 90) { label = '流畅'; bars = 4; cls = 'great'; }
      else if (ms <= 190) { label = '良好'; bars = 3; cls = 'good'; }
      else if (ms <= 360) { label = '一般'; bars = 2; cls = 'fair'; }
      else { label = '偏慢'; bars = 1; cls = 'weak'; }
    }
    const tr = linkKind === 'turn' ? 'TURN 中继' : (linkKind === 'p2p' ? 'P2P 直连' : (transport === 'mqtt' ? 'P2P / 中继协商' : (transport === 'peer' || transport === 'peerjs') ? 'P2P 直连' : '自动线路'));
    return { ms, label, bars, cls, transport: tr };
  }
  // 一起听 2.1：延迟/线路只改数字和样式，不重建整个房间弹窗（输入框和聊天滚动位置都不会被打断）
  function tgUpdateLinkRow() {
    const T = state.together;
    if (T.role !== 'guest') return;
    const row = $('#tgLinkRow');
    if (!row) return;
    const lq = tgLinkInfo(T.rtt, T.transport, T.linkKind);
    row.className = `tg-link-row ${lq.cls}`;
    const label = row.querySelector('.tg-link-label');
    if (label) label.textContent = `线路 ${lq.label}${lq.ms ? ` · ${lq.ms} ms` : ''} · ${lq.transport}`;
  }
  /* ---------- 一起听 2.1：房间聊天 ---------- */
  const TG_CHAT_MAX = 120;
  function tgSanitizeChatMessage(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const text = String(raw.text || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240);
    if (!text) return null;
    return {
      id: String(raw.id || '').slice(0, 60) || `c${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      from: String(raw.from || '').slice(0, 120),
      name: sanitizeProfileName(raw.name) || '听众',
      role: raw.role === 'host' ? 'host' : 'guest',
      text,
      at: Number(raw.at) || Date.now(),
    };
  }
  function tgSanitizeChatList(arr) {
    if (!Array.isArray(arr)) return [];
    const out = [];
    for (const raw of arr.slice(-TG_CHAT_MAX)) {
      const m = tgSanitizeChatMessage(raw);
      if (m && !out.some((x) => x.id === m.id)) out.push(m);
    }
    return out.slice(-TG_CHAT_MAX);
  }
  function tgChatRowHTML(m) {
    const T = state.together;
    const meId = T.role === 'host' ? String((publicProfile().id) || 'host') : String(T.selfId || '');
    const mine = T.role === 'host' ? m.role === 'host' : (!!m.from && m.from === meId);
    const d = new Date(Number(m.at) || Date.now());
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const roleTag = m.role === 'host' ? '房主' : '听众';
    const name = String(m.name || roleTag);
    return `<div class="tg-chat-msg${mine ? ' me' : ''}" data-chat-id="${U.esc(m.id)}">
      <div class="tg-chat-meta"><b>${U.esc(name)}</b>${name !== roleTag ? `<span class="tg-chat-role">${roleTag}</span>` : ''}<time>${hh}:${mm}</time></div>
      <div class="tg-chat-bubble">${U.esc(m.text)}</div>
    </div>`;
  }
  function tgChatInnerHTML() {
    const msgs = tgSanitizeChatList(state.together.chat);
    if (!msgs.length) return '<div class="tg-chat-empty">还没有人说话，打个招呼吧</div>';
    return msgs.map(tgChatRowHTML).join('');
  }
  function tgChatBlock() {
    const msgs = tgSanitizeChatList(state.together.chat);
    return `<div class="tg-block tg-chat" id="tgChatBlock">
      <div class="tg-block-title">${icon('comment')}<span>房间聊天</span><small class="tg-count">${msgs.length ? `${msgs.length} 条` : '说句话吧'}</small></div>
      <div class="tg-chat-list" id="tgChatList" role="log" aria-live="polite">${tgChatInnerHTML()}</div>
      <div class="tg-chat-input-row">
        <input class="tg-chat-input" id="tgChatInput" type="text" maxlength="240" placeholder="和房间里的人说点什么…" autocomplete="off" spellcheck="false" aria-label="聊天内容">
        <button class="tg-btn tg-btn-primary tg-chat-send" id="tgChatSend" type="button">发送</button>
      </div>
    </div>`;
  }
  function tgAfterChatRender(draft, focus) {
    const list = $('#tgChatList');
    if (list) list.scrollTop = list.scrollHeight;
    const inp = $('#tgChatInput');
    if (inp) {
      if (draft) inp.value = draft;
      if (focus) { try { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); } catch { /* ignore */ } }
    }
  }
  function tgAppendChatMessage(raw, opts = {}) {
    const T = state.together;
    const m = tgSanitizeChatMessage(raw);
    if (!m) return;
    if (!Array.isArray(T.chat)) T.chat = [];
    if (T.chat.some((x) => x.id === m.id)) return;
    T.chat.push(m);
    if (T.chat.length > TG_CHAT_MAX) T.chat.splice(0, T.chat.length - TG_CHAT_MAX);
    const list = $('#tgChatList');
    if (list && isTogetherModalOpen()) {
      const empty = list.querySelector('.tg-chat-empty');
      if (empty) empty.remove();
      const stick = list.scrollHeight - list.scrollTop - list.clientHeight < 56;
      list.insertAdjacentHTML('beforeend', tgChatRowHTML(m));
      while (list.children.length > TG_CHAT_MAX) list.removeChild(list.firstElementChild);
      if (stick || opts.forceScroll) list.scrollTop = list.scrollHeight;
      const cnt = $('#tgChatBlock .tg-count');
      if (cnt) cnt.textContent = `${T.chat.length} 条`;
    } else if (isTogetherModalOpen()) {
      renderTogetherModal();
    }
  }
  function tgSendChatMessage(text) {
    const T = state.together;
    const val = String(text || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240);
    if (!val || !T.role) return false;
    if (T.role === 'host') {
      const me = publicProfile();
      const msg = tgSanitizeChatMessage({ id: `c${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, from: me.id || 'host', name: me.name || '房主', role: 'host', text: val, at: Date.now() });
      if (!msg) return false;
      tgAppendChatMessage(msg, { forceScroll: true });
      togetherSend({ t: 'chat-msg', msg });
      return true;
    }
    if (T.role === 'guest') {
      if (!T.connected || T.hostOffline) { toast('正在等待与房主重新同步，稍候再发', 'info', null, 2000); return false; }
      const msg = tgSanitizeChatMessage({ id: `c${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, from: T.selfId || 'guest-local', name: T.selfName || publicProfile().name || '听众', role: 'guest', text: val, at: Date.now() });
      if (!msg) return false;
      tgAppendChatMessage(msg, { forceScroll: true });
      try { T.conn.send({ t: 'chat', id: msg.id, text: val }); } catch { toast('消息没有发出去，请检查线路', 'err', null, 2200); return false; }
      return true;
    }
    return false;
  }
  function tgHostOnChat(g, msg) {
    const T = state.together;
    if (T.role !== 'host' || !g) return;
    const text = String((msg && msg.text) || '').trim().slice(0, 240);
    if (!text) return;
    const rl = T.rateLimiter || (T.rateLimiter = new TogetherCore.RoomRateLimiter());
    if (!rl.allowChat(g.id || g.peerId).ok) {
      try { if (g.conn && g.conn.open) g.conn.send({ t: 'chat-rate-limited' }); } catch { /* ignore */ }
      return;
    }
    const m = tgSanitizeChatMessage({
      id: String((msg && msg.id) || '').slice(0, 60) || `c${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      from: g.id || g.peerId || 'guest',
      name: g.name || '听众',
      role: 'guest',
      text,
      at: Date.now(),
    });
    if (!m) return;
    tgAppendChatMessage(m);
    togetherSend({ t: 'chat-msg', msg: m });
  }
  function tgHostMembers() {
    const T = state.together;
    const me = publicProfile();
    const out = [{ id: me.id || 'host', name: me.name || '房主', role: 'host' }];
    if (T.role === 'host') {
      for (const g of T.guests.values()) {
        if (!g.hello) continue;
        out.push({ id: g.id || g.peerId, name: g.name || '听众', role: 'guest' });
      }
    }
    return out;
  }
  function tgRoomMembers() {
    const T = state.together;
    if (T.role === 'host') return tgHostMembers();
    if (Array.isArray(T.members) && T.members.length) return T.members.slice(0, TG_MAX_GUESTS + 1);
    const out = [{ id: 'host', name: T.peerName || '房主', role: 'host' }];
    if (T.selfName) out.push({ id: T.selfId, name: T.selfName, role: 'guest' });
    return out;
  }
  function tgSnapshot() {
    const T = state.together;
    const s = state.current;
    const d = T.guestDj;
    T.rev = (Number(T.rev) || 0) + 1;
    return {
      v: 2,
      rev: T.rev,
      song: s ? tgSanitizeSong(s) : null,
      playing: !!(state.isPlaying && s),
      position: d ? tgHostDjPosition(d) : currentPos(),
      duration: state.duration || 0,
      ts: Date.now(),
      host: publicProfile(),
      members: tgHostMembers(),
      settings: tgSanitizeSettings(T.settings),
      votes: tgSanitizeVotes(T.votes),
      dj: d ? { id: d.id || '', name: d.name || '听众' } : null,
    };
  }
  const TG_SHARE_QUEUE_MAX = 200;
  function tgNormalizeSharedQueue(q) {
    if (!q || typeof q !== 'object') return null;
    const songs = Array.isArray(q.songs) ? q.songs.slice(0, TG_SHARE_QUEUE_MAX).map((s) => {
      const clean = tgSanitizeSong(s);
      return { ...clean, index: Number(s && s.index) || 0 };
    }) : [];
    return {
      share: q.share !== false,
      index: Number.isFinite(Number(q.index)) ? Number(q.index) : -1,
      base: Number(q.base) || 0,
      total: Number(q.total) || songs.length,
      songs,
    };
  }
  function tgQueueSharePayload() {
    const T = state.together;
    const share = !T.settings || T.settings.shareQueue !== false;
    if (!share) return { share: false, index: -1, base: 0, total: 0, songs: [] };
    // v5.94：正在播放听众自己的歌时，把 DJ 的歌单作为房间歌单同步给所有人
    const dq = T.role === 'host' && T.guestDj && T.guestDj.queue ? T.guestDj.queue : null;
    if (dq && Array.isArray(dq.songs) && dq.songs.length) {
      return { share: true, index: Number(dq.index), base: Number(dq.base) || 0, total: Number(dq.total) || dq.songs.length, songs: dq.songs };
    }
    const total = state.queue.length;
    if (!total) return { share: true, index: -1, base: 0, total: 0, songs: [] };
    const cur = Math.max(0, Math.min(total - 1, Number(state.queueIndex) || 0));
    // 200 首以内直接共享完整队列，房主和听众才能真正互相拖动排序、互相加歌；
    // 超大歌单才退回当前歌曲附近的 60 首窗口，避免低带宽下把队列通道塞满。
    let base = 0;
    let end = total;
    if (total > TG_SHARE_QUEUE_MAX) {
      base = Math.max(0, Math.min(cur - 15, Math.max(0, total - 60)));
      end = base + 60;
    }
    const songs = state.queue.slice(base, end).map((s, i) => ({ ...tgSanitizeSong(s), index: base + i }));
    return { share: true, index: cur, base, total, songs };
  }
  function tgQueueSig() {
    const T = state.together;
    const share = !T.settings || T.settings.shareQueue !== false;
    if (!share) return 'off';
    const dq = T.role === 'host' && T.guestDj && T.guestDj.queue ? T.guestDj.queue : null;
    if (dq && Array.isArray(dq.songs)) {
      return `dj|${T.guestDj.peerId}|${dq.index}|${dq.total}|${dq.songs.map((s) => (s && s.uid) || '').join('|')}`;
    }
    return `${state.queueIndex}|${state.queue.length}|1|${state.queue.map((s) => (s && s.uid) || '').join('|')}`;
  }
  function togetherSend(msg) {
    const T = state.together;
    if (T.role === 'host') {
      let ok = false;
      for (const g of T.guests.values()) {
        if (g.conn && g.conn.open) {
          try { g.conn.send(msg); ok = true; } catch { /* ignore */ }
        }
      }
      return ok;
    }
    const c = T.conn;
    if (c && c.open) {
      try { c.send(msg); return true; } catch { /* ignore */ }
    }
    return false;
  }
  function tgGuestCanControl(showToast = true) {
    const T = state.together;
    if (T.role !== 'guest') return true;
    if (!T.connected || T.hostOffline) {
      if (showToast) toast('正在等待与房主重新同步，请稍候', 'info', null, 2000);
      return false;
    }
    if (T.settings && T.settings.allowMemberControl === false) {
      if (showToast) toast('房主已关闭成员控制', 'info', null, 2000);
      return false;
    }
    return true;
  }
  // v5.71：兼容既有控制入口（播放 / 切歌 / 拖动 / 重播）沿用的旧函数名
  function togetherGuestCanControl(showToast = true) {
    return tgGuestCanControl(showToast);
  }
  /* ---------- v5.94：听众控制确认 / 重试（借鉴 NeriPlayer 的 pendingMemberRequest + 去重） ---------- */
  function tgGuestClearPendingCmd(showTip) {
    const T = state.together;
    const p = T.pendingCmd;
    if (!p) return;
    clearTimeout(p.timer);
    T.pendingCmd = null;
    if (showTip) {
      toast('操作同步超时，已恢复房间当前状态', 'info', null, 2400);
      try { if (T.conn && T.conn.open) T.conn.send({ t: 'sync-req' }); } catch { /* ignore */ }
    }
  }
  function tgGuestCmdMessage(p) {
    const msg = { t: 'cmd', cmd: p.cmd, id: p.id };
    if (p.cmd === 'seek') msg.pos = p.pos;
    if (p.cmd === 'playAt') msg.index = p.index;
    return msg;
  }
  function tgGuestPendingSatisfied(p, ts) {
    if (!p || !ts) return false;
    if (p.cmd === 'play') return !!ts.playing;
    if (p.cmd === 'pause') return !ts.playing;
    if (p.cmd === 'seek') {
      const T = state.together;
      let pos = Math.max(0, Number(ts.position) || 0);
      if (ts.playing) {
        let elapsed = 0;
        if (T.clockSynced && Number.isFinite(Number(ts.ts))) elapsed = (Date.now() + (Number(T.clockOffset) || 0) - Number(ts.ts)) / 1000;
        else elapsed = (Date.now() - (T.recvAt || Date.now())) / 1000;
        pos += Math.max(0, Math.min(elapsed, 30));
      }
      const dur = Number(ts.duration) || Number(state.duration) || 0;
      if (dur > 0) pos = Math.max(0, Math.min(dur, pos));
      return Math.abs(pos - p.pos) <= 1.8;
    }
    return true;
  }
  function tgGuestSendControl(cmd, extra) {
    const T = state.together;
    if (T.role !== 'guest' || T.selfDj) return false;
    if (!tgGuestCanControl(true)) return false;
    if (!T.conn || !T.conn.open) {
      toast('正在等待与房主重新同步，请稍候', 'info', null, 2000);
      return false;
    }
    const retryable = cmd === 'play' || cmd === 'pause' || cmd === 'seek';
    const id = `c${++T.cmdSeq}-${Date.now().toString(36).slice(-4)}`;
    const p = {
      id, cmd,
      pos: cmd === 'seek' ? Math.max(0, Number(extra && extra.pos) || 0) : 0,
      index: extra && extra.index,
      uid: state.current ? state.current.uid : '',
      at: Date.now(), attempts: 1, timer: 0,
    };
    if (retryable) {
      tgGuestClearPendingCmd(false);
      T.pendingCmd = p;
    }
    if (cmd === 'play' || cmd === 'pause') {
      const want = cmd === 'play';
      const cur = tgGuestPositionSec();
      if (T.state) T.state = { ...T.state, playing: want, position: cur, ts: tgClockNow() };
      T.recvAt = Date.now();
      state.isPlaying = want;
      state.wantPlay = want;
      state.currentTime = cur;
      tgSetGuestPlaying(want);
      updatePlayUI();
      updateProgressUI();
      updateLyric(true);
    }
    const sendNow = () => {
      try { if (T.conn && T.conn.open) T.conn.send(tgGuestCmdMessage(p)); } catch { /* ignore */ }
    };
    sendNow();
    if (retryable) {
      const arm = () => {
        p.timer = setTimeout(() => {
          if (state.together !== T || T.pendingCmd !== p) return;
          if (p.attempts >= 4 || Date.now() - p.at > TG_CMD_TTL_MS) {
            tgGuestClearPendingCmd(true);
            return;
          }
          p.attempts += 1;
          sendNow();
          arm();
        }, TG_CMD_RETRY_MS);
      };
      arm();
    }
    return true;
  }
  /* ---------- v5.91：一起听 · 听众播放自己的歌（听众临时当 DJ，音频经房主转发给房间里其他人） ---------- */
  function tgEnsureRoomAudio() {
    const T = state.together;
    if (!T.audio) {
      const el = new Audio();
      el.autoplay = true;
      el.playsInline = true;
      el.preload = 'auto';
      el.setAttribute('playsinline', '');
      T.audio = el;
    }
    T.audio.volume = effectiveVolume();
    return T.audio;
  }
  function tgHostEngineTrack() {
    try {
      const s = Engine.captureStream(true);
      const tr = s && s.getAudioTracks ? s.getAudioTracks()[0] : null;
      if (tr) return tr;
    } catch { /* ignore */ }
    try { return tgSilentStream().getAudioTracks()[0] || null; } catch { return null; }
  }
  function tgHostGuestOutPcs(T) {
    const out = [];
    if (!T || !T.guests) return out;
    for (const [pid, g] of T.guests) {
      const call = (T.calls && T.calls.get(pid)) || (g && g.call) || null;
      const pc = call && call.peerConnection;
      if (pc) out.push({ pid, pc });
      if (pid.indexOf('mqtt-') === 0 && T.mqttHostPcs) {
        const sess = T.mqttHostPcs.get(pid.slice(5));
        if (sess && sess.pc) out.push({ pid, pc: sess.pc });
      }
    }
    return out;
  }
  function tgHostReplaceOutTracks(track, excludePeerId) {
    if (!track) return;
    const T = state.together;
    for (const item of tgHostGuestOutPcs(T)) {
      if (excludePeerId && item.pid === excludePeerId) continue;
      try {
        for (const s of item.pc.getSenders()) {
          try {
            if (!s.track || s.track.kind !== 'audio') continue;
            if (s.track === track) continue;
            const pr = s.replaceTrack(track);
            if (pr && pr.catch) pr.catch(() => {});
          } catch { /* ignore */ }
        }
      } catch { /* ignore */ }
    }
  }
  function tgHostDjRemoteTrack(d) {
    if (!d) return null;
    const T = state.together;
    const g = T.guests.get(d.peerId);
    let stream = g && g.remoteStream;
    if (!stream && d.peerId.indexOf('mqtt-') === 0 && T.mqttHostPcs) {
      const sess = T.mqttHostPcs.get(d.peerId.slice(5));
      stream = sess && sess.remoteStream;
    }
    const tr = stream && stream.getAudioTracks ? stream.getAudioTracks()[0] : null;
    return tr && tr.readyState === 'live' ? tr : null;
  }
  // 房主向外发送的音频来源：有听众 DJ 且已收到其音频轨时转发该轨，否则发送房主引擎输出
  function tgHostOutgoingStream() {
    const T = state.together;
    if (T.guestDj) {
      const tr = tgHostDjRemoteTrack(T.guestDj);
      if (tr) return new MediaStream([tr]);
    }
    try { return Engine.captureStream(true) || tgSilentStream(); } catch { return tgSilentStream(); }
  }
  function tgHostDjPosition(d) {
    if (!d) return 0;
    const base = Math.max(0, Number(d.position) || 0);
    if (!d.playing) return base;
    const elapsed = Math.max(0, (Date.now() - (Number(d.ts) || Date.now())) / 1000);
    const dur = Number(d.duration) || Number(d.song && d.song.duration) || 0;
    const pos = base + Math.min(elapsed, 30);
    return dur > 0 ? Math.max(0, Math.min(dur, pos)) : Math.max(0, pos);
  }
  function tgHostApplyDjSong(d, forceReload) {
    if (!d || !d.song) return;
    const T = state.together;
    const song = { ...d.song };
    const uid = song.uid || `tg-${song.platform || ''}-${song.id || ''}`;
    song.uid = uid;
    const prevUid = state.current ? state.current.uid : '';
    const changed = !!forceReload || String(uid) !== String(prevUid);
    state.current = { ...song, uid };
    state.currentStream = { url: '', quality: '', qualityTier: '', qualityDetail: '一起听 · 来自听众的实时音频', together: true };
    state.loading = false;
    state.duration = Number(d.duration) || Number(song.duration) || 0;
    state.currentTime = tgHostDjPosition(d);
    state.isPlaying = !!d.playing;
    state.wantPlay = !!d.playing;
    if (changed) {
      state.lyricLines = [];
      state.lyricSegs = [];
      state.rubyKey = '';
      state.lyricIndex = -1;
      state.recoveredFor = '';
      state.lyricView.setMessage('一起听', '歌词加载中…');
      renderCurrent();
      const seq = ++state.loadSeq;
      loadLyric(state.current, seq);
    }
    updatePlayUI();
    updateProgressUI();
    updateLyric(changed);
  }
  function tgHostAttachDjAudio() {
    const T = state.together;
    const d = T.guestDj;
    if (T.role !== 'host' || !d) return;
    const tr = tgHostDjRemoteTrack(d);
    if (!tr) return;
    let a = null;
    try { a = tgEnsureRoomAudio(); } catch { return; }
    const cur = a.srcObject && a.srcObject.getAudioTracks ? a.srcObject.getAudioTracks()[0] : null;
    if (cur !== tr) {
      try { a.srcObject = new MediaStream([tr]); } catch { /* ignore */ }
      a.volume = effectiveVolume();
      try { applyTogetherGuestSink(false); } catch { /* ignore */ }
    }
    // 把听众 DJ 的音频轨换到其他听众的发送端（听众自己的连接不换，避免回授给自己）
    tgHostReplaceOutTracks(tr, d.peerId);
    if (d.playing) {
      if (a.paused) { const pr = a.play(); if (pr && pr.catch) pr.catch(() => {}); }
    } else {
      try { a.pause(); } catch { /* ignore */ }
    }
  }
  function tgHostDjUpdatePlayback(d) {
    const T = state.together;
    if (T.role !== 'host' || !d) return;
    state.isPlaying = !!(d.playing && d.song && state.current);
    state.duration = Number(d.duration) || Number(d.song && d.song.duration) || state.duration || 0;
    state.currentTime = tgHostDjPosition(d);
    const a = T.audio;
    if (a) {
      a.volume = effectiveVolume();
      if (d.playing) {
        if (a.paused) { const pr = a.play(); if (pr && pr.catch) pr.catch(() => {}); }
      } else {
        try { a.pause(); } catch { /* ignore */ }
      }
    }
    updatePlayUI();
    updateProgressUI();
    if (state.isPlaying) updateLyric(false);
  }
  function tgHostBeginGuestDj(g, msg) {
    const T = state.together;
    if (T.role !== 'host' || !g) return;
    const s = tgSanitizeSettings(T.settings);
    if (!s.allowGuestSongs) {
      try { g.conn.send({ t: 'dj-denied', reason: '房主还没有开启「允许听众播放自己的歌」' }); } catch { /* ignore */ }
      return;
    }
    if (!msg || !msg.song || typeof msg.song !== 'object') return;
    const song = tgSanitizeSong(msg.song);
    if (!song) return;
    song.uid = song.uid || `tg-${song.platform || ''}-${song.id || ''}`;
    const now = Date.now();
    const prev = T.guestDj;
    const replacing = !!(prev && prev.peerId !== g.peerId);
    if (replacing) {
      const og = T.guests.get(prev.peerId);
      try { if (og && og.conn && og.conn.open) og.conn.send({ t: 'dj-stop', reason: 'replaced' }); } catch { /* ignore */ }
      T.guestDj = null;
      try { if (T.audio) { T.audio.pause(); T.audio.srcObject = null; } } catch { /* ignore */ }
    }
    if (!T.hostHandover) {
      // 第一次把播放权交给听众：记住房主原本的歌曲与进度，结束后能原样切回
      T.hostSaved = state.current && state.currentStream ? {
        queue: state.queue.slice(),
        queueIndex: state.queueIndex,
        queueSrc: state.queueSrc,
        current: state.current,
        stream: state.currentStream,
        duration: state.duration,
        wasPlaying: !!state.isPlaying,
        pos: currentPos(),
      } : null;
      T.hostHandover = true;
      try { audio.pause(); } catch { /* ignore */ }
      state.wantPlay = false;
      state.isPlaying = false;
      try { statsFlush(); } catch { /* ignore */ }
    }
    const prevUid = prev && prev.peerId === g.peerId && prev.song ? prev.song.uid : '';
    const next = {
      peerId: g.peerId,
      id: g.id || g.peerId,
      name: g.name || '听众',
      song,
      playing: !!msg.playing,
      position: Math.max(0, Number(msg.position) || 0),
      duration: Number(msg.duration) || Number(song.duration) || 0,
      ts: Number(msg.ts) || now,
      at: now,
      rev: Number(msg.rev) || 0,
    };
    // v5.94：同步听众 DJ 的歌单，房主与其余听众都能看到 DJ 接下来要放的歌
    const qIn = msg.queue ? tgNormalizeSharedQueue(msg.queue) : null;
    if (qIn) next.queue = qIn;
    else if (prev && prev.peerId === g.peerId && prev.queue) next.queue = prev.queue;
    T.guestDj = next;
    if (qIn) {
      T.queue = { share: true, index: Number(qIn.index), base: Number(qIn.base) || 0, total: Number(qIn.total) || qIn.songs.length, songs: qIn.songs };
      try { if (state.queueOpen) renderQueuePanel(); } catch { /* ignore */ }
    }
    if (!prev || prev.peerId !== g.peerId || qIn) {
      T.lastQSig = '';
      T.lastQSigAt = 0;
    }
    tgHostApplyDjSong(next, !prevUid || String(prevUid) !== String(song.uid));
    tgHostAttachDjAudio();
    tgHostDjUpdatePlayback(next);
    if (!T.hostSaved || replacing || !prev || prev.peerId !== g.peerId) {
      // 刚接手时给房主一个明确提示，但不要每次进度同步都弹
    }
    tgBroadcastSoon();
    const dlg = $('#tgDialog');
    if (dlg) dlg.dataset.sig = '';
    if (isTogetherModalOpen()) renderTogetherModal();
  }
  function tgHostEndGuestDj(reason, opts = {}) {
    const T = state.together;
    if (T.role !== 'host' || !T.guestDj) return;
    const d = T.guestDj;
    const g = T.guests.get(d.peerId);
    if (g) g.djEndedRev = Math.max(Number(g.djEndedRev) || 0, Number(d.rev) || 0, Number(opts.rev) || 0);
    try { if (g && g.conn && g.conn.open) g.conn.send({ t: 'dj-stop', reason: reason || 'ended' }); } catch { /* ignore */ }
    T.guestDj = null;
    T.queue = null;
    try { if (T.audio) { T.audio.pause(); T.audio.srcObject = null; } } catch { /* ignore */ }
    const restoreHost = opts.restoreHost !== false;
    if (T.hostHandover) {
      if (restoreHost) {
        const h = T.hostSaved;
        T.hostHandover = false;
        T.hostSaved = null;
        if (h && h.current && h.stream) {
          state.queue = h.queue || [];
          state.queueIndex = Number.isInteger(h.queueIndex) ? h.queueIndex : 0;
          state.queueSrc = h.queueSrc;
          state.current = h.current;
          state.currentStream = h.stream;
          state.duration = Number(h.duration) || Number(h.current.duration) || 0;
          const pos = Math.max(0, Math.min(Number(h.pos) || 0, state.duration || Number(h.pos) || 0));
          state.currentTime = pos;
          state.loading = false;
          state.wantPlay = !!h.wasPlaying;
          state.isPlaying = false;
          try {
            if (!audio.src || audio.src !== h.stream.url) { audio.src = h.stream.url; audio.load(); }
            try { audio.currentTime = pos; } catch { /* ignore */ }
            if (h.wasPlaying) {
              ensureEngine();
              const pr = audio.play();
              if (pr && pr.catch) pr.catch(() => {});
            } else {
              audio.pause();
            }
          } catch { /* ignore */ }
          state.lyricLines = [];
          state.lyricSegs = [];
          state.rubyKey = '';
          state.lyricIndex = -1;
          state.recoveredFor = '';
          const seq = ++state.loadSeq;
          renderCurrent();
          renderQueuePanel();
          updatePlayUI();
          updateProgressUI();
          loadLyric(state.current, seq);
        } else {
          stopPlayback();
          state.lyricView.setMessage('未在播放', '在搜索页选择一首歌曲开始播放');
        }
      } else {
        T.hostHandover = false;
        T.hostSaved = null;
      }
    }
    // 房主自己的声音重新接回每条听众连接
    tgHostReplaceOutTracks(tgHostEngineTrack(), null);
    if (opts.toast && d.name) toast(`「${d.name}」已结束播放自己的歌，切回房主`, 'info', null, 2400);
    T.lastQSig = '';
    T.lastQSigAt = 0;
    tgBroadcastSoon();
    updateTogetherChrome();
    try { if (state.queueOpen) renderQueuePanel(); } catch { /* ignore */ }
    renderSettingsOutput();
    const dlg = $('#tgDialog');
    if (dlg) dlg.dataset.sig = '';
    if (isTogetherModalOpen()) renderTogetherModal();
  }
  function tgHostOnGuestDjState(g, msg) {
    const T = state.together;
    if (T.role !== 'host' || !g || !msg) return;
    if (msg.t !== 'dj-state') return;
    const rev = Number(msg.rev) || 0;
    if (rev && rev <= (Number(g.djEndedRev) || 0)) return;
    if (msg.stop) {
      if (rev) g.djEndedRev = Math.max(Number(g.djEndedRev) || 0, rev);
      if (T.guestDj && T.guestDj.peerId === g.peerId) tgHostEndGuestDj('guest-stop', { restoreHost: true, rev });
      return;
    }
    if (!msg.song || typeof msg.song !== 'object') return;
    tgHostBeginGuestDj(g, msg);
  }
  function tgHostForwardToDj(cmd, extra) {
    const T = state.together;
    const d = T.guestDj;
    if (!d) return false;
    const g = T.guests.get(d.peerId);
    if (!g || !g.conn || !g.conn.open) return false;
    try { g.conn.send(Object.assign({ t: 'dj-cmd', cmd }, extra || {})); return true; } catch { return false; }
  }
  /* ---- 听众端：把自己的歌曲输出接到发往房主的音频轨上 ---- */
  function tgGuestReplaceOutTrack(track) {
    if (!track) return;
    const T = state.together;
    const pcs = [];
    if (T.mqttPc) pcs.push(T.mqttPc);
    const callPc = T.call && T.call.peerConnection;
    if (callPc && pcs.indexOf(callPc) < 0) pcs.push(callPc);
    for (const pc of pcs) {
      try {
        for (const s of pc.getSenders()) {
          try {
            if (!s.track || s.track.kind !== 'audio') continue;
            if (s.track === track) continue;
            const pr = s.replaceTrack(track);
            if (pr && pr.catch) pr.catch(() => {});
          } catch { /* ignore */ }
        }
      } catch { /* ignore */ }
    }
  }
  function tgGuestSelfDjActive() {
    const T = state.together;
    return T.role === 'guest' && !!T.selfDj;
  }
  function tgGuestDjSendState(kind) {
    const T = state.together;
    if (T.role !== 'guest' || !T.selfDj) return;
    const song = state.current ? tgSanitizeSong(state.current) : null;
    if (!song) return;
    const msg = {
      t: 'dj-state',
      rev: Number(T.selfDjRev) || 0,
      kind: kind || 'sync',
      song,
      playing: !!(state.isPlaying && song),
      position: currentPos(),
      duration: state.duration || 0,
      // v5.93：用已与房主对齐的时钟发送时间戳，避免两端系统时间不一致导致听众进度被房主算偏
      ts: Date.now() + (T.clockSynced ? (Number(T.clockOffset) || 0) : 0),
    };
    // 歌单只在变化（切歌/队列变化）时附带，避免每 2 秒同步都携带整份歌单
    const qsig = tgQueueSig();
    if (kind === 'start' || kind === 'cmd' || !T.djQueueSig || T.djQueueSig !== qsig) {
      T.djQueueSig = qsig;
      const q = tgQueueSharePayload();
      if (q && q.share !== false) msg.queue = { share: true, index: q.index, base: q.base, total: q.total, songs: q.songs };
    }
    try { if (T.conn && T.conn.open) T.conn.send(msg); } catch { /* ignore */ }
  }
  function tgGuestStartDjSync() {
    const T = state.together;
    clearInterval(T.djSyncTimer);
    T.djSyncTimer = setInterval(() => {
      if (state.together !== T || T.role !== 'guest' || !T.selfDj) return;
      tgGuestDjSendState('sync');
    }, 2000);
  }
  function tgGuestAbortSelfDj(stopOwn) {
    const T = state.together;
    if (!T.selfDj) return;
    T.selfDj = false;
    T.selfDjRev = (Number(T.selfDjRev) || 0) + 1;
    T.djQueueSig = '';
    clearInterval(T.djSyncTimer);
    T.djSyncTimer = 0;
    tgGuestClearPendingCmd(false);
    try {
      const silent = tgEnsureGuestOutStream().getAudioTracks()[0];
      tgGuestReplaceOutTrack(silent);
    } catch { /* ignore */ }
    try { Engine.captureStream(false); } catch { /* ignore */ }
    if (stopOwn !== false) {
      try { audio.pause(); } catch { /* ignore */ }
      state.isPlaying = false;
      state.wantPlay = false;
      updatePlayUI();
    }
  }
  function togetherGuestPlayOwn(list, index, opts = {}) {
    const T = state.together;
    if (T.role !== 'guest' || !list || !list[index]) return false;
    if (!T.connected || T.hostOffline) {
      toast('正在等待与房主重新同步，请稍候', 'info', null, 2200);
      return false;
    }
    if (!(T.settings && T.settings.allowGuestSongs)) {
      toast('房主还没有开启「允许听众播放自己的歌」', 'info', null, 2800);
      return false;
    }
    T.selfDj = true;
    T.selfDjRev = (Number(T.selfDjRev) || 0) + 1;
    T.djQueueSig = '';
    tgGuestClearPendingCmd(false);
    try { if (T.audio) T.audio.pause(); } catch { /* ignore */ }
    state.queue = list.slice();
    state.queueIndex = index;
    state.autoSkip = 0;
    state.queueSrc = opts && opts.src ? opts.src : inferPlaySrc();
    ensureEngine();
    try { Engine.resume(); } catch { /* ignore */ }
    let outTrack = null;
    try {
      const st = Engine.captureStream(true);
      outTrack = st && st.getAudioTracks ? st.getAudioTracks()[0] : null;
    } catch { /* ignore */ }
    if (!outTrack) {
      T.selfDj = false;
      toast('共享音频输出不可用，无法把你的歌曲传给房间', 'warn', null, 3000);
      return false;
    }
    tgGuestReplaceOutTrack(outTrack);
    tgGuestStartDjSync();
    loadCurrent(true, Object.assign({}, opts, { fromGuestDj: true }));
    return true;
  }
  // 把当前自播放状态通过播控通道送到房主（听众 DJ 主动结束）
  function tgGuestStopOwn() {
    const T = state.together;
    if (T.role !== 'guest' || !T.selfDj) return;
    tgGuestAbortSelfDj(true);
    const rev = Number(T.selfDjRev) || 0;
    try { if (T.conn && T.conn.open) T.conn.send({ t: 'dj-stop', rev }); } catch { /* ignore */ }
    try { if (T.conn && T.conn.open) T.conn.send({ t: 'dj-state', stop: true, rev }); } catch { /* ignore */ }
  }
  // v5.76：一起听信令/音频用的静音轨也固定 48kHz，避免高采样率声卡上 AudioContext 默认 384kHz 导致轨道无法发送
  function tgNew48kAudioContext() {
    const AC = window.AudioContext || window.webkitAudioContext;
    try { return new AC({ latencyHint: 'interactive', sampleRate: 48000 }); } catch { return new AC(); }
  }
  function tgSilentStream() {
    const ctx = tgNew48kAudioContext();
    try { if (ctx.state === 'suspended') ctx.resume().catch(() => {}); } catch { /* ignore */ }
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const dest = ctx.createMediaStreamDestination();
    osc.connect(gain);
    gain.connect(dest);
    try { osc.start(); } catch { /* ignore */ }
    const stream = dest.stream;
    const orig = stream.getTracks()[0];
    if (orig) orig.addEventListener('ended', () => { try { osc.stop(); ctx.close(); } catch { /* ignore */ } });
    return stream;
  }
  function tgEnsureGuestOutStream() {
    const T = state.together;
    if (T.silentStream && T.silentStream.getTracks().some((t) => t.readyState === 'live')) return T.silentStream;
    try {
      const ctx = tgNew48kAudioContext();
      try { if (ctx.state === 'suspended') ctx.resume().catch(() => {}); } catch { /* ignore */ }
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const dest = ctx.createMediaStreamDestination();
      osc.connect(gain);
      gain.connect(dest);
      try { osc.start(); } catch { /* ignore */ }
      T.silentCtx = ctx;
      T.silentStream = dest.stream;
      return dest.stream;
    } catch { return tgSilentStream(); }
  }
  function tgStopGuestOutStream() {
    const T = state.together;
    try { if (T.silentStream) T.silentStream.getTracks().forEach((t) => { try { t.stop(); } catch { /* ignore */ } }); } catch { /* ignore */ }
    T.silentStream = null;
    try { if (T.silentCtx) T.silentCtx.close(); } catch { /* ignore */ }
    T.silentCtx = null;
  }
  let tgBcastTimer = 0;
  let tgMainActiveSent = null;
  function tgSyncBackgroundHold() {
    const active = !!state.together.role;
    if (tgMainActiveSent === active) return;
    tgMainActiveSent = active;
    try { if (api && api.together && typeof api.together.setActive === 'function') api.together.setActive(active); } catch { /* ignore */ }
  }
  function tgBroadcastSoon() {
    if (state.together.role !== 'host') return;
    if (state.together.broadcasting) return;
    const layer = $('#togetherLayer');
    if (layer && layer.classList.contains('open')) renderTogetherModal();
    clearTimeout(tgBcastTimer);
    tgBcastTimer = setTimeout(tgBroadcastNow, 16);
  }
  function tgOpenGuestConns() {
    const out = [];
    for (const g of state.together.guests.values()) {
      if (g.conn && g.conn.open) out.push(g);
    }
    return out;
  }
  function tgSendQueueNow(targets) {
    const T = state.together;
    const list = targets || tgOpenGuestConns();
    if (!list.length) return;
    const q = { rev: (Number(T.qRev) || 0) + 1, ...tgQueueSharePayload() };
    T.qRev = q.rev;
    T.lastQSig = tgQueueSig();
    T.lastQSigAt = Date.now();
    for (const g of list) {
      try { g.conn.send({ t: 'queue', q }); } catch { /* ignore */ }
    }
  }
  function tgConnBuffered(conn) {
    try {
      if (conn && typeof conn.bufferedAmount === 'function') return conn.bufferedAmount() || 0;
      const dc = conn && conn.dataChannel;
      return (dc && dc.bufferedAmount) || 0;
    } catch { return 0; }
  }
  function tgBroadcastNow() {
    const T = state.together;
    if (T.role !== 'host') return;
    const now = Date.now();
    // v5.94：清理半开连接/幽灵听众（长时间收不到心跳与任何数据），避免占位、残留推流和成员在线误报
    if (now - (Number(T.guestSweepAt) || 0) > 4000) {
      T.guestSweepAt = now;
      for (const [pid, g] of [...T.guests]) {
        if (T.guests.get(pid) !== g) continue;
        const last = Number(g.lastSeenAt) || Number(g.joinedAt) || now;
        if (g.hello && now - last > TG_GUEST_SEEN_TIMEOUT_MS) tgRemoveGuest(pid, { silent: false, timeout: true });
        else if (!g.hello && now - (Number(g.joinedAt) || now) > 16000) tgRemoveGuest(pid, { silent: true });
      }
    }
    if (T.guestDj) {
      // v5.94：tgHostDjUpdatePlayback → updatePlayUI 会触发 tgBroadcastSoon；广播过程中必须屏蔽，
      // 否则房客当 DJ 时形成 16ms 自激环路，产生每秒数十条状态快照并在结束后造成数秒积压延迟
      T.broadcasting = true;
      try { tgHostDjUpdatePlayback(T.guestDj); } finally { T.broadcasting = false; }
    }
    const targets = tgOpenGuestConns();
    if (!targets.length) {
      // 没有待连接听众时停掉 400ms 广播定时器，避免空房间后台空转；新听众 open 时会重新启动
      if (!T.guests || !T.guests.size) tgStopBroadcast();
      return;
    }
    const snap = tgSnapshot();
    for (const g of targets) {
      // 网络抖动时可靠数据通道会积压旧快照：缓冲超过 192KB 先跳过本次状态，等恢复后直接发最新状态，避免延迟越滚越大
      if (tgConnBuffered(g.conn) > 192 * 1024) continue;
      try { g.conn.send({ t: 'state', state: snap }); } catch { /* ignore */ }
    }
    if (!T.lastQSigAt || now - T.lastQSigAt > 1200) {
      T.lastQSigAt = now;
      if (tgQueueSig() !== T.lastQSig) tgSendQueueNow(targets);
    }
    const layer = $('#togetherLayer');
    if (layer && layer.classList.contains('open')) renderTogetherModal();
  }
  function tgStartBroadcast() {
    clearInterval(state.together.broadcast);
    state.together.broadcast = setInterval(() => { tgBroadcastNow(); }, 400);
  }
  function tgStopBroadcast() {
    clearInterval(state.together.broadcast);
    state.together.broadcast = 0;
  }
  function tgStartGuestTick() {
    clearInterval(state.together.tick);
    state.together.tick = setInterval(() => {
      const T = state.together;
      if (T.role !== 'guest' || !T.state || !T.state.song) return;
      state.currentTime = currentPos();
      updateProgressUI();
      if (state.isPlaying) updateLyric(false);
      if (state.route === 'home') syncHomeContinueLive();
    }, 250);
  }
  function tgStopGuestTick() {
    clearInterval(state.together.tick);
    state.together.tick = 0;
  }
  function tgClockNow() {
    const T = state.together;
    return Date.now() + (T.clockSynced ? (Number(T.clockOffset) || 0) : 0);
  }
  function tgGuestPositionSec() {
    const T = state.together;
    const ts = T.state;
    if (!ts) return 0;
    const p = T.pendingCmd;
    if (p && p.cmd === 'seek') {
      let pos = Math.max(0, Number(p.pos) || 0);
      if (ts.playing) pos += Math.max(0, (Date.now() - p.at) / 1000);
      const durP = Number(state.duration || ts.duration) || 0;
      return durP > 0 ? Math.max(0, Math.min(durP, pos)) : Math.max(0, pos);
    }
    const base = Math.max(0, Number(ts.position) || 0);
    if (!ts.playing) return base;
    const dur = Number(state.duration || ts.duration) || 0;
    let elapsed = 0;
    if (T.clockSynced && Number.isFinite(Number(ts.ts))) {
      elapsed = (Date.now() + (Number(T.clockOffset) || 0) - Number(ts.ts)) / 1000;
    } else {
      elapsed = (Date.now() - (T.recvAt || Date.now())) / 1000;
    }
    elapsed = Math.max(0, Math.min(elapsed, 30));
    const pos = base + elapsed - Math.max(0, Number(T.playoutLagSec) || 0);
    return dur > 0 ? Math.max(0, Math.min(dur, pos)) : Math.max(0, pos);
  }
  function tgApplyClockSample(cid, hostNow) {
    const T = state.together;
    const now = Date.now();
    const rtt = now - Number(cid);
    if (!Number.isFinite(rtt) || rtt < 0 || rtt > 4000) return;
    const sample = Number(hostNow) - (now - rtt / 2);
    if (!Number.isFinite(sample)) return;
    const est = T.clockEst || (T.clockEst = TogetherCore.createClockEstimator(8));
    const r = est.addSample(rtt, sample, now);
    T.rtt = Math.max(1, Math.round(r.rtt || rtt));
    T.clockOffset = Math.round(r.offset);
    T.clockSynced = true;
    tgSamplePlayoutAndLinkStats();
    tgUpdateLinkRow();
  }
  let _tgStatsBusy = false;
  function tgSamplePlayoutAndLinkStats() {
    const T = state.together;
    if (!T || T.role !== 'guest' || !T.connected || _tgStatsBusy) return;
    const pc = (T.mqttPc && T.mqttPc.connectionState !== 'closed') ? T.mqttPc : (T.call && T.call.peerConnection ? T.call.peerConnection : null);
    if (!pc || typeof pc.getStats !== 'function') return;
    if (T.linkStatsAt && Date.now() - T.linkStatsAt < 3500) return;
    T.linkStatsAt = Date.now();
    _tgStatsBusy = true;
    pc.getStats().then((report) => {
      _tgStatsBusy = false;
      let pair = null, transportStat = null, inb = null, remoteInb = null;
      report.forEach((st) => {
        if (st.type === 'transport') transportStat = st;
        else if (st.type === 'candidate-pair' && st.nominated && (st.state === 'succeeded' || st.state === 'in-progress')) pair = st;
        else if (st.type === 'inbound-rtp' && (st.kind === 'audio' || st.mediaType === 'audio')) inb = st;
      });
      if (transportStat && transportStat.selectedCandidatePairId) {
        const sel = report.get(transportStat.selectedCandidatePairId);
        if (sel) pair = sel;
      }
      if (pair) {
        const localCand = report.get(pair.localCandidateId);
        if (localCand && localCand.candidateType) T.linkKind = localCand.candidateType === 'relay' ? 'turn' : 'p2p';
      }
      if (inb) {
        const nowMs = inb.timestamp || Date.now();
        const prev = T._jbPrev;
        if (prev && Number(inb.jitterBufferEmittedCount) > Number(prev.count)) {
          const avgJitterSec = (Number(inb.jitterBufferDelay || 0) - prev.delay) / (Number(inb.jitterBufferEmittedCount) - prev.count);
          const targetLag = Math.max(0, Math.min(0.45, (Number.isFinite(avgJitterSec) ? avgJitterSec : 0) + 0.04));
          T.playoutLagSec = T.playoutLagSec ? T.playoutLagSec * 0.7 + targetLag * 0.3 : targetLag;
        }
        T._jbPrev = { delay: Number(inb.jitterBufferDelay) || 0, count: Number(inb.jitterBufferEmittedCount) || 0, at: nowMs };
      }
      if (pair) {
        const lost = Number(pair.packetsLost) || 0;
        const recv = Number(pair.packetsReceived) || 0;
        const lossRatio = (recv + lost) > 200 ? lost / (recv + lost) : 0;
        const rtt = T.rtt || 60;
        const tier = (rtt > 360 || lossRatio > 0.12) ? 'weak' : (rtt > 200 || lossRatio > 0.04) ? 'mid' : 'good';
        if (tier !== T.netTier) {
          T.netTier = tier;
          try { if (T.conn && T.conn.open) T.conn.send({ t: 'net-tier', tier }); } catch { /* ignore */ }
        }
      }
    }).catch(() => { _tgStatsBusy = false; });
  }
  function tgHostSetGuestBitrate(g, kbps) {
    const T = state.together;
    if (!T || T.role !== 'host' || !g) return;
    let pc = (g.call && g.call.peerConnection) || null;
    if (!pc && g.peerId && g.peerId.indexOf('mqtt-') === 0 && T.mqttHostPcs) {
      const s = T.mqttHostPcs.get(g.peerId.slice(5));
      if (s && s.pc) pc = s.pc;
    }
    if (!pc || typeof pc.getSenders !== 'function') return;
    const target = Math.max(24, Math.min(320, Number(kbps) || 160)) * 1000;
    if (pc._tgAppliedBitrate === target) return;
    pc._tgAppliedBitrate = target;
    try {
      for (const sender of pc.getSenders()) {
        if (!sender.track || sender.track.kind !== 'audio' || typeof sender.getParameters !== 'function') continue;
        const p = sender.getParameters();
        if (p && Array.isArray(p.encodings) && p.encodings[0]) {
          p.encodings[0].maxBitrate = target;
          const pr = sender.setParameters(p);
          if (pr && pr.catch) pr.catch(() => {});
        }
      }
    } catch { /* ignore */ }
  }
  function tgStartGuestPing(seq, linkGen) {
    const T = state.together;
    clearInterval(T.pingTimer);
    const send = () => {
      if (T.role !== 'guest' || T.gen !== seq || T.linkGen !== linkGen) return;
      if (T.conn && T.conn.open) {
        try { T.conn.send({ t: 'ping', cid: Date.now() }); } catch { /* ignore */ }
      }
    };
    T.pingTimer = setInterval(() => { send(); tgSamplePlayoutAndLinkStats(); }, 1000);
    setTimeout(send, 120);
  }
  function tgStopGuestPing() {
    clearInterval(state.together.pingTimer);
    state.together.pingTimer = 0;
  }
  function tgStartGuestWatchdog(seq) {
    const T = state.together;
    clearInterval(T.watchdog);
    T.watchdog = setInterval(() => {
      if (T.role !== 'guest' || T.gen !== seq || !T.state) return;
      if (!T.connected) return;
      const now = Date.now();
      const silent = now - (T.lastStateAt || now);
      // v5.94：疑似漏包时主动请求权威快照，而不是干等到看门狗暂停/断开
      if (silent > 4500 && silent <= TG_WATCHDOG_PAUSE_MS && now - (Number(T.lastSyncReqAt) || 0) > 2400) {
        T.lastSyncReqAt = now;
        try { if (T.conn && T.conn.open) T.conn.send({ t: 'sync-req' }); } catch { /* ignore */ }
      }
      // 借鉴 NeriPlayer 的 StallDetector：界面在播放但远端音轨已失效/中断时自动重连，避免“看着在播却没声音”
      if (T.state && T.state.playing && !T.selfDj && !T.hostOffline) {
        const a = T.audio;
        const st = a && a.srcObject;
        const tr = st && st.getAudioTracks ? st.getAudioTracks()[0] : null;
        let bad = false;
        if (!a || !tr || tr.readyState !== 'live' || tr.muted) bad = true;
        else if (a.paused) {
          try { const pr = a.play(); if (pr && pr.catch) pr.catch(() => {}); } catch { /* ignore */ }
        }
        if (bad) {
          if (!T.audioIssueSince) T.audioIssueSince = now;
          else if (now - T.audioIssueSince > TG_AUDIO_STALL_MS) {
            T.audioIssueSince = 0;
            tgGuestDrop('音频流中断，正在重新连接…');
            return;
          }
        } else {
          T.audioIssueSince = 0;
        }
      } else {
        T.audioIssueSince = 0;
      }
      if (silent > TG_WATCHDOG_PAUSE_MS && !T.hostOffline) {
        T.hostOffline = true;
        T.status = '长时间未收到房主同步，已暂停等待恢复…';
        T.statusType = '';
        tgPauseGuestAudio();
        updateTogetherChrome();
        renderTogetherModal();
      }
      if (silent > TG_WATCHDOG_DROP_MS) {
        tgGuestDrop('长时间未收到房主同步，正在重新连接…');
      }
    }, 1200);
  }
  function tgStopGuestWatchdog() {
    clearInterval(state.together.watchdog);
    state.together.watchdog = 0;
  }
  function tgUpdateHostConnected() {
    const T = state.together;
    if (T.role !== 'host') return;
    let n = 0;
    for (const g of T.guests.values()) if (g.hello) n += 1;
    T.connected = n > 0;
  }
  function updateTogetherChrome() {
    const T = state.together;
    try { tgSyncBackgroundHold(); } catch { /* ignore */ }
    tgUpdateHostConnected();
    let guestCount = 0;
    if (T.role === 'host') {
      for (const g of T.guests.values()) if (g.hello) guestCount += 1;
    }
    const btn = $('#npTogether');
    if (btn) {
      btn.classList.toggle('is-on', !!T.role);
      btn.title = T.role === 'host'
        ? `一起听 · 房间 ${T.room}（${guestCount ? `${guestCount + 1} 人` : '等待好友'}）`
        : T.role === 'guest'
          ? (T.connected ? '一起听 · 正在和房主一起听（点击查看）' : '一起听 · 正在恢复连接（点击查看）')
          : '一起听（纸杯电话）';
    }
    const chip = $('#npTogetherChip');
    if (chip) {
      if (!T.role) {
        chip.hidden = true;
        chip.innerHTML = '';
      } else {
        chip.hidden = false;
        const txt = T.role === 'host'
          ? (guestCount ? `一起听 · ${guestCount + 1} 人 · 房间 ${T.room}` : `一起听 · 等待好友 ${T.room}`)
          : !T.connected
            ? '一起听 · 重新连接中'
            : T.hostOffline
              ? '一起听 · 等待房主同步'
              : '一起听 · 房主正在播放';
        const html = `<i></i>${icon('cupPhone')}<span>${U.esc(txt)}</span>`;
        if (chip.dataset.html !== html) {
          chip.dataset.html = html;
          chip.innerHTML = html;
        }
      }
    }
    const sideBtn = $('#sideTogether');
    if (sideBtn) {
      sideBtn.classList.toggle('is-on', !!T.role);
      const sideLabel = sideBtn.querySelector('span:last-child');
      if (sideLabel) {
        sideLabel.textContent = T.role === 'host'
          ? (guestCount ? `一起听 · ${guestCount + 1} 人` : `一起听 · ${T.room}`)
          : T.role === 'guest'
            ? (T.connected ? '一起听中' : '一起听 · 重连中')
            : '一起听';
      }
      sideBtn.title = T.role === 'host'
        ? `一起听 · 房间 ${T.room}（${guestCount ? `${guestCount + 1} 人` : '等待好友'}）`
        : T.role === 'guest'
          ? (T.connected ? '一起听 · 正在和房主一起听（点击查看）' : '一起听 · 正在恢复连接（点击查看）')
          : '一起听（纸杯电话）';
    }
    const tgLayer = $('#togetherLayer');
    if (tgLayer && tgLayer.classList.contains('open')) renderTogetherModal();
  }
  function togetherStatusClass() {
    return state.together.statusType === 'err' ? ' err' : state.together.statusType === 'ok' ? ' ok' : '';
  }
  function tgNowCard(s) {
    if (!s) {
      return `<div class="tg-waiting">${icon('loader', 'spin')}<span>${state.together.role === 'host' ? '还没有播放歌曲，放一首歌好友就能听到' : '等待房主播放歌曲…'}</span></div>`;
    }
    const cover = U.coverSrc(s) || U.PLACEHOLDER;
    const T = state.together;
    let live = T.role === 'host' ? '房主直播' : '房主直播';
    if (T.role === 'host' && T.guestDj) live = `${T.guestDj.name || '听众'}直播`;
    else if (T.role === 'guest' && T.selfDj) live = '我在唱';
    else if (T.role === 'guest' && T.state && T.state.dj) live = `${T.state.dj.name || '听众'}直播`;
    return `<div class="tg-now">
      <img src="${U.esc(cover)}" alt="" decoding="async" draggable="false">
      <div class="tg-now-main">
        <div class="tg-now-title">${U.esc(s.title || '—')}</div>
        <div class="tg-now-sub">${U.esc(s.artist || '未知歌手')}${s.album ? ' · ' + U.esc(s.album) : ''}</div>
      </div>
      <span class="tg-now-live"><i></i>${U.esc(live)}</span>
    </div>`;
  }
  function tgInviteBanner() {
    const inv = state.togetherInvite;
    if (!inv || !inv.room) return '';
    if (Date.now() - (inv.at || 0) > 10 * 60 * 1000) { state.togetherInvite = null; return ''; }
    const name = sanitizeProfileName(inv.from && inv.from.name) || '好友';
    return `<div class="tg-invite" role="status">
      <span class="tg-invite-ic">${icon('cupPhone')}</span>
      <div class="tg-invite-tx"><b>${U.esc(name)} 邀请你一起听</b><small>房间码 ${U.esc(inv.room)}</small></div>
      <div class="tg-invite-act">
        <button class="tg-btn tg-btn-primary" id="tgInviteJoin" type="button">加入</button>
        <button class="tg-invite-x" id="tgInviteDismiss" type="button">忽略</button>
      </div>
    </div>`;
  }
  function bindTgJoinInput() {
    const inp = $('#tgJoinCode');
    if (inp) inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); togetherGuestJoin(inp.value); } });
  }
  function hydrateTogetherInviteQr() {
    const img = $('#tgInviteQr');
    const T = state.together;
    if (!img || !T.room) return;
    const url = TogetherCore.buildTogetherInviteUrl({ room: T.room, key: T.roomKey || '' });
    img.dataset.inviteUrl = url;
    if (img.dataset.u !== url && typeof window.qrcode === 'function') {
      try {
        const qr = window.qrcode(0, 'M');
        qr.addData(url);
        qr.make();
        img.src = qr.createDataURL(4, 2);
        img.dataset.u = url;
      } catch { /* ignore */ }
    }
  }
  let identityMgr = null;
  let _idSyncAutoTimer = 0;
  function identitySnapshotView() {
    if (!identityMgr) return null;
    const v = identityMgr.getViewState();
    const myId = v.deviceId;
    const peers = Object.values(v.members || {}).filter((m) => m && m.deviceId !== myId).map((m) => {
      const lastSeen = Number(m.lastSeenAt) || 0;
      const online = (Date.now() - lastSeen) < 45000;
      const sess = m.session || null;
      const songTitle = sess && sess.song && sess.song.title ? String(sess.song.title) : '';
      const tgRoom = sess && sess.together && sess.together.room ? String(sess.together.room) : '';
      return { ...m, online, songTitle, tgRoom };
    });
    return { ...v, peers };
  }
  function tgIdentitySyncPanelHTML() {
    const st = identitySnapshotView();
    if (!st) return '';
    const esc = (x) => U.esc(String(x == null ? '' : x));
    const myShort = esc(st.deviceId.slice(0, 10));
    const idShort = esc(st.identityId.slice(0, 12));
    const pair = st.pairHost;
    const pairBox = pair
      ? `<div class="tg-block" style="margin-top:8px;background:rgba(90,160,255,0.08)">
          <div class="tg-hint">${pair.role === 'joiner' ? '正在用以下配对码请求绑定（每 2.8 秒自动重发，最长 90 秒）：' : '本机绑定码（3 分钟内有效，在另一台设备输入即可统一凭证）：'}</div>
          <div style="font-size:26px;font-weight:700;letter-spacing:6px;margin:6px 0;font-variant-numeric:tabular-nums">${esc(pair.code)}</div>
        </div>`
      : '';
    const membersHtml = st.peers.length
      ? st.peers.map((m) => {
          const kindLabel = m.kind === 'android' ? '手机' : (m.kind === 'desktop' ? '电脑' : '设备');
          const dot = m.online ? '● 在线' : '○ 离线';
          const sub = m.songTitle ? `正在听：《${esc(m.songTitle)}》` : (m.tgRoom ? `正在一起听房间 ${esc(m.tgRoom)}` : '跨设备凭证已统一');
          const tgBtn = m.tgRoom ? `<button class="tg-btn" type="button" data-tg-id-act="take-otg" data-dev="${esc(m.deviceId)}" style="padding:3px 9px;font-size:11px">接力 TA 的一起听</button>` : '';
          return `<div class="tg-member" style="flex-wrap:wrap;gap:6px;margin-bottom:6px">
            <span class="tg-member-av tg-avatar" aria-hidden="true">${esc((m.name || '设').slice(0, 1))}</span>
            <div style="flex:1;min-width:130px">
              <div class="tg-member-name">${esc(m.name || '未命名设备')} <small style="opacity:0.65;font-weight:400">· ${kindLabel} · ${dot}</small></div>
              <div class="tg-hint" style="font-size:11px">${sub}</div>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              <button class="tg-btn" type="button" data-tg-id-act="push-play" data-dev="${esc(m.deviceId)}" style="padding:3px 9px;font-size:11px">推送到此设备继续听</button>
              ${tgBtn}
            </div>
          </div>`;
        }).join('')
      : '<div class="tg-hint">暂无其他已统一凭证的设备。两台设备绑定后，可双向同步平台登录与收藏歌单，并跨设备接力播放。</div>';
    return `<div class="tg-block" id="tgIdentityBlock">
      <div class="tg-block-title">${icon('cupPhone')}<span>跨设备身份与继续听</span></div>
      <div class="tg-hint" style="line-height:1.6">
        本机设备：<b>${esc(st.deviceName)}</b>（设备 ID ${myShort}）<br>
        身份凭证：${st.bound ? '<b>已与手机/电脑统一</b>' : '独立凭证（本机专属）'} · 凭证号 ${idShort}
      </div>
      <div class="tg-input-row" style="margin-top:8px;gap:6px">
        <input class="tg-code-input" id="tgDeviceNameInput" type="text" maxlength="24" placeholder="给本设备起个名字" value="${esc(st.deviceName)}" style="flex:1;letter-spacing:normal">
        <button class="tg-btn" type="button" data-tg-id-act="save-name" style="padding:6px 10px;font-size:12px">改名</button>
      </div>
      ${pairBox}
      <div class="tg-input-row" style="margin-top:8px;gap:6px;flex-wrap:wrap">
        <button class="tg-btn" type="button" data-tg-id-act="pair-host" style="font-size:12px">生成配对码（本机为主设备）</button>
        <input class="tg-code-input" id="tgPairCodeInput" type="text" maxlength="40" placeholder="6 位配对码或配对链接" style="flex:1;min-width:140px;letter-spacing:2px">
        <button class="tg-btn tg-btn-primary" type="button" data-tg-id-act="pair-join" style="font-size:12px">绑定统一</button>
      </div>
      <div class="tg-input-row" style="margin-top:8px;gap:6px;flex-wrap:wrap">
        <button class="tg-btn" type="button" data-tg-id-act="sync-now" style="font-size:12px">同步平台账号与收藏歌单</button>
        <button class="tg-btn" type="button" data-tg-id-act="unbind" style="font-size:12px">解绑恢复独立凭证</button>
      </div>
      <div class="tg-hint" style="margin-top:8px">已统一凭证的设备（对方点「推送到此设备」可把本机播放发到对方）：</div>
      <div style="margin-top:6px">${membersHtml}</div>
      <div class="tg-hint" id="tgIdSyncLast" style="margin-top:6px;font-size:11px">${st.lastSyncAt ? '上次同步：' + new Date(st.lastSyncAt).toLocaleTimeString() : '同步经端到端加密传输，Broker 无法读取账号与歌单内容'}</div>
    </div>`;
  }
  function mountIdentitySyncPanel(bodyEl) {
    const el = bodyEl || $('#tgBody');
    if (!el || $('#tgIdentityBlock')) return;
    el.insertAdjacentHTML('beforeend', tgIdentitySyncPanelHTML());
    try { hydrateIcons(el); } catch { /* ignore */ }
  }
  setInterval(() => {
    const block = $('#tgIdentityBlock');
    if (!block || !identityMgr || !isTogetherModalOpen()) return;
    const ae = document.activeElement;
    if (ae && block.contains(ae) && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA')) return;
    const html = tgIdentitySyncPanelHTML();
    const tmp = document.createElement('div');
    tmp.innerHTML = html;
    block.replaceWith(tmp.firstElementChild);
    try { hydrateIcons($('#tgIdentityBlock')); } catch { /* ignore */ }
  }, 2500);
  function initIdentitySyncOnDesktop() {
    if (identityMgr || !api || !api.accounts || !api.librarySync || !window.TgSignal || typeof window.TgSignal.openMesh !== 'function') return;
    const ACCOUNT_PFS = ['netease', 'qq', 'kugou', 'bilibili', 'qishui', 'youtube', 'spotify'];
    identityMgr = new IdentitySyncManager({
      openMesh: (topic, handlers) => (window.TgSignal.openHybridMesh || window.TgSignal.openMesh)(topic, handlers),
      loadIdentity: () => (state.settings && state.settings.identitySync) || null,
      saveIdentity: (st) => {
        state.settings = { ...(state.settings || {}), identitySync: st };
        persistSettings({ identitySync: st }).catch(() => {});
      },
      deviceMeta: () => ({ kind: 'desktop', name: (state.settings.identitySync && state.settings.identitySync.deviceName) || '' }),
      getAccountsBundle: async () => {
        let st = {};
        try { st = (await api.accounts.status()) || {}; } catch { st = {}; }
        const out = {};
        for (const pf of ACCOUNT_PFS) {
          const info = st[pf];
          if (!info || !info.loggedIn) continue;
          try {
            const r = await api.accounts.exportCredential(pf);
            const cookie = r && (r.cookie || (r.data && r.data.cookie));
            if (r && r.ok !== false && cookie) {
              out[pf] = { cookie, updatedAt: Number(info.updatedAt) || 1, meta: { nickname: info.nickname || '' } };
            }
          } catch { /* 未登录平台跳过 */ }
        }
        return out;
      },
      applyAccountsBundle: async (merged) => {
        if (!merged || !Object.keys(merged).length) return 0;
        let curLocal = {};
        try { const st = await api.accounts.status(); curLocal = st || {}; } catch { curLocal = {}; }
        let applied = 0;
        for (const pf of ACCOUNT_PFS) {
          const item = merged[pf];
          if (!item || !item.cookie) continue;
          if (curLocal[pf] && curLocal[pf].loggedIn && item.meta && item.meta.nickname && curLocal[pf].nickname === item.meta.nickname) continue;
          // 已是同一 Cookie 字符串时直接跳过，避免重复触发平台 profile 拉取
          try {
            const ex = await api.accounts.exportCredential(pf).catch(() => null);
            const curCookie = ex && (ex.cookie || (ex.data && ex.data.cookie));
            if (curCookie === item.cookie) continue;
          } catch { /* ignore */ }
          const r = await api.accounts.cookieLogin(pf, item.cookie);
          if (r && r.ok !== false) {
            applied += 1;
            if (r.accounts && typeof setAccounts === 'function') { try { setAccounts(r.accounts); } catch { /* ignore */ } }
            try { if (typeof handleAccountChanged === 'function') await handleAccountChanged(pf); } catch { /* ignore */ }
          }
        }
        return applied;
      },
      getLibraryBundle: async () => librarySyncPayload(),
      applyLibraryBundle: async (incoming) => {
        try {
          const r = await api.librarySync.now(incoming || {});
          if (r && r.ok !== false && r.merged) {
            applyLibrarySyncMerged(r);
            return { bundle: r.merged };
          }
          return { bundle: incoming || librarySyncPayload() };
        } catch {
          return { bundle: incoming || librarySyncPayload() };
        }
      },
      getSessionSnapshot: () => {
        const T = state.together;
        return {
          queue: (state.queue || []).slice(0, 80),
          index: Number(state.queueIndex) || 0,
          positionSec: currentPos(),
          isPlaying: !!state.isPlaying,
          song: state.current || null,
          together: T && T.role ? { role: T.role, room: T.room, roomKey: T.roomKey || '' } : null,
        };
      },
      applyHandoff: async ({ kind, playback, together }) => {
        const pos = Math.max(0, Number(playback && playback.positionSec) || 0);
        const wantPlay = !playback || playback.isPlaying !== false;
        const tg = (together && together.room) ? together : (playback && playback.together);
        if (kind === 'together' && tg && tg.room) {
          const url = TogetherCore.buildTogetherInviteUrl({ room: tg.room, key: tg.roomKey || '' });
          if (state.together.role === 'guest' && state.together.room !== tg.room) togetherGuestEnd('');
          if (!state.together.role) {
            togetherGuestJoin(url, { roomKey: tg.roomKey || '' }).catch(() => {});
          }
          toast('另一台设备邀请你接管一起听，正在加入房间 ' + tg.room, 'ok', null, 2800);
          return { ok: true, message: '已接管一起听房间' };
        }
        if (state.together.role === 'guest') togetherGuestEnd('');
        const q = Array.isArray(playback && playback.queue) ? playback.queue.filter((x) => x && x.uid) : [];
        if (q.length) {
          state.queue = q.slice();
          state.queueIndex = Math.max(0, Math.min(q.length - 1, Number(playback.index) || 0));
          try { renderQueuePanel(); } catch { /* ignore */ }
        }
        if (!state.queue.length && playback && playback.song) state.queue = [playback.song];
        if (!state.queue.length) return { ok: false, message: '来源设备没有可续播的歌曲' };
        await loadCurrent(wantPlay, { resumeAt: pos });
        toast('已跨设备接力播放，进度 ' + Math.round(pos) + ' 秒', 'ok', null, 2800);
        return { ok: true, message: '已在目标设备继续播放' };
      },
      stopLocalPlayback: () => {
        if (state.together.role === 'guest') togetherGuestEnd('');
        if (state.isPlaying) { try { togglePlay(); } catch { /* ignore */ } }
      },
      releaseTogether: () => {
        if (state.together.role === 'guest') togetherGuestEnd('一起听已在另一台设备继续播放');
        else if (state.isPlaying) { try { togglePlay(); } catch { /* ignore */ } }
      },
      onStateChange: () => { /* 由 2.5s 局部刷新处理 */ },
      onSyncCompleted: ({ appliedAccounts }) => {
        if (appliedAccounts > 0) toast(`已从其他设备同步并登录 ${appliedAccounts} 个平台账号`, 'ok', null, 2600);
      },
      toast: (text) => toast(text, 'info', null, 2600),
    });
    identityMgr.start();
    // 深链/外部唤起（若有 fairymusic://pair 或 together 参数传入 location.hash）
    try {
      const rawHash = String(location.hash || '').replace(/^#/, '');
      if (rawHash.startsWith('fairymusic://pair')) {
        identityMgr.joinPair(rawHash).then((r) => toast((r && r.message) || '正在配对', 'info', null, 3000)).catch(() => {});
      }
    } catch { /* ignore */ }
  }
  setTimeout(() => { try { initIdentitySyncOnDesktop(); } catch { /* ignore */ } }, 2200);

  function bindTogetherSecurityAndSyncEvents() {
    const layer = $('#togetherLayer');
    if (!layer || layer._secBound) return;
    layer._secBound = true;
    layer.addEventListener('click', async (e) => {
      const kick = e.target.closest('[data-tg-kick]');
      if (kick) { tgKickGuest(kick.dataset.tgKick); return; }
      if (e.target.closest('#tgCopyInvite')) {
        const T = state.together;
        const url = TogetherCore.buildTogetherInviteUrl({ room: T.room, key: T.roomKey || '' });
        const text = TogetherCore.buildTogetherInviteText ? TogetherCore.buildTogetherInviteText({ room: T.room, key: T.roomKey || '' }) : ('快来 Fairy Music 一起听歌！\n' + url + '\n房间码：' + T.room);
        try { await navigator.clipboard.writeText(text); toast('已复制邀请链接与房间密钥，好友点开或粘贴即可进房', 'ok', null, 2800); }
        catch { try { await navigator.clipboard.writeText(url); toast('已复制邀请链接', 'ok', null, 2400); } catch { toast('复制失败，请手动复制链接：' + url, 'info', null, 6000); } }
        return;
      }
      if (e.target.closest('#tgToggleInviteQr')) {
        const wrap = $('#tgInviteQrWrap');
        if (wrap) { const open = wrap.style.display === 'none'; wrap.style.display = open ? 'block' : 'none'; if (open) hydrateTogetherInviteQr(); }
        return;
      }
      if (e.target.closest('#tgPasteInvite')) {
        try {
          const txt = await navigator.clipboard.readText();
          const inp = $('#tgJoinCode');
          if (inp) inp.value = String(txt || '').slice(0, 200);
          if (!inp || !inp.value.trim()) { toast('剪贴板里没有邀请链接或房间码', 'info', null, 2000); return; }
          togetherGuestJoin(inp.value);
        } catch { toast('读取剪贴板受限，请直接粘贴到输入框后点「加入」', 'info', null, 2600); }
        return;
      }
      const passBtn = e.target.closest('[data-tg-pass-act]');
      if (passBtn) {
        const T = state.together;
        if (T.role !== 'host') return;
        const act = passBtn.dataset.tgPassAct;
        if (act === 'clear') {
          T.passHash = '';
          toast('已清除房间密码，新听众无需密码即可加入', 'ok', null, 2200);
        } else {
          const inp = $('#tgRoomPassInput');
          const raw = inp ? inp.value.trim() : '';
          if (!TogetherCore.isValidRoomPassword(raw)) { toast('密码长度需为 2–32 位（留空可直接点「清除」关闭密码）', 'warn', null, 2600); return; }
          T.passHash = TogetherCore.hashRoomPassword(T.room, TogetherCore.sanitizeRoomPasswordInput(raw));
          if (inp) inp.value = '';
          toast('房间密码已设置并即时生效（仅传输加密校验哈希）', 'ok', null, 2600);
        }
        const dlg = $('#tgDialog'); if (dlg) dlg.dataset.sig = '';
        renderTogetherModal();
        return;
      }
      const idBtn = e.target.closest('[data-tg-id-act]');
      if (idBtn) {
        if (!identityMgr) { initIdentitySyncOnDesktop(); }
        if (!identityMgr) { toast('跨设备模块尚未就绪（需在桌面完整环境中运行）', 'warn', null, 2600); return; }
        const act = idBtn.dataset.tgIdAct;
        const devId = idBtn.dataset.dev || '';
        if (act === 'save-name') {
          const inp = $('#tgDeviceNameInput');
          identityMgr.setDeviceName(inp ? inp.value : '');
          toast('已更新本机设备名称', 'ok', null, 1600);
        } else if (act === 'pair-host') {
          const r = identityMgr.startPairHost();
          if (r && r.ok) toast('配对码已生成：' + r.code + '（3 分钟有效）', 'ok', null, 3600);
        } else if (act === 'pair-join') {
          const inp = $('#tgPairCodeInput');
          const val = inp ? inp.value.trim() : '';
          const r = identityMgr.joinPair(val);
          toast((r && r.message) || '正在配对…', r && r.ok ? 'ok' : 'warn', null, 2800);
          if (inp && r && r.ok) inp.value = '';
        } else if (act === 'sync-now') {
          toast('正在同步平台账号与收藏歌单…', 'info', null, 2000);
          identityMgr.syncAllNow().then((r) => {
            if (r && r.ok) toast('已发起同步，与在线设备双向合并完成', 'ok', null, 2400);
            else toast('暂未发现在线协同设备，请确认对方也在线或先完成绑定', 'info', null, 3000);
          });
        } else if (act === 'unbind') {
          identityMgr.unbindLocal();
          toast('已解绑并恢复本机独立设备凭证（原设备端不受影响）', 'info', null, 2800);
        } else if (act === 'push-play' && devId) {
          toast('正在把本机播放推送到目标设备…', 'info', null, 2000);
          identityMgr.requestHandoff(devId, 'play').then((r) => {
            toast((r && r.message) || '已处理接力请求', r && r.ok ? 'ok' : 'warn', null, 3000);
          });
        } else if (act === 'take-otg' && devId) {
          const st = identitySnapshotView();
          const m = st && st.peers.find((x) => x.deviceId === devId);
          const tg = m && m.tgRoom ? (m.session && m.session.together) : null;
          if (!tg || !tg.room) { toast('对方当前已不在一起听房间中', 'warn', null, 2400); return; }
          const url = TogetherCore.buildTogetherInviteUrl({ room: tg.room, key: tg.roomKey || '' });
          if (state.together.role === 'guest') {
            if (state.together.room === tg.room) { toast('本机已经在该一起听房间内', 'info', null, 2200); return; }
            togetherGuestEnd('');
          }
          const targetRoom = tg.room;
          togetherGuestJoin(url, { roomKey: tg.roomKey || '' }).then(async () => {
            toast('正在本机接入房间 ' + targetRoom + '，连上后通知原设备释放…', 'info', null, 3000);
            const t0 = Date.now();
            while (Date.now() - t0 < 18000) {
              if (state.together.role === 'guest' && state.together.room === targetRoom && state.together.connected) {
                const rel = await identityMgr.requestHandoff(devId, 'release');
                toast(rel && rel.ok ? '跨设备一起听接力成功，原设备已停止' : '已在本机加入一起听', 'ok', null, 3000);
                return;
              }
              if (!state.together.role) return;
              await new Promise((r) => setTimeout(r, 300));
            }
            toast('已尝试在本机加入房间，请留意连接状态', 'info', null, 3000);
          });
        }
      }
    });
  }
  function tgMembersBlock(title) {
    const list = tgRoomMembers();
    const me = publicProfile();
    const rows = list.map((m) => {
      const role = m.role === 'host' ? 'host' : 'guest';
      const isMe = (m.id && me.id && m.id === me.id) || (role === 'host' && state.together.role === 'host');
      const name = sanitizeProfileName(m.name) || (role === 'host' ? '房主' : '听众');
      let kickBtn = '';
      if (state.together.role === 'host' && role === 'guest' && !isMe) {
        const g = [...state.together.guests.values()].find((x) => (x.id || x.peerId) === m.id && x.hello);
        if (g) kickBtn = `<button class="tg-btn" type="button" data-tg-kick="${U.esc(g.peerId)}" title="移出该成员并阻止自动重连" style="padding:2px 8px;font-size:11px;line-height:1.4;margin-left:6px">移出</button>`;
      }
      return `<div class="tg-member${isMe ? ' is-me' : ''}">
        <span class="tg-avatar tg-member-av" aria-hidden="true">${U.esc(profileInitial(name))}</span>
        <span class="tg-member-name">${U.esc(name)}${isMe ? '<em>我</em>' : ''}</span>
        <span class="tg-member-role ${role}">${role === 'host' ? '房主' : '听众'}</span>
        ${kickBtn}
      </div>`;
    }).join('');
    return `<div class="tg-block">
      <div class="tg-block-title">${icon('user')}<span>${U.esc(title || '房间成员')}</span><small class="tg-count">${list.length} 人</small></div>
      <div class="tg-members">${rows}</div>
    </div>`;
  }
  function tgSettingRow(key, title, desc, checked) {
    return `<label class="tg-switch-row">
      <span class="tg-switch-tx"><b>${U.esc(title)}</b><small>${U.esc(desc)}</small></span>
      <input type="checkbox" data-tg-setting="${key}" ${checked ? 'checked' : ''}>
      <span class="tg-switch-ui" aria-hidden="true"></span>
    </label>`;
  }
  function tgHostSettingsBlock() {
    const s = tgSanitizeSettings(state.together.settings);
    return `<div class="tg-block">
      <div class="tg-block-title">${icon('sliders')}<span>房间设置</span></div>
      <div class="tg-switch-list">
        ${tgSettingRow('allowMemberControl', '允许成员控制播放', '关闭后只有房主能播放、切歌和拖动进度', s.allowMemberControl)}
        ${tgSettingRow('autoPauseOnMemberChange', '成员进出时自动暂停', '有听众加入或离开房间时自动暂停，避免错过歌曲', s.autoPauseOnMemberChange)}
        ${tgSettingRow('shareQueue', '共享播放队列', '成员可以在主播放队列里看歌、添加任意歌曲、拖动排序和点歌', s.shareQueue)}
        ${tgSettingRow('allowGuestSongs', '允许听众播放自己的歌', '打开后，听众可以从自己的曲库点歌，声音实时传给房间里所有人', s.allowGuestSongs)}
        ${tgSettingRow('roomLocked', '锁定房间（拒绝新听众加入）', '已在房间的成员不受影响，新加入请求会收到房间已锁定提示', s.roomLocked)}
      </div>
      <div style="margin-top:10px;padding-top:10px;border-top:1px solid rgba(127,127,127,0.14)">
        <div class="tg-hint" style="margin-bottom:6px">房间密码 ${state.together.passHash ? '<b>（当前已启用）</b>' : '（未启用）'}：设置后听众需输入密码通过校验才能同步</div>
        <div class="tg-input-row" style="gap:6px">
          <input class="tg-code-input" id="tgRoomPassInput" type="password" maxlength="32" placeholder="输入 2–32 位密码" style="flex:1;letter-spacing:normal">
          <button class="tg-btn" type="button" data-tg-pass-act="set">保存</button>
          <button class="tg-btn" type="button" data-tg-pass-act="clear">清除</button>
        </div>
      </div>
    </div>`;
  }
  function tgGuestSettingsBlock() {
    const s = tgSanitizeSettings(state.together.settings);
    const chips = [
      s.allowMemberControl ? '成员可控制播放' : '仅房主可控制',
      s.shareQueue ? '可添加、拖动队列' : '未共享队列',
      s.autoPauseOnMemberChange ? '成员进出自动暂停' : '成员进出不暂停',
      s.allowGuestSongs ? '听众可播自己的歌' : '仅房主可放歌',
    ];
    return `<div class="tg-room-meta">${chips.map((c) => `<span>${U.esc(c)}</span>`).join('')}</div>`;
  }
  function renderTogetherModal() {
    renderTogetherModalInner();
    try { bindTogetherSecurityAndSyncEvents(); mountIdentitySyncPanel(); } catch { /* ignore */ }
  }
  function renderTogetherModalInner() {
    const T = state.together;
    const body = $('#tgBody');
    const dlg = $('#tgDialog');
    if (!body || !dlg) return;
    let html = '';
    let sig = '';
    const friendsSig = tgFriendsSig();
    const me = publicProfile();
    const meSig = `${me.id || ''}:${me.name || ''}`;
    const curSig = state.current ? `${state.current.uid}:${state.current.title || ''}` : '';
    const setSig = JSON.stringify(tgSanitizeSettings(T.settings));
    const oldChatInp = $('#tgChatInput');
    const chatDraft = oldChatInp ? oldChatInp.value : '';
    const chatFocus = !!(oldChatInp && document.activeElement === oldChatInp);
    if (!T.role) {
      const inv = state.togetherInvite;
      const invSig = inv ? `${inv.from && inv.from.id}:${inv.from && inv.from.name}:${inv.room}:${Math.floor((inv.at || 0) / 30000)}` : '';
      sig = `idle|${T.status || ''}|${T.statusType || ''}|${T.busy ? 1 : 0}|${meSig}|${friendsSig}|${invSig}`;
      if (dlg.dataset.sig !== sig) {
        const oldInp = $('#tgJoinCode');
        const keepVal = oldInp ? oldInp.value : '';
        const keepFocus = !!(oldInp && document.activeElement === oldInp);
        html = `${tgInviteBanner()}${tgMeStrip()}
          <p class="tg-lead">把纸杯电话递给好友：一方创建房间，另一方输入 6 位房间码，就能听到同一首歌。歌曲由房主的电脑实时传给你，房主有会员时，没有会员的好友也能一起听 VIP 歌曲。</p>
          <div class="tg-block">
            <div class="tg-block-title">${icon('wave')}<span>我是房主 · 创建房间</span></div>
            <div class="tg-hint" style="margin-bottom:10px">你播放什么，房间里的好友就同步听到什么。现在支持多位好友同时加入、房间权限、共享歌单和断线自动重连；开启后会自动改用共享音频输出，独占直通会暂时关闭。</div>
            <button class="tg-btn tg-btn-primary" id="tgCreate" type="button" style="width:100%" ${T.busy ? 'disabled' : ''}>${T.busy ? '正在准备…' : '创建一起听房间'}</button>
          </div>
          <div class="tg-block">
            <div class="tg-block-title">${icon('cupPhone')}<span>我是听众 · 输入房间码加入</span></div>
            <div class="tg-input-row">
              <input class="tg-code-input" id="tgJoinCode" type="text" maxlength="220" spellcheck="false" autocomplete="off" placeholder="6 位房间码，或粘贴 fairymusic:// 邀请链接" aria-label="房间码或邀请链接" style="letter-spacing:normal">
              <button class="tg-btn tg-btn-primary" id="tgJoin" type="button">加入</button>
            </div>
            <div class="tg-input-row" style="margin-top:8px;gap:8px">
              <input class="tg-code-input" id="tgJoinPass" type="password" maxlength="32" placeholder="房间密码（如房主设置了密码）" style="flex:1;letter-spacing:normal">
              <button class="tg-btn" id="tgPasteInvite" type="button">粘贴链接加入</button>
            </div>
          </div>
          ${tgFriendsBlock()}
          <div class="tg-status${togetherStatusClass()}" id="tgStatus">${U.esc(T.status || '')}</div>`;
        dlg.dataset.sig = sig;
        body.innerHTML = html;
        hydrateIcons(body);
        bindTgJoinInput();
        const newInp = $('#tgJoinCode');
        if (newInp && keepVal) newInp.value = keepVal;
        if (newInp && keepFocus) { try { newInp.focus(); newInp.setSelectionRange(newInp.value.length, newInp.value.length); } catch { /* ignore */ } }
        mountIdentitySyncPanel(body);
      } else {
        const st = $('#tgStatus');
        if (st) { st.textContent = T.status || ''; st.className = `tg-status${togetherStatusClass()}`; }
        const b = $('#tgCreate');
        if (b) { b.disabled = !!T.busy; b.textContent = T.busy ? '正在准备…' : '创建一起听房间'; }
      }
      return;
    }
    if (T.role === 'host') {
      const guests = [...T.guests.values()].filter((g) => g.hello);
      const djSig = T.guestDj ? `dj:${T.guestDj.peerId}:${T.guestDj.song && T.guestDj.song.uid}:${T.guestDj.playing ? 1 : 0}:${T.guestDj.name || ''}` : '';
      const guestSig = guests.map((g) => `${g.id || g.peerId}:${g.name || ''}${T.guestDj && T.guestDj.peerId === g.peerId ? '*' : ''}`).join(',');
      sig = `host|${T.room}|${guests.length}|${guestSig}|${curSig}|${T.status || ''}|${T.statusType || ''}|${T.busy ? 1 : 0}|${setSig}|${meSig}|${friendsSig}|${djSig}`;
      if (dlg.dataset.sig === sig) return;
      dlg.dataset.sig = sig;
      const guestText = guests.length
        ? `${guests.length} 位好友正在一起听${guests.length === 1 ? `：${U.esc(guests[0].name || '听众')}` : ''}`
        : '';
      html = `${tgMeStrip()}<p class="tg-lead">房间已开启。把下面的 6 位房间码告诉好友，或直接在「以前一起听过」里一键邀请在线好友；最多可同时容纳 ${TG_MAX_GUESTS} 位听众。</p>
        <div class="tg-block">
          <div class="tg-block-title">${icon('cupPhone')}<span>房间码</span></div>
          <div class="tg-code-row">
            <span class="tg-code" id="tgRoomCode">${U.esc(T.room)}</span>
            <button class="tg-copy" id="tgCopy" type="button" title="复制房间码">${icon('copy')}</button>
          </div>
          <div class="tg-input-row" style="margin-top:10px;gap:8px">
            <button class="tg-btn" id="tgCopyInvite" type="button" style="flex:1">复制邀请链接</button>
            <button class="tg-btn" id="tgToggleInviteQr" type="button" style="flex:1">二维码邀请</button>
          </div>
          <div id="tgInviteQrWrap" style="display:none;margin-top:10px;text-align:center">
            <img id="tgInviteQr" width="168" height="168" alt="房间邀请二维码" style="border-radius:12px;background:#fff;padding:8px">
            <div class="tg-hint" style="margin-top:4px">${T.roomKey ? '邀请链接已内嵌加密密钥（MQTT 信令全程加密，Topic 不含房间号）' : '扫码或点链接即可加入本房间'}</div>
          </div>
          ${guests.length
            ? `<div class="tg-status ok" id="tgStatus">${guestText ? U.esc(guestText) + '，' : ''}实时同步中</div>`
            : `<div class="tg-waiting"><span class="tg-pulse-dot"><i></i><i></i><i></i></span><span>等待好友输入房间码或接收邀请…</span></div>`}
        </div>
        <div style="margin-top:10px">${tgNowCard(state.current)}</div>
        ${T.guestDj ? `<div class="tg-dj-bar"><span>${U.esc(T.guestDj.name || '听众')} 正在播放自己的歌</span><button class="tg-btn" id="tgTakeBack" type="button">收回播放权</button></div>` : ''}
        <div style="margin-top:10px">${tgMembersBlock('房间成员')}</div>
        <div style="margin-top:10px">${tgChatBlock()}</div>
        <div style="margin-top:10px">${tgHostSettingsBlock()}</div>
        ${tgFriendsBlock()}
        <div class="tg-foot">
          <span class="tg-hint">播放、暂停、切歌、拖动进度都会实时同步；成员控制可在上方开关。退出即关闭房间。</span>
          <button class="tg-btn tg-btn-danger" id="tgLeave" type="button">关闭房间</button>
        </div>`;
      body.innerHTML = html;
      hydrateIcons(body);
      tgAfterChatRender(chatDraft, chatFocus);
      hydrateTogetherInviteQr();
      mountIdentitySyncPanel(body);
      return;
    }
    // guest：连接中 / 断线重连
    if (!T.connected) {
      const isReconnect = !!T.everConnected;
      sig = `gwait|${isReconnect ? 1 : 0}|${T.room}|${T.status || ''}|${T.statusType || ''}|${T.peerName || ''}|${T.reconnectAttempt || 0}|${curSig}|${meSig}|${friendsSig}`;
      if (dlg.dataset.sig === sig) return;
      dlg.dataset.sig = sig;
      html = `${tgMeStrip()}
        <div class="tg-block">
          <div class="tg-block-title">${icon('cupPhone')}<span>房间 ${U.esc(T.room)}</span></div>
          <div class="tg-waiting">${icon('loader', 'spin')}<span>${isReconnect ? '正在恢复与房主的连接…' : '正在连接房主…'}</span></div>
          <div class="tg-status${togetherStatusClass()}" id="tgStatus">${U.esc(T.status || (isReconnect ? '正在重新连接房主…' : '正在连接房主…'))}</div>
          ${isReconnect ? `<div class="tg-reconnect-note">${T.reconnectAttempt ? `第 ${T.reconnectAttempt} / ${TG_RECONNECT_MAX} 次重连 · ` : ''}连接期间已暂停声音，恢复后会按房主当前进度继续播放。</div>` : ''}
        </div>
        ${state.current ? `<div style="margin-top:10px">${tgNowCard(state.current)}</div>` : ''}
        ${tgFriendsBlock()}
        <div class="tg-foot">
          <span class="tg-hint">${isReconnect ? '也可以直接退出，回到本机播放。' : '请确认房主已创建房间，且 6 位房间码正确。'}</span>
          <button class="tg-btn tg-btn-danger" id="tgLeave" type="button">${isReconnect ? '退出一起听' : '取消连接'}</button>
        </div>`;
      body.innerHTML = html;
      hydrateIcons(body);
      return;
    }
    // guest：已连接
    const s = tgSanitizeSettings(T.settings);
    const hostName = sanitizeProfileName(T.peerName);
    const lq = tgLinkInfo(T.rtt, T.transport, T.linkKind);
    const djStateSig = T.selfDj ? '我唱' : (T.state && T.state.dj ? `dj:${T.state.dj.name || ''}` : '');
    sig = `guest|${T.room}|${T.connected ? 1 : 0}|${T.hostOffline ? 1 : 0}|${hostName}|${curSig}|${T.state ? (T.state.playing ? 1 : 0) : -1}|${T.status || ''}|${T.statusType || ''}|${setSig}|${(T.members || []).length}|${meSig}|${friendsSig}|${djStateSig}`;
    if (dlg.dataset.sig === sig) return;
    dlg.dataset.sig = sig;
    html = `${tgMeStrip()}<p class="tg-lead">你正在通过纸杯电话听${hostName ? `「${U.esc(hostName)}」` : '房主'}播放的歌。${s.allowMemberControl ? '播放、暂停、切歌、拖动进度和点歌都可以由你控制，' : '房主已关闭成员控制，播放由房主掌握，'}音乐会实时从房主那边传过来。${s.allowGuestSongs ? '房主已开启「允许听众播放自己的歌」：你在搜索、歌单或本地音乐里点歌，声音会实时传给房间里所有人，其他听众的播控也会同步到你的播放。' : ''}</p>
      <div class="tg-block">
        <div class="tg-block-title">${icon('cupPhone')}<span>房间 ${U.esc(T.room)}</span></div>
        <div class="tg-status${T.hostOffline ? '' : ' ok'}" id="tgStatus">${U.esc(T.hostOffline ? (T.status || '已暂停等待房主恢复同步…') : (T.status || (T.state && !T.state.playing ? '已连接房主 · 已暂停' : '已连接房主，正在同步播放')))}</div>
        <div class="tg-link-row ${lq.cls}" id="tgLinkRow">
          <span class="tg-link-bars" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
          <span class="tg-link-label">线路 ${lq.label}${lq.ms ? ` · ${lq.ms} ms` : ''} · ${lq.transport}</span>
          <button class="tg-link-sync" id="tgSyncNow" type="button" title="请房主补发当前歌曲与进度">重新同步</button>
        </div>
        ${tgGuestSettingsBlock()}
      </div>
      <div style="margin-top:10px">${tgNowCard(state.current)}</div>
      ${T.selfDj ? `<div class="tg-dj-bar"><span>你正在播放自己的歌，房间里的人都在听</span><button class="tg-btn tg-btn-primary" id="tgStopOwn" type="button">结束播放，切回房主</button></div>` : ''}
      <div style="margin-top:10px">${tgMembersBlock('房间成员')}</div>
      <div style="margin-top:10px">${tgChatBlock()}</div>
      ${tgFriendsBlock()}
      <div class="tg-foot">
        <span class="tg-hint">声音来自房主实时传过来的音频流，音量跟随本机音量滑杆；断线时会自动暂停并重连。</span>
        <button class="tg-btn tg-btn-danger" id="tgLeave" type="button">退出一起听</button>
      </div>`;
    body.innerHTML = html;
    hydrateIcons(body);
    tgAfterChatRender(chatDraft, chatFocus);
  }
  function openTogetherModal() {
    const layer = $('#togetherLayer');
    if (!layer) return;
    const dlg = $('#tgDialog');
    if (dlg) { dlg.dataset.sig = ''; }
    renderTogetherModal();
    layer.classList.add('open');
    layer.setAttribute('aria-hidden', 'false');
    updateTogetherChrome();
    const P = state.presence;
    if (state.togetherFriends.length) {
      if (!P.checkedAt || Date.now() - P.checkedAt > 15000) refreshPresence(false);
      if (uiScheduler) uiScheduler.unregister('presence-poll');
      clearInterval(P.pollTimer);
      P.pollTimer = 0;
      const poll = () => {
        if (!isTogetherModalOpen()) {
          if (uiScheduler) uiScheduler.unregister('presence-poll');
          if (P.pollTimer) { clearInterval(P.pollTimer); P.pollTimer = 0; }
          return;
        }
        if (state.togetherFriends.length && !P.checking && !P.inviting) refreshPresence(true);
      };
      if (uiScheduler) uiScheduler.register('presence-poll', poll, 25000);
      else P.pollTimer = setInterval(poll, 25000);
    }
  }
  function closeTogetherModal() {
    const layer = $('#togetherLayer');
    if (!layer) return;
    // 关闭前先移走弹窗内的焦点，避免隐藏 aria-hidden 容器时浏览器报焦点可访问性警告
    const ae = document.activeElement;
    if (ae && layer.contains(ae) && typeof ae.blur === 'function') { try { ae.blur(); } catch { /* ignore */ } }
    layer.classList.remove('open');
    layer.setAttribute('aria-hidden', 'true');
    if (uiScheduler) uiScheduler.unregister('presence-poll');
    clearInterval(state.presence.pollTimer);
    state.presence.pollTimer = 0;
  }
  function tgCloseGuestLink(sendBye) {
    const T = state.together;
    T.linkGen = (Number(T.linkGen) || 0) + 1;
    T.attempt = (Number(T.attempt) || 0) + 1;
    clearTimeout(T.attemptTimeout);
    T.attemptTimeout = 0;
    T._ctrlEpoch = (Number(T._ctrlEpoch) || 0) + 1;
    T.ctrlRecovering = false;
    const bus = T.mqttBus;
    T.mqttBus = null;
    if (bus) {
      try {
        if (sendBye && T.mqttGuestSig) bus.publish({ v: 1, room: T.room, from: 'g:' + T.mqttGuestSig, to: 'h', kind: 'bye' });
      } catch { /* ignore */ }
      try { bus.close(); } catch { /* ignore */ }
    }
    T.mqttGuestSig = '';
    const mpc = T.mqttPc;
    T.mqttPc = null;
    if (mpc) {
      try { mpc.onicecandidate = null; mpc.ontrack = null; mpc.onconnectionstatechange = null; mpc.close(); } catch { /* ignore */ }
    }
    const c = T.conn;
    T.conn = null;
    if (c) {
      if (sendBye && c.open) { try { c.send({ t: 'bye' }); } catch { /* ignore */ } }
      try { c.close(); } catch { /* ignore */ }
    }
    const call = T.call;
    T.call = null;
    if (call) { try { call.close(); } catch { /* ignore */ } }
    const peer = T.peer;
    T.peer = null;
    if (peer) { try { peer.destroy(); } catch { /* ignore */ } }
    clearInterval(T.pingTimer);
    T.pingTimer = 0;
  }
  function tgResetState(keepModalStatus) {
    const T = state.together;
    tgGuestClearPendingCmd(false);
    // 房主在听众 DJ 期间关闭房间：先恢复房主原本的播放现场，避免离开房间后停在空流上
    if (T.role === 'host' && T.hostHandover) {
      try { tgHostEndGuestDj('room-closed', { restoreHost: true }); } catch { /* ignore */ }
    }
    if (T.selfDj) { try { tgGuestAbortSelfDj(true); } catch { /* ignore */ } }
    clearInterval(T.djSyncTimer);
    T.djSyncTimer = 0;
    clearTimeout(T.peerRetryTimer);
    T.peerRetryTimer = 0;
    clearTimeout(T.joinTimer);
    clearTimeout(T.reconnectTimer);
    clearTimeout(T.attemptTimeout);
    clearTimeout(tgBcastTimer);
    clearInterval(T.broadcast);
    clearInterval(T.tick);
    clearInterval(T.pingTimer);
    clearInterval(T.watchdog);
    // v5.76：听众主动退出时先通知房主，避免房主侧残留听众与音频连接
    if (T.role === 'guest') {
      try { if (T.conn && T.conn.open) T.conn.send({ t: 'bye' }); } catch { /* ignore */ }
      try {
        if (T.mqttBus && T.mqttGuestSig && T.room) {
          T.mqttBus.publish({ v: 1, room: T.room, from: 'g:' + T.mqttGuestSig, to: 'h', kind: 'bye' });
        }
      } catch { /* ignore */ }
    }
    // v5.76：房主关闭房间时，先向所有听众（含 MQTT 备用线路）发送 bye，再关闭连接
    try {
      for (const g of T.guests.values()) {
        try { if (g.conn && g.conn.open) g.conn.send({ t: 'bye' }); } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
    try { if (T.mqttBus) T.mqttBus.close(); } catch { /* ignore */ }
    try { if (T.mqttPc) { T.mqttPc.onicecandidate = null; T.mqttPc.ontrack = null; T.mqttPc.onconnectionstatechange = null; T.mqttPc.close(); } } catch { /* ignore */ }
    tgHostMqttStop(T, 380);
    try {
      for (const g of T.guests.values()) {
        // MQTT 听众的连接留给 tgHostMqttStop 的优雅关闭窗口，保证 bye 能先送达
        if (g.peerId && String(g.peerId).indexOf('mqtt-') === 0) continue;
        try { if (g.conn) g.conn.close(); } catch { /* ignore */ }
        try { if (g.call) g.call.close(); } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
    try { for (const call of T.calls.values()) { try { call.close(); } catch { /* ignore */ } } } catch { /* ignore */ }
    try { if (T.conn) T.conn.close(); } catch { /* ignore */ }
    try { if (T.call) T.call.close(); } catch { /* ignore */ }
    try { if (T.peer) T.peer.destroy(); } catch { /* ignore */ }
    tgStopGuestOutStream();
    const st = keepModalStatus ? { status: T.status, statusType: T.statusType } : { status: '', statusType: '' };
    if (T.audio) {
      try { T.audio.pause(); T.audio.srcObject = null; } catch { /* ignore */ }
    }
    state.together = tgFreshState({ audio: T.audio || null, gen: (Number(T.gen) || 0) + 1, linkGen: (Number(T.linkGen) || 0) + 1, status: st.status, statusType: st.statusType });
    try { Engine.captureStream(false); } catch { /* ignore */ }
    updateTogetherChrome();
    try { renderSettingsOutput(); updateExclusiveBadge(); } catch { /* ignore */ }
  }
  /** v5.76：退出一起听后恢复进入房间前的独占输出偏好（不阻塞界面，先更新状态再落盘） */
  async function restoreTogetherExclusiveSetting(opts) {
    if (state.together.role) return;
    state.settings = { ...state.settings, exclusive: true };
    renderSettingsOutput();
    updateExclusiveBadge();
    await persistSettings({ exclusive: true }).catch(() => {});
    try { renderSettings(); } catch { /* ignore */ }
    if (opts && opts.reload && state.current && state.currentStream) {
      loadCurrent(!!opts.playing, { resumeAt: Number(opts.pos) || 0 }).catch(() => {});
    }
  }
  async function togetherLeave(keepModal) {
    const wasGuest = state.together.role === 'guest';
    const wasHost = state.together.role === 'host';
    const prevExclusive = !!state.together.prevExclusive;
    const wasPlaying = state.isPlaying;
    const pos = currentPos();
    tgResetState(false);
    if (!keepModal) {
      closeTogetherModal();
      const dlg = $('#tgDialog');
      if (dlg) dlg.dataset.sig = '';
    } else {
      renderTogetherModal();
    }
    if (wasGuest) {
      stopPlayback();
      await stopExclusive();
      if (prevExclusive) await restoreTogetherExclusiveSetting();
      toast('已退出一起听', 'info', null, 1800);
    } else {
      if (prevExclusive) {
        // 房主退出房间后若之前开启独占直通，从当前进度切回独占播放
        await restoreTogetherExclusiveSetting({ reload: wasHost && !!state.current, playing: wasPlaying, pos });
      }
      toast('已关闭一起听房间', 'info', null, 1800);
    }
  }
  function tgSetSetting(key, val) {
    const T = state.together;
    if (T.role !== 'host') return;
    if (key !== 'allowMemberControl' && key !== 'autoPauseOnMemberChange' && key !== 'shareQueue' && key !== 'allowGuestSongs' && key !== 'roomLocked') return;
    T.settings = { ...tgSanitizeSettings(T.settings), [key]: !!val };
    if (key === 'shareQueue') { T.lastQSig = ''; T.lastQSigAt = 0; if (!val) T.votes = {}; }
    if (key === 'allowGuestSongs' && !val && T.guestDj) {
      tgHostEndGuestDj('host-disabled', { restoreHost: true });
      toast('已关闭听众播放自己的歌', 'info', null, 2200);
    }
    tgBroadcastSoon();
    const dlg = $('#tgDialog');
    if (dlg) dlg.dataset.sig = '';
    renderTogetherModal();
  }
  function tgHostCommand(msg, guest) {
    const T = state.together;
    if (T.role !== 'host' || !guest) return;
    const now = Date.now();
    const cmdId = typeof msg.id === 'string' ? msg.id.slice(0, 48) : '';
    const ack = () => { if (cmdId) { try { guest.conn.send({ t: 'cmd-ack', id: cmdId }); } catch { /* ignore */ } } };
    const deny = (reason) => { try { guest.conn.send({ t: 'denied', reason, id: cmdId || undefined }); } catch { /* ignore */ } };
    const dup = !!(cmdId && guest.seenCmdIds && guest.seenCmdIds.has(cmdId));
    // 听众 DJ 时命令要经过房主转发给 DJ，不能立刻 ack（否则房主旧快照会短暂把听众端状态拉回去）；
    // 听众端会重试 play/pause/seek 这类幂等指令，重复到达时允许再次转发，等 DJ 的权威状态回来自然确认。
    const djIdempotent = !!(T.guestDj && (msg.cmd === 'play' || msg.cmd === 'pause' || msg.cmd === 'seek'));
    if (dup) {
      if (!djIdempotent) { ack(); return; }
      if (now - (guest.lastCmdAt || 0) < 70) return;
      guest.lastCmdAt = now;
    } else {
      const rl = T.rateLimiter || (T.rateLimiter = new TogetherCore.RoomRateLimiter());
      if (!rl.allowCmd(guest.id || guest.peerId, String(msg.cmd || '')).ok) return;
      guest.lastCmdAt = now;
      if (cmdId && guest.seenCmdIds) {
        guest.seenCmdIds.add(cmdId);
        if (guest.seenCmdIds.size > 64) guest.seenCmdIds.delete(guest.seenCmdIds.values().next().value);
      }
    }
    const s = tgSanitizeSettings(T.settings);
    if (!s.allowMemberControl) {
      deny('房主已关闭成员控制');
      try { guest.conn.send({ t: 'state', state: tgSnapshot() }); } catch { /* ignore */ }
      return;
    }
    if (T.guestDj) {
      // v5.94：听众 DJ 的歌单会同步到房间，其他人也能直接点 DJ 歌单里的歌
      if (msg.cmd === 'playAt') {
        const idx = Number(msg.index);
        const q = T.guestDj.queue;
        const valid = q && Array.isArray(q.songs) && Number.isInteger(idx) && q.songs.some((x) => Number(x.index) === idx);
        if (!valid) { deny('当前是听众歌单，请刷新歌单后再点歌'); return; }
        if (!tgHostForwardToDj('playAt', { index: idx })) deny('听众 DJ 暂时无法响应，请稍候');
        return;
      }
      const map = { toggle: 'toggle', play: 'play', pause: 'pause', seek: 'seek', next: 'next', prev: 'prev', restart: 'restart' };
      const c = map[msg.cmd];
      if (!c) { deny('当前操作暂不可用'); return; }
      if (!tgHostForwardToDj(c, c === 'seek' ? { pos: Number(msg.pos) || 0 } : null)) deny('听众 DJ 暂时无法响应，请稍候');
      return;
    }
    if (msg.cmd === 'playAt') {
      const idx = Number(msg.index);
      if (!Number.isInteger(idx) || idx < 0 || idx >= state.queue.length) { deny('歌单里的这首歌已不存在'); return; }
      if (idx === state.queueIndex) {
        if (!state.isPlaying) togglePlay();
      } else {
        state.queueIndex = idx;
        state.autoSkip = 0;
        loadCurrent(true);
      }
      ack();
      tgBroadcastSoon();
      return;
    }
    if (!state.current) {
      try { guest.conn.send({ t: 'host-empty', id: cmdId || undefined }); } catch { /* ignore */ }
      return;
    }
    switch (msg.cmd) {
      case 'toggle': togglePlay(); break;
      case 'play': if (!state.isPlaying) togglePlay(); break;
      case 'pause': if (state.isPlaying) togglePlay(); break;
      case 'seek': seekTo(Number(msg.pos) || 0); break;
      case 'next': nextTrack(); break;
      case 'prev': prevTrack(); break;
      default: return;
    }
    ack();
    tgBroadcastSoon();
  }
  /** v5.94：听众主动请求同步时，仅补发权威状态与歌单（不重复欢迎/好友时间戳） */
  function tgSendSync(g) {
    const T = state.together;
    if (T.role !== 'host' || !g || !g.conn) return;
    const snap = tgSnapshot();
    const q = { rev: (Number(T.qRev) || 0) + 1, ...tgQueueSharePayload() };
    T.qRev = q.rev;
    T.lastQSig = tgQueueSig();
    T.lastQSigAt = Date.now();
    try { g.conn.send({ t: 'state', state: snap }); } catch { /* ignore */ }
    try { g.conn.send({ t: 'queue', q }); } catch { /* ignore */ }
    try { g.conn.send({ t: 'chat-history', chat: tgSanitizeChatList(T.chat).slice(-60) }); } catch { /* ignore */ }
  }
  function tgKickGuest(peerId) {
    const T = state.together;
    if (!T || T.role !== 'host' || !T.guests) return;
    const g = T.guests.get(peerId);
    if (!g) return;
    if (!T.banKeys) T.banKeys = new Set();
    for (const k of [peerId, g.id, g.uid, g.deviceId]) { const ks = String(k || '').trim(); if (ks) T.banKeys.add(ks); }
    if (T.guestDj && T.guestDj.peerId === peerId) {
      try { tgHostEndGuestDj('guest-left', { restoreHost: true, toast: false }); } catch { /* ignore */ }
    }
    const sendKick = () => { try { if (g.conn && g.conn.open !== false) g.conn.send({ t: 'kicked', reason: '你已被房主移出房间' }); } catch { /* ignore */ } };
    sendKick();
    setTimeout(sendKick, 70);
    toast(`已将「${g.name || '听众'}」移出房间，并拦截其自动重连`, 'ok', null, 2600);
    setTimeout(() => {
      if (state.together === T && T.guests.get(peerId) === g) {
        tgRemoveGuest(peerId, { silent: true });
        tgBroadcastSoon();
      }
    }, 400);
  }
  function tgHostRefuse(conn, peerId, msg) {
    const send = () => { try { if (conn && conn.open !== false) conn.send(msg); } catch { /* ignore */ } };
    send();
    setTimeout(send, 70);
    setTimeout(() => {
      const T = state.together;
      if (T && T.guests && T.guests.get(peerId)) tgRemoveGuest(peerId, { silent: true });
      else { try { if (conn) conn.close(); } catch { /* ignore */ } }
    }, 420);
  }
  function tgEndGuestNoReconnect(reason, kickedFlag) {
    const old = state.together;
    if (old) { old.kicked = !!kickedFlag; old.intentionalClose = true; clearTimeout(old.selfDjGraceTimer); }
    togetherGuestEnd(reason || '');
    const cur = state.together;
    cur.kicked = !!kickedFlag;
    cur.intentionalClose = true;
    cur.status = reason || '';
    cur.statusType = reason ? 'err' : '';
    updateTogetherChrome();
    if (isTogetherModalOpen()) { const dlg = $('#tgDialog'); if (dlg) dlg.dataset.sig = ''; renderTogetherModal(); }
  }
  function tgRemoveGuest(peerId, opts = {}) {
    const T = state.together;
    const g = T.guests.get(peerId);
    if (!g) return;
    if (T.role === 'host' && T.guestDj && T.guestDj.peerId === peerId) {
      tgHostEndGuestDj('guest-left', { restoreHost: true, toast: true });
    }
    T.guests.delete(peerId);
    if (T.role === 'host' && tgDropVotesByVoter(g.id || peerId)) {
      try { tgBroadcastSoon(); } catch { /* ignore */ }
    }
    // v5.76：MQTT 备用线路的听众离开时，同时回收房主侧对应的 PeerConnection，避免会话与音频轨残留
    if (peerId.indexOf('mqtt-') === 0) {
      const sig = peerId.slice(5);
      if (T.mqttHostPcs && T.mqttHostPcs.has(sig)) tgHostMqttDrop(T, sig);
    }
    const call = T.calls.get(peerId) || g.call || null;
    T.calls.delete(peerId);
    try { if (g.conn) g.conn.close(); } catch { /* ignore */ }
    try { if (call) call.close(); } catch { /* ignore */ }
    tgUpdateHostConnected();
    if (T.role === 'host' && !opts.silent && g.hello) {
      const name = g.name || '听众';
      if (opts.timeout) {
        toast(`「${name}」连接超时，已移出房间`, 'info', null, 2600);
      } else if (T.settings && T.settings.autoPauseOnMemberChange && state.isPlaying) {
        try { togglePlay(); } catch { /* ignore */ }
        toast(`「${name}」离开了房间，已自动暂停`, 'info', null, 2600);
      } else {
        toast(`「${name}」离开了房间`, 'info', null, 2000);
      }
      tgBroadcastSoon();
    }
    updateTogetherChrome();
    renderTogetherModal();
  }
  function tgSendWelcome(g) {
    const T = state.together;
    const snap = tgSnapshot();
    const q = { rev: (Number(T.qRev) || 0) + 1, ...tgQueueSharePayload() };
    T.qRev = q.rev;
    T.lastQSig = tgQueueSig();
    T.lastQSigAt = Date.now();
    try {
      g.conn.send({ t: 'welcome', v: 2, host: publicProfile(), state: snap, queue: q, chat: tgSanitizeChatList(T.chat).slice(-60) });
    } catch { /* ignore */ }
  }
  function tgHostOnConn(conn) {
    const T = state.together;
    if (T.role !== 'host' || !T.room) { try { conn.close(); } catch { /* ignore */ } return; }
    const peerId = conn.peer || '';
    if (!peerId) return;
    if (T.banKeys && T.banKeys.has(peerId)) { tgHostRefuse(conn, peerId, { t: 'kicked', reason: '你已被房主移出房间' }); return; }
    if (T.settings && T.settings.roomLocked) { tgHostRefuse(conn, peerId, { t: 'room-locked' }); return; }
    const old = T.guests.get(peerId);
    if (old) tgRemoveGuest(peerId, { silent: true });
    if (T.guests.size >= TG_MAX_GUESTS) {
      conn.on('open', () => {
        try { conn.send({ t: 'busy', msg: '房间人数已满' }); } catch { /* ignore */ }
        try { conn.close(); } catch { /* ignore */ }
      });
      return;
    }
    const g = { peerId, conn, call: T.calls.get(peerId) || null, remoteStream: null, id: '', name: '', joinedAt: Date.now(), lastSeenAt: Date.now(), hello: false, lastCmdAt: 0, seenCmdIds: new Set() };
    if (g.call) {
      if (g.call._tgStream) g.remoteStream = g.call._tgStream;
      if (!g.remoteStream && g.call.peerConnection) {
        try {
          const rs = g.call.peerConnection.getRemoteStreams ? g.call.peerConnection.getRemoteStreams() : [];
          if (rs && rs[0]) g.remoteStream = rs[0];
        } catch { /* ignore */ }
      }
    }
    const mqttSess = peerId.indexOf('mqtt-') === 0 && T.mqttHostPcs ? T.mqttHostPcs.get(peerId.slice(5)) : null;
    if (mqttSess && mqttSess.remoteStream) g.remoteStream = mqttSess.remoteStream;
    T.guests.set(peerId, g);
    conn.on('open', () => {
      if (T.guests.get(peerId) !== g || state.together.role !== 'host') return;
      g.lastSeenAt = Date.now();
      if (T.passHash) { try { conn.send({ t: 'room-auth-required' }); } catch { /* ignore */ } }
      else { tgSendWelcome(g); g.welcomed = true; }
      tgStartBroadcast();
      updateTogetherChrome();
      renderTogetherModal();
    });
    conn.on('data', (msg) => {
      if (!msg || typeof msg !== 'object' || T.guests.get(peerId) !== g || state.together.role !== 'host') return;
      g.lastSeenAt = Date.now();
      if (msg.t === 'hello') {
        const f = cleanFriend(msg.from);
        const fallbackName = sanitizeProfileName(msg.from && msg.from.name) || '听众';
        const id = (f && f.id) || String((msg.from && msg.from.id) || peerId);
        const name = (f && f.name) || fallbackName;
        const uid = String((msg.from && msg.from.uid) || '').slice(0, 64);
        const devId = String((msg.from && msg.from.deviceId) || '').slice(0, 64);
        if (T.banKeys && (T.banKeys.has(peerId) || (id && T.banKeys.has(id)) || (uid && T.banKeys.has(uid)) || (devId && T.banKeys.has(devId)))) {
          tgHostRefuse(conn, peerId, { t: 'kicked', reason: '你已被房主移出该房间' });
          return;
        }
        if (T.settings && T.settings.roomLocked && !g.hello) {
          tgHostRefuse(conn, peerId, { t: 'room-locked' });
          return;
        }
        if (T.passHash && String(msg.passHash || '') !== T.passHash) {
          tgHostRefuse(conn, peerId, { t: 'room-auth-fail', reason: '房间密码不正确，请输入正确密码后重试' });
          return;
        }
        g.authOk = true;
        g.uid = uid;
        g.deviceId = devId;
        if (!g.welcomed) { tgSendWelcome(g); g.welcomed = true; }
        let duplicate = null;
        if (id) {
          for (const [pid, other] of T.guests) {
            if (pid !== peerId && other.hello && (other.id === id || (other.name === name && other.peerId === peerId))) { duplicate = pid; break; }
          }
        }
        if (duplicate) tgRemoveGuest(duplicate, { silent: true });
        g.id = id;
        g.name = name;
        g.hello = true;
        if (f) rememberTogetherFriend(f, false);
        tgUpdateHostConnected();
        const autoPaused = !!(T.settings && T.settings.autoPauseOnMemberChange && state.isPlaying);
        if (autoPaused) {
          try { togglePlay(); } catch { /* ignore */ }
          toast(`「${name}」加入了房间，已自动暂停`, 'info', null, 2400);
        } else {
          toast(`「${name}」加入了房间`, 'ok', null, 2000);
        }
        tgBroadcastSoon();
        updateTogetherChrome();
        renderTogetherModal();
      } else if (msg.t === 'ping') {
        try { g.conn.send({ t: 'pong', cid: msg.cid, now: Date.now() }); } catch { /* ignore */ }
      } else if (msg.t === 'sync-req') {
        tgSendSync(g);
      } else if (msg.t === 'bye') {
        // v5.76：听众主动退出，立即移除并停止继续向其发送音频
        tgRemoveGuest(peerId, { silent: false });
      } else if (msg.t === 'cmd') {
        tgHostCommand(msg, g);
      } else if (msg.t === 'queue-add') {
        tgHostOnQueueAdd(g, msg);
      } else if (msg.t === 'queue-move') {
        tgHostOnQueueMove(g, msg);
      } else if (msg.t === 'chat') {
        tgHostOnChat(g, msg);
      } else if (msg.t === 'vote') {
        tgHostOnVote(g, msg, peerId);
      } else if (msg.t === 'net-tier') {
        const map = { good: 160, mid: 96, weak: 48 };
        const kbps = map[msg.tier];
        if (kbps) tgHostSetGuestBitrate(g, kbps);
      } else if (msg.t === 'dj-state') {
        tgHostOnGuestDjState(g, msg);
      } else if (msg.t === 'dj-stop') {
        const rev = Number(msg.rev) || 0;
        if (rev) g.djEndedRev = Math.max(Number(g.djEndedRev) || 0, rev);
        if (T.guestDj && T.guestDj.peerId === peerId) tgHostEndGuestDj('guest-stop', { restoreHost: true, rev });
      }
    });
    conn.on('close', () => {
      if (state.together.role === 'host' && state.together.guests.get(peerId) === g) {
        tgRemoveGuest(peerId, { silent: false });
      }
    });
    conn.on('error', () => {});
  }
  async function togetherHostStart() {
    const T = state.together;
    if (T.busy || T.role) return;
    if (typeof window.Peer !== 'function' && !window.TgSignal) {
      T.status = '一起听组件未加载，请检查安装包是否完整';
      T.statusType = 'err';
      renderTogetherModal();
      return;
    }
    T.busy = true;
    T.status = '正在创建房间…';
    T.statusType = '';
    renderTogetherModal();
    try {
      await ensureIceServers().catch(() => {});
      if (!T.busy) return;
      // 独占直通下无法捕获 WebAudio 引擎输出：自动切回共享输出（保留当前歌曲与进度）
      // v5.76：记住进入房间前的独占设置，退出房间后恢复
      const prevExclusive = !!(state.settings.exclusive || state.exclusiveActive || state.exInfo);
      T.prevExclusive = prevExclusive;
      if (prevExclusive) {
        const wasPlaying = state.isPlaying;
        const at = currentPos();
        const had = !!state.current && !!state.currentStream;
        if (state.settings.exclusive) {
          state.settings = { ...state.settings, exclusive: false };
          await persistSettings({ exclusive: false }).catch(() => {});
        }
        if (state.exclusiveActive || state.exInfo) await stopExclusive();
        if (had && state.current) {
          await loadCurrent(wasPlaying, { resumeAt: at });
        }
        renderSettingsOutput();
        if (state.current) toast('一起听需要共享音频流，已暂时关闭独占直通', 'info', null, 3400);
      }
      ensureEngine();
      Engine.resume();
      // v5.76：等待音频上下文进入 running，但最多等 0.8 秒，避免声卡被独占占用时房间创建卡死
      if (Engine.ctx && Engine.ctx.state !== 'running') {
        try {
          await Promise.race([
            Engine.ctx.resume().catch(() => {}),
            new Promise((resolve) => setTimeout(resolve, 800)),
          ]);
        } catch { /* ignore */ }
      }
      const stream = Engine.captureStream(true);
      if (!stream) throw new Error('音频捕获不可用，请检查音频输出设置');
      if (Engine.ctx && Engine.ctx.state !== 'running') {
        toast('音频引擎未能启动：声卡可能被其他程序独占占用，听众可能听不到声音', 'warn', null, 4200);
      }
      const code = tgRandomCode(6);
      T.role = 'host';
      T.room = code;
      T.roomKey = TogetherCore.randomHex(24);
      T.passHash = '';
      T.banKeys = new Set();
      T.rateLimiter = new TogetherCore.RoomRateLimiter();
      T.kicked = false;
      T.intentionalClose = false;
      T.peer = null;
      T.conn = null;
      T.call = null;
      T.calls = new Map();
      T.guests = new Map();
      T.connected = false;
      T.state = null;
      T.busy = false;
      T.settings = tgDefaultSettings();
      T.members = [];
      T.queue = null;
      T.rev = 0;
      T.qRev = 0;
      T.lastQSig = '';
      T.lastQSigAt = 0;
      T.status = '';
      T.statusType = '';
      T.peerDown = false;
      T.mqttHostReady = false;
      // 房主同时监听主信令（PeerJS，兼容旧版与安卓端）与备用信令（MQTT），听众从任一通道进入都能连上
      tgHostMqttStart(T, code);
      tgHostStartPeer(T, code, 0);
      updateTogetherChrome();
      renderTogetherModal();
      renderSettingsOutput();
    } catch (err) {
      T.busy = false;
      T.status = (err && err.message) || '创建房间失败';
      T.statusType = 'err';
      // 房间未建立成功：恢复进入房间前的独占设置
      if (!T.role && T.prevExclusive) {
        T.prevExclusive = false;
        restoreTogetherExclusiveSetting();
      }
      renderTogetherModal();
      toast(T.status, 'err', null, 3200);
    }
  }
  function tgApplyQueue(q, force) {
    const T = state.together;
    if (!q || typeof q !== 'object') return;
    const rev = Number(q.rev) || 0;
    if (!force && rev && rev < (Number(T.qRev) || 0)) return;
    if (rev) T.qRev = rev;
    const songs = Array.isArray(q.songs) ? q.songs.slice(0, TG_SHARE_QUEUE_MAX).map((s) => ({ ...s, index: Number(s.index) || 0 })) : [];
    T.queue = {
      share: q.share !== false,
      index: Number(q.index),
      base: Number(q.base) || 0,
      total: Number(q.total) || songs.length,
      songs,
    };
    // 一起听 2.1：房间队列直接成为听众端的播放队列，不再在弹窗里另放一份“房间歌单”。
    // 听众自己当 DJ 时保留自己的队列，交给 DJ 同步链路处理。
    if (T.role === 'guest' && !T.selfDj && T.queue.share) {
      const nextQueue = songs.map((s) => {
        const clean = { ...s };
        delete clean.index;
        return clean;
      });
      const localIndex = Math.max(0, Math.min(Math.max(0, nextQueue.length - 1), (Number(q.index) || 0) - (Number(q.base) || 0)));
      state.queue = nextQueue;
      state.queueIndex = localIndex;
      state.autoSkip = 0;
      renderQueuePanel();
    }
  }
  /* ---------- 一起听 2.1：共享播放队列（主播放列表即房间队列） ---------- */
  function tgQueueView() {
    const T = state.together;
    if (T.role === 'host' && T.guestDj && T.queue && T.queue.share !== false && Array.isArray(T.queue.songs) && T.queue.songs.length) {
      const base = Number(T.queue.base) || 0;
      const idxAbs = Number(T.queue.index);
      return {
        songs: T.queue.songs,
        indexLocal: Math.max(0, Math.min(T.queue.songs.length - 1, idxAbs - base)),
        base,
        total: Number(T.queue.total) || T.queue.songs.length,
        mode: 'dj',
        canReorder: false,
      };
    }
    if (T.role === 'guest' && !T.selfDj) {
      const share = !T.settings || T.settings.shareQueue !== false;
      const shareOn = share && T.queue && T.queue.share !== false;
      return {
        songs: state.queue,
        indexLocal: state.queueIndex,
        base: shareOn ? (Number(T.queue.base) || 0) : 0,
        total: shareOn ? (Number(T.queue.total) || state.queue.length) : state.queue.length,
        mode: shareOn ? 'room' : 'local',
        canReorder: shareOn && T.connected && !T.hostOffline && state.queue.length > 1,
      };
    }
    if (T.role === 'guest' && T.selfDj) {
      return { songs: state.queue, indexLocal: state.queueIndex, base: 0, total: state.queue.length, mode: 'selfdj', canReorder: state.queue.length > 1 };
    }
    if (T.role === 'host') {
      return { songs: state.queue, indexLocal: state.queueIndex, base: 0, total: state.queue.length, mode: 'host', canReorder: state.queue.length > 1 };
    }
    return { songs: state.queue, indexLocal: state.queueIndex, base: 0, total: state.queue.length, mode: 'normal', canReorder: false };
  }
  function tgHostQueueChanged() {
    const T = state.together;
    renderQueuePanel();
    if (T.role === 'host') {
      if (T.guests && T.guests.size) tgSendQueueNow();
      tgBroadcastSoon();
    }
  }
  function tgHostAddQueueSong(song, opts = {}) {
    const T = state.together;
    if (T.role === 'host' && T.guestDj) return false;
    const src = opts.fromGuest ? tgSanitizeSong(song) : (song && typeof song === 'object' ? { ...song } : null);
    if (!src || !src.title) return false;
    src.uid = src.uid || `tg-${src.platform || ''}-${src.id || Date.now().toString(36)}`;
    let pos = state.queue.length;
    if (opts.next) pos = state.current ? Math.min(state.queue.length, (Number(state.queueIndex) || 0) + 1) : Math.min(1, state.queue.length);
    state.queue.splice(Math.max(0, Math.min(state.queue.length, pos)), 0, src);
    return true;
  }
  function tgHostMoveQueue(from, to) {
    const T = state.together;
    if (T.role === 'host' && T.guestDj) return false;
    const q = state.queue;
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from >= q.length) return false;
    to = Math.max(0, Math.min(q.length - 1, to));
    if (from === to) return true;
    const cur = Number(state.queueIndex) || 0;
    const [item] = q.splice(from, 1);
    q.splice(to, 0, item);
    if (from === cur) state.queueIndex = to;
    else if (from < cur && to >= cur) state.queueIndex = cur - 1;
    else if (from > cur && to <= cur) state.queueIndex = cur + 1;
    return true;
  }
  function tgHostOnQueueAdd(g, msg) {
    const T = state.together;
    if (T.role !== 'host' || !g) return;
    const id = msg && msg.id ? String(msg.id).slice(0, 60) : '';
    const reply = (payload) => { try { if (g.conn && g.conn.open) g.conn.send(Object.assign({ t: 'queue-ack', id }, payload || {})); } catch { /* ignore */ } };
    const deny = (reason) => { try { if (g.conn && g.conn.open) g.conn.send({ t: 'queue-denied', id, reason }); } catch { /* ignore */ } };
    if (T.guestDj) { deny('听众正在播放自己的歌，暂时只能由 TA 调整列表'); return; }
    if (!T.settings || T.settings.shareQueue === false) { deny('房主未开启共享播放队列'); return; }
    const song = tgSanitizeSong(msg && msg.song);
    if (!song || !song.title) { deny('歌曲信息不完整'); return; }
    const rl = T.rateLimiter || (T.rateLimiter = new TogetherCore.RoomRateLimiter());
    if (!rl.allowQueue(g.id || g.peerId, song.uid || song.id || song.title).ok) { deny('点歌过于频繁，或 30 秒内重复点了同一首歌，请稍后再试'); return; }
    if (!tgHostAddQueueSong(song, { next: !!(msg && msg.next), fromGuest: true })) { deny('无法添加到播放列表'); return; }
    reply({ kind: 'add' });
    tgHostQueueChanged();
    toast(`「${g.name || '听众'}」向一起听列表添加了《${song.title}》`, 'info', null, 2000);
  }
  function tgHostOnQueueMove(g, msg) {
    const T = state.together;
    if (T.role !== 'host' || !g) return;
    const id = msg && msg.id ? String(msg.id).slice(0, 60) : '';
    const deny = (reason) => { try { if (g.conn && g.conn.open) g.conn.send({ t: 'queue-denied', id, reason }); } catch { /* ignore */ } };
    if (T.guestDj) { deny('听众正在播放自己的歌，暂时只能由 TA 调整列表'); return; }
    if (!T.settings || T.settings.shareQueue === false) { deny('房主未开启共享播放队列'); return; }
    const from = Number(msg && msg.from);
    let to = Number(msg && msg.to);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from >= state.queue.length || to < 0) { deny('列表已变化，请重试'); return; }
    const uid = String((msg && msg.uid) || '');
    if (uid && String((state.queue[from] && state.queue[from].uid) || '') !== uid) { deny('列表已变化，请重试'); return; }
    if (!tgHostMoveQueue(from, to)) { deny('无法移动这首歌'); return; }
    try { if (g.conn && g.conn.open) g.conn.send({ t: 'queue-ack', id, kind: 'move' }); } catch { /* ignore */ }
    tgHostQueueChanged();
  }
  function tgGuestQueueAdd(song, opts = {}) {
    const T = state.together;
    if (T.role !== 'guest') return false;
    if (!T.selfDj && T.settings && T.settings.shareQueue === false) {
      toast('房主未开启共享播放队列，暂时不能添加歌曲', 'info', null, 2200);
      return false;
    }
    if (!T.connected || T.hostOffline) {
      toast('正在等待与房主重新同步，请稍候', 'info', null, 2000);
      return false;
    }
    const clean = tgSanitizeSong(song);
    if (!clean || !clean.title) return false;
    clean.uid = clean.uid || `tg-${clean.platform || ''}-${clean.id || Date.now().toString(36)}`;
    let pos = state.queue.length;
    if (opts.next) pos = state.current ? Math.min(state.queue.length, (Number(state.queueIndex) || 0) + 1) : Math.min(1, state.queue.length);
    pos = Math.max(0, Math.min(state.queue.length, pos));
    state.queue.splice(pos, 0, clean);
    renderQueuePanel();
    if (T.selfDj) {
      tgGuestDjSendState('queue');
      toast('已添加到我的播放列表', 'ok', null, 1800);
      return true;
    }
    const id = `q${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    try {
      T.conn.send({ t: 'queue-add', id, song: clean, next: !!opts.next });
    } catch {
      toast('当前线路不可用，添加请求未发出', 'err', null, 2200);
      try { if (T.conn && T.conn.open) T.conn.send({ t: 'sync-req' }); } catch { /* ignore */ }
      return false;
    }
    toast('已添加到一起听列表', 'ok', null, 1800);
    return true;
  }
  function tgGuestQueueMove(fromLocal, toLocal) {
    const T = state.together;
    if (T.role !== 'guest') return false;
    const list = state.queue;
    if (!Number.isInteger(fromLocal) || !Number.isInteger(toLocal) || fromLocal < 0 || fromLocal >= list.length) return false;
    toLocal = Math.max(0, Math.min(list.length - 1, toLocal));
    if (fromLocal === toLocal) return true;
    if (!T.selfDj && (!T.connected || T.hostOffline)) {
      toast('正在等待与房主重新同步，请稍候', 'info', null, 2000);
      return false;
    }
    if (!T.selfDj && T.settings && T.settings.shareQueue === false) {
      toast('房主未开启共享播放队列，暂时不能调整顺序', 'info', null, 2200);
      return false;
    }
    const oldIndex = Number(state.queueIndex) || 0;
    const [item] = list.splice(fromLocal, 1);
    list.splice(toLocal, 0, item);
    if (fromLocal === oldIndex) state.queueIndex = toLocal;
    else if (fromLocal < oldIndex && toLocal >= oldIndex) state.queueIndex = oldIndex - 1;
    else if (fromLocal > oldIndex && toLocal <= oldIndex) state.queueIndex = oldIndex + 1;
    renderQueuePanel();
    if (T.selfDj) {
      tgGuestDjSendState('queue');
      return true;
    }
    const base = T.queue && T.queue.share ? (Number(T.queue.base) || 0) : 0;
    const id = `m${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    try {
      T.conn.send({ t: 'queue-move', id, from: base + fromLocal, to: base + toLocal, uid: String(item.uid || '') });
    } catch {
      toast('当前线路不可用，排序将在重新同步后恢复', 'info', null, 2000);
      try { if (T.conn && T.conn.open) T.conn.send({ t: 'sync-req' }); } catch { /* ignore */ }
      return false;
    }
    return true;
  }
  function togetherAddSongToQueue(song, opts = {}) {
    const T = state.together;
    if (!song) return false;
    if (T.role === 'host') {
      if (T.guestDj) { toast('听众正在播放自己的歌，暂时不能修改列表', 'info', null, 2200); return false; }
      if (!tgHostAddQueueSong(song, opts)) return false;
      tgHostQueueChanged();
      toast('已添加到一起听列表', 'ok', null, 1800);
      return true;
    }
    if (T.role === 'guest') return tgGuestQueueAdd(song, opts);
    if (!state.queue.some((s) => s && String(s.uid) === String(song.uid))) state.queue.push(song);
    renderQueuePanel();
    return true;
  }
  function applyTogetherState(ts) {
    const T = state.together;
    if (T.role !== 'guest' || !ts || typeof ts !== 'object') return;
    const rev = Number(ts.rev) || 0;
    if (rev && rev < (Number(T.rev) || 0)) return;
    if (rev) T.rev = rev;
    const wasConnected = T.connected;
    const wasReconnect = !wasConnected && T.everConnected;
    clearTimeout(T.joinTimer);
    T.joinTimer = 0;
    clearTimeout(T.reconnectTimer);
    T.reconnectTimer = 0;
    clearTimeout(T.attemptTimeout);
    T.attemptTimeout = 0;
    T.connected = true;
    T.everConnected = true;
    if (T.selfDjGraceTimer) { clearTimeout(T.selfDjGraceTimer); T.selfDjGraceTimer = 0; }
    if (T.audio && T.audio._inEngineGraph) tgRouteGuestAudio(T.audio);
    if (!wasConnected && T.transport) T.prefTransport = T.transport;
    T.reconnecting = false;
    T.reconnectAttempt = 0;
    T.hostOffline = false;
    T.lastStateAt = Date.now();
    T.busy = false;
    // v5.94：听众控制等待房主确认期间，旧快照不能把进度/播放状态拉回去（借鉴 NeriPlayer 的 pendingMemberRequest）
    const pending = T.pendingCmd;
    if (pending) {
      if (pending.uid && ts.song && String(ts.song.uid) !== String(pending.uid)) {
        // 房主已经切到别的歌，针对上一首歌的待确认操作自动作废
        tgGuestClearPendingCmd(false);
      } else if (tgGuestPendingSatisfied(pending, ts)) {
        tgGuestClearPendingCmd(false);
      } else if (pending.cmd === 'play' || pending.cmd === 'pause') {
        ts = { ...ts, playing: pending.cmd === 'play' };
      } else if (pending.cmd === 'seek') {
        ts = { ...ts, position: pending.pos, ts: tgClockNow() };
      }
    }
    T.settings = tgSanitizeSettings(ts.settings || T.settings);
    const votesBefore = tgVotesSig();
    T.votes = tgSanitizeVotes(ts.votes || T.votes);
    if (tgVotesSig() !== votesBefore && state.queueOpen) renderQueuePanel();
    if (Array.isArray(ts.members)) T.members = ts.members.slice(0, TG_MAX_GUESTS + 1);
    if (T.selfDj) {
      if (!(ts.settings && ts.settings.allowGuestSongs)) {
        tgGuestAbortSelfDj(true);
        toast('房主已关闭「允许听众播放自己的歌」，切回房主播放', 'info', null, 2800);
      } else {
        // 自己正在当 DJ：只同步房间设置/成员/连接状态，本地播放进度和切歌由自己掌控
        T.state = ts;
        T.recvAt = Date.now();
        if (ts.host) {
          const hf2 = cleanFriend(ts.host);
          const hn2 = sanitizeProfileName(ts.host && ts.host.name);
          if (hn2) T.peerName = hn2;
          if (hf2) rememberTogetherFriend(hf2, false);
        }
        if (!wasConnected) {
          T.status = '';
          T.statusType = '';
          toast(wasReconnect ? '已重新连接房主' : '已连接房主，正在接收音乐', 'ok', null, 2000);
        }
        updateTogetherChrome();
        renderTogetherModal();
        return;
      }
    }
    const song = ts.song;
    const prevUid = state.current ? state.current.uid : '';
    const prevPlaying = state.isPlaying;
    const changed = song ? String(song.uid) !== String(prevUid) : !!state.current;
    T.state = ts;
    T.recvAt = Date.now();
    if (ts.host) {
      const hf = cleanFriend(ts.host);
      const hn = sanitizeProfileName(ts.host && ts.host.name);
      if (hn) T.peerName = hn;
      if (hf) rememberTogetherFriend(hf, false);
    }
    if (!song) {
      statsEndSession();
      if (state.current) stopPlayback();
      tgPauseGuestAudio();
      state.isPlaying = false;
      state.loading = false;
      state.duration = 0;
      state.currentTime = 0;
      updatePlayUI();
      updateProgressUI();
      updateTogetherChrome();
      renderTogetherModal();
      if (!wasConnected) {
        T.status = '';
        T.statusType = '';
        toast(wasReconnect ? '已重新连接房主' : '已连接房主，正在接收音乐', 'ok', null, 2000);
      }
      return;
    }
    if (changed) {
      const seq = ++state.loadSeq;
      const uid = song.uid || `tg-${song.platform || ''}-${song.id || ''}`;
      state.current = { ...song, uid };
      state.currentStream = { url: '', quality: '', qualityTier: '', qualityDetail: '一起听 · 来自房主的实时音频', together: true };
      state.loading = false;
      state.resumeAt = 0;
      state.duration = Number(ts.duration) || Number(song.duration) || 0;
      state.lyricLines = [];
      state.lyricSegs = [];
      state.rubyKey = '';
      state.lyricIndex = -1;
      state.recoveredFor = '';
      state.lyricView.setMessage('一起听', '歌词加载中…');
      renderCurrent();
      loadLyric(state.current, seq);
    }
    state.loading = false;
    state.isPlaying = !!ts.playing;
    state.wantPlay = !!ts.playing;
    state.duration = Number(ts.duration) || state.duration || 0;
    state.currentTime = currentPos();
    statsTick(state.currentTime, !!state.isPlaying);
    updatePlayUI();
    updateProgressUI();
    updateLyric(changed || prevPlaying !== state.isPlaying);
    updateTogetherChrome();
    tgSetGuestPlaying(!!(ts.playing && !T.hostOffline));
    if (!wasConnected) {
      T.status = '';
      T.statusType = '';
      toast(wasReconnect ? '已重新连接房主' : '已连接房主，正在接收音乐', 'ok', null, 2200);
    }
    if (changed || prevPlaying !== state.isPlaying || !wasConnected) renderTogetherModal();
    updateTogetherChrome();
  }
  function tgGuestOnData(msg, conn) {
    if (!msg || typeof msg !== 'object') return;
    const T = state.together;
    if (msg.t === 'welcome') {
      const hf = cleanFriend(msg.host);
      const hn = sanitizeProfileName(msg.host && msg.host.name);
      if (hn) T.peerName = hn;
      if (hf) rememberTogetherFriend(hf, true);
      if (msg.queue) tgApplyQueue(msg.queue, true);
      if (Array.isArray(msg.chat)) T.chat = tgSanitizeChatList(msg.chat);
      if (msg.state) applyTogetherState(msg.state);
      updateTogetherChrome();
      return;
    }
    if (msg.t === 'state') {
      applyTogetherState(msg.state);
      return;
    }
    if (msg.t === 'queue') {
      tgApplyQueue(msg.q, false);
      updateTogetherChrome();
      return;
    }
    if (msg.t === 'queue-ack') return;
    if (msg.t === 'queue-denied') {
      toast(msg.reason || '列表操作未同步，已请求最新列表', 'info', null, 2400);
      try { if (T.conn && T.conn.open) T.conn.send({ t: 'sync-req' }); } catch { /* ignore */ }
      return;
    }
    if (msg.t === 'chat-msg') {
      tgAppendChatMessage(msg.msg);
      return;
    }
    if (msg.t === 'chat-history') {
      T.chat = tgSanitizeChatList(msg.chat);
      const list = $('#tgChatList');
      if (list && isTogetherModalOpen()) {
        list.innerHTML = tgChatInnerHTML();
        list.scrollTop = list.scrollHeight;
        const cnt = $('#tgChatBlock .tg-count');
        if (cnt) cnt.textContent = T.chat.length ? `${T.chat.length} 条` : '说句话吧';
      }
      return;
    }
    if (msg.t === 'pong') {
      tgApplyClockSample(msg.cid, msg.now);
      return;
    }
    if (msg.t === 'cmd-ack') {
      const p = T.pendingCmd;
      if (p && msg.id && String(msg.id) === p.id) tgGuestClearPendingCmd(false);
      return;
    }
    if (msg.t === 'denied') {
      const p = T.pendingCmd;
      if (p && (!msg.id || String(msg.id) === p.id)) {
        tgGuestClearPendingCmd(false);
        try { if (T.conn && T.conn.open) T.conn.send({ t: 'sync-req' }); } catch { /* ignore */ }
      }
      toast(msg.reason || '房主未允许该操作', 'info', null, 2200);
      return;
    }
    if (msg.t === 'kicked') {
      tgEndGuestNoReconnect((msg && msg.reason) || '你已被房主移出房间', true);
      return;
    }
    if (msg.t === 'room-locked') {
      tgEndGuestNoReconnect('房间已开启锁定，暂不接受新成员加入', false);
      return;
    }
    if (msg.t === 'room-auth-fail') {
      tgEndGuestNoReconnect((msg && msg.reason) || '房间密码不正确，请重新输入密码后再加入', false);
      return;
    }
    if (msg.t === 'room-auth-required') {
      T.status = '正在验证房间密码…';
      return;
    }
    if (msg.t === 'chat-rate-limited') {
      toast('发言太快了，请稍等几秒再发送', 'info', null, 2000);
      return;
    }
    if (msg.t === 'bye') {
      togetherGuestEnd('房主已关闭一起听房间');
      return;
    }
    if (msg.t === 'busy') {
      togetherGuestEnd((msg && msg.msg) || '房间人数已满');
      return;
    }
    if (msg.t === 'host-empty') {
      toast('房主还没有开始播放歌曲，稍等片刻', 'info', null, 2400);
      return;
    }
    if (msg.t === 'dj-cmd') {
      if (T.role !== 'guest' || !T.selfDj) return;
      const cmd = msg.cmd;
      if (cmd === 'toggle') togglePlay();
      else if (cmd === 'play') { if (!state.isPlaying && state.current) togglePlay(); }
      else if (cmd === 'pause') { if (state.isPlaying) togglePlay(); }
      else if (cmd === 'seek') seekTo(Number(msg.pos) || 0);
      else if (cmd === 'next') nextTrack();
      else if (cmd === 'prev') prevTrack();
      else if (cmd === 'restart') restartCurrent();
      else if (cmd === 'playAt') {
        const idx = Number(msg.index);
        if (Number.isInteger(idx) && idx >= 0 && idx < state.queue.length) {
          if (idx === state.queueIndex) {
            if (!state.isPlaying) togglePlay();
          } else {
            state.queueIndex = idx;
            state.autoSkip = 0;
            loadCurrent(true, { fromGuestDj: true });
          }
        }
      } else return;
      setTimeout(() => { if (state.together.role === 'guest' && state.together.selfDj) tgGuestDjSendState('cmd'); }, 90);
      return;
    }
    if (msg.t === 'dj-stop') {
      if (T.role === 'guest' && T.selfDj) {
        const wasReplaced = msg.reason === 'replaced';
        tgGuestAbortSelfDj(true);
        toast(wasReplaced ? '房主让另一位听众播放了歌曲' : '房主已切回房主播放', 'info', null, 2400);
      }
      return;
    }
    if (msg.t === 'dj-denied') {
      if (T.role === 'guest' && T.selfDj) tgGuestAbortSelfDj(true);
      toast(msg.reason || '房主还没有开启「允许听众播放自己的歌」', 'info', null, 2800);
    }
  }
  function togetherGuestEnd(reason) {
    const T = state.together;
    if (T.role !== 'guest') return;
    const prevExclusive = !!T.prevExclusive;
    tgDetachRoomAudioFromEngine();
    tgResetState(false);
    state.together.status = reason || '';
    state.together.statusType = reason ? 'err' : '';
    updateTogetherChrome();
    stopPlayback();
    if (prevExclusive) restoreTogetherExclusiveSetting();
    if (reason) toast(reason, 'warn', null, 3600);
    const layer = $('#togetherLayer');
    if (layer && layer.classList.contains('open')) renderTogetherModal();
  }
  function tgRetryLater(reason) {
    const T = state.together;
    if (T.role !== 'guest' || T.kicked || T.intentionalClose) return;
    tgGuestClearPendingCmd(false);
    clearTimeout(T.joinTimer);
    T.joinTimer = 0;
    clearTimeout(T.reconnectTimer);
    clearInterval(T.pingTimer);
    T.pingTimer = 0;
    if (T.selfDj) {
      clearTimeout(T.selfDjGraceTimer);
      const graceGen = T.gen;
      T.selfDjGraceTimer = setTimeout(() => {
        const cur = state.together;
        if (cur && cur.role === 'guest' && cur.selfDj && !cur.connected && cur.gen === graceGen) {
          tgGuestAbortSelfDj(true);
          toast('15 秒内未能恢复连接，已停止听众 DJ 播放', 'info', null, 2800);
        }
      }, 15000);
      toast('与房主连接中断，正在重连（你的听众 DJ 播放保留 15 秒）…', 'info', null, 2600);
    }
    T.connected = false;
    T.reconnecting = true;
    T.hostOffline = false;
    tgCloseGuestLink(false);
    tgPauseGuestAudio();
    const attempt = Number(T.reconnectAttempt) || 0;
    if (attempt >= TG_RECONNECT_MAX) {
      togetherGuestEnd('与房主的连接已断开，房主可能已离线');
      return;
    }
    // v5.94：借鉴 NeriPlayer 的重连抖动，避免同房间多名听众在同一毫秒撞回公共信令
    const baseDelay = attempt === 0 ? 600 : Math.min(6000, 700 * Math.pow(2, Math.min(attempt - 1, 3)));
    const delay = Math.max(250, Math.round(baseDelay * (0.8 + Math.random() * 0.4)));
    T.reconnectAttempt = attempt + 1;
    T.status = reason || `正在重新连接房主（第 ${T.reconnectAttempt} 次）…`;
    T.statusType = '';
    const seq = T.gen;
    T.reconnectTimer = setTimeout(() => {
      if (state.together.role !== 'guest' || state.together.gen !== seq) return;
      tgGuestStartAttempt(seq, true);
    }, delay);
    updateTogetherChrome();
    renderTogetherModal();
  }
  function tgGuestDrop(reason) {
    const T = state.together;
    if (T.role !== 'guest' || !T.gen || T.kicked || T.intentionalClose) return;
    if (T.reconnecting) return;
    T.reconnecting = true;
    T.connected = false;
    T.hostOffline = false;
    T.reconnectAttempt = 0;
    clearTimeout(T.joinTimer);
    T.joinTimer = 0;
    clearInterval(T.pingTimer);
    T.pingTimer = 0;
    tgCloseGuestLink(false);
    tgPauseGuestAudio();
    tgRetryLater(reason || '与房主的连接已断开，正在重新连接…');
  }
  /* v5.75：听众连接编排 —— 主信令（PeerJS）与备用信令（MQTT）依次尝试，任一通道建立即生效；
     上次成功用的是哪条通道，重连时优先复用。 */
  function tgGuestStartAttempt(seq, isReconnect) {
    const T = state.together;
    if (T.role !== 'guest' || T.gen !== seq) return;
    clearTimeout(T.attemptTimeout);
    T.attemptTimeout = 0;
    const attempt = (Number(T.attempt) || 0) + 1;
    T.attempt = attempt;
    T.transport = '';
    T.connected = false;
    if (!isReconnect) T.reconnecting = false;
    T.status = isReconnect ? (T.status || '正在重新连接房主…') : '正在连接房主…';
    T.statusType = '';
    const isCur = () => state.together === T && T.role === 'guest' && T.gen === seq && T.attempt === attempt;
    let order = T.prefTransport === 'mqtt' ? ['mqtt', 'peerjs'] : ['peerjs', 'mqtt'];
    order = order.filter((k) => (k === 'peerjs' ? typeof window.Peer === 'function' : !!window.TgSignal));
    let idx = 0, finished = false, cleanup = null, lastFail = '';
    const finishFail = (msg) => {
      if (finished || !isCur() || T.kicked || T.intentionalClose) return;
      finished = true;
      clearTimeout(T.attemptTimeout);
      T.attemptTimeout = 0;
      if (cleanup) { try { cleanup(); } catch { /* ignore */ } cleanup = null; }
      if (T.conn) T.conn = null;
      T.statusType = '';
      if (T.everConnected) tgRetryLater(msg);
      else togetherGuestEnd(msg || '连接失败，请确认房间码正确后重试');
    };
    const tryNext = (prevMsg) => {
      if (finished || !isCur() || T.connected) return;
      if (cleanup) { try { cleanup(); } catch { /* ignore */ } cleanup = null; }
      if (prevMsg) lastFail = prevMsg;
      if (idx >= order.length) {
        finishFail(lastFail || (T.everConnected
          ? '重新连接超时，正在重试…'
          : '连接超时：没有找到房主，请确认房间码正确，且双方都已打开 Fairy Music'));
        return;
      }
      const kind = order[idx++];
      if (idx > 1) {
        T.status = kind === 'mqtt' ? '主通道未通，正在切换备用线路…' : '备用线路未通，正在切换主通道…';
        T.statusType = '';
        updateTogetherChrome();
        renderTogetherModal();
      }
      const onTransportFail = (msg) => {
        if (finished || !isCur()) return;
        cleanup = null;
        tryNext(msg || lastFail);
      };
      try {
        cleanup = kind === 'peerjs'
          ? tgGuestTryPeer(seq, attempt, isReconnect, onTransportFail)
          : tgGuestTryMqtt(seq, attempt, isReconnect, onTransportFail);
      } catch (err) {
        onTransportFail(`连接失败：${(err && err.message) || '未知错误'}`);
      }
    };
    const totalMs = T.everConnected ? 20000 : 42000;
    T.attemptTimeout = setTimeout(() => {
      if (finished || !isCur() || T.connected) return;
      finishFail(lastFail || (T.everConnected
        ? '重新连接超时，正在重试…'
        : '连接超时：没有找到房主，请确认房间码正确，且双方都已打开 Fairy Music'));
    }, totalMs);
    tryNext();
    updateTogetherChrome();
    renderTogetherModal();
  }
  function tgGuestHelloPayload(T) {
    const idm = typeof identityMgr !== 'undefined' && identityMgr && identityMgr.identity ? identityMgr.identity : null;
    return {
      t: 'hello',
      from: {
        id: T.selfId || (publicProfile().id || 'guest-local'),
        name: T.selfName || publicProfile().name || '听众',
        uid: idm ? String(idm.identityId || '') : '',
        deviceId: idm ? String(idm.deviceId || '') : '',
      },
      passHash: T.roomPassHash || '',
    };
  }
  function tgGuestTryPeer(seq, attempt, isReconnect, onFail) {
    const T = state.together;
    if (!iceTurnState.servers.length) ensureIceServers().catch(() => {});
    const hostId = `fairylisten-v1-${T.room}`;
    T.hostId = hostId;
    T.transport = 'peerjs';
    tgUpdateLinkRow();
    let peer = null, conn = null, call = null, deadline = 0, settled = false, done = false;
    const isCur = () => state.together === T && T.role === 'guest' && T.gen === seq && T.attempt === attempt;
    const cleanup = () => {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      deadline = 0;
      if (T.peer === peer) T.peer = null;
      if (T.conn === conn) T.conn = null;
      if (T.call === call) T.call = null;
      if (conn) { try { conn.close(); } catch { /* ignore */ } }
      if (call) { try { call.close(); } catch { /* ignore */ } }
      if (peer) { try { peer.destroy(); } catch { /* ignore */ } }
      conn = null; call = null; peer = null;
    };
    const markSettled = () => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      deadline = 0;
      if (peer) { try { peer.destroy(); } catch { /* ignore */ } }
      if (T.peer === peer) T.peer = null;
      if (T.call === call) T.call = null;
      conn = null; call = null; peer = null;
    };
    const fail = (msg) => {
      if (settled || !isCur() || T.connected) return;
      settled = true;
      cleanup();
      onFail(msg);
    };
    try { peer = new window.Peer(undefined, iceOptions()); } catch (err) {
      const t = setTimeout(() => onFail(`无法创建连接：${(err && err.message) || '未知错误'}`), 0);
      return () => clearTimeout(t);
    }
    T.peer = peer;
    T.conn = null;
    T.call = null;
    deadline = setTimeout(() => {
      if (T.connected) return;
      fail(isReconnect ? '直连线路超时，正在切换备用线路…' : '直连线路未通，正在切换备用线路…');
    }, 4800);
    peer.on('open', () => {
      if (!isCur() || settled || done || T.peer !== peer) return;
      try {
        const attachControl = (c, isRecovery) => {
          conn = c;
          T.conn = c;
          c.on('open', () => {
            if (!isCur() || done || T.conn !== c || T.kicked || T.intentionalClose) return;
            // v5.93：数据通道已打开后不再让 6.5 秒切换计时器误判线路超时
            clearTimeout(deadline);
            deadline = 0;
            T._ctrlEpoch = (Number(T._ctrlEpoch) || 0) + 1;
            T.ctrlRecovering = false;
            try { c.send(tgGuestHelloPayload(T)); } catch { /* ignore */ }
            if (isRecovery) {
              T.status = '';
              tgStartGuestPing(seq, T.linkGen);
            } else {
              T.status = isReconnect && T.everConnected ? '已连接信令，正在恢复同步…' : '已连接信令，等待房主同步…';
              tgStartGuestPing(seq, T.linkGen);
            }
            updateTogetherChrome();
            renderTogetherModal();
          });
          c.on('data', (msg) => {
            if (!isCur() || done || T.conn !== c) return;
            tgGuestOnData(msg, c);
          });
          c.on('close', () => {
            if (!isCur() || done || T.conn !== c || T.kicked || T.intentionalClose) return;
            T.conn = null;
            if (T.connected) {
              markSettled();
              const pc = T.call && T.call.peerConnection;
              const ice = pc && (pc.iceConnectionState || pc.connectionState);
              if ((ice === 'connected' || ice === 'completed') && !T.hostOffline) {
                startCtrlRecovery();
              } else tgGuestDrop('与房主的连接已断开，正在重新连接…');
            } else fail('直连线路中断，正在切换备用线路…');
          });
          c.on('error', () => {});
        };
        const startCtrlRecovery = () => {
          if (T.ctrlRecovering) return;
          T.ctrlRecovering = true;
          T._ctrlEpoch = (Number(T._ctrlEpoch) || 0) + 1;
          const myEpoch = T._ctrlEpoch;
          const linkGen = T.linkGen;
          T.status = '控制信道短暂波动，音乐保持播放并恢复信令…';
          T.statusType = '';
          updateTogetherChrome();
          renderTogetherModal();
          const tryAgain = (step) => {
            if (!isCur() || T._ctrlEpoch !== myEpoch || T.linkGen !== linkGen || T.kicked || T.intentionalClose || !T.ctrlRecovering) return;
            const pc = T.call && T.call.peerConnection;
            const ice = pc && (pc.iceConnectionState || pc.connectionState);
            if (!T.call || (ice !== 'connected' && ice !== 'completed') || step >= 4) {
              T.ctrlRecovering = false;
              tgGuestDrop('与房主的连接已断开，正在重新连接…');
              return;
            }
            try {
              if (T.peer && T.peer.open && !T.peer.destroyed) attachControl(T.peer.connect(hostId, { reliable: true }), true);
            } catch { /* ignore */ }
            setTimeout(() => tryAgain(step + 1), [900, 1800, 3000, 4000][step] || 4000);
          };
          setTimeout(() => tryAgain(0), 500);
        };
        attachControl(peer.connect(hostId, { reliable: true }), false);
        const stream = tgEnsureGuestOutStream();
        if (stream) {
          call = peer.call(hostId, stream, { sdpTransform: tgLowLatencySdp });
          T.call = call;
          if (call) {
            tgBindCall(call);
            call.on('stream', (remote) => {
              if (!isCur() || done) return;
              try {
                const a = T.audio;
                if (!a) return;
                a.srcObject = remote;
                tgRouteGuestAudio(a);
                if (T.connected && T.state && T.state.playing && !T.hostOffline) tgSetGuestPlaying(true);
              } catch { /* ignore */ }
            });
            call.on('error', () => {});
            call.on('close', () => { if (T.call === call) T.call = null; });
          }
        }
      } catch (err) {
        fail(`无法连接房主：${(err && err.message) || '未知错误'}`);
      }
    });
    peer.on('error', (err) => {
      if (!isCur() || settled || done || T.peer !== peer) return;
      const type = err && err.type;
      // 会话已经建立时，主信令掉线不影响现有 WebRTC 连接
      if (T.connected && T.conn && T.conn.open) return;
      const msg = type === 'peer-unavailable'
        ? '找不到这个房间：房间码不对，或房主已关闭房间'
        : type === 'network'
          ? '主信令服务器连接失败，正在切换备用线路…'
          : `主通道连接出错：${type || '未知错误'}，正在切换备用线路…`;
      fail(msg);
    });
    peer.on('disconnected', () => {
      if (!isCur() || done) return;
      // 已建立 WebRTC 连接时，PeerJS 信令掉线不影响当前播放；尝试恢复信令即可
      try { peer.reconnect(); } catch { /* ignore */ }
    });
    return cleanup;
  }
  function tgGuestTryMqtt(seq, attempt, isReconnect, onFail) {
    const T = state.together;
    if (!window.TgSignal) {
      const t = setTimeout(() => onFail('备用信令组件不可用'), 0);
      return () => clearTimeout(t);
    }
    if (!iceTurnState.servers.length) ensureIceServers().catch(() => {});
    T.transport = 'mqtt';
    T.peer = null;
    T.call = null;
    tgUpdateLinkRow();
    let bus = null, pc = null, conn = null, deadline = 0, settled = false, done = false, remoteSet = false;
    let offerSdp = '', offerTimer = 0, answerGot = false;
    const pendingIce = [];
    const sentCands = [];
    const sig = 'G' + tgRandomCode(8);
    const isCur = () => state.together === T && T.role === 'guest' && T.gen === seq && T.attempt === attempt;
    const pub = (obj) => { try { if (bus) bus.publish(obj); } catch { /* ignore */ } };
    const sendOffer = () => {
      if (settled || done || answerGot || !offerSdp || !bus) return;
      pub({ v: 1, room: T.room, from: 'g:' + sig, to: 'h', kind: 'offer', sdp: offerSdp });
      for (const c of sentCands) pub({ v: 1, room: T.room, from: 'g:' + sig, to: 'h', kind: 'ice', candidate: c });
    };
    const cleanup = () => {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      deadline = 0;
      clearInterval(offerTimer);
      offerTimer = 0;
      if (T.mqttBus === bus) T.mqttBus = null;
      if (T.mqttPc === pc) T.mqttPc = null;
      if (T.mqttGuestSig === sig) T.mqttGuestSig = '';
      if (T.conn === conn) T.conn = null;
      if (conn) { try { conn.close(); } catch { /* ignore */ } }
      if (pc) {
        try { pc.onicecandidate = null; pc.ontrack = null; pc.onconnectionstatechange = null; pc.close(); } catch { /* ignore */ }
      }
      if (bus) { try { bus.close(); } catch { /* ignore */ } }
      conn = null; pc = null; bus = null;
    };
    const markSettled = () => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      deadline = 0;
      clearInterval(offerTimer);
      offerTimer = 0;
    };
    const fail = (msg) => {
      if (settled || !isCur() || T.connected) return;
      settled = true;
      cleanup();
      onFail(msg);
    };
    T.mqttGuestSig = sig;
    deadline = setTimeout(() => {
      if (T.connected) return;
      fail(isReconnect ? '备用线路超时，正在重试…' : '备用线路未通，请确认网络后重试');
    }, 20000);
    bus = tgOpenRoomSignal(T.room, {
      onReady: () => {
        // 首条 Broker 就绪时也立即补发一次 offer / ICE，不完全依赖连接前的排队
        if (settled || done || answerGot || !bus || !bus.ready) return;
        try { sendOffer(); } catch { /* ignore */ }
      },
      onUnavailable: () => {
        // Broker 握手偏慢时继续在后台重试，由上面的总超时兜底
        if (settled || done || T.connected || !isCur()) return;
        T.status = '备用信令连接较慢，仍在重试…';
        updateTogetherChrome();
        renderTogetherModal();
      },
      onUp: () => {
        // 新一条 Broker 线路就绪时立即补发一次 offer / ICE，让房主在各条线路上都能看到
        if (settled || done || answerGot || !bus || !bus.ready) return;
        try { sendOffer(); } catch { /* ignore */ }
      },
      onMessage: (msg) => {
        if (!isCur() || done) return;
        if (!msg || msg.v !== 1 || msg.from !== 'h' || msg.to !== 'g:' + sig) return;
        // v5.93：房主关闭房间时通过备用信令直接通知，不再让听众空等重连
        if (msg.kind === 'bye') {
          if (settled) return;
          settled = true;
          cleanup();
          togetherGuestEnd('房主已关闭一起听房间');
          return;
        }
        if (msg.kind === 'busy') {
          if (settled) return;
          settled = true;
          cleanup();
          togetherGuestEnd((msg && msg.msg) || '房间人数已满');
          return;
        }
        if (msg.kind === 'room-locked') {
          if (settled) return;
          settled = true;
          cleanup();
          tgEndGuestNoReconnect('房间已开启锁定，暂不接受新成员加入', false);
          return;
        }
        if (!pc) return;
        (async () => {
          try {
            if (msg.kind === 'answer') {
              if (!pc || pc.signalingState !== 'have-local-offer') return;
              await pc.setRemoteDescription({ type: 'answer', sdp: String(msg.sdp || '') });
              remoteSet = true;
              answerGot = true;
              clearInterval(offerTimer);
              offerTimer = 0;
              for (const c of pendingIce.splice(0)) { try { await pc.addIceCandidate(c); } catch { /* ignore */ } }
            } else if (msg.kind === 'ice') {
              if (!msg.candidate) return;
              if (!remoteSet) { if (pendingIce.length < 80) pendingIce.push(msg.candidate); return; }
              try { await pc.addIceCandidate(msg.candidate); } catch { /* ignore */ }
            }
          } catch { /* ignore */ }
        })();
      },
    }, T.roomKey ? { topic: TogetherCore.secureRoomTopic(T.room, T.roomKey), cryptoKey: T.roomKey, allowPlain: false } : undefined);
    T.mqttBus = bus;
    conn = tgConnShim('host');
    T.conn = conn;
    try { pc = new RTCPeerConnection(iceOptions().config); } catch (err) {
      fail('备用线路初始化失败，正在重试…');
      return cleanup;
    }
    T.mqttPc = pc;
    // v5.93：备用线路也启用低延迟抖动缓冲与音乐码率调优
    try { tgTunePeerConnection(pc); } catch { /* ignore */ }
    const dc = pc.createDataChannel('tg', { ordered: true });
    conn._bind(dc);
    conn.on('open', () => {
      if (!isCur() || done || T.conn !== conn) return;
      clearTimeout(deadline);
      deadline = 0;
      try { conn.send(tgGuestHelloPayload(T)); } catch { /* ignore */ }
      T.status = isReconnect && T.everConnected ? '已连接备用线路，正在恢复同步…' : '已连接备用线路，等待房主同步…';
      updateTogetherChrome();
      renderTogetherModal();
      tgStartGuestPing(seq, T.linkGen);
    });
    conn.on('data', (msg) => {
      if (!isCur() || done || T.conn !== conn) return;
      tgGuestOnData(msg, conn);
    });
    conn.on('close', () => {
      if (!isCur() || done || T.conn !== conn || T.kicked || T.intentionalClose) return;
      T.conn = null;
      if (T.connected) { markSettled(); tgGuestDrop('与房主的连接已断开，正在重新连接…'); }
      else fail('备用线路中断，正在重试…');
    });
    const sstream = tgEnsureGuestOutStream();
    const strack = sstream && sstream.getAudioTracks()[0];
    if (strack) { try { pc.addTrack(strack, sstream); } catch { /* ignore */ } }
    pc.onicecandidate = (e) => {
      if (!isCur() || done || !e.candidate || !bus) return;
      const c = e.candidate.toJSON ? e.candidate.toJSON() : { candidate: e.candidate.candidate };
      if (c && sentCands.length < 48) sentCands.push(c);
      pub({ v: 1, room: T.room, from: 'g:' + sig, to: 'h', kind: 'ice', candidate: c });
    };
    pc.ontrack = (ev) => {
      if (!isCur() || done) return;
      try {
        const remote = (ev.streams && ev.streams[0]) ? ev.streams[0] : new MediaStream([ev.track]);
        const a = T.audio;
        if (!a) return;
        a.srcObject = remote;
        tgRouteGuestAudio(a);
        if (T.connected && T.state && T.state.playing && !T.hostOffline) tgSetGuestPlaying(true);
      } catch { /* ignore */ }
    };
    pc.onconnectionstatechange = () => {
      if (!isCur() || done || !pc) return;
      const st = pc.connectionState;
      if (st === 'failed' || st === 'closed') {
        if (T.connected) { markSettled(); tgGuestDrop('与房主的连接已断开，正在重新连接…'); }
        else fail('备用线路连接失败，正在重试…');
      }
    };
    (async () => {
      try {
        const offer = await pc.createOffer();
        // v5.93：备用线路 offer 同样套用低延迟 SDP，避免回落到备用线路后延迟明显变差
        await pc.setLocalDescription({ type: 'offer', sdp: tgLowLatencySdp(offer.sdp) });
        if (!isCur() || done || !pc || !bus) return;
        offerSdp = pc.localDescription.sdp;
        sendOffer();
        // 信令走公共 Broker（QoS0），offer / ICE 可能偶发丢失：未收到 answer 前每 2.6 秒重发一次
        clearInterval(offerTimer);
        offerTimer = setInterval(sendOffer, 2600);
      } catch {
        fail('备用线路协商失败，正在重试…');
      }
    })();
    return cleanup;
  }
  async function togetherGuestJoin(rawCode, opts) {
    const T = state.together;
    opts = opts || {};
    if (T.busy || T.role) return;
    if (typeof window.Peer !== 'function' && !window.TgSignal) {
      T.status = '一起听组件未加载，请检查安装包是否完整';
      T.statusType = 'err';
      renderTogetherModal();
      return;
    }
    const inv = TogetherCore.parseTogetherInvite(rawCode);
    const code = inv.room;
    if (code.length !== 6) {
      T.status = '请输入 6 位房间码，或粘贴包含房间号的邀请链接';
      T.statusType = 'err';
      renderTogetherModal();
      return;
    }
    const passInputEl = $('#tgJoinPass');
    const pwdRaw = opts.password != null ? String(opts.password) : (passInputEl ? String(passInputEl.value || '') : '');
    const roomKeyVal = opts.roomKey != null ? String(opts.roomKey || '') : (inv.key || '');
    T.joinPassword = pwdRaw;
    T.busy = true;
    T.status = '正在连接房主…';
    T.statusType = '';
    renderTogetherModal();
    try {
      await ensureIceServers(true).catch(() => {});
      if (!T.busy) return;
      // 停止本机播放，避免两路声音叠加；一起听统一使用共享输出
      // v5.76：记住进入房间前的独占设置，退出房间后恢复
      const prevExclusive = !!(state.settings.exclusive || state.exclusiveActive || state.exInfo);
      T.prevExclusive = prevExclusive;
      if (state.settings.exclusive) {
        state.settings = { ...state.settings, exclusive: false };
        await persistSettings({ exclusive: false }).catch(() => {});
        renderSettingsOutput();
      }
      stopPlayback();
      await stopExclusive();
      if (!T.audio) {
        const el = new Audio();
        el.autoplay = true;
        el.playsInline = true;
        el.preload = 'auto';
        el.setAttribute('playsinline', '');
        T.audio = el;
      }
      T.audio.volume = effectiveVolume();
      try { T.audio.pause(); T.audio.srcObject = null; } catch { /* ignore */ }
      await applyTogetherGuestSink(false);
      const seq = (Number(T.gen) || 0) + 1;
      const me = publicProfile();
      T.gen = seq;
      T.role = 'guest';
      T.room = code;
      T.roomKey = roomKeyVal;
      T.roomPassHash = pwdRaw && TogetherCore.isValidRoomPassword(pwdRaw) ? TogetherCore.hashRoomPassword(code, pwdRaw) : '';
      T.kicked = false;
      T.intentionalClose = false;
      T.clockEst = TogetherCore.createClockEstimator(8);
      T.playoutLagSec = 0;
      T.linkKind = '';
      T.netTier = 'good';
      T.peer = null;
      T.conn = null;
      T.call = null;
      T.state = null;
      T.recvAt = 0;
      T.connected = false;
      T.everConnected = false;
      T.reconnecting = false;
      T.reconnectAttempt = 0;
      T.hostOffline = false;
      T.clockSynced = false;
      T.clockOffset = 0;
      T.rtt = 0;
      T.lastStateAt = 0;
      T.rev = 0;
      T.qRev = 0;
      T.queue = null;
      T.members = [];
      T.settings = tgDefaultSettings();
      T.selfId = me.id || 'guest-local';
      T.selfName = me.name || '听众';
      T.peerName = '';
      T.prefTransport = '';
      T.transport = '';
      T.busy = false;
      state.togetherInvite = null;
      T.status = '正在连接房主…';
      T.statusType = '';
      tgStartGuestTick();
      tgStartGuestWatchdog(seq);
      tgGuestStartAttempt(seq, false);
      renderSettingsOutput();
    } catch (err) {
      T.busy = false;
      const cur = state.together;
      if (cur.role === 'guest') togetherGuestEnd((err && err.message) || '加入房间失败');
      else {
        if (cur.prevExclusive) {
          cur.prevExclusive = false;
          restoreTogetherExclusiveSetting();
        }
        cur.status = (err && err.message) || '加入房间失败';
        cur.statusType = 'err';
        renderTogetherModal();
      }
    }
  }

  /* ================================================================== v5.51：封面查看 / 下载 */
  function coverViewerOpen() {
    const s = state.current;
    if (!s) return;
    const cover = U.coverSrc(s);
    if (!cover || cover === U.PLACEHOLDER) {
      toast('当前歌曲没有可查看的封面', 'info', null, 2000);
      return;
    }
    const layer = $('#coverLayer');
    const img = $('#cvImg');
    if (!layer || !img) return;
    img.src = cover;
    $('#cvTitle').textContent = s.title || '—';
    const sub = [s.artist || '', s.album && s.album !== '哔哩哔哩视频' ? s.album : ''].filter(Boolean).join(' · ');
    $('#cvArtist').textContent = sub || '—';
    const save = $('#cvSave');
    if (save) {
      const canSave = /^https?:\/\//i.test(String(s.cover || ''));
      save.disabled = !canSave;
      save.title = canSave ? '下载封面到本地' : '这首歌的封面不是在线图片，无法另行下载';
      save.innerHTML = `${icon('download')}<span>下载封面</span>`;
    }
    layer.classList.add('open');
    layer.setAttribute('aria-hidden', 'false');
    state.coverViewer.open = true;
  }
  function coverViewerClose() {
    const layer = $('#coverLayer');
    if (!layer) return;
    layer.classList.remove('open');
    layer.setAttribute('aria-hidden', 'true');
    state.coverViewer.open = false;
  }
  async function coverViewerSave() {
    const s = state.current;
    const btn = $('#cvSave');
    if (!s || !btn) return;
    if (!/^https?:\/\//i.test(String(s.cover || ''))) {
      toast('这首歌的封面是在线图片以外的来源，无法下载', 'info', null, 2200);
      return;
    }
    if (btn.disabled) return;
    const restore = () => { btn.innerHTML = `${icon('download')}<span>下载封面</span>`; };
    btn.disabled = true;
    btn.innerHTML = `${icon('loader', 'spin')}<span>正在保存…</span>`;
    try {
      const r = await api.saveCover({ url: s.cover, platform: s.platform || '', title: s.title || '歌曲封面', artist: s.artist || '' });
      if (r && r.ok) {
        if (r.canceled) toast('已取消保存封面', 'info', null, 1600);
        else {
          toast('封面已保存', 'ok', { text: '打开所在文件夹', fn: () => api.downloads.openFolder(r.path) }, 3600);
        }
      } else {
        throw new Error((r && r.error && r.error.message) || '封面保存失败');
      }
    } catch (err) {
      toast((err && err.message) || '封面保存失败', 'err', null, 3000);
    } finally {
      btn.disabled = false;
      restore();
    }
  }

  /* ================================================================== v5.51：多设备加密登录（配对码） */
  function b64u8(u8) {
    let s = '';
    for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
    return btoa(s);
  }
  function u8b64(str) {
    const bin = atob(String(str || ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  async function pairDeriveKey(code, salt) {
    const enc = new TextEncoder();
    const km = await crypto.subtle.importKey('raw', enc.encode(`fairypair-v1:${code}`), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: 120000, hash: 'SHA-256' },
      km,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }
  function pairReset(keepStatus) {
    const P = state.pairing;
    clearTimeout(P.timer);
    clearInterval(P.tick);
    try { if (P.conn) P.conn.close(); } catch { /* ignore */ }
    try { if (P.peer) P.peer.destroy(); } catch { /* ignore */ }
    const platform = P.platform || '';
    state.pairing = {
      role: '', code: '', peer: null, conn: null, timer: 0, tick: 0,
      status: keepStatus ? P.status : '', statusType: keepStatus ? P.statusType : '',
      type: '', platform, busy: false,
    };
  }
  function pairFail(msg) {
    pairReset(false);
    state.pairing.status = msg;
    state.pairing.statusType = 'err';
    if (state.acctMode === 'share' || state.acctMode === 'recv') renderAccountModal();
  }
  async function pairSendStart() {
    const platform = state.acctPlatform;
    const P = state.pairing;
    if (P.busy || P.role) return;
    if (typeof window.Peer !== 'function') {
      pairFail('配对组件未加载，请检查安装包是否完整');
      return;
    }
    P.platform = platform;
    P.busy = true;
    P.status = '正在读取本机登录凭证…';
    P.statusType = '';
    renderAccountModal();
    let cred = null;
    try {
      const r = await api.accounts.exportCredential(platform);
      if (!r || !r.ok) throw new Error((r && r.error && r.error.message) || '无法读取本机凭证');
      if (!r.cookie) throw new Error('该平台没有可导出的登录凭证');
      cred = { platform: r.platform || platform, cookie: r.cookie };
    } catch (err) {
      state.pairing.busy = false;
      state.pairing.status = (err && err.message) || '无法读取本机凭证';
      state.pairing.statusType = 'err';
      if (state.acctPlatform === platform && state.acctMode === 'share') renderAccountModal();
      return;
    }
    if (state.acctPlatform !== platform || state.acctMode !== 'share') {
      state.pairing.busy = false;
      cred.cookie = '';
      return;
    }
    await ensureIceServers().catch(() => {});
    if (state.acctPlatform !== platform || state.acctMode !== 'share' || !P.busy) {
      P.busy = false;
      cred.cookie = '';
      return;
    }
    const C = state.pairing;
    const code = tgRandomCode(6);
    const peer = new window.Peer(`fairypair-v1-${code}`, iceOptions());
    C.role = 'send';
    C.code = code;
    C.peer = peer;
    C.conn = null;
    C.busy = false;
    C.status = '正在建立加密通道…';
    C.statusType = '';
    C.startedAt = Date.now();
    if (uiScheduler) uiScheduler.unregister('pair-countdown');
    clearInterval(C.tick);
    C.tick = 0;
    const tickPair = () => {
      const cur = state.pairing;
      if (cur.role !== 'send') {
        if (uiScheduler) uiScheduler.unregister('pair-countdown');
        if (C.tick) { clearInterval(C.tick); C.tick = 0; }
        return;
      }
      const left = Math.max(0, 180 - Math.floor((Date.now() - cur.startedAt) / 1000));
      const el = $('#pairCountdown');
      if (el) el.textContent = left > 0 ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : '已过期';
      if (left <= 0) {
        if (uiScheduler) uiScheduler.unregister('pair-countdown');
        pairFail('设备码已过期，请重新生成');
      }
    };
    if (uiScheduler) uiScheduler.register('pair-countdown', tickPair, 1000);
    else C.tick = setInterval(tickPair, 1000);
    renderAccountModal();
    peer.on('open', () => {
      const cur = state.pairing;
      if (cur.role !== 'send' || cur.peer !== peer) return;
      cur.status = '加密通道已就绪，等待新设备输入设备码…';
      cur.statusType = '';
      renderAccountModal();
    });
    peer.on('connection', (conn) => {
      const cur = state.pairing;
      if (cur.role !== 'send' || cur.peer !== peer || cur.conn) {
        try { conn.close(); } catch { /* ignore */ }
        return;
      }
      cur.conn = conn;
      conn.on('open', async () => {
        try {
          const cur2 = state.pairing;
          cur2.status = '正在加密并发送登录凭证…';
          renderAccountModal();
          const payload = JSON.stringify({ v: 1, platform, cookie: cred.cookie, at: Date.now() });
          const salt = crypto.getRandomValues(new Uint8Array(16));
          const iv = crypto.getRandomValues(new Uint8Array(12));
          const key = await pairDeriveKey(code, salt);
          const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(payload));
          conn.send({ t: 'bundle', v: 1, platform, salt: b64u8(salt), iv: b64u8(iv), data: b64u8(new Uint8Array(ct)) });
          const cur3 = state.pairing;
          if (cur3.role === 'send') {
            cur3.status = '凭证已加密发出，等待新设备确认…（凭证不会显示，也不会经过任何服务器存储）';
            cur3.statusType = '';
            renderAccountModal();
          }
        } catch (err) {
          const cur3 = state.pairing;
          cur3.status = `发送失败：${(err && err.message) || '未知错误'}`;
          cur3.statusType = 'err';
          renderAccountModal();
        }
      });
      conn.on('data', (msg) => {
        if (!msg || typeof msg !== 'object') return;
        const cur2 = state.pairing;
        if (cur2.role !== 'send') return;
        if (msg.t === 'done') {
          cur2.status = '新设备已成功登录！可以关闭此窗口了。';
          cur2.statusType = 'ok';
          clearInterval(cur2.tick);
          renderAccountModal();
        } else if (msg.t === 'err') {
          cur2.status = `新设备登录失败：${String(msg.msg || '未知错误')}`;
          cur2.statusType = 'err';
          renderAccountModal();
        }
      });
      conn.on('close', () => {
        const cur2 = state.pairing;
        if (cur2.conn !== conn) return;
        cur2.conn = null;
        if (cur2.role === 'send' && cur2.statusType !== 'ok' && cur2.statusType !== 'err') {
          cur2.status = '连接已断开，请让对方重新输入设备码';
          renderAccountModal();
        }
      });
      conn.on('error', () => {});
    });
    peer.on('error', (err) => {
      const cur = state.pairing;
      if (cur.role !== 'send' || cur.peer !== peer) return;
      const type = err && err.type;
      const msg = type === 'unavailable-id'
        ? '设备码冲突，请重新生成'
        : type === 'network'
          ? '信令服务器连接失败，请检查网络后重试'
          : `加密通道出错：${type || '未知错误'}`;
      pairFail(msg);
    });
  }
  async function pairRecvStart(raw) {
    const platform = state.acctPlatform;
    const P = state.pairing;
    if (P.busy || P.role) return;
    if (typeof window.Peer !== 'function') {
      pairFail('配对组件未加载，请检查安装包是否完整');
      return;
    }
    const code = String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length !== 6) {
      state.pairing.platform = platform;
      state.pairing.status = '请输入旧设备上显示的 6 位设备码';
      state.pairing.statusType = 'err';
      renderAccountModal();
      return;
    }
    P.platform = platform;
    P.busy = true;
    P.status = '正在连接旧设备…';
    P.statusType = '';
    renderAccountModal();
    await ensureIceServers().catch(() => {});
    if (!P.busy) return;
    const peer = new window.Peer(undefined, iceOptions());
    const C = state.pairing;
    C.role = 'recv';
    C.code = code;
    C.peer = peer;
    C.conn = null;
    C.busy = false;
    C.status = '正在连接旧设备…';
    C.statusType = '';
    C.startedAt = Date.now();
    if (uiScheduler) uiScheduler.unregister('pair-countdown');
    clearInterval(C.tick);
    C.tick = 0;
    const tickPair = () => {
      const cur = state.pairing;
      if (cur.role !== 'recv') {
        if (uiScheduler) uiScheduler.unregister('pair-countdown');
        if (C.tick) { clearInterval(C.tick); C.tick = 0; }
        return;
      }
      const left = Math.max(0, 60 - Math.floor((Date.now() - cur.startedAt) / 1000));
      const el = $('#pairCountdown');
      if (el) el.textContent = left > 0 ? `${left} 秒` : '已超时';
      if (left <= 0 && uiScheduler) uiScheduler.unregister('pair-countdown');
    };
    if (uiScheduler) uiScheduler.register('pair-countdown', tickPair, 1000);
    else C.tick = setInterval(tickPair, 1000);
    renderAccountModal();
    let gotBundle = false;
    peer.on('open', () => {
      const cur = state.pairing;
      if (cur.role !== 'recv' || cur.peer !== peer) return;
      try {
        const conn = peer.connect(`fairypair-v1-${code}`, { reliable: true });
        cur.conn = conn;
        conn.on('open', () => {
          const cur2 = state.pairing;
          if (cur2.role !== 'recv' || cur2.conn !== conn) return;
          cur2.status = '已连接旧设备，正在等待加密凭证…';
          renderAccountModal();
        });
        conn.on('data', async (msg) => {
          if (!msg || typeof msg !== 'object' || msg.t !== 'bundle' || gotBundle) return;
          gotBundle = true;
          const cur2 = state.pairing;
          if (cur2.role !== 'recv' || cur2.conn !== conn) return;
          try {
            cur2.status = '正在解密凭证…';
            renderAccountModal();
            const mPlatform = String(msg.platform || '');
            const info = PLATFORM_ACCOUNT_INFO[platform];
            if (mPlatform !== platform) {
              const er = `平台不一致：旧设备发来的是 ${U.platformName(mPlatform)}，当前打开的是 ${info ? info.name : platform}`;
              try { conn.send({ t: 'err', msg: er }); } catch { /* ignore */ }
              pairFail(er);
              return;
            }
            const salt = u8b64(msg.salt);
            const iv = u8b64(msg.iv);
            const data = u8b64(msg.data);
            const key = await pairDeriveKey(code, salt);
            const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data);
            const obj = JSON.parse(new TextDecoder().decode(pt));
            if (!obj || obj.platform !== platform || !obj.cookie) throw new Error('凭证内容无效');
            const cur3 = state.pairing;
            cur3.status = '凭证已解密，正在本机登录…';
            renderAccountModal();
            const r = await api.accounts.cookieLogin(platform, obj.cookie);
            obj.cookie = '';
            if (!r || !r.ok) throw new Error((r && r.error && r.error.message) || '新设备登录失败');
            try { conn.send({ t: 'done' }); } catch { /* ignore */ }
            if (r.accounts) setAccounts(r.accounts);
            try { await handleAccountChanged(platform); } catch { /* ignore */ }
            pairReset(false);
            state.pairing.platform = platform;
            state.pairing.status = '已在新设备登录成功！凭证只保存在本机，未经过任何服务器。';
            state.pairing.statusType = 'ok';
            state.acctRelink = false;
            state.acctQrKey = '';
            toast('已在新设备登录成功', 'ok', null, 2600);
            renderAccountModal();
          } catch (err) {
            const m = (err && err.message) || '凭证无效或设备码不正确';
            try { conn.send({ t: 'err', msg: m }); } catch { /* ignore */ }
            pairFail(`登录失败：${m}`);
          }
        });
        conn.on('close', () => {
          const cur2 = state.pairing;
          if (cur2.role === 'recv' && cur2.conn === conn && cur2.statusType !== 'ok' && cur2.statusType !== 'err') {
            pairFail('与旧设备的连接已断开，请重新输入设备码');
          }
        });
        conn.on('error', () => {});
      } catch (err) {
        pairFail(`无法连接旧设备：${(err && err.message) || '未知错误'}`);
      }
    });
    peer.on('error', (err) => {
      const cur = state.pairing;
      if (cur.role !== 'recv' || cur.peer !== peer) return;
      const type = err && err.type;
      const msg = type === 'peer-unavailable'
        ? '找不到旧设备：请确认设备码正确，且旧设备上的配对窗口仍然开着'
        : type === 'network'
          ? '信令服务器连接失败，请检查网络后重试'
          : `配对连接出错：${type || '未知错误'}`;
      if (cur.statusType !== 'ok') pairFail(msg);
    });
  }

  /* ----- 账号关联弹窗 ----- */
  function stopAcctPoll() {
    clearTimeout(state.acctPollTimer);
    state.acctPollTimer = null;
  }
  function setAcctStatus(text, type) {
    const el = $('#acctStatus');
    if (!el) return;
    el.textContent = text || '';
    el.className = `acct-status${type ? ' ' + type : ''}`;
  }
  function closeAccountModal() {
    stopAcctPoll();
    pairReset(false);
    const layer = $('#accountLayer');
    if (!layer) return;
    layer.classList.remove('open');
    layer.setAttribute('aria-hidden', 'true');
    state.acctPlatform = '';
    state.acctQrKey = '';
    state.acctRelink = false;
    const dlg = $('#acctDialog');
    if (dlg) dlg.innerHTML = '';
  }
  function openAccountModal(platform) {
    const info = PLATFORM_ACCOUNT_INFO[platform];
    if (!info) return;
    stopAcctPoll();
    pairReset(false);
    state.acctPlatform = platform;
    state.acctQrKey = '';
    state.acctRelink = false;
    state.acctMode = info.methods.includes('enable') ? 'enable' : info.web ? 'web' : info.methods.includes('qr') ? 'qr' : 'cookie';
    renderAccountModal();
    const layer = $('#accountLayer');
    layer.classList.add('open');
    layer.setAttribute('aria-hidden', 'false');
  }
  const COOKIE_STEPS = {
    netease: ['在浏览器打开 music.163.com 并登录', '按 F12 打开开发者工具，切到 Network（网络）面板，刷新页面', '点开任意一条 music.163.com 的请求，在 Request Headers 里找到 Cookie，整行复制（需包含 MUSIC_U）'],
    qq: ['在浏览器打开 y.qq.com 并登录', '按 F12 打开开发者工具，切到 Console（控制台）', '输入 document.cookie 回车，复制输出的整串文字（需包含 uin 与 qm_keystones）'],
    kugou: ['在浏览器打开 www.kugou.com 并登录', '按 F12 打开开发者工具，切到 Console（控制台）', '输入 document.cookie 回车，复制输出的整串文字（需包含 userid 与 t）'],
    bilibili: ['在浏览器打开 bilibili.com 并登录', '按 F12 打开开发者工具，切到 Console（控制台）', '输入 document.cookie 回车，复制输出的整串文字（需包含 SESSDATA）'],
    qishui: ['在浏览器打开 music.douyin.com 或 www.qishui.com 并登录（抖音/汽水账号）', '按 F12 打开开发者工具，切到 Network（网络）面板，刷新页面', '点开任意一条 api.qishui.com 的请求，在 Request Headers 里找到 Cookie，整行复制（需包含 sessionid 或 sid_tt）'],
    youtube: ['在可访问 YouTube 的浏览器里打开 music.youtube.com 并登录', '按 F12 打开开发者工具，切到 Application（应用）→ Cookies → https://music.youtube.com', '把关键字段按 name=value; 形式拼成一行粘贴（至少包含 SAPISID、SID、HSID、SSID、APISID）'],
    spotify: ['方式一：在 developer.spotify.com 创建应用，复制 Client ID 与 Client Secret', '按 client_id=你的ID; client_secret=你的密钥 的格式粘贴到下方', '方式二：粘贴 access_token=...（可通过开发者工具或授权流程获取，用于读取你的歌单）'],
    apple: ['Apple Music 无需登录', '点击下方「启用」即可开始搜索与试听 30 秒片段'],
  };
  function renderAccountModal() {
    const platform = state.acctPlatform;
    const info = PLATFORM_ACCOUNT_INFO[platform];
    const dlg = $('#acctDialog');
    if (!dlg || !info) return;
    const a = acctOf(platform);
    const mode = state.acctMode;
    const canQr = info.methods.includes('qr');
    const head = `<div class="acct-head">
        <div class="acct-head-title"><span class="res-dot" style="background:${info.color}"></span><span>关联${U.esc(info.name)}账号</span></div>
        <button class="acct-close" data-act="acct-close" title="关闭" data-icon="x"></button>
      </div>`;
    if (a.loggedIn && !state.acctRelink && mode !== 'share' && mode !== 'recv') {
      const avatar = a.avatar ? `<img class="acct-avatar lg" src="${U.esc(U.imgProxy(a.avatar, platform))}" alt="" data-fallback="1" draggable="false">` : `<span class="acct-avatar acct-avatar-ph lg" style="--pc:${info.color}">${U.esc((a.nickname || info.name).slice(0, 1))}</span>`;
      dlg.innerHTML = `${head}
        <div class="acct-current">
          ${avatar}
          <div>
            <div class="acct-nick">${U.esc(a.nickname || '已关联账号')}</div>
            <div class="acct-badges">${a.vip ? `<span class="acct-vip"><span class="acct-vip-ic">${icon('crown')}</span>${U.esc(a.vipLabel || '会员')}</span>` : ''}${a.verified === false ? '<span class="acct-vip acct-vip-soft">凭证已保存</span>' : ''}</div>
          </div>
        </div>
        <div class="acct-status">当前已关联。重新关联会覆盖旧凭证：</div>
        ${info.methods.includes('enable')
          ? `<div class="acct-methods"><button class="btn btn-accent" data-act="acct-enable" data-platform="${platform}" data-icon="check">重新启用</button></div>`
          : canQr ? `<div class="acct-methods"><button class="btn btn-accent" data-act="acct-mode" data-mode="${info.web ? 'web' : 'qr'}" data-icon="${info.web ? 'link' : 'qr'}">${info.web ? '重新官方登录' : '重新扫码'}</button><button class="btn" data-act="acct-mode" data-mode="cookie" data-icon="link">重新粘贴 Cookie</button></div>` : `<div class="acct-methods"><button class="btn btn-accent" data-act="acct-mode" data-mode="cookie" data-icon="link">重新粘贴 Cookie</button></div>`}
        ${platform !== 'apple' ? `<div class="acct-methods" style="margin-top:8px"><button class="btn" data-act="acct-mode" data-mode="share" data-icon="devices">多设备登录（从本机安全同步到新设备）</button></div>` : ''}
        <div class="acct-foot"><button class="link-btn danger" data-act="acct-logout" data-platform="${platform}" data-icon="logout">断开当前账号</button></div>`;
      hydrateIcons(dlg);
      return;
    }
    let body = '';
    if (mode === 'share') {
      const P = state.pairing;
      if (P.role === 'send') {
        const left = Math.max(0, 180 - Math.floor((Date.now() - (P.startedAt || Date.now())) / 1000));
        const leftTxt = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
        body = `<div class="pair-box">
            <div style="text-align:center;font-size:12px;color:var(--text-2);margin-bottom:4px">在新设备的「多设备登录」里输入这个设备码</div>
            <div class="pair-code-lg">${U.esc(P.code)}</div>
            <div class="pair-wait">${icon('clock')}<span>有效期剩余 <b id="pairCountdown">${leftTxt}</b></span></div>
          </div>
          <div class="acct-status${P.statusType === 'ok' ? ' ok' : P.statusType === 'err' ? ' err' : ''}" id="acctStatus">${U.esc(P.status || '正在建立加密通道…')}</div>
          <div class="pair-note">${icon('shield')}<span>登录凭证会用设备码派生的 AES-256-GCM 密钥加密后，点对点直接发送给新设备，不经过服务器保存，本窗口也不会显示凭证内容。</span></div>
          <div class="acct-methods"><button class="btn" data-act="pair-cancel" data-icon="x">取消配对</button></div>`;
      } else {
        body = `<ol class="pair-steps">
            <li>在新设备的 Fairy Music 里打开 <b>${U.esc(info.name)}</b> 的关联账号窗口</li>
            <li>点击「多设备登录」，再点「从旧设备接收登录」</li>
            <li>输入这里生成的 6 位设备码，凭证会加密传到新设备并自动登录</li>
          </ol>
          <div class="pair-note">${icon('shield')}<span>仅把本机已保存的 ${U.esc(info.name)} 登录凭证加密传给自己的另一台设备；凭证不上传服务器，新设备无需再次扫码或输入密码。</span></div>
          <div class="acct-status${P.statusType === 'err' ? ' err' : P.statusType === 'ok' ? ' ok' : ''}" id="acctStatus">${U.esc(P.status || '点击下方按钮生成一次性设备码')}</div>
          <div class="acct-methods">
            <button class="btn btn-accent" data-act="pair-send" data-icon="devices">生成设备码</button>
            <button class="link-btn" data-act="acct-mode" data-mode="back">返回账号页</button>
          </div>`;
      }
    } else if (mode === 'recv') {
      const P = state.pairing;
      if (P.role === 'recv') {
        body = `<div class="pair-box">
            <div class="pair-code-lg">${U.esc(P.code)}</div>
            <div class="pair-wait">${icon('loader', 'spin')}<span>${U.esc(P.status || '正在连接旧设备…')}</span></div>
            <div class="pair-wait"><span>剩余 <b id="pairCountdown">60 秒</b></span></div>
          </div>
          <div class="pair-note">${icon('shield')}<span>正在点对点接收旧设备加密发来的登录凭证，请保持两台设备上的窗口打开。</span></div>
          <div class="acct-methods"><button class="btn" data-act="pair-cancel" data-icon="x">取消</button></div>`;
      } else {
        body = `<ol class="pair-steps">
            <li>在已登录 <b>${U.esc(info.name)}</b> 的旧设备上打开 Fairy Music → 关联账号 → 多设备登录</li>
            <li>旧设备会显示一个 6 位一次性设备码（180 秒内有效）</li>
            <li>在下面输入设备码，凭证加密传到本机后会自动完成登录</li>
          </ol>
          <div class="pair-field">
            <input class="pair-input" id="pairCodeInput" type="text" maxlength="6" spellcheck="false" autocomplete="off" placeholder="输入 6 位设备码" aria-label="设备码">
            <button class="btn btn-accent" data-act="pair-recv" data-icon="link">连接并登录</button>
          </div>
          <div class="acct-status${P.statusType === 'ok' ? ' ok' : P.statusType === 'err' ? ' err' : ''}" id="acctStatus">${U.esc(P.status || '')}</div>
          <div class="acct-methods">
            ${P.statusType === 'ok' ? '<button class="btn btn-accent" data-act="acct-close" data-icon="check">完成</button>' : ''}
            ${a.loggedIn && state.acctRelink ? '<button class="link-btn" data-act="acct-mode" data-mode="back">取消重新关联</button>' : '<button class="link-btn" data-act="acct-mode" data-mode="back">返回登录方式</button>'}
          </div>`;
      }
    } else if (mode === 'enable') {
      body = `<div class="acct-web">
          <div class="acct-web-ic">${icon('check')}</div>
          <div class="acct-web-title">${U.esc(info.name)} 免登录启用</div>
          <ul class="acct-web-list">
            <li>${U.esc(info.hint)}</li>
            <li>启用后会在左侧栏显示入口，并在首页搜索与首页「已同步的平台」里出现。</li>
          </ul>
          <button class="btn btn-accent acct-web-btn" data-act="acct-enable" data-platform="${platform}" data-icon="check">启用 ${U.esc(info.name)}</button>
        </div>
        <div class="acct-status" id="acctStatus">点击上方按钮启用</div>`;
    } else if (mode === 'web' && info.web) {
      const webName = platform === 'qishui' ? '抖音 / 汽水音乐' : info.name;
      body = `<div class="acct-web">
          <div class="acct-web-ic">${icon('link')}</div>
          <div class="acct-web-title">用${U.esc(webName)}官方网页登录</div>
          <ul class="acct-web-list">
            <li>点击下方按钮，软件会弹出${U.esc(webName)}的官方登录窗口。</li>
            <li>在窗口里像平时一样用手机扫码或验证码登录（登录过程发生在官方自己的页面上）。</li>
            <li>登录成功后窗口自动关闭，登录凭证自动保存并关联账号，不需要手动复制任何东西。</li>
          </ul>
          <button class="btn btn-accent acct-web-btn" data-act="acct-web-login" data-platform="${platform}" data-icon="link">打开${U.esc(webName)}官方登录窗口</button>
        </div>
        <div class="acct-status" id="acctStatus">点上方按钮开始</div>
        <div class="acct-methods">${canQr ? '<button class="link-btn" data-act="acct-mode" data-mode="qr">仍要尝试软件内扫码</button>' : ''}<button class="link-btn" data-act="acct-mode" data-mode="cookie">改用粘贴 Cookie</button></div>`;
    } else if (mode === 'qr' && canQr) {
      body = `<div class="acct-qr" id="acctQr" title="点击刷新二维码"></div>
        <div class="acct-status" id="acctStatus">正在生成二维码…</div>
        <div class="acct-tip">打开${U.esc(info.name)} App，使用「扫一扫」扫描上方二维码并确认登录</div>
        <div class="acct-methods">${info.web ? `<button class="btn btn-accent" id="acctGoWeb" data-act="acct-web-login" data-platform="${platform}" data-icon="link" hidden>用官方网页登录（自动关联）</button>` : ''}<button class="link-btn" data-act="acct-mode" data-mode="cookie">改用 Cookie 关联</button>${info.web ? `<button class="link-btn" data-act="acct-mode" data-mode="web">改用官方网页登录</button>` : ''}</div>`;
    } else {
      const steps = (COOKIE_STEPS[platform] || []).map((s, i) => `<li>${U.esc(s)}</li>`).join('');
      body = `<ol class="acct-steps">${steps}</ol>
        <textarea class="acct-input" id="acctCookieInput" spellcheck="false" autocomplete="off" placeholder="把复制到的 Cookie 整串粘贴到这里…"></textarea>
        <div class="acct-status" id="acctStatus">${U.esc(info.hint)}</div>
        <div class="acct-methods">
          <button class="btn btn-accent" data-act="acct-cookie-submit" data-icon="check">完成关联</button>
          ${canQr ? '<button class="link-btn" data-act="acct-mode" data-mode="qr" data-icon="qr">改用扫码关联</button>' : ''}
        </div>`;
    }
    const relinkTip = a.loggedIn && state.acctRelink && mode !== 'share'
      ? `<div class="acct-relink-tip">${icon('info')}<span>正在重新关联：完成后会覆盖「${U.esc(a.nickname || '当前账号')}」的凭证</span></div>`
      : '';
    const pairEntry = (mode !== 'share' && mode !== 'recv' && platform !== 'apple')
      ? `<div class="acct-methods" style="margin-top:8px"><button class="link-btn" data-act="acct-mode" data-mode="recv" data-icon="devices">已在本机其他设备登录？从旧设备接收登录（多设备登录）</button></div>`
      : '';
    dlg.innerHTML = `${head}${relinkTip}${body}${pairEntry}
      <div class="acct-privacy">${icon('shield')}<span>凭证只保存在本机用户数据目录（sona-db.json），仅用于以你的账号身份请求官方接口，不会上传到其他服务器。</span></div>`;
    hydrateIcons(dlg);
    if (mode === 'qr' && canQr) startAcctQr(platform);
    if (mode === 'recv') {
      const inp = $('#pairCodeInput');
      if (inp) inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); pairRecvStart(inp.value); } });
    }
  }

  async function startAcctQr(platform) {
    state.acctQrKey = '';
    const box = $('#acctQr');
    if (box) box.innerHTML = `<span class="acct-qr-loading">${icon('loader', 'spin')}</span>`;
    setAcctStatus('正在生成二维码…');
    try {
      const r = await api.accounts.qrStart(platform);
      if (!r || !r.ok) throw new Error((r && r.error && r.error.message) || '二维码生成失败');
      if (state.acctPlatform !== platform || state.acctMode !== 'qr' || !$('#acctQr')) return;
      state.acctQrKey = r.qr.key;
      const target = $('#acctQr');
      target.innerHTML = '';
      try {
        const qr = window.qrcode(0, 'M');
        qr.addData(r.qr.url);
        qr.make();
        const img = document.createElement('img');
        img.alt = '登录二维码';
        img.draggable = false;
        img.src = qr.createDataURL(5, 2);
        target.appendChild(img);
      } catch (err) {
        target.innerHTML = `<div class="acct-qr-fallback">${U.esc(r.qr.url)}</div>`;
      }
      setAcctStatus('请使用 App 扫码');
      pollAcctQr(platform, r.qr.key);
    } catch (err) {
      const target = $('#acctQr');
      if (target) target.innerHTML = `<span class="acct-qr-loading">${icon('qr')}</span>`;
      setAcctStatus((err && err.message) || '二维码生成失败，点击重试', 'err');
    }
  }

  function pollAcctQr(platform, key) {
    stopAcctPoll();
    const tick = async () => {
      if (state.acctPlatform !== platform || state.acctQrKey !== key || state.acctMode !== 'qr') return;
      let r;
      try {
        r = await api.accounts.qrPoll(platform, key);
      } catch (err) {
        r = { ok: false, error: { message: '网络异常，正在重试…' } };
      }
      if (state.acctPlatform !== platform || state.acctQrKey !== key || state.acctMode !== 'qr') return;
      if (!r || !r.ok) {
        setAcctStatus((r && r.error && r.error.message) || '状态查询失败，点击二维码刷新', 'err');
        return;
      }
      if (r.status === 'waiting') {
        setAcctStatus(r.message || '等待扫码');
        state.acctPollTimer = setTimeout(tick, 1600);
      } else if (r.status === 'scanned') {
        setAcctStatus(r.message || '已扫码，请在手机上确认', 'ok');
        state.acctPollTimer = setTimeout(tick, 900);
      } else if (r.status === 'expired') {
        setAcctStatus('二维码已过期，点击二维码刷新', 'err');
        state.acctQrKey = '';
      } else if (r.status === 'blocked') {
        // 官方风控拦截扫码登录（如网易云 8821）：立刻停止轮询，把可用出口摆到最显眼的位置
        stopAcctPoll();
        state.acctQrKey = '';
        setAcctStatus(r.message || '扫码登录被拦截，请改用官方网页登录', 'err');
        if (r.accounts) setAccounts(r.accounts);
        const qrBox = $('#acctQr');
        if (qrBox) qrBox.classList.add('is-blocked');
        const goWeb = $('#acctGoWeb');
        if (goWeb) {
          goWeb.hidden = false;
          goWeb.classList.add('pulse-once');
        }
      } else if (r.status === 'confirmed') {
        stopAcctPoll();
        if (r.accounts) setAccounts(r.accounts);
        toast(`${U.platformName(platform)}账号已关联`, 'ok', null, 2200);
        closeAccountModal();
        handleAccountChanged(platform);
      } else {
        stopAcctPoll();
        state.acctQrKey = '';
        setAcctStatus(r.message || '登录失败，请重试', 'err');
      }
    };
    state.acctPollTimer = setTimeout(tick, 1400);
  }

  async function enableAccount(platform) {
    const pf = platform || state.acctPlatform;
    if (!pf) return;
    setAcctStatus('正在启用…');
    const btn = $(`[data-act="acct-enable"][data-platform="${pf}"]`);
    if (btn) btn.disabled = true;
    try {
      const r = await api.accounts.cookieLogin(pf, '');
      if (!r || !r.ok) throw new Error((r && r.error && r.error.message) || '启用失败');
      if (r.accounts) setAccounts(r.accounts);
      toast(`${U.platformName(pf)}已启用`, 'ok', null, 2200);
      closeAccountModal();
      handleAccountChanged(pf);
    } catch (err) {
      setAcctStatus((err && err.message) || '启用失败', 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function webLoginAccount(platform) {
    const pf = platform || state.acctPlatform;
    if (!pf) return;
    setAcctStatus('正在打开官方登录窗口…');
    const btn = $(`[data-act="acct-web-login"][data-platform="${pf}"]`);
    if (btn) btn.disabled = true;
    try {
      const r = await api.accounts.webLogin(pf);
      if (!r || !r.ok) throw new Error((r && r.error && r.error.message) || '无法打开官方登录窗口');
      setAcctStatus(r.reused ? '官方登录窗口已打开，请切换到那个窗口继续登录' : '登录窗口已打开：在里面扫码或手机号登录，成功后会自动关联…', 'ok');
    } catch (err) {
      setAcctStatus((err && err.message) || '无法打开官方登录窗口', 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function submitAcctCookie() {
    const platform = state.acctPlatform;
    if (!platform) return;
    const ta = $('#acctCookieInput');
    const val = ((ta && ta.value) || '').trim();
    if (!val) {
      setAcctStatus('请先把 Cookie 粘贴到上面的输入框', 'err');
      return;
    }
    setAcctStatus('正在验证账号…');
    const btn = $('[data-act="acct-cookie-submit"]');
    if (btn) btn.disabled = true;
    try {
      const r = await api.accounts.cookieLogin(platform, val);
      if (!r || !r.ok) throw new Error((r && r.error && r.error.message) || '关联失败');
      if (r.accounts) setAccounts(r.accounts);
      toast(`${U.platformName(platform)}账号已关联`, 'ok', null, 2200);
      closeAccountModal();
      handleAccountChanged(platform);
    } catch (err) {
      setAcctStatus((err && err.message) || '关联失败，请检查 Cookie 是否完整', 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function logoutAccount(platform) {
    try {
      const r = await api.accounts.logout(platform);
      if (!r || !r.ok) throw new Error((r && r.error && r.error.message) || '操作失败');
      setAccounts(r.accounts);
      toast(`${U.platformName(platform)}账号已断开`, 'ok', null, 2000);
      state.myPlaylists = null;
      state.platformSongs = {};
      state.plCache.clear();
      state.plPreviewCache.clear();
      state.plPreviewPending.clear();
      state.plPrefetchSig = {};
      state.myError = '';
      state.myLoading = false;
      state.myLoadedAt = 0;
      if (state.route === 'playlist' && state.playlist && state.playlist.platform === platform && (state.playlist.origin || 'mymusic') !== 'search') {
        state.playlist = null;
        const lp = loggedPlatforms();
        if (lp.length && !lp.includes(state.myPlatform)) state.myPlatform = lp[0];
        routeTo('mymusic');
      } else if (state.route === 'mymusic') {
        if (!acctOf(state.myPlatform).loggedIn) {
          const lp = loggedPlatforms();
          if (lp.length) state.myPlatform = lp[0];
        }
        enterMyMusic();
      } else if (loggedPlatforms().length) {
        loadMyPlaylists(true);
      }
    } catch (err) {
      toast((err && err.message) || '操作失败，请重试', 'err');
    }
  }

  function handleAccountChanged(platform) {
    if (LIKE_PLATFORMS.includes(platform) && state.platformLikes[platform]) {
      state.platformLikes[platform] = new Map();
      updatePlatformLikeUI();
      refreshAllRowStates();
    }
    state.platformSongs = {};
    state.plCache.clear();
    state.plPreviewCache.clear();
    state.plPreviewPending.clear();
    state.plPrefetchSig = {};
    state.myPlaylists = null;
    state.myError = '';
    state.myLoadedAt = 0;
    updateAccountBadge();
    const has = loggedPlatforms().length > 0;
    if (state.route === 'mymusic') {
      enterMyMusic();
    } else if (has) {
      // 登录后后台自动拉取一次，回到「我的音乐」时歌单已经就位
      loadMyPlaylists(true);
    }
  }

  /* ------------------------------------------------------------------ 歌曲菜单 */
  function quoteNextInQueue(song) {
    const T = state.together;
    if (T.role === 'guest') {
      togetherAddSongToQueue(song, { next: true });
      return;
    }
    if (T.role === 'host' && T.guestDj) {
      toast('听众正在播放自己的歌，暂时不能修改列表', 'info', null, 2200);
      return;
    }
    if (!state.queue.length) {
      playSongAt([song], 0);
      if (T.role === 'host') tgHostQueueChanged();
      return;
    }
    state.queueIndex = SharedQueue.insertNextInQueue(state.queue, state.queueIndex, song);
    toast('已添加到下一首播放', 'ok', null, 1800);
    if (T.role === 'host') tgHostQueueChanged();
    else renderQueuePanel();
  }

  function openSongMenu(song, list, index, anchorRect) {
    // v5.38：收藏 / 历史里的本地歌曲只有精简字段，菜单操作针对本地曲库里的完整曲目
    const fullSong = (song && song.platform === 'local' && state.local.byUid.get(song.uid)) || song;
    song = fullSong;
    const items = [];
    const localMusic = song.platform === 'local';
    const local = !!song.local && !localMusic;
    items.push({ icon: 'play', label: '立即播放', fn: () => {
      if (state.current && state.current.uid === song.uid) togglePlay();
      else if (list && list[index]) playSongAt(list, index);
      else playSongAt([song], 0);
    } });
    items.push({ icon: 'queue', label: '下一首播放', fn: () => quoteNextInQueue(song) });
    if (state.together.role && !(state.together.role === 'host' && state.together.guestDj)) {
      const addLabel = state.together.role === 'guest' && !state.together.selfDj ? '添加到一起听列表' : '添加到播放列表末尾';
      items.push({ icon: 'queue', label: addLabel, fn: () => togetherAddSongToQueue(song) });
    }
    if (!local && PICK_RADIO_PLATFORMS.includes(song.platform) && acctOf(song.platform).loggedIn) {
      items.push({
        icon: 'wave',
        label: '以这首歌开启心动电波',
        fn: () =>
          openPick(song.platform, 'radio', {
            platform: song.platform,
            id: song.id,
            title: song.title,
            artist: song.artist,
            cover: song.cover || '',
            extra: song.extra || {},
          }),
      });
    }
    const fav = isFav(song.uid);
    items.push({ icon: fav ? 'heart-fill' : 'heart', label: fav ? '取消「我的歌」（黄心）' : '添加到「我的歌」（黄心）', fn: () => toggleFavorite(song, { silent: true }) });
    // v5.59.3：加入自建歌单（单选入口，与多选栏「加入歌单」一致）
    items.push({ icon: 'list', label: '加入自建歌单…', fn: () => openAddToPlaylistDialog([song]) });
    if (state.route === 'favorites' && favDetailIsCustom()) {
      const curPl = localPlayObj(state.favDetailId);
      if (curPl && (curPl.songs || []).some((s) => s && s.uid === song.uid)) {
        items.push({ icon: 'trash', label: `从「${curPl.name}」移出`, fn: () => removeSongsFromLocalPlaylist(curPl.id, [song.uid]) });
      }
    }
    if (likePlatform(song)) {
      const pf = likePlatform(song);
      const likedOnPf = platformLiked(song);
      items.push({
        icon: likedOnPf ? 'heart-fill' : 'heart',
        label: likedOnPf ? `取消${U.platformName(pf)}喜欢（红心）` : `喜欢到${U.platformName(pf)}（红心）`,
        fn: () => togglePlatformLike(song),
      });
      items.push({ icon: 'heart-fill', label: '收藏并喜欢（绿心）', fn: () => toggleBothLike(song) });
    }
    if (!local) items.push({ icon: 'download', label: state.libraryMap[song.uid] ? '已下载 · 查看' : '下载到本地', fn: () => handleDownloadClick(song) });
    if (song.url) items.push({ icon: 'external', label: '在官方页面打开', fn: () => api.openExternal(song.url) });
    if (local && song.filePath) items.push({ icon: 'folder', label: '在文件夹中显示', fn: () => api.library.openFolder(song.filePath) });
    items.push({ icon: 'copy', label: '复制歌名', fn: () => {
      const text = `${song.artist} - ${song.title}`;
      (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject(new Error('no clipboard'))).then(() => toast('已复制歌名', 'ok', null, 1500)).catch(() => toast('复制失败', 'err', null, 1500));
    } });
    if (localMusic) {
      items.push({ sep: true });
      items.push({ icon: 'retry', label: '重新匹配封面与歌词', fn: () => localMatchOne(song.uid, true) });
      items.push({ icon: 'folder', label: '在文件夹中显示', fn: () => { const LA = localApi(); if (LA) LA.openFolder(song.uid); } });
      items.push({ icon: 'trash', label: '从本地音乐移除（不删文件）', danger: true, fn: () => localRemoveSong(song.uid) });
    } else if (local) {
      items.push({ sep: true });
      items.push({ icon: 'trash', label: '从「已下载」移除', fn: () => removeLibrary(song.uid, false) });
      items.push({ icon: 'trash', label: '删除本地文件', danger: true, fn: () => removeLibrary(song.uid, true) });
    }
    if (anchorRect) openMenu(anchorRect.right - 200, anchorRect.bottom + 6, items);
  }

  /* ------------------------------------------------------------------ 事件绑定 */
  function bindEvents() {
    // 窗口控制（顶栏 + 全屏播放页各有一组）
    $$('#win-controls button, #npWin button').forEach((b) =>
      b.addEventListener('click', () => {
        const w = b.dataset.win;
        if (w === 'min') api.win.min();
        else if (w === 'max') api.win.maxToggle();
        else api.win.close();
      })
    );
    $('#topbar').addEventListener('dblclick', (e) => {
      if (!e.target.closest('#win-controls')) api.win.maxToggle();
    });
    $('#npTop').addEventListener('dblclick', (e) => {
      if (!e.target.closest('button')) api.win.maxToggle();
    });
    api.win.onMaximized((max) => {
      document.body.classList.toggle('maximized', !!max);
      for (const id of ['#winMaxBtn', '#npWinMaxBtn']) {
        const btn = $(id);
        if (btn) {
          btn.innerHTML = icon(max ? 'restore' : 'maximize');
          btn.title = max ? '还原' : '最大化';
        }
      }
    });

    // 顶栏标题：页面滚动后淡入（v5.6）
    $$('#content .view').forEach((v) =>
      v.addEventListener(
        'scroll',
        () => {
          if (v.classList.contains('active')) syncTopbarScroll();
        },
        { passive: true }
      )
    );

    // 侧边栏（v5.20：事件委托，支持动态重排 / 移除 / 恢复与右键菜单）
    bindNav();

    // 分类切换
    $('#scopes').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-scope]');
      if (b) setScope(b.dataset.scope);
    });

    // 搜索框（v5.41：首页常驻搜索 + 搜索引擎式联想下拉；回车 / 点击联想词才提交搜索）
    const input = $('#searchInput');
    const clearBtn = $('#searchClear');
    const sugPanel = $('#searchSuggest');
    if (input) {
      input.addEventListener('compositionstart', () => {
        suggestComposing = true;
      });
      input.addEventListener('compositionend', () => {
        suggestComposing = false;
        if (clearBtn) clearBtn.hidden = !input.value;
        if (!sug.open) openSuggest();
        queueSuggest(input.value.trim());
      });
      input.addEventListener('input', () => {
        if (clearBtn) clearBtn.hidden = !input.value;
        if (suggestComposing) return;
        if (!sug.open) openSuggest();
        queueSuggest(input.value.trim());
      });
      input.addEventListener('focus', () => {
        if (sug.ignoreFocus) {
          sug.ignoreFocus = false;
          return;
        }
        openSuggest();
        const q = input.value.trim();
        if (q) queueSuggest(q);
      });
      input.addEventListener('keydown', (e) => {
        if (e.isComposing || suggestComposing || e.keyCode === 229) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          const pick = sug.open && sug.index >= 0 && sug.nav[sug.index] ? sug.nav[sug.index] : input.value;
          submitSearch(pick);
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          moveSuggest(1);
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          moveSuggest(-1);
        } else if (e.key === 'Tab') {
          if (sug.open && sug.index >= 0 && sug.nav[sug.index]) {
            e.preventDefault();
            input.value = sug.nav[sug.index];
            if (clearBtn) clearBtn.hidden = false;
            closeSuggest();
          }
        } else if (e.key === 'Escape') {
          if (sug.open) {
            e.preventDefault();
            closeSuggest();
          } else {
            input.blur();
          }
        }
      });
      input.addEventListener('blur', () => {
        setTimeout(() => {
          if (document.activeElement !== input) closeSuggest();
        }, 90);
      });
    }
    if (clearBtn && input) {
      clearBtn.addEventListener('click', () => {
        input.value = '';
        clearBtn.hidden = true;
        clearTimeout(suggestTimer);
        if (state.route === 'search') routeTo('home');
        input.focus();
        openSuggest();
        queueSuggest('');
      });
    }
    if (sugPanel && input) {
      // 防止点击下拉项时输入框失焦导致下拉提前关闭
      sugPanel.addEventListener('mousedown', (e) => e.preventDefault());
      sugPanel.addEventListener('click', (e) => {
        const clr = e.target.closest('[data-sug-act="clear-recent"]');
        if (clr) {
          api.db.recentSearchClear().then((r) => {
            if (r && r.ok) {
              state.settings.recentSearches = r.recentSearches || [];
              renderSuggestPanel();
            }
          }).catch(() => {});
          return;
        }
        const row = e.target.closest('[data-sug-index]');
        if (!row) return;
        const idx = Number(row.dataset.sugIndex);
        const text = sug.nav[idx];
        if (text) submitSearch(text);
      });
    }
    const sfField = $('#searchField');
    if (sfField && input) {
      sfField.addEventListener('click', (e) => {
        if (e.target && e.target.closest && e.target.closest('button')) return;
        if (document.activeElement !== input) input.focus();
      });
    }
    document.addEventListener('pointerdown', (e) => {
      if (!sug.open) return;
      if (!e.target || !e.target.closest || !e.target.closest('#homeSearch')) closeSuggest();
    });

    // 播放器按钮
    for (const id of ['#pbPlay', '#npPlay']) $(id).addEventListener('click', togglePlay);
    for (const id of ['#pbPrev', '#npPrev']) $(id).addEventListener('click', prevTrack);
    for (const id of ['#pbNext', '#npNext']) $(id).addEventListener('click', () => nextTrack());
    for (const id of ['#pbShuffle', '#npShuffle']) $(id).addEventListener('click', toggleShuffle);
    for (const id of ['#pbRepeat', '#npRepeat']) $(id).addEventListener('click', cycleRepeat);
    bindPlaybarHeart();
    // 收起态：波浪线旁的悬浮控制胶囊
    $('#npFPrev') && $('#npFPrev').addEventListener('click', prevTrack);
    $('#npFNext') && $('#npFNext').addEventListener('click', () => nextTrack());
    $('#npFPlay') && $('#npFPlay').addEventListener('click', togglePlay);
    bindNpWave();
    $('#pbCoverBtn').addEventListener('click', (e) => openNowPlaying(e));
    $('#pbWidgetBtn').addEventListener('click', () => toggleDesktopWidget(!(state.settings.desktopWidget === true)));
    for (const id of ['#pbDeskLyric', '#npDeskLyric']) $(id).addEventListener('click', () => toggleDesktopLyric(!state.settings.desktopLyric));
    $('#npCollapse').addEventListener('click', closeNowPlaying);
    $('#pbQuality').addEventListener('click', (e) => { e.stopPropagation(); openQualityQuickMenu(e.currentTarget); });
    $('#npQuality').addEventListener('click', (e) => { e.stopPropagation(); openQualityQuickMenu(e.currentTarget); });
    // 设置：分类导航
    $('#stNav').addEventListener('click', (e) => {
      const b = e.target.closest('.st-nav-item[data-st]');
      if (b) setSettingsTab(b.dataset.st);
    });
    const replayOb = $('#setReplayOnboarding');
    if (replayOb) replayOb.addEventListener('click', () => openOnboarding());
    $('#stGoMyMusic').addEventListener('click', () => {
      const lp = loggedPlatforms();
      if (lp.length && !lp.includes(state.myPlatform)) state.myPlatform = lp[0];
      routeTo('mymusic');
    });
    // 设置：动态效果 / 歌词 / 后台与托盘
    $('#setMotion').addEventListener('click', () => toggleMotion(state.settings.motion === 'reduced'));
  { const rmBtn = $('#setReduceMotion'); if (rmBtn) rmBtn.addEventListener('click', () => toggleReduceMotion(!(state.settings.reduceMotion === true))); }
    // v5.32：下载音质与格式弹窗
    {
      const dlpLayer = $('#dlPickLayer');
      if (dlpLayer) {
        dlpLayer.addEventListener('click', (e) => {
          const tierBtn = e.target.closest('[data-dlp-tier]');
          if (tierBtn) { pickDownloadTier(tierBtn.dataset.dlpTier); return; }
          const fmtBtn = e.target.closest('[data-dlp-fmt]');
          if (fmtBtn) { pickDownloadFormat(fmtBtn.dataset.dlpFmt); return; }
          if (e.target.closest('#dlpConfirm')) { confirmDownloadPicker(); return; }
          if (e.target.closest('#dlpClose') || e.target.closest('#dlpCancel') || e.target.id === 'dlpBackdrop') closeDownloadPicker();
        });
      }
    }
    // v5.32：毛玻璃档位 / 启动页 / 歌词行数
    const setGlassEl = $('#setGlass');
    if (setGlassEl) setGlassEl.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-glass]');
      if (b) changeGlassLevel(b.dataset.glass);
    });
    const setStartEl = $('#setStartRoute');
    if (setStartEl) setStartEl.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-start]');
      if (b) changeStartRoute(b.dataset.start);
    });
    // v5.33：主题色（官方三色 + 自定义主色 / 副色色盘）
    const setAccentEl = $('#setAccentPresets');
    if (setAccentEl) setAccentEl.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-accent-preset]');
      if (b) applyAccentPreset(b.dataset.accentPreset);
    });
    {
      const pi = $('#setAccentPrimary');
      const si = $('#setAccentSecondary');
      if (pi) {
        pi.addEventListener('input', () => commitAccent(pi.value, accentColors().secondary));
        pi.addEventListener('change', () => commitAccent(pi.value, accentColors().secondary, { immediate: true }));
      }
      if (si) {
        si.addEventListener('input', () => commitAccent(accentColors().primary, si.value));
        si.addEventListener('change', () => commitAccent(accentColors().primary, si.value, { immediate: true }));
      }
      const rs = $('#setAccentReset');
      if (rs) rs.addEventListener('click', resetAccentColors);
      // v5.59.3：保存 / 套用 / 删除主题配色
      const tcSave = $('#setThemeColorSave');
      if (tcSave) tcSave.addEventListener('click', openSaveThemeColorDialog);
      const tcList = $('#setSavedThemeColors');
      if (tcList) {
        tcList.addEventListener('click', (e) => {
          const del = e.target.closest('[data-del-theme-color]');
          if (del) { e.stopPropagation(); deleteSavedThemeColor(del.dataset.delThemeColor); return; }
          const chip = e.target.closest('[data-saved-theme]');
          if (chip) applySavedThemeColor(chip.dataset.savedTheme);
        });
        tcList.addEventListener('keydown', (e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return;
          const chip = e.target.closest('[data-saved-theme]');
          if (!chip || e.target.closest('button')) return;
          e.preventDefault();
          applySavedThemeColor(chip.dataset.savedTheme);
        });
      }
    }
    const setLvlEl = $('#setLyricViewLines');
    if (setLvlEl) setLvlEl.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-lines]');
      if (b) changeLyricViewLines(b.dataset.lines);
    });
    const setDllEl = $('#setDesktopLyricLines');
    if (setDllEl) setDllEl.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-lines]');
      if (b) changeDesktopLyricLines(b.dataset.lines);
    });
    $('#setCloseToTray').addEventListener('click', () => toggleBackgroundOption('closeToTray', !(state.settings.closeToTray !== false)));
    $('#setMinToTray').addEventListener('click', () => toggleBackgroundOption('minimizeToTray', state.settings.minimizeToTray !== true));
    $('#setBgLowMem').addEventListener('click', () => toggleBackgroundOption('backgroundLowMemory', !(state.settings.backgroundLowMemory !== false)));
    $('#setDesktopWidget').addEventListener('click', () => toggleDesktopWidget(!(state.settings.desktopWidget === true)));
    {
      const wi = $('#setWidgetOpacityInput');
      if (wi) {
        wi.addEventListener('input', () => { wi.value = wi.value.replace(/[^\d]/g, '').slice(0, 3); });
        wi.addEventListener('change', commitWidgetOpacityInput);
        wi.addEventListener('blur', commitWidgetOpacityInput);
        wi.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') { e.preventDefault(); commitWidgetOpacityInput(); wi.select(); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); commitWidgetOpacityInput(); previewWidgetOpacity(Number(state.settings.widgetOpacity) * 100 + 5); }
          else if (e.key === 'ArrowDown') { e.preventDefault(); commitWidgetOpacityInput(); previewWidgetOpacity(Number(state.settings.widgetOpacity) * 100 - 5); }
        });
      }
      const stepW = (d) => {
        commitWidgetOpacityInput();
        previewWidgetOpacity(Math.round((Number(state.settings.widgetOpacity) || 1) * 100) + d);
      };
      const wd = $('#setWidgetOpacityDown');
      if (wd) wd.addEventListener('click', () => stepW(-5));
      const wu = $('#setWidgetOpacityUp');
      if (wu) wu.addEventListener('click', () => stepW(5));
      const wb = $('#setWidgetResetPos');
      if (wb) wb.addEventListener('click', resetWidgetPosition);
      // v5.59：小组件宽度可直接输入或加减，与悬浮窗拖动缩放双向同步
      const ws = $('#setWidgetStyleSeg');
      if (ws) ws.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-widget-style]');
        if (b) setWidgetStyle(b.dataset.widgetStyle);
      });
      const wsInput = $('#setWidgetSizeInput');
      if (wsInput) {
        wsInput.addEventListener('input', () => { wsInput.value = wsInput.value.replace(/[^\d]/g, '').slice(0, 3); });
        wsInput.addEventListener('change', commitWidgetSizeInput);
        wsInput.addEventListener('blur', commitWidgetSizeInput);
        wsInput.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') { e.preventDefault(); commitWidgetSizeInput(); wsInput.select(); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); commitWidgetSizeInput(); previewWidgetSize(Number(state.settings.widgetW) + 20); }
          else if (e.key === 'ArrowDown') { e.preventDefault(); commitWidgetSizeInput(); previewWidgetSize(Number(state.settings.widgetW) - 20); }
        });
      }
      const stepWs = (d) => { commitWidgetSizeInput(); previewWidgetSize(Number(state.settings.widgetW) + d); };
      const wsd = $('#setWidgetSizeDown');
      if (wsd) wsd.addEventListener('click', () => stepWs(-20));
      const wsu = $('#setWidgetSizeUp');
      if (wsu) wsu.addEventListener('click', () => stepWs(20));
      if (api.widget && typeof api.widget.onSize === 'function') {
        api.widget.onSize((sz) => {
          if (!sz || !Number.isFinite(Number(sz.width))) return;
          state.settings.widgetW = clampWidgetWidth(sz.width);
          if (Number.isFinite(Number(sz.height))) state.settings.widgetH = Math.round(Number(sz.height));
          renderWidgetSizeSetting();
        });
      }
      // v5.59：超级性能模式 / v5.61：智能资源调度
      const sp = $('#setSuperPerf');
      if (sp) sp.addEventListener('click', () => toggleSuperPerf(!(state.settings.superPerf === true)));
      const smartRes = $('#setSmartResource');
      if (smartRes) smartRes.addEventListener('click', () => toggleSmartResource(!(state.settings.smartResource !== false)));
      const pr = $('#perfRelaunch');
      if (pr) pr.addEventListener('click', async () => {
        try { if (api.perf && api.perf.relaunch) await api.perf.relaunch(); } catch { /* ignore */ }
      });
      // v6.0：个人音乐库同步 / 备份
      const syncPick = $('#setSyncPick');
      if (syncPick) syncPick.addEventListener('click', async () => {
        if (!api.librarySync) return;
        try {
          const r = await api.librarySync.pickDir();
          if (!r || r.canceled) return;
          if (r.settings) state.settings = { ...state.settings, ...r.settings };
          renderLibrarySyncSettings(r);
          toast('已选择同步文件夹，正在合并音乐库…', 'ok', null, 2000);
          await runLibrarySync(true);
        } catch { toast('选择同步文件夹失败', 'err', null, 2200); }
      });
      const syncAuto = $('#setSyncAuto');
      if (syncAuto) syncAuto.addEventListener('click', async () => {
        if (!api.librarySync) return;
        const on = !((state.settings.librarySync || {}).auto !== false);
        try {
          const r = await api.librarySync.setAuto(on);
          if (r && r.settings) state.settings = { ...state.settings, ...r.settings };
          renderLibrarySyncSettings(r);
          toast(on ? '已开启自动同步' : '已关闭自动同步', 'ok', null, 1800);
        } catch { toast('切换自动同步失败', 'err', null, 2000); }
      });
      const syncNow = $('#setSyncNow');
      if (syncNow) syncNow.addEventListener('click', () => { runLibrarySync(true); });
      const syncExport = $('#setSyncExport');
      if (syncExport) syncExport.addEventListener('click', async () => {
        if (!api.librarySync) return;
        try {
          const r = await api.librarySync.exportBackup(librarySyncPayload());
          if (!r || r.canceled) return;
          if (r.ok) toast(`音乐库备份已导出：${String(r.filePath || '').split(/[\\/]/).pop()}`, 'ok', null, 2600);
          else toast(r.error || '导出备份失败', 'err', null, 2400);
        } catch { toast('导出备份失败', 'err', null, 2200); }
      });
      const syncImport = $('#setSyncImport');
      if (syncImport) syncImport.addEventListener('click', async () => {
        if (!api.librarySync) return;
        try {
          const r = await api.librarySync.importBackup(librarySyncPayload());
          if (!r || r.canceled) return;
          if (r.ok) {
            applyLibrarySyncMerged(r);
            renderLibrarySyncSettings(r);
            const c = r.counts || {};
            toast(`备份已合并：收藏 ${c.favorites || 0} · 歌单 ${c.playlists || 0} · 历史 ${c.history || 0}`, 'ok', null, 2800);
          } else toast(r.error || '导入备份失败', 'err', null, 2600);
        } catch { toast('导入备份失败', 'err', null, 2200); }
      });
      const syncOpen = $('#setSyncOpen');
      if (syncOpen) syncOpen.addEventListener('click', async () => {
        if (!api.librarySync) return;
        try {
          const r = await api.librarySync.openDir();
          if (r && r.ok === false) toast(r.error || '打开同步文件夹失败', 'info', null, 2200);
        } catch { /* ignore */ }
      });
    }
    // v5.59：封面形状
    {
      const cs = $('#setCoverShape');
      if (cs) cs.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-cover-shape]');
        if (b) setCoverShape(b.dataset.coverShape);
      });
      const sw = $('#setNpLayout');
      if (sw) sw.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-focus-layout]');
        if (b) applyNpFocusLayout(b.dataset.focusLayout);
      });
    }
    // v5.73：歌词频谱设置（内置）
    {
      const grp = $('#setLyricsSpecGroup');
      const sw = $('#setLyricsSpec');
      if (sw) sw.addEventListener('click', () => patchLyricsSpec({ lyricsSpec: state.settings.lyricsSpec === false }));
      const focusChk = $('#setSpecFocus');
      if (focusChk) focusChk.addEventListener('change', () => patchLyricsSpec({ lyricsSpecFocus: !!focusChk.checked }));
      if (grp) grp.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-spec-mode]');
        if (!b || b.disabled) return;
        patchLyricsSpec({ lyricsSpecMode: b.dataset.specMode });
      });
      const opRange = $('#setSpecOpacity');
      if (opRange) {
        opRange.addEventListener('input', () => {
          const v = Math.round(Math.max(15, Math.min(100, Number(opRange.value) || 92))) / 100;
          state.settings.lyricsSpecOpacity = v;
          const val = $('#setSpecOpacityVal');
          if (val) val.textContent = `${Math.round(v * 100)}%`;
          if (window.FairySpectrum) { try { window.FairySpectrum.refresh(); } catch { /* ignore */ } }
        });
        opRange.addEventListener('change', () => persistSettings({ lyricsSpecOpacity: state.settings.lyricsSpecOpacity }).catch(() => {}));
      }
      const htRange = $('#setSpecHeight');
      if (htRange) {
        htRange.addEventListener('input', () => {
          const v = Math.round(Math.max(50, Math.min(180, Number(htRange.value) || 100))) / 100;
          state.settings.lyricsSpecHeight = v;
          const val = $('#setSpecHeightVal');
          if (val) val.textContent = `${Math.round(v * 100)}%`;
          if (window.FairySpectrum) { try { window.FairySpectrum.refresh(); } catch { /* ignore */ } }
        });
        htRange.addEventListener('change', () => persistSettings({ lyricsSpecHeight: state.settings.lyricsSpecHeight }).catch(() => {}));
      }
    }
    $('#setBgPlatforms').addEventListener('click', (e) => {
      const b = e.target.closest('[data-bgpf]');
      if (!b) return;
      const pid = b.dataset.bgpf;
      const cur = platformBgMap()[pid] !== false;
      togglePlatformBgLocal(pid, !cur);
    });
    bindLyricScaleInput('#setLyricSizeInput');
    bindLyricScaleInput('#npLtSizeInput');
    $('#setLyricSizeDown').addEventListener('click', () => stepLyricSize(-1));
    $('#setLyricSizeUp').addEventListener('click', () => stepLyricSize(1));
    $('#setLyricTrans').addEventListener('click', () => toggleLyricTrans(state.settings.lyricTrans === false));
    $('#setLyricKaraoke').addEventListener('click', () => toggleLyricKaraoke(state.settings.lyricKaraoke === false));
    $('#setLyricRuby').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-ruby]');
      if (b) changeRubyMode(b.dataset.ruby);
    });
    $('#setDesktopLyric').addEventListener('click', () => toggleDesktopLyric(!state.settings.desktopLyric));
    $('#dlUnlockBtn').addEventListener('click', (e) => unlockDesktopLyric(e.currentTarget));
    {
      const placeEl = $('#setDlPlacement');
      if (placeEl) placeEl.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-place]');
        if (!b) return;
        if (b.dataset.place === dlPlacement()) return;
        setDlPlacement(b.dataset.place);
      });
      const fixedEl = $('#setDlFixed');
      if (fixedEl) fixedEl.addEventListener('click', () => setDlFixed(!(state.settings.desktopLyricFixed === true)));
    }
    // v5.15：桌面歌词字号（50%–140%，与歌词界面一致）、不透明度、本机字体
    $('#setDlScaleDown').addEventListener('click', () => stepDlScale(-1));
    $('#setDlScaleUp').addEventListener('click', () => stepDlScale(1));
    const dlScaleInput = $('#setDlScaleInput');
    if (dlScaleInput) {
      wireStepNumberInput(dlScaleInput, {
        min: 50,
        max: 140,
        step: 2,
        preview: (pct) => setDlScale(pct / 100, { save: false }),
        commit: (pct) => setDlScale(pct / 100, { save: true }),
        revert: syncDlControls,
      });
    }
    const dlOpRange = $('#setDlOpacityRange');
    if (dlOpRange) {
      dlOpRange.addEventListener('input', (e) => setDlOpacity(Number(e.target.value) / 100, { save: false }));
      dlOpRange.addEventListener('change', (e) => setDlOpacity(Number(e.target.value) / 100, { save: true }));
    }
    // v5.36：桌面歌词颜色（跟随封面 / 自定义取色）
    {
      const cm = $('#setDlColorMode');
      if (cm) cm.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-mode]');
        if (!b) return;
        const mode = b.dataset.mode === 'custom' ? 'custom' : 'cover';
        if (mode === dlColorMode()) return;
        setDlColor(mode, dlColorValue());
      });
      const ci = $('#setDlColor');
      if (ci) {
        ci.addEventListener('input', () => setDlColor('custom', ci.value, { save: false }));
        ci.addEventListener('change', () => setDlColor('custom', ci.value, { save: true }));
      }
      const sw = $('#setDlColorWrap');
      if (sw) sw.addEventListener('click', (e) => {
        // 点击色块时如果当前是「跟随封面」，顺手切到自定义
        if (dlColorMode() !== 'custom' && e.target !== ci) setDlColor('custom', dlColorValue(), { save: false });
      });
      // v5.59.3：保存 / 套用 / 删除歌词配色
      const lcSave = $('#setLyricColorSave');
      if (lcSave) lcSave.addEventListener('click', openSaveLyricColorDialog);
      const lcList = $('#setSavedLyricColors');
      if (lcList) {
        lcList.addEventListener('click', (e) => {
          const del = e.target.closest('[data-del-lyric-color]');
          if (del) { e.stopPropagation(); deleteSavedLyricColor(del.dataset.delLyricColor); return; }
          const chip = e.target.closest('[data-saved-lyric]');
          if (chip) applySavedLyricColor(chip.dataset.savedLyric);
        });
        lcList.addEventListener('keydown', (e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return;
          const chip = e.target.closest('[data-saved-lyric]');
          if (!chip || e.target.closest('button')) return;
          e.preventDefault();
          applySavedLyricColor(chip.dataset.savedLyric);
        });
      }
    }
    // v5.71：一键更新
    {
      const b = $('#upAuto');
      if (b) b.addEventListener('click', updateAuto);
      try {
        if (api.update && typeof api.update.onState === 'function') {
          api.update.onState((info) => { if (upState.busy) renderUpdatePanel(info); });
        }
      } catch { /* ignore */ }
    }
    // v5.53：全局字体 + 桌面歌词独立字体（共用一个本机字体选择器）
    {
      const openPop = (kind) => {
        const els = fontPickerEls(kind);
        if (!els || !els.btn || !els.pop) return;
        if (els.pop.hidden) openFontPop(kind);
        else closeFontPop(kind);
      };
      for (const kind of Object.keys(FONT_PICKERS)) {
        const els = fontPickerEls(kind);
        if (!els || !els.btn || !els.pop || !els.search || !els.list) continue;
        els.btn.addEventListener('click', (e) => {
          e.stopPropagation();
          openPop(kind);
        });
        els.pop.addEventListener('click', (e) => e.stopPropagation());
        els.search.addEventListener('input', () => renderFontList(kind, els.search.value));
        els.search.addEventListener('keydown', (e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            closeFontPop(kind);
            els.btn.focus();
          } else if (e.key === 'Enter') {
            e.preventDefault();
            const first = els.list.querySelector('.font-pick-item');
            if (first) chooseFromFontPicker(kind, first.dataset.font || '');
          }
        });
        els.list.addEventListener('click', (e) => {
          const item = e.target.closest('.font-pick-item');
          if (!item) return;
          chooseFromFontPicker(kind, item.dataset.font || '');
        });
      }
      const gfReset = $('#gfFontReset');
      if (gfReset) gfReset.addEventListener('click', () => changeUiFont(''));
      // v5.21：字体下拉挂在 body 上，窗口缩放 / 设置页滚动时重新贴合按钮位置
      const reposition = () => { for (const kind of Object.keys(FONT_PICKERS)) positionFontPop(kind); };
      window.addEventListener('resize', reposition);
      const setView = $('#view-settings');
      if (setView) setView.addEventListener('scroll', reposition, { passive: true });
    }
    // 搜索列表滚动到底部附近时自动加载下一页（v5.41：搜索已并入首页，滚动容器改为 #view-home）
    $('#view-home').addEventListener('scroll', () => {
      if (state.route !== 'search' || state.scope === 'all' || state.searching || state.searchMoreLoading) return;
      if (!state.searchHasMore || state.searchPage >= MAX_SEARCH_PAGES) return;
      const v = $('#view-home');
      if (v.scrollTop + v.clientHeight >= v.scrollHeight - 320) loadMoreResults();
    }, { passive: true });
    // v5.31：歌单列表滚动到底部附近时自动加载下一页（如哔哩哔哩收藏夹分页），防抖避免连续触发
    let plAutoLoadAt = 0;
    $('#view-playlist').addEventListener('scroll', () => {
      if (state.route !== 'playlist') return;
      const pl = state.playlist;
      if (!pl || pl.kind !== 'playlist' || !pl.more || pl.fetching || pl.loading) return;
      const v = $('#view-playlist');
      if (v.scrollTop + v.clientHeight < v.scrollHeight - 320) return;
      const now = Date.now();
      if (now - plAutoLoadAt < 450) return;
      plAutoLoadAt = now;
      fetchPlaylistSongs(true);
    }, { passive: true });
    $('#pbQueueBtn').addEventListener('click', () => toggleQueuePanel());
    $('#npQueueBtn').addEventListener('click', () => toggleQueuePanel(undefined, true));
    // 一起听 2.1：播放队列拖动排序（房主直接改本地队列，听众把拖放结果发给房主同步）
    {
      const clearQpDragClass = (list) => {
        if (!list) return;
        for (const el of list.querySelectorAll('.qp-item.dragging, .qp-item.drop-before, .qp-item.drop-after')) {
          el.classList.remove('dragging', 'drop-before', 'drop-after');
        }
      };
      for (const list of [$('#qpList'), $('#npQpList')]) {
        if (!list) continue;
        list.addEventListener('dragstart', (e) => {
          const item = e.target.closest && e.target.closest('.qp-item');
          if (!item || !list.contains(item)) return;
          const view = tgQueueView();
          if (!view.canReorder) { e.preventDefault(); return; }
          const from = Number(item.dataset.index);
          const song = view.songs[from];
          if (!song) { e.preventDefault(); return; }
          queueDragState = { list, from, uid: String(song.uid || '') };
          item.classList.add('dragging');
          try {
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', String(from));
          } catch { /* ignore */ }
        });
        list.addEventListener('dragover', (e) => {
          if (!queueDragState || queueDragState.list !== list) return;
          const item = e.target.closest && e.target.closest('.qp-item');
          if (!item || item.classList.contains('dragging')) return;
          e.preventDefault();
          try { e.dataTransfer.dropEffect = 'move'; } catch { /* ignore */ }
          const rect = item.getBoundingClientRect();
          const after = e.clientY > rect.top + rect.height / 2;
          for (const el of list.querySelectorAll('.qp-item.drop-before, .qp-item.drop-after')) el.classList.remove('drop-before', 'drop-after');
          item.classList.add(after ? 'drop-after' : 'drop-before');
        });
        list.addEventListener('drop', (e) => {
          if (!queueDragState || queueDragState.list !== list) return;
          e.preventDefault();
          const target = e.target.closest && e.target.closest('.qp-item');
          const stateDrag = queueDragState;
          queueDragState = null;
          clearQpDragClass(list);
          if (!target) return;
          const from = stateDrag.from;
          const j = Number(target.dataset.index);
          if (!Number.isInteger(from) || !Number.isInteger(j) || from === j) return;
          const rect = target.getBoundingClientRect();
          const after = e.clientY > rect.top + rect.height / 2;
          let insertAt = j + (after ? 1 : 0);
          if (from < insertAt) insertAt--;
          if (insertAt === from) return;
          const T = state.together;
          if (T.role === 'host') {
            if (tgHostMoveQueue(from, insertAt)) tgHostQueueChanged();
          } else if (T.role === 'guest') {
            tgGuestQueueMove(from, insertAt);
          }
        });
        list.addEventListener('dragend', () => {
          if (queueDragState && queueDragState.list === list) queueDragState = null;
          clearQpDragClass(list);
        });
      }
    }
    // v5.79：播放队列是非模态浮层 —— 点击软件窗口内队列以外的任意位置即收起（触发按钮除外，交给 click 切换）
    document.addEventListener('pointerdown', (e) => {
      if (!state.queueOpen) return;
      const t = e.target;
      if (!t || !t.closest) return;
      const inNp = !!state.npOpen;
      const panel = $(inNp ? '#npQueue' : '#queuePanel');
      if (panel && panel.contains(t)) return;
      if (t.closest(inNp ? '#npQueueBtn' : '#pbQueueBtn')) return;
      closeQueuePanel();
    }, true);
    $('#npMoreBtn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleNpMoreMenu();
    });
    // 点击菜单内任一功能后收起菜单（具体功能的点击处理先执行，例如音质需要读取按钮位置）
    $('#npMoreMenu')?.addEventListener('click', (e) => {
      if (e.target.closest('button')) closeNpMoreMenu();
    });
    // 点击窗口内其余地方关闭「更多」菜单
    document.addEventListener('pointerdown', (e) => {
      if (!npMoreMenuOpen()) return;
      if (e.target.closest('#npMoreMenu, #npMoreBtn')) return;
      closeNpMoreMenu();
    }, true);
    $('#npToolsBtn')?.addEventListener('click', () => toggleNpToolsPanel(undefined));
    $('#npToolsClose')?.addEventListener('click', () => toggleNpToolsPanel(false));
    $('#npToolsBackdrop')?.addEventListener('click', () => toggleNpToolsPanel(false));
  // v5.54：弹窗顶部滑块切换「歌词调节 / 音效调整」
  $('#npToolsTabs')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tools-tab]');
    if (!b) return;
    switchNpToolsTab(b.dataset.toolsTab);
  });
  $('#npToolsTabs')?.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const next = state.npToolsTab === 'fx' ? 'lyric' : 'fx';
    e.preventDefault();
    switchNpToolsTab(next);
    const b = $(`.np-tools-tab[data-tools-tab="${next}"]`);
    if (b) b.focus();
  });
    $('#qpClose').addEventListener('click', () => toggleQueuePanel(false));
    $('#npQpClose').addEventListener('click', () => toggleQueuePanel(false));
    for (const id of ['#pbVolBtn', '#npVolBtn']) $(id).addEventListener('click', toggleMute);
    $('#npDownload').addEventListener('click', () => {
      if (state.together.role === 'guest') {
        toast('正在一起听，下载歌曲请由房主在本机操作', 'info', null, 2400);
        return;
      }
      handleDownloadClick(state.current);
    });
    // v5.51：封面查看 / 下载（v5.88：点封面左上角 MV 控件改为打开看 MV，封面其余区域仍查看/下载封面）
    {
      const art = $('#npArt');
      const mvBadge = $('#npMvBadge');
      if (mvBadge) {
        const openMvFromBadge = () => {
          if (document.documentElement.dataset.coverMode === 'mv') {
            window.dispatchEvent(new CustomEvent('fairy-open-mv', { detail: {} }));
          }
        };
        mvBadge.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          openMvFromBadge();
        });
        mvBadge.addEventListener('keydown', (e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return;
          e.preventDefault();
          e.stopPropagation();
          openMvFromBadge();
        });
      }
      if (art) {
        art.addEventListener('click', (e) => {
          if (e.target && e.target.closest && e.target.closest('#npMvBadge')) return;
          e.preventDefault();
          coverViewerOpen();
        });
        art.addEventListener('keydown', (e) => {
          if (e.target !== art) return;
          if (e.key !== 'Enter' && e.key !== ' ') return;
          e.preventDefault();
          coverViewerOpen();
        });
      }
      $('#cvX')?.addEventListener('click', coverViewerClose);
      $('#cvBackdrop')?.addEventListener('click', coverViewerClose);
      $('#cvSave')?.addEventListener('click', coverViewerSave);
    }
    // v5.51：一起听弹窗
    {
      $('#npTogether')?.addEventListener('click', () => {
        const layer = $('#togetherLayer');
        if (layer && layer.classList.contains('open')) closeTogetherModal();
        else openTogetherModal();
      });
      $('#npTogetherChip')?.addEventListener('click', () => openTogetherModal());
      $('#sideTogether')?.addEventListener('click', () => openTogetherModal());
      $('#tgX')?.addEventListener('click', closeTogetherModal);
      $('#tgBackdrop')?.addEventListener('click', closeTogetherModal);
      $('#togetherLayer')?.addEventListener('change', (e) => {
        const sw = e.target.closest('[data-tg-setting]');
        if (sw && state.together.role === 'host') tgSetSetting(sw.dataset.tgSetting, sw.checked);
      });
      $('#togetherLayer')?.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.isComposing) return;
        if (e.target && e.target.id === 'tgChatInput') {
          e.preventDefault();
          if (tgSendChatMessage(e.target.value)) e.target.value = '';
        }
      });
      $('#togetherLayer')?.addEventListener('click', (e) => {
        const chatSend = e.target.closest('#tgChatSend');
        if (chatSend) {
          const inp = $('#tgChatInput');
          if (inp && tgSendChatMessage(inp.value)) { inp.value = ''; inp.focus(); }
          return;
        }
        const fr = e.target.closest('[data-invite-fid]');
        if (fr) {
          if (!fr.disabled) togetherInviteFriend(fr.dataset.inviteFid);
          return;
        }
        const voteBtn = e.target.closest('[data-tg-vote]');
        if (voteBtn) {
          e.stopPropagation();
          tgGuestToggleVote(voteBtn.dataset.tgVote);
          return;
        }
        const qrow = e.target.closest('[data-tg-queue]');
        if (qrow) {
          if (qrow.disabled) return;
          const idx = Number(qrow.dataset.tgQueue);
          if (!Number.isInteger(idx)) return;
          const T = state.together;
          // 自己当听众 DJ 时，点歌单直接在本地切到那首歌，不再把 playAt 发给房主被拒绝
          if (T.role === 'guest' && T.selfDj) {
            const qs = T.queue && Array.isArray(T.queue.songs) ? T.queue.songs.find((s) => Number(s.index) === idx) : null;
            let li = qs && qs.uid ? state.queue.findIndex((s) => s && String(s.uid) === String(qs.uid)) : -1;
            if (li < 0) li = idx;
            if (li < 0 || li >= state.queue.length) return;
            if (li === state.queueIndex && state.isPlaying) return;
            togetherGuestPlayOwn(state.queue, li);
            return;
          }
          if (T.role === 'guest') {
            if (!togetherGuestCanControl()) return;
            tgGuestSendControl('playAt', { index: idx });
            return;
          }
          if (T.role === 'host' && T.guestDj) { tgHostForwardToDj('playAt', { index: idx }); return; }
          if (T.role === 'host') {
            if (!Number.isInteger(idx) || idx < 0 || idx >= state.queue.length) return;
            if (idx === state.queueIndex) { if (!state.isPlaying) togglePlay(); }
            else { state.queueIndex = idx; state.autoSkip = 0; loadCurrent(true); }
            tgBroadcastSoon();
            const d = $('#tgDialog'); if (d) d.dataset.sig = '';
            renderTogetherModal();
          }
          return;
        }
        const t = e.target.closest('#tgCreate, #tgJoin, #tgLeave, #tgCopy, #tgRename, #tgRefreshPresence, #tgInviteJoin, #tgInviteDismiss, #tgTakeBack, #tgStopOwn, #tgSyncNow');
        if (!t) return;
        if (t.id === 'tgSyncNow') {
          const T = state.together;
          if (T.conn && T.conn.open) {
            try { T.conn.send({ t: 'sync-req' }); toast('已请房主补发当前歌曲与进度', 'info', null, 1800); } catch { toast('请稍后再试', 'info', null, 1600); }
          } else toast('当前线路不可用，正在自动重连', 'info', null, 1800);
          return;
        }
        if (t.id === 'tgTakeBack') { tgHostEndGuestDj('host-takeover', { restoreHost: true }); return; }
        if (t.id === 'tgStopOwn') { tgGuestStopOwn(); return; }
        if (t.id === 'tgCreate') { togetherHostStart(); return; }
        if (t.id === 'tgJoin') {
          const inp = $('#tgJoinCode');
          togetherGuestJoin(inp ? inp.value : '');
          return;
        }
        if (t.id === 'tgLeave') { togetherLeave(false); return; }
        if (t.id === 'tgRename') { openProfileDialog({}); return; }
        if (t.id === 'tgRefreshPresence') { refreshPresence(true); return; }
        if (t.id === 'tgInviteDismiss') {
          state.togetherInvite = null;
          const dlg = $('#tgDialog');
          if (dlg) dlg.dataset.sig = '';
          renderTogetherModal();
          return;
        }
        if (t.id === 'tgInviteJoin') {
          const inv = state.togetherInvite;
          if (!inv || !inv.room) return;
          if (state.together.role) {
            toast('你正在一起听房间里，先关闭当前房间再加入新邀请', 'info', null, 2800);
            return;
          }
          state.togetherInvite = null;
          togetherGuestJoin(inv.room);
          return;
        }
        if (t.id === 'tgCopy') {
          const code = state.together.room || '';
          if (!code) return;
          try { navigator.clipboard.writeText(code).then(() => toast(`已复制房间码 ${code}`, 'ok', null, 1800)).catch(() => toast(`房间码：${code}`, 'info', null, 3600)); } catch { toast(`房间码：${code}`, 'info', null, 3600); }
        }
      });
    }
    bindTogetherSecurityAndSyncEvents();
    // v5.51：Esc 关闭最上层弹窗（封面查看 / 一起听）
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const pf = $('#profileLayer');
      if (pf) {
        const canCancel = !!pf.querySelector('#pfCancel');
        if (canCancel) { e.stopPropagation(); e.preventDefault(); closeProfileDialog(); }
        return;
      }
      if (state.coverViewer.open) { e.stopPropagation(); coverViewerClose(); return; }
      const tl = $('#togetherLayer');
      if (tl && tl.classList.contains('open')) { e.stopPropagation(); closeTogetherModal(); }
    }, true);
    // v5.36：歌词页爱心旁的评论按钮 + 评论弹窗
    {
      const cb = $('#npComments');
      if (cb) cb.addEventListener('click', () => {
        if (cmtState.song) closeComments();
        else openComments(state.current);
      });
      const layer = $('#cmtLayer');
      if (layer) {
        layer.addEventListener('click', (e) => {
          if (e.target.closest('#cmtX') || e.target.id === 'cmtBackdrop') { closeComments(); return; }
          const tab = e.target.closest('.cmt-tab[data-tab]');
          if (tab) { setCmtTab(tab.dataset.tab); return; }
          if (e.target.closest('#cmtMore')) { loadComments(true); return; }
        });
      }
    }
    // v5.33：歌曲信息面板（爱心 / 下载旁的信息按钮）
    {
      const siBtn = $('#npInfo');
      if (siBtn) siBtn.addEventListener('click', () => { if (state.current) openSongInfo(state.current); });
      const siLayer = $('#songInfoLayer');
      if (siLayer) {
        siLayer.addEventListener('click', (e) => {
          const alBtn = e.target.closest('[data-si-album]');
          if (alBtn) {
            const kw = alBtn.dataset.siAlbum || '';
            closeSongInfo();
            if (kw) searchFromNowPlaying(kw, 'album');
            return;
          }
          if (e.target.closest('#siClose') || e.target.closest('#siX') || e.target.id === 'siBackdrop' || e.target.id === 'siDialog') { closeSongInfo(); return; }
          if (e.target.closest('#siCopy')) { copySongInfo(); return; }
        });
      }
    }
    // v5.92：分享歌曲（歌词页「更多 → 分享」）
    {
      const shareBtn = $('#npShare');
      if (shareBtn) shareBtn.addEventListener('click', () => openShare(state.current));
      const shLayer = $('#shareLayer');
      if (shLayer) {
        shLayer.addEventListener('click', (e) => {
          if (e.target.closest('#shX') || e.target.id === 'shBackdrop' || e.target.id === 'shDialog') { closeShare(); return; }
          if (e.target.closest('#shCopyText')) {
            const s = shareSong || state.current;
            if (s) copyShareText(shareTextFor(s), '分享文案已复制');
            return;
          }
          if (e.target.closest('#shCopyLink')) {
            const s = shareSong || state.current;
            const link = shareLinkFor(s);
            if (link) copyShareText(link, '歌曲链接已复制');
            return;
          }
          if (e.target.closest('#shOpen')) {
            const s = shareSong || state.current;
            const link = shareLinkFor(s);
            if (link && api && typeof api.openExternal === 'function') api.openExternal(link);
            return;
          }
        });
      }
    }
    // v5.33：首页手动刷新（刷新推荐内容）
    const homeRefreshBtn = $('#homeRefreshBtn');
    if (homeRefreshBtn) {
      homeRefreshBtn.addEventListener('click', () => {
        if (state.homeLoading) return;
        if (!loggedPlatforms().length) {
          toast('关联平台账号后会自动同步推荐内容', 'info', null, 2200);
          return;
        }
        homeRefreshBtn.disabled = true;
        homeRefreshBtn.classList.add('is-loading');
        state.homeLoading = false;
        state.homeError = '';
        loadHomeFeed(true);
        window.setTimeout(() => {
          homeRefreshBtn.disabled = false;
          homeRefreshBtn.classList.remove('is-loading');
        }, 5000);
      });
    }
    // 我的音乐 / 歌单（歌单在登录后自动同步，不再有手动刷新按钮）
    $('#plBack').addEventListener('click', () => {
      const pl = state.playlist;
      if (pl && pl.origin === 'favorites') {
        state.favDetailId = '';
        state.favView = 'albums';
        routeTo('favorites');
        return;
      }
      if (pl && pl.origin === 'search') {
        routeTo('search', state.scope || 'all');
        return;
      }
      if (pl && pl.origin === 'home') {
        routeTo('home');
        return;
      }
      if (pl) {
        if (pl.kind === 'artist') state.myTab = 'artists';
        else if (pl.kind === 'album') state.myTab = 'albums';
        else if (pl.backTab) state.myTab = pl.backTab;
        else state.myTab = 'playlists';
        if (pl.platform && U.PLATFORMS[pl.platform]) state.myPlatform = pl.platform;
      }
      routeTo('mymusic');
    });
    // v5.21：我的音乐 —— 歌单 / 歌手 / 专辑分类与网格 / 列表切换
    const myTabsEl = $('#myTabs');
    if (myTabsEl) {
      myTabsEl.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-mytab]');
        if (!b) return;
        const tab = b.dataset.mytab;
        if (tab === state.myTab) return;
        state.myTab = tab === 'artists' || tab === 'albums' ? tab : 'playlists';
        renderMyPlaylists();
        const box = $('#myPlaylists');
        if (box && state.myTab !== 'playlists') box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      });
    }
    // v5.32：我的音乐 → 歌手分类里的歌手搜索；v5.63：同一搜索框在专辑分类下搜索专辑
    const mySearchInput = (val) => {
      if (state.myTab === 'albums') onMyAlbumInput(val);
      else onMyArtistInput(val);
    };
    const mySearchSubmit = (kw) => {
      if (state.myTab === 'albums') runMyAlbumSearch(kw);
      else runMyArtistSearch(kw);
    };
    const myArtistInp = $('#myArtistSearch');
    if (myArtistInp) {
      myArtistInp.addEventListener('input', () => mySearchInput(myArtistInp.value));
      myArtistInp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          const kw = myArtistInp.value.trim();
          if (state.myTab === 'albums') state.myAlbumKw = myArtistInp.value;
          else state.myArtistKw = myArtistInp.value;
          if (kw) mySearchSubmit(kw);
        } else if (e.key === 'Escape') {
          myArtistInp.value = '';
          mySearchInput('');
          myArtistInp.blur();
        }
      });
    }
    const myArtistClr = $('#myArtistSearchClear');
    if (myArtistClr) {
      myArtistClr.addEventListener('click', () => {
        if (myArtistInp) { myArtistInp.value = ''; myArtistInp.focus(); }
        mySearchInput('');
      });
    }
    const myAlbumSortBtn = $('#myAlbumSortBtn');
    if (myAlbumSortBtn) myAlbumSortBtn.addEventListener('click', openMyAlbumSortMenu);
    const myViewEl = $('#myViewToggle');
    if (myViewEl) {
      myViewEl.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-myview]');
        if (!b) return;
        const v = b.dataset.myview === 'list' ? 'list' : 'grid';
        if (v === state.myView) return;
        state.myView = v;
        if (state.settings) state.settings.myView = v;
        api.settings.set({ myView: v }).catch(() => {});
        renderMyPlaylists();
      });
    }
    // v5.21：搜索结果类型（综合 / 歌曲 / 歌单 / 专辑）
    const searchTypesEl = $('#searchTypes');
    if (searchTypesEl) {
      searchTypesEl.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-stype]');
        if (!b) return;
        const t = b.dataset.stype;
        if (!SEARCH_TYPES.includes(t) || t === state.searchType) return;
        state.searchType = t;
        syncSearchTypeTabs();
        renderSearchBody();
        const viewEl = $('#view-home');
        if (viewEl) viewEl.scrollTo({ top: 0, behavior: 'smooth' });
      });
    }
    // v5.21：歌词页歌曲名 / 歌手名点击直接搜索；v5.63：专辑名点击进入专辑搜索结果
    for (const id of ['#npTitle', '#npArtist', '#npAlbum']) {
      const el = $(id);
      if (el) {
        el.addEventListener('click', () => {
          if (!el.classList.contains('is-searchable')) return;
          const kw = (el.dataset.kw || '').trim();
          if (kw) searchFromNowPlaying(kw, id === '#npAlbum' ? 'album' : 'all');
        });
      }
    }
    $('#plPlayAll').addEventListener('click', () => {
      const pl = state.playlist;
      const list = playlistViewSongs(pl);
      if (pl && list.length) playSongAt(list, 0);
    });
    $('#plShufflePlay').addEventListener('click', () => {
      const pl = state.playlist;
      const list = playlistViewSongs(pl);
      if (!pl || !list.length) return;
      if (!state.shuffle) toggleShuffle();
      const start = Math.floor(Math.random() * list.length);
      playSongAt(list, start);
    });
    $('#plSortBtn').addEventListener('click', openPlSortMenu);
    $('#plOnlyDl').addEventListener('click', togglePlOnlyDl);
    // v5.36：歌手歌曲排序（最受欢迎 / 最新）
    {
      const asEl = $('#plArtistSort');
      if (asEl) asEl.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-sort]');
        if (!b) return;
        const pl = state.playlist;
        if (!pl || pl.kind !== 'artist' || pl.artistSource !== 'platform') return;
        const next = b.dataset.sort === 'new' ? 'new' : 'hot';
        if ((pl.artistSort || 'hot') === next) return;
        if (pl.fetching) { toast('歌曲还在加载，请稍候再切换排序', 'info', null, 1800); return; }
        pl.artistSort = next;
        pl.songs = [];
        pl.loading = true;
        pl.error = '';
        syncPlTools(pl, []);
        fetchArtistSongs(false);
      });
    }
    $('#plShuffle').addEventListener('click', () => {
      const pl = state.playlist;
      if (pl && pl.kind === 'radio' && !pl.fetching) fetchPick(true);
    });
    $('#plOpenOfficial').addEventListener('click', () => {
      const pl = state.playlist;
      if (!pl) return;
      let url = '';
      if (pl.kind === 'album') {
        if (pl.platform === 'netease') url = `https://music.163.com/#/album?id=${encodeURIComponent(pl.id)}`;
        else if (pl.platform === 'qq') url = `https://y.qq.com/n/ryqq/albumDetail/${encodeURIComponent(pl.id)}`;
      } else {
        const urls = {
          netease: `https://music.163.com/#/playlist?id=${pl.id}`,
          qq: `https://y.qq.com/n/ryqq/playlist/${pl.id}`,
          kugou: `https://www.kugou.com/yy/special/single/${pl.id}.html`,
          bilibili: `https://space.bilibili.com/${acctOf('bilibili').uid || ''}/favlist?fid=${pl.id}`,
        };
        url = urls[pl.platform] || '';
      }
      if (url) api.openExternal(url);
    });
    // 账号弹窗
    $('#acctBackdrop').addEventListener('click', closeAccountModal);
    $('#acctDialog').addEventListener('click', (e) => {
      if (e.target.closest('#acctQr') && state.acctPlatform && !state.acctQrKey) startAcctQr(state.acctPlatform);
    });

    // 音量（主界面播放栏与沉浸歌词页底部快捷条共用）
    for (const id of ['#pbVolume', '#npVolume']) {
      const vol = $(id);
      if (!vol) continue;
      vol.addEventListener('input', () => setVolume(Number(vol.value) / 100));
      vol.addEventListener('change', () => setVolume(Number(vol.value) / 100, { persist: true }));
    }

    // 进度条
    for (const [seekId, curId] of [['#pbSeek', '#pbCur'], ['#npSeek', '#npCur']]) {
      const el = $(seekId);
      el.addEventListener('input', () => {
        state.seeking = true;
        const p = Number(el.value);
        el.style.setProperty('--p', `${p / 10}%`);
        $(curId).textContent = U.fmtTime((p / 1000) * (state.duration || 0));
      });
      el.addEventListener('change', () => {
        const p = Number(el.value) / 1000;
        state.seeking = false;
        if (state.duration > 0) seekTo(p * state.duration);
        else updateProgressUI();
      });
    }

    // 页面内按钮（直接用 id 绑定的）
    $('#dlOpenDir').addEventListener('click', () => api.downloads.openFolder());
    $('#dlTabs').addEventListener('click', (e) => {
      const b = e.target.closest('.dl-tab[data-dltab]');
      if (!b) return;
      const tab = b.dataset.dltab === 'done' ? 'done' : 'active';
      if (state.dlTab === tab) return;
      state.dlTab = tab;
      renderDownloads();
    });
    $('#setOpenDir').addEventListener('click', () => api.downloads.openFolder());
    $('#dlClear').addEventListener('click', () => api.downloads.clearFinished());
    $('#libOpenDir').addEventListener('click', () => api.downloads.openFolder());
    $('#libPlayAll').addEventListener('click', () => playSongAt(state.library.map((e) => e.song), 0));
    // v5.38：本地音乐页面操作
    {
      const LA = localApi();
      const on = (id, fn) => { const b = $(id); if (b) b.addEventListener('click', fn); };
      on('#localAddFolder', localPickFolders);
      on('#localRescan', localRescan);
      on('#localMatchMissing', localMatchMissing);
      on('#localPlayAll', () => {
        const songs = localFilteredSongs();
        if (!songs.length) return;
        rememberSongs(songs);
        playSongAt(songs, 0);
      });
      const lf = $('#localFilter');
      if (lf) lf.addEventListener('input', () => {
        state.local.filter = lf.value;
        clearTimeout(localFilterTimer);
        localFilterTimer = setTimeout(() => { if (state.route === 'local') renderLocal(); }, 120);
      });
      const lfold = $('#localFolders');
      if (lfold) lfold.addEventListener('click', (e) => {
        const rm = e.target.closest('[data-loc-rm]');
        if (rm) { e.stopPropagation(); localRemoveFolder(rm.dataset.locRm); return; }
        const chip = e.target.closest('[data-loc-folder]');
        if (chip) {
          if (msActive()) msExit();
          state.local.folder = chip.dataset.locFolder || 'all';
          renderLocal();
        }
      });
    }
    $('#favPlayAll').addEventListener('click', () => {
      const songs = currentFavDetailSongs();
      if (!songs.length) return;
      if (favDetailIsCustom()) playSongAt(songs, 0, { src: { type: 'playlist', id: 'local:' + state.favDetailId, name: currentFavDetailName(), platform: '' } });
      else playSongAt(songs, 0);
    });
    $('#favShufflePlay').addEventListener('click', () => {
      const songs = currentFavDetailSongs();
      if (!songs.length) return;
      if (!state.shuffle) toggleShuffle();
      if (favDetailIsCustom()) playSongAt(songs, Math.floor(Math.random() * songs.length), { src: { type: 'playlist', id: 'local:' + state.favDetailId, name: currentFavDetailName(), platform: '' } });
      else playSongAt(songs, Math.floor(Math.random() * songs.length));
    });
    // v5.59.3：我的歌 —— 新建歌单 / 返回 / 重命名 / 删除 / 网格列表切换
    {
      const newBtn = $('#favNewPl');
      if (newBtn) newBtn.addEventListener('click', () => openPlaylistEditor({}));
      const backBtn = $('#favBack');
      if (backBtn) backBtn.addEventListener('click', closeFavDetail);
      const renameBtn = $('#favRename');
      if (renameBtn) renameBtn.addEventListener('click', () => {
        const pl = localPlayObj(state.favDetailId);
        if (pl) openPlaylistEditor({ pl });
      });
      const delBtn = $('#favDelete');
      if (delBtn) delBtn.addEventListener('click', () => {
        const pl = localPlayObj(state.favDetailId);
        if (!pl) return;
        openConfirmDialog({
          title: '删除歌单',
          icon: 'trash',
          desc: `确定删除「${pl.name}」吗？歌单里的 ${((pl.songs || []).length)} 首歌会从歌单移除，但不会影响软件收藏和平台原歌单。`,
          confirmText: '删除歌单',
          onConfirm: () => deleteLocalPlaylist(pl.id),
        });
      });
      const viewToggle = $('#favViewToggle');
      if (viewToggle) viewToggle.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-favview]');
        if (!b) return;
        const v = b.dataset.favview === 'list' ? 'list' : b.dataset.favview === 'albums' ? 'albums' : 'grid';
        if (state.favView === v) return;
        state.favView = v;
        renderFavoritesIndex();
      });
      // v5.63：我的歌 · 专辑集合的搜索与排序
      const favAlbumInp = $('#favAlbumSearch');
      if (favAlbumInp) {
        favAlbumInp.addEventListener('input', () => {
          state.favAlbumKw = favAlbumInp.value;
          renderFavoritesIndex();
        });
        favAlbumInp.addEventListener('keydown', (e) => {
          if (e.key === 'Escape') {
            favAlbumInp.value = '';
            state.favAlbumKw = '';
            renderFavoritesIndex();
            favAlbumInp.blur();
          }
        });
      }
      const favAlbumClr = $('#favAlbumSearchClear');
      if (favAlbumClr) {
        favAlbumClr.addEventListener('click', () => {
          if (favAlbumInp) { favAlbumInp.value = ''; favAlbumInp.focus(); }
          state.favAlbumKw = '';
          renderFavoritesIndex();
        });
      }
      const favAlbumSortBtn = $('#favAlbumSortBtn');
      if (favAlbumSortBtn) {
        favAlbumSortBtn.addEventListener('click', () => {
          const rect = favAlbumSortBtn.getBoundingClientRect();
          const items = ALBUM_SORTS.map((s) => ({
            icon: s.id === 'count-desc' ? 'sliders' : s.id.startsWith('name') ? 'album' : 'user',
            label: s.label,
            checked: albumSortId(state.favAlbumSort) === s.id,
            fn: () => {
              const next = albumSortId(s.id);
              if (state.favAlbumSort === next) return;
              state.favAlbumSort = next;
              renderFavoritesIndex();
            },
          }));
          openMenu(Math.max(8, Math.min(rect.left, window.innerWidth - 220)), rect.bottom + 6, items);
        });
      }
      const layer = $('#lpLayer');
      if (layer) {
        layer.addEventListener('mousedown', (e) => {
          if (e.target === layer || e.target.id === 'lpBackdrop') closeLpDialog();
        });
        const x = $('#lpX');
        if (x) x.addEventListener('click', closeLpDialog);
      }
    }
    // v5.36：历史听歌页面操作
    {
      const hp = $('#histPlayAll');
      if (hp) hp.addEventListener('click', () => {
        const songs = historyFilteredSongs();
        if (songs.length) playSongAt(songs, 0, { src: { type: 'history', id: 'history', name: '历史听歌', platform: '' } });
      });
      const hc = $('#histClear');
      if (hc) hc.addEventListener('click', historyClearAll);
      const hm = $('#histMore');
      if (hm) hm.addEventListener('click', () => {
        state.historyLimit = (Number(state.historyLimit) || 120) + 120;
        renderHistory();
      });
      const hs = $('#histSrcSeg');
      if (hs) hs.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-key]');
        if (!b) return;
        state.historyFilter = b.dataset.key || 'all';
        state.historyLimit = 120;
        if (msActive()) msExit();
        renderHistory();
      });
    }
    // v5.60：听歌统计页面操作
    {
      const statsView = $('#view-stats');
      if (statsView) {
        statsView.addEventListener('click', (e) => {
          const rb = e.target.closest('#statsRange button[data-range]');
          if (rb) {
            const v = ['7d', '30d', 'all'].includes(rb.dataset.range) ? rb.dataset.range : '30d';
            if (state.statsRange === v) return;
            state.statsRange = v;
            renderStats();
            return;
          }
          const sb = e.target.closest('[data-st-song]');
          if (sb) {
            statsPlayFromCache(Number(sb.dataset.stSong));
            return;
          }
          if (e.target.closest('#statsPlayTop')) {
            if (statsTopSongsCache.length) statsPlayFromCache(0);
            return;
          }
          if (e.target.closest('#statsReset')) {
            statsResetAll();
            return;
          }
        });
      }
    }
    $('#setPickDir').addEventListener('click', async () => {
      try {
        const r = await api.settings.pickDir();
        if (r && r.ok && !r.canceled) {
          state.settings = { ...state.settings, ...r.settings };
          renderSettings();
          toast('下载目录已更新', 'ok', null, 2000);
        }
      } catch (err) {
        toast('无法更改下载目录', 'err');
      }
    });
    $('#setTheme').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-theme]');
      if (b) changeTheme(b.dataset.theme);
    });
    document.addEventListener('click', (e) => {
      const b = e.target.closest('[data-glass-tint]');
      if (!b) return;
      state.settings.glassTint = b.dataset.glassTint;
      syncGlassTintUi();
      persistSettings({ glassTint: state.settings.glassTint });
    });
    // v5.38：主题风格（液态玻璃 / 插件主题 / Poweramp 皮肤）
    {
      const ts = $('#setThemeStyles');
      if (ts) ts.addEventListener('click', (e) => {
        const b = e.target.closest('[data-theme-style]');
        if (b) changeThemeStyle(b.dataset.themeStyle);
      });
      // v5.58：扁平风皮肤切换 / 导入 / 移除
      const fsp = $('#flatSkinPanel');
      if (fsp) {
        fsp.addEventListener('click', (e) => {
          const rm = e.target.closest('[data-flat-remove]');
          if (rm) { e.stopPropagation(); removeFlatSkin(rm.dataset.flatRemove); return; }
          if (e.target.closest('#flatSkinImport')) { e.stopPropagation(); importFlatSkin(); return; }
          const card = e.target.closest('[data-flat-skin]');
          if (card) changeFlatSkin(card.dataset.flatSkin);
        });
        fsp.addEventListener('keydown', (e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return;
          const card = e.target.closest('[data-flat-skin]');
          if (!card || e.target.closest('button')) return;
          e.preventDefault();
          changeFlatSkin(card.dataset.flatSkin);
        });
      }
    }

    // v5.27：歌词页右侧列表栏内的调节项（翻译 / 逐字 / 注音 / 字号 / 桌面歌词）
    const npFocusBtn = $('#npFocusBtn');
    if (npFocusBtn) npFocusBtn.addEventListener('click', () => setNpFocus(true));
    const npSide = $('#npToolsPanel');
    if (npSide) {
      npSide.addEventListener('click', (e) => {
        const btn = e.target.closest('button');
        if (!btn) return;
        if (btn.id === 'npLtTrans') toggleLyricTrans(!(state.settings.lyricTrans !== false));
        else if (btn.id === 'npLtKaraoke') toggleLyricKaraoke(!(state.settings.lyricKaraoke !== false));
        else if (btn.id === 'npLtSizeDown') stepLyricSize(-1);
        else if (btn.id === 'npLtSizeUp') stepLyricSize(1);
        else if (btn.dataset.ruby) changeRubyMode(btn.dataset.ruby);
        else if (btn.dataset.lines) changeLyricViewLines(btn.dataset.lines);
      });
    }

    // v5.36：多选 —— 各列表的多选入口 + 底部多选操作条
    {
      const enter = (key, btn) => {
        if (msActive() && state.ms.src === key) { msExit(); return; }
        const view = btn ? btn.closest('.view') : null;
        const listEl = view ? view.querySelector('.song-list') : null;
        msEnter(key, listEl);
      };
      const bindSel = (id, key) => {
        const b = $(id);
        if (b) b.addEventListener('click', () => enter(key, b));
      };
      bindSel('#libSelect', 'library');
      bindSel('#localSelect', 'local');
      {
        const fb = $('#favSelect');
        if (fb) fb.addEventListener('click', () => enter(favDetailIsCustom() ? 'localpl' : 'favorites', fb));
      }
      bindSel('#histSelect', 'history');
      bindSel('#plSelectBtn', 'playlist');
      const on = (id, fn) => {
        const b = $(id);
        if (b) b.addEventListener('click', fn);
      };
      on('#msAll', msSelectAll);
      on('#msPlay', msBatchPlay);
      on('#msDownload', msBatchDownload);
      on('#msFav', msBatchFav);
      on('#msAddPl', () => {
        const songs = msSelectedSongs();
        if (!songs.length) { toast('请先选择歌曲', 'info', null, 1800); return; }
        openAddToPlaylistDialog(songs);
      });
      on('#msRemove', msBatchRemove);
      on('#msCancel', msExit);
    }

    // v5.20：歌词页悬浮控件 15s 自动淡出——任意指针 / 滚轮 / 聚焦活动都会重新计时并唤回；右缘透明条负责唤回
    {
      const npEl = $('#nowplaying');
      if (npEl) {
        npEl.addEventListener('pointermove', noteNpChromeActivity, { passive: true });
        npEl.addEventListener('pointerdown', () => { if (state.npOpen) wakeNpChrome(); }, { passive: true });
        npEl.addEventListener('wheel', noteNpChromeActivity, { passive: true });
        npEl.addEventListener('focusin', () => { if (state.npOpen) wakeNpChrome(); });
      }
      const strip = $('#npEdgeStrip');
      if (strip) {
        const wakeFromStrip = () => {
          if (!state.npOpen) return;
          wakeNpChrome();
          const np = $('#nowplaying');
          if (np && np.classList.contains('np-side-idle')) wakeNpSideDock();
        };
        strip.addEventListener('pointerenter', wakeFromStrip);
        strip.addEventListener('click', wakeFromStrip);
      }
      // v5.63：右侧控件保持可见时，鼠标停在控件上 / 键盘聚焦会延后吸附，离开后重新计 5s
      const sideDock = $('#npSideDock');
      if (sideDock) {
        const hold = () => {
          if (!state.npOpen) return;
          const np = $('#nowplaying');
          if (np && np.classList.contains('np-side-idle')) return;
          scheduleNpSideDock(NP_SIDE_IDLE_MS);
        };
        sideDock.addEventListener('pointerenter', hold);
        sideDock.addEventListener('pointerleave', hold);
        sideDock.addEventListener('focusin', hold);
        sideDock.addEventListener('focusout', hold);
      }
    }

    // 音质矩阵：分平台页面切换 / 在线播放音质 / 下载音质
    $('#setQualityPlatform').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-qp]');
      if (b) changeQualityPlatform(b.dataset.qp);
    });
    $('#setQuality').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-quality]');
      if (b) changeQuality(b.dataset.quality);
    });
    $('#setDownloadQuality').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-dq]');
      if (b) changeDownloadQuality(b.dataset.dq);
    });

    // 桌面歌词悬浮窗回报的状态与控制
    if (api.desktopLyric) {
      api.desktopLyric.onAction((action) => onDesktopAction(action));
      api.desktopLyric.onAux((aux) => {
        if (!aux) return;
        if (typeof aux.accel === 'string' && aux.accel) applyDlAccel(aux.accel);
        let changed = false;
        if (typeof aux.locked === 'boolean' && state.settings.desktopLyricLock !== aux.locked) {
          state.settings.desktopLyricLock = aux.locked;
          changed = true;
        }
        if (aux.size && ['sm', 'md', 'lg'].includes(aux.size) && state.settings.desktopLyricSize !== aux.size) {
          state.settings.desktopLyricSize = aux.size;
          changed = true;
        }
        if (aux.scale !== undefined) {
          const sc = clampDlScale(aux.scale);
          if (Math.abs(dlScale() - sc) > 1e-6) {
            state.settings.desktopLyricScale = sc;
            changed = true;
          }
        }
        if (aux.opacity !== undefined) {
          const op = clampDlOpacity(aux.opacity);
          if (Math.abs(dlOpacity() - op) > 1e-6) {
            state.settings.desktopLyricOpacity = op;
            changed = true;
          }
        }
        if (typeof aux.font === 'string' && desktopLyricFontName() !== cleanFontName(aux.font)) {
          state.settings.desktopLyricFont = cleanFontName(aux.font);
          changed = true;
        }
        if (typeof aux.placement === 'string' && ['center', 'top', 'bottom', 'custom'].includes(aux.placement) && state.settings.desktopLyricPlacement !== aux.placement) {
          state.settings.desktopLyricPlacement = aux.placement;
          changed = true;
        }
        if (typeof aux.fixed === 'boolean' && (state.settings.desktopLyricFixed === true) !== aux.fixed) {
          state.settings.desktopLyricFixed = aux.fixed;
          changed = true;
        }
        if (changed) {
          renderDesktopLyricSettings();
          pushDesktopLyric(true);
        }
      });
      api.desktopLyric.onClosed(() => {
        state.settings.desktopLyric = false;
        state.settings.desktopLyricLock = false;
        renderDesktopLyricSettings();
      });
    }

    // 音效：开关 + 调音台内控件统一由 bindFxEvents($('#setFxDeck')) 绑定（v5.54）
    $('#setEqToggle').addEventListener('click', () => setEqEnabled(!ensureEq().enabled));

    // 音频输出
    $('#setDeviceBtn').addEventListener('click', () => openDeviceMenu());
    // v6.0：点击播放栏输出设备胶囊可直接切换设备
    const pbDevBtn = $('#pbDevice');
    if (pbDevBtn) pbDevBtn.addEventListener('click', (e) => { e.stopPropagation(); openDeviceMenu(pbDevBtn); });
    const setChLayoutEl = $('#setChannelLayout');
    if (setChLayoutEl) {
      setChLayoutEl.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-ch]');
        if (b) setChannelLayout(b.dataset.ch);
      });
    }
    $('#setExclusive').addEventListener('click', () => toggleExclusive(!state.settings.exclusive));
    // v5.31：壁纸引擎联动
    const setWeMirrorEl = $('#setWeMirror');
    if (setWeMirrorEl) setWeMirrorEl.addEventListener('click', () => toggleWeMirror(state.settings.weMirror === false));
    const setMirrorBtnEl = $('#setMirrorBtn');
    if (setMirrorBtnEl) setMirrorBtnEl.addEventListener('click', openMirrorMenu);

    // 全局点击代理：data-act 按钮 + 歌曲行
    // v5.39：列表行心形——短按１次＝软件收藏（黄），短按２次（双击）＝平台喜欢（红），按住 0.5s＝两者都有（绿）
    let rowFavPress = null;
    document.addEventListener('pointerdown', (e) => {
      const b = e.target && e.target.closest ? e.target.closest('.row-fav') : null;
      if (!b) return;
      if (e.button !== undefined && e.button !== 0) return;
      const row = b.closest('.song-row');
      if (!row) return;
      const st = { b, row, x: e.clientX, y: e.clientY, timer: 0 };
      st.timer = setTimeout(() => {
        if (rowFavPress !== st) return;
        rowFavPress = null;
        rowFavLongAt = Date.now();
        b.classList.remove('like-bounce');
        void b.offsetWidth;
        b.classList.add('like-bounce');
        setTimeout(() => b.classList.remove('like-bounce'), 560);
        const song = songOfRow(row);
        if (!song) return;
        Promise.resolve(toggleBothLike(song)).then(() => refreshRow(row));
      }, 520);
      rowFavPress = st;
    }, true);
    document.addEventListener('pointermove', (e) => {
      if (!rowFavPress) return;
      if (Math.abs(e.clientX - rowFavPress.x) > 8 || Math.abs(e.clientY - rowFavPress.y) > 8) {
        clearTimeout(rowFavPress.timer);
        rowFavPress = null;
      }
    }, true);
    const endRowFavPress = () => {
      if (!rowFavPress) return;
      clearTimeout(rowFavPress.timer);
      rowFavPress = null;
    };
    document.addEventListener('pointerup', endRowFavPress, true);
    document.addEventListener('pointercancel', endRowFavPress, true);
    document.addEventListener('pointerleave', endRowFavPress, true);

    document.addEventListener('click', (e) => {
      // v5.36：多选模式下，点击已进入多选的列表中的整行（操作区除外）＝切换选中
      if (msActive()) {
        const msRow = e.target.closest('.song-row');
        if (msRow && msRow.closest('.song-list.ms-on') && !e.target.closest('.row-actions') && !e.target.closest('.ms-check')) {
          msToggleRow(msRow);
          return;
        }
      }
      const qpVote = e.target.closest('.qp-vote[data-tg-vote]');
      if (qpVote) {
        e.preventDefault();
        e.stopPropagation();
        tgGuestToggleVote(qpVote.dataset.tgVote);
        return;
      }
      const actEl = e.target.closest('[data-act]');
      if (actEl) {
        handleAct(actEl, e);
        return;
      }
      const row = e.target.closest('.song-row');
      if (row) {
        const list = row.parentElement ? row.parentElement.__songs : null;
        const idx = Number(row.dataset.index);
        if (!list || !list[idx]) return;
        if (state.current && state.current.uid === list[idx].uid) togglePlay();
        else playSongAt(list, idx);
      }
    });

    const npRestoreBtn = $('#npRestoreBtn');
    if (npRestoreBtn) npRestoreBtn.addEventListener('click', () => setNpFocus(false));
    const brandUserBtn = $('#brandUser');
    if (brandUserBtn) brandUserBtn.addEventListener('click', (e) => { e.stopPropagation(); openProfileDialog({}); });

    $('#menuLayer').addEventListener('click', closeMenu);

    // 点击字体选择器以外的区域时收起下拉面板
    document.addEventListener('click', (e) => {
      for (const kind of Object.keys(FONT_PICKERS)) {
        const els = fontPickerEls(kind);
        if (!els || !els.pop || els.pop.hidden) continue;
        const inside = (els.pick && els.pick.contains(e.target)) || (els.pop && els.pop.contains(e.target)) || (els.btn && els.btn.contains(e.target));
        if (!inside) closeFontPop(kind);
      }
    });

    // 键盘快捷键
    window.addEventListener('keydown', (e) => {
      if (state.npOpen) wakeNpChrome();
      const tag = (e.target && e.target.tagName ? e.target.tagName : '').toLowerCase();
      const typing = tag === 'input' || tag === 'textarea';
      if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'f')) {
        e.preventDefault();
        if (state.route !== 'search') routeTo('search', state.scope || 'all');
        const inp = $('#searchInput');
        inp.focus();
        inp.select();
        return;
      }
      if (e.key === 'Escape') {
        if (npMoreMenuOpen()) {
          closeNpMoreMenu();
          return;
        }
        const lpL = $('#lpLayer');
        if (lpL && lpL.classList.contains('open')) {
          closeLpDialog();
          return;
        }
        const cmtL = $('#cmtLayer');
        if (cmtL && cmtL.classList.contains('open')) {
          closeComments();
          return;
        }
        if (msActive()) {
          msExit();
          return;
        }
        const shL = $('#shareLayer');
        if (shL && shL.classList.contains('open')) {
          closeShare();
          return;
        }
        const siL = $('#songInfoLayer');
        if (siL && siL.classList.contains('open')) {
          closeSongInfo();
          return;
        }
        const dlpL = $('#dlPickLayer');
        if (dlpL && dlpL.classList.contains('open')) {
          closeDownloadPicker();
          return;
        }
        if ($('#accountLayer').classList.contains('open')) {
          closeAccountModal();
          return;
        }
        if ($('#menuLayer').classList.contains('open')) {
          closeMenu();
          return;
        }
        if (state.npOpen && state.npToolsOpen) {
          setNpToolsOpen(false);
          return;
        }
        if (state.npOpen && state.npToolsPanelOpen) {
          toggleNpToolsPanel(false);
          return;
        }
        if (state.npOpen && state.npFocus) {
          setNpFocus(false);
          return;
        }
        if (state.queueOpen) {
          toggleQueuePanel(false);
          return;
        }
        if (state.npOpen) {
          closeNowPlaying();
          return;
        }
        if (state.navEditing) {
          setNavEditing(false);
          return;
        }
        if (typing) e.target.blur();
        return;
      }
      if (typing || (e.target && e.target.closest && e.target.closest('.popmenu'))) return;
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'ArrowRight') {
        if (state.currentStream) {
          e.preventDefault();
          seekTo(Math.min(state.duration || 0, currentPos() + 5));
        }
      } else if (e.key === 'ArrowLeft') {
        if (state.currentStream) {
          e.preventDefault();
          seekTo(Math.max(0, currentPos() - 5));
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setVolume((state.muted ? 0 : clamp01(state.settings.volume)) + 0.05, { persist: true });
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setVolume((state.muted ? 0 : clamp01(state.settings.volume)) - 0.05, { persist: true });
      }
    });

    window.addEventListener('resize', () => {
      if (state.npOpen) state.lyricView.realign();
      if (state.npOpen && state.npFocus) schedulePlaceWaveHud();
      if (state.npOpen) wakeNpChrome();
      syncHomeCarousels();
    });

    // 封面加载失败时替换为占位图
    document.addEventListener('error', (e) => {
      const el = e.target;
      if (el && el.tagName === 'IMG' && el.dataset && el.dataset.fallback) {
        el.dataset.fallback = '';
        el.src = U.PLACEHOLDER;
      }
    }, true);

    mqDark.addEventListener('change', () => {
      if (state.settings.theme === 'auto') applyTheme();
    });

    bindAudio();
  }

  function songOfRow(row) {
    if (!row) return null;
    const list = row.parentElement ? row.parentElement.__songs : null;
    const idx = Number(row.dataset.index);
    if (list && list[idx]) return list[idx];
    return state.songIndex.get(row.dataset.uid) || null;
  }

  async function handleAct(actEl, e) {
    const act = actEl.dataset.act;
    const row = actEl.closest('.song-row');
    const list = row && row.parentElement ? row.parentElement.__songs : null;
    const idx = row ? Number(row.dataset.index) : -1;
    const song = row ? (list && list[idx]) || state.songIndex.get(row.dataset.uid) : null;

    switch (act) {
      case 'ms-check': {
        if (msActive() && row) msToggleRow(row);
        return;
      }
      /* ----- v5.38：本地音乐 ----- */
      case 'local-add':
        localPickFolders();
        return;
      case 'local-rescan':
        localRescan();
        return;
      case 'local-match-missing':
        localMatchMissing();
        return;
      case 'row-play': {
        if (!song) return;
        if (state.current && state.current.uid === song.uid) togglePlay();
        else if (list && list[idx]) playSongAt(list, idx);
        return;
      }
      case 'fav':
        // v5.39：与播放栏心形一致——短按１次=软件收藏(黄)，短按２次=平台我喜欢(红)，长按=两者都有(绿)
        if (Date.now() - rowFavLongAt < 700) return;
        if (song) queueRowHeartClick(song, row);
        return;
      case 'like':
        if (song) togglePlatformLike(song);
        return;
      case 'dl':
        if (song) handleDownloadClick(song);
        return;
      case 'more': {
        if (!song) return;
        e.stopPropagation();
        openSongMenu(song, list, idx, actEl.getBoundingClientRect());
        return;
      }
      case 'chip': {
        const kw = actEl.dataset.kw || '';
        submitSearch(kw);
        return;
      }
      case 'clear-recent-search':
        api.db.recentSearchClear().then((r) => {
          if (r && r.ok) {
            state.settings.recentSearches = r.recentSearches || [];
            if (state.route === 'search' && !state.keyword.trim()) renderSearchBody();
            if (sug.open) renderSuggestPanel();
          }
        }).catch(() => {});
        return;
      case 'retry-search':
        state.cache.delete(`${state.scope}|${state.lastQuery}`);
        runSearch(state.lastQuery || state.keyword);
        return;
      case 'search-more':
        loadMoreResults();
        return;
      case 'scope-more':
        setScope(actEl.dataset.platform);
        return;
      case 'scope-pick': {
        // 搜索首页的平台入口卡片：切到该平台的搜索；已经是当前平台时只把焦点交还搜索框
        const p = actEl.dataset.platform;
        if (U.PLATFORMS[p]) {
          if (state.scope === p) $('#searchInput').focus();
          else setScope(p);
        }
        return;
      }
      case 'maybe-refresh':
        loadMaybeLike(true);
        return;
      /* ----- v5.33：首页 ----- */
      case 'home-sync-toggle':
        toggleHomeSync();
        return;
      case 'home-carousel-scroll':
        scrollHomeCarousel(actEl);
        return;
      case 'home-open-plat': {
        const p = actEl.dataset.platform;
        if (U.PLATFORMS[p]) {
          state.myPlatform = p;
          routeTo('mymusic');
        }
        return;
      }
      case 'home-retry':
        state.homeError = '';
        state.homeFeed = null;
        state.homeLoading = false;
        loadHomeFeed(true);
        return;
      case 'home-continue-toggle':
        if (state.current) togglePlay();
        return;
      case 'home-next':
        nextTrack();
        return;
      case 'home-open-np':
        if (state.current) openNowPlaying();
        return;
      case 'home-recent-play': {
        const rec = homeRecentList();
        const i = Number(actEl.dataset.index);
        if (rec[i]) {
          rememberSongs(rec);
          playSongAt(rec, i);
        }
        return;
      }
      case 'home-radar-play': {
        const r = state.homeFeed && state.homeFeed.radar;
        if (r && r.songs && r.songs.length) {
          rememberSongs(r.songs);
          playSongAt(r.songs, 0);
        }
        return;
      }
      case 'home-radar-open': {
        const r = state.homeFeed && state.homeFeed.radar;
        openPick((r && r.platform) || 'netease', 'radar', null, 'home');
        return;
      }
      case 'home-radar-pl': {
        const pls = (state.homeFeed && state.homeFeed.radarPlaylists) || [];
        const pl = pls[Number(actEl.dataset.index)];
        if (pl) openPlaylist('netease', pl.id, { origin: 'home', meta: pl });
        return;
      }
      case 'home-daily-play': {
        const p = actEl.dataset.platform;
        const d = ((state.homeFeed && state.homeFeed.daily) || []).find((x) => x.platform === p);
        if (d && d.songs && d.songs.length) {
          rememberSongs(d.songs);
          playSongAt(d.songs, 0);
        }
        return;
      }
      case 'home-daily-track': {
        const p = actEl.dataset.platform;
        const i = Number(actEl.dataset.index) || 0;
        const d = ((state.homeFeed && state.homeFeed.daily) || []).find((x) => x.platform === p);
        if (d && d.songs && d.songs[i]) {
          rememberSongs(d.songs);
          playSongAt(d.songs, i);
        }
        return;
      }
      case 'home-daily-open':
        openPick(actEl.dataset.platform, 'daily', null, 'home');
        return;
      case 'home-radio-open':
        openPick(actEl.dataset.platform || homeRadioPlatform() || 'netease', 'radio', null, 'home');
        return;
      case 'open-repo':
        if (api && typeof api.openExternal === 'function') api.openExternal('https://github.com/janey233/Fairy-Music');
        return;
      case 'maybe-artist': {
        const p = actEl.dataset.platform || 'netease';
        const name = actEl.dataset.name || '';
        const id = actEl.dataset.id || '';
        if (!name) return;
        if (id) {
          openArtist(
            p,
            id,
            {
              name,
              cover: actEl.dataset.cover || '',
              alias: actEl.dataset.alias || '',
              songCount: Number(actEl.dataset.songcount) || 0,
              albumCount: Number(actEl.dataset.albumcount) || 0,
            },
            { origin: 'search' }
          );
        } else {
          const input = $('#searchInput');
          if (input) input.value = name;
          state.keyword = name;
          state.searchType = 'artist';
          state.scope = 'all';
          syncSearchTypeTabs();
          const clear = $('#searchClear');
          if (clear) clear.hidden = false;
          $$('#scopes button').forEach((b) => b.classList.toggle('active', b.dataset.scope === 'all'));
          runSearch(name);
        }
        return;
      }
      case 'queue-jump': {
        const local = Number(actEl.dataset.index);
        const abs = Number(actEl.dataset.abs);
        const T = state.together;
        if (T.role === 'guest' && !T.selfDj) {
          if (!T.connected || T.hostOffline) { toast('正在等待与房主重新同步，请稍候', 'info', null, 2000); return; }
          if (T.settings && T.settings.allowMemberControl === false) { toast('房主已关闭成员控制', 'info', null, 2000); return; }
          if (T.settings && T.settings.shareQueue === false) { toast('房主未开启共享播放队列', 'info', null, 2200); return; }
          const idx = Number.isInteger(abs) && !Number.isNaN(abs) ? abs : local;
          const curAbs = T.queue && T.queue.share ? Number(T.queue.index) : state.queueIndex;
          if (idx === curAbs) tgGuestSendControl('toggle');
          else tgGuestSendControl('playAt', { index: idx });
          return;
        }
        if (T.role === 'host' && T.guestDj) {
          const idx = Number.isInteger(abs) && !Number.isNaN(abs) ? abs : local;
          const curAbs = T.queue && T.queue.songs ? Number(T.queue.index) : -1;
          tgHostForwardToDj(idx === curAbs ? 'toggle' : 'playAt', idx === curAbs ? null : { index: idx });
          return;
        }
        if (!state.queue[local]) return;
        if (local === state.queueIndex) togglePlay();
        else {
          state.queueIndex = local;
          state.autoSkip = 0;
          loadCurrent(true);
        }
        return;
      }
      case 'task-pause':
        api.downloads.pause(actEl.dataset.id);
        return;
      case 'task-resume':
        api.downloads.resume(actEl.dataset.id);
        return;
      case 'task-cancel':
        api.downloads.cancel(actEl.dataset.id);
        return;
      case 'task-retry':
        api.downloads.retry(actEl.dataset.id);
        return;
      case 'task-remove':
        api.downloads.remove(actEl.dataset.id);
        return;
      case 'task-open': {
        const t = state.tasks.find((x) => x.id === actEl.dataset.id);
        if (t) api.downloads.openFolder(t.filePath);
        return;
      }
      case 'task-play': {
        const t = state.tasks.find((x) => x.id === actEl.dataset.id);
        if (t && t.song) playDownloaded(t.song.uid);
        return;
      }
      case 'acct-open': {
        openAccountModal(actEl.dataset.platform);
        return;
      }
      case 'acct-logout':
        logoutAccount(actEl.dataset.platform);
        return;
      case 'acct-close':
        closeAccountModal();
        return;
      case 'acct-mode': {
        const want = actEl.dataset.mode;
        if (want === 'back') {
          pairReset(false);
          stopAcctPoll();
          state.acctRelink = false;
          state.acctQrKey = '';
          const curB = acctOf(state.acctPlatform);
          const infB = PLATFORM_ACCOUNT_INFO[state.acctPlatform] || {};
          state.acctMode = curB && curB.loggedIn ? 'qr' : (infB.methods && infB.methods.includes('enable') ? 'enable' : infB.web ? 'web' : infB.methods && infB.methods.includes('qr') ? 'qr' : 'cookie');
          renderAccountModal();
          return;
        }
        pairReset(false);
        stopAcctPoll();
        state.acctQrKey = '';
        const cur = acctOf(state.acctPlatform);
        if (want === 'share' || want === 'recv') {
          state.acctMode = want;
          // 已登录设备点「多设备登录」仍停留在已关联摘要页上的发送入口；未登录设备保持未关联
          state.acctRelink = false;
          renderAccountModal();
          return;
        }
        const mode = want === 'cookie' || want === 'web' ? want : 'qr';
        state.acctMode = mode;
        // 已关联状态下点「重新登录 / 重新扫码 / 重新粘贴」时，切到表单视图而不是继续停在已关联页
        if (cur && cur.loggedIn) state.acctRelink = true;
        renderAccountModal();
        return;
      }
      case 'pair-send':
        pairSendStart();
        return;
      case 'pair-recv': {
        const inp = $('#pairCodeInput');
        pairRecvStart(inp ? inp.value : '');
        return;
      }
      case 'pair-cancel':
        pairReset(false);
        renderAccountModal();
        return;
      case 'acct-web-login':
        webLoginAccount(actEl.dataset.platform);
        return;
      case 'acct-enable':
        enableAccount(actEl.dataset.platform);
        return;
      case 'acct-cookie-submit':
        submitAcctCookie();
        return;
      case 'my-refresh':
        loadMyPlaylists(true);
        return;
      case 'pl-open':
        openPlaylist(actEl.dataset.platform, actEl.dataset.id, { origin: actEl.dataset.origin || 'mymusic' });
        return;
      case 'lp-open':
        openFavDetail(actEl.dataset.id || '__favorites__');
        return;
      case 'lp-new':
        openPlaylistEditor({});
        return;
      case 'ext-playlist': {
        const plMeta = state.extMeta.playlist.get(actEl.dataset.ext);
        if (!plMeta) return;
        openPlaylist(plMeta.platform, plMeta.id, { origin: 'search', meta: plMeta });
        return;
      }
      case 'ext-album': {
        const alMeta = state.extMeta.album.get(actEl.dataset.ext);
        if (!alMeta) return;
        if (state.route === 'mymusic') { state.myTab = 'albums'; openAlbum(alMeta.platform, alMeta.id, alMeta, { origin: 'mymusic' }); }
        else openAlbum(alMeta.platform, alMeta.id, alMeta);
        return;
      }
      case 'ext-artist': {
        const arMeta = state.extMeta.artist.get(actEl.dataset.ext);
        if (!arMeta) return;
        openArtist(arMeta.platform, arMeta.id, arMeta, { origin: state.route === 'mymusic' ? 'mymusic' : 'search' });
        return;
      }
      case 'my-artist-ext-retry':
        if (state.myArtistKw && state.myArtistKw.trim()) runMyArtistSearch(state.myArtistKw.trim());
        return;
      case 'my-artist-go-global': {
        const kw = (state.myArtistKw || '').trim();
        if (!kw) return;
        const inp = $('#searchInput');
        if (inp) inp.value = kw;
        state.keyword = kw;
        state.searchType = 'artist';
        state.scope = 'all';
        if (state.route !== 'search') {
          routeTo('search', 'all');
        } else {
          syncSearchTypeTabs();
          runSearch(kw);
        }
        return;
      }
      case 'my-album-ext-retry':
        if (state.myAlbumKw && state.myAlbumKw.trim()) runMyAlbumSearch(state.myAlbumKw.trim());
        return;
      case 'my-album-go-global': {
        const kw = (state.myAlbumKw || '').trim();
        if (!kw) return;
        const inp = $('#searchInput');
        if (inp) inp.value = kw;
        state.keyword = kw;
        state.searchType = 'album';
        state.scope = 'all';
        if (state.route !== 'search') {
          routeTo('search', 'all');
        } else {
          syncSearchTypeTabs();
          runSearch(kw);
        }
        return;
      }
      case 'my-artist':
        openVirtualDetail('artist', actEl.dataset.name);
        return;
      case 'my-album':
        openVirtualDetail('album', actEl.dataset.name);
        return;
      case 'fav-album':
        openFavAlbum(actEl.dataset.name);
        return;
      case 'my-agg-retry':
        delete state.platformSongs[state.myPlatform];
        renderMyPlaylists();
        return;
      case 'my-agg-more':
        if (!state.myAggShown) state.myAggShown = { artists: 96, albums: 96 };
        state.myAggShown[state.myTab === 'albums' ? 'albums' : 'artists'] += 120;
        renderMyPlaylists();
        return;
      case 'pick-daily':
        openPick(actEl.dataset.platform, 'daily');
        return;
      case 'pick-radio':
        openPick(actEl.dataset.platform, 'radio');
        return;
      case 'pl-retry':
        if (state.playlist) {
          if (state.playlist.kind === 'daily' || state.playlist.kind === 'radio') fetchPick(false);
          else if (state.playlist.kind === 'artist' && state.playlist.artistSource === 'platform') fetchArtistSongs(false);
          else fetchPlaylistSongs(false);
        }
        return;
      case 'pl-more':
        if (state.playlist) fetchPlaylistSongs(true);
        return;
      case 'pl-show-all':
        // v5.31：退出「只看已下载」筛选
        state.plOnlyDl = false;
        renderPlaylistView();
        scrollPlaylistToTools();
        return;
      case 'go-search': {
        // v5.41：搜索已并入首页——优先回到首页搜索框并聚焦
        const q = String(state.lastQuery || state.keyword || '').trim();
        if (state.route !== 'search' && !q) {
          routeTo('home');
          const si = $('#searchInput');
          if (si) setTimeout(() => { try { si.focus({ preventScroll: true }); openSuggest(); } catch { /* ignore */ } }, 120);
          return;
        }
        if (state.route !== 'search') routeTo('search', state.scope || 'all');
        const inp = $('#searchInput');
        if (inp) setTimeout(() => { try { inp.focus({ preventScroll: true }); inp.select(); } catch { /* ignore */ } }, 160);
        return;
      }
      default:
        return;
    }
  }

  /* ------------------------------------------------------------------ 启动 */
  async function init() {
    hydrateIcons();
    {
      const artOpen = $('#npArt .np-art-open');
      if (artOpen) artOpen.innerHTML = icon('search');
      const tgHead = $('#tgHeadIc');
      if (tgHead) tgHead.innerHTML = icon('cupPhone');
    }
    if (window.Visual) window.Visual.init();
    state.lyricView = new window.Lyrics.LyricView($('#npLyrics'), $('#lyricsInner'), {
      onSeek: (t) => {
        seekTo(t);
        if (state.together.role === 'guest') return;
        if (!state.currentStream) return;
        if (state.exclusiveActive) {
          if (!state.isPlaying && !state.wantPlay) {
            state.wantPlay = true;
            api.audio.exclusiveControl('resume').catch(() => {});
          }
        } else if (audio.paused) {
          ensureEngine();
          audio.play().catch(() => {});
        }
      },
    });
    /* v5.42：歌词区尺寸变化（打开/关闭侧栏面板、窗口缩放、字号调整）时重新对齐当前行，
       避免多段模式因换行变化导致当前歌词整体上移/偏移 */
    try {
      const npLyBox = $('#npLyrics');
      if (npLyBox && window.ResizeObserver) {
        state.npLyResizeObs = new ResizeObserver(() => {
          if (state.npOpen) realignNpLyricsNow();
        });
        state.npLyResizeObs.observe(npLyBox);
      }
    } catch { /* ignore */ }

    try {
      const boot = await api.bootstrap();
      if (boot && boot.ok) {
        U.base = boot.base;
        state.base = boot.base;
        state.port = boot.port;
        state.version = boot.version || '';
        state.bootStats = boot.bootStats || null;
        state.bootSlowLast = !!(state.bootStats && Number(state.bootStats.bootMs) > 2800);
        if (boot.update) {
          upState.info = boot.update;
          state.settings.updateFeed = boot.update.feed || state.settings.updateFeed || '';
        }
        if (boot.qualityTiers) U.setQualityMeta(boot.qualityTiers);
        document.documentElement.classList.toggle('glass', !!boot.glass);
        if (boot.accounts) setAccounts(boot.accounts);
        // v5.32：下载格式补丁（音质 × 格式 兼容矩阵）
        state.formatPatch = boot.formatPatch || null;
        state.formatLabels = boot.formatLabels || {};
        state.formatAll = Array.isArray(boot.formatAll) ? boot.formatAll : [];
      }
    } catch (err) {
      console.error('bootstrap failed', err);
    }

    try {
      const db = await api.db.get();
      if (db && db.ok) {
        state.settings = { ...state.settings, ...(db.settings || {}) };
        if (!['auto', 'stereo', 'quad', 'surround51', 'surround71'].includes(state.settings.channelLayout)) state.settings.channelLayout = 'auto';
        state.favorites = db.favorites || [];
        state.localPlaylists = Array.isArray(db.localPlaylists) ? db.localPlaylists : [];
        state.recent = db.recent || [];
        state.history = Array.isArray(db.history) ? db.history : [];
        state.stats = db.stats && typeof db.stats === 'object' ? db.stats : state.stats;
      }
    } catch (err) {
      console.error('db load failed', err);
    }

    // v5.52：本机一起听昵称身份与历史一起听好友
    state.profile.id = String(state.settings.profileId || '');
    state.profile.name = sanitizeProfileName(state.settings.profileName || '');
    state.settings.togetherFriends = Array.isArray(state.settings.togetherFriends) ? state.settings.togetherFriends : [];
    state.togetherFriends = state.settings.togetherFriends
      .slice(0, 20)
      .map((f) => {
        const c = cleanFriend(f);
        return c ? { ...c, lastAt: Number(f.lastAt) || Date.now() } : null;
      })
      .filter(Boolean);
    ensureProfile();

    // v5.21：平台「我的音乐」歌单视图（网格 / 列表）持久化
    state.myView = state.settings && state.settings.myView === 'list' ? 'list' : 'grid';
    state.myAlbumSort = albumSortId(state.settings && state.settings.myAlbumSort);

    // v5.20：按保存的自定义顺序渲染侧边栏（缺失字段会自动补齐默认顺序）
    {
      const ns = navState();
      state.settings.navOrder = ns.order;
      state.settings.navHidden = Array.from(ns.hidden);
      renderNav();
    }

    initThemeManager();
    applyTheme();
    applyMotion();
    applySuperPerfRuntime();
    wireResourceScheduler();
    applyCoverShape();
    applyNpFocusLayout(state.settings.npFocusLayout || 'classic', { silent: true });
    wireNpLayoutHover();
    wireSidebarExpand();
    syncBrandUser();
    applyGlassLevel();
    renderAppearanceSettings();
    if (window.FairySpectrum) {
      try {
        window.FairySpectrum.init(() => ({ playing: !!(state.isPlaying && !state.loading), settings: state.settings }));
      } catch { /* ignore */ }
    }
    window.addEventListener('fairy-visibility', syncNpMvPlayback);
    document.addEventListener('visibilitychange', syncNpMvPlayback);
    applyLyricSettings();
    renderLyricSettings(); // 启动时把滑块 / 步进按钮 / 沉浸工具条同步到已保存的字号与歌词开关
    // 首次同步桌面歌词悬浮窗（上次退出时开着的话，主进程已重新创建窗口并等待推送）
    pushDesktopLyric(true);
    state.muted = false;
    ensureEq();
    state.settings.exclusive = !!state.settings.exclusive;
    pushEngineState();
    updateVolumeUI();
    updateModeButtons();
    updateFavoriteUI();

    try {
      // v5.87：下载列表 / 已下载曲库都很小（毫秒级），首屏只等它们；本地曲库 JSON（约 900KB、400ms+）改为窗口显示后再异步拉取
      const [dl, lib] = await Promise.all([api.downloads.list(), api.library.list()]);
      state.tasks = dl && dl.ok ? dl.tasks || [] : [];
      for (const t of state.tasks) if (t.status === 'done') state.notifiedDone.add(t.id);
      state.library = lib && lib.ok ? lib.library || [] : [];
      rebuildLibraryMap();
      rememberSongs(state.library.map((e) => e.song));
    } catch (err) {
      console.error('load downloads/library failed', err);
    }

    // 共享输出设备：只有用户确实选过输出声卡时才去枚举 Chromium 的音频输出列表。
    // v5.37：Windows 上 enumerateDevices() 会拉起 VideoCaptureService 工具进程（常驻 ~120MB 工作集），
    // 绝大多数用户用默认声卡或独占模式，没必要为此常驻一个采集进程；在设置里挑声卡时会按需再加载。
    // v5.87：枚举设备在部分机器上要 0.4s，挪到主窗口显示后再执行，不阻塞首屏；Engine.setSink 仍会在引擎创建前写入 sinkId。
    api.onDownloads(handleTasksUpdate);
    bindLocalEvents();
    bindAudioHost();
    bindSharedAudioUnlock();
    updateNavBadge();
    updateAccountBadge();
    if (api.accounts && api.accounts.onUpdate) {
      api.accounts.onUpdate((map) => {
        // 后台低内存期间不在隐藏窗口里重建歌单 / 发起请求，回到前台再统一刷新
        if (bgState.active) {
          setAccounts(map);
          bgPendingAccountUpdate = true;
          return;
        }
        const before = loggedPlatforms().join(',');
        setAccounts(map);
        const after = loggedPlatforms().join(',');
        if (before !== after) {
          state.platformSongs = {};
          state.plCache.clear();
          state.plPreviewCache.clear();
          state.plPreviewPending.clear();
          state.plPrefetchSig = {};
          state.myPlaylists = null;
          state.myError = '';
          state.myLoadedAt = 0;
          const beforeList = before ? before.split(',') : [];
          if (!acctOf(state.myPlatform).loggedIn) {
            const lp = loggedPlatforms();
            if (lp.length) state.myPlatform = lp.find((p) => !beforeList.includes(p)) || lp[0];
          }
          const modalOpen = $('#accountLayer').classList.contains('open');
          if (state.route === 'playlist' && state.playlist && (state.playlist.origin || 'mymusic') !== 'search' && !acctOf(state.playlist.platform).loggedIn) {
            if (!modalOpen) {
              state.playlist = null;
              routeTo('mymusic');
            }
          } else if (state.route === 'mymusic' && !modalOpen) {
            enterMyMusic();
          } else if (after && !modalOpen) {
            loadMyPlaylists(true);
          }
        } else if (state.route === 'mymusic') {
          renderMyMusic();
        }
        renderBackgroundSettings();
      });
    }
    if (api.accounts && api.accounts.onWebLogin) {
      api.accounts.onWebLogin((res) => {
        if (!res) return;
        if (res.ok) {
          if (res.accounts) setAccounts(res.accounts);
          const pf = res.platform || 'netease';
          toast(`${U.platformName(pf)}账号已关联`, 'ok', null, 2200);
          closeAccountModal();
          handleAccountChanged(pf);
        } else if (res.cancelled) {
          setAcctStatus(res.message || '已关闭官方登录窗口，未完成关联', res.message ? 'err' : '');
        } else {
          setAcctStatus(res.message || '官方登录未完成，请重试', 'err');
        }
      });
    }

    // v5.25：托盘动作与后台低内存模式
    if (api.tray && api.tray.onAction) api.tray.onAction(handleTrayAction);
    if (api.tray && api.tray.onPlatformBg) api.tray.onPlatformBg(applyPlatformBgFromTray);
    if (api.background && api.background.onMode) api.background.onMode(applyBackgroundMode);

    bindEvents();
    setupMediaSession();
    renderQueuePanel();
    renderCurrent();
    pushTrayState(true);
    // v5.32：按「启动后打开」决定初始页面
    state.booted = true;
    state.bootCostMs = Math.round(performance.now());
    {
      const sr = state.settings.startRoute || 'last';
      // v5.41：全局搜索已并入首页，启动路由不再单独提供 search
      const allowed = ['home', 'mymusic', 'downloads', 'library', 'local', 'favorites', 'history', 'stats'];
      let first = 'home';
      const srNorm = sr === 'search' ? 'home' : sr;
      if (srNorm === 'last') {
        const lr = state.settings.lastRoute === 'search' ? 'home' : state.settings.lastRoute;
        first = allowed.includes(lr) ? lr : 'home';
      } else if (allowed.includes(srNorm)) first = srNorm;
      routeTo(first, undefined);
    }
    // v5.87：设备列表（拉起 SonaAudio.exe 约 1s）不再和首屏抢主线程 / 进程资源，等主窗口显示后再读取
    refreshAllRowStates();
    // v5.72：首屏界面已按保存主题渲染完成，通知主进程可以显示窗口（避免先露出空白或错误的主题）
    try { if (api.appReady) api.appReady(); } catch { /* ignore */ }
    startLibrarySyncAuto();
    setTimeout(() => { if (!document.hidden) runLibrarySync(false); }, 3200);

    // v5.87：以下启动工作全部挪到窗口显示之后分时执行，先把界面交给用户
    // 1) 本地曲库：body 较大（约 900KB），异步拉取完成后刷新本地页 / 当前歌曲引用
    setTimeout(() => {
      try {
        const LA = localApi();
        if (!LA) return;
        LA.list().then((loc) => {
          if (loc && loc.ok) applyLocalState(loc);
          else if (loc && Array.isArray(loc.songs)) applyLocalState(loc);
          else return;
          try { reconcileLocalRefs(); } catch { /* ignore */ }
          try { if (state.route === 'local') renderLocal(); } catch { /* ignore */ }
          try { renderQueuePanel(); } catch { /* ignore */ }
          try { refreshAllRowStates(); } catch { /* ignore */ }
        }).catch(() => {});
      } catch { /* ignore */ }
    }, 160);
    // 2) 已选共享输出设备：枚举 Chromium 音频输出并应用 sink（放到首屏之后）
    setTimeout(() => {
      if (!state.settings.outputDeviceId) return;
      loadChromiumSinks().then(() => applySharedSink(false)).catch(() => {});
    }, 620);
    // 3) 系统音频设备列表：读取 SonaAudio.exe 设备信息（约 1s）并校验已选设备是否仍存在
    setTimeout(() => { try { refreshDevices(); } catch { /* ignore */ } }, 760);
    // 4) v6.0：首屏稳定后读取本机 Peace 调音方案，并按当前输出设备自动匹配（慢启动时进一步后移）
    setTimeout(() => { try { scanPeace(false); } catch { /* ignore */ } }, state.bootSlowLast ? 2800 : 1250);
    // 5) v6.0：设备监听（SonaAudio watch 推送输出设备变化）
    try {
      if (api.audio && api.audio.onDevicesChanged) {
        api.audio.onDevicesChanged(() => { refreshDevices().catch(() => {}); });
      }
    } catch { /* ignore */ }

    try {
      if (state.route === 'search' && !state.keyword.trim()) $('#searchInput').focus({ preventScroll: true });
    } catch { /* ignore */ }
    // v5.32：插件运行时（boot 之后执行已启用插件）
    if (window.FairyPlugins && typeof window.FairyPlugins.setHost === 'function') {
      window.FairyPlugins.setHost({
        version: state.version || '',
        toast: (text, type, action, duration) => toast(text, type || 'info', action || null, duration || 2400),
        getPlayer: () => {
          const s = state.current;
          return {
            song: s ? { uid: s.uid, title: s.title, artist: s.artist, platform: s.platform || '', cover: U.coverSrc(s) } : null,
            playing: !!(state.isPlaying && !state.loading),
            time: currentPos(),
            duration: state.duration || 0,
            route: state.route,
            lyricIndex: state.lyricIndex,
            lyricText: state.lyricLines[state.lyricIndex] ? (state.lyricLines[state.lyricIndex].text || '') : '',
          };
        },
      });
    }
    if (window.FairyPlugins && typeof window.FairyPlugins.boot === 'function') window.FairyPlugins.boot();
    // v5.52：注册一起听在线身份（用于好友在线检测与一键邀请）
    ensureIceServers().catch(() => {});
    startPresence();
    // v5.52：每个账号第一次打开软件时先给自己起名（可随机），再进入功能指引
    if (!sanitizeProfileName(state.profile.name)) {
      setTimeout(() => {
        openProfileDialog({
          first: true,
          after: () => { if (!state.settings.onboardingDone) setTimeout(openOnboarding, 260); },
        });
      }, 560);
    } else if (!state.settings.onboardingDone) setTimeout(openOnboarding, 640);
    else schedulePrewarmViews(2400); // v5.82：首屏稳定后空闲预热其余主页面，后续切换零等待
  }

  /* ------------------------------------------------------------------ v5.74：全新系统引导（独立模块） */
  function openOnboarding() {
    if (window.FairyOnboarding && typeof window.FairyOnboarding.open === 'function') {
      window.FairyOnboarding.open({
        onDone: () => {
          try { persistSettings({ onboardingDone: true }); } catch { /* ignore */ }
          state.settings.onboardingDone = true;
          schedulePrewarmViews(1800);
        },
      });
      return;
    }
    state.settings.onboardingDone = true;
    try { persistSettings({ onboardingDone: true }); } catch { /* ignore */ }
  }

  fairyPlatform.syncToAppStore();

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();