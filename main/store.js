'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { PLATFORM_IDS, isTier } = require('./quality');

const EQ_BANDS = 10;

/* v5.36：参考 Poweramp 的音效系统 —— 在十段均衡器之外增加低音增强 / 高音清晰度 / 立体声扩展 / 空间混响 / 左右平衡 / 输出限幅 */
function defaultEq() {
  return {
    enabled: true,
    preset: 'flat',
    preamp: 0,
    bands: Array.from({ length: EQ_BANDS }, () => 0),
    bass: 0, // 低音增强 0–100
    treble: 0, // 高音 / 清晰度 0–100
    stereo: 0, // 立体声扩展 0–100
    reverb: 0, // 空间混响 0–100
    balance: 0, // 左右声道平衡 -100（左）~ 100（右）
    limiter: true, // 输出限幅，防止增益叠加削波
  };
}

function defaultQualityMap(value) {
  const out = {};
  for (const p of PLATFORM_IDS) out[p] = value;
  return out;
}

/* v5.21：侧边栏可自定义排序 / 移除的导航项（设置项固定在最底部，不在此列）
 * 「全局搜索」+ 四个平台入口（仅在关联该平台账号后显示）+ 下载管理 / 已下载 / 我喜欢 */
const NAV_ITEM_KEYS = [
  'home',
  'search-all',
  'plat-netease',
  'plat-qq',
  'plat-kugou',
  'plat-bilibili',
  'downloads',
  'library',
  'favorites',
  'history',
  'stats',
];

function normalizeNavOrder(raw) {
  const src = Array.isArray(raw) ? raw : [];
  const seen = new Set();
  const out = [];
  for (const k of src) {
    if (NAV_ITEM_KEYS.includes(k) && !seen.has(k)) {
      seen.add(k);
      out.push(k);
    }
  }
  for (const k of NAV_ITEM_KEYS) if (!seen.has(k)) out.push(k);
  return out;
}

function normalizeNavHidden(raw) {
  const src = Array.isArray(raw) ? raw : [];
  const set = new Set(src);
  return NAV_ITEM_KEYS.filter((k) => set.has(k));
}

/* v5.59.3：本地自建歌单（与软件收藏「我的歌」并列显示在我的歌多列歌单里） */
function normalizeLocalPlaylists(raw) {
  const out = [];
  const seen = new Set();
  for (const p of Array.isArray(raw) ? raw : []) {
    if (!p || typeof p !== 'object') continue;
    const id = String(p.id || '');
    if (!/^lp_[a-zA-Z0-9_-]{4,32}$/.test(id) || seen.has(id)) continue;
    const clean = (v, n) => String(v == null ? '' : v).replace(/[\r\n<>]/g, '').trim().slice(0, n);
    const name = clean(p.name, 40) || '未命名歌单';
    const desc = clean(p.desc, 160);
    const songs = [];
    const su = new Set();
    for (const s of Array.isArray(p.songs) ? p.songs : []) {
      if (!s || typeof s !== 'object' || !s.uid || !s.title) continue;
      const uid = String(s.uid);
      if (su.has(uid)) continue;
      su.add(uid);
      songs.push(s);
      if (songs.length >= 5000) break;
    }
    const created = Number(p.createdAt) || Date.now();
    const updated = Number(p.updatedAt) || created;
    out.push({ id, name, desc, songs, createdAt: Math.round(created), updatedAt: Math.round(updated) });
    seen.add(id);
    if (out.length >= 80) break;
  }
  return out;
}

/* v5.60：听歌统计（累计时长 / 播放次数 / 按天 / 按时段 / 平台 / 单曲）
   数据量上限：单曲最多 4000 首（按最近播放保留）、按天最多 800 天，防止存档无限膨胀 */
const STATS_MAX_SONGS = 4000;
const STATS_MAX_DAYS = 800;
function normalizeStats(raw) {
  const out = {
    version: 1,
    totalMs: 0,
    totalPlays: 0,
    completedPlays: 0,
    firstAt: 0,
    lastAt: 0,
    songs: {},
    daily: {},
    platforms: {},
    hoursMs: new Array(24).fill(0),
    hoursPlays: new Array(24).fill(0),
    updatedAt: 0,
  };
  if (!raw || typeof raw !== 'object') return out;
  const num = (v, max) => Math.max(0, Math.min(max, Math.round(Number(v) || 0)));
  const str = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);
  out.totalMs = num(raw.totalMs, 1e13);
  out.totalPlays = num(raw.totalPlays, 1e8);
  out.completedPlays = num(raw.completedPlays, 1e8);
  out.firstAt = num(raw.firstAt, 4e12);
  out.lastAt = num(raw.lastAt, 4e12);
  out.updatedAt = num(raw.updatedAt, 4e12);
  for (let i = 0; i < 24; i++) {
    out.hoursMs[i] = num(Array.isArray(raw.hoursMs) ? raw.hoursMs[i] : 0, 1e12);
    out.hoursPlays[i] = num(Array.isArray(raw.hoursPlays) ? raw.hoursPlays[i] : 0, 1e8);
  }
  if (raw.daily && typeof raw.daily === 'object') {
    const keys = Object.keys(raw.daily).filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k)).sort();
    const keep = keys.slice(-STATS_MAX_DAYS);
    for (const k of keep) {
      const d = raw.daily[k] || {};
      const ms = num(d.ms, 1e11);
      const plays = num(d.plays, 1e6);
      if (ms || plays) out.daily[k] = { ms, plays };
    }
  }
  if (raw.platforms && typeof raw.platforms === 'object') {
    for (const [k0, v] of Object.entries(raw.platforms)) {
      const k = str(k0, 24).toLowerCase();
      if (!k || !/^[a-z0-9_-]+$/.test(k) || !v || typeof v !== 'object') continue;
      const ms = num(v.ms, 1e13);
      const plays = num(v.plays, 1e8);
      if (ms || plays) out.platforms[k] = { ms, plays };
    }
  }
  if (raw.songs && typeof raw.songs === 'object') {
    const list = [];
    for (const [uid0, v] of Object.entries(raw.songs)) {
      const uid = str(uid0, 160);
      if (!uid || !v || typeof v !== 'object') continue;
      const plays = num(v.plays, 1e7);
      const ms = num(v.ms, 1e11);
      if (!plays && !ms) continue;
      list.push({
        uid,
        title: str(v.title, 160) || '未知歌曲',
        artist: str(v.artist, 120),
        album: str(v.album, 120),
        platform: str(v.platform || uid.split(':')[0], 24).toLowerCase(),
        cover: str(v.cover, 600),
        duration: num(v.duration, 86400),
        plays,
        ms,
        completed: num(v.completed, 1e7),
        firstAt: num(v.firstAt, 4e12),
        lastAt: num(v.lastAt, 4e12),
      });
    }
    list.sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0));
    for (const it of list.slice(0, STATS_MAX_SONGS)) out.songs[it.uid] = it;
  }
  return out;
}

function normalizeSavedColors(raw, mode) {
  const HEX = /^#[0-9a-fA-F]{6}$/;
  const out = [];
  const seen = new Set();
  for (const c of Array.isArray(raw) ? raw : []) {
    if (!c || typeof c !== 'object') continue;
    const id = String(c.id || '');
    if (!/^[a-zA-Z0-9_-]{3,40}$/.test(id) || seen.has(id)) continue;
    const name = String(c.name == null ? '' : c.name).replace(/[\r\n<>]/g, '').trim().slice(0, 24) || '我的配色';
    if (mode === 'theme') {
      const p = String(c.primary || '').trim();
      const s = String(c.secondary || '').trim();
      const t = String(c.tertiary || '').trim();
      if (!HEX.test(p) || !HEX.test(s)) continue;
      const item = { id, name, primary: p.toLowerCase(), secondary: s.toLowerCase() };
      if (HEX.test(t)) item.tertiary = t.toLowerCase();
      out.push(item);
    } else {
      const col = String(c.color || '').trim();
      if (!HEX.test(col)) continue;
      out.push({ id, name, color: col.toLowerCase() });
    }
    seen.add(id);
    if (out.length >= 24) break;
  }
  return out;
}

const DEFAULTS = {
  settings: {
    theme: 'dark',
    tgGuestLine: 'auto',
    tgCustomIceUrl: '',
    tgCustomIceUser: '',
    tgCustomIceCred: '',
    downloadDir: '',
    volume: 0.85,
    recentSearches: [],
    quality: defaultQualityMap('auto'),
    downloadQuality: defaultQualityMap('same'),
    eq: defaultEq(),
    // v6.0：Peace / Equalizer APO 设备调音（默认关闭；启用后按输出设备自动匹配方案）
    peace: defaultPeaceSettings(),
    outputDeviceId: '',
    exclusive: false,
    // v5.31：独占播放时保持壁纸引擎联动（系统媒体会话 + 音频镜像到虚拟输出设备）
    weMirror: true,
    mirrorDeviceId: '',
    // v5.50：声道布局（auto 自动 / stereo 2.0 / quad 4.0 / surround51 5.1 / surround71 7.1）
    channelLayout: 'auto',
    // v6.6.1：无缝切歌（Apple Music 风格等功率交叉淡化）时长秒数，0 表示关闭，默认 4 秒
    crossfadeSec: 4,
    playFadeSec: 0,
    chorusWave: false,
    aiCharAlign: false,
    biliSkipNonMusic: false,
    biliSkipSponsor: false,
    lyricZhMode: 'off',
    heavyAutoGuard: true,
    themeSunMode: 'sun',
    themeSunLat: 23.05,
    themeSunLon: 112.47,
    themeLightAt: '07:00',
    themeDarkAt: '19:00',
    dislikedSongs: [],
    dislikedArtists: [],
    dislikeFilterSong: true,
    dislikeFilterArtist: true,
    uiLang: 'zh-CN',
    lyricsSpecStyle: 'bars',
    onbV2Done: false,
    // v2 第二阶段：智能响度均衡（默认开启共享输出；独占/原生直通自动旁路）与无缝专辑模式（优先于 Crossfade）
    loudnessNormalization: true,
    gaplessEnabled: false,
    motion: 'full',
    // v5.53：全局界面字体（空字符串表示默认系统字体）；桌面歌词默认跟随，可单独覆盖 desktopLyricFont
    uiFont: '',
    userCredential: '',
    uiTextColor: '',
    lyricSize: 'md',
    lyricScale: 0.9,
    lyricTrans: true,
    biliLyricEnabled: true,
    playbackSpeed: 1,
    sleepUntil: 0,
    lyricKaraoke: true,
    lyricRuby: 'off',
    desktopLyric: false,
    desktopLyricLock: false,
    desktopLyricSize: 'md',
    desktopLyricScale: 1,
    desktopLyricOpacity: 1,
    desktopLyricFont: '',
    desktopLyricPos: null,
    // v5.80：桌面歌词默认落点（bottom / center / top / custom）与固定位置模式（歌词变化时窗口不移动）
    desktopLyricPlacement: 'bottom',
    desktopLyricFixed: false,
    // v5.36：桌面歌词文字颜色（cover 跟随封面 / custom 自定义 desktopLyricColor）
    desktopLyricColorMode: 'cover',
    desktopLyricColor: '#ffffff',
    // v5.20：侧边栏排序与已移除项目
    navOrder: NAV_ITEM_KEYS.slice(),
    navHidden: [],
    // v5.21：平台「我的音乐」歌单显示方式（grid 网格 / list 列表）
    myView: 'grid',
    // v5.25：后台与性能（旧称后台与托盘）
    closeToTray: true, // 关闭窗口时隐藏到托盘继续播放
    minimizeToTray: false, // 最小化时也收进托盘
    backgroundLowMemory: true, // 置于后台时进入低内存模式
    platformBackground: defaultQualityMap(true), // 各平台后台保持（保留该平台缓存）
    trayHintShown: false, // 第一次收进托盘后的气泡提示只弹一次
    taskbarSuppressPreview: true, // v6.9.96：Windows 任务栏系统预览拦截独立开关（关闭后完全走原生预览）
    // v5.32：歌词行数（歌词界面默认单行，桌面歌词默认三段）
    lyricViewLines: 'one',
    desktopLyricLines: 'three',
    // v5.32：毛玻璃效果档位（full / balanced / lite / off）
    glassLevel: 'full',
    // v5.32：启动后打开的页面（last 表示沿用上次离开时的页面 lastRoute）
    startRoute: 'last',
    lastRoute: 'search',
    // v5.32：插件启用状态 { [id]: boolean }
    pluginsEnabled: {},
    // v5.33 / v6.10.28：主题色（主色 / 辅色 / 点缀色，六位十六进制）
    accentPrimary: '#fa2d48',
    accentSecondary: '#ff5f73',
    accentTertiary: '#ffb35c',
    // v5.38：主题风格（默认液态玻璃；插件主题写入对应主题 id）
    themeStyle: 'glass',
    glassTint: 'standard',
    // v5.58：扁平风主题（原 Poweramp 皮肤转正）当前皮肤与导入的皮肤列表
    flatSkin: 'sand',
    flatSkins: [],
    // v5.36：热补丁在线更新清单地址（留空表示未配置更新源）
    updateFeed: '',
    // v6.10.29：首页心动歌手每日推荐记录（{ date,key,name,platform }，跨天重新选择）与更新提醒每日日期
    homeArtistDaily: null,
    updateReminderCheckedDate: '',
    updateReminderShownDate: '',
    // v5.36：历史听歌保留的来源筛选（不记也无妨）
    historyMax: 1000,
    // v5.39：首次启动功能指引是否已跳过 / 完成
    onboardingDone: false,
    // v5.39：桌面悬浮小组件（由内置插件开关，默认关闭）
    desktopWidget: false,
    widgetOpacity: 1,
    widgetBounds: null,
    widgetW: 364,
    widgetH: 174,
    // v5.64：悬浮小组件显示形式（card 卡片 / immersive 沉浸无背景）
    widgetStyle: 'card',
    // v5.59：歌曲界面封面形状（square / circle / vinyl / bg）与收起布局
    coverShape: 'square',
    npFocusLayout: 'classic',
    // 收起布局播放栏形态：capsule 流光胶囊 / horizon 发丝地平线 / cover-ring 封面圆环 / bottle 水瓶液体 / pod 袖珍液柱轨 / island 圆角码头坞 / wave 经典波浪
    npFocusBarStyle: 'capsule',
    // v5.73：歌词频谱（内置）开关 / 形态 / 透明度 / 高度 / 收起界面显示
    lyricsSpec: true,
    lyricsSpecMode: 'bottom',
    lyricsSpecOpacity: 0.92,
    lyricsSpecHeight: 1,
    lyricsSpecFocus: true,
    // v5.59：超级性能模式（低 CPU / 低内存，重启后关闭硬件加速）
    superPerf: false,
  reduceMotion: false,
    // v5.61：智能资源调度（按 CPU / 内存实时收紧并发与线程预算，偏高时自动释放缓存）
    smartResource: true,
    // v5.59.3：保存的配色（主题主副色 / 歌词自定义色）
    savedThemeColors: [],
    savedLyricColors: [],
  },
  favorites: [],
  // v5.59.3：本地自建歌单 [{ id, name, desc, songs, createdAt, updatedAt }]
  localPlaylists: [],
  recent: [],
  // v5.36：历史听歌 [{ uid, song, at, src:{ type, id, name, platform } }]，最新在前
  history: [],
  // v5.60：听歌统计（累计时长 / 次数 / 按天 / 时段 / 平台 / 单曲）
  stats: normalizeStats(null),
  library: [],
  downloads: [],
  accounts: {},
  // v6.9.8：跨重启 / 重装保留的上次播放会话（队列 + 当前索引 + 精确进度），持久化在 userData/sona-db.json
  playbackSession: null,
};

/**
 * 清洗播放会话：只保留歌曲基础原始类型字段（uid / filePath / songmid 等标识完整保留，剥离流地址对象与大块嵌套），
 * 限制队列上限 600 首（超限时保留当前歌曲所在窗口），尾曲最后 2 秒自动归零避免卡在片尾无法起播。
 */
function normalizePlaybackSession(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const cleanStr = (v, max) => String(v).slice(0, max);
  const cleanItem = (it) => {
    if (!it || typeof it !== 'object') return null;
    const out = {};
    let count = 0;
    for (const [k, v] of Object.entries(it)) {
      if (count >= 48) break;
      if (!k || k.startsWith('__')) continue;
      if (typeof v === 'string') {
        const maxLen = /cover|filePath|path|url/i.test(k) ? 2048 : 320;
        out[k] = cleanStr(v, maxLen);
        count++;
      } else if (typeof v === 'number' && Number.isFinite(v)) {
        out[k] = v;
        count++;
      } else if (typeof v === 'boolean') {
        out[k] = v;
        count++;
      }
    }
    const idVal = out.uid || out.id || out.songmid || out.mid;
    return idVal ? out : null;
  };
  const srcArr = Array.isArray(raw.queue) ? raw.queue : [];
  const cleaned = srcArr.map(cleanItem).filter(Boolean);
  const savedAt = Number.isFinite(Number(raw.savedAt)) && Number(raw.savedAt) > 0 ? Number(raw.savedAt) : Date.now();
  const repeat = ['off', 'all', 'one'].includes(raw.repeat) ? raw.repeat : 'off';
  const shuffle = raw.shuffle === true;
  if (!cleaned.length) {
    return { queue: [], queueIndex: -1, position: 0, duration: 0, repeat, shuffle, cleared: true, savedAt };
  }
  let queue = cleaned;
  let queueIndex = Math.max(0, Math.min(cleaned.length - 1, Math.round(Number(raw.queueIndex) || 0)));
  const MAX_Q = 600;
  if (cleaned.length > MAX_Q) {
    const start = Math.max(0, Math.min(cleaned.length - MAX_Q, queueIndex - Math.floor(MAX_Q / 2)));
    queue = cleaned.slice(start, start + MAX_Q);
    queueIndex -= start;
  }
  const duration = Number.isFinite(Number(raw.duration)) && Number(raw.duration) >= 0 ? Number(raw.duration) : (Number(queue[queueIndex].duration) || 0);
  let position = Number(raw.position);
  if (!Number.isFinite(position) || position < 0) position = 0;
  position = Math.round(position * 1000) / 1000;
  if (duration > 10 && position >= duration - 2) position = 0;
  let queueSrc = null;
  if (raw.queueSrc && typeof raw.queueSrc === 'object') {
    queueSrc = {};
    for (const k of ['type', 'id', 'name', 'platform']) {
      if (typeof raw.queueSrc[k] === 'string') queueSrc[k] = raw.queueSrc[k].slice(0, 160);
    }
  }
  return { queue, queueIndex, position, duration, repeat, shuffle, queueSrc, savedAt };
}

/** 把分平台音质设置归一成 { netease, qq, kugou, bilibili }；非法值回落到 fallback（auto / same） */
function defaultPeaceSettings() {
  return { enabled: false, mode: 'auto', presetId: '', map: {}, dir: '', imported: [] };
}

function normalizePeaceSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = defaultPeaceSettings();
  out.enabled = src.enabled === true;
  out.mode = src.mode === 'manual' ? 'manual' : 'auto';
  out.presetId = String(src.presetId || '').slice(0, 120);
  out.dir = String(src.dir || '').replace(/[\r\n<>]/g, '').trim().slice(0, 260);
  if (src.map && typeof src.map === 'object') {
    for (const k of Object.keys(src.map).slice(0, 32)) {
      if (k && typeof src.map[k] === 'string') out.map[k] = src.map[k].slice(0, 120);
    }
  }
  const cleanFilters = (arr) => (Array.isArray(arr) ? arr : []).slice(0, 31).map((f) => ({
    type: ['peaking', 'lowshelf', 'highshelf', 'lowpass', 'highpass', 'bandpass', 'notch', 'allpass'].includes(f && f.type) ? f.type : 'peaking',
    freq: Math.max(10, Math.min(24000, Number(f && f.freq) || 1000)),
    gain: Math.max(-30, Math.min(30, Number(f && f.gain) || 0)),
    q: Math.max(0.05, Math.min(30, Number(f && f.q) || 0.7)),
  }));
  out.imported = (Array.isArray(src.imported) ? src.imported : []).slice(0, 40)
    .filter((p) => p && typeof p === 'object' && p.id)
    .map((p) => ({
      id: String(p.id).slice(0, 80),
      source: String(p.id).startsWith('opra:') ? 'opra' : 'import',
      file: String(p.file || '').slice(0, 120),
      name: String(p.name || '导入方案').replace(/[\r\n<>]/g, '').trim().slice(0, 80),
      description: String(p.description || '').replace(/[\r\n<>]/g, '').trim().slice(0, 160),
      device: String(p.device || '').replace(/[\r\n<>]/g, '').trim().slice(0, 160),
      deviceGuid: String(p.deviceGuid || '').slice(0, 60),
      preamp: Math.max(-30, Math.min(30, Number(p.preamp) || 0)),
      filters: cleanFilters(p.filters),
      test: false,
      lastConfig: false,
    }));
  return out;
}

function normalizeQualityMap(raw, fallback) {
  const out = {};
  for (const p of PLATFORM_IDS) {
    const v = raw && typeof raw === 'object' ? raw[p] : '';
    if (fallback === 'same') {
      out[p] = v === 'same' || isTier(p, v) ? v : 'same';
    } else {
      out[p] = v === 'auto' || isTier(p, v) ? v : 'auto';
    }
  }
  return out;
}

function normalizeSettings(raw, base) {
  const out = { ...base, ...(raw || {}) };
  const rawEq = raw && raw.eq;
  const eq = { ...defaultEq(), ...(rawEq && typeof rawEq === 'object' ? rawEq : {}) };
  const rawBands = Array.isArray(eq.bands) ? eq.bands : [];
  eq.bands = Array.from({ length: EQ_BANDS }, (_, i) => {
    const v = Number(rawBands[i]);
    return Number.isFinite(v) ? Math.max(-12, Math.min(12, v)) : 0;
  });
  eq.preamp = Math.max(-12, Math.min(12, Number(eq.preamp) || 0));
  if (!['flat', 'pop', 'rock', 'jazz', 'classical', 'vocal', 'bass', 'treble', 'custom'].includes(eq.preset)) eq.preset = 'flat';
  // v5.36：Poweramp 风格扩展音效字段
  const clampInt = (v, lo, hi, fb) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(Math.max(lo, Math.min(hi, n))) : fb;
  };
  eq.bass = clampInt(eq.bass, 0, 100, 0);
  eq.treble = clampInt(eq.treble, 0, 100, 0);
  eq.stereo = clampInt(eq.stereo, 0, 100, 0);
  eq.reverb = clampInt(eq.reverb, 0, 100, 0);
  eq.balance = clampInt(eq.balance, -100, 100, 0);
  eq.limiter = eq.limiter !== false;
  out.eq = eq;
  out.peace = normalizePeaceSettings(raw && raw.peace);
  out.quality = normalizeQualityMap(raw && raw.quality, 'auto');
  out.downloadQuality = normalizeQualityMap(raw && raw.downloadQuality, 'same');
  if (typeof out.outputDeviceId !== 'string') out.outputDeviceId = '';
  // 一起听房客线路方式：auto 自动 / direct 仅 P2P 直连 / relay 强制 TURN 中继
  if (!['auto', 'direct', 'relay'].includes(out.tgGuestLine)) out.tgGuestLine = 'auto';
  out.tgCustomIceUrl = Array.from(new Set(String(out.tgCustomIceUrl || '').split(/[\n,;]+/).map((s) => s.trim()).filter((s) => /^(?:stuns?|turns?):\S+$/i.test(s)))).slice(0, 8).join('\n');
  out.tgCustomIceUser = typeof out.tgCustomIceUser === 'string' ? out.tgCustomIceUser.trim().slice(0, 200) : '';
  out.tgCustomIceCred = typeof out.tgCustomIceCred === 'string' ? out.tgCustomIceCred.trim().slice(0, 200) : '';
  out.exclusive = !!out.exclusive;
  out.weMirror = out.weMirror !== false;
  if (typeof out.mirrorDeviceId !== 'string') out.mirrorDeviceId = '';
  if (!['auto', 'stereo', 'quad', 'surround51', 'surround71'].includes(out.channelLayout)) out.channelLayout = 'auto';
  // v6.6.1：无缝切歌时长（0/2/4/6/8/12 秒，默认 4；null/空串/布尔等非法值回落默认）
  {
    const rawX = out.crossfadeSec;
    const numX = (rawX === null || rawX === undefined || rawX === '' || typeof rawX === 'boolean') ? NaN : Number(rawX);
    out.crossfadeSec = Number.isFinite(numX) ? Math.max(0, Math.min(6, Math.round(numX * 2) / 2)) : DEFAULTS.settings.crossfadeSec;
  const numPf = Number(out.playFadeSec);
  out.playFadeSec = Number.isFinite(numPf) ? Math.max(0, Math.min(6, Math.round(numPf * 2) / 2)) : DEFAULTS.settings.playFadeSec;
  }
  if (!['off', 's2t', 't2s'].includes(out.lyricZhMode)) out.lyricZhMode = 'off';
  if (!['sun', 'clock'].includes(out.themeSunMode)) out.themeSunMode = 'sun';
  if (!Array.isArray(out.dislikedSongs)) out.dislikedSongs = [];
  else out.dislikedSongs = out.dislikedSongs.map((x) => String(x || '').slice(0, 140)).filter(Boolean).slice(0, 5000);
  if (!Array.isArray(out.dislikedArtists)) out.dislikedArtists = [];
  else out.dislikedArtists = out.dislikedArtists.map((x) => String(x || '').trim().slice(0, 80)).filter(Boolean).slice(0, 2000);
  out.themeSunLat = Number.isFinite(Number(out.themeSunLat)) ? Math.max(-89, Math.min(89, Number(out.themeSunLat))) : 23.05;
  out.themeSunLon = Number.isFinite(Number(out.themeSunLon)) ? Math.max(-180, Math.min(180, Number(out.themeSunLon))) : 112.47;
  out.loudnessNormalization = out.loudnessNormalization !== false;
  out.gaplessEnabled = !!out.gaplessEnabled;
  if (!['full', 'reduced'].includes(out.motion)) out.motion = 'full';
  if (!['md', 'lg', 'xl'].includes(out.lyricSize)) out.lyricSize = 'md';
  // v5.2：歌词字号改为滑块数值 lyricScale（0.5–1.4，默认 0.9）；旧版三档 lyricSize 自动换算
  {
    const LEGACY = { md: 0.9, lg: 1.08, xl: 1.26 };
    const rawV = raw ? raw.lyricScale : undefined;
    let sc = Number(rawV);
    if (rawV === undefined || rawV === null || rawV === '' || !Number.isFinite(sc)) {
      sc = raw && LEGACY[raw.lyricSize] !== undefined ? LEGACY[raw.lyricSize] : DEFAULTS.settings.lyricScale;
    }
    out.lyricScale = Math.round(Math.max(0.5, Math.min(1.4, sc)) * 100) / 100;
  }
  out.lyricTrans = out.lyricTrans !== false;
  out.biliLyricEnabled = out.biliLyricEnabled !== false;
  {
    const sp = Number(out.playbackSpeed);
    out.playbackSpeed = Number.isFinite(sp) && sp >= 0.5 && sp <= 3 ? Math.round(sp * 100) / 100 : 1;
    const su = Number(out.sleepUntil);
    out.sleepUntil = Number.isFinite(su) && su > 0 ? Math.floor(su) : 0;
  }
  out.lyricKaraoke = out.lyricKaraoke !== false;
  if (!['off', 'ja', 'zh', 'both'].includes(out.lyricRuby)) out.lyricRuby = 'off';
  // v6.10.17：桌面歌词开关持久化契约（仅布尔 true 开启）；旧存档的一次性默认关闭迁移放在 Store._normalize 里，
  // 避免影响 normalizeSettings 的纯函数契约与单测。
  out.desktopLyric = raw && raw.desktopLyric === true;
  out.desktopLyricMem = raw && raw.desktopLyricMem === true;
  out.desktopLyricLock = out.desktopLyricLock === true;
  if (!['sm', 'md', 'lg'].includes(out.desktopLyricSize)) out.desktopLyricSize = 'md';
  // v5.15：桌面歌词字号改为 50%–140% 连续比例（基准 44px），旧版三档 size 自动换算
  {
    const LEGACY = { sm: 0.78, md: 1, lg: 1.27 };
    const rawV = raw ? raw.desktopLyricScale : undefined;
    let sc = Number(rawV);
    if (rawV === undefined || rawV === null || rawV === '' || !Number.isFinite(sc)) {
      sc = raw && LEGACY[raw.desktopLyricSize] !== undefined ? LEGACY[raw.desktopLyricSize] : 1;
    }
    out.desktopLyricScale = Math.round(Math.max(0.5, Math.min(1.4, sc)) * 100) / 100;
  }
  // v5.15：桌面歌词不透明度（0.2–1，只作用于歌词文字本身）
  {
    let op = Number(raw ? raw.desktopLyricOpacity : undefined);
    if (raw && (raw.desktopLyricOpacity === undefined || raw.desktopLyricOpacity === null || raw.desktopLyricOpacity === '') ) op = 1;
    if (!Number.isFinite(op)) op = 1;
    out.desktopLyricOpacity = Math.round(Math.max(0.2, Math.min(1, op)) * 100) / 100;
  }
  out.desktopLyricFont = String((raw && raw.desktopLyricFont) || '').replace(/[\r\n]/g, '').trim().slice(0, 80);
  // v5.53：全局字体（本机字体家族名；空字符串回落默认系统字体）
  out.uiFont = String((raw && raw.uiFont) || '').replace(/[\r\n]/g, '').trim().slice(0, 80);
  out.userCredential = /^FM-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/.test(String((raw && raw.userCredential) || '').toUpperCase()) ? String(raw.userCredential).toUpperCase() : '';
  out.uiTextColor = /^#[0-9a-fA-F]{6}$/.test(String((raw && raw.uiTextColor) || '')) ? String(raw.uiTextColor) : '';
  // v5.36：桌面歌词文字颜色（跟随封面 / 自定义颜色）
  out.desktopLyricColorMode = raw && raw.desktopLyricColorMode === 'custom' ? 'custom' : 'cover';
  {
    const c = String((raw && raw.desktopLyricColor) || '').trim();
    out.desktopLyricColor = /^#[0-9a-fA-F]{6}$/.test(c) ? c.toLowerCase() : '#ffffff';
  }
  const pos = out.desktopLyricPos;
  if (!(pos && Number.isFinite(pos.x) && Number.isFinite(pos.y))) out.desktopLyricPos = null;
  // v5.80：旧存档没有落点设置时，有自由坐标的沿用自由位置，否则默认底部中间
  {
    const rawPlace = raw ? raw.desktopLyricPlacement : undefined;
    if (rawPlace === undefined || rawPlace === null || rawPlace === '') {
      out.desktopLyricPlacement = out.desktopLyricPos ? 'custom' : 'bottom';
    } else if (!['center', 'top', 'bottom', 'custom'].includes(rawPlace)) {
      out.desktopLyricPlacement = 'bottom';
    } else {
      out.desktopLyricPlacement = rawPlace;
    }
    if (out.desktopLyricPlacement === 'custom' && !out.desktopLyricPos) out.desktopLyricPlacement = 'bottom';
    out.desktopLyricFixed = out.desktopLyricFixed === true;
  }
  // v5.20：侧边栏排序 / 移除列表（补齐缺失项、过滤未知项与重复项）
  out.navOrder = normalizeNavOrder(raw && raw.navOrder);
  out.navHidden = normalizeNavHidden(raw && raw.navHidden);
  // v5.21：我的音乐歌单视图
  out.myView = raw && raw.myView === 'list' ? 'list' : 'grid';
  // v5.59.2：我的歌已移出平台「我的音乐」，清理旧存档里的筛选开关
  delete out.myShowPlatform;
  // v5.25：后台与性能设置（旧存档缺省时：关闭到托盘开、最小化到托盘关、后台低内存开、各平台后台保持开）
  // v6.0：个人音乐库跨端同步配置
  {
    const ls = raw && raw.librarySync && typeof raw.librarySync === 'object' ? raw.librarySync : {};
    out.librarySync = {
      dir: typeof ls.dir === 'string' ? ls.dir.replace(/[\r\n<>]/g, '').trim().slice(0, 600) : '',
      auto: ls.auto !== false,
      lastSyncAt: Math.max(0, Number(ls.lastSyncAt) || 0),
    };
  }
  out.closeToTray = out.closeToTray !== false;
  out.minimizeToTray = out.minimizeToTray === true;
  out.backgroundLowMemory = out.backgroundLowMemory !== false;
  {
    const src = raw && raw.platformBackground && typeof raw.platformBackground === 'object' ? raw.platformBackground : {};
    const pb = {};
    for (const p of PLATFORM_IDS) pb[p] = src[p] !== false;
    out.platformBackground = pb;
  }
  out.trayHintShown = out.trayHintShown === true;
  out.taskbarSuppressPreview = out.taskbarSuppressPreview !== false;
  // v5.32：歌词行数 / 毛玻璃档位 / 启动页 / 插件开关
  // v5.36：歌词界面行数新增「多段」（整屏滚动歌词，回到旧版多行列表）
  out.lyricViewLines = ['one', 'three', 'multi'].includes(out.lyricViewLines) ? out.lyricViewLines : 'one';
  out.desktopLyricLines = out.desktopLyricLines === 'one' ? 'one' : 'three';
  if (!['full', 'balanced', 'lite', 'off'].includes(out.glassLevel)) out.glassLevel = 'full';
  if (!['last', 'home', 'search', 'mymusic', 'downloads', 'library', 'favorites', 'history', 'local', 'stats'].includes(out.startRoute)) out.startRoute = 'last';
  if (!['home', 'search', 'mymusic', 'downloads', 'library', 'favorites', 'history', 'local', 'stats'].includes(out.lastRoute)) out.lastRoute = 'home';
  // v5.58：扁平风主题（glass 为默认液态玻璃，flat 为正式扁平风主题，其余由主题插件注册）
  out.themeStyle = (typeof out.themeStyle === 'string' && /^[a-zA-Z0-9_-]{1,48}$/.test(out.themeStyle)) ? out.themeStyle : 'glass';
  if (!out.themeStyle) out.themeStyle = 'glass';
  if (!['light', 'standard', 'rich'].includes(out.glassTint)) out.glassTint = 'standard';
  {
    const RAW_HEX = /^#[0-9a-fA-F]{6}$/;
    const cleanStr = (v, n) => String(v == null ? '' : v).replace(/[\r\n<>]/g, '').slice(0, n);
    const allowedFonts = ['', 'sans', 'serif', 'mono', 'rounded'];
    const allowedIcons = ['', 'thin', 'line', 'regular', 'bold', 'solid', 'rounded'];
    const allowedDensity = ['compact', 'normal', 'spacious'];
    const skins = [];
    const seen = new Set();
    for (const s of Array.isArray(out.flatSkins) ? out.flatSkins : []) {
      if (!s || typeof s !== 'object') continue;
      const id = String(s.id || '');
      if (!/^pa-[a-zA-Z0-9_-]{2,40}$/.test(id) || seen.has(id)) continue;
      seen.add(id);
      const sk = { id, name: cleanStr(s.name, 40) || '导入的皮肤', author: cleanStr(s.author, 40), description: cleanStr(s.description, 120) };
      for (const k of ['bg', 'bg2', 'accent', 'accent2', 'card', 'border', 'text', 'text2']) {
        if (RAW_HEX.test(String(s[k] || ''))) sk[k] = String(s[k]).toLowerCase();
      }
      sk.light = s.light === true;
      sk.radius = Math.max(0, Math.min(28, parseInt(s.radius, 10) || 12));
      if (allowedFonts.includes(s.font)) sk.font = s.font;
      if (allowedIcons.includes(s.iconStyle)) sk.iconStyle = s.iconStyle;
      if (allowedDensity.includes(s.density)) sk.density = s.density;
      const img = String(s.bgImage || '');
      if (/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]{64,}$/.test(img) && img.length <= 900000) sk.bgImage = img;
      skins.push(sk);
      if (skins.length >= 40) break;
    }
    out.flatSkins = skins;
    const skin = String(out.flatSkin || '');
    out.flatSkin = /^[a-zA-Z0-9_-]{1,40}$/.test(skin) ? skin : 'sand';
    if (typeof out.desktopWidget !== 'boolean') out.desktopWidget = out.desktopWidget === true;
    const op = Number(out.widgetOpacity);
    out.widgetOpacity = Number.isFinite(op) ? Math.max(0.55, Math.min(1, op)) : 1;
    const b = out.widgetBounds;
    out.widgetBounds = b && Number.isFinite(b.x) && Number.isFinite(b.y) ? { x: Math.round(b.x), y: Math.round(b.y) } : null;
    if (!['square', 'circle', 'vinyl', 'bg', 'mv', 'turntable'].includes(out.coverShape)) out.coverShape = 'square';
    if (!['bottom', 'cover', 'bar'].includes(out.lyricsSpecMode)) out.lyricsSpecMode = 'bottom';
    if (typeof out.lyricsSpec !== 'boolean') out.lyricsSpec = out.lyricsSpec !== false;
    if (typeof out.lyricsSpecFocus !== 'boolean') out.lyricsSpecFocus = out.lyricsSpecFocus !== false;
    {
      const op = Number(out.lyricsSpecOpacity);
      out.lyricsSpecOpacity = Number.isFinite(op) ? Math.max(0.15, Math.min(1, op)) : 0.92;
      const ht = Number(out.lyricsSpecHeight);
      out.lyricsSpecHeight = Number.isFinite(ht) ? Math.max(0.5, Math.min(1.8, ht)) : 1;
    }
    if (!['classic', 'left', 'axis', 'corner', 'side'].includes(out.npFocusLayout)) out.npFocusLayout = 'classic';
    if (!['capsule', 'horizon', 'cover-ring', 'bottle', 'pod', 'island', 'wave'].includes(out.npFocusBarStyle)) out.npFocusBarStyle = 'capsule';
    if (typeof out.superPerf !== 'boolean') out.superPerf = out.superPerf === true;
  if (typeof out.reduceMotion !== 'boolean') out.reduceMotion = out.reduceMotion === true;
    if (typeof out.smartResource !== 'boolean') out.smartResource = out.smartResource !== false;
    const ww = Number(out.widgetW), wh = Number(out.widgetH);
    out.widgetW = Number.isFinite(ww) && ww ? Math.max(220, Math.min(520, Math.round(ww))) : 364;
    out.widgetH = Number.isFinite(wh) && wh ? Math.max(70, Math.min(320, Math.round(wh))) : 174;
    out.widgetStyle = out.widgetStyle === 'immersive' ? 'immersive' : 'card';
  }
  out.pluginsEnabled = out.pluginsEnabled && typeof out.pluginsEnabled === 'object' && !Array.isArray(out.pluginsEnabled) ? out.pluginsEnabled : {};
  // v5.33：主题色（非法值回落到官方默认「绯红」）
  {
    const hex = (v, fb) => {
      const s = String(v == null ? '' : v).trim();
      return /^#[0-9a-fA-F]{6}$/.test(s) ? s.toLowerCase() : fb;
    };
    out.accentPrimary = hex(out.accentPrimary, '#fa2d48');
    out.accentSecondary = hex(out.accentSecondary, '#ff5f73');
    const tonePresets = {
      '#fa2d48|#ff5f73': '#ffb35c', '#0fb5a3|#58e2cb': '#7cc6ff', '#2f8bfd|#6fc0ff': '#8f7bff',
      '#ff6a3d|#ff3f8e': '#ffc247', '#7b61ff|#cf63ff': '#3fd0ff', '#1eaa76|#9ad85a': '#f2cf4a',
    };
    const toneFb = tonePresets[`${out.accentPrimary}|${out.accentSecondary}`] || (() => {
      const n = parseInt(out.accentSecondary.slice(1), 16);
      const ch = (v) => Math.round(v + (255 - v) * 0.28).toString(16).padStart(2, '0');
      return `#${ch((n >> 16) & 255)}${ch((n >> 8) & 255)}${ch(n & 255)}`;
    })();
    out.accentTertiary = hex(out.accentTertiary, toneFb);
    // v5.59.3：已保存的主题配色 / 歌词配色（非法条目忽略，最多各 24 组）
    out.savedThemeColors = normalizeSavedColors(out.savedThemeColors, 'theme');
    out.savedLyricColors = normalizeSavedColors(out.savedLyricColors, 'lyric');
  }
  // v5.36：热补丁更新清单地址（http/https 清单 URL，或 GitHub 仓库简写 owner/repo）
  {
    const v = String(out.updateFeed || '').trim().slice(0, 400);
    out.updateFeed = /^https?:\/\//i.test(v) || /^[\w.-]+\/[\w.-]+$/.test(v) ? v : '';
  }
  // v6.10.29：每日一次的持久化字段规范化（日期必须为本地 YYYY-MM-DD，心动歌手记录需完整有效）
  {
    const dayRx = /^\d{4}-\d{2}-\d{2}$/;
    out.updateReminderCheckedDate = dayRx.test(String(out.updateReminderCheckedDate || '')) ? String(out.updateReminderCheckedDate) : '';
    out.updateReminderShownDate = dayRx.test(String(out.updateReminderShownDate || '')) ? String(out.updateReminderShownDate) : '';
    const hd = out.homeArtistDaily;
    if (hd && typeof hd === 'object' && dayRx.test(String(hd.date || '')) && String(hd.key || '').trim() && String(hd.name || '').trim()) {
      out.homeArtistDaily = {
        date: String(hd.date),
        key: String(hd.key).trim().slice(0, 160),
        name: String(hd.name).trim().slice(0, 160),
        platform: String(hd.platform || 'netease').trim().slice(0, 24) || 'netease',
      };
    } else out.homeArtistDaily = null;
  }
  out.historyMax = 1000;
  // v5.33：新增「首页」后，老用户第一次升级时把默认落点从搜索页迁到首页（之后仍尊重用户自己的选择）
  if (!(raw && raw.homeDefaultApplied === true)) {
    if (out.lastRoute === 'search') out.lastRoute = 'home';
    out.homeDefaultApplied = true;
  }
  // v5.11：移除扁平主题（uiStyle 字段随之作废）——旧存档里 theme: 'flat' 视为浅色，uiStyle: 'flat' 直接丢弃，回落到毛玻璃主题
  if (raw && raw.theme === 'flat') out.theme = 'light';
  delete out.uiStyle;
  // v5.58：扁平风主题已正式纳入，themeStyle='flat' 合法（旧 paper 主题时代的值会在渲染层迁移）
  if (!out.themeStyle) out.themeStyle = 'glass';
  if (!['dark', 'light', 'auto'].includes(out.theme)) out.theme = 'dark';
  return out;
}

/** 极简 JSON 文件存储（收藏 / 最近播放 / 设置 / 下载记录 / 已下载曲库 / 账号凭证） */
class Store {
  constructor(file) {
    this.file = file;
    this.bakFile = `${file}.bak`;
    this.tmpFile = `${file}.tmp`;
    this.data = this.load();
    this.timer = null;
  }

  _normalize(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const settings = normalizeSettings(raw.settings, DEFAULTS.settings);
    // v6.10.17：旧存档没有桌面歌词“用户开关记忆”标记时，先默认关闭一次；之后用户每次开关都会持久化。
    if (!raw.settings || raw.settings.desktopLyricMem !== true) {
      settings.desktopLyric = false;
      settings.desktopLyricMem = true;
    }
    return {
      ...JSON.parse(JSON.stringify(DEFAULTS)),
      ...raw,
      settings,
      localPlaylists: normalizeLocalPlaylists(raw.localPlaylists),
      stats: normalizeStats(raw.stats),
      accounts: raw.accounts && typeof raw.accounts === 'object' ? raw.accounts : {},
      playbackSession: normalizePlaybackSession(raw.playbackSession),
    };
  }

  load() {
    let raw = null;
    let recoveredFromBackup = false;
    try {
      raw = this._normalize(JSON.parse(fs.readFileSync(this.file, 'utf8')));
    } catch { raw = null; }
    if (!raw) {
      try {
        raw = this._normalize(JSON.parse(fs.readFileSync(this.bakFile, 'utf8')));
        if (raw) recoveredFromBackup = true;
      } catch { raw = null; }
    }
    if (!raw) return JSON.parse(JSON.stringify(DEFAULTS));
    if (recoveredFromBackup) {
      // 主存档损坏时用上一次的备份恢复；不覆盖损坏文件，便于排查，也避免把损坏内容写回 .bak
      try {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        fs.copyFileSync(this.file, `${this.file}.corrupt-${Date.now()}`);
      } catch { /* ignore */ }
      try { fs.writeFileSync(this.file, JSON.stringify(raw), 'utf8'); } catch { /* ignore */ }
    }
    return raw;
  }

  saveNow() {
    clearTimeout(this.timer);
    this.timer = null;
    let ok = false;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const payload = JSON.stringify(this.data);
      // 原子写入：先写 .tmp，再轮换 .bak，最后 rename 覆盖主存档，避免写入中断留下半截 JSON
      fs.writeFileSync(this.tmpFile, payload, 'utf8');
      if (fs.existsSync(this.file)) {
        try { fs.copyFileSync(this.file, this.bakFile); } catch { /* ignore */ }
      }
      fs.renameSync(this.tmpFile, this.file);
      ok = true;
    } catch (e) {
      console.error('[store] save failed:', e.message);
      try { if (fs.existsSync(this.tmpFile)) fs.rmSync(this.tmpFile, { force: true }); } catch { /* ignore */ }
    }
    return ok;
  }

  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.saveNow(), 250);
  }

  get(key) {
    return this.data[key];
  }

  set(key, value) {
    this.data[key] = value;
    this.save();
  }
}

module.exports = { Store, normalizeSettings, normalizeStats, normalizePlaybackSession, DEFAULTS, normalizeQualityMap, NAV_ITEM_KEYS, normalizeLocalPlaylists };