/* ==========================================================================
   Fairy Music — Android WebView 前端入口外壳（保留移动端专属交互：金刚键/手势/横屏与平板布局）
   纯逻辑与原生桥统一来自 shared/ 与 shared/platform.js。
   ========================================================================== */
import { platform as fairyPlatform } from '../../shared/platform.js';
import { setSharedSlice } from '../../shared/app-store.js';
import * as SharedLyrics from '../../shared/lyrics.js';
import * as SharedQueue from '../../shared/queue.js';
import * as SharedSearch from '../../shared/search.js';
import * as SharedLibrary from '../../shared/library.js';
import * as SharedDataModel from '../../shared/data-model.js';
import * as SharedUtils from '../../shared/utils.js';
import { createSingleToastController } from '../../shared/ui/toast.js';
import * as TogetherCore from '../../shared/together-core.js';
import * as TogetherTransport from '../../shared/together-transport.js';
import * as IdentityCore from '../../shared/identity-core.js';
import { IdentitySyncManager } from '../../shared/identity-sync.js';

'use strict';
/* ==========================================================================
   Fairy Music Android 2.18.93
   以桌面端 v5.77.0 为模板的移动端单页应用（竖屏手机 + 横屏模式自适应）
   原生桥：统一经 shared/platform.js 适配层封装（HTTP / 本地音乐 / 播放服务 / 系统栏）
   ========================================================================== */
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (s) => SharedUtils.escapeHtml(s);
  const cssEsc = (s) => SharedUtils.cssEscapeSafe(s);
  const clamp = (v, a, b) => SharedUtils.clamp(v, a, b);
  const uidSafe = (v) => String(v == null ? '' : v);

  function fmtTime(ms) {
    return SharedUtils.formatDurationMs(ms);
  }
  function hashStr(s) {
    return SharedUtils.hashFnv1a(s);
  }
  function genId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

  /* ============================ 图标 ============================ */
  const ICONS = {
    home: '<path d="M3 10.7 12 3.4l9 7.3"/><path d="M5.5 9.2V19a1.5 1.5 0 0 0 1.5 1.5h3.2v-5.7h3.6v5.7H17a1.5 1.5 0 0 0 1.5-1.5V9.2"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20.2 20.2-3.9-3.9"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0"/>',
    heart: '<path d="M20.8 4.9a5.3 5.3 0 0 0-7.5 0L12 6.2l-1.3-1.3a5.3 5.3 0 0 0-7.5 7.5L12 21l8.8-8.6a5.3 5.3 0 0 0 0-7.5z"/>',
    heartFill: '<path fill="currentColor" stroke="none" d="M20.8 4.9a5.3 5.3 0 0 0-7.5 0L12 6.2l-1.3-1.3a5.3 5.3 0 0 0-7.5 7.5L12 21l8.8-8.6a5.3 5.3 0 0 0 0-7.5z"/>',
    play: '<path fill="currentColor" stroke="none" d="M8 5.2v13.6c0 .8.9 1.3 1.6.9l10.8-6.8c.6-.4.6-1.4 0-1.8L9.6 4.3C8.9 3.9 8 4.4 8 5.2z"/>',
    pause: '<rect fill="currentColor" stroke="none" x="6.5" y="5" width="4" height="14" rx="1.3"/><rect fill="currentColor" stroke="none" x="13.5" y="5" width="4" height="14" rx="1.3"/>',
    prev: '<path fill="currentColor" stroke="none" d="M6 5.5c0-.6.5-1 1-1s1 .4 1 1v13c0 .6-.5 1-1 1s-1-.4-1-1zM19 5.8v12.4c0 .8-.9 1.3-1.6.8L9.8 12.8c-.6-.4-.6-1.3 0-1.7l7.6-6.1c.7-.5 1.6 0 1.6.8z"/>',
    next: '<path fill="currentColor" stroke="none" d="M18 5.5c0-.6-.5-1-1-1s-1 .4-1 1v13c0 .6.5 1 1 1s1-.4 1-1zM5 5.8v12.4c0 .8.9 1.3 1.6.8l7.6-6.2c.6-.4.6-1.3 0-1.7L6.6 5c-.7-.5-1.6 0-1.6.8z"/>',
    repeat: '<path d="m17 2 4 4-4 4"/><path d="M3 11V9.5A3.5 3.5 0 0 1 6.5 6H21"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1.5a3.5 3.5 0 0 1-3.5 3.5H3"/>',
    repeat1: '<path d="m17 2 4 4-4 4"/><path d="M3 11V9.5A3.5 3.5 0 0 1 6.5 6H21"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1.5a3.5 3.5 0 0 1-3.5 3.5H3"/><path d="M11.2 10.6h1.5v4.6"/>',
    shuffle: '<path d="M16 3h5v5"/><path d="M4 20 21 3"/><path d="M21 16v5h-5"/><path d="m15 15 6 6"/><path d="m4 4 5 5"/>',
    order: '<path d="M4 6h11M4 12h11M4 18h7"/><path d="m16 14 3 3-3 3"/>',
    list: '<path d="M8 6h12M8 12h12M8 18h12"/><circle cx="4" cy="6" r="1" fill="currentColor" stroke="none"/><circle cx="4" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="4" cy="18" r="1" fill="currentColor" stroke="none"/>',
    chevronDown: '<path d="m5 9 7 7 7-7"/>',
    chevronRight: '<path d="m9 5 7 7-7 7"/>',
    more: '<circle cx="5" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.5" fill="currentColor" stroke="none"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    plusCircle: '<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>',
    settings: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.3"/><circle cx="9" cy="17" r="2.3"/>',
    moon: '<path d="M20.5 14.2A8.5 8.5 0 0 1 9.8 3.5a8.5 8.5 0 1 0 10.7 10.7z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"/>',
    disc: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.2"/><path d="M12 3a9 9 0 0 1 8.3 5.5"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M8.5 21h7"/>',
    volume: '<path d="M4 9.5v5h3.5l4.5 3.8V5.7L7.5 9.5z"/><path d="M16 8.5a5 5 0 0 1 0 7M18.8 5.8a9 9 0 0 1 0 12.4"/>',
    trash: '<path d="M4 7h16M9 7V4.5h6V7M6.5 7l.8 12.5h9.4L17.5 7M10 11v5M14 11v5"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    refresh: '<path d="M20 11a8 8 0 0 0-14.7-4M4 4v4.5h4.5M4 13a8 8 0 0 0 14.7 4M20 20v-4.5h-4.5"/>',
    edit: '<path d="M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17v3z"/><path d="m14.5 7.5 3 3"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.2"/>',
    comment: '<path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H5.2L3 22v-8.2a8.5 8.5 0 0 1 8.5-8.5h1A8.5 8.5 0 0 1 21 11.5z"/><path d="M8 10.5h8M8 14.2h5"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.2 2"/>',
    wifiOff: '<path d="m3 3 18 18M8.5 15.5a5 5 0 0 1 7 0M5 12a10 10 0 0 1 4-2.5M19 12a10 10 0 0 0-6.5-2.9M10.5 19h3"/>',
    cloud: '<path d="M7 18.5h10.5a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.4 9.7 4.5 4.5 0 0 0 7 18.5z"/>',
    equalizer: '<path d="M5 21v-6M5 9V3M11 21v-11M11 5V3M17 21v-4M17 13V3"/><circle cx="5" cy="11" r="2"/><circle cx="11" cy="7" r="2"/><circle cx="17" cy="15" r="2"/>',
    cupPhone: '<path d="M3.3 3.6 9.4 2.6 8.3 8.7 2.6 7.6Z"/><path d="M14.8 15.4 20.9 16.4 19.8 21.2 14.1 20.1Z"/><path d="M8.1 7.3c.7 2.2 1.9 3.4 3.6 4.3 1.7.9 2.6 2 3.1 3.6"/><path d="M5.1 5.2 3.9 7.2" opacity=".7"/><path d="M16.4 16.8 15.3 19.1" opacity=".7"/>',
    download: '<path d="M12 3.5v11.2M7.2 10.2 12 15l4.8-4.8"/><path d="M4.5 19.8h15"/>',
    music: '<path d="M9 18V5l10-2v13"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
    video: '<rect x="3" y="5.5" width="18" height="13" rx="3"/><path d="m10 9.2 5 2.8-5 2.8z"/>',
    chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    link: '<path d="M10.2 13.8a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.2 1.2"/><path d="M13.8 10.2a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.2-1.2"/>',
    share: '<circle cx="6" cy="12" r="2.4"/><circle cx="17.6" cy="5.6" r="2.4"/><circle cx="17.6" cy="18.4" r="2.4"/><path d="m8.2 10.8 7.2-4.1M8.2 13.2l7.2 4.1"/>',
    arrowLeft: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
    headphones: '<path d="M4 14v-2a8 8 0 0 1 16 0v2"/><rect x="3" y="13" width="4.6" height="7" rx="2.1"/><rect x="16.4" y="13" width="4.6" height="7" rx="2.1"/>',
    usb: '<path d="M12 3v15.5"/><path d="m9 6 3-3 3 3"/><circle cx="12" cy="20" r="1.6"/><path d="M12 11 7.5 8.8V6.2M12 14.2l4.5-2.3V9.8"/><rect x="6" y="4.6" width="3" height="3" rx=".7"/><rect x="15" y="8.2" width="3" height="3" rx="2.2"/>',
    speaker: '<rect x="6" y="3" width="12" height="18" rx="3"/><circle cx="12" cy="14.5" r="3.2"/><circle cx="12" cy="7.4" r="1"/>',
    bluetooth: '<path d="m7 7 10 10-5 4V3l5 4L7 17"/>',
    monitor: '<rect x="3" y="4.5" width="18" height="12" rx="2"/><path d="M8 20h8M12 16.5V20"/>',
    musicNote: '<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>'
  };
  function icon(name, size = 22, cls = '') {
    const body = ICONS[name] || ICONS.music;
    return `<svg class="ic ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  }
  function hydrateIcons(root = document) {
    $$('[data-icon]', root).forEach((el) => {
      const size = Number(el.dataset.size) || 22;
      el.innerHTML = icon(el.dataset.icon, size);
    });
  }
  function setIcon(el, name, size = 22) {
    if (!el) return;
    if (el.dataset.icon === name && el.firstChild) { el.dataset.icon = name; return; }
    el.dataset.icon = name;
    el.innerHTML = icon(name, size);
  }

  // 与桌面端 renderer/js/util.js 完全一致的默认无封面美术：居中白色音符，避免随黑胶旋转时视觉偏斜
  const PLACEHOLDER = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">' +
      '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#63636c"/><stop offset="1" stop-color="#2e2e33"/></linearGradient></defs>' +
      '<rect width="200" height="200" fill="url(#g)"/>' +
      '<g fill="none" stroke="#ffffff" stroke-opacity=".62" stroke-width="9" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="M84 128V62l50-10v56"/></g>' +
      '<circle cx="71" cy="128" r="13" fill="#ffffff" fill-opacity=".62"/>' +
      '<circle cx="121" cy="109" r="13" fill="#ffffff" fill-opacity=".62"/>' +
      '</svg>'
  );
  window.__PH = PLACEHOLDER;

  /* v2.8 横屏模式：只要视口为横屏（手机横屏 / 平板横屏）就启用左侧导航、底部播放条与双栏播放页 */
  const LANDSCAPE_MQ = window.matchMedia ? window.matchMedia('(orientation: landscape)') : null;
  const isLandscapeLayout = () => !!(LANDSCAPE_MQ && LANDSCAPE_MQ.matches);
  const isTabletLayout = isLandscapeLayout;
  /* v2.5：系统导航方式（金刚键 / 双键 / 全面屏手势）与触控输入判定 */
  let deviceState = { tablet: false, landscape: false, layout: 'portrait', sdk: 0, model: '', navMode: 'three', navModeCode: 0, gestureNav: false, insetTop: 0, insetBottom: 0, insetLeft: 0, insetRight: 0, imeBottom: 0 };
  let inputMode = 'mouse';

  const APP_VERSION = '2.18.93';
  const DESKTOP_VERSION = '5.80.0';
  const GITHUB_REPO = 'janey233/Fairy-Music';
  const RELEASE_API = 'https://api.github.com/repos/' + GITHUB_REPO + '/releases/latest';
  const RELEASE_PAGE = 'https://github.com/' + GITHUB_REPO + '/releases/latest';
  const AVATARS = ['🎧', '🌙', '🍀', '🐱', '🦊', '🌊', '⭐', '🎹', '🦋', '☁️', '🔥', '🍑'];
  function cmpVer(a, b) {
    const pa = String(a || '0').split(/[.\-+]/).map((x) => parseInt(x, 10) || 0);
    const pb = String(b || '0').split(/[.\-+]/).map((x) => parseInt(x, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const d = (pa[i] || 0) - (pb[i] || 0);
      if (d) return d > 0 ? 1 : -1;
    }
    return 0;
  }

  /* ============================ 原生桥 ============================ */
  const NF = fairyPlatform.nativeBridge;

  /* ============================ 常量 ============================ */
  const UA = 'Mozilla/5.0 (Linux; Android 14; Fairy Music) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36';
  const STORE_KEY = 'fairy_music_android_v1';
  const CHART_CACHE_KEY = 'fairy_charts_android_v1';
  const NOTIF_KEY = 'fairy_notif_asked_v1';
  const ACCENTS = [
    { id: 'coral', name: '珊瑚红', hex: '#ff4d6d', rgb: '255,77,109' },
    { id: 'amber', name: '琥珀橙', hex: '#f59e0b', rgb: '245,158,11' },
    { id: 'mint', name: '薄荷绿', hex: '#22c997', rgb: '34,201,151' },
    { id: 'sky', name: '晴空蓝', hex: '#4f9dff', rgb: '79,157,255' },
    { id: 'violet', name: '暮光紫', hex: '#9b7bff', rgb: '155,123,255' },
    { id: 'rose', name: '玫瑰粉', hex: '#f472b6', rgb: '244,114,182' }
  ];
  function normalizeHex(v) {
    return SharedUtils.normalizeHexColor(v);
  }
  function hexToRgbStr(hex) {
    return SharedUtils.hexToRgbCsv(hex);
  }
  function resolveAccent(settings) {
    const s = settings || state.settings;
    // v2.11：Material You 动态取色（Android 12+ 系统壁纸色），跟随深浅色自动选明/暗基调
    if (s && s.accent === 'system') {
      const sp = state.systemPalette;
      const hex = sp && sp.supported ? normalizeHex(resolvedMode() === 'light' ? sp.light : sp.dark) : '';
      if (hex) return { id: 'system', name: '系统取色', hex, rgb: hexToRgbStr(hex) };
    }
    if (s && s.accent === 'custom') {
      const hex = normalizeHex(s.accentCustom);
      if (hex) return { id: 'custom', name: '自定义', hex, rgb: hexToRgbStr(hex) };
    }
    return ACCENTS.find((a) => a.id === (s && s.accent)) || ACCENTS[0];
  }
  function refreshSystemPalette() {
    let sp = null;
    try { sp = NF.sync('systemPalette'); } catch (e) { sp = null; }
    if (!sp || typeof sp !== 'object' || !sp.supported) sp = { supported: false };
    state.systemPalette = sp;
    return sp;
  }
  const QUALITY = {
    standard: { br: 128000, label: '标准 128k', short: '128k' },
    higher: { br: 192000, label: '较高 192k', short: '192k' },
    exhigh: { br: 320000, label: '极高 320k', short: '320k' }
  };
  const QUALITY_PLATFORMS = [
    { id: 'netease', name: '网易云' },
    { id: 'qq', name: 'QQ音乐' },
    { id: 'kugou', name: '酷狗音乐' }
  ];
  const COVER_SHAPES = ['vinyl', 'rounded', 'circle', 'full', 'mv'];
  const DEFAULT_SETTINGS = { theme: 'glass', mode: 'dark', accent: 'coral', accentCustom: '#ff4d6d', accentRecent: ['#ff4d6d', '#4f9dff', '#22c997', '#9b7bff'], coverShape: 'vinyl', quality: 'exhigh', onlineQuality: { netease: 'exhigh', qq: 'exhigh', kugou: 'exhigh' }, downloadQuality: { netease: 'exhigh', qq: 'exhigh', kugou: 'exhigh' }, lyricSize: 1, lyricOffset: 0, showTrans: true, nickname: 'Fairy', avatar: '', searchSource: 'netease', wifiOnlyDownload: true, mobileDataTip: true, glowCover: true, lyricBreath: true, showSpectrum: true, touchGestures: true, hapticFeedback: true, reduceMotion: false, homeHidden: [] };
  /* v2.5：平台账号（在应用内官方网页登录，凭证存于原生 SharedPreferences） */
  const ACCOUNT_PLATFORMS = [
    { id: 'netease', name: '网易云音乐', short: '网易云', color: '#e5423e', loginUrl: 'https://music.163.com/m/login', hint: '绑定后会员曲库解析与个人歌单可用' },
    { id: 'qq', name: 'QQ音乐', short: 'QQ音乐', color: '#1fb56f', loginUrl: 'https://y.qq.com/n/ryqq/login', hint: '绑定后解析歌曲与下载时自动携带账号凭证' },
    { id: 'kugou', name: '酷狗音乐', short: '酷狗', color: '#2f8fff', loginUrl: 'https://m.kugou.com/', hint: '绑定后解析歌曲与下载时自动携带账号凭证' }
  ];
  const SOURCE_NAMES = { netease: '网易云', qq: 'QQ音乐', kugou: '酷狗音乐', local: '本地音乐', remote: '一起听' };
  const SOURCE_TAGS = { qq: 'QQ', kugou: '酷狗' };
  const SEARCH_SOURCES = [
    { id: 'netease', name: '网易云', desc: '网易云公开曲库 · 支持单曲、歌手、专辑与歌单搜索' },
    { id: 'qq', name: 'QQ音乐', desc: 'QQ 音乐公开搜索 · 支持单曲与歌手，免费歌曲可直接播放' },
    { id: 'kugou', name: '酷狗音乐', desc: '酷狗音乐公开搜索 · 支持单曲、歌手与歌单，免费歌曲可直接播放' }
  ];
  const TG_LAST_KEY = 'fairy_together_last_room_v1';
  const CHARTS = [
    { id: '3778678', name: '热歌榜', sub: '华语热歌 · 实时更新', badge: '热歌', c1: '#ff586e', c2: '#ff9a5c' },
    { id: '3779629', name: '新歌榜', sub: '新鲜出炉 · 每日更新', badge: '新歌', c1: '#4f9dff', c2: '#7d6bff' },
    { id: '19723756', name: '飙升榜', sub: '热度飙升 · 每小时更新', badge: '飙升', c1: '#22c997', c2: '#1b9aaa' }
  ];
  const HOT_WORDS = ['晴天', '夜曲', '告白气球', '海阔天空', '七里香', '兰亭序', '稻香', '泡沫'];
  /* v2.12：首页栏目自定义（参考网易云 8.0 / NeriPlayer 的首页栏目管理） */
  const HOME_SECTIONS = [
    { id: 'accounts', name: '平台账号', desc: '网易云、QQ音乐与酷狗的绑定入口', icon: 'link' },
    { id: 'daily', name: '每日推荐', desc: '每天 6:00 更新的个性化推荐', icon: 'musicNote' },
    { id: 'radio', name: '心动电波', desc: '从每日推荐里随机漫游一首', icon: 'disc' },
    { id: 'charts', name: '精选榜单', desc: '热歌榜、新歌榜与飙升榜', icon: 'chart' },
    { id: 'recent', name: '最近播放', desc: '最近听过的歌曲与播放记录', icon: 'clock' }
  ];
  const PLAYBACK_SPEEDS = [0.75, 1, 1.25, 1.5, 2];
  const MODE_NAMES = { 0: '顺序播放', 1: '列表循环', 2: '单曲循环', 3: '随机播放' };
  const MODE_ICONS = { 0: 'order', 1: 'repeat', 2: 'repeat1', 3: 'shuffle' };
  const GRADS = [['#ff6b7f', '#ff9f5a'], ['#4f9dff', '#7b6bff'], ['#22c997', '#1c9bb5'], ['#f59e0b', '#ef6c57'], ['#9b7bff', '#e06bd6'], ['#f472b6', '#fb7185']];
  const LOCAL_SORTS = [
    { id: 'default', name: '默认' },
    { id: 'title', name: '歌名' },
    { id: 'artist', name: '歌手' },
    { id: 'duration', name: '时长' }
  ];
  const WEEK = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

  /* ============================ 状态 ============================ */
  const state = {
    settings: Object.assign({}, DEFAULT_SETTINGS),
    systemPalette: null,
    liked: [],
    playlists: [],
    recent: [],
    historySearch: [],
    stats: { plays: 0, listeningMs: 0, days: {}, hours: new Array(24).fill(0), sources: {}, sourceMs: {}, songs: {}, completed: 0 },
    playMode: 1,
    session: null,
    accounts: { netease: null, qq: null, kugou: null }
  };
  const registry = new Map();
  let currentView = 'home';
  let openSheetId = null;
  let listSheetState = null;
  let pickTarget = null;
  let trackActionsTrack = null;
  let dialogState = null;
  var mobileToastCtrl = null;
  let radioDefaultText = '从每日推荐里随机播放一首。';

  const player = {
    queue: [],
    index: -1,
    mode: 1,
    status: 'idle',
    position: 0,
    duration: 0,
    speed: 1,
    errorSeq: 0,
    previewToastUid: '',
    requestedAt: 0,
    pendingUid: '',
    pendingUntil: 0,
    nativeTrackId: '',
    restored: false,
    pendingSeek: 0
  };
  let playToken = 0;
  let seekDragging = false;

  const homeData = { daily: [], charts: {} };
  let homeLoading = false;

  const searchState = { q: '', type: 'song', sort: 'default', platform: 'netease', list: [], albums: [], artists: [], playlists: [] };
  const videoState = { q: '', list: [], loading: false, seq: 0, playing: null, error: '' };
  const searchCache = new Map();
  let searchSeq = 0;
  let searchTimer = null;

  /* 专辑 / 歌手 / 歌单详情缓存（v2.0） */
  const albumState = { id: '', name: '', artist: '', cover: '', year: '', company: '', tracks: [], loading: false, error: '' };
  const albumCache = new Map();
  const artistDetail = { platform: '', id: '', sort: 'hot', info: null, songs: [], loading: false, error: '', seq: 0 };
  const playlistDetail = { platform: '', id: '', info: null, songs: [], loading: false, error: '', seq: 0 };
  const artistCache = new Map();
  const playlistCache = new Map();

  /* 评论状态（v2.0） */
  const commentState = { uid: '', tab: 'hot', page: 1, hot: [], list: [], total: 0, more: false, loading: false, error: '', seq: 0, source: 'netease' };
  const commentCache = new Map();

  /* 动态 MV 封面（v2.0） */
  const mvCover = { uid: '', key: '', status: 'idle', seq: 0, bvid: '', url: '', title: '' };
  const mvMatchCache = new Map();

  /* 原生音效均衡器状态（v1.1） */
  const fxState = { available: true, enabled: false, preset: 'custom', bandCount: 5, freqs: [60, 230, 910, 3600, 14000], levels: [0, 0, 0, 0, 0], bass: 0, virtual: 0, loud: 0, presets: [] };
  let fxLoaded = false;
  let fxDragging = null;
  let fxApplyTimer = null;
  let fxApplySeq = 0;

  /* 睡眠定时状态（v1.1） */
  const sleepState = { at: 0, end: false, wasActive: false };
  let sleepSheetKey = '';

  /* 一起听状态（v2.4：手机既是听众也能当房主；直连 + 备用信令自动切换） */
  const together = {
    role: '', room: '', peer: null, conn: null, call: null, state: null, recvAt: 0,
    connected: false, joining: false, seq: 0, joinTimer: 0, tickTimer: 0, lastSeen: 0,
    hostName: '', status: '', statusType: '', silentStream: null, audioCtx: null,
    hasStream: false, audioBlocked: false,
    rev: 0, qRev: 0, queue: null, members: [], settings: null,
    rtt: 0, clockOffset: 0, clockSynced: false, lastStateAt: 0,
    hostOffline: false, reconnecting: false, everConnected: false, reconnectAttempt: 0,
    reconnectTimer: 0, pingTimer: 0, watchdogTimer: 0, linkGen: 0, selfId: '', selfName: '',
    transport: '', prefTransport: '', attempt: 0, mqttBus: null, mqttPc: null, mqttGuestSig: '',
    /* v2.4 房主侧 */
    hostBusy: false, guests: new Map(), calls: new Map(), hostTimer: 0, hostSoonTimer: 0,
    hostPeerDown: false, hostRetryTimer: 0, hostLastQSig: '', hostLastQSigAt: 0,
    mqttHostBus: null, mqttHostPcs: new Map(), mqttHostReady: false, mqttSecureHostBus: null,
    roomKey: '', roomPassHash: '', passHash: '', banKeys: new Set(), rateLimiter: null, clockEst: null,
    joinPassword: '', kicked: false, intentionalClose: false, selfDjGraceTimer: 0, linkKind: '',
    /* v2.11：听众操作待确认、静默同步、房主清理与 DJ 歌单共享 */
    pendingCmd: null, guestBaseState: null, cmdSeq: 0, lastSyncReqAt: 0, guestSweepAt: 0,
    hostBroadcasting: false, djQueueSig: '',
    captureCtx: null, captureStream: null, captureProc: null, captureMute: null,
    captureAbort: null, captureReader: null, capturePending: null, captureStopped: false, captureActive: false
  };

  /* 下载管理状态（v1.4） */
  const downloads = { items: [], tab: 'done', pollTimer: 0, starting: new Set(), structSig: '', clearing: false };
  const aboutState = { checking: false, status: 'idle', release: null, error: '', fetchedAt: 0 };
  const accountsState = { loaded: false, busy: '', cookies: {}, loginSeq: 0, manual: null, qrLogin: null, qrSeq: 0, qrTimer: 0, playlists: { netease: { loading: false, loaded: false, error: '', list: [] } }, verifyError: '' };
  let qualityPanelPlatform = 'netease';

  const localCoverCache = new Map();
  const coverQueue = [];
  const coverQueued = new Set();
  let coverActive = 0;
  let localTracks = [];
  let localScanned = false;
  let localScanning = false;
  let localAutoTried = false;

  const localMatchCache = new Map();
  const LOCAL_MATCH_KEY = 'fairy_local_match_v1';
  let localMatchSeq = 0;
  const lyricsState = { uid: '', lines: [], active: -1, loading: false, loaded: false, note: '', match: null };
  let lyricsToken = 0;
  let lyricsUserScrollUntil = 0;
  let lyricsScrollRaf = 0;
  const lyricsCache = new Map();

  let volHideTimer = null;
  let volSendTimer = null;
  let statsTurn = 0;

  /* ============================ 工具 ============================ */
  function neteaseOuter(id) { return 'https://music.163.com/song/media/outer/url?id=' + encodeURIComponent(String(id)) + '.mp3'; }
  function sizedCover(cover, n) {
    if (!cover) return '';
    if (cover.startsWith('data:')) return cover;
    if (/music\.126\.net/.test(cover)) {
      if (/[?&]param=\d+y\d+/.test(cover)) return cover.replace(/param=\d+y\d+/, 'param=' + n + 'y' + n);
      return cover + (cover.includes('?') ? '&' : '?') + 'param=' + n + 'y' + n;
    }
    if (/y\.qq\.com\/music\/photo_new/.test(cover)) return cover.replace(/R\d+x\d+/, 'R' + n + 'x' + n);
    if (/\{size\}/.test(cover)) return cover.replace('{size}', String(n));
    return cover;
  }
  function decodeEntities(s) {
    return String(s == null ? '' : s)
      .replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
      .replace(/&#x([0-9a-f]+);/gi, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch (e) { return ''; } })
      .replace(/&#(\d+);/g, (_, n) => { try { return String.fromCodePoint(Number(n)); } catch (e) { return ''; } })
      .replace(/&amp;/g, '&');
  }
  function stripTags(s) { return decodeEntities(String(s == null ? '' : s).replace(/<[^>]*>/g, '')); }
  function sourceName(src) { return SOURCE_NAMES[src] || '网易云'; }
  function normalizeQualityMap(raw, legacy) {
    const out = {};
    const fallback = QUALITY[legacy] ? legacy : 'exhigh';
    QUALITY_PLATFORMS.forEach((p) => {
      const v = raw && typeof raw === 'object' ? raw[p.id] : '';
      out[p.id] = QUALITY[v] ? v : fallback;
    });
    return out;
  }
  function qualityIdFor(source, kind = 'online') {
    const key = kind === 'download' ? 'downloadQuality' : 'onlineQuality';
    const map = state.settings[key] || {};
    const pid = QUALITY_PLATFORMS.some((x) => x.id === source) ? source : 'netease';
    const v = map[pid];
    return QUALITY[v] ? v : (QUALITY[state.settings.quality] ? state.settings.quality : 'exhigh');
  }
  function qualityFor(source, kind = 'online') {
    return QUALITY[qualityIdFor(source, kind)] || QUALITY.exhigh;
  }
  function normalizeTrack(raw) {
    return SharedDataModel.normalizeMobileTrack(raw);
  }
  function cleanTrack(t) {
    return SharedDataModel.cleanMobileTrack(t);
  }
  function reg(list) {
    (list || []).forEach((t) => { if (t && t.uid) registry.set(t.uid, t); });
    return list;
  }
  function regTrack(t) { if (t && t.uid) registry.set(t.uid, t); return t; }
  function findTrackByUid(uid) {
    if (!uid) return null;
    const fromPl = state.playlists.reduce((hit, p) => hit || (p.tracks || []).find((t) => t.uid === uid), null);
    return registry.get(uid) || state.liked.find((t) => t.uid === uid) || state.recent.find((t) => t.uid === uid) ||
      localTracks.find((t) => t.uid === uid) || searchState.list.find((t) => t.uid === uid) || fromPl ||
      player.queue.find((t) => t.uid === uid) || null;
  }
  function isLiked(uid) { return state.liked.some((t) => t.uid === uid); }
  function gradientFor(name) { return GRADS[hashStr(String(name || '歌')) % GRADS.length]; }
  function firstChar(name) { return String(name || '歌').trim().charAt(0) || '歌'; }
  function currentTrack() { return player.index >= 0 && player.index < player.queue.length ? player.queue[player.index] : null; }
  function isCurrentUid(uid) { const c = currentTrack(); return !!(c && c.uid === uid); }

  function loadState() {
    let raw = null;
    try { raw = JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch (e) { raw = null; }
    const s = raw || {};
    const savedSettings = (s.settings && typeof s.settings === 'object') ? s.settings : {};
    state.settings = Object.assign({}, DEFAULT_SETTINGS, savedSettings);
    if (!ACCENTS.some((a) => a.id === state.settings.accent) && !['custom', 'system'].includes(state.settings.accent)) state.settings.accent = 'coral';
    state.settings.accentCustom = normalizeHex(state.settings.accentCustom) || '#ff4d6d';
    if (state.settings.accent === 'custom' && !normalizeHex(state.settings.accentCustom)) state.settings.accent = 'coral';
    const rec = Array.isArray(state.settings.accentRecent) ? state.settings.accentRecent.map(normalizeHex).filter(Boolean) : [];
    state.settings.accentRecent = Array.from(new Set(rec.concat(DEFAULT_SETTINGS.accentRecent))).slice(0, 6);
    if (Array.isArray(state.settings.accentRecent) && state.settings.accent === 'custom') {
      state.settings.accentRecent = Array.from(new Set([state.settings.accentCustom].concat(state.settings.accentRecent).filter(Boolean))).slice(0, 6);
    }
    if (!['glass', 'flat'].includes(state.settings.theme)) state.settings.theme = 'glass';
    if (!['dark', 'light', 'auto'].includes(state.settings.mode)) state.settings.mode = 'dark';
    if (!COVER_SHAPES.includes(state.settings.coverShape)) state.settings.coverShape = 'vinyl';
    if (!QUALITY[state.settings.quality]) state.settings.quality = 'exhigh';
    // v2.2：老版本只有单一 quality，首次升级时把它作为三个平台的初始音质；新版本各平台独立保存
    const legacyQuality = QUALITY[savedSettings.quality] ? savedSettings.quality : 'exhigh';
    state.settings.onlineQuality = normalizeQualityMap(savedSettings.onlineQuality, legacyQuality);
    state.settings.downloadQuality = normalizeQualityMap(savedSettings.downloadQuality, legacyQuality);
    state.settings.quality = state.settings.onlineQuality.netease;
    if (!SEARCH_SOURCES.some((x) => x.id === state.settings.searchSource)) state.settings.searchSource = 'netease';
    if (!AVATARS.includes(state.settings.avatar)) state.settings.avatar = '';
    ['wifiOnlyDownload', 'mobileDataTip', 'glowCover', 'lyricBreath', 'showSpectrum', 'touchGestures', 'hapticFeedback', 'reduceMotion'].forEach((k) => {
      if (typeof state.settings[k] !== 'boolean') state.settings[k] = !!DEFAULT_SETTINGS[k];
    });
    state.settings.homeHidden = Array.isArray(savedSettings.homeHidden)
      ? Array.from(new Set(savedSettings.homeHidden.filter((id) => HOME_SECTIONS.some((s) => s.id === id))))
      : [];
    searchState.platform = state.settings.searchSource;
    state.settings.lyricSize = clamp(Number(state.settings.lyricSize) || 1, 0.85, 1.3);
    state.settings.lyricOffset = clamp(Math.round((Number(state.settings.lyricOffset) || 0) * 10) / 10, -2, 2);
    state.liked = reg((Array.isArray(s.liked) ? s.liked : []).map(normalizeTrack).filter(Boolean));
    state.playlists = (Array.isArray(s.playlists) ? s.playlists : []).map((p) => ({
      id: String(p.id || genId()),
      name: String(p.name || '未命名歌单'),
      tracks: reg((Array.isArray(p.tracks) ? p.tracks : []).map(normalizeTrack).filter(Boolean))
    }));
    state.recent = reg((Array.isArray(s.recent) ? s.recent : []).map(normalizeTrack).filter(Boolean));
    state.historySearch = (Array.isArray(s.historySearch) ? s.historySearch : []).map(String).filter(Boolean).slice(0, 10);
    const st0 = s.stats || {};
    const statsDays = st0.days && typeof st0.days === 'object' && !Array.isArray(st0.days) ? st0.days : {};
    const statsHours = Array.isArray(st0.hours) && st0.hours.length === 24 ? st0.hours.map((v) => Number(v) || 0) : new Array(24).fill(0);
    const statsSources = st0.sources && typeof st0.sources === 'object' ? st0.sources : {};
    const statsSourceMs = st0.sourceMs && typeof st0.sourceMs === 'object' ? st0.sourceMs : {};
    const statsSongs = st0.songs && typeof st0.songs === 'object' && !Array.isArray(st0.songs) ? st0.songs : {};
    state.stats = {
      plays: Number(st0.plays) || 0, listeningMs: Number(st0.listeningMs) || 0,
      days: statsDays, hours: statsHours, sources: statsSources, sourceMs: statsSourceMs, songs: statsSongs,
      completed: Number(st0.completed) || 0
    };
    state.playMode = [0, 1, 2, 3].includes(Number(s.playMode)) ? Number(s.playMode) : 1;
    player.mode = state.playMode;
    const ss = s.session && typeof s.session === 'object' ? s.session : null;
    let savedSession = null;
    if (ss && Array.isArray(ss.queue)) {
      const sq = reg(ss.queue.map(normalizeTrack).filter(Boolean)).slice(0, 150);
      const idx = clamp(Number(ss.index) | 0, 0, Math.max(0, sq.length - 1));
      const savedAt = Number(ss.savedAt) || 0;
      if (sq.length && savedAt && Date.now() - savedAt < 30 * 86400000) {
        savedSession = {
          queue: sq, index: idx,
          position: Math.max(0, Number(ss.position) || 0),
          duration: Math.max(0, Number(ss.duration) || 0),
          mode: [0, 1, 2, 3].includes(Number(ss.mode)) ? Number(ss.mode) : state.playMode,
          savedAt
        };
      }
    }
    state.accounts = { netease: null, qq: null, kugou: null };
    if (s.accounts && typeof s.accounts === 'object') {
      ACCOUNT_PLATFORMS.forEach((pf) => {
        const a = s.accounts[pf.id];
        if (a && a.loggedIn) {
          state.accounts[pf.id] = {
            loggedIn: true,
            nickname: String(a.nickname || (pf.short + '账号')),
            avatar: String(a.avatar || ''),
            uid: String(a.uid || ''),
            at: Number(a.at) || 0
          };
        }
      });
    }
    state.session = savedSession;
  }
  function buildSessionSnapshot() {
    if (together.role === 'guest') return null;
    const cur = currentTrack();
    if (!player.queue.length || player.index < 0 || !cur) return null;
    let queue = player.queue;
    let index = player.index;
    if (queue.length > 150) {
      const start = clamp(index - 50, 0, queue.length - 150);
      queue = queue.slice(start, start + 150);
      index -= start;
    }
    return {
      queue: queue.map(cleanTrack).filter(Boolean),
      index,
      position: Math.max(0, Math.round(player.position || 0)),
      duration: Math.max(0, Math.round(player.duration || cur.duration || 0)),
      mode: player.mode,
      savedAt: Date.now()
    };
  }
  function saveState() {
    try {
      const liveSession = buildSessionSnapshot();
      if (liveSession) state.session = liveSession;
      const sess = state.session && state.session.queue && state.session.queue.length ? state.session : null;
      const payload = {
        v: 1,
        settings: state.settings,
        liked: state.liked.map(cleanTrack),
        playlists: state.playlists.map((p) => ({ id: p.id, name: p.name, tracks: p.tracks.map(cleanTrack) })),
        recent: state.recent.slice(0, 60).map(cleanTrack),
        historySearch: state.historySearch.slice(0, 10),
        stats: state.stats,
        accounts: state.accounts,
        playMode: player.mode,
        session: sess ? {
          queue: sess.queue.map(cleanTrack).filter(Boolean),
          index: sess.index, position: Math.max(0, Math.round(sess.position || 0)),
          duration: Math.max(0, Math.round(sess.duration || 0)), mode: sess.mode, savedAt: sess.savedAt
        } : null
      };
      localStorage.setItem(STORE_KEY, JSON.stringify(payload));
    } catch (e) { /* 存储已满时忽略 */ }
  }

  /* ============================ 主题 ============================ */
  const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  let deviceNight = true;
  function systemPrefersDark() {
    if (mq) return mq.matches;
    return deviceNight;
  }
  function resolvedMode() {
    const m = state.settings.mode;
    if (m === 'auto') return systemPrefersDark() ? 'dark' : 'light';
    return m === 'light' ? 'light' : 'dark';
  }
  function applyTheme() {
    const s = state.settings;
    const mode = resolvedMode();
    const accent = resolveAccent(s);
    const root = document.documentElement;
    root.dataset.theme = s.theme === 'flat' ? 'flat' : 'glass';
    root.dataset.mode = mode;
    root.dataset.cover = COVER_SHAPES.includes(s.coverShape) ? s.coverShape : 'vinyl';
    root.dataset.showTrans = s.showTrans ? '1' : '0';
    root.dataset.glow = s.glowCover ? '1' : '0';
    root.dataset.breath = s.lyricBreath ? '1' : '0';
    root.dataset.spectrum = s.showSpectrum ? '1' : '0';
    let motionMq = null;
    try { motionMq = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null; } catch (_) {}
    root.dataset.motion = (s.reduceMotion || (motionMq && motionMq.matches)) ? 'reduced' : 'full';
    if (motionMq && !motionMq.__fairyMotionBound && typeof motionMq.addEventListener === 'function') {
      motionMq.__fairyMotionBound = true;
      motionMq.addEventListener('change', () => { try { applyTheme(); } catch (_) {} });
    }
    root.style.setProperty('--accent', accent.hex);
    root.style.setProperty('--accent-rgb', accent.rgb);
    root.style.setProperty('--lyric-scale', String(clamp(Number(s.lyricSize) || 1, 0.85, 1.3)));
    const tc = document.querySelector('meta[name="theme-color"]');
    const bg = getComputedStyle(root).getPropertyValue('--bg').trim() || '#0b0b10';
    if (tc) tc.setAttribute('content', bg);
    setIcon($('#btnMode'), mode === 'dark' ? 'sun' : 'moon', 20);
    setIcon($('#railMode'), mode === 'dark' ? 'sun' : 'moon', 19);
    NF.call('setUi', { bg, darkIcons: mode === 'light' }).catch(() => {});
    document.body.classList.toggle('light-theme', mode === 'light');
    try { applyHomeSections(); } catch (e) { /* ignore */ }
    try { syncMvCover(); } catch (e) { /* ignore */ }
  }
  function toggleQuickMode() {
    const cur = resolvedMode();
    state.settings.mode = cur === 'dark' ? 'light' : 'dark';
    saveState();
    applyTheme();
    syncSettingsUI();
  }

  /* ============================ 弹窗 / 提示 / 浮层 ============================ */
  function toast(msg, ms = 1900) {
    if (!mobileToastCtrl) mobileToastCtrl = createSingleToastController({ getEl: () => $('#toast') });
    mobileToastCtrl.show(msg, ms);
  }
  function vibrate(ms = 8) {
    if (!state.settings || state.settings.hapticFeedback === false) return;
    try { NF.call('vibrate', { ms }).catch(() => {}); } catch (e) { /* ignore */ }
  }
  function setInputMode(mode) {
    const m = mode === 'touch' ? 'touch' : 'mouse';
    if (inputMode === m && document.documentElement.dataset.input === m) return;
    inputMode = m;
    document.documentElement.dataset.input = m;
  }
  function initInputDetection() {
    const markTouch = () => setInputMode('touch');
    window.addEventListener('touchstart', markTouch, { passive: true, capture: true });
    window.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch' || e.pointerType === 'pen') markTouch();
      else if (e.pointerType === 'mouse' && !isTabletLayout()) setInputMode('mouse');
    }, true);
    if (window.matchMedia && matchMedia('(hover: none) and (pointer: coarse)').matches) setInputMode('touch');
    if (!document.documentElement.dataset.input) setInputMode(isTabletLayout() ? 'touch' : 'mouse');
  }
  function navModeLabel(mode) {
    return mode === 'gesture' ? '手势导航' : (mode === 'two' ? '双键导航' : '三键导航');
  }
  /* 读取原生设备信息：导航方式（金刚键 / 手势）、系统栏安全距离、设备形态，并同步到 CSS / 设置页 */
  function applyDeviceInfo(dev) {
    dev = dev || {};
    const codeRaw = Number(dev.navModeCode);
    const navCode = Number.isFinite(codeRaw) ? codeRaw : (dev.gestureNav ? 2 : 0);
    const navMode = (dev.navMode === 'gesture' || dev.navMode === 'two' || dev.navMode === 'three')
      ? dev.navMode : (navCode >= 2 ? 'gesture' : (navCode === 1 ? 'two' : 'three'));
    const landscapeLayout = isLandscapeLayout();
    deviceState = {
      tablet: !!dev.tablet,
      landscape: landscapeLayout,
      layout: landscapeLayout ? 'landscape' : 'portrait',
      sdk: Number(dev.sdk) || 0,
      model: String(dev.model || ''),
      navMode: navMode,
      navModeCode: navCode,
      gestureNav: navMode === 'gesture',
      insetTop: Number(dev.insetTop) || 0,
      insetBottom: Number(dev.insetBottom) || 0,
      insetLeft: Number(dev.insetLeft) || 0,
      insetRight: Number(dev.insetRight) || 0,
      imeBottom: Number(dev.imeBottom) || 0
    };
    const root = document.documentElement;
    root.dataset.navMode = navMode;
    root.dataset.device = deviceState.tablet ? 'tablet' : 'phone';
    root.dataset.layout = deviceState.layout;
    root.style.setProperty('--safe-top', deviceState.insetTop + 'px');
    root.style.setProperty('--safe-bottom', deviceState.insetBottom + 'px');
    root.style.setProperty('--safe-left', deviceState.insetLeft + 'px');
    root.style.setProperty('--safe-right', deviceState.insetRight + 'px');
    const label = navModeLabel(navMode);
    const nv = $('#navModeValue'); if (nv) nv.textContent = label;
    const nh = $('#navModeHint'); if (nh) nh.textContent = label;
    const nd = $('#navModeDesc');
    if (nd) {
      nd.textContent = navMode === 'gesture'
        ? '已识别全面屏手势：屏幕边缘右滑返回，内容区左右滑动切换页面'
        : (navMode === 'two' ? '已识别双键导航：返回键逐层关闭弹层与页面' : '已识别三键导航（金刚键）：返回键逐层关闭弹层与页面');
    }
    const na = $('#navAdaptHint');
    if (na) {
      na.textContent = navMode === 'gesture'
        ? '触控设备已放大点击区域并启用滑动手势：左右滑切换页面、下滑收起面板、左边缘右滑返回。'
        : '已适配三键导航：底部预留系统栏安全距离，返回键逐层关闭弹层与页面；同时保留左右滑切换与下滑关闭手势。';
    }
    const lv = $('#layoutModeValue'); if (lv) lv.textContent = landscapeLayout ? '横屏模式' : '竖屏模式';
    const ld = $('#layoutModeDesc');
    if (ld) {
      ld.textContent = landscapeLayout
        ? '横屏布局已开启：左侧导航、底部播放条与双栏播放页'
        : '旋转到横屏自动开启左侧导航与底部播放条';
    }
    const lh = $('#layoutModeHint'); if (lh) lh.textContent = landscapeLayout ? '横屏模式' : '竖屏模式';
    if (landscapeLayout) setInputMode('touch');
    else setInputMode((window.matchMedia && matchMedia('(pointer: coarse)').matches) ? 'touch' : 'mouse');
  }
  function copyText(text) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, text.length);
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }

  function openDialog(opts) {
    opts = opts || {};
    return new Promise((resolve) => {
      if (dialogState) {
        const prev = dialogState;
        dialogState = null;
        prev.resolve(false);
      }
      const value = opts.value !== undefined ? opts.value : null;
      dialogState = { resolve, hasInput: value !== null, validate: opts.validate || null };
      $('#dialogTitle').textContent = opts.title || '提示';
      const msg = $('#dialogMsg');
      msg.textContent = opts.message || '';
      msg.style.display = opts.message ? '' : 'none';
      const input = $('#dialogInput');
      if (dialogState.hasInput) {
        input.classList.add('show');
        input.value = value || '';
        input.placeholder = opts.placeholder || '';
      } else {
        input.classList.remove('show');
        input.value = '';
      }
      const cancel = $('#dialogCancel');
      const ok = $('#dialogOk');
      if (opts.cancelText === null) cancel.style.display = 'none';
      else { cancel.style.display = ''; cancel.textContent = opts.cancelText || '取消'; }
      ok.textContent = opts.confirmText || '确定';
      ok.classList.toggle('primary', !opts.danger);
      ok.classList.toggle('danger', !!opts.danger);
      const wrap = $('#dialog');
      wrap.classList.add('show');
      wrap.setAttribute('aria-hidden', 'false');
      if (dialogState.hasInput) {
        setTimeout(() => { try { input.focus(); input.select(); } catch (e) {} }, 260);
      }
    });
  }
  function closeDialog(result) {
    if (!dialogState) return;
    const st = dialogState;
    dialogState = null;
    const wrap = $('#dialog');
    wrap.classList.remove('show');
    wrap.setAttribute('aria-hidden', 'true');
    try { $('#dialogInput').blur(); } catch (e) {}
    st.resolve(result);
  }
  function submitDialog() {
    if (!dialogState) return;
    if (dialogState.hasInput) {
      const v = $('#dialogInput').value.trim();
      if (!v) { toast('请输入内容'); return; }
      if (dialogState.validate) {
        const err = dialogState.validate(v);
        if (err) { toast(err); return; }
      }
      closeDialog(v);
    } else {
      closeDialog(true);
    }
  }

  function showSheet(id) {
    if (openSheetId && openSheetId !== id) {
      const prev = $('#' + openSheetId);
      if (prev) { prev.classList.remove('show'); prev.setAttribute('aria-hidden', 'true'); }
    }
    openSheetId = id;
    document.body.classList.add('sheet-open');
    const sheet = $('#' + id);
    if (sheet) sheet.classList.add('show');
    if (sheet) sheet.setAttribute('aria-hidden', 'false');
    const bd = $('#backdrop');
    if (bd) bd.classList.add('show');
    if (id !== 'sheetDownloads') stopDownloadPollIfIdle();
  }
  function hideSheet() {
    if (!openSheetId) return;
    const closing = openSheetId;
    const sheet = $('#' + closing);
    if (sheet) { sheet.classList.remove('show'); sheet.setAttribute('aria-hidden', 'true'); }
    if (closing === 'sheetPick') pickTarget = null;
    if (closing === 'sheetTrackActions') trackActionsTrack = null;
    if (closing === 'sheetAccounts') stopNeteaseQr(true);
    openSheetId = null;
    document.body.classList.remove('sheet-open');
    const bd = $('#backdrop');
    if (bd) bd.classList.remove('show');
    stopDownloadPollIfIdle();
  }

  /* ============================ 平台账号绑定（v2.5） ============================ */
  function accountPlatform(id) {
    return ACCOUNT_PLATFORMS.find((p) => p.id === id) || ACCOUNT_PLATFORMS[0];
  }
  function accountMeta(id) {
    const a = state.accounts && state.accounts[id];
    return (a && a.loggedIn) ? a : null;
  }
  function isAccountBound(id) { return !!accountMeta(id); }
  function cookieLooksValid(platform, cookie) {
    const c = String(cookie || '');
    if (!c) return false;
    if (platform === 'netease') return c.includes('MUSIC_U=');
    if (platform === 'qq') return /(?:^|;\s*)(uin|p_uin|luin|qqmusic_key|qm_keystones|skey)=/.test(c);
    if (platform === 'kugou') return c.includes('userid=') || c.includes('token=');
    return false;
  }
  function accountCookieForUrl(url) {
    let host = '';
    try { host = new URL(url, location.href).hostname.toLowerCase(); } catch (e) { host = ''; }
    if (!host) return '';
    let pid = '';
    if (/(^|\.)(music\.163\.com|163\.com|126\.net)$/.test(host)) pid = 'netease';
    else if (/(^|\.)(qq\.com|gtimg\.cn)$/.test(host)) pid = 'qq';
    else if (/(^|\.)kugou\.com$/.test(host)) pid = 'kugou';
    return pid ? (accountsState.cookies[pid] || '') : '';
  }
  function updateAccountEntryUI() {
    const homeEl = $('#homeAccounts');
    if (homeEl) {
      homeEl.innerHTML = ACCOUNT_PLATFORMS.map((pf) => {
        const a = accountMeta(pf.id);
        return '<button class="home-acct-chip' + (a ? ' bound' : '') + '" type="button" data-acct-jump="' + pf.id + '" style="--pc:' + pf.color + '">' +
          '<span class="acct-dot"></span>' +
          '<span class="home-acct-tx"><b>' + esc(pf.short) + '</b><small>' + (a ? esc(a.nickname) : '未绑定') + '</small></span>' +
          '<span class="home-acct-mark">' + icon(a ? 'check' : 'chevronRight', 13) + '</span>' +
        '</button>';
      }).join('');
    }
    const mineEl = $('#mineAccounts');
    if (mineEl) {
      mineEl.innerHTML = ACCOUNT_PLATFORMS.map((pf) => {
        const a = accountMeta(pf.id);
        return '<button class="account-mini-row' + (a ? ' bound' : '') + '" type="button" data-acct-jump="' + pf.id + '" style="--pc:' + pf.color + '">' +
          '<span class="acct-logo">' + icon('musicNote', 16) + '</span>' +
          '<span class="acct-mini-main"><b>' + esc(pf.short) + '</b><small>' + (a ? esc(a.nickname || '已绑定') : '未绑定') + '</small></span>' +
          '<span class="acct-state' + (a ? ' on' : '') + '">' + (a ? '已绑定' : '去绑定') + '</span>' +
        '</button>';
      }).join('');
    }
    const bound = ACCOUNT_PLATFORMS.filter((pf) => isAccountBound(pf.id));
    const setSub = $('#setAccountSub');
    if (setSub) setSub.textContent = bound.length ? ('已绑定 ' + bound.length + ' 个平台 · ' + bound.map((p) => p.short).join('、')) : '网易云 · QQ音乐 · 酷狗音乐';
  }
  function updateAccountUI() {
    updateAccountEntryUI();
    if (openSheetId === 'sheetAccounts') renderAccountsSheet();
  }
  async function loadAccounts() {
    if (accountsState.loaded) { updateAccountEntryUI(); return; }
    let nativeOk = false;
    try {
      const res = await NF.call('platformAuth', { action: 'all' }, 8000);
      if (res && res.accounts && typeof res.accounts === 'object') {
        nativeOk = true;
        state.accounts = { netease: null, qq: null, kugou: null };
        ACCOUNT_PLATFORMS.forEach((pf) => {
          const item = res.accounts[pf.id];
          if (item && item.loggedIn) {
            state.accounts[pf.id] = {
              loggedIn: true,
              nickname: String(item.nickname || (pf.short + '账号')),
              avatar: String(item.avatar || ''),
              uid: String(item.uid || ''),
              at: Number(item.at) || 0
            };
            if (item.cookie && cookieLooksValid(pf.id, item.cookie)) accountsState.cookies[pf.id] = String(item.cookie);
          }
        });
      }
    } catch (e) { /* 旧版原生桥或浏览器预览：退回本地存储 */ }
    if (!nativeOk) {
      try {
        const raw = JSON.parse(localStorage.getItem('fairy_accounts_fallback_v1') || '{}');
        ACCOUNT_PLATFORMS.forEach((pf) => {
          const item = raw[pf.id];
          if (item && item.cookie && cookieLooksValid(pf.id, item.cookie)) {
            accountsState.cookies[pf.id] = String(item.cookie);
            if (!state.accounts[pf.id]) {
              state.accounts[pf.id] = { loggedIn: true, nickname: String(item.nickname || (pf.short + '账号')), avatar: '', uid: String(item.uid || ''), at: Number(item.at) || 0 };
            }
          }
        });
      } catch (e) { /* ignore */ }
    }
    accountsState.loaded = true;
    saveState();
    updateAccountUI();
    ACCOUNT_PLATFORMS.forEach((pf) => { if (isAccountBound(pf.id) && pf.id !== 'netease') refreshAccountProfile(pf.id); });
  }
  async function saveAccountCredentials(platform, cookie, metaPatch) {
    const pf = accountPlatform(platform);
    const ck = String(cookie || '').trim();
    if (!cookieLooksValid(platform, ck)) throw new Error('未检测到有效的登录凭证，请先完成登录');
    accountsState.cookies[platform] = ck;
    const meta = Object.assign({ loggedIn: true, nickname: pf.short + '账号', avatar: '', uid: '', at: Date.now() }, metaPatch || {});
    state.accounts[platform] = { loggedIn: true, nickname: String(meta.nickname), avatar: String(meta.avatar || ''), uid: String(meta.uid || ''), at: Number(meta.at) || Date.now() };
    saveState();
    try {
      await NF.call('platformAuth', { action: 'save', platform, cookie: ck, meta }, 8000);
    } catch (e) {
      try {
        const raw = JSON.parse(localStorage.getItem('fairy_accounts_fallback_v1') || '{}');
        raw[platform] = Object.assign({}, meta, { cookie: ck });
        localStorage.setItem('fairy_accounts_fallback_v1', JSON.stringify(raw));
      } catch (err) { /* ignore */ }
    }
    updateAccountUI();
  }
  async function refreshAccountProfile(platform) {
    if (!isAccountBound(platform)) return;
    const pf = accountPlatform(platform);
    let patch = {};
    const cur = state.accounts[platform] || {};
    try {
      if (platform === 'netease') {
        const data = await httpJson('https://music.163.com/api/nuser/account/get', {
          method: 'POST', headers: { Referer: 'https://music.163.com/' }, timeout: 8000
        });
        const prof = (data && (data.profile || (data.data && data.data.profile))) || null;
        if (prof && (prof.userId || prof.nickname)) {
          patch = { uid: String(prof.userId || cur.uid || ''), nickname: String(prof.nickname || pf.short + '账号'), avatar: String(prof.avatarUrl || '') };
        }
      } else if (platform === 'qq') {
        const m = /(?:^|;\s*)(?:uin|p_uin|luin)=o?(\d+)/.exec(accountsState.cookies.qq || '');
        if (m) patch = { uid: m[1], nickname: 'QQ音乐 · ' + m[1].slice(-4) };
      } else if (platform === 'kugou') {
        const m = /(?:^|;\s*)userid=(\d+)/.exec(accountsState.cookies.kugou || '');
        if (m) patch = { uid: m[1], nickname: '酷狗音乐 · ' + m[1].slice(-4) };
      }
    } catch (e) { /* 资料接口失败不影响绑定状态 */ }
    if (!isAccountBound(platform)) return;
    if (!patch.nickname) patch.nickname = cur.nickname || (pf.short + '账号');
    state.accounts[platform] = Object.assign({}, state.accounts[platform], patch, { loggedIn: true });
    saveState();
    const ck = accountsState.cookies[platform] || '';
    if (ck) {
      try { await NF.call('platformAuth', { action: 'save', platform, cookie: ck, meta: state.accounts[platform] }, 8000); } catch (e) { /* ignore */ }
    }
    updateAccountUI();
  }
  function openAccountManual(platform) {
    accountsState.manual = { platform, value: '' };
    if (openSheetId !== 'sheetAccounts') openAccountSheet();
    else renderAccountsSheet();
    setTimeout(() => { const ta = $('#acctManualInput'); if (ta) ta.focus(); }, 60);
  }
  async function submitAccountManual(platform) {
    const ta = $('#acctManualInput');
    const val = ta ? String(ta.value || '').trim() : '';
    if (!cookieLooksValid(platform, val)) {
      toast('Cookie 不完整：需要包含登录态字段（如网易云 MUSIC_U）', 2600);
      return;
    }
    try {
      await saveAccountCredentials(platform, val);
      accountsState.manual = null;
      toast(accountPlatform(platform).name + ' 已绑定');
      vibrate(10);
      renderAccountsSheet();
      refreshAccountProfile(platform);
    } catch (e) {
      toast(String((e && e.message) || '保存失败，请重试'), 2400);
    }
  }
  async function bindPlatform(platform) {
    const pf = accountPlatform(platform);
    if (accountsState.busy) return;
    if (platform === 'netease') stopNeteaseQr(true);
    accountsState.busy = platform;
    accountsState.manual = null;
    renderAccountsSheet();
    const seq = ++accountsState.loginSeq;
    try {
      let res = null;
      let unsupported = false;
      try {
        res = await NF.call('platformLogin', { platform, url: pf.loginUrl, title: '登录' + pf.name }, 300000);
      } catch (e) {
        if (/unknown method/i.test(String((e && e.message) || e))) unsupported = true;
        else throw e;
      }
      if (seq !== accountsState.loginSeq) return;
      accountsState.busy = '';
      if (unsupported) {
        openAccountManual(platform);
        toast('当前系统版本不支持内置登录，请使用 Cookie 绑定', 2600);
        return;
      }
      if (!res || res.cancelled) { updateAccountUI(); return; }
      if (!res.ok || !cookieLooksValid(platform, res.cookie || '')) {
        throw new Error(res && res.message ? res.message : '未检测到登录凭证，请确认已完成登录后重试');
      }
      await saveAccountCredentials(platform, res.cookie);
      toast(pf.name + ' 已绑定');
      vibrate(10);
      renderAccountsSheet();
      refreshAccountProfile(platform);
    } catch (e) {
      accountsState.busy = '';
      updateAccountUI();
      toast(String((e && e.message) || '绑定失败，请重试'), 2600);
    }
  }
  async function unbindPlatform(platform) {
    const pf = accountPlatform(platform);
    const ok = await openDialog({
      title: '解除' + pf.name + '绑定？',
      message: '将清除本机保存的登录凭证，会员歌曲解析与个人歌单将不再使用该账号。',
      confirmText: '解除绑定'
    });
    if (!ok) return;
    accountsState.busy = platform;
    try { await NF.call('platformAuth', { action: 'remove', platform }, 6000); } catch (e) { /* ignore */ }
    delete accountsState.cookies[platform];
    state.accounts[platform] = null;
    if (platform === 'netease') accountsState.playlists.netease = { loading: false, loaded: false, error: '', list: [] };
    try {
      const raw = JSON.parse(localStorage.getItem('fairy_accounts_fallback_v1') || '{}');
      delete raw[platform];
      localStorage.setItem('fairy_accounts_fallback_v1', JSON.stringify(raw));
    } catch (e) { /* ignore */ }
    accountsState.busy = '';
    accountsState.manual = null;
    accountsState.loginSeq++;
    if (platform === 'netease') stopNeteaseQr(true);
    saveState();
    updateAccountUI();
    toast('已解除' + pf.name + '绑定');
    vibrate(8);
  }
  function renderAccountPlaylistsHtml() {
    const st = accountsState.playlists.netease;
    if (st.loading) return '<div class="acct-pl-empty"><span class="tg-spinner"></span>正在读取歌单…</div>';
    if (st.error) return '<div class="acct-pl-empty">' + esc(st.error) + ' <button class="link-btn tiny" type="button" data-acct-pl-refresh="1">重试</button></div>';
    if (!st.loaded) return '<div class="acct-pl-empty">正在准备歌单列表…</div>';
    if (!st.list.length) return '<div class="acct-pl-empty">账号里还没有公开歌单</div>';
    return '<div class="acct-pl-grid">' + st.list.slice(0, 12).map((pl) =>
      '<button class="acct-pl-item" type="button" data-acct-pl="' + esc(pl.id) + '" data-acct-pl-name="' + esc(pl.name) + '">' +
        '<span class="acct-pl-cover"><img src="' + esc(pl.cover || PLACEHOLDER) + '" alt="" loading="lazy" onerror="this.onerror=null;this.style.opacity=0"></span>' +
        '<span class="acct-pl-name">' + esc(pl.name) + '</span><small>' + (Number(pl.songCount) || 0) + ' 首</small>' +
      '</button>').join('') + '</div>';
  }
  async function loadAccountPlaylists(force) {
    const st = accountsState.playlists.netease;
    if (!isAccountBound('netease')) { st.loading = false; st.loaded = false; st.list = []; st.error = ''; return; }
    if (st.loading) return;
    if (st.loaded && !force) return;
    st.loading = true;
    st.error = '';
    if (openSheetId === 'sheetAccounts') renderAccountsSheet();
    try {
      let uid = (state.accounts.netease && state.accounts.netease.uid) || '';
      if (!uid) {
        await refreshAccountProfile('netease');
        uid = (state.accounts.netease && state.accounts.netease.uid) || '';
      }
      if (!isAccountBound('netease')) { st.loading = false; return; }
      if (!uid) throw new Error('未获取到网易云账号 UID，请重新登录');
      const data = await httpJson('https://music.163.com/api/user/playlist?uid=' + encodeURIComponent(uid) + '&limit=30&offset=0&includeVideo=false', {
        headers: { Referer: 'https://music.163.com/' }, timeout: 10000
      });
      const raw = (data && Array.isArray(data.playlist)) ? data.playlist : ((data && data.data && Array.isArray(data.data.playlist)) ? data.data.playlist : []);
      st.list = raw.map((p) => normalizePlaylist(p, 'netease')).filter(Boolean);
      st.loaded = true;
      accountsState.verifyError = '';
    } catch (e) {
      st.error = String((e && e.message) || '歌单加载失败，请检查网络后重试');
      st.loaded = true;
    }
    st.loading = false;
    if (openSheetId === 'sheetAccounts') renderAccountsSheet();
  }
  function stopNeteaseQrTimer() {
    if (accountsState.qrTimer) {
      clearTimeout(accountsState.qrTimer);
      accountsState.qrTimer = 0;
    }
  }
  function stopNeteaseQr(clear) {
    stopNeteaseQrTimer();
    accountsState.qrSeq++;
    if (clear) accountsState.qrLogin = null;
  }
  function ensureNeteaseQrImage() {
    const q = accountsState.qrLogin;
    if (!q || !q.url || q.dataUrl) return;
    const img = $('#acctQrImg');
    if (!img) return;
    try {
      if (typeof window.qrcode !== 'function') throw new Error('qrcode missing');
      const qr = window.qrcode(0, 'M');
      qr.addData(q.url);
      qr.make();
      q.dataUrl = qr.createDataURL(7, 2);
      q.saveDataUrl = '';
      img.onload = () => {
        try {
          const c = document.createElement('canvas');
          const size = 512;
          c.width = size; c.height = size;
          const ctx = c.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, size, size);
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(img, 0, 0, size, size);
          q.saveDataUrl = c.toDataURL('image/png');
        } catch (err) { q.saveDataUrl = ''; }
      };
      img.src = q.dataUrl;
    } catch (e) {
      const frame = img.parentElement;
      if (frame) frame.classList.add('qr-fail');
      img.alt = '二维码生成失败，请刷新或使用网页登录';
    }
  }
  function renderNeteaseQrHtml(q) {
    if (!q) return '';
    const st = q.status || 'loading';
    const msg = esc(q.message || '');
    if (!q.key) {
      if (st === 'loading') {
        return '<div class="acct-qr"><div class="acct-qr-loading"><span class="tg-spinner"></span><span>正在生成网易云扫码二维码…</span></div></div>';
      }
      return '<div class="acct-qr"><div class="acct-qr-error"><span>' + (msg || '二维码生成失败，请稍后重试') + '</span><div class="acct-qr-actions">' +
        '<button class="pill-btn accent sm" type="button" data-acct-qr="netease">重试</button>' +
        '<button class="pill-btn ghost sm" type="button" data-acct-qr-web="1">改用网页登录</button>' +
        '<button class="pill-btn ghost sm" type="button" data-acct-qr-close="1">收起</button>' +
      '</div></div></div>';
    }
    const scanned = st === 'scanned' || st === 'confirmed';
    const off = st === 'expired' || st === 'blocked' || st === 'error';
    const frameCls = scanned ? ' scanned' : (off ? ' off' : '');
    let overlay = '';
    if (st === 'scanned' || st === 'confirmed') {
      overlay = '<div class="acct-qr-overlay ok"><span class="acct-qr-overlay-ico">✓</span><b>' + (st === 'confirmed' ? '登录成功' : '已扫码') + '</b><small>' + (st === 'confirmed' ? '正在保存账号…' : '请在网易云音乐中确认') + '</small></div>';
    } else if (st === 'expired') {
      overlay = '<div class="acct-qr-overlay dark"><b>二维码已过期</b><button class="pill-btn accent sm" type="button" data-acct-qr="netease">点击刷新</button></div>';
    }
    const pillText = st === 'waiting' ? '等待扫码' : (st === 'scanned' ? '待确认' : (st === 'confirmed' ? '成功' : (st === 'expired' ? '已过期' : (st === 'blocked' ? '被拦截' : '重试'))));
    const primaryAction = (st === 'expired' || off)
      ? '<button class="pill-btn accent sm" type="button" data-acct-qr="netease">' + (st === 'expired' ? '刷新二维码' : '重新获取二维码') + '</button>'
      : '<button class="pill-btn accent sm" type="button" data-acct-qr-save="1"' + (st === 'confirmed' ? ' disabled' : '') + '>保存二维码到相册</button>';
    return '<div class="acct-qr" data-qr-status="' + esc(st) + '">' +
      '<div class="acct-qr-top"><div class="acct-qr-heading"><b>网易云 App 扫码登录</b><span class="acct-qr-pill ' + esc(st) + '">' + pillText + '</span></div>' +
        '<button class="acct-qr-x" type="button" data-acct-qr-close="1" aria-label="收起扫码登录">×</button></div>' +
      '<div class="acct-qr-msg' + (off ? ' warn' : '') + '">' + msg + '</div>' +
      '<div class="acct-qr-main">' +
        '<div class="acct-qr-frame' + frameCls + '">' +
          (q.dataUrl ? '<img id="acctQrImg" src="' + q.dataUrl + '" alt="网易云音乐登录二维码" draggable="false">' : '<img id="acctQrImg" alt="网易云音乐登录二维码" draggable="false">') +
          overlay +
        '</div>' +
        '<div class="acct-qr-side">' +
          '<ol class="acct-qr-steps">' +
            '<li>打开<b>网易云音乐 App</b>，点「扫一扫」扫描左侧二维码并确认登录。</li>' +
            '<li>同一台手机：先点「保存二维码到相册」，再打开网易云音乐 → 扫一扫 → 右上角相册选择。</li>' +
          '</ol>' +
          '<div class="acct-qr-actions">' + primaryAction +
            '<button class="pill-btn ghost sm" type="button" data-acct-qr-open-app="1">打开网易云音乐</button>' +
            '<button class="pill-btn ghost sm" type="button" data-acct-qr-web="1">改用网页登录</button>' +
          '</div>' +
          '<small class="acct-qr-tip">扫码在网易云官方 App 内确认，凭证只保存在本机。若提示风控拦截或二维码不可用，请改用官方网页登录。</small>' +
        '</div>' +
      '</div></div>';
  }
  async function startNeteaseQrLogin() {
    if (accountsState.busy) return;
    stopNeteaseQrTimer();
    const seq = ++accountsState.qrSeq;
    accountsState.manual = null;
    accountsState.loginSeq++;
    accountsState.qrLogin = { loading: true, key: '', url: '', status: 'loading', message: '正在生成登录二维码…', dataUrl: '' };
    if (openSheetId !== 'sheetAccounts') openAccountSheet('netease');
    else renderAccountsSheet();
    vibrate(6);
    try {
      const res = await NF.call('neteaseLogin', { action: 'start' }, 16000);
      if (seq !== accountsState.qrSeq) return;
      if (!res || !res.ok || !res.key) throw new Error((res && res.message) || '二维码生成失败，请稍后重试');
      const url = res.url || ('https://music.163.com/login?codekey=' + res.key);
      accountsState.qrLogin = { loading: false, key: String(res.key), url, status: 'waiting', message: '请用网易云音乐 App 扫一扫', dataUrl: '' };
      renderAccountsSheet();
      scheduleNeteaseQrPoll(seq, 1200);
    } catch (e) {
      if (seq !== accountsState.qrSeq) return;
      accountsState.qrLogin = { loading: false, key: '', url: '', status: 'error', message: String((e && e.message) || '二维码生成失败，请稍后重试'), dataUrl: '' };
      renderAccountsSheet();
    }
  }
  function scheduleNeteaseQrPoll(seq, delay) {
    stopNeteaseQrTimer();
    accountsState.qrTimer = setTimeout(() => { pollNeteaseQr(seq); }, delay || 1800);
  }
  async function pollNeteaseQr(seq) {
    const q = accountsState.qrLogin;
    if (seq !== accountsState.qrSeq || !q || !q.key) return;
    if (openSheetId !== 'sheetAccounts') return;
    if (document.hidden) { scheduleNeteaseQrPoll(seq, 2600); return; }
    try {
      const res = await NF.call('neteaseLogin', { action: 'poll', key: q.key }, 16000);
      if (seq !== accountsState.qrSeq || !accountsState.qrLogin || accountsState.qrLogin.key !== q.key) return;
      const cur = accountsState.qrLogin;
      if (!res) { scheduleNeteaseQrPoll(seq, 2200); return; }
      if (res.status === 'confirmed') {
        stopNeteaseQrTimer();
        const cookie = String(res.cookie || '');
        if (!cookieLooksValid('netease', cookie)) {
          cur.status = 'blocked';
          cur.message = res.message || '网易云没有下发登录凭证，请改用官方网页登录';
          renderAccountsSheet();
          return;
        }
        cur.status = 'confirmed';
        cur.message = '登录成功，正在保存账号…';
        renderAccountsSheet();
        try {
          await saveAccountCredentials('netease', cookie);
          accountsState.qrLogin = null;
          accountsState.loginSeq++;
          toast('网易云音乐已绑定');
          vibrate(10);
          renderAccountsSheet();
          refreshAccountProfile('netease');
        } catch (e) {
          cur.status = 'error';
          cur.message = String((e && e.message) || '保存登录凭证失败，请重试');
          renderAccountsSheet();
        }
        return;
      }
      if (res.status === 'scanned') {
        const msg = res.message || '已扫码，请在网易云音乐中确认登录';
        if (cur.status !== 'scanned' || cur.message !== msg) {
          cur.status = 'scanned';
          cur.message = msg;
          renderAccountsSheet();
          vibrate(6);
        }
        scheduleNeteaseQrPoll(seq, 1500);
        return;
      }
      if (res.status === 'expired') {
        stopNeteaseQrTimer();
        cur.status = 'expired';
        cur.message = '二维码已过期，请点击刷新';
        renderAccountsSheet();
        return;
      }
      if (res.status === 'waiting') {
        if (cur.status !== 'waiting') { cur.status = 'waiting'; cur.message = res.message || '请用网易云音乐 App 扫一扫'; renderAccountsSheet(); }
        scheduleNeteaseQrPoll(seq, 1800);
        return;
      }
      stopNeteaseQrTimer();
      cur.status = res.status === 'blocked' ? 'blocked' : 'error';
      cur.message = res.message || '扫码登录失败，请改用官方网页登录';
      renderAccountsSheet();
    } catch (e) {
      if (seq !== accountsState.qrSeq) return;
      scheduleNeteaseQrPoll(seq, 2800);
    }
  }
  async function saveNeteaseQr() {
    const q = accountsState.qrLogin;
    const png = q && q.saveDataUrl;
    if (!q || (!q.dataUrl && !png)) { toast('二维码还没准备好，请稍候'); return; }
    try {
      const res = await NF.call('neteaseLogin', { action: 'saveQr', dataUrl: png || q.dataUrl }, 12000);
      if (res && res.ok) toast('二维码已保存到相册，可打开网易云音乐 → 扫一扫 → 相册选择', 3600);
      else toast((res && res.message) || '保存失败，请用另一台设备扫码', 3000);
    } catch (e) {
      toast('保存失败，请用另一台设备扫描二维码', 2800);
    }
  }
  async function openNeteaseApp() {
    try {
      const res = await NF.call('neteaseLogin', { action: 'openApp' }, 8000);
      if (res && res.ok) toast('已打开网易云音乐，返回后会自动继续检测登录', 2600);
      else toast('未检测到网易云音乐 App，可直接扫码或选择网页登录', 3200);
    } catch (e) {
      toast('无法打开网易云音乐 App', 2400);
    }
  }
  function renderAccountsSheet() {
    const body = $('#acctBody');
    if (!body) return;
    const bound = ACCOUNT_PLATFORMS.filter((pf) => isAccountBound(pf.id));
    const sub = $('#acctSub');
    if (sub) sub.textContent = bound.length ? ('已绑定 ' + bound.length + ' / 3 个平台 · 凭证仅保存在本机') : '凭证仅保存在本机，用于解析会员歌曲与个人歌单';
    let html = '<div class="acct-overview"><div class="acct-ov-main"><b>' + (bound.length ? '已绑定 ' + bound.length + ' 个平台账号' : '还没有绑定平台账号') + '</b><span>' +
      (bound.length ? '会员曲目解析、下载与个人歌单会自动使用对应账号凭证。' : '网易云支持 App 扫码或官方网页登录，QQ音乐 / 酷狗支持网页或 Cookie 绑定。') +
      '</span></div><span class="acct-ov-badge">' + bound.length + ' / 3</span></div>';
    ACCOUNT_PLATFORMS.forEach((pf) => {
      const a = accountMeta(pf.id);
      const busy = accountsState.busy === pf.id;
      const isNe = pf.id === 'netease';
      const q = isNe ? accountsState.qrLogin : null;
      html += '<div class="acct-card' + (a ? ' bound' : '') + '" style="--pc:' + pf.color + '" data-acct-card="' + pf.id + '">' +
        '<div class="acct-card-head">' +
          '<span class="acct-logo big">' + icon('musicNote', 20) + '</span>' +
          '<div class="acct-card-main"><b>' + esc(pf.name) + '</b><span>' + (a ? '已绑定 · ' + esc(a.nickname) + (a.uid ? ' · UID ' + esc(String(a.uid).slice(-8)) : '') : '未绑定 · ' + esc(pf.hint)) + '</span></div>' +
          '<span class="acct-badge' + (a ? ' on' : '') + '">' + (a ? '已绑定' : '未绑定') + '</span>' +
        '</div>' +
        '<div class="acct-actions">' +
          (isNe
            ? '<button class="pill-btn ' + (a ? 'ghost' : 'accent') + ' sm" type="button" data-acct-qr="netease"' + (busy ? ' disabled' : '') + '>' + (q ? '重新生成二维码' : (a ? '重新扫码登录' : 'App 扫码登录')) + '</button>' +
              '<button class="pill-btn ghost sm" type="button" data-acct-bind="netease"' + (busy ? ' disabled' : '') + '>' + (a ? '网页重新登录' : '网页登录') + '</button>'
            : '<button class="pill-btn ' + (a ? 'ghost' : 'accent') + ' sm" type="button" data-acct-bind="' + pf.id + '"' + (busy ? ' disabled' : '') + '>' + (busy ? '等待登录完成…' : (a ? '重新登录' : '绑定账号')) + '</button>') +
          '<button class="pill-btn ghost sm" type="button" data-acct-manual="' + pf.id + '"' + (busy ? ' disabled' : '') + '>Cookie 绑定</button>' +
          (a ? '<button class="pill-btn ghost sm danger-soft" type="button" data-acct-unbind="' + pf.id + '"' + (busy ? ' disabled' : '') + '>解除绑定</button>' : '') +
        '</div>';
      if (isNe) html += renderNeteaseQrHtml(q);
      if (accountsState.manual && accountsState.manual.platform === pf.id) {
        html += '<div class="acct-manual"><textarea id="acctManualInput" placeholder="粘贴该平台登录后的完整 Cookie（包含 MUSIC_U / uin / qqmusic_key 或 userid / token 等字段）" spellcheck="false" autocomplete="off">' + esc(accountsState.manual.value || '') + '</textarea>' +
          '<div class="acct-manual-actions"><button class="pill-btn accent sm" type="button" data-acct-manual-save="' + pf.id + '">保存并绑定</button><button class="pill-btn ghost sm" type="button" data-acct-manual-cancel="1">取消</button></div>' +
          '<small class="acct-manual-tip">不会复制或上传：凭证只写入本机应用私有存储，用于给官方接口签名。</small></div>';
      }
      if (pf.id === 'netease' && a) {
        html += '<div class="acct-playlists"><div class="acct-pl-head"><b>我的网易云歌单</b><button class="link-btn tiny" type="button" data-acct-pl-refresh="1"' + (accountsState.playlists.netease.loading ? ' disabled' : '') + '>' + (accountsState.playlists.netease.loading ? '加载中…' : '刷新歌单') + '</button></div>' + renderAccountPlaylistsHtml() + '</div>';
      }
      html += '</div>';
    });
    html += '<p class="profile-note acct-note">' + icon('info', 14) + '<span>网易云可使用 App 扫码（推荐）或在应用内官方网页登录；扫码被风控拦截时请改用网页登录。凭证仅保存在本机并用于签名请求，不会上传到任何服务器。</span></p>';
    body.innerHTML = html;
    ensureNeteaseQrImage();
    const isNt = isAccountBound('netease');
    const pst = accountsState.playlists.netease;
    if (isNt && !pst.loading && !pst.loaded) {
      setTimeout(() => { if (openSheetId === 'sheetAccounts') loadAccountPlaylists(false); }, 0);
    }
    updateAccountEntryUI();
  }
  function openAccountSheet(focusPlatform) {
    if (focusPlatform) accountsState.manual = accountsState.manual && accountsState.manual.platform === focusPlatform ? accountsState.manual : null;
    renderAccountsSheet();
    showSheet('sheetAccounts');
    vibrate(6);
    if (!accountsState.loaded) loadAccounts().then(() => { if (openSheetId === 'sheetAccounts') renderAccountsSheet(); });
  }

  /* ============================ 首页数据 ============================ */
  async function httpJson(url, opts = {}) {
    const headers = Object.assign({ 'User-Agent': UA, 'Referer': 'https://music.163.com/' }, opts.headers || {});
    // v2.5：对已绑定平台的接口请求自动附带 Cookie（显式传入的 Cookie 优先）
    if (!headers.Cookie && !headers.cookie) {
      const autoCookie = accountCookieForUrl(url);
      if (autoCookie) headers.Cookie = autoCookie;
    }
    const r = await NF.call('http', { url, method: opts.method || 'GET', headers, body: opts.body, timeout: opts.timeout || 14000 });
    if (!r || r.status < 200 || r.status >= 300) throw new Error('网络请求失败（' + (r ? r.status : '无响应') + '）');
    try { return JSON.parse(r.body); } catch (e) { throw new Error('返回数据格式错误'); }
  }
  async function fetchChart(id) {
    const data = await httpJson('https://music.163.com/api/playlist/detail?id=' + encodeURIComponent(id), { timeout: 13000 });
    const rawTracks = (data && data.result && data.result.tracks) || (data && data.playlist && data.playlist.tracks) || [];
    if (!Array.isArray(rawTracks) || !rawTracks.length) throw new Error('榜单为空');
    return reg(rawTracks.slice(0, 30).map(normalizeTrack).filter(Boolean));
  }
  function readChartCache() {
    try {
      const o = JSON.parse(localStorage.getItem(CHART_CACHE_KEY) || 'null');
      if (!o || !o.data) return null;
      return o.data;
    } catch (e) { return null; }
  }
  function writeChartCache(data) {
    try {
      const out = {};
      Object.keys(data).forEach((k) => { out[k] = (data[k] || []).slice(0, 30).map(cleanTrack); });
      localStorage.setItem(CHART_CACHE_KEY, JSON.stringify({ t: Date.now(), data: out }));
    } catch (e) { /* ignore */ }
  }

  function updateHomeHead() {
    const d = new Date();
    const dt = $('#dateText');
    if (dt) dt.textContent = (d.getMonth() + 1) + '月' + d.getDate() + '日 · ' + WEEK[d.getDay()];
    const h = d.getHours();
    const g = h < 5 ? '夜深了' : h < 9 ? '早上好' : h < 12 ? '上午好' : h < 14 ? '中午好' : h < 18 ? '下午好' : '晚上好';
    const ge = $('#greeting');
    if (ge) ge.textContent = g;
  }

  function applyHomeData(data) {
    homeData.charts = {};
    CHARTS.forEach((c) => {
      const arr = data && Array.isArray(data[c.id]) ? data[c.id].map(normalizeTrack).filter(Boolean) : [];
      homeData.charts[c.id] = reg(arr);
    });
    homeData.daily = homeData.charts[CHARTS[0].id] || [];
    const sub = $('#dailySub');
    if (sub) sub.textContent = homeData.daily.length ? homeData.daily.length + ' 首 · 每日 6:00 更新' : '每天 6:00 更新';
    renderDaily();
    renderCharts();
    renderRecent();
    updateCurrentMarkers();
  }

  function renderHomeSkeleton() {
    const ds = $('#dailyScroll');
    if (ds) {
      ds.innerHTML = '';
      for (let i = 0; i < 4; i++) {
        const div = document.createElement('div');
        div.className = 'daily-card sk-card';
        div.innerHTML = '<div class="sk sk-cover"></div><div class="sk sk-line w70"></div><div class="sk sk-line w45"></div>';
        ds.appendChild(div);
      }
    }
    const cl = $('#chartList');
    if (cl) {
      cl.innerHTML = '';
      for (let i = 0; i < 2; i++) {
        const div = document.createElement('div');
        div.className = 'chart-card sk-card';
        div.innerHTML = '<div class="sk chart-art"></div><div class="chart-info"><div class="sk sk-line w60" style="margin-top:0"></div><div class="sk sk-line w85"></div><div class="sk sk-line w75"></div></div>';
        cl.appendChild(div);
      }
    }
  }

  async function loadHome() {
    if (homeLoading) return;
    homeLoading = true;
    const cached = readChartCache();
    if (cached) applyHomeData(cached);
    const results = await Promise.all(CHARTS.map((c) => fetchChart(c.id).catch(() => null)));
    homeLoading = false;
    const fresh = {};
    let any = false;
    results.forEach((list, i) => {
      const id = CHARTS[i].id;
      if (list && list.length) { fresh[id] = list; any = true; }
      else if (homeData.charts[id] && homeData.charts[id].length) fresh[id] = homeData.charts[id];
    });
    if (any || homeData.daily.length) {
      applyHomeData(fresh);
      if (any) writeChartCache(fresh);
    } else {
      renderHomeError();
    }
  }
  function renderHomeError() {
    const ds = $('#dailyScroll');
    if (ds) {
      ds.innerHTML = '<div class="empty-block" style="flex:1 0 100%;margin:0"><div class="empty-ico">' + icon('wifiOff', 24) + '</div><b>推荐暂时加载失败</b><span>请检查网络连接后重试</span><button class="retry-btn" data-retry-home="1">重新加载</button></div>';
    }
    const cl = $('#chartList');
    if (cl) cl.innerHTML = '';
    const rt = $('#radioText');
    if (rt) rt.textContent = radioDefaultText;
  }

  function pimg(cover) {
    const fb = cover ? '' : ' data-fallback="1"';
    return '<img src="' + esc(cover || PLACEHOLDER) + '" alt="" loading="lazy"' + fb + ' onerror="this.onerror=null;this.dataset.fallback=\'1\';this.classList.add(\'is-fallback\');this.src=window.__PH">';
  }
  function applyHomeSections() {
    const hidden = Array.isArray(state.settings.homeHidden) ? state.settings.homeHidden : [];
    $$('.home-sec[data-home-sec]').forEach((el) => { el.hidden = hidden.includes(el.dataset.homeSec); });
  }
  function renderHomeLayoutSheet() {
    const box = $('#homeLayoutBody');
    if (!box) return;
    const hidden = Array.isArray(state.settings.homeHidden) ? state.settings.homeHidden : [];
    box.innerHTML =
      '<p class="home-layout-tip">关闭不想看的模块，首页会立刻变清爽；设置会自动保存，随时可以在这里重新打开。</p>' +
      '<div class="menu-card">' + HOME_SECTIONS.map((s) => {
        const on = !hidden.includes(s.id);
        return '<button class="menu-row" type="button" data-home-toggle="' + s.id + '" aria-pressed="' + (on ? 'true' : 'false') + '">' +
          '<span class="menu-ico">' + icon(s.icon, 18) + '</span>' +
          '<span class="menu-main"><b>' + esc(s.name) + '</b><small>' + esc(s.desc) + '</small></span>' +
          '<span class="switch' + (on ? ' on' : '') + '" aria-hidden="true"></span></button>';
      }).join('') + '</div>';
    const reset = $('#homeLayoutReset');
    if (reset) reset.disabled = !hidden.length;
  }
  function openHomeLayoutSheet() {
    renderHomeLayoutSheet();
    showSheet('sheetHomeLayout');
  }
  function renderDaily() {
    const box = $('#dailyScroll');
    if (!box) return;
    const list = homeData.daily || [];
    if (!list.length) {
      if (homeLoading) { renderHomeSkeleton(); return; }
      box.innerHTML = '<div class="empty-block" style="flex:1 0 100%;margin:0"><div class="empty-ico">' + icon('cloud', 24) + '</div><b>还没有推荐内容</b><span>网络恢复后点「重新加载」再试一次</span><button class="retry-btn" data-retry-home="1">重新加载</button></div>';
      return;
    }
    const cur = currentTrack();
    const iconName = player.status === 'playing' || player.status === 'preparing' ? 'pause' : 'play';
    box.innerHTML = list.slice(0, 12).map((t, i) => (
      '<button class="daily-card ' + (cur && cur.uid === t.uid ? 'playing' : '') + '" data-uid="' + esc(t.uid) + '">' +
      '<div class="daily-cover">' + pimg(t.cover) +
      '<span class="daily-rank">' + String(i + 1).padStart(2, '0') + '</span>' +
      '<span class="daily-now">' + icon(iconName, 11) + '</span></div>' +
      '<b>' + esc(t.title) + '</b><span class="artist">' + esc(t.artist) + '</span></button>'
    )).join('');
    const rc = $('#radioCover');
    if (rc) rc.innerHTML = pimg(list[0].cover);
  }
  function renderCharts() {
    const box = $('#chartList');
    if (!box) return;
    const cards = CHARTS.map((meta) => {
      const tracks = homeData.charts[meta.id] || [];
      if (!tracks.length) return '';
      const top = tracks.slice(0, 3);
      return '<button class="chart-card" data-chart="' + meta.id + '" style="--c1:' + meta.c1 + ';--c2:' + meta.c2 + '">' +
        '<div class="chart-art">' + icon('disc', 34) + '<span class="chart-badge">' + meta.badge + '</span></div>' +
        '<div class="chart-info"><div class="chart-title-row"><b>' + meta.name + '</b><span>' + tracks.length + ' 首</span></div>' +
        '<div class="chart-tracks">' + top.map((t, i) => '<div class="chart-track"><i>' + (i + 1) + '</i>' + esc(t.title) + ' - ' + esc(t.artist) + '</div>').join('') + '</div></div>' +
        '<span class="chart-play-ico">' + icon('play', 14) + '</span></button>';
    }).filter(Boolean);
    box.innerHTML = cards.length ? cards.join('') : '<div class="empty-block"><div class="empty-ico">' + icon('wifiOff', 24) + '</div><b>榜单暂时不可用</b><span>网络恢复后会自动出现</span></div>';
  }
  function renderRecent() {
    const box = $('#recentRow');
    if (!box) return;
    const list = state.recent.slice(0, 12);
    if (!list.length) {
      box.innerHTML = '<div class="recent-empty">还没有播放记录</div>';
      return;
    }
    box.innerHTML = list.map((t) => {
      const cover = t.source === 'local' ? (localCoverCache.get(t.uid) || (t.cover && t.cover.startsWith('data:') ? t.cover : '') || (t.cover && !t.cover.startsWith('data:') ? t.cover : '')) : t.cover;
      return '<button class="recent-item" data-uid="' + esc(t.uid) + '">' + pimg(cover) + '<b>' + esc(t.title) + '</b><span>' + esc(t.artist) + '</span></button>';
    }).join('');
    list.forEach((t) => { if (t.source === 'local') enqueueCover(t); });
  }
  function updateCurrentMarkers() {
    const cur = currentTrack();
    const uid = cur ? cur.uid : '';
    const ic = (player.status === 'playing' || player.status === 'preparing') ? 'pause' : 'play';
    $$('.daily-card[data-uid]').forEach((card) => {
      const on = card.dataset.uid === uid;
      card.classList.toggle('playing', on);
      const badge = card.querySelector('.daily-now');
      if (badge && on) badge.innerHTML = icon(ic, 11);
    });
    if (openSheetId === 'sheetList' && listSheetState && listSheetState.type === 'queue') renderListSheet();
  }
  function playRadio() {
    const list = homeData.daily || [];
    if (!list.length) { toast('每日推荐还没加载好，稍等一下'); return; }
    const cur = currentTrack();
    let idx = Math.floor(Math.random() * Math.min(list.length, 12));
    if (cur && list[idx] && list[idx].uid === cur.uid) idx = (idx + 1) % Math.min(list.length, 12);
    radioDefaultText = '为你选中：' + list[idx].title + ' - ' + list[idx].artist;
    const rt = $('#radioText');
    if (rt) rt.textContent = radioDefaultText;
    vibrate(8);
    playQueueAt(list, idx);
  }

  /* ============================ 搜索 ============================ */
  function renderSearchHints() {
    const hot = $('#searchHot');
    if (hot) hot.innerHTML = HOT_WORDS.map((w, i) => '<button class="chip-btn hot-word" data-word="' + esc(w) + '">' +
      '<span class="hot-rank">' + (i + 1) + '</span><span class="hot-word-tx">' + esc(w) + '</span></button>').join('');
    const h = state.historySearch || [];
    const ht = $('#historyTitle');
    const hb = $('#searchHistory');
    if (ht) ht.style.display = h.length ? '' : 'none';
    if (hb) {
      hb.innerHTML = h.map((w) => '<span class="history-chip"><button class="chip-btn" data-word="' + esc(w) + '">' + esc(w) + '</button>' +
        '<button class="chip-del" type="button" data-del-word="' + esc(w) + '" aria-label="删除搜索记录 ' + esc(w) + '">' + icon('close', 10) + '</button></span>').join('');
    }
  }
  function removeSearchHistory(word) {
    state.historySearch = (state.historySearch || []).filter((w) => w !== word);
    saveState();
    renderSearchHints();
  }
  function syncSearchInput() {
    const form = $('#searchForm');
    const v = $('#searchInput').value;
    if (form) form.classList.toggle('has-text', !!v);
  }
  const SEARCH_TYPE_NAMES = { song: '单曲', artist: '歌手', album: '专辑', playlist: '歌单' };
  function searchTypeSupported(platform, type) {
    return SharedSearch.isMobileSearchTypeSupported(platform, type);
  }
  function searchTypeTip(platform, type) {
    return SharedSearch.mobileSearchTypeUnsupportedTip(platform, type);
  }
  function syncSearchPlatformUI() {
    const cur = SEARCH_SOURCES.some((x) => x.id === searchState.platform) ? searchState.platform : 'netease';
    const box = $('#searchPlatforms');
    if (box) box.innerHTML = SEARCH_SOURCES.map((s) => '<button type="button" class="source-chip' + (s.id === cur ? ' active' : '') + '" data-source="' + s.id + '">' + esc(s.name) + '</button>').join('');
    $$('#searchTabs button[data-stype]').forEach((btn) => {
      const t = btn.dataset.stype;
      const ok = searchTypeSupported(cur, t);
      btn.disabled = !ok;
      btn.title = ok ? '' : searchTypeTip(cur, t);
    });
    const sub = $('#searchSub');
    if (sub) { const src = SEARCH_SOURCES.find((x) => x.id === cur) || SEARCH_SOURCES[0]; sub.textContent = src.desc; }
  }
  function clearSearchResultsState() {
    searchState.list = []; searchState.albums = []; searchState.artists = []; searchState.playlists = [];
  }
  function renderSearchIdle() {
    renderSearchHints();
    syncSearchPlatformUI();
    const sg = $('#searchSuggest');
    if (sg) sg.style.display = '';
    const meta = $('#searchMeta');
    if (meta) meta.classList.remove('show');
    const sortBar = $('#albumSort');
    if (sortBar) sortBar.hidden = true;
    const res = $('#searchResults');
    if (res) { res.className = 'song-list'; res.innerHTML = ''; }
    const em = $('#searchEmpty');
    if (em) { em.hidden = true; em.innerHTML = ''; }
  }
  function addHistory(q) {
    state.historySearch = [q].concat(state.historySearch.filter((x) => x !== q)).slice(0, 10);
    saveState();
  }
  function normalizeAlbum(raw) {
    if (!raw || raw.id == null) return null;
    let cover = String(raw.picUrl || raw.blurPicUrl || raw.cover || '');
    cover = cover.replace(/^http:\/\//, 'https://');
    if (cover && /music\.126\.net/.test(cover) && !/[?&]param=/.test(cover)) cover += '?param=400y400';
    const artists = raw.artists || raw.ar || [];
    const artist = Array.isArray(artists) ? artists.map((a) => a && a.name).filter(Boolean).join(' / ') : String(raw.artist || '');
    return {
      id: String(raw.id), name: String(raw.name || '未知专辑'), artist: artist || '未知歌手',
      cover, size: Number(raw.size) || 0, publishTime: Number(raw.publishTime) || 0, company: String(raw.company || '')
    };
  }
  function ntCover(url, param = '?param=400y400') {
    let c = String(url || '').replace(/^http:\/\//, 'https://');
    if (c && /music\.126\.net/.test(c) && !/[?&]param=/.test(c)) c += param;
    return c;
  }
  function kgImg(url) {
    return String(url || '').replace(/\{size\}/g, '400').replace(/^http:\/\//, 'https://');
  }
  function normalizeArtist(raw, platform) {
    if (!raw) return null;
    const id = raw.id != null ? String(raw.id) : String(raw.mid || raw.singerid || '');
    if (!id) return null;
    let cover = raw.cover || '';
    if (!cover && platform === 'netease') cover = ntCover(raw.picUrl || raw.img1v1Url || '', '?param=400y400');
    if (!cover && platform === 'qq') cover = raw.mid ? ('https://y.gtimg.cn/music/photo_new/T001R300x300M000' + raw.mid + '.jpg?max_age=2592000') : '';
    if (cover) cover = kgImg(cover);
    const alias = Array.isArray(raw.alias || raw.alia) ? (raw.alias || raw.alia).filter(Boolean).join(' / ') : String(raw.alias || '');
    return {
      platform, id, name: stripTags(raw.name || raw.singername || '未知歌手'),
      cover, alias, desc: String(raw.desc || raw.briefDesc || raw.profile || '').trim(),
      songCount: Number(raw.songCount != null ? raw.songCount : (raw.musicSize != null ? raw.musicSize : raw.songcount)) || 0,
      albumCount: Number(raw.albumCount != null ? raw.albumCount : (raw.albumSize != null ? raw.albumSize : raw.albumcount)) || 0
    };
  }
  function normalizePlaylist(raw, platform) {
    if (!raw) return null;
    const id = String(platform === 'kugou' ? (raw.specialid || raw.id || '') : (raw.id != null ? raw.id : ''));
    if (!id) return null;
    let cover = raw.cover || '';
    if (!cover && platform === 'netease') cover = ntCover(raw.coverImgUrl || raw.picUrl || '', '?param=400y400');
    if (cover) cover = kgImg(cover);
    const rawCreator = raw.creator;
    const creatorName = rawCreator && typeof rawCreator === 'object' ? (rawCreator.nickname || rawCreator.name || '') : rawCreator;
    const creator = String(creatorName || (raw.creatorObj && raw.creatorObj.nickname) || raw.nickname || raw.singername || '').trim();
    return {
      platform, id, name: stripTags(raw.name || raw.specialname || '未命名歌单').slice(0, 80),
      cover, creator, songCount: Number(raw.songCount != null ? raw.songCount : (raw.trackCount != null ? raw.trackCount : raw.songcount)) || 0,
      playCount: Number(raw.playCount != null ? raw.playCount : raw.playcount) || 0,
      description: String(raw.description || raw.intro || '').trim()
    };
  }
  async function fetchKgSingerInfo(id) {
    const data = await httpJson('https://mobiles.kugou.com/api/v3/singer/info?singerid=' + encodeURIComponent(id), { headers: { Referer: 'https://m.kugou.com/' }, timeout: 9000 });
    return normalizeArtist((data && data.data) || null, 'kugou');
  }
  async function fetchArtistSearch(platform, q) {
    if (platform === 'qq') {
      const data = await httpJson('https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?key=' + encodeURIComponent(q) + '&format=json&g_tk=5381&inCharset=utf-8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0', { headers: { Referer: 'https://y.qq.com/' }, timeout: 10000 });
      const items = (data && data.data && data.data.singer && data.data.singer.itemlist) || [];
      return items.map((x) => normalizeArtist({ id: x.mid || x.id, mid: x.mid, name: x.name || x.singer }, 'qq')).filter(Boolean).slice(0, 20);
    }
    if (platform === 'kugou') {
      const data = await httpJson('https://mobiles.kugou.com/api/v3/search/singer?keyword=' + encodeURIComponent(q) + '&page=1&pagesize=12', { headers: { Referer: 'https://m.kugou.com/' }, timeout: 10000 });
      const raw = (data && Array.isArray(data.data) ? data.data : []).slice(0, 12);
      const list = raw.map((x) => normalizeArtist({ id: x.singerid, singerid: x.singerid, singername: x.singername }, 'kugou')).filter(Boolean);
      await Promise.all(list.slice(0, 6).map(async (a) => {
        try {
          const info = await fetchKgSingerInfo(a.id);
          if (info) Object.assign(a, { cover: info.cover || a.cover, alias: info.alias || a.alias, desc: info.desc || a.desc, songCount: info.songCount || a.songCount, albumCount: info.albumCount || a.albumCount, name: info.name || a.name });
        } catch (e) { /* ignore */ }
      }));
      return list;
    }
    const data = await httpJson('https://music.163.com/api/cloudsearch/pc?s=' + encodeURIComponent(q) + '&type=100&limit=24&offset=0', { timeout: 10000 });
    const raw = (data && data.result && data.result.artists) || [];
    return (Array.isArray(raw) ? raw : []).map((a) => normalizeArtist(a, 'netease')).filter(Boolean);
  }
  async function fetchPlaylistSearch(platform, q) {
    if (platform === 'kugou') {
      const data = await httpJson('http://mobilecdn.kugou.com/api/v3/search/special?keyword=' + encodeURIComponent(q) + '&page=1&pagesize=24', { headers: { Referer: 'https://m.kugou.com/' }, timeout: 10000 });
      const raw = (data && data.data && data.data.info) || [];
      return (Array.isArray(raw) ? raw : []).map((x) => normalizePlaylist(x, 'kugou')).filter(Boolean);
    }
    const data = await httpJson('https://music.163.com/api/cloudsearch/pc?s=' + encodeURIComponent(q) + '&type=1000&limit=24&offset=0', { timeout: 10000 });
    const raw = (data && data.result && data.result.playlists) || [];
    return (Array.isArray(raw) ? raw : []).map((p) => normalizePlaylist(p, 'netease')).filter(Boolean);
  }
  function renderSearchSkeleton(type) {
    const res = $('#searchResults');
    if (!res) return;
    if (type === 'album' || type === 'artist' || type === 'playlist') {
      res.className = type === 'artist' ? 'artist-grid' : (type === 'album' ? 'album-grid' : 'curated-grid');
      let html = '';
      for (let i = 0; i < 4; i++) {
        html += '<div class="album-card" style="pointer-events:none"><div class="sk ' + (type === 'artist' ? 'artist-sk' : 'album-sk') + '"></div><div class="sk" style="height:12px;width:74%;margin-top:2px"></div><div class="sk" style="height:10px;width:48%;margin-top:1px"></div></div>';
      }
      res.innerHTML = html;
      return;
    }
    res.className = 'song-list';
    let html = '';
    for (let i = 0; i < 6; i++) {
      html += '<div class="song-row" style="pointer-events:none"><div class="sk sk-cover-sm"></div><div class="row-main"><div class="sk" style="height:12px;width:62%"></div><div class="sk" style="height:10px;width:42%;margin-top:2px"></div></div></div>';
    }
    res.innerHTML = html;
  }
  if (!['song', 'artist', 'album', 'playlist'].includes(searchState.type)) searchState.type = 'song';
  function mapQQItem(s) {
    if (!s || !s.mid) return null;
    const album = s.album || {};
    const singers = Array.isArray(s.singer) ? s.singer : [];
    const artist = singers.map((x) => x && x.name).filter(Boolean).join(' / ');
    const payPlay = s.pay ? Number(s.pay.pay_play || 0) : 0;
    const file = s.file || {};
    return normalizeTrack({
      source: 'qq', id: s.mid, mid: s.mid, mediaMid: file.media_mid || file.strMediaMid || s.mid,
      strMediaMid: file.strMediaMid || file.media_mid || s.mid,
      title: s.name || s.title, artist, album: album.name || '未知专辑',
      albumMid: album.mid || '', cover: album.mid ? ('https://y.qq.com/music/photo_new/T002R300x300M000' + album.mid + '.jpg') : '',
      duration: (Number(s.interval) || 0) * 1000, fee: payPlay ? 1 : 0, payPlay
    });
  }
  function mapQQSearch(data) {
    const raw = (data && data.data && data.data.song && data.data.song.list) || [];
    return raw.map(mapQQItem).filter(Boolean);
  }
  async function fetchQQSearch(q) {
    // 首选完整搜索接口；如果接口限流/返回 500，则回退到搜索联想 + 单曲详情
    try {
      const url = 'https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w=' + encodeURIComponent(q) + '&format=json&n=30&p=1&cr=1&new_json=1&catZhida=0';
      const data = await httpJson(url, { headers: { Referer: 'https://y.qq.com/' }, timeout: 12000 });
      const list = mapQQSearch(data);
      if (list.length) return list;
    } catch (e) { /* 走备用通道 */ }
    const sb = await httpJson('https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?key=' + encodeURIComponent(q) + '&format=json&g_tk=5381&inCharset=utf-8&outCharset=utf-8&utf8=1', { headers: { Referer: 'https://y.qq.com/' }, timeout: 10000 });
    const items = (sb && sb.data && sb.data.song && sb.data.song.itemlist) || [];
    const mids = items.map((x) => x && x.mid).filter(Boolean).slice(0, 10);
    if (!mids.length) return [];
    const details = await Promise.all(mids.map((mid) =>
      httpJson('https://c.y.qq.com/v8/fcg-bin/fcg_play_single_song.fcg?songmid=' + encodeURIComponent(mid) + '&format=json&platform=yqq&needNewCode=0', { headers: { Referer: 'https://y.qq.com/' }, timeout: 8000 })
        .then((d) => (d && d.data && d.data[0]) || null).catch(() => null)
    ));
    const out = details.map(mapQQItem).filter(Boolean);
    if (out.length) return out;
    // 详情也失败时，直接用联想结果兜底（可播放、可匹配歌词，只是缺少封面与时长）
    return items.slice(0, 10).map((x) => normalizeTrack({
      source: 'qq', id: x.mid, mid: x.mid, mediaMid: x.mid,
      title: x.name, artist: x.singer, album: '未知专辑', cover: '', duration: 0, fee: 0
    })).filter(Boolean);
  }
  function mapKugouSearch(data) {
    const raw = (data && data.data && data.data.lists) || [];
    return raw.map((x) => {
      const hash = x.FileHash || '';
      const hqHash = Number(x.HQPrivilege || 0) === 0 ? (x.HQFileHash || '') : '';
      return normalizeTrack({
        source: 'kugou', id: hash, hash, hqHash,
        title: x.SongName, artist: x.SingerName, album: x.AlbumName || '未知专辑',
        cover: x.Image || '', duration: (Number(x.Duration) || 0) * 1000,
        fee: Number(x.Privilege || 0) !== 0 ? 1 : 0
      });
    }).filter(Boolean);
  }
  const SEARCH_GRID_CLASS = { album: 'album-grid', artist: 'artist-grid', playlist: 'curated-grid' };
  function assignSearchList(type, list) {
    if (type === 'album') searchState.albums = list;
    else if (type === 'artist') searchState.artists = list;
    else if (type === 'playlist') searchState.playlists = list;
    else searchState.list = list;
  }
  async function runSearch(q, saveHistory = true) {
    q = String(q || '').trim();
    if (!q) { renderSearchIdle(); return; }
    if (saveHistory) addHistory(q);
    const seq = ++searchSeq;
    const platform = SEARCH_SOURCES.some((x) => x.id === searchState.platform) ? searchState.platform : 'netease';
    let type = ['song', 'artist', 'album', 'playlist'].includes(searchState.type) ? searchState.type : 'song';
    if (!searchTypeSupported(platform, type)) {
      type = 'song';
      searchState.type = 'song';
      $$('#searchTabs button').forEach((b) => b.classList.toggle('active', b.dataset.stype === 'song'));
    }
    const sg = $('#searchSuggest'); if (sg) sg.style.display = 'none';
    const em = $('#searchEmpty'); if (em) { em.hidden = true; em.innerHTML = ''; }
    const sortBar = $('#albumSort'); if (sortBar) sortBar.hidden = type !== 'album';
    const cacheKey = platform + '|' + type + '|' + q;
    const cached = searchCache.get(cacheKey);
    searchState.q = q;
    if (cached && cached.list.length && Date.now() - cached.t < 5 * 60000) {
      clearSearchResultsState();
      assignSearchList(type, cached.list);
      renderSearchResults();
      return;
    }
    clearSearchResultsState();
    const meta = $('#searchMeta'); if (meta) { meta.textContent = '正在搜索' + (type === 'song' ? '' : SEARCH_TYPE_NAMES[type]) + '「' + q + '」…'; meta.classList.add('show'); }
    renderSearchSkeleton(type);
    try {
      let list = [];
      if (type === 'album') {
        const url = 'https://music.163.com/api/cloudsearch/pc?s=' + encodeURIComponent(q) + '&type=10&limit=24&offset=0';
        const data = await httpJson(url, { timeout: 10000 });
        if (seq !== searchSeq || type !== searchState.type || platform !== searchState.platform) return;
        const rawAlbums = (data && data.result && data.result.albums) || [];
        list = (Array.isArray(rawAlbums) ? rawAlbums : []).map(normalizeAlbum).filter(Boolean);
      } else if (type === 'artist') {
        list = await fetchArtistSearch(platform, q);
        if (seq !== searchSeq || type !== searchState.type || platform !== searchState.platform) return;
      } else if (type === 'playlist') {
        list = await fetchPlaylistSearch(platform, q);
        if (seq !== searchSeq || type !== searchState.type || platform !== searchState.platform) return;
      } else if (platform === 'qq') {
        list = reg(await fetchQQSearch(q));
        if (seq !== searchSeq || type !== searchState.type || platform !== searchState.platform) return;
      } else if (platform === 'kugou') {
        const url = 'https://songsearch.kugou.com/song_search_v2?keyword=' + encodeURIComponent(q) + '&page=1&pagesize=30&platform=WebFilter&filter=2&iscorrection=1&privilege_filter=0';
        const data = await httpJson(url, { headers: { Referer: 'https://www.kugou.com/' }, timeout: 12000 });
        if (seq !== searchSeq || type !== searchState.type || platform !== searchState.platform) return;
        list = reg(mapKugouSearch(data));
      } else {
        const url = 'https://music.163.com/api/cloudsearch/pc?s=' + encodeURIComponent(q) + '&type=1&limit=30&offset=0';
        const data = await httpJson(url, { timeout: 10000 });
        if (seq !== searchSeq || type !== searchState.type || platform !== searchState.platform) return;
        const rawSongs = (data && data.result && data.result.songs) || [];
        list = reg((Array.isArray(rawSongs) ? rawSongs : []).map(normalizeTrack).filter(Boolean));
      }
      clearSearchResultsState();
      assignSearchList(type, list);
      if (list.length) {
        if (searchCache.size >= 40) searchCache.delete(searchCache.keys().next().value);
        searchCache.set(cacheKey, { t: Date.now(), list });
      }
      renderSearchResults();
    } catch (e) {
      if (seq !== searchSeq || type !== searchState.type || platform !== searchState.platform) return;
      searchState.q = q;
      clearSearchResultsState();
      const res = $('#searchResults'); if (res) { res.className = SEARCH_GRID_CLASS[type] || 'song-list'; res.innerHTML = ''; }
      if (meta) meta.classList.remove('show');
      const sb = $('#albumSort'); if (sb) sb.hidden = true;
      if (em) {
        em.hidden = false;
        em.innerHTML = '<div class="empty-ico">' + icon('wifiOff', 24) + '</div><b>搜索失败了</b><span>请检查网络连接后再试一次</span><button class="retry-btn" id="searchRetry">重试</button>';
        const rb = $('#searchRetry');
        if (rb) rb.onclick = () => runSearch(q, false);
      }
    }
  }
  function albumCardHtml(a) {
    const year = a.publishTime ? new Date(a.publishTime).getFullYear() : '';
    const sub = year ? String(year) + (a.company ? ' · ' + esc(a.company) : '') : (a.company ? esc(a.company) : '');
    return '<button class="album-card" data-album="' + esc(a.id) + '">' +
      '<div class="album-art"><img src="' + esc(a.cover || PLACEHOLDER) + '" alt="" loading="lazy" onerror="this.onerror=null;this.dataset.fallback=1;this.classList.add(&quot;is-fallback&quot;);this.src=window.__PH">' +
      (a.size ? '<span class="album-count">' + a.size + ' 首</span>' : '') + '</div>' +
      '<div class="album-name">' + esc(a.name) + '</div>' +
      '<div class="album-sub">' + esc(a.artist) + '</div>' +
      (sub ? '<div class="album-year">' + sub + '</div>' : '') + '</button>';
  }
  function artistCardHtml(a) {
    const sub = a.alias ? a.alias : (a.songCount ? a.songCount + ' 首歌曲' : sourceName(a.platform) + '歌手');
    return '<button class="album-card artist-card" data-artist="' + esc(a.id) + '" data-artist-platform="' + esc(a.platform) + '">' +
      '<div class="artist-art"><img src="' + esc(a.cover || PLACEHOLDER) + '" alt="" loading="lazy" onerror="this.onerror=null;this.dataset.fallback=1;this.classList.add(&quot;is-fallback&quot;);this.src=window.__PH"></div>' +
      '<div class="album-name">' + esc(a.name) + '</div>' +
      '<div class="album-sub">' + esc(sub.slice(0, 26)) + '</div></button>';
  }
  function playlistCardHtml(p) {
    const sub = [p.creator || '公开歌单', p.songCount ? p.songCount + ' 首' : ''].filter(Boolean).join(' · ');
    return '<button class="album-card curated-card" data-playlist="' + esc(p.id) + '" data-playlist-platform="' + esc(p.platform) + '">' +
      '<div class="album-art curated-art"><img src="' + esc(p.cover || PLACEHOLDER) + '" alt="" loading="lazy" onerror="this.onerror=null;this.dataset.fallback=1;this.classList.add(&quot;is-fallback&quot;);this.src=window.__PH">' +
      (p.playCount ? '<span class="curated-playcount">' + icon('play', 10) + fmtPlayCount(p.playCount) + '</span>' : '') +
      '<span class="curated-badge">歌单</span></div>' +
      '<div class="album-name">' + esc(p.name) + '</div>' +
      '<div class="album-sub">' + esc(sub) + '</div></button>';
  }
  function renderSearchResults() {
    const type = ['song', 'artist', 'album', 'playlist'].includes(searchState.type) ? searchState.type : 'song';
    const meta = $('#searchMeta');
    const res = $('#searchResults');
    const em = $('#searchEmpty');
    const sortBar = $('#albumSort');
    if (em) { em.hidden = true; em.innerHTML = ''; }
    if (sortBar) {
      sortBar.hidden = type !== 'album' || !searchState.q;
      $$('#albumSort .sort-chip').forEach((b) => b.classList.toggle('active', b.dataset.sort === searchState.sort));
    }
    const srcLabel = sourceName(searchState.platform) + '公开曲库';
    if (type === 'album' || type === 'artist' || type === 'playlist') {
      let list = type === 'album' ? (searchState.albums || []).slice() : (type === 'artist' ? (searchState.artists || []).slice() : (searchState.playlists || []).slice());
      if (type === 'album') {
        if (searchState.sort === 'new') list.sort((a, b) => (b.publishTime || 0) - (a.publishTime || 0));
        else if (searchState.sort === 'size') list.sort((a, b) => (b.size || 0) - (a.size || 0));
      }
      const gridClass = SEARCH_GRID_CLASS[type];
      if (!list.length) {
        if (meta) meta.classList.remove('show');
        if (res) { res.className = gridClass; res.innerHTML = ''; }
        if (em) {
          em.hidden = false;
          const noun = SEARCH_TYPE_NAMES[type];
          em.innerHTML = '<div class="empty-ico">' + icon('search', 24) + '</div><b>没有找到「' + esc(searchState.q) + '」相关的' + noun + '</b><span>' + (type === 'artist' ? '试试歌手全名或英文名' : (type === 'playlist' ? '换个关键词，或切换网易云 / 酷狗试试' : '换个专辑名或歌手名试试')) + '</span>';
        }
        return;
      }
      if (meta) {
        const unit = type === 'album' ? '张专辑' : (type === 'artist' ? '位歌手' : '个歌单');
        meta.textContent = '找到 ' + list.length + ' ' + unit + ' · ' + srcLabel;
        meta.classList.add('show');
      }
      if (res) {
        res.className = gridClass;
        res.innerHTML = type === 'album' ? list.map(albumCardHtml).join('') : (type === 'artist' ? list.map(artistCardHtml).join('') : list.map(playlistCardHtml).join(''));
      }
      return;
    }
    if (sortBar) sortBar.hidden = true;
    const list = searchState.list;
    if (!list.length) {
      if (meta) meta.classList.remove('show');
      if (res) { res.className = 'song-list'; res.innerHTML = ''; }
      if (em) {
        em.hidden = false;
        em.innerHTML = '<div class="empty-ico">' + icon('search', 24) + '</div><b>没有找到「' + esc(searchState.q) + '」</b><span>换个关键词试试，或者检查歌名、歌手名是否正确</span>';
      }
      return;
    }
    if (meta) { meta.textContent = '找到 ' + list.length + ' 首 · ' + srcLabel; meta.classList.add('show'); }
    if (res) { res.className = 'song-list'; res.innerHTML = list.map((t) => songRowHtml(t)).join(''); }
    applyLocalCovers(res, list);
    refreshSearchCurrent();
  }
  function setSearchPlatform(id) {
    if (!SEARCH_SOURCES.some((s) => s.id === id) || searchState.platform === id) return;
    searchState.platform = id;
    state.settings.searchSource = id;
    saveState();
    if (!searchTypeSupported(id, searchState.type)) {
      searchState.type = 'song';
      $$('#searchTabs button').forEach((b) => b.classList.toggle('active', b.dataset.stype === 'song'));
    }
    syncSearchPlatformUI();
    const q = ($('#searchInput') && $('#searchInput').value.trim()) || '';
    clearTimeout(searchTimer);
    searchSeq++;
    if (q) runSearch(q, false);
    else { searchState.q = ''; clearSearchResultsState(); renderSearchIdle(); }
  }
  function setSearchType(type) {
    if (!['song', 'artist', 'album', 'playlist'].includes(type)) type = 'song';
    if (!searchTypeSupported(searchState.platform, type)) { toast(searchTypeTip(searchState.platform, type)); return; }
    if (searchState.type === type) return;
    searchState.type = type;
    searchState.sort = 'default';
    $$('#searchTabs button').forEach((b) => b.classList.toggle('active', b.dataset.stype === type));
    const q = ($('#searchInput') && $('#searchInput').value.trim()) || '';
    clearTimeout(searchTimer);
    searchSeq++;
    if (q) runSearch(q, false);
    else { searchState.q = ''; clearSearchResultsState(); renderSearchIdle(); }
  }
  function setAlbumSort(sort) {
    searchState.sort = sort === 'new' || sort === 'size' ? sort : 'default';
    if (searchState.type === 'album') renderSearchResults();
  }
  function openAlbum(id) {
    id = String(id || '');
    if (!id) return;
    toggleVolumePop(false);
    const found = (searchState.albums || []).find((a) => a.id === id) || null;
    const base = {
      id, name: found ? found.name : '', artist: found ? found.artist : '', cover: found ? found.cover : '',
      year: found && found.publishTime ? String(new Date(found.publishTime).getFullYear()) : '',
      company: found ? found.company : '', tracks: [], loading: true, error: ''
    };
    const cached = albumCache.get(id);
    if (cached) { Object.assign(albumState, base, cached, { id, loading: false, error: '' }); }
    else Object.assign(albumState, base);
    listSheetState = { type: 'album', id };
    renderListSheet();
    showSheet('sheetList');
    if (!cached) fetchAlbumDetail(id);
  }
  async function fetchAlbumDetail(id) {
    try {
      const data = await httpJson('https://music.163.com/api/v1/album/' + encodeURIComponent(id), { timeout: 12000 });
      if (albumState.id !== id) return;
      const al = (data && data.album) || {};
      const rawSongs = (data && (data.songs || al.songs)) || [];
      let cover = String(al.picUrl || albumState.cover || '').replace(/^http:\/\//, 'https://');
      if (cover && /music\.126\.net/.test(cover) && !/[?&]param=/.test(cover)) cover += '?param=500y500';
      const artists = al.artists || al.ar || [];
      const artist = (Array.isArray(artists) && artists.length ? artists.map((a) => a && a.name).filter(Boolean).join(' / ') : (al.artist && al.artist.name) || '') || albumState.artist || '未知歌手';
      const year = al.publishTime ? String(new Date(al.publishTime).getFullYear()) : (albumState.year || '');
      const tracks = reg((Array.isArray(rawSongs) ? rawSongs : []).map((r) => {
        const t = normalizeTrack(r);
        if (t) {
          if (!t.album || t.album === '未知专辑') t.album = String(al.name || albumState.name || '未知专辑');
          if (!t.cover && cover) t.cover = cover;
          t.albumId = id;
        }
        return t;
      }).filter(Boolean));
      const detail = { name: String(al.name || albumState.name || '专辑'), artist, cover, year, company: String(al.company || albumState.company || ''), tracks };
      if (albumCache.size >= 12) albumCache.delete(albumCache.keys().next().value);
      albumCache.set(id, detail);
      if (albumState.id === id) {
        Object.assign(albumState, detail, { loading: false, error: '' });
        if (openSheetId === 'sheetList' && listSheetState && listSheetState.type === 'album' && listSheetState.id === id) renderListSheet();
      }
    } catch (e) {
      if (albumState.id !== id) return;
      albumState.loading = false;
      albumState.error = '专辑加载失败';
      if (openSheetId === 'sheetList' && listSheetState && listSheetState.type === 'album' && listSheetState.id === id) renderListSheet();
    }
  }
  /* ============================ 歌手 / 歌单详情（v2.0） ============================ */
  function mapQQAnyTrack(s, ctx = {}) {
    if (!s) return null;
    const mid = String(s.mid || s.songmid || s.songMid || '').trim();
    if (!mid) return null;
    const albumObj = s.album && typeof s.album === 'object' ? s.album : null;
    const albumMid = String((albumObj && albumObj.mid) || s.albummid || s.albumMid || ctx.albumMid || '');
    const albumName = String((albumObj && albumObj.name) || s.albumname || s.albumName || ctx.album || '未知专辑');
    const singers = Array.isArray(s.singer) ? s.singer : (Array.isArray(s.singers) ? s.singers : []);
    let artist = singers.map((x) => x && x.name).filter(Boolean).join(' / ');
    if (!artist && typeof s.singer === 'string') artist = s.singer;
    if (!artist && ctx.artist) artist = ctx.artist;
    const file = s.file || {};
    const mediaMid = file.media_mid || file.strMediaMid || s.strMediaMid || s.strMedia_mid || s.media_mid || mid;
    const payPlay = Number((s.pay && s.pay.pay_play) || s.payplay || 0) || 0;
    return normalizeTrack({
      source: 'qq', id: mid, mid, mediaMid, strMediaMid: mediaMid,
      title: s.name || s.songname || s.title || '未知歌曲',
      artist: artist || '未知歌手', album: albumName, albumMid,
      cover: albumMid ? ('https://y.qq.com/music/photo_new/T002R300x300M000' + albumMid + '.jpg') : '',
      duration: (Number(s.interval) || 0) * 1000, fee: payPlay ? 1 : 0, payPlay
    });
  }
  function dedupeTracks(list) {
    return reg(SharedSearch.filterUniqueTracksByUid(list));
  }
  function splitKgFilename(filename, fallbackArtist = '') {
    return SharedDataModel.splitKugouFilename(filename, fallbackArtist);
  }
  function mapKgAnyTrack(x, ctx = {}) {
    if (!x) return null;
    const hash = String(x.hash || x.FileHash || '').trim();
    if (!hash) return null;
    const nm = splitKgFilename(x.filename || x.FileName || x.songname || x.SongName || '', ctx.artist || '');
    const title = nm.title || x.songname || x.SongName || '未知歌曲';
    const artist = nm.artist || ctx.artist || '未知歌手';
    const durRaw = Number(x.duration != null ? x.duration : (x.Duration != null ? x.Duration : 0)) || 0;
    const ms = durRaw > 10000 ? durRaw : (Number(x.timelen) || durRaw * 1000);
    const payType = Number(x.pay_type || x.PayType || 0) || 0;
    const priv = Number(x.privilege || x.Privilege || 0) || 0;
    return normalizeTrack({
      source: 'kugou', id: hash, hash,
      hqHash: (Number(x.HQPrivilege || 0) === 0 ? (x.HQFileHash || '') : ''),
      title, artist: String(artist).replace(/、/g, ' / '),
      album: String(x.remark || x.album_name || x.AlbumName || ctx.album || '未知专辑'),
      cover: ctx.cover || x.Image || '', duration: ms,
      fee: (payType && payType >= 2 && priv !== 10 && priv !== 8) ? 1 : 0
    });
  }
  function mergeArtistInfo(base, extra) {
    const out = Object.assign({}, base || {});
    if (extra) {
      ['name', 'cover', 'alias', 'desc'].forEach((k) => { if (extra[k]) out[k] = extra[k]; });
      if (extra.songCount) out.songCount = extra.songCount;
      if (extra.albumCount) out.albumCount = extra.albumCount;
    }
    return out;
  }
  function openArtist(id, platform, meta) {
    id = String(id || '');
    platform = platform || searchState.platform || 'netease';
    if (!id) return;
    toggleVolumePop(false);
    const found = (searchState.artists || []).find((a) => a.id === id && a.platform === platform) || {};
    const info = normalizeArtist(Object.assign({}, found, meta || {}, { id, platform }), platform) || { platform, id, name: '歌手', cover: '', alias: '', desc: '', songCount: 0, albumCount: 0 };
    const key = platform + '|' + id + '|hot';
    const cached = artistCache.get(key);
    listSheetState = { type: 'artist', id, platform, sort: 'hot' };
    artistDetail.seq++;
    Object.assign(artistDetail, { platform, id, sort: 'hot', info, songs: [], loading: !cached, error: '', seq: artistDetail.seq });
    if (cached) Object.assign(artistDetail, { info: mergeArtistInfo(info, cached.info), songs: cached.songs, loading: false });
    renderListSheet();
    showSheet('sheetList');
    if (!cached) fetchArtistDetail(platform, id, 'hot', artistDetail.seq);
  }
  async function fetchArtistDetail(platform, id, sort, seq) {
    const key = platform + '|' + id + '|' + sort;
    const cached = artistCache.get(key);
    if (cached) {
      if (artistDetail.seq === seq && listSheetState && listSheetState.type === 'artist' && listSheetState.id === id) {
        Object.assign(artistDetail, { info: mergeArtistInfo(artistDetail.info, cached.info), songs: cached.songs, loading: false, error: '', sort });
        renderListSheet();
      }
      return;
    }
    let info = Object.assign({}, artistDetail.info || {});
    let songs = [];
    try {
      if (platform === 'qq') {
        const order = sort === 'new' ? 'time' : 'listen';
        const d = await httpJson('https://c.y.qq.com/v8/fcg-bin/fcg_v8_singer_track_cp.fcg?format=json&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0&singermid=' + encodeURIComponent(id) + '&order=' + order + '&begin=0&num=80&songstatus=1', { headers: { Referer: 'https://y.qq.com/' }, timeout: 12000 });
        const arr = (d && d.data && d.data.list) || [];
        songs = arr.map((x, i) => mapQQAnyTrack(x.musicData || x, { artist: info.name || '' })).filter(Boolean);
        if (!info.name && d && d.data && d.data.singer_name) info.name = d.data.singer_name;
        if (sort === 'new') {
          const ts = new Map();
          arr.forEach((x, i) => { const t = Number((x.musicData && x.musicData.pubtime) || x.pubtime || 0) || 0; if (t) ts.set(i, t); });
          if (ts.size) songs = songs.map((s, i) => ({ s, t: ts.get(i) || 0, i })).sort((a, b) => (b.t - a.t) || (a.i - b.i)).map((x) => x.s);
        }
        songs = dedupeTracks(songs);
      } else if (platform === 'kugou') {
        let sg = null;
        try { sg = await fetchKgSingerInfo(id); } catch (e) { /* ignore */ }
        if (sg) info = mergeArtistInfo(info, sg);
        info.name = info.name || '歌手';
        const ctx = { cover: info.cover || '', artist: info.name };
        const sortQ = sort === 'new' ? '&sort=time' : '';
        const data = await httpJson('https://mobiles.kugou.com/api/v3/singer/song?singerid=' + encodeURIComponent(id) + '&page=1&pagesize=100&version=8990' + sortQ, { headers: { Referer: 'https://m.kugou.com/' }, timeout: 12000 });
        const arr = (data && data.data && Array.isArray(data.data.info)) ? data.data.info : [];
        if (sort === 'new' && !arr.length) {
          const fallback = await httpJson('https://mobiles.kugou.com/api/v3/singer/song?singerid=' + encodeURIComponent(id) + '&page=1&pagesize=100&version=8990', { headers: { Referer: 'https://m.kugou.com/' }, timeout: 12000 });
          const arr2 = (fallback && fallback.data && Array.isArray(fallback.data.info)) ? fallback.data.info : [];
          songs = dedupeTracks(arr2.map((x) => mapKgAnyTrack(x, ctx)));
        } else {
          songs = arr.map((x, i) => ({ t: mapKgAnyTrack(x, ctx), ts: Number(x.publish_time || x.publishTime || x.pubtime || x.addtime || 0) || 0, i }))
            .sort((a, b) => (sort === 'new' ? ((b.ts - a.ts) || (a.i - b.i)) : (a.i - b.i)))
            .map((x) => x.t);
          songs = dedupeTracks(songs);
        }
        if (info.songCount && songs.length < info.songCount) info.songCount = Math.max(info.songCount, songs.length);
      } else {
        if (sort === 'new') {
          try {
            const t = await httpJson('https://music.163.com/api/artist/songs?id=' + encodeURIComponent(id) + '&order=time&limit=100&offset=0', { timeout: 12000 });
            songs = dedupeTracks((t && t.songs || []).map((s) => normalizeTrack(s)));
          } catch (e) { songs = []; }
        }
        const j = await httpJson('https://music.163.com/api/artists?id=' + encodeURIComponent(id), { timeout: 12000 });
        const a = (j && j.artist) || {};
        if (a && a.id != null) info = mergeArtistInfo(info, normalizeArtist(a, 'netease'));
        if (!songs.length) {
          let raw = (j && j.hotSongs) || [];
          if (sort === 'new') raw = raw.slice().sort((x, y) => (Number(y && y.al && y.al.publishTime) || 0) - (Number(x && x.al && x.al.publishTime) || 0));
          songs = dedupeTracks(raw.map((s) => normalizeTrack(s)));
        }
        if (!songs.length) {
          try {
            const t = await httpJson('https://music.163.com/api/artist/top/song?id=' + encodeURIComponent(id), { timeout: 10000 });
            songs = dedupeTracks((t && t.songs || []).map((s) => normalizeTrack(s)));
          } catch (e) { /* ignore */ }
        }
      }
      if (artistCache.size >= 16) artistCache.delete(artistCache.keys().next().value);
      artistCache.set(key, { info, songs });
      if (artistDetail.seq === seq && listSheetState && listSheetState.type === 'artist' && listSheetState.id === id && artistDetail.sort === sort) {
        Object.assign(artistDetail, { info, songs, loading: false, error: '', sort });
        renderListSheet();
      }
    } catch (e) {
      if (artistDetail.seq === seq && listSheetState && listSheetState.type === 'artist' && listSheetState.id === id) {
        artistDetail.loading = false;
        artistDetail.error = '歌手歌曲加载失败';
        artistDetail.songs = [];
        renderListSheet();
      }
    }
  }
  function changeArtistSort(sort) {
    if (!listSheetState || listSheetState.type !== 'artist') return;
    sort = sort === 'new' ? 'new' : 'hot';
    if (artistDetail.sort === sort && !artistDetail.loading && !artistDetail.error) return;
    listSheetState.sort = sort;
    artistDetail.sort = sort;
    artistDetail.error = '';
    artistDetail.seq++;
    const cached = artistCache.get(artistDetail.platform + '|' + artistDetail.id + '|' + sort);
    if (cached) {
      Object.assign(artistDetail, { info: mergeArtistInfo(artistDetail.info, cached.info), songs: cached.songs, loading: false });
      renderListSheet();
    } else {
      artistDetail.loading = true;
      artistDetail.songs = [];
      renderListSheet();
      fetchArtistDetail(artistDetail.platform, artistDetail.id, sort, artistDetail.seq);
    }
  }
  function openPlaylist(id, platform, meta) {
    id = String(id || '');
    platform = platform || searchState.platform || 'netease';
    if (!id) return;
    if (platform === 'qq') { toast('QQ 音乐暂不支持公开歌单'); return; }
    toggleVolumePop(false);
    const found = (searchState.playlists || []).find((p) => p.id === id && p.platform === platform) || {};
    const info = normalizePlaylist(Object.assign({}, found, meta || {}, { id }), platform) || { platform, id, name: '公开歌单', cover: '', creator: '', songCount: 0, playCount: 0, description: '' };
    const key = platform + '|' + id;
    const cached = playlistCache.get(key);
    listSheetState = { type: 'playlist', id, platform };
    playlistDetail.seq++;
    Object.assign(playlistDetail, { platform, id, info, songs: [], loading: !cached, error: '', seq: playlistDetail.seq });
    if (cached) Object.assign(playlistDetail, { info: Object.assign({}, info, cached.info), songs: cached.songs, loading: false });
    renderListSheet();
    showSheet('sheetList');
    if (!cached) fetchPlaylistDetail(platform, id, playlistDetail.seq);
  }
  async function fetchPlaylistDetail(platform, id, seq) {
    const key = platform + '|' + id;
    let info = Object.assign({}, playlistDetail.info || {});
    let songs = [];
    try {
      if (platform === 'kugou') {
        const sid = encodeURIComponent(id);
        const ctx = { cover: info.cover || '' };
        const first = await httpJson('http://mobilecdn.kugou.com/api/v3/special/song?specialid=' + sid + '&page=1&pagesize=100&version=8990', { headers: { Referer: 'https://m.kugou.com/' }, timeout: 12000 });
        const total = Number(first && first.data && first.data.total) || 0;
        let raw = (first && first.data && Array.isArray(first.data.info)) ? first.data.info.slice() : [];
        if (!raw.length) throw new Error('空歌单');
        const want = Math.min(total || raw.length, 300);
        for (let page = 2; raw.length < want && page <= 3; page++) {
          try {
            const next = await httpJson('http://mobilecdn.kugou.com/api/v3/special/song?specialid=' + sid + '&page=' + page + '&pagesize=100&version=8990', { headers: { Referer: 'https://m.kugou.com/' }, timeout: 12000 });
            const arr = (next && next.data && Array.isArray(next.data.info)) ? next.data.info : [];
            if (!arr.length) break;
            raw = raw.concat(arr);
          } catch (e) { break; }
        }
        songs = dedupeTracks(raw.map((x) => mapKgAnyTrack(x, ctx)));
        if (!info.songCount) info.songCount = total || songs.length;
      } else {
        const data = await httpJson('https://music.163.com/api/v6/playlist/detail?id=' + encodeURIComponent(id) + '&n=1000&s=8', { timeout: 12000 });
        const pl = data && data.playlist;
        if (!pl) throw new Error('歌单不存在');
        info = Object.assign({}, info, normalizePlaylist(pl, 'netease'), { description: pl.description || info.description || '' });
        const ids = (Array.isArray(pl.trackIds) ? pl.trackIds : []).slice(0, 300).map((x) => String(x.id));
        const got = new Map();
        for (const s of pl.tracks || []) if (s && s.id != null) got.set(String(s.id), normalizeTrack(s));
        const missing = ids.filter((x) => !got.has(x));
        for (let i = 0; i < missing.length && got.size < 300; i += 150) {
          const chunk = missing.slice(i, i + 150);
          try {
            const reqUrl = 'https://music.163.com/api/v3/song/detail?c=' + encodeURIComponent(JSON.stringify(chunk.map((x) => ({ id: Number(x) }))));
            const d = await httpJson(reqUrl, { timeout: 12000 });
            for (const s of (d && d.songs) || []) if (s && s.id != null) got.set(String(s.id), normalizeTrack(s));
          } catch (e) { /* 单块补齐失败不影响已取到的歌曲 */ }
        }
        let list = ids.length ? ids.map((x) => got.get(x)).filter(Boolean) : (pl.tracks || []).map(normalizeTrack);
        songs = dedupeTracks(list);
        if (!info.songCount) info.songCount = Number(pl.trackCount) || songs.length;
      }
      if (playlistCache.size >= 12) playlistCache.delete(playlistCache.keys().next().value);
      playlistCache.set(key, { info, songs });
      if (playlistDetail.seq === seq && listSheetState && listSheetState.type === 'playlist' && listSheetState.id === id) {
        Object.assign(playlistDetail, { info, songs, loading: false, error: '' });
        renderListSheet();
      }
    } catch (e) {
      if (playlistDetail.seq === seq && listSheetState && listSheetState.type === 'playlist' && listSheetState.id === id) {
        playlistDetail.loading = false;
        playlistDetail.error = '歌单加载失败';
        playlistDetail.songs = [];
        renderListSheet();
      }
    }
  }
  function songRowHtml(track, opts = {}) {
    const cur = isCurrentUid(track.uid);
    const liked = isLiked(track.uid);
    const active = cur && (player.status === 'playing' || player.status === 'preparing');
    const cachedCover = track.source === 'local' ? (localCoverCache.get(track.uid) || (track.cover && track.cover.startsWith('data:') ? track.cover : '') || (track.cover && !track.cover.startsWith('data:') ? track.cover : '')) : track.cover;
    const imgAttr = track.source === 'local' ? ' data-local-cover="' + esc(track.uid) + '"' : '';
    const fbAttr = cachedCover ? '' : ' data-fallback="1"';
    const extra = opts.remove
      ? '<button class="row-remove" data-remove="' + esc(track.uid) + '" aria-label="移除">' + icon('trash', 17) + '</button>'
      : '<span class="row-dur">' + fmtTime(track.duration) + '</span>';
    return '<div class="song-row ' + (cur ? 'current' : '') + '" data-uid="' + esc(track.uid) + '" role="button">' +
      '<div class="row-cover"><img src="' + esc(cachedCover || PLACEHOLDER) + '"' + imgAttr + fbAttr + ' class="' + (cachedCover ? '' : 'is-fallback') + '" alt="" loading="lazy" onerror="this.onerror=null;this.dataset.fallback=\'1\';this.classList.add(\'is-fallback\');this.src=window.__PH"><span class="row-badge">' + icon(active ? 'pause' : 'play', 18) + '</span></div>' +
      '<div class="row-main"><div class="row-title"><span class="rt">' + esc(track.title) + '</span>' + (SOURCE_TAGS[track.source] ? '<span class="tag src-tag">' + SOURCE_TAGS[track.source] + '</span>' : '') + (track.fee === 1 ? '<span class="tag">VIP</span>' : '') + '</div>' +
      '<div class="row-sub">' + esc(track.artist) + ' · ' + esc(track.album) + '</div></div>' +
      '<button class="row-fav ' + (liked ? 'liked' : '') + '" data-fav="' + esc(track.uid) + '" aria-label="喜欢">' + icon(liked ? 'heartFill' : 'heart', 19) + '</button>' +
      extra +
      '<button class="row-more" data-track-more="' + esc(track.uid) + '" aria-label="歌曲操作">' + icon('more', 18) + '</button></div>';
  }
  function refreshSearchCurrent() {
    const res = $('#searchResults');
    if (!res) return;
    const cur = currentTrack();
    const active = cur && (player.status === 'playing' || player.status === 'preparing');
    $$('.song-row[data-uid]', res).forEach((row) => {
      const on = !!(cur && row.dataset.uid === cur.uid);
      row.classList.toggle('current', on);
      const badge = row.querySelector('.row-badge');
      if (badge && on) badge.innerHTML = icon(active ? 'pause' : 'play', 18);
      const fav = row.querySelector('[data-fav]');
      if (fav) {
        const liked = isLiked(row.dataset.uid);
        fav.classList.toggle('liked', liked);
        fav.innerHTML = icon(liked ? 'heartFill' : 'heart', 19);
      }
    });
  }

  /* ============================ 我的 / 歌单 / 本地 ============================ */
  function formatMins() {
    const m = Math.floor((state.stats.listeningMs || 0) / 60000);
    if (m >= 10000) return (m / 1000).toFixed(1) + 'k';
    return String(m);
  }
  function updateStatsUI() {
    const sp = $('#statPlays'); if (sp) sp.textContent = String(state.stats.plays || 0);
    const sm = $('#statMins'); if (sm) sm.textContent = formatMins();
    const sl = $('#statLiked'); if (sl) sl.textContent = String(state.liked.length);
    const so = $('#statLocal'); if (so) so.textContent = String(localTracks.length);
  }
  function plCardHtml(o) {
    const style = '--c1:' + o.c1 + ';--c2:' + o.c2;
    const art = o.icon ? icon(o.icon, 40) : '<span class="pl-letter">' + esc(o.letter || '歌') + '</span>';
    return '<button class="pl-card" data-pl-type="' + o.type + '"' + (o.id ? ' data-pl-id="' + esc(o.id) + '"' : '') + '>' +
      '<div class="pl-cover" style="' + style + '">' + art + '<span class="pl-count">' + o.count + ' 首</span></div>' +
      '<span class="pl-name">' + esc(o.name) + '</span><span class="pl-sub">' + esc(o.sub || '') + '</span></button>';
  }
  function renderPlaylistGrid() {
    const grid = $('#playlistGrid');
    if (!grid) return;
    let html = '';
    html += plCardHtml({ type: 'liked', name: '我喜欢的音乐', count: state.liked.length, c1: '#ff6b7f', c2: '#ff9a5c', icon: 'heartFill', sub: '软件内置收藏' });
    html += plCardHtml({ type: 'recent', name: '最近播放', count: state.recent.length, c1: '#4f9dff', c2: '#7b6bff', icon: 'clock', sub: '最近的听歌足迹' });
    state.playlists.forEach((p) => {
      const g = gradientFor(p.name);
      html += plCardHtml({ type: 'pl', id: p.id, name: p.name, count: p.tracks.length, c1: g[0], c2: g[1], letter: firstChar(p.name), sub: '自建歌单' });
    });
    html += '<button class="pl-card new" id="plCardNew"><div class="pl-cover">' + icon('plus', 28) + '<span>新建歌单</span></div><span class="pl-name">&nbsp;</span><span class="pl-sub">&nbsp;</span></button>';
    grid.innerHTML = html;
    const nb = $('#plCardNew');
    if (nb) nb.addEventListener('click', (e) => { e.stopPropagation(); promptNewPlaylist(); });
  }
  function renderLocalCard() {
    const box = $('#localCard');
    if (!box) return;
    let html = '';
    if (localScanning) {
      html = '<div class="local-ico">' + icon('refresh', 22) + '</div><div class="local-main"><b>正在扫描本地音乐…</b><span>正在读取手机存储里的音频文件</span></div><button class="pill-btn" disabled>扫描中</button>';
    } else if (localScanned && localTracks.length) {
      html = '<div class="local-ico">' + icon('music', 22) + '</div><div class="local-main"><b>已找到 ' + localTracks.length + ' 首本地歌曲</b><span>支持 MP3 / FLAC / AAC / M4A，点开即可播放</span></div><button class="pill-btn accent" data-local-action="open">查看歌曲</button>';
    } else if (localScanned) {
      html = '<div class="local-ico">' + icon('music', 22) + '</div><div class="local-main"><b>没有找到本地音乐</b><span>把音频文件放进手机存储后，再点一次扫描。</span></div><button class="pill-btn accent" data-local-action="scan">重新扫描</button>';
    } else {
      html = '<div class="local-ico">' + icon('music', 22) + '</div><div class="local-main"><b>扫描手机里的音乐</b><span>支持 MP3 / FLAC / AAC / M4A 等格式，只在本机读取与播放</span></div><button class="pill-btn accent" data-local-action="scan">扫描本地音乐</button>';
    }
    box.innerHTML = html;
  }
  function updateMineQuick() {
    const r = $('#mqRecentSub');
    if (r) r.textContent = state.recent.length ? state.recent.length + ' 首' : '暂无记录';
    const l = $('#mqLocalSub');
    if (l) l.textContent = localTracks.length ? localTracks.length + ' 首' : '扫描本地';
  }
  function renderMine() {
    const nick = state.settings.nickname || 'Fairy';
    const tn = $('#topNick'); if (tn) tn.textContent = nick;
    const rn = $('#railNick'); if (rn) rn.textContent = nick;
    const pn = $('#profileName'); if (pn) pn.textContent = nick;
    const pa = $('#profileAvatar');
    if (pa) {
      const av = AVATARS.includes(state.settings.avatar) ? state.settings.avatar : '';
      pa.innerHTML = av ? '<span class="avatar-emoji">' + esc(av) + '</span>' : '<img src="app-icon.png" alt="">';
    }
    updateStatsUI();
    updateMineQuick();
    renderPlaylistGrid();
    renderLocalCard();
    updateTogetherSubtitles();
    updateDownloadSubtitles();
  }

  /* 我的资料弹层：本地头像 + 昵称 */
  function promptEditNickname() {
    const cur = state.settings.nickname || 'Fairy';
    openDialog({
      title: '修改昵称',
      message: '输入新的显示昵称',
      value: cur,
      placeholder: '最多 16 个字符',
      confirmText: '保存',
      validate: (v) => (v.length > 16 ? '昵称最多 16 个字符' : ''),
    }).then((name) => {
      if (!name) return;
      state.settings.nickname = name;
      saveState();
      renderMine();
      if (openSheetId === 'sheetProfile') renderProfileSheet();
      toast('昵称已更新');
    });
  }
  function renderProfileSheet() {
    const body = $('#profileBody');
    if (!body) return;
    const cur = state.settings.nickname || 'Fairy';
    const av = AVATARS.includes(state.settings.avatar) ? state.settings.avatar : '';
    const preview = av ? '<span class="avatar-emoji big">' + esc(av) + '</span>' : '<img src="app-icon.png" alt="">';
    body.innerHTML =
      '<div class="profile-hero">' +
        '<span class="profile-avatar preview">' + preview + '</span>' +
        '<div class="profile-hero-main"><b>' + esc(cur) + '</b><span>Fairy Music · Android ' + APP_VERSION + '</span>' +
          '<button class="pill-btn ghost sm" id="profileEditName" type="button">' + icon('edit', 14) + '<span>修改昵称</span></button></div>' +
      '</div>' +
      '<div class="profile-sec-title">选择头像</div>' +
      '<div class="avatar-grid" role="radiogroup" aria-label="选择头像">' +
        '<button class="avatar-opt' + (!av ? ' active' : '') + '" type="button" data-avatar="" aria-label="默认图标"><img src="app-icon.png" alt=""></button>' +
        AVATARS.map((a) => '<button class="avatar-opt' + (av === a ? ' active' : '') + '" type="button" data-avatar="' + esc(a) + '" aria-label="头像 ' + esc(a) + '">' + esc(a) + '</button>').join('') +
      '</div>' +
      '<p class="profile-note">' + icon('info', 14) + '<span>头像与昵称只保存在本机，不会上传到云端，也不会影响一起听房间。</span></p>';
  }
  function openProfileSheet() {
    renderProfileSheet();
    showSheet('sheetProfile');
  }

  /* 关于与更新：读取 GitHub 最新 Release，与当前版本做语义化比较 */
  function renderAboutSheet() {
    const body = $('#aboutBody');
    if (!body) return;
    const rel = aboutState.release;
    let statusHtml = '';
    if (aboutState.checking) {
      statusHtml = '<div class="upd-card checking"><div class="upd-ico">' + icon('refresh', 20) + '</div><div class="upd-main"><b>正在检查更新…</b><span>正在连接 GitHub 获取最新版本</span></div></div>';
    } else if (aboutState.status === 'error') {
      statusHtml = '<div class="upd-card error"><div class="upd-ico">' + icon('wifiOff', 20) + '</div><div class="upd-main"><b>检查更新失败</b><span>' + esc(aboutState.error || '网络不可用，请稍后再试') + '</span></div>' +
        '<button class="pill-btn sm" id="aboutRetry" type="button">重试</button></div>';
    } else if (aboutState.status === 'latest') {
      statusHtml = '<div class="upd-card ok"><div class="upd-ico">' + icon('check', 20) + '</div><div class="upd-main"><b>已是最新版本</b><span>当前 v' + APP_VERSION + ' · 最新发布 ' + esc(rel.tag || '') +
        (rel.androidVersion ? ' · Android v' + esc(rel.androidVersion) : '') + '</span></div></div>';
    } else if (aboutState.status === 'available' && rel) {
      const asset = rel.asset;
      statusHtml = '<div class="upd-card new"><div class="upd-ico">' + icon('download', 20) + '</div><div class="upd-main"><b>发现新版本 Android v' + esc(rel.androidVersion || rel.tag) + '</b>' +
        '<span>' + (rel.name ? esc(rel.name) + ' · ' : '') + '最新发布 ' + esc(rel.tag) + ' · ' + (asset && asset.size ? (asset.size / 1048576).toFixed(1) + ' MB' : '前往 GitHub 查看') + '</span></div>' +
        '<div class="upd-actions">' +
          (asset && asset.url ? '<button class="pill-btn accent sm" id="aboutDownload" type="button">' + icon('download', 14) + '<span>下载 APK</span></button>' : '') +
          '<button class="pill-btn sm" id="aboutRelease" type="button">打开发布页</button>' +
        '</div>' +
        (rel.notes ? '<div class="upd-notes">' + esc(rel.notes.slice(0, 420)) + (rel.notes.length > 420 ? '…' : '') + '</div>' : '') +
      '</div>';
    } else {
      statusHtml = '<div class="upd-card idle"><div class="upd-ico">' + icon('cloud', 20) + '</div><div class="upd-main"><b>检查是否有新版本</b><span>从 GitHub Release 获取最新安装包</span></div>' +
        '<button class="pill-btn accent sm" id="aboutCheck" type="button">检查更新</button></div>';
    }
    body.innerHTML =
      '<div class="about-hero">' +
        '<img src="app-icon.png" alt="">' +
        '<div class="about-hero-main"><b>Fairy Music</b><span>Android ' + APP_VERSION + ' · 桌面端 v' + DESKTOP_VERSION + ' 模板</span></div>' +
      '</div>' +
      statusHtml +
      '<div class="about-grid">' +
        '<div><span>应用版本</span><b>v' + APP_VERSION + '</b></div>' +
        '<div><span>桌面模板</span><b>v' + DESKTOP_VERSION + '</b></div>' +
        '<div><span>当前版本号</span><b>2.18.93 (40)</b></div>' +
        '<div><span>开源仓库</span><b>janey233/Fairy-Music</b></div>' +
      '</div>' +
      '<p class="profile-note">' + icon('info', 14) + '<span>本版本新增：首页栏目自定义与播放倍速，并参考主流手机音乐软件重新打磨排版与视觉。</span></p>';
  }
  function openAboutSheet() {
    renderAboutSheet();
    showSheet('sheetAbout');
    if (aboutState.status === 'idle' && !aboutState.checking) checkAppUpdate();
  }
  function openReleaseUrl(url) {
    const u = url || RELEASE_PAGE;
    if (fairyPlatform.canCallNative()) {
      NF.call('openUrl', { url: u }).catch(() => { try { window.open(u, '_blank'); } catch (e) {} });
    } else {
      try { window.open(u, '_blank'); } catch (e) {}
    }
  }
  async function checkAppUpdate() {
    if (aboutState.checking) return;
    aboutState.checking = true;
    aboutState.status = 'checking';
    aboutState.error = '';
    renderAboutSheet();
    try {
      const data = await httpJson(RELEASE_API, { headers: { Accept: 'application/vnd.github+json' } }, 12000);
      if (!data || !data.tag_name) throw new Error('没有找到发布信息');
      const tag = String(data.tag_name).replace(/^v/i, '');
      const assets = Array.isArray(data.assets) ? data.assets : [];
      const apkVersionOf = (a) => { const m = /Android[-_ ]?v?(\d+(?:\.\d+){1,3})/i.exec((a && a.name) || ''); return m ? m[1] : ''; };
      const apkAssets = assets.filter((a) => /\.apk$/i.test(a.name || '') && a.browser_download_url);
      apkAssets.sort((a, b) => cmpVer(apkVersionOf(b), apkVersionOf(a)));
      const apk = apkAssets[0] || assets.find((a) => /android/i.test(a.name || '') && /download/i.test(a.browser_download_url || ''));
      const picked = apk && apk.browser_download_url ? { name: apk.name, size: Number(apk.size) || 0, url: apk.browser_download_url } : null;
      // 桌面端 Release 使用 v5.x 版本号，安卓包版本写在 APK 文件名里（如 FairyMusic-Android-v2.1.0.apk），
      // 因此优先从 APK 文件名提取安卓版本做比较，避免拿 5.77.0 和 2.1.0 直接比较而永远提示有新版本。
      const apkMatch = picked && /Android[-_ ]?v?(\d+(?:\.\d+){1,3})/i.exec(picked.name || '');
      const androidVersion = apkMatch ? apkMatch[1] : (Number(tag.split('.')[0]) <= 4 ? tag : '');
      aboutState.release = {
        tag: 'v' + tag,
        androidVersion,
        name: String(data.name || ''),
        notes: String(data.body || ''),
        page: String(data.html_url || RELEASE_PAGE),
        asset: picked,
      };
      aboutState.fetchedAt = Date.now();
      aboutState.status = androidVersion && cmpVer(androidVersion, APP_VERSION) > 0 ? 'available' : 'latest';
    } catch (e) {
      aboutState.status = 'error';
      aboutState.error = (e && e.message ? e.message : '网络异常') + ' · 可稍后重试或打开发布页';
    } finally {
      aboutState.checking = false;
      renderAboutSheet();
    }
  }

  /* ============================ 本地歌曲匹配歌词与封面（v2.2） ============================ */
  function loadLocalMatchCache() {
    try {
      const raw = JSON.parse(localStorage.getItem(LOCAL_MATCH_KEY) || '{}');
      if (!raw || typeof raw !== 'object') return;
      Object.keys(raw).forEach((k) => {
        const m = raw[k];
        if (m && m.id && typeof m === 'object') localMatchCache.set(k, m);
      });
    } catch (e) { /* ignore */ }
  }
  function saveLocalMatchCache() {
    try {
      const arr = Array.from(localMatchCache.entries()).sort((a, b) => (Number(b[1].at) || 0) - (Number(a[1].at) || 0)).slice(0, 300);
      const out = {};
      arr.forEach(([k, v]) => { out[k] = v; });
      localStorage.setItem(LOCAL_MATCH_KEY, JSON.stringify(out));
    } catch (e) { /* ignore */ }
  }
  function normMatchText(s) {
    return String(s == null ? '' : s).toLowerCase()
      .replace(/[\s\u3000]+/g, '')
      .replace(/[（(【\[].*?[）)】\]]/g, '')
      .replace(/[\-–—_·.,，。!！?？'"“”‘’、:：;；\\/]/g, '');
  }
  function matchSim(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 1;
    if (a.includes(b) || b.includes(a)) return 0.85;
    const grams = (s) => { const set = new Set(); for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2)); return set; };
    const ga = grams(a), gb = grams(b);
    if (!ga.size || !gb.size) return 0;
    let hit = 0;
    ga.forEach((g) => { if (gb.has(g)) hit++; });
    return (2 * hit) / (ga.size + gb.size);
  }
  function splitArtistNames(s) {
    return String(s || '').toLowerCase().split(/\s*(?:\/|、|&|,|，|;|；|\bfeat\.?\b|\bft\.?\b)\s*/i)
      .map((x) => x.trim())
      .filter((x) => x && !/^(未知歌手|unknown|various artists)$/i.test(x));
  }
  function scoreLocalMatch(track, cand) {
    if (!track || !cand || !cand.id) return -1;
    const lt = normMatchText(track.title), ct = normMatchText(cand.title);
    if (!lt || !ct || /^(未知歌曲|unknown)$/i.test(lt)) return -1;
    const sim = matchSim(lt, ct);
    if (sim < 0.5) return -1;
    let score = Math.round(sim * 70);
    const la = splitArtistNames(track.artist), ca = splitArtistNames(cand.artist);
    if (la.length && ca.length) {
      let bestArtist = 0;
      la.forEach((a) => ca.forEach((b) => { const s = matchSim(a, b); if (s > bestArtist) bestArtist = s; }));
      score += Math.round(bestArtist * 30);
    }
    const ld = Number(track.duration) || 0, cd = Number(cand.duration) || 0;
    if (ld > 0 && cd > 0) {
      const diff = Math.abs(ld - cd) / 1000;
      if (diff <= 4) score += 15;
      else if (diff <= 10) score += 7;
      else if (diff > 60) score -= 18;
    }
    return score;
  }
  function localMatchQuery(track) {
    const title = String(track.title || '').replace(/\s+/g, ' ').trim();
    const artist = String(track.artist || '').replace(/\s+/g, ' ').trim();
    const hasArtist = artist && !/^(未知歌手|unknown|various artists)$/i.test(artist);
    return (hasArtist ? (title + ' ' + artist) : title).trim();
  }
  async function searchLocalNetease(q) {
    const data = await httpJson('https://music.163.com/api/cloudsearch/pc?s=' + encodeURIComponent(q) + '&type=1&limit=8&offset=0', { timeout: 9000 });
    const raw = (data && data.result && data.result.songs) || [];
    return (Array.isArray(raw) ? raw : []).map(normalizeTrack).filter(Boolean);
  }
  function applyLocalMatchCover(track, match) {
    if (!track || !match || !match.cover) return;
    const uid = track.uid;
    const cachedNative = localCoverCache.get(uid) || '';
    const inlineLocal = track.cover && String(track.cover).startsWith('data:') ? track.cover : '';
    if (cachedNative || inlineLocal) return;
    track.cover = match.cover;
    const tr = findTrackByUid(uid);
    if (tr && tr !== track) tr.cover = match.cover;
    $$('img[data-local-cover="' + cssEsc(uid) + '"]').forEach((img) => setCoverImg(img, match.cover, false));
    const cur = currentTrack();
    if (cur && cur.uid === uid) updateNowPlayingTrack(cur);
  }
  async function matchLocalTrack(track, opts = {}) {
    if (!track || track.source !== 'local') return null;
    const uid = track.uid;
    if (!opts.force && localMatchCache.has(uid)) {
      const cached = localMatchCache.get(uid);
      applyLocalMatchCover(track, cached);
      return cached;
    }
    const q = localMatchQuery(track);
    if (!q || /^(未知歌曲|unknown)$/i.test(q)) return null;
    const token = ++localMatchSeq;
    if (opts.force) localMatchCache.delete(uid);
    let best = null;
    const consider = (cands, fallbackFrom) => {
      (cands || []).forEach((c) => {
        if (!c) return;
        const score = scoreLocalMatch(track, c);
        if (score >= 60 && (!best || score > best.score)) best = { score, track: c, from: c.source || fallbackFrom };
      });
    };
    try { consider(await searchLocalNetease(q), 'netease'); } catch (e) { /* 试试下一个来源 */ }
    if (!best) {
      try { consider(await fetchQQSearch(q), 'qq'); } catch (e) { /* 试试下一个来源 */ }
    }
    if (!best) {
      const titleOnly = String(track.title || '').trim();
      if (titleOnly && titleOnly !== q) {
        try { consider(await searchLocalNetease(titleOnly), 'netease'); } catch (e) { /* ignore */ }
      }
    }
    if (token !== localMatchSeq) return null;
    if (!best) return null;
    const c = best.track;
    const match = {
      id: String(c.id), from: best.from || c.source || 'netease',
      title: c.title || track.title, artist: c.artist || track.artist, album: c.album || '',
      cover: c.cover || '', duration: Number(c.duration) || 0,
      mid: c.mid || '', hash: c.hash || '', at: Date.now()
    };
    localMatchCache.set(uid, match);
    saveLocalMatchCache();
    applyLocalMatchCover(track, match);
    return match;
  }
  async function rematchLocalTrack(track) {
    const t = track || currentTrack();
    if (!t || t.source !== 'local') { toast('当前不是本地歌曲'); return null; }
    const uid = t.uid;
    localMatchCache.delete(uid);
    saveLocalMatchCache();
    lyricsCache.delete(uid);
    // 清除旧匹配写入的在线封面，但保留本地内嵌封面
    const nativeCover = localCoverCache.get(uid) || '';
    if (!nativeCover && t.cover && /^https?:\/\//.test(String(t.cover))) {
      t.cover = '';
      const tr = findTrackByUid(uid);
      if (tr && tr !== t) tr.cover = '';
      $$('img[data-local-cover="' + cssEsc(uid) + '"]').forEach((img) => setCoverImg(img, '', false));
      const cur = currentTrack();
      if (cur && cur.uid === uid) updateNowPlayingTrack(cur);
    }
    if (lyricsState.uid === uid) {
      lyricsState.uid = '';
      lyricsState.loaded = false;
      lyricsState.lines = [];
      lyricsState.match = null;
      renderLyrics();
    }
    toast('正在重新匹配歌词与封面…');
    const match = await matchLocalTrack(t, { force: true });
    if (!match) { toast('没有找到匹配的在线歌曲'); return null; }
    toast('已匹配：' + match.title + ' - ' + match.artist, 2200);
    if (currentTrack() && currentTrack().uid === uid) loadLyrics(t, true);
    return match;
  }

  function enqueueCover(track) {
    if (!track || track.source !== 'local') return;
    if (track.albumId == null && !track.url) return;
    const uid = track.uid;
    if (localCoverCache.has(uid)) return;
    if (coverQueued.has(uid)) return;
    coverQueued.add(uid);
    coverQueue.push({ uid, albumId: track.albumId == null ? -1 : track.albumId, url: track.url || '' });
    pumpCovers();
  }
  function pumpCovers() {
    while (coverActive < 2 && coverQueue.length) {
      const task = coverQueue.shift();
      coverActive++;
      NF.call('localCover', { albumId: task.albumId, url: task.url }).then((res) => {
        const cover = (res && res.cover) || '';
        localCoverCache.set(task.uid, cover);
        const tr = findTrackByUid(task.uid);
        const matched = localMatchCache.get(task.uid);
        const shown = cover || (tr && tr.cover && !String(tr.cover).startsWith('data:') ? tr.cover : '') || (matched && matched.cover) || '';
        if (shown) {
          if (tr) { tr.cover = shown; regTrack(tr); }
          $$('img[data-local-cover="' + cssEsc(task.uid) + '"]').forEach((img) => { setCoverImg(img, shown, false); });
          const cur = currentTrack();
          if (cur && cur.uid === task.uid) updateNowPlayingTrack(cur);
        }
      }).catch(() => { localCoverCache.set(task.uid, ''); }).finally(() => {
        coverActive--;
        pumpCovers();
      });
    }
  }
  function applyLocalCovers(root, tracks) {
    if (!root) return;
    (tracks || []).forEach((t) => {
      if (t.source !== 'local') return;
      const cached = localCoverCache.get(t.uid) || (t.cover && (t.cover.startsWith('data:') || /^https?:\/\//.test(t.cover)) ? t.cover : '');
      if (cached) {
        $$('img[data-local-cover="' + cssEsc(t.uid) + '"]', root).forEach((img) => { setCoverImg(img, cached, false); });
      } else {
        enqueueCover(t);
      }
    });
  }

  async function scanLocal(opts = {}) {
    if (localScanning) return;
    let granted = !!(NF.sync('hasAudioPermission') || {}).granted;
    if (!granted) {
      try { granted = !!((await NF.call('requestAudioPermission', {})).granted); } catch (e) { granted = false; }
    }
    if (!granted) {
      localScanned = true;
      if (!opts.silent) toast('需要音频权限才能扫描本地音乐');
      renderMine();
      return;
    }
    localScanning = true;
    renderMine();
    if (openSheetId === 'sheetList' && listSheetState && listSheetState.type === 'local') renderListSheet();
    try {
      const res = await NF.call('scanLocal', {});
      const raw = (res && res.songs) || [];
      localTracks = reg(raw.map((s) => normalizeTrack(Object.assign({}, s, { source: 'local', cover: '' }))).filter(Boolean));
      // 把上次匹配到的在线封面先填上，本地内嵌封面稍后加载完成会覆盖它
      localTracks.forEach((t) => {
        const m = localMatchCache.get(t.uid);
        if (m && m.cover) t.cover = m.cover;
      });
      localScanned = true;
      if (!opts.silent) toast('已找到 ' + localTracks.length + ' 首本地歌曲');
      renderMine();
      if (openSheetId === 'sheetList' && listSheetState && listSheetState.type === 'local') renderListSheet();
      if (opts.thenOpen && localTracks.length) openListSheet('local');
    } catch (e) {
      localScanned = true;
      if (!opts.silent) toast('扫描本地音乐失败，请重试');
    } finally {
      localScanning = false;
      renderMine();
      if (openSheetId === 'sheetList' && listSheetState && listSheetState.type === 'local') renderListSheet();
    }
  }

  function promptNewPlaylist() {
    openDialog({ title: '新建歌单', message: '', value: '', placeholder: '输入歌单名称（最多 20 字）', confirmText: '创建', validate: (v) => (v.length > 20 ? '歌单名称最多 20 个字' : '') }).then((name) => {
      if (!name) return;
      const p = { id: genId(), name: name, tracks: [] };
      state.playlists.push(p);
      saveState();
      renderMine();
      toast('已创建歌单「' + name + '」');
    });
  }
  function addToPlaylist(pl, track) {
    if (!pl || !track) return false;
    if (pl.tracks.some((t) => t.uid === track.uid)) { toast('已经在「' + pl.name + '」里面了'); return false; }
    const copy = cleanTrack(track);
    copy.uid = track.uid;
    pl.tracks.unshift(copy);
    regTrack(copy);
    saveState();
    renderMine();
    toast('已加入「' + pl.name + '」');
    return true;
  }
  function toggleLike(track) {
    if (!track) return false;
    const i = state.liked.findIndex((t) => t.uid === track.uid);
    let liked;
    if (i >= 0) { state.liked.splice(i, 1); liked = false; }
    else {
      const copy = cleanTrack(track);
      copy.uid = track.uid;
      state.liked.unshift(copy);
      liked = true;
      vibrate(8);
    }
    saveState();
    syncLikeUI(track.uid, liked);
    renderMine();
    if (openSheetId === 'sheetList' && listSheetState && listSheetState.type === 'liked') renderListSheet();
    return liked;
  }
  function syncLikeUI(uid, liked) {
    $$('[data-fav="' + cssEsc(uid) + '"]').forEach((btn) => {
      btn.classList.toggle('liked', liked);
      btn.innerHTML = icon(liked ? 'heartFill' : 'heart', 19);
      btn.classList.remove('pop');
      if (liked) { void btn.offsetWidth; btn.classList.add('pop'); }
    });
    const cur = currentTrack();
    if (cur && cur.uid === uid) {
      const npFav = $('#npFav');
      npFav.classList.toggle('liked', liked);
      setIcon(npFav, liked ? 'heartFill' : 'heart', 20);
      npFav.classList.remove('pop');
      if (liked) { void npFav.offsetWidth; npFav.classList.add('pop'); }
      const tbFav = $('#tbFav');
      if (tbFav) {
        tbFav.classList.toggle('liked', liked);
        setIcon(tbFav, liked ? 'heartFill' : 'heart', 19);
        tbFav.classList.remove('pop');
        if (liked) { void tbFav.offsetWidth; tbFav.classList.add('pop'); }
      }
    }
  }

  /* ============================ 列表弹层 ============================ */
  function filterSortLocalTracks(list, query, sort) {
    return SharedLibrary.filterSortMobileTracks(list, query, sort);
  }
  function getListSheetTracks() {
    if (!listSheetState) return [];
    const { type, id } = listSheetState;
    if (type === 'liked') return state.liked;
    if (type === 'recent') return state.recent;
    if (type === 'local') return getLocalSheetTracks();
    if (type === 'queue') return player.queue;
    if (type === 'pl') { const p = state.playlists.find((x) => x.id === id); return p ? p.tracks : []; }
    if (type === 'album') return albumState.tracks || [];
    if (type === 'artist') return artistDetail.songs || [];
    if (type === 'playlist') return playlistDetail.songs || [];
    return [];
  }
  function getLocalSheetTracks() {
    return filterSortLocalTracks(localTracks, listSheetState ? listSheetState.query : '', listSheetState ? listSheetState.sort : 'default');
  }
  function openListSheet(type, id) {
    listSheetState = { type, id: id || null, query: '', sort: 'default' };
    renderListSheet();
    showSheet('sheetList');
  }
  function openQueueSheet() {
    toggleVolumePop(false);
    openListSheet('queue');
  }
  function renderListSheet(opts = {}) {
    if (!listSheetState) return;
    const { type, id } = listSheetState;
    const keepExtra = !!opts.keepExtra;
    let tracks = [];
    let title = '';
    let sub = '';
    let actionText = '';
    let extraHtml = '';
    let removeMode = false;
    let emptyText = '这里还没有歌曲';
    if (type === 'liked') {
      tracks = state.liked;
      title = '我喜欢的音乐';
      sub = tracks.length ? tracks.length + ' 首 · 收藏的歌都在这里' : '还没有收藏歌曲';
      actionText = tracks.length ? '播放全部' : '';
      emptyText = '还没有收藏歌曲\n在播放页点一下爱心，就能把喜欢的歌收进来。';
    } else if (type === 'recent') {
      tracks = state.recent;
      title = '最近播放';
      sub = tracks.length ? tracks.length + ' 首 · 最近的听歌足迹' : '还没有播放记录';
      actionText = tracks.length ? '播放全部' : '';
      removeMode = true;
      emptyText = '还没有播放记录\n去首页听一首歌，这里会自动记录。';
    } else if (type === 'local') {
      const allLocal = localTracks;
      const lq = String(listSheetState.query || '');
      const lsort = listSheetState.sort || 'default';
      tracks = filterSortLocalTracks(allLocal, lq, lsort);
      title = '本地音乐';
      if (localScanning) sub = '正在扫描…';
      else if (lq.trim()) sub = tracks.length ? '找到 ' + tracks.length + ' / ' + allLocal.length + ' 首 · 本地音乐' : '没有找到匹配的本地歌曲（共 ' + allLocal.length + ' 首）';
      else sub = allLocal.length ? allLocal.length + ' 首 · 来自手机存储' : '还没有扫描到本地歌曲';
      actionText = tracks.length ? '播放全部' : '';
      extraHtml = '<div class="local-tools">' +
        '<div class="list-search"><span class="list-search-ico">' + icon('search', 16) + '</span>' +
        '<input id="localSearchInput" type="search" inputmode="search" enterkeyhint="search" autocomplete="off" placeholder="搜索本地歌曲 / 歌手 / 专辑" value="' + esc(lq) + '" aria-label="搜索本地歌曲"></div>' +
        '<div class="seg local-sort" id="localSortSeg" role="tablist" aria-label="本地音乐排序">' +
        LOCAL_SORTS.map((s) => '<button type="button" data-local-sort="' + s.id + '" class="' + (lsort === s.id ? 'active' : '') + '">' + s.name + '</button>').join('') +
        '</div></div>' +
        '<div class="sheet-extra-btns"><button class="pill-btn" data-rescan="1">' + icon('refresh', 14) + ' 重新扫描</button></div>';
      emptyText = lq.trim() ? '没有找到匹配的本地歌曲\n换个关键词，或清空搜索后再看看。' : '没有找到本地音乐\n把 MP3 / FLAC / AAC / M4A 等音频放进手机存储后再扫描。';
    } else if (type === 'queue') {
      tracks = player.queue;
      title = '播放队列';
      sub = tracks.length ? tracks.length + ' 首 · ' + MODE_NAMES[player.mode] : '播放队列是空的';
      removeMode = true;
      extraHtml = '<div class="sheet-extra-btns"><button class="pill-btn" data-queue-mode="1">' + icon(MODE_ICONS[player.mode], 14) + ' ' + MODE_NAMES[player.mode] + '</button><button class="pill-btn" data-queue-clear="1">清空队列</button></div>';
      emptyText = '播放队列是空的\n去首页或搜索页挑一首歌开始播放。';
    } else if (type === 'pl') {
      const p = state.playlists.find((x) => x.id === id);
      if (!p) { hideSheet(); return; }
      tracks = p.tracks;
      title = p.name;
      sub = tracks.length ? tracks.length + ' 首 · 自建歌单' : '空歌单';
      actionText = tracks.length ? '播放全部' : '';
      removeMode = true;
      const g = gradientFor(p.name);
      extraHtml = '<div class="pl-sheet-hero"><div class="pl-sheet-art" style="--c1:' + g[0] + ';--c2:' + g[1] + '"><span class="pl-letter">' + esc(firstChar(p.name)) + '</span></div>' +
        '<div class="pl-sheet-desc">' + (tracks.length ? '自建歌单 · 点击任意歌曲即可播放' : '空歌单 · 播放歌曲时点「加入歌单」收藏到这里。') + '</div></div>' +
        '<div class="sheet-extra-btns"><button class="pill-btn" data-pl-rename="' + esc(p.id) + '">' + icon('edit', 14) + ' 重命名</button><button class="pill-btn" data-pl-delete="' + esc(p.id) + '">' + icon('trash', 14) + ' 删除歌单</button></div>';
      emptyText = '这个歌单还是空的\n播放歌曲时点「加入歌单」就可以放进来。';
    } else if (type === 'album') {
      tracks = albumState.tracks || [];
      title = albumState.name || '专辑';
      sub = albumState.loading ? '正在加载专辑…' : (albumState.error ? albumState.error : (tracks.length + ' 首 · ' + (albumState.artist || '未知歌手') + (albumState.year ? ' · ' + albumState.year : '')));
      actionText = tracks.length ? '播放全部' : '';
      const heroArt = albumState.cover ? '<img src="' + esc(albumState.cover) + '" alt="" onerror="this.onerror=null;this.dataset.fallback=1;this.classList.add(&quot;is-fallback&quot;);this.src=window.__PH">' : icon('disc', 30);
      extraHtml = '<div class="pl-sheet-hero album-hero"><div class="album-hero-art">' + heroArt + '</div>' +
        '<div class="pl-sheet-desc"><b>' + esc(albumState.name || '专辑') + '</b><span>' + esc(albumState.artist || '未知歌手') + '</span>' +
        (albumState.year || albumState.company ? '<span class="muted">' + esc([albumState.year, albumState.company].filter(Boolean).join(' · ')) + '</span>' : '') + '</div></div>';
      emptyText = '这张专辑里暂时没有可播放的歌曲。';
    } else if (type === 'artist') {
      const d = artistDetail;
      const info = d.info || {};
      tracks = d.songs || [];
      title = info.name || '歌手';
      const metaBits = [info.alias, info.songCount ? info.songCount + ' 首歌曲' : '', info.albumCount ? info.albumCount + ' 张专辑' : ''].filter(Boolean);
      sub = d.loading ? '正在加载歌手歌曲…' : (d.error ? d.error : (metaBits.join(' · ') || '歌手详情'));
      actionText = tracks.length ? '播放全部' : '';
      const sortNow = listSheetState.sort === 'new' ? 'new' : 'hot';
      const heroArt = info.cover ? '<img src="' + esc(info.cover) + '" alt="" onerror="this.onerror=null;this.dataset.fallback=1;this.classList.add(&quot;is-fallback&quot;);this.src=window.__PH">' : icon('user', 34);
      let desc = String(info.desc || '').replace(/\s+/g, ' ').trim();
      if (desc.length > 90) desc = desc.slice(0, 90) + '…';
      extraHtml = '<div class="pl-sheet-hero artist-hero"><div class="artist-hero-art">' + heroArt + '</div>' +
        '<div class="pl-sheet-desc"><b>' + esc(info.name || '歌手') + '</b>' +
        (info.alias ? '<span>' + esc(info.alias) + '</span>' : '') +
        '<span class="muted">' + esc([info.songCount ? info.songCount + ' 首歌曲' : '', sourceName(d.platform) + '公开曲库'].filter(Boolean).join(' · ')) + '</span>' +
        (desc ? '<p class="detail-desc">' + esc(desc) + '</p>' : '') + '</div></div>' +
        '<div class="detail-toolbar"><div class="seg detail-tabs" id="artistSortTabs">' +
        '<button type="button" data-artist-sort="hot" class="' + (sortNow === 'hot' ? 'active' : '') + '">热门歌曲</button>' +
        '<button type="button" data-artist-sort="new" class="' + (sortNow === 'new' ? 'active' : '') + '">最新发行</button></div>' +
        '<span class="detail-count">' + (d.loading ? '加载中…' : (tracks.length ? tracks.length + ' 首' : '')) + '</span></div>';
      emptyText = '这位歌手暂时没有可播放的歌曲。';
    } else if (type === 'playlist') {
      const d = playlistDetail;
      const info = d.info || {};
      tracks = d.songs || [];
      title = info.name || '公开歌单';
      const metaBits = [info.creator || '公开歌单', info.songCount ? info.songCount + ' 首' : '', info.playCount ? fmtPlayCount(info.playCount) + ' 播放' : ''].filter(Boolean);
      sub = d.loading ? '正在加载歌单…' : (d.error ? d.error : metaBits.join(' · '));
      actionText = tracks.length ? '播放全部' : '';
      const heroArt = info.cover ? '<img src="' + esc(info.cover) + '" alt="" onerror="this.onerror=null;this.dataset.fallback=1;this.classList.add(&quot;is-fallback&quot;);this.src=window.__PH">' : icon('list', 34);
      let desc = String(info.description || '').replace(/\s+/g, ' ').trim();
      if (desc.length > 100) desc = desc.slice(0, 100) + '…';
      extraHtml = '<div class="pl-sheet-hero playlist-hero"><div class="playlist-hero-art">' + heroArt + '</div>' +
        '<div class="pl-sheet-desc"><b>' + esc(info.name || '公开歌单') + '</b>' +
        '<span>' + esc(info.creator || '公开歌单') + '</span>' +
        '<span class="muted">' + esc([info.songCount ? info.songCount + ' 首歌曲' : '', info.playCount ? fmtPlayCount(info.playCount) + ' 播放' : '', sourceName(d.platform) + '公开曲库'].filter(Boolean).join(' · ')) + '</span>' +
        (desc ? '<p class="detail-desc">' + esc(desc) + '</p>' : '') + '</div></div>';
      emptyText = '这个歌单暂时没有可播放的歌曲。';
    }
    const titleEl = $('#listSheetTitle');
    if (titleEl) titleEl.textContent = title;
    const subEl = $('#listSheetSub');
    if (subEl) subEl.textContent = sub;
    const actionBtn = $('#listSheetAction');
    if (actionBtn) { actionBtn.textContent = actionText; actionBtn.classList.toggle('hidden', !actionText); }
    const moreBtn = $('#listSheetMore');
    if (moreBtn) moreBtn.hidden = true;
    const extra = $('#listSheetExtra');
    if (extra) {
      if (!keepExtra) {
        extra.innerHTML = extraHtml;
        const localInp = $('#localSearchInput');
        if (localInp) {
          localInp.addEventListener('input', () => {
            if (!listSheetState || listSheetState.type !== 'local') return;
            listSheetState.query = localInp.value;
            renderListSheet({ keepExtra: true });
          });
        }
      } else if (type === 'local') {
        $$('#listSheetExtra [data-local-sort]').forEach((b) => b.classList.toggle('active', b.dataset.localSort === (listSheetState.sort || 'default')));
      }
    }
    const body = $('#listSheetBody');
    if (!body) return;
    const detailLoading = (type === 'album' && albumState.loading) || (type === 'artist' && artistDetail.loading) || (type === 'playlist' && playlistDetail.loading);
    const detailError = (type === 'album' && albumState.error) || (type === 'artist' && artistDetail.error) || (type === 'playlist' && playlistDetail.error);
    reg(tracks);
    if (detailLoading) {
      let sk = '';
      for (let i = 0; i < 6; i++) sk += '<div class="song-row" style="pointer-events:none"><div class="sk sk-cover-sm"></div><div class="row-main"><div class="sk" style="height:12px;width:58%"></div><div class="sk" style="height:10px;width:38%;margin-top:2px"></div></div></div>';
      body.innerHTML = sk;
    } else if (detailError) {
      const label = type === 'album' ? '专辑' : (type === 'artist' ? '歌手歌曲' : '歌单');
      body.innerHTML = '<div class="sheet-empty">' + icon('wifiOff', 30) + '<div>' + label + '加载失败，请检查网络后重试。</div><button class="retry-btn" data-detail-retry="1">重试</button></div>';
    } else if (!tracks.length) {
      body.innerHTML = '<div class="sheet-empty">' + icon(type === 'queue' ? 'list' : 'music', 30) + '<div>' + emptyText.replace(/\n/g, '<br>') + '</div></div>';
    } else {
      body.innerHTML = tracks.map((t) => songRowHtml(t, { remove: removeMode })).join('');
      applyLocalCovers(body, tracks);
    }
  }
  function handleListRemove(uid) {
    if (!listSheetState) return;
    const { type, id } = listSheetState;
    if (type === 'pl') {
      const p = state.playlists.find((x) => x.id === id);
      if (!p) return;
      p.tracks = p.tracks.filter((t) => t.uid !== uid);
      saveState(); renderMine(); renderListSheet(); toast('已从歌单移除');
    } else if (type === 'recent') {
      state.recent = state.recent.filter((t) => t.uid !== uid);
      saveState(); renderRecent(); renderMine(); renderListSheet(); toast('已从最近播放移除');
    } else if (type === 'queue') {
      queueRemoveUid(uid);
    }
  }

  /* ============================ 加入歌单 / 歌曲操作 ============================ */
  function renderPickSheet() {
    const cur = pickTarget || currentTrack();
    const sub = $('#pickSub');
    if (sub) sub.textContent = cur ? '把《' + cur.title + '》加入…' : '先选择一首歌曲';
    const box = $('#pickBody');
    if (!box) return;
    if (!cur) {
      box.innerHTML = '<div class="sheet-empty">' + icon('music', 30) + '<div>正在播放或选择一首歌之后，<br>就能把它收藏到歌单里。</div></div>';
      return;
    }
    let html = '<button class="pick-row" data-pick="liked"><span class="pick-art" style="--c1:#ff6b7f;--c2:#ff9a5c">' + icon('heartFill', 20) + '</span><span class="pick-main"><b>我喜欢的音乐</b><span>' + state.liked.length + ' 首</span></span>' + (isLiked(cur.uid) ? '<span class="pick-check">' + icon('check', 18) + '</span>' : '') + '</button>';
    state.playlists.forEach((p) => {
      const g = gradientFor(p.name);
      const has = p.tracks.some((t) => t.uid === cur.uid);
      html += '<button class="pick-row" data-pick="' + esc(p.id) + '"><span class="pick-art" style="--c1:' + g[0] + ';--c2:' + g[1] + '"><span class="pl-letter">' + esc(firstChar(p.name)) + '</span></span><span class="pick-main"><b>' + esc(p.name) + '</b><span>' + p.tracks.length + ' 首' + (has ? ' · 已加入' : '') + '</span></span>' + (has ? '<span class="pick-check">' + icon('check', 18) + '</span>' : '') + '</button>';
    });
    html += '<button class="pick-row" data-pick="__new"><span class="pick-art" style="--c1:var(--surface3);--c2:var(--surface2);color:var(--text2)">' + icon('plus', 20) + '</span><span class="pick-main"><b>新建歌单</b><span>创建后直接加入</span></span></button>';
    box.innerHTML = html;
  }
  function openPickSheet(track) {
    toggleVolumePop(false);
    const t = (track && track.uid) ? track : currentTrack();
    if (t) regTrack(t);
    pickTarget = t || null;
    renderPickSheet();
    showSheet('sheetPick');
  }
  function coverOfTrack(t) {
    if (!t) return '';
    if (t.source === 'local') return localCoverCache.get(t.uid) || (t.cover && !String(t.cover).startsWith('data:') ? t.cover : '') || t.cover || '';
    return t.cover || '';
  }
  function renderTrackActions(track) {
    const t = track || trackActionsTrack;
    if (!t) return;
    trackActionsTrack = t;
    regTrack(t);
    const sub = $('#trackActionsSub');
    if (sub) sub.textContent = '《' + t.title + '》 · ' + t.artist;
    const box = $('#trackActionsBody');
    if (!box) return;
    const cover = coverOfTrack(t);
    const liked = isLiked(t.uid);
    const local = t.source === 'local';
    let html = '<div class="ta-head">' +
      '<span class="ta-art"><img src="' + esc(cover || PLACEHOLDER) + '" class="' + (cover ? '' : 'is-fallback') + '" alt="" onerror="this.onerror=null;this.dataset.fallback=\'1\';this.classList.add(\'is-fallback\');this.src=window.__PH"></span>' +
      '<span class="ta-meta"><b>' + esc(t.title) + '</b><span>' + esc(t.artist) + (t.album && t.album !== '未知专辑' ? ' · ' + esc(t.album) : '') + '</span></span></div>' +
      '<div class="ta-actions">' +
      '<button class="menu-row" data-ta="next"><span class="menu-ico">' + icon('next', 19) + '</span><span class="menu-main"><b>下一首播放</b><small>插入到当前歌曲之后</small></span></button>' +
      '<button class="menu-row" data-ta="end"><span class="menu-ico">' + icon('plus', 19) + '</span><span class="menu-main"><b>加入播放队列</b><small>' + (player.queue.length ? '放到队列末尾' : '当前没有队列，加入后开始播放') + '</small></span></button>' +
      '<button class="menu-row" data-ta="pick"><span class="menu-ico">' + icon('plusCircle', 19) + '</span><span class="menu-main"><b>加入歌单</b><small>收藏到「我喜欢的音乐」或自建歌单</small></span></button>' +
      '<button class="menu-row" data-ta="like"><span class="menu-ico">' + icon(liked ? 'heartFill' : 'heart', 19) + '</span><span class="menu-main"><b>' + (liked ? '取消喜欢' : '喜欢这首歌') + '</b><small>' + (liked ? '从「我喜欢的音乐」中移除' : '添加到「我喜欢的音乐」') + '</small></span></button>';
    if (local) html += '<button class="menu-row" data-ta="rematch"><span class="menu-ico">' + icon('refresh', 19) + '</span><span class="menu-main"><b>重新匹配歌词与封面</b><small>按歌名与歌手在网易云 / QQ 音乐重新查找</small></span></button>';
    html += '<button class="menu-row" data-ta="share"><span class="menu-ico">' + icon('share', 19) + '</span><span class="menu-main"><b>分享歌曲</b><small>调用系统分享发送给好友</small></span></button>' +
      '<button class="menu-row" data-ta="info"><span class="menu-ico">' + icon('info', 19) + '</span><span class="menu-main"><b>歌曲信息</b><small>查看来源、音质与专辑信息</small></span></button>' +
      '</div>';
    box.innerHTML = html;
  }
  function openTrackActions(track) {
    if (!track) return;
    toggleVolumePop(false);
    trackActionsTrack = track;
    regTrack(track);
    renderTrackActions(track);
    showSheet('sheetTrackActions');
  }
  function closeTrackActions() {
    if (openSheetId === 'sheetTrackActions') hideSheet();
  }

  async function requestWidgetPin() {
    try {
      const r = await NF.call('requestPinWidget', {});
      if (r && r.ok) toast('已请求添加桌面小组件，请在桌面上确认', 2400);
      else toast('当前桌面不支持一键添加，请长按桌面空白处 → 小组件 → Fairy Music', 3400);
    } catch (e) {
      toast('请在桌面上长按空白处 → 小组件 → Fairy Music 添加', 3400);
    }
  }

  /* ============================ 设置 ============================ */
  function pushRecentAccent(hex) {
    hex = normalizeHex(hex);
    if (!hex) return;
    const cur = Array.isArray(state.settings.accentRecent) ? state.settings.accentRecent.map(normalizeHex).filter(Boolean) : [];
    state.settings.accentRecent = Array.from(new Set([hex].concat(cur).filter(Boolean))).slice(0, 6);
  }
  function applyCustomAccent(hex, saveRecent) {
    hex = normalizeHex(hex);
    if (!hex) return;
    state.settings.accent = 'custom';
    state.settings.accentCustom = hex;
    if (saveRecent) pushRecentAccent(hex);
    saveState();
    applyTheme();
    syncSettingsUI();
    vibrate(6);
  }
  function setSettingsNavActive(key) {
    const nav = $('#setNav');
    if (!nav) return;
    $$('button[data-setsec]', nav).forEach((b) => {
      const on = b.dataset.setsec === key;
      b.classList.toggle('active', on);
      b.setAttribute('aria-current', on ? 'true' : 'false');
    });
  }
  function scrollSettingsTo(key, smooth = true) {
    const body = $('#settingsBody');
    const sec = document.getElementById('setSec' + String(key || '').charAt(0).toUpperCase() + String(key || '').slice(1));
    if (!body || !sec) return;
    setSettingsNavActive(key);
    const delta = sec.getBoundingClientRect().top - body.getBoundingClientRect().top;
    body.scrollTo({ top: Math.max(0, body.scrollTop + delta - 2), behavior: smooth ? 'smooth' : 'auto' });
  }
  function updateSettingsNavSpy() {
    const body = $('#settingsBody');
    if (!body || !body.offsetParent) return;
    const secs = $$('.set-sec', body);
    if (!secs.length) return;
    const bodyTop = body.getBoundingClientRect().top;
    let cur = secs[0].dataset.sec || 'look';
    secs.forEach((sec) => { if (sec.getBoundingClientRect().top - bodyTop <= 42) cur = sec.dataset.sec || cur; });
    if (body.scrollTop + body.clientHeight >= body.scrollHeight - 4) cur = secs[secs.length - 1].dataset.sec || cur;
    setSettingsNavActive(cur);
  }
  function openSettings() {
    syncSettingsUI();
    refreshAudioRoute(true);
    showSheet('sheetSettings');
    const body = $('#settingsBody');
    if (body) {
      body.scrollTop = 0;
      requestAnimationFrame(() => { body.scrollTop = 0; setSettingsNavActive('look'); updateSettingsNavSpy(); });
    } else {
      setSettingsNavActive('look');
    }
  }
  function lyricOffsetLabel(v) {
    const n = Number(v) || 0;
    return (n > 0 ? '+' : '') + n.toFixed(1) + 's';
  }
  function syncSettingsUI() {
    const s = state.settings;
    $$('#setTheme button').forEach((b) => b.classList.toggle('active', b.dataset.v === s.theme));
    $$('#setMode button').forEach((b) => b.classList.toggle('active', b.dataset.v === s.mode));
    $$('#setCoverShape button').forEach((b) => b.classList.toggle('active', b.dataset.v === s.coverShape));
    if (!QUALITY_PLATFORMS.some((p) => p.id === qualityPanelPlatform)) qualityPanelPlatform = 'netease';
    $$('#setQualityPlatform button').forEach((b) => b.classList.toggle('active', b.dataset.plat === qualityPanelPlatform));
    const onlineQ = qualityIdFor(qualityPanelPlatform, 'online');
    const downloadQ = qualityIdFor(qualityPanelPlatform, 'download');
    $$('#setOnlineQuality button').forEach((b) => b.classList.toggle('active', b.dataset.v === onlineQ));
    $$('#setDownloadQuality button').forEach((b) => b.classList.toggle('active', b.dataset.v === downloadQ));
    const qh = $('#qualityHint');
    if (qh) {
      const pn = (QUALITY_PLATFORMS.find((p) => p.id === qualityPanelPlatform) || QUALITY_PLATFORMS[0]).name;
      qh.textContent = pn + ' · 在线 ' + QUALITY[onlineQ].short + ' · 下载 ' + QUALITY[downloadQ].short;
    }
    const ac = $('#setAccent');
    if (ac) {
      const customHex = normalizeHex(s.accentCustom) || '#ff4d6d';
      const sp = state.systemPalette;
      const sysOk = !!(sp && sp.supported);
      const sysHex = sysOk ? (normalizeHex(resolvedMode() === 'light' ? sp.light : sp.dark) || '#8a94a6') : '#8a94a6';
      ac.innerHTML = '<button class="swatch swatch-system ' + (s.accent === 'system' ? 'active' : '') + (sysOk ? '' : ' off') + '" data-accent="system" style="--c:' + sysHex + '" aria-label="' + (sysOk ? '跟随系统壁纸取色' : '系统取色（需要 Android 12 及以上）') + '" title="' + (sysOk ? '跟随系统壁纸取色' : '系统取色（需要 Android 12 及以上）') + '"></button>' +
        ACCENTS.map((a) => '<button class="swatch ' + (a.id === s.accent ? 'active' : '') + '" data-accent="' + a.id + '" style="--c:' + a.hex + '" aria-label="' + a.name + '"></button>').join('') +
        '<button class="swatch swatch-custom ' + (s.accent === 'custom' ? 'active' : '') + '" data-accent="custom" style="--c:' + customHex + '" aria-label="自定义主色" title="自定义主色"></button>';
    }
    const acid = $('#setAccentColor'); if (acid && normalizeHex(s.accentCustom)) acid.value = normalizeHex(s.accentCustom);
    const acd = $('#accentCustomDot'); if (acd) acd.style.background = normalizeHex(s.accentCustom) || '#ff4d6d';
    const acb = $('#accentCustomBtn'); if (acb) acb.classList.toggle('active', s.accent === 'custom');
    const acr = $('#accentRecent');
    if (acr) {
      const curHex = normalizeHex(s.accentCustom) || '';
      const rec = Array.isArray(s.accentRecent) ? s.accentRecent.map(normalizeHex).filter(Boolean).slice(0, 6) : [];
      acr.innerHTML = rec.map((hex) => '<button type="button" class="recent-swatch' + (s.accent === 'custom' && hex === curHex ? ' active' : '') + '" data-recent-color="' + hex + '" style="--c:' + hex + '" aria-label="最近使用颜色 ' + hex + '"></button>').join('');
    }
    const ls = $('#setLyricSize'); if (ls) ls.value = String(s.lyricSize);
    const lh = $('#lyricSizeHint'); if (lh) lh.textContent = Math.round((Number(s.lyricSize) || 1) * 100) + '%';
    const lo = $('#setLyricOffset'); if (lo) lo.value = String(Number(s.lyricOffset) || 0);
    const loh = $('#lyricOffsetHint'); if (loh) loh.textContent = lyricOffsetLabel(s.lyricOffset);
    const tr = $('#setTrans'); if (tr) { tr.classList.toggle('on', !!s.showTrans); tr.setAttribute('aria-checked', s.showTrans ? 'true' : 'false'); }
    [['setGlow', 'glowCover'], ['setBreath', 'lyricBreath'], ['setSpectrum', 'showSpectrum'], ['setWifiOnly', 'wifiOnlyDownload'], ['setMobileTip', 'mobileDataTip'], ['setTouchGestures', 'touchGestures'], ['setHaptic', 'hapticFeedback'], ['setReduceMotion', 'reduceMotion']].forEach(([id, key]) => {
      const el = document.getElementById(id);
      if (el) { el.classList.toggle('on', !!s[key]); el.setAttribute('aria-checked', s[key] ? 'true' : 'false'); }
    });
    updateFxSubtitles();
    updateSleepSubtitles();
    updateTogetherSubtitles();
    updateAccountEntryUI();
  }

  /* ============================ 音效均衡器（v1.1 原生桥） ============================ */
  const FX_FALLBACK_FREQS = [60, 230, 910, 3600, 14000];
  const FX_NAMES = { pop: '流行', rock: '摇滚', classical: '古典', jazz: '爵士', vocal: '人声', bass: '重低音', treble: '高音', flat: '原声', custom: '自定义' };
  function clampFx(v) { return clamp(Math.round(Number(v) || 0), -100, 100); }
  function fxFreqLabel(hz) {
    hz = Number(hz) || 0;
    if (hz >= 1000) { const k = hz / 1000; return (Math.abs(k - Math.round(k)) < 0.05 ? String(Math.round(k)) : k.toFixed(1)) + 'kHz'; }
    return Math.round(hz) + 'Hz';
  }
  function fxPresetName(id) {
    id = String(id || 'custom');
    const p = (fxState.presets || []).find((x) => x.id === id);
    return p ? p.name : (FX_NAMES[id] || '自定义');
  }
  function fitFxLevels(src, n) {
    const out = [];
    for (let i = 0; i < n; i++) {
      if (!src.length) { out.push(0); continue; }
      if (src.length === n) { out.push(clampFx(src[i])); continue; }
      const f = FX_FALLBACK_FREQS[i] != null ? FX_FALLBACK_FREQS[i] : 70 * Math.pow(250, n > 1 ? i / (n - 1) : 0);
      const t0 = Math.log(60), t1 = Math.log(14000);
      let pos = (Math.log(f) - t0) / (t1 - t0) * (src.length - 1);
      pos = clamp(pos, 0, src.length - 1);
      const i0 = Math.floor(pos), i1 = Math.min(src.length - 1, i0 + 1), t = pos - i0;
      out.push(clampFx(Number(src[i0]) + (Number(src[i1]) - Number(src[i0])) * t));
    }
    return out;
  }
  function fxStatusText() {
    if (!fxState.available) return '当前机型不支持';
    if (!fxState.enabled) return '未开启';
    return '已开启 · ' + fxPresetName(fxState.preset);
  }
  function updateFxSubtitles() {
    const a = $('#setFxSub'); if (a) a.textContent = fxStatusText();
    const b = $('#moreFxSub'); if (b) b.textContent = fxStatusText();
  }
  function syncFxFromNative(res) {
    if (!res || typeof res !== 'object') return;
    const bc = clamp(Math.round(Number(res.bandCount) || 5), 1, 10);
    fxState.available = res.available !== false;
    fxState.enabled = !!res.enabled;
    fxState.bandCount = bc;
    fxState.freqs = (Array.isArray(res.freqs) && res.freqs.length ? res.freqs : FX_FALLBACK_FREQS).map((v) => Number(v) || 0).slice(0, bc);
    fxState.levels = fitFxLevels(Array.isArray(res.levels) ? res.levels : [], bc);
    fxState.bass = clamp(Math.round(Number(res.bass) || 0), 0, 100);
    fxState.virtual = clamp(Math.round(Number(res.virtual) || 0), 0, 100);
    fxState.loud = clamp(Math.round(Number(res.loud) || 0), 0, 100);
    fxState.preset = String(res.preset || 'custom');
    fxState.presets = Array.isArray(res.presets) ? res.presets.filter((p) => p && p.id && Array.isArray(p.levels)).map((p) => ({ id: String(p.id), name: String(p.name || FX_NAMES[p.id] || p.id), levels: p.levels.slice() })) : [];
    fxLoaded = true;
    updateFxSubtitles();
  }
  async function refreshFxState() {
    if (!fairyPlatform.hasNativeBridge()) { fxState.available = false; fxLoaded = true; updateFxSubtitles(); return; }
    try {
      const res = await NF.call('audioFx', { action: 'get' });
      syncFxFromNative(res);
    } catch (e) {
      fxState.available = false;
      fxLoaded = true;
      updateFxSubtitles();
    }
  }
  function fxPayload() {
    return { enabled: fxState.enabled, preset: fxState.preset, bandCount: fxState.bandCount, levels: fxState.levels.slice(), bass: fxState.bass, virtual: fxState.virtual, loud: fxState.loud };
  }
  function scheduleFxApply() {
    clearTimeout(fxApplyTimer);
    fxApplyTimer = setTimeout(() => { applyFxNow(); }, 110);
  }
  async function applyFxNow() {
    clearTimeout(fxApplyTimer); fxApplyTimer = null;
    const seq = ++fxApplySeq;
    const sentLevels = fxState.levels.slice();
    const sentPreset = fxState.preset;
    try {
      const res = await NF.call('audioFx', { action: 'set', config: fxPayload() });
      if (!res || typeof res !== 'object' || seq !== fxApplySeq || fxDragging) return;
      syncFxFromNative(res);
      fxState.levels = sentLevels.slice(0, fxState.bandCount);
      while (fxState.levels.length < fxState.bandCount) fxState.levels.push(0);
      fxState.preset = sentPreset;
      updateFxSubtitles();
    } catch (e) {}
  }
  function fxUpdateBandDom(track, lv) {
    if (!track) return;
    const pct = (lv + 100) / 2;
    const bandEl = track.closest('.fx-band');
    const valEl = bandEl && bandEl.querySelector('.fx-val');
    if (valEl) valEl.textContent = (lv > 0 ? '+' : '') + lv;
    const knob = track.querySelector('.fx-knob'); if (knob) knob.style.bottom = pct.toFixed(2) + '%';
    const up = track.querySelector('.fx-fill-up');
    if (up) { up.style.height = Math.max(0, pct - 50).toFixed(2) + '%'; up.style.opacity = pct > 50.01 ? '1' : '0'; }
    const down = track.querySelector('.fx-fill-down');
    if (down) { down.style.height = Math.max(0, 50 - pct).toFixed(2) + '%'; down.style.opacity = pct < 49.99 ? '1' : '0'; }
    track.setAttribute('aria-valuenow', String(lv));
  }
  function renderFxSheetBody() {
    const body = $('#fxBody'); if (!body) return;
    const sub = $('#fxSub');
    if (!fxState.available) {
      if (sub) sub.textContent = '当前机型不支持';
      body.className = 'sheet-body fx-body';
      body.innerHTML = '<div class="fx-unavailable">' + icon('equalizer', 34) + '<div>当前机型没有提供系统均衡器，暂时无法调整音效。</div></div>';
      return;
    }
    if (sub) sub.textContent = fxState.enabled ? ('已开启 · ' + fxPresetName(fxState.preset)) : '已关闭 · 打开开关后生效';
    let presetHtml = '<button class="fx-preset ' + (fxState.preset === 'custom' ? 'active' : '') + '" data-fx-preset="custom">自定义</button>';
    presetHtml += (fxState.presets || []).map((p) => '<button class="fx-preset ' + (fxState.preset === p.id ? 'active' : '') + '" data-fx-preset="' + esc(p.id) + '">' + esc(p.name) + '</button>').join('');
    let bandsHtml = '';
    for (let i = 0; i < fxState.bandCount; i++) {
      const lv = clampFx(fxState.levels[i] != null ? fxState.levels[i] : 0);
      const pct = (lv + 100) / 2;
      const freq = fxFreqLabel(fxState.freqs[i] != null ? fxState.freqs[i] : (FX_FALLBACK_FREQS[i] || 0));
      bandsHtml += '<div class="fx-band">' +
        '<span class="fx-val">' + (lv > 0 ? '+' : '') + lv + '</span>' +
        '<div class="fx-track" data-band="' + i + '" role="slider" aria-label="' + freq + '" aria-valuemin="-100" aria-valuemax="100" aria-valuenow="' + lv + '"><div class="fx-rail">' +
        '<div class="fx-slot"></div><div class="fx-ticks"></div><div class="fx-zero"></div>' +
        '<div class="fx-fill-up" style="height:' + Math.max(0, pct - 50).toFixed(2) + '%;opacity:' + (pct > 50.01 ? 1 : 0) + '"></div>' +
        '<div class="fx-fill-down" style="height:' + Math.max(0, 50 - pct).toFixed(2) + '%;opacity:' + (pct < 49.99 ? 1 : 0) + '"></div>' +
        '<div class="fx-knob" style="bottom:' + pct.toFixed(2) + '%"></div>' +
        '</div></div><span class="fx-freq">' + freq + '</span></div>';
    }
    const extraRow = (key, label, val) => '<div class="fx-slider-row"><div class="fx-slider-head"><b>' + label + '</b><span id="fx_' + key + 'Val">' + val + '%</span></div><input class="range fx-extra-range" type="range" min="0" max="100" step="1" data-fx-extra="' + key + '" value="' + val + '"></div>';
    const extrasHtml = extraRow('bass', '超低音', fxState.bass) + extraRow('virtual', '虚拟环绕', fxState.virtual) + extraRow('loud', '响度增强', fxState.loud);
    body.className = 'sheet-body fx-body' + (fxState.enabled ? '' : ' fx-off');
    body.innerHTML =
      '<div class="fx-master"><div><b>音效总开关</b><small>关闭后保持参数设置但暂不生效</small></div><button class="switch ' + (fxState.enabled ? 'on' : '') + '" id="fxMaster" role="switch" aria-checked="' + (fxState.enabled ? 'true' : 'false') + '" aria-label="音效总开关"></button></div>' +
      '<div class="fx-presets">' + presetHtml + '</div>' +
      '<div class="fx-eq-panel"><div class="fx-eq">' + bandsHtml + '</div></div>' +
      '<div class="fx-sub-title">低频与空间增强</div>' +
      '<div class="fx-extras">' + extrasHtml + '</div>' +
      '<div class="fx-foot"><span class="fx-note">由手机系统音频引擎处理，仅对本应用生效。</span><button class="pill-btn" data-fx-reset="1">全部归零</button></div>';
  }
  function openFxSheet() {
    toggleVolumePop(false);
    renderFxSheetBody();
    showSheet('sheetFx');
    refreshFxState().then(() => { if (openSheetId === 'sheetFx' && !fxDragging) renderFxSheetBody(); });
  }
  function fxTrackPointer(track, clientY) {
    if (!track) return;
    const band = Number(track.dataset.band);
    if (!(band >= 0) || band >= fxState.levels.length) return;
    const rail = track.querySelector('.fx-rail'); if (!rail) return;
    const rect = rail.getBoundingClientRect(); if (!rect.height) return;
    const pct = clamp(1 - (clientY - rect.top) / rect.height, 0, 1);
    let lv = Math.round(pct * 200 - 100);
    if (Math.abs(lv) <= 3) lv = 0;
    fxState.levels[band] = lv;
    fxState.preset = 'custom';
    fxUpdateBandDom(track, lv);
    $$('#fxBody .fx-preset').forEach((b) => b.classList.toggle('active', b.dataset.fxPreset === 'custom'));
    const sub = $('#fxSub'); if (sub) sub.textContent = '已开启 · 自定义';
    scheduleFxApply();
  }

  /* ============================ 睡眠定时（v1.1 原生桥） ============================ */
  function sleepLabel() {
    if (sleepState.end) return '播完当前歌曲后暂停';
    if (sleepState.at > 0) {
      const left = Math.max(0, sleepState.at - Date.now());
      if (left <= 0) return '即将暂停';
      const sec = Math.ceil(left / 1000);
      const m = Math.floor(sec / 60), s = sec % 60;
      return (m > 0 ? m + ' 分 ' : '') + s + ' 秒后暂停';
    }
    return '未开启';
  }
  function updateSleepSubtitles() {
    const label = sleepLabel();
    const a = $('#setSleepSub'); if (a) a.textContent = label;
    const b = $('#moreSleepSub'); if (b) b.textContent = label;
    const c = $('#sleepSub'); if (c) c.textContent = (sleepState.at > 0 || sleepState.end) ? label : '到点自动暂停播放';
  }
  function applySleepState(s) {
    if (!s) return;
    const at = Number(s.sleepAt) || 0;
    const end = !!s.sleepEnd;
    const active = at > 0 || end;
    if (sleepState.wasActive && !active && (player.status === 'paused' || player.status === 'ended')) toast('睡眠定时已暂停播放', 2200);
    sleepState.at = at; sleepState.end = end; sleepState.wasActive = active;
    updateSleepSubtitles();
    if (openSheetId === 'sheetSleep') {
      const key = at + '|' + (end ? '1' : '0');
      if (key !== sleepSheetKey) renderSleepSheet();
    }
  }
  function sleepActiveId() {
    if (sleepState.end) return 'end';
    if (sleepState.at > 0) {
      const left = Math.max(0, sleepState.at - Date.now());
      const mins = Math.ceil(left / 60000);
      const opts = [15, 30, 45, 60, 90];
      let pick = 90;
      for (let i = 0; i < opts.length; i++) { if (mins <= opts[i]) { pick = opts[i]; break; } }
      return pick === 60 ? '60' : pick === 90 ? '90' : String(pick);
    }
    return 'off';
  }
  function renderSleepSheet() {
    const box = $('#sleepBody'); if (!box) return;
    const activeId = sleepActiveId();
    sleepSheetKey = sleepState.at + '|' + (sleepState.end ? '1' : '0');
    const opts = [
      { id: 'off', label: '关闭定时' },
      { id: '15', label: '15 分钟后' },
      { id: '30', label: '30 分钟后' },
      { id: '45', label: '45 分钟后' },
      { id: '60', label: '1 小时后' },
      { id: '90', label: '90 分钟后' },
      { id: 'end', label: '播完当前歌曲', desc: '当前歌曲结束后自动暂停' }
    ];
    box.innerHTML = '<div class="sleep-card">' + opts.map((o) => '<button class="sleep-opt ' + (o.id === activeId ? 'active' : '') + '" data-sleep="' + o.id + '"><span><b>' + o.label + '</b>' + (o.desc ? '<small>' + o.desc + '</small>' : '') + '</span><span class="sleep-check">' + icon('check', 18) + '</span></button>').join('') + '</div>' +
      '<p class="sleep-tip">定时由后台播放服务计时，锁屏或切到后台也会准时生效。开启定时不会中断当前歌曲。</p>';
    updateSleepSubtitles();
  }
  function openSleepSheet() {
    toggleVolumePop(false);
    const s = NF.sync('playerState');
    if (s && ('sleepAt' in s || 'sleepEnd' in s)) applySleepState(s);
    renderSleepSheet();
    showSheet('sheetSleep');
  }
  function setSleepOption(id) {
    let value = 0;
    if (id === 'end') value = -1;
    else if (id !== 'off') value = Math.max(0, Math.round(Number(id) || 0));
    if (id === 'off') { sleepState.at = 0; sleepState.end = false; sleepState.wasActive = false; }
    else if (value < 0) { sleepState.at = 0; sleepState.end = true; sleepState.wasActive = true; }
    else { sleepState.at = Date.now() + value * 60000; sleepState.end = false; sleepState.wasActive = true; }
    sleepSheetKey = '';
    updateSleepSubtitles();
    vibrate(6);
    NF.call('player', { action: 'control', cmd: 'sleep', value }).then((res) => {
      if (res && typeof res === 'object' && ('sleepAt' in res || 'sleepEnd' in res)) applySleepState(res);
    }).catch(() => {});
    toast(id === 'off' ? '已关闭睡眠定时' : id === 'end' ? '将在当前歌曲播完后暂停' : '将在 ' + value + ' 分钟后暂停播放');
    hideSheet();
  }

/* ============================ 一起听（v1.3 听众端：多人房间 / 权限 / 共享歌单 / 断线重连） ============================ */
  const TG_WATCHDOG_PAUSE_MS = 15000;
  const TG_WATCHDOG_DROP_MS = 32000;
  const TG_RECONNECT_MAX = 40;
  /* v2.11：弱网指令确认重试、静默同步与幽灵听众清理 */
  const TG_CMD_RETRY_MS = 1800;
  const TG_CMD_TTL_MS = 8500;
  const TG_SILENCE_SYNC_MS = 4500;
  const TG_GUEST_TIMEOUT_MS = 14000;
  const TG_GUEST_UNHELLO_MS = 16000;
  const TG_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const TG_MAX_GUESTS = 12;
  const TG_DEFAULT_SETTINGS = { allowMemberControl: true, autoPauseOnMemberChange: false, shareQueue: true, allowGuestSongs: false, roomLocked: false };
  const tgIce = { servers: [], at: 0, inflight: null };
  async function ensureTogetherIce(force = false) {
    // Cloudflare TURN 临时凭据约 5 分钟有效，缓存 4 分钟；force 仅在 20 秒内复用，其余情况重新获取
    const TTL = 4 * 60 * 1000;
    const SOFT = 20 * 1000;
    const age = tgIce.at ? Date.now() - tgIce.at : Infinity;
    if (tgIce.servers.length && age < TTL && (!force || age < SOFT)) return true;
    if (tgIce.inflight) return tgIce.inflight;
    tgIce.inflight = (async () => {
      try {
        const r = await NF.call('turnCreds', {});
        const list = r && r.ok && Array.isArray(r.iceServers)
          ? r.iceServers.filter((s) => s && s.urls && (Array.isArray(s.urls) ? s.urls.length : s.urls) && s.username && s.credential)
          : [];
        if (list.length) { tgIce.servers = list; tgIce.at = Date.now(); return true; }
      } catch (e) { /* 没有中继时继续尝试直连 */ }
      if (force) { tgIce.servers = []; tgIce.at = 0; }
      return false;
    })();
    try { return await tgIce.inflight; } finally { tgIce.inflight = null; }
  }
  function togetherIceOptions(policy) { return TogetherTransport.buildIceOptions(tgIce.servers, policy); }
  // v1.3：低延迟 SDP（10ms Opus 帧 / 关闭 DTX / 带内 FEC）与接收端抖动缓冲调优
  function togetherLowLatencySdp(sdp) { return TogetherTransport.tuneOpusLowLatencySdp(sdp); }
  function togetherTunePc(pc) {
    if (!pc) return;
    try {
      for (const r of (pc.getReceivers ? pc.getReceivers() : [])) {
        try { if ('jitterBufferTarget' in r) r.jitterBufferTarget = 0; } catch (e) {}
        try { if ('playoutDelayHint' in r) r.playoutDelayHint = 0; } catch (e) {}
        try { if (r.track) r.track.contentHint = 'music'; } catch (e) {}
      }
    } catch (e) {}
    try {
      for (const s of (pc.getSenders ? pc.getSenders() : [])) {
        try { if (s.track) s.track.contentHint = 'music'; } catch (e) {}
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
        } catch (e) {}
      }
    } catch (e) {}
  }
  function togetherTunePcTimed(pc) {
    togetherTunePc(pc);
    setTimeout(() => togetherTunePc(pc), 150);
    setTimeout(() => togetherTunePc(pc), 700);
    setTimeout(() => togetherTunePc(pc), 1800);
    try { if (pc && pc.addEventListener) pc.addEventListener('connectionstatechange', () => togetherTunePc(pc)); } catch (e) {}
  }
  function togetherTuneCall(call) {
    const tune = () => togetherTunePc(call && call.peerConnection);
    tune();
    setTimeout(tune, 150);
    setTimeout(tune, 700);
    setTimeout(tune, 1800);
    try { call.on('stream', tune); } catch (e) {}
  }
  function togetherSettings(raw) {
    if (!raw || typeof raw !== 'object') return Object.assign({}, TG_DEFAULT_SETTINGS);
    return {
      allowMemberControl: raw.allowMemberControl !== false,
      autoPauseOnMemberChange: !!raw.autoPauseOnMemberChange,
      shareQueue: raw.shareQueue !== false,
      allowGuestSongs: !!raw.allowGuestSongs,
      roomLocked: !!raw.roomLocked
    };
  }
  function togetherSelfId() {
    try {
      let id = localStorage.getItem('fairy_tg_client_id');
      if (!id || !/^[A-Za-z0-9_-]{6,48}$/.test(id)) {
        id = 'android-' + genId();
        localStorage.setItem('fairy_tg_client_id', id);
      }
      return id;
    } catch (e) {
      return 'android-' + genId();
    }
  }
  function togetherSelfName() {
    return String((state.settings && state.settings.nickname) || 'Fairy').trim().slice(0, 24) || 'Fairy';
  }
  function makeSilentStream() {
    try {
      if (together.audioCtx) { try { together.audioCtx.close(); } catch (e) {} together.audioCtx = null; }
      try { if (together.silentStream) together.silentStream.getTracks().forEach((t) => t.stop()); } catch (e) {}
      together.silentStream = null;
    } catch (e) {}
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      let ctx;
      try { ctx = new AC({ latencyHint: 'interactive', sampleRate: 48000 }); }
      catch (e0) { ctx = new AC({ latencyHint: 'interactive' }); }
      try { if (ctx.state === 'suspended') ctx.resume().catch(() => {}); } catch (e) {}
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const dest = ctx.createMediaStreamDestination();
      osc.connect(gain);
      gain.connect(dest);
      try { osc.start(); } catch (e) {}
      together.audioCtx = ctx;
      together.silentStream = dest.stream;
      return dest.stream;
    } catch (e) {
      try {
        const c = document.createElement('canvas');
        c.width = 2; c.height = 2;
        const s = c.captureStream(1);
        together.silentStream = s;
        return s;
      } catch (e2) { return null; }
    }
  }
  function ensureTogetherAudio() {
    let a = together.audio;
    if (!a) a = $('#tgAudio');
    if (!a) {
      a = document.createElement('audio');
      a.id = 'tgAudio';
      a.setAttribute('playsinline', '');
      document.body.appendChild(a);
    }
    a.setAttribute('playsinline', '');
    try { a.playsInline = true; } catch (e) {}
    a.volume = 1;
    together.audio = a;
    return a;
  }
  function togetherTrackFromSong(song, durMs) {
    if (!song) return null;
    const plat = String(song.platform || '').toLowerCase();
    const uid = String(song.uid || ((plat || 'remote') + ':' + (song.id || song.title || '')));
    const isNet = (plat === 'netease' || /^netease:/.test(uid)) && song.id != null && String(song.id) !== '';
    let cover = String(song.cover || '');
    if (cover) cover = cover.replace(/^http:\/\//, 'https://');
    const rawDur = Number(song.duration) || 0;
    const sDur = rawDur > 10000 ? rawDur : rawDur * 1000;
    return {
      id: String(song.id != null ? song.id : uid),
      source: isNet ? 'netease' : 'remote',
      uid,
      title: String(song.title || '未知歌曲'),
      artist: String(song.artist || '未知歌手'),
      album: String(song.album || '未知专辑'),
      cover,
      url: '',
      duration: durMs || sDur || 0,
      platform: plat || 'remote'
    };
  }
  function togetherCanControl(showToast = true) {
    if (together.role !== 'guest') return true;
    if (!together.connected || together.hostOffline) {
      if (showToast) toast('正在等待房主重新同步，请稍候', 2000);
      return false;
    }
    if (together.settings && together.settings.allowMemberControl === false) {
      if (showToast) toast('房主已关闭成员控制', 2000);
      return false;
    }
    return true;
  }
  function togetherHostNowMs() {
    return Date.now() + (together.clockSynced ? (Number(together.clockOffset) || 0) : 0);
  }
  function togetherPositionMs() {
    const st = together.state;
    if (!st) return 0;
    const p = together.pendingCmd;
    const dur = player.duration || 0;
    if (p && p.cmd === 'seek') {
      let seekPos = Math.max(0, Number(p.pos) || 0) * 1000;
      if (st.playing) seekPos += Math.max(0, Date.now() - (Number(p.at) || Date.now()));
      return dur > 0 ? Math.max(0, Math.min(seekPos, dur)) : Math.max(0, seekPos);
    }
    const base = Math.max(0, Number(st.position) || 0) * 1000;
    if (!st.playing) return base;
    let elapsed;
    if (together.clockSynced && Number.isFinite(Number(st.ts))) {
      elapsed = togetherHostNowMs() - Number(st.ts);
    } else {
      elapsed = Date.now() - (together.recvAt || Date.now());
    }
    elapsed = Math.max(0, Math.min(elapsed, 30000));
    const pos = base + elapsed;
    return dur > 0 ? Math.max(0, Math.min(pos, dur)) : Math.max(0, pos);
  }
  function togetherApplyPong(msg) {
    const now = Date.now();
    const rtt = now - Number(msg.cid);
    if (!Number.isFinite(rtt) || rtt < 0 || rtt > 4000) return;
    const sample = Number(msg.now) - (now - rtt / 2);
    if (!Number.isFinite(sample)) return;
    const est = together.clockEst || (together.clockEst = TogetherCore.createClockEstimator(8));
    const r = est.addSample(rtt, sample, now);
    together.rtt = Math.max(1, Math.round(r.rtt || rtt));
    together.clockOffset = Math.round(r.offset);
    together.clockSynced = true;
  }
  function startTogetherPing(seq, linkGen) {
    stopTogetherPing();
    const send = () => {
      if (together.role !== 'guest' || together.seq !== seq || together.linkGen !== linkGen) return;
      if (together.conn && together.conn.open) {
        try { together.conn.send({ t: 'ping', cid: Date.now() }); } catch (e) {}
      }
    };
    together.pingTimer = setInterval(send, 2500);
    setTimeout(send, 600);
  }
  function stopTogetherPing() {
    clearInterval(together.pingTimer);
    together.pingTimer = 0;
  }
  function startTogetherWatchdog(seq) {
    clearInterval(together.watchdogTimer);
    together.watchdogTimer = setInterval(() => {
      if (together.role !== 'guest' || together.seq !== seq || !together.connected) return;
      const nowWd = Date.now();
      const silent = nowWd - (together.lastStateAt || nowWd);
      const hostIdle = nowWd - Math.max(together.lastStateAt || 0, together.lastHostMsgAt || 0, nowWd - 60000);
      // v2.11：静默超过 4.5 秒主动请求房主补发快照，弱网丢包时不用等到看门狗暂停
      if (silent > TG_SILENCE_SYNC_MS && !together.hostOffline && together.conn && together.conn.open) {
        const now = Date.now();
        if (now - (Number(together.lastSyncReqAt) || 0) > 3200) {
          together.lastSyncReqAt = now;
          sendTogetherCmd({ t: 'sync-req' });
        }
      }
      if (hostIdle > TG_WATCHDOG_PAUSE_MS && !together.hostOffline) {
        together.hostOffline = true;
        together.status = '长时间未收到房主同步，已暂停等待恢复…';
        together.statusType = '';
        try { const a = together.audio || $('#tgAudio'); if (a) a.pause(); } catch (e) {}
        player.status = 'paused';
        updatePlayerUI();
        updateTogetherSubtitles();
        if (openSheetId === 'sheetTogether') {
          if ($('#tgLive')) updateTogetherLive(true);
          else renderTogetherSheet();
        }
      }
      if (hostIdle > TG_WATCHDOG_DROP_MS) {
        handleTogetherDrop('长时间未收到房主响应，正在重新连接…');
      }
    }, 1200);
  }
  function stopTogetherWatchdog() {
    clearInterval(together.watchdogTimer);
    together.watchdogTimer = 0;
  }
  function lastTogetherRoom() {
    try { return String(localStorage.getItem(TG_LAST_KEY) || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6); } catch (e) { return ''; }
  }
  function saveTogetherRoom(code) {
    try { if (code) localStorage.setItem(TG_LAST_KEY, String(code).toUpperCase()); } catch (e) {}
  }
  function togetherSubText() {
    if (together.role === 'host') {
      if (together.status && together.statusType === 'err') return together.status;
      const n = togetherHostHelloGuests().length;
      return '房间 ' + together.room + ' · ' + (n ? (n + 1) + ' 人一起听' : '等待好友加入');
    }
    if (together.role === 'guest') {
      if (together.connected) return '已连接 · ' + (together.hostName || '房主') + (together.room ? ' · 房间 ' + together.room : '');
      if (together.reconnecting || together.everConnected) return '一起听 · 正在重连房主…';
      return '正在连接房主…';
    }
    if (together.hostBusy) return '正在准备创建房间…';
    if (together.status && together.statusType === 'err') return together.status;
    return '创建房间或用房间码加入';
  }
  function updateTogetherSubtitles() {
    const text = togetherSubText();
    ['mineTogetherSub', 'setTogetherSub', 'moreTgSub'].forEach((id) => {
      const el = document.getElementById(id);
      if (el && el.textContent !== text) el.textContent = text;
    });
  }
  function setTogetherStatus(msg, type) {
    together.status = msg || '';
    together.statusType = type || '';
    const el = $('#tgStatus');
    if (el) {
      el.textContent = together.status;
      el.className = 'tg-status' + (type === 'err' ? ' err' : type === 'ok' ? ' ok' : '');
      el.hidden = !together.status;
    }
    updateTogetherSubtitles();
  }
  function togetherMembersList() {
    const list = Array.isArray(together.members) ? together.members : [];
    if (list.length) return list.slice(0, 20);
    const out = [{ id: 'host', name: together.hostName || '房主', role: 'host' }];
    if (together.selfName) out.push({ id: together.selfId, name: together.selfName, role: 'guest' });
    return out;
  }
  function togetherQueueHtml() {
    const s = togetherSettings(together.settings);
    const self = !!together.selfDj;
    const q = self ? Object.assign({ share: true }, togetherSelfQueueView()) : together.queue;
    const dj = together.guestDj;
    const title = self ? '我的歌单 · 听众 DJ' : (dj ? ('「' + (dj.name || '听众') + '」的歌单') : '房间歌单');
    if (!self && (!s.shareQueue || !q || q.share === false)) {
      return '<div class="tg-sec tg-queue-sec"><div class="tg-sec-head"><b>' + esc(title) + '</b><span>未共享</span></div><div class="tg-queue-empty">' + (dj ? 'DJ 暂未共享歌单' : '房主未共享歌单') + '</div></div>';
    }
    const songs = q && Array.isArray(q.songs) ? q.songs : [];
    if (!songs.length) {
      return '<div class="tg-sec tg-queue-sec"><div class="tg-sec-head"><b>' + esc(title) + '</b><span>0 首</span></div><div class="tg-queue-empty">' + (self ? '你的播放队列为空，先点一首歌播放吧' : '当前播放队列为空') + '</div></div>';
    }
    const canPlay = self || (together.connected && !together.hostOffline && s.allowMemberControl);
    const rows = songs.map((song) => {
      const idx = Number(song.index);
      const cur = idx === Number(q.index);
      return '<button type="button" class="tg-qrow' + (cur ? ' cur' : '') + '" data-tg-play="' + idx + '"' + (canPlay ? '' : ' disabled') + '>' +
        '<span class="tg-qidx">' + (cur ? icon('volume', 13) : (idx + 1)) + '</span>' +
        '<span class="tg-qmain"><b>' + esc(song.title || '—') + '</b><span>' + esc(song.artist || '未知歌手') + '</span></span>' +
        (cur ? '<span class="tg-qnow">正在播</span>' : '') +
      '</button>';
    }).join('');
    const total = Number(q.total) || songs.length;
    const range = total > songs.length ? (' · ' + (Number(q.base) + 1) + '–' + (Number(q.base) + songs.length)) : '';
    return '<div class="tg-sec tg-queue-sec">' +
      '<div class="tg-sec-head"><b>' + esc(title) + '</b><span>' + total + ' 首' + range + '</span></div>' +
      (self ? '<div class="tg-queue-empty">点击歌单里的歌曲，可直接切歌并同步给全房间</div>' : '') +
      '<div class="tg-qlist">' + rows + '</div>' +
    '</div>';
  }
  function togetherLiveSig() {
    if (together.role === 'host') return togetherHostSig();
    const cur = currentTrack();
    const st = together.state || {};
    const s = togetherSettings(together.settings);
    const q = together.queue;
    const qSig = (together.selfDj ? togetherSelfQueueSig() : (q ? [q.share === false ? 0 : 1, q.index, q.base || 0, q.total || 0, (q.songs || []).map((x) => x.uid || x.title || '').join(',')].join(':') : ''));
    return [
      'q:' + qSig + '|dj:' + (together.guestDj ? (together.guestDj.peerId + ':' + ((together.guestDj.queue && together.guestDj.queue.songs || []).length)) : ''),
      cur ? cur.uid : '', cur ? cur.cover : '', together.hostName, together.room,
      together.connected ? 1 : 0, together.hostOffline ? 1 : 0, together.reconnectAttempt,
      together.transport || '', together.qRev || 0, (together.members || []).length,
      (s.allowMemberControl ? 1 : 0) + '' + (s.shareQueue ? 1 : 0) + '' + (s.autoPauseOnMemberChange ? 1 : 0) + '' + (s.allowGuestSongs ? 1 : 0),
      together.selfDj ? 1 : 0, st.dj ? ((st.dj.id || '') + ':' + (st.dj.name || '')) : '',
      Math.round((together.rtt || 0) / 50),
      !!st.playing, together.hasStream ? 1 : 0, together.audioBlocked ? 1 : 0
    ].join('|');
  }
  function togetherLiveInner() {
    const cur = currentTrack();
    const st = together.state || {};
    const s = togetherSettings(together.settings);
    const playing = !!st.playing && !together.hostOffline;
    const title = cur ? cur.title : '等待房主播放歌曲';
    const artist = cur ? cur.artist : '房主还没有选歌';
    const cover = cur && cur.cover ? sizedCover(cur.cover, 320) : PLACEHOLDER;
    const members = togetherMembersList();
    const memberHtml = members.map((m) => {
      const role = m.role === 'host' ? 'host' : 'guest';
      const isMe = (m.id && together.selfId && m.id === together.selfId) || (!m.id && m.name === together.selfName);
      const name = String(m.name || (role === 'host' ? '房主' : '听众')).slice(0, 24);
      return '<span class="tg-member' + (isMe ? ' me' : '') + '">' +
        '<i>' + esc(name.slice(0, 1)) + '</i>' +
        '<b>' + esc(name) + '</b>' +
        '<em class="' + role + '">' + (role === 'host' ? '房主' : '听众') + '</em>' +
      '</span>';
    }).join('');
    const meta = [
      s.allowMemberControl ? '成员可控制播放' : '仅房主可控制',
      s.allowGuestSongs ? '允许听众播放自己的歌' : '仅房主提供音乐',
      s.shareQueue ? '已共享歌单' : '未共享歌单',
      s.autoPauseOnMemberChange ? '成员进出自动暂停' : '成员进出不暂停',
      together.transport === 'mqtt' ? '备用线路' : '直连线路'
    ].map((t) => '<span>' + esc(t) + '</span>').join('');
    let audioHtml = '';
    if (!together.hasStream) audioHtml = '<span class="tg-audio wait">' + icon('volume', 15) + '正在接收房主的音频…</span>';
    else if (together.audioBlocked) audioHtml = '<button type="button" class="tg-unlock" id="tgUnlockBtn">' + icon('volume', 15) + '点击恢复声音</button>';
    else audioHtml = '<span class="tg-audio ok">' + icon('check', 15) + '实时音频已连接</span>';
    const stateLine = together.hostOffline
      ? '已暂停等待房主同步…'
      : (playing ? '正在播放' : '已暂停') + (together.rtt > 0 ? ' · 延迟约 ' + together.rtt + ' ms' : '');
    const syncLine = together.hostOffline
      ? '<div class="tg-sync-warn">' + icon('clock', 14) + '<span>' + esc(together.status || '房主连接不稳定，已安全暂停') + '</span></div>'
      : '';
    const dj = st.dj;
    const djBar = together.selfDj
      ? '<div class="tg-dj-bar"><span class="tg-dj-tag">' + icon('volume', 14) + '<b>你</b> 正在播放自己的歌 · 全房间同步中</span><button type="button" class="tg-btn tg-dj-btn" id="tgStopOwn">结束播放，切回房主</button></div>'
      : (dj
        ? '<div class="tg-dj-bar"><span class="tg-dj-tag">' + icon('volume', 14) + '<b>' + esc(dj.name || '听众') + '</b> 正在播放自己的歌</span></div>'
        : (s.allowGuestSongs
          ? '<div class="tg-dj-hint">' + icon('music', 14) + '<span>房主允许听众播放自己的歌：在搜索或歌单里点一首歌，即可播放给全房间听</span></div>'
          : ''));
    return '<div class="tg-session">' +
      '<div class="tg-session-top">' +
        '<span class="tg-live-dot' + (playing ? ' on' : '') + '"></span>' +
        '<div class="tg-session-main"><b>' + esc(together.hostName || '房主') + ' 的房间</b><span>房间码 ' + esc(together.room) + ' · ' + esc(stateLine) + '</span></div>' +
      '</div>' +
      syncLine +
      djBar +
      '<div class="tg-now">' +
        '<span class="tg-now-art"><img src="' + esc(cover) + '" alt="" onerror="this.onerror=null;this.dataset.fallback=1;this.classList.add(&quot;is-fallback&quot;);this.src=window.__PH"></span>' +
        '<div class="tg-now-main"><b>' + esc(title) + '</b><span>' + esc(artist) + '</span></div>' +
        '<span class="tg-now-state">' + icon(playing ? 'pause' : 'play', 15) + '</span>' +
      '</div>' +
      '<div class="tg-audio-row">' + audioHtml + '</div>' +
      '<div class="tg-sec">' +
        '<div class="tg-sec-head"><b>房间成员</b><span>' + members.length + ' 人</span></div>' +
        '<div class="tg-members">' + memberHtml + '</div>' +
        '<div class="tg-room-meta">' + meta + '</div>' +
      '</div>' +
      togetherQueueHtml() +
      '<p class="tg-hint">播放由房主同步；你可以在播放页暂停、切歌或拖动进度（房主关闭成员控制时不可操作）。断线时会自动暂停，恢复后按房主进度继续。</p>' +
    '</div>';
  }
  function updateTogetherLive(force = false) {
    if (!together.role) return;
    if (together.role === 'guest' && !together.connected) {
      if (openSheetId === 'sheetTogether') renderTogetherSheet();
      return;
    }
    const live = $('#tgLive');
    if (!live) {
      if (openSheetId === 'sheetTogether') renderTogetherSheet();
      return;
    }
    const sig = togetherLiveSig();
    if (!force && live.dataset.sig === sig) return;
    live.dataset.sig = sig;
    live.innerHTML = together.role === 'host' ? togetherHostInner() : togetherLiveInner();
    try { hydrateAndroidInviteQr(); } catch (e) {}
    if (live.dataset.role !== together.role) live.dataset.role = together.role;
  }
  function renderTogetherSheet() {
    const box = $('#tgBody');
    if (!box) return;
    const sub = $('#tgSub');
    if (together.role === 'host') {
      const n = togetherHostHelloGuests().length;
      if (sub) sub.textContent = '房间 ' + together.room + ' · ' + (n ? (n + 1) + ' 人在听' : '等待好友加入');
      box.innerHTML = '<div class="tg-live" id="tgLive"></div>' +
        '<div class="tg-actions"><button type="button" class="tg-btn danger-outline" id="tgLeaveBtn">关闭房间</button></div>';
      updateTogetherLive(true);
      return;
    }
    if (together.role === 'guest' && together.connected) {
      if (sub) sub.textContent = '已连接 · 房间 ' + together.room;
      box.innerHTML = '<div class="tg-live" id="tgLive"></div>' +
        '<div class="tg-actions"><button type="button" class="tg-btn ghost" id="tgLeaveBtn">退出一起听</button></div>';
      updateTogetherLive(true);
      return;
    }
    if (together.role === 'guest' && (together.joining || together.reconnecting || together.everConnected)) {
      const isRe = !!together.everConnected || !!together.reconnecting;
      if (sub) sub.textContent = isRe ? '正在重新连接房主…' : '正在连接房主…';
      box.innerHTML = '<div class="tg-joining">' +
        '<span class="tg-spinner" aria-hidden="true"></span>' +
        '<b>' + (isRe ? '正在恢复房间 ' + esc(together.room) + ' 的连接' : '正在加入房间 ' + esc(together.room)) + '</b>' +
        '<p class="tg-status" id="tgStatus">' + esc(together.status || (isRe ? '正在重新连接房主…' : '正在连接房主…')) + '</p>' +
        (isRe ? '<p class="tg-reconnect-note">' + (together.reconnectAttempt ? '第 ' + together.reconnectAttempt + ' / ' + TG_RECONNECT_MAX + ' 次重连 · ' : '') + '连接期间已暂停声音，恢复后会按房主当前进度继续播放。</p>' : '') +
        '<button type="button" class="tg-btn ghost" id="tgCancelBtn">' + (isRe ? '退出一起听' : '取消连接') + '</button>' +
      '</div>';
      return;
    }
    const keepVal = (() => { const inp = $('#tgCode'); return inp ? inp.value : ''; })();
    const keepFocus = !!($('#tgCode') && document.activeElement === $('#tgCode'));
    if (sub) sub.textContent = '创建房间或用房间码加入';
    const lastRoom = lastTogetherRoom();
    const recentHtml = lastRoom
      ? '<button type="button" class="tg-recent" id="tgRecentBtn" data-code="' + esc(lastRoom) + '"><span class="tg-recent-tag">上次房间</span><b>' + esc(lastRoom) + '</b><em>点此快速加入</em></button>'
      : '';
    const busy = !!together.hostBusy;
    box.innerHTML = '<div class="tg-intro">' +
        '<div class="tg-intro-ico">' + icon('cupPhone', 26) + '</div>' +
        '<div><b>一起听 · 把纸杯电话递给好友</b><span>用手机创建房间，电脑或手机输入 6 位房间码就能同步听歌；也可以输入别人的房间码加入对方。</span></div>' +
      '</div>' +
      '<div class="tg-sec tg-host-create">' +
        '<div class="tg-sec-head"><b>我是房主 · 创建房间</b><span>最多 ' + TG_MAX_GUESTS + ' 位听众</span></div>' +
        '<p class="tg-host-desc">你播放什么，房间里的好友就实时听到什么。创建时系统会请求录音 / 共享音频授权，仅用于采集本机正在播放的歌曲声音，不会录制屏幕。</p>' +
        '<button type="button" class="tg-btn primary tg-create-btn" id="tgCreateBtn"' + (busy ? ' disabled' : '') + '>' + (busy ? '<span class="tg-spinner mini"></span>正在准备房间…' : icon('plus', 17) + '创建一起听房间') + '</button>' +
      '</div>' +
      '<div class="tg-sec tg-join-sec">' +
        '<div class="tg-sec-head"><b>我是听众 · 输入房间码加入</b><span>电脑 / 手机房间都支持</span></div>' +
        '<form class="tg-form" id="tgForm" autocomplete="off">' +
          '<input id="tgCode" class="tg-code" type="text" inputmode="text" maxlength="220" value="' + esc(keepVal) + '" placeholder="房间码或邀请链接" aria-label="房间码或邀请链接" autocomplete="off" spellcheck="false">' +
          '<button type="submit" class="tg-btn primary" id="tgJoinBtn"' + (TogetherCore.parseTogetherInvite(keepVal).room ? '' : ' disabled') + '>加入房间</button>' +
        '</form>' +
        '<div style="display:flex;gap:8px;margin-top:8px">' +
          '<input id="tgPassInputAndroid" class="tg-code" type="password" maxlength="32" placeholder="房间密码（可选）" style="flex:1;font-size:14px;letter-spacing:normal">' +
          '<button type="button" class="tg-btn ghost" id="tgPasteInviteAndroid" style="white-space:nowrap">粘贴链接</button>' +
        '</div>' +
      '</div>' +
      '<p class="tg-status' + (together.statusType === 'err' ? ' err' : '') + '" id="tgStatus"' + (together.status ? '' : ' hidden') + '>' + esc(together.status || '') + '</p>' +
      recentHtml +
      '<div class="tg-tips">' +
        '<span>房主会把正在播放的歌曲声音实时传给房间里的每位听众，跨网络时自动使用中继线路。</span>' +
        '<span>听众可以按房主设置控制播放、切歌和点歌；断线会自动重连并保持进度同步。</span>' +
      '</div>';
    if (keepFocus) { try { const inp = $('#tgCode'); inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); } catch (e) {} }
  }
  function openTogetherSheet() {
    toggleVolumePop(false);
    renderTogetherSheet();
    showSheet('sheetTogether');
  }
  function stopLocalForTogether() {
    playToken++;
    NF.call('player', { action: 'control', cmd: 'stop' }).catch(() => {});
    toggleVolumePop(false);
    player.queue = [];
    player.index = -1;
    player.status = 'idle';
    player.position = 0;
    player.duration = 0;
    player.pendingUid = '';
    player.pendingUntil = 0;
    player.nativeTrackId = '';
    player.errorSeq = 0;
    document.body.classList.remove('playing', 'has-track');
    updateNowPlayingTrack(null);
    updatePlayerUI();
    resetLyrics();
    updateCurrentMarkers();
    refreshSearchCurrent();
  }
  function driveTogetherAudio(playing) {
    if (!together.hasStream) return;
    const a = ensureTogetherAudio();
    if (!a) return;
    try {
      if (playing) {
        a.muted = false;
        a.volume = 1;
        if (a.paused) {
          const pr = a.play();
          if (pr && pr.catch) pr.catch(() => {
            together.audioBlocked = true;
            updateTogetherLive();
          });
        }
      } else if (a.srcObject) {
        // 保持实时流时钟连续流动，仅静音输出，避免 pause/play 循环产生缓冲积压和爆音
        a.muted = true;
      } else {
        a.muted = false;
        a.pause();
      }
    } catch (e) { /* ignore */ }
  }
  function sendTogetherCmd(obj) {
    const c = together.conn;
    if (c && c.open) {
      try { c.send(obj); return true; } catch (e) { /* ignore */ }
    }
    return false;
  }
  function startTogetherTick() {
    clearInterval(together.tickTimer);
    together.tickTimer = setInterval(() => {
      if (together.role !== 'guest' || !together.connected || together.hostOffline) return;
      if (together.selfDj) return;
      const st = together.state;
      if (!st || !st.song || !player.queue.length) return;
      const playing = !!st.playing;
      player.status = playing ? 'playing' : 'paused';
      const dur = player.duration || 0;
      let pos = togetherPositionMs();
      if (dur > 0) pos = Math.min(pos, dur);
      player.position = pos;
      updatePlayerUI();
      updateActiveLyric(pos);
    }, 250);
  }
  function stopTogetherTick() {
    clearInterval(together.tickTimer);
    together.tickTimer = 0;
  }
  function closeTogetherLink(sendBye) {
    together.linkGen = (Number(together.linkGen) || 0) + 1;
    const c = together.conn;
    together.conn = null;
    if (c) {
      if (sendBye && c.open) { try { c.send({ t: 'bye' }); } catch (e) {} }
      try { c.close(); } catch (e) {}
    }
    if (sendBye && together.mqttBus && together.room && together.mqttGuestSig) {
      try { together.mqttBus.publish({ v: 1, room: together.room, from: 'g:' + together.mqttGuestSig, to: 'h', kind: 'bye' }); } catch (e) {}
    }
    const bus = together.mqttBus;
    together.mqttBus = null;
    if (bus) { try { bus.close(); } catch (e) {} }
    const mpc = together.mqttPc;
    together.mqttPc = null;
    if (mpc) {
      try { mpc.onicecandidate = null; mpc.ontrack = null; mpc.onconnectionstatechange = null; } catch (e) {}
      try { mpc.close(); } catch (e) {}
    }
    together.mqttGuestSig = '';
    const call = together.call;
    together.call = null;
    if (call) { try { call.close(); } catch (e) {} }
    const peer = together.peer;
    together.peer = null;
    if (peer) { try { peer.destroy(); } catch (e) {} }
    together.transport = '';
  }
  function closeTogetherTransport() {
    clearTimeout(together.pendingCmd && together.pendingCmd.timer);
    together.pendingCmd = null;
    stopTogetherTick();
    stopTogetherPing();
    stopTogetherWatchdog();
    clearInterval(together.djSyncTimer);
    together.djSyncTimer = 0;
    together.selfDj = false;
    together.djBusy = false;
    clearTimeout(together.joinTimer);
    together.joinTimer = 0;
    clearTimeout(together.reconnectTimer);
    together.reconnectTimer = 0;
    closeTogetherLink(true);
    closeTogetherHost(true);
    try { if (together.mqttSecureHostBus) together.mqttSecureHostBus.close(); } catch (e) {}
    together.mqttSecureHostBus = null;
    clearTimeout(together.selfDjGraceTimer); together.selfDjGraceTimer = 0;
    togetherStopCaptureLocal();
    if (together.captureActive) {
      together.captureActive = false;
      try { NF.call('togetherCapture', { action: 'stop' }).catch(() => {}); } catch (e) {}
    }
    try { if (together.silentStream) together.silentStream.getTracks().forEach((t) => t.stop()); } catch (e) {}
    together.silentStream = null;
    try { if (together.audioCtx) together.audioCtx.close(); } catch (e) {}
    together.audioCtx = null;
    const a = together.audio || $('#tgAudio');
    if (a) {
      try { a.pause(); a.srcObject = null; } catch (e) {}
    }
  }
  function resetTogetherFields() {
    together.role = '';
    together.room = '';
    together.state = null;
    together.recvAt = 0;
    together.connected = false;
    together.joining = false;
    together.lastSeen = 0;
    together.hostName = '';
    together.hasStream = false;
    together.audioBlocked = false;
    together.rev = 0;
    together.qRev = 0;
    together.queue = null;
    together.members = [];
    together.settings = null;
    together.rtt = 0;
    together.clockOffset = 0;
    together.clockSynced = false;
    together.lastStateAt = 0;
    together.hostOffline = false;
    together.reconnecting = false;
    together.everConnected = false;
    together.reconnectAttempt = 0;
    together.selfId = '';
    together.selfName = '';
    together.transport = '';
    together.prefTransport = '';
    together.attempt = 0;
    together.mqttBus = null;
    together.mqttPc = null;
    together.mqttGuestSig = '';
    together.pendingCmd = null;
    together.guestBaseState = null;
    together.cmdSeq = 0;
    together.lastSyncReqAt = 0;
    together.guestSweepAt = 0;
    together.hostBroadcasting = false;
    together.djQueueSig = '';
    together.hostBusy = false;
    together.guests = new Map();
    together.calls = new Map();
    together.hostLastQSig = '';
    together.hostLastQSigAt = 0;
    together.mqttHostBus = null;
    together.mqttHostPcs = new Map();
    together.mqttHostReady = false;
    together.hostPeerDown = false;
    together.captureStream = null;
    together.captureStopped = false;
    together.lastDjSendAt = 0;
    together.selfDj = false;
    together.selfDjRev = 0;
    together.djSyncTimer = 0;
    together.djBusy = false;
    together.guestDj = null;
    together.hostSaved = null;
    together.hostHandover = false;
    together.hostDjTimer = 0;
    together.roomKey = ''; together.roomPassHash = ''; together.passHash = '';
    together.banKeys = new Set(); together.rateLimiter = null; together.clockEst = null;
    together.linkKind = ''; together.mqttSecureHostBus = null;
  }
  function leaveTogether(silent = false) {
    const wasHost = together.role === 'host';
    const wasGuest = together.role === 'guest';
    if (!wasGuest && !wasHost && !together.joining && !together.room && !together.hostBusy) return;
    together.seq++;
    closeTogetherTransport();
    resetTogetherFields();
    together.status = '';
    together.statusType = '';
    if (wasGuest) clearPlaybackClient();
    if (!silent) toast(wasHost ? '已关闭一起听房间' : '已退出一起听', 1800);
    updateTogetherSubtitles();
    if (openSheetId === 'sheetTogether') renderTogetherSheet();
  }
  function endTogether(reason) {
    together.seq++;
    // v2.10：先关闭传输再清空字段，否则 guest 离开时 MQTT bye 由于 room/sig 已清空而发不出去
    closeTogetherTransport();
    resetTogetherFields();
    clearPlaybackClient();
    together.status = reason || '';
    together.statusType = reason ? 'err' : '';
    updateTogetherSubtitles();
    if (openSheetId === 'sheetTogether') renderTogetherSheet();
    if (reason) toast(reason, 2400);
  }
  function togetherApplyQueue(q, force) {
    if (!q || typeof q !== 'object') return;
    const rev = Number(q.rev) || 0;
    if (!force && rev && rev < (Number(together.qRev) || 0)) return;
    if (rev) together.qRev = rev;
    const songs = Array.isArray(q.songs) ? q.songs.slice(0, 80).map((s) => Object.assign({}, s, { index: Number(s.index) || 0 })) : [];
    together.queue = {
      share: q.share !== false,
      index: Number(q.index),
      base: Number(q.base) || 0,
      total: Number(q.total) || songs.length,
      songs
    };
  }
  /* ---- v2.10：听众播放自己的歌（self DJ） ---- */
  function togetherGuestReplaceOutTrack(track) {
    const pcs = [];
    const call = together.call;
    if (call && call.peerConnection) pcs.push(call.peerConnection);
    if (together.mqttPc) pcs.push(together.mqttPc);
    for (const pc of pcs) {
      try {
        for (const s of pc.getSenders()) {
          if (!s || !s.track || s.track.kind !== 'audio') continue;
          if (s.track === track) continue;
          try { const pr = s.replaceTrack(track); if (pr && pr.catch) pr.catch(() => {}); } catch (e) {}
        }
      } catch (e) {}
    }
  }
  function togetherGuestDjSendState() {
    if (together.role !== 'guest' || !together.selfDj) return;
    const cur = currentTrack();
    if (!cur) return;
    let durMs = Number(player.duration) || Number(cur.duration) || 0;
    if (durMs > 0 && durMs < 10000) durMs *= 1000;
    const ts = Date.now() + (together.clockSynced ? (Number(together.clockOffset) || 0) : 0);
    together.lastDjSendAt = Date.now();
    const posMs = Math.max(0, Number(player.position) || 0);
    const msg = {
      t: 'dj-state',
      rev: Number(together.selfDjRev) || 0,
      song: togetherSanitizeSong(cur, durMs),
      playing: player.status === 'playing',
      position: posMs / 1000,
      duration: durMs > 0 ? durMs / 1000 : 0,
      ts
    };
    // v2.11：歌单变化时才附带队列，全房间可以查看并点播 DJ 的歌单
    const qsig = togetherSelfQueueSig();
    if (qsig !== together.djQueueSig) {
      together.djQueueSig = qsig;
      msg.queue = togetherGuestQueuePayload();
    }
    sendTogetherCmd(msg);
  }
  function togetherGuestStartDjSync() {
    clearInterval(together.djSyncTimer);
    together.djSyncTimer = setInterval(() => {
      if (together.role !== 'guest' || !together.selfDj || !together.connected || together.hostOffline) return;
      togetherGuestDjSendState();
    }, 2000);
  }
  function togetherGuestAbortSelfDj(stopOwn) {
    const was = together.selfDj;
    const rev = Number(together.selfDjRev) || 0;
    clearInterval(together.djSyncTimer);
    together.djSyncTimer = 0;
    together.selfDj = false;
    together.djQueueSig = '';
    if (!was) return;
    // v2.11：带代次的停止消息，丢包或乱序时旧 dj-state 不会让房主重新进入房客 DJ
    try { sendTogetherCmd({ t: 'dj-stop', reason: 'ended', rev }); } catch (e) {}
    try { sendTogetherCmd({ t: 'dj-state', stop: true, rev }); } catch (e) {}
    let silentTrack = null;
    try { silentTrack = (together.silentStream || makeSilentStream()).getAudioTracks()[0]; } catch (e) {}
    if (silentTrack) togetherGuestReplaceOutTrack(silentTrack);
    try { togetherStopCaptureLocal(); } catch (e) {}
    if (together.captureActive) {
      together.captureActive = false;
      try { NF.call('togetherCapture', { action: 'stop' }).catch(() => {}); } catch (e) {}
    }
    if (stopOwn) {
      try { NF.call('player', { action: 'control', cmd: 'pause' }).catch(() => {}); } catch (e) {}
      player.status = 'paused';
      updatePlayerUI();
    }
    updateTogetherLive();
    updateTogetherSubtitles();
    if (openSheetId === 'sheetTogether') renderTogetherSheet();
  }
  function togetherGuestOnDjCmd(msg) {
    if (together.role !== 'guest' || !together.selfDj || !msg) return;
    const c = String(msg.cmd || '');
    const delay = (fn, t) => setTimeout(() => { try { fn(); } catch (e) {} }, t || 160);
    if (c === 'toggle' || c === 'play' || c === 'pause') {
      const want = c === 'toggle' ? player.status !== 'playing' : (c === 'play');
      if (want) {
        try { NF.call('player', { action: 'control', cmd: 'play' }).catch(() => {}); } catch (e) {}
        player.status = 'playing';
      } else {
        try { NF.call('player', { action: 'control', cmd: 'pause' }).catch(() => {}); } catch (e) {}
        player.status = 'paused';
      }
      updatePlayerUI();
      delay(() => togetherGuestDjSendState(), 140);
    } else if (c === 'seek') {
      const dur = Number(player.duration) || 0;
      let pos = Math.max(0, Number(msg.pos) || 0) * 1000;
      if (dur > 0) pos = Math.min(pos, dur);
      player.position = pos;
      try { NF.call('player', { action: 'control', cmd: 'seek', value: Math.round(pos) }).catch(() => {}); } catch (e) {}
      updatePlayerUI();
      updateActiveLyric(pos);
      delay(() => togetherGuestDjSendState(), 140);
    } else if (c === 'next') {
      nextAction();
      delay(() => togetherGuestDjSendState(), 600);
    } else if (c === 'prev') {
      prevAction();
      delay(() => togetherGuestDjSendState(), 600);
    } else if (c === 'playAt') {
      // v2.11：房主转发其他听众/DJ 自己的歌单点播
      const idx = Number(msg.index);
      if (!Number.isInteger(idx) || idx < 0 || idx >= player.queue.length) return;
      if (idx === player.index) {
        if (player.status !== 'playing') {
          try { NF.call('player', { action: 'control', cmd: 'play' }).catch(() => {}); } catch (e) {}
          player.status = 'playing';
          updatePlayerUI();
        }
        delay(() => togetherGuestDjSendState(), 140);
      } else {
        playQueueAt(player.queue.slice(), idx);
        delay(() => togetherGuestDjSendState(), 650);
      }
    } else if (c === 'restart') {
      seekTo(0);
    }
  }
  async function togetherGuestPlayOwn(list, startIndex, opts) {
    if (together.role !== 'guest') return;
    const st = togetherSettings(together.settings);
    if (!st.allowGuestSongs) {
      toast('房主未开启「允许听众播放自己的歌」', 2200);
      return;
    }
    if (together.hostOffline || !together.connected) { toast('与房主的连接已断开，无法播放', 2000); return; }
    if (together.djBusy) return;
    together.djBusy = true;
    try {
      let stream = together.captureStream;
      let tr = stream && stream.getAudioTracks ? stream.getAudioTracks()[0] : null;
      if (!tr || tr.readyState === 'ended') {
        toast('正在准备共享本机声音，请允许录音权限…', 1800);
        await togetherPrepareCapture(180000);
        stream = together.captureStream;
        tr = stream && stream.getAudioTracks ? stream.getAudioTracks()[0] : null;
      }
      if (!tr) throw new Error('无法获取本机音频采集');
      togetherGuestReplaceOutTrack(tr);
      together.selfDj = true;
      together.selfDjRev = (Number(together.selfDjRev) || 0) + 1;
      try {
        const a = together.audio || $('#tgAudio');
        if (a) a.pause();
      } catch (e) {}
      await playQueueAt(list, startIndex, opts);
      if (player.status === 'error') {
        togetherGuestAbortSelfDj(true);
        return;
      }
      togetherGuestDjSendState();
      togetherGuestStartDjSync();
      updateTogetherLive();
      updateTogetherSubtitles();
      if (openSheetId === 'sheetTogether') renderTogetherSheet();
      toast('正在播放你的歌，房间内会同步听到', 2000);
    } catch (e) {
      const msg = (e && e.message) || '无法播放自己的歌';
      togetherGuestAbortSelfDj(true);
      toast(msg, 2600);
    } finally {
      together.djBusy = false;
    }
  }
  /* ---- v2.11：听众操作确认重试、静默同步与 DJ 歌单共享 ---- */
  function togetherSelfQueueView() {
    const list = Array.isArray(player.queue) ? player.queue : [];
    const total = list.length;
    const cur = total ? Math.max(0, Math.min(total - 1, Number(player.index) || 0)) : -1;
    if (!total) return { share: true, index: -1, base: 0, total: 0, songs: [] };
    const base = Math.max(0, Math.min(cur - 15, Math.max(0, total - 60)));
    const songs = list.slice(base, base + 60).map((song, i) => Object.assign(togetherSanitizeSong(song), { index: base + i }));
    return { share: true, index: cur, base, total, songs };
  }
  function togetherGuestQueuePayload() {
    const st = togetherSettings(together.settings);
    if (!st.shareQueue) return { share: false, index: -1, base: 0, total: 0, songs: [] };
    return togetherSelfQueueView();
  }
  function togetherSelfQueueSig() {
    const list = Array.isArray(player.queue) ? player.queue : [];
    return (Number(player.index) || 0) + '|' + list.length + '|' + list.map((x) => (x && x.uid) || '').join('|');
  }
  function togetherNormalizeQueuePayload(q) {
    if (!q || typeof q !== 'object') return null;
    const songs = Array.isArray(q.songs) ? q.songs.slice(0, 80).map((s) => {
      const safe = togetherSanitizeSong(s || {});
      safe.index = Number.isFinite(Number(s && s.index)) ? Number(s.index) : 0;
      return safe;
    }) : [];
    if (q.share === false || !songs.length) return { share: false, index: -1, base: 0, total: 0, songs: [] };
    const idx = Number(q.index);
    return {
      share: true,
      index: Number.isFinite(idx) ? idx : -1,
      base: Math.max(0, Number(q.base) || 0),
      total: Math.max(songs.length, Number(q.total) || songs.length),
      songs
    };
  }
  function togetherGuestCmdSatisfied(p, ts) {
    if (!p || !ts) return false;
    const song = ts.song || null;
    if (p.cmd === 'pause') return !!song && !ts.playing;
    if (p.cmd === 'play') return !!song && !!ts.playing;
    if (p.cmd === 'seek') return Math.abs((Number(ts.position) || 0) - (Number(p.pos) || 0)) < 4;
    return false;
  }
  function togetherGuestRestoreFromState() {
    if (together.role !== 'guest' || together.selfDj || !together.connected) return;
    const st = together.guestBaseState || together.state;
    if (!st || !st.song) return;
    together.state = Object.assign({}, st);
    together.recvAt = Date.now();
    const playing = !!st.playing && !together.hostOffline;
    player.status = playing ? 'playing' : 'paused';
    let pos = togetherPositionMs();
    const dur = player.duration || 0;
    if (dur > 0) pos = Math.max(0, Math.min(pos, dur));
    player.position = pos;
    driveTogetherAudio(playing);
    updatePlayerUI();
    updateActiveLyric(pos);
    updateTogetherLive();
  }
  function togetherGuestClearPendingCmd(showTip) {
    const p = together.pendingCmd;
    if (!p) return;
    clearTimeout(p.timer);
    together.pendingCmd = null;
    if (showTip) {
      toast('操作没有送达房主，正在重新同步', 2000);
      if (together.role === 'guest' && together.conn && together.conn.open) {
        try { together.conn.send({ t: 'sync-req' }); } catch (e) {}
      }
      togetherGuestRestoreFromState();
    }
  }
  function togetherGuestSchedulePending(p) {
    if (!p || together.pendingCmd !== p) return;
    clearTimeout(p.timer);
    p.timer = setTimeout(() => {
      if (together.pendingCmd !== p) return;
      if (Date.now() - p.at > TG_CMD_TTL_MS || p.attempts >= 5) {
        togetherGuestClearPendingCmd(true);
        return;
      }
      if (together.role !== 'guest' || !together.connected || together.hostOffline || !together.conn || !together.conn.open) {
        togetherGuestSchedulePending(p);
        return;
      }
      if (p.acked) { togetherGuestSchedulePending(p); return; }
      p.attempts++;
      const msg = { t: 'cmd', id: p.id, cmd: p.cmd };
      if (p.cmd === 'seek') msg.pos = p.pos;
      if (!sendTogetherCmd(msg)) { togetherGuestSchedulePending(p); return; }
      togetherGuestSchedulePending(p);
    }, TG_CMD_RETRY_MS);
  }
  function togetherGuestSendControl(cmd, extra) {
    if (together.role !== 'guest' || together.selfDj) return false;
    if (!together.connected || together.hostOffline || !together.conn || !together.conn.open) {
      toast('与房主的连接尚未准备好，请稍后再试', 1800);
      return false;
    }
    const c = String(cmd || '');
    const retryable = c === 'play' || c === 'pause' || c === 'seek';
    if (retryable && together.pendingCmd) togetherGuestClearPendingCmd(false);
    const id = 'c' + Date.now().toString(36) + '-' + (++together.cmdSeq);
    const st = together.state;
    const p = { id, cmd: c, at: Date.now(), attempts: 1, timer: 0, acked: false, uid: st && st.song ? String(st.song.uid) : '', pos: 0 };
    const msg = { t: 'cmd', id, cmd: c };
    if (extra) Object.assign(msg, extra);
    if (retryable) {
      if (st) {
        if (!together.guestBaseState) together.guestBaseState = st;
        const cur = Object.assign({}, st);
        const curPos = togetherPositionMs();
        if (c === 'play' || c === 'pause') {
          const want = c === 'play';
          cur.position = curPos / 1000;
          cur.playing = want;
          cur.ts = togetherHostNowMs();
          together.state = cur;
          together.recvAt = Date.now();
          player.status = want ? 'playing' : 'paused';
          player.position = curPos;
          driveTogetherAudio(want && !together.hostOffline);
          updatePlayerUI();
          updateCurrentMarkers();
          refreshSearchCurrent();
          updateActiveLyric(player.position);
          updateTogetherLive();
        } else if (c === 'seek') {
          p.pos = Math.max(0, Number(extra && extra.pos) || 0);
          msg.pos = p.pos;
          cur.position = p.pos;
          cur.ts = togetherHostNowMs();
          together.state = cur;
          together.recvAt = Date.now();
          player.position = p.pos * 1000;
          updatePlayerUI();
          updateActiveLyric(player.position);
          updateTogetherLive();
        }
      } else if (c === 'seek') {
        p.pos = Math.max(0, Number(extra && extra.pos) || 0);
        msg.pos = p.pos;
      }
      together.pendingCmd = p;
      togetherGuestSchedulePending(p);
    }
    const ok = sendTogetherCmd(msg);
    if (!ok) {
      if (retryable && together.pendingCmd === p) togetherGuestClearPendingCmd(true);
      else toast('发送失败，请检查网络后重试', 1800);
      return false;
    }
    return true;
  }
  function applyTogetherState(ts) {
    if (together.role !== 'guest' || !ts || typeof ts !== 'object') return;
    const rev = Number(ts.rev) || 0;
    if (rev && rev < (Number(together.rev) || 0)) return;
    if (rev) together.rev = rev;
    const wasConnected = together.connected;
    const wasReconnect = !wasConnected && !!together.everConnected;
    clearTimeout(together.joinTimer);
    together.joinTimer = 0;
    clearTimeout(together.reconnectTimer);
    together.reconnectTimer = 0;
    together.connected = true;
    together.everConnected = true;
    clearTimeout(together.selfDjGraceTimer); together.selfDjGraceTimer = 0;
    saveTogetherRoom(together.room);
    together.joining = false;
    together.reconnecting = false;
    if (!(together.connEstablishedAt && Date.now() - together.connEstablishedAt < 8000 && (Number(together.reconnectAttempt) || 0) > 3)) {
      together.reconnectAttempt = 0;
    }
    together.hostOffline = false;
    together.lastSeen = Date.now();
    together.lastStateAt = Date.now();
    // v2.11：保存房主权威快照，待确认操作失败时用它恢复，而不是用乐观状态
    together.guestBaseState = ts;
    // v2.11：等待房主确认期间，旧快照不能把播放状态/进度拉回去
    const pending = together.pendingCmd;
    if (pending) {
      if (pending.uid && ts.song && String(ts.song.uid) !== String(pending.uid)) {
        togetherGuestClearPendingCmd(false);
      } else if (togetherGuestCmdSatisfied(pending, ts)) {
        togetherGuestClearPendingCmd(false);
      } else if (pending.cmd === 'play' || pending.cmd === 'pause') {
        ts = Object.assign({}, ts, { playing: pending.cmd === 'play' });
      } else if (pending.cmd === 'seek') {
        ts = Object.assign({}, ts, { position: pending.pos, ts: togetherHostNowMs() });
      }
    }
    together.state = ts;
    together.recvAt = Date.now();
    together.settings = togetherSettings(ts.settings || together.settings);
    if (Array.isArray(ts.members)) together.members = ts.members.slice(0, 20);
    if (ts.host && typeof ts.host === 'object') {
      const hn = String(ts.host.name || ts.host.nickname || '').trim();
      if (hn) together.hostName = hn;
    }
    // v2.10：我自己正在播放歌曲当 DJ 时，只同步房间信息/成员/设置，不用房主状态覆盖本地播放
    if (together.selfDj) {
      const st = togetherSettings(together.settings);
      if (!st.allowGuestSongs) {
        togetherGuestAbortSelfDj(true);
        toast('房主已关闭「允许听众播放自己的歌」', 2200);
      } else if (Date.now() - (Number(together.lastDjSendAt) || 0) > 1500) {
        // 限频补发，避免与房主状态广播互相触发形成高频往返
        togetherGuestDjSendState();
      }
      if (!wasConnected) {
        if (together.transport) together.prefTransport = together.transport;
        together.status = '';
        together.statusType = '';
        updateTogetherSubtitles();
        if (openSheetId === 'sheetTogether') renderTogetherSheet();
        toast(wasReconnect ? '已重新连接房主' : '已连接房主，开始一起听', 2000);
      } else {
        updateTogetherLive();
        updateTogetherSubtitles();
        if (openSheetId === 'sheetTogether' && !$('#tgLive')) renderTogetherSheet();
      }
      return;
    }
    const song = ts.song;
    const rawDur = Number(ts.duration) || (song ? Number(song.duration) || 0 : 0);
    const durMs = rawDur > 10000 ? rawDur : rawDur * 1000;
    const playing = !!ts.playing;
    if (!song) {
      player.queue = [];
      player.index = -1;
      player.status = 'idle';
      player.position = 0;
      player.duration = 0;
      updateNowPlayingTrack(null);
      updatePlayerUI();
      resetLyrics();
      updateCurrentMarkers();
      refreshSearchCurrent();
      driveTogetherAudio(false);
    } else {
      const t = togetherTrackFromSong(song, durMs);
      const cur = currentTrack();
      const changed = !cur || cur.uid !== t.uid;
      if (changed) {
        player.queue = [t];
        player.index = 0;
        player.mode = 1;
        player.duration = durMs || Number(t.duration) || 0;
        player.errorSeq = 0;
        player.pendingUid = '';
        player.pendingUntil = 0;
        player.nativeTrackId = '';
        regTrack(t);
        enterHasTrack(t);
        loadLyrics(t);
        updateNowPlayingTrack(t);
        updateCurrentMarkers();
        refreshSearchCurrent();
      } else {
        Object.assign(cur, t);
        if (durMs > 0) player.duration = durMs;
      }
      player.status = playing && !together.hostOffline ? 'playing' : 'paused';
      player.position = togetherPositionMs();
      updatePlayerUI();
      updateActiveLyric(player.position, changed);
      driveTogetherAudio(playing && !together.hostOffline);
    }
    if (!wasConnected) {
      if (together.transport) together.prefTransport = together.transport;
      together.status = '';
      together.statusType = '';
      updateTogetherSubtitles();
      if (openSheetId === 'sheetTogether') renderTogetherSheet();
      toast(wasReconnect ? '已重新连接房主' : '已连接房主，开始一起听', 2000);
    } else {
      updateTogetherLive();
      updateTogetherSubtitles();
      if (openSheetId === 'sheetTogether' && !$('#tgLive')) renderTogetherSheet();
    }
  }
  function togetherHelloPayload() {
    const idm = identityMgrAndroid && identityMgrAndroid.identity ? identityMgrAndroid.identity : null;
    return {
      t: 'hello',
      from: { id: together.selfId, name: together.selfName, uid: idm ? String(idm.identityId || '') : '', deviceId: idm ? String(idm.deviceId || '') : '' },
      passHash: together.roomPassHash || ''
    };
  }
  function togetherOnData(msg) {
    if (!msg || typeof msg !== 'object') return;
    together.lastHostMsgAt = Date.now();
    if (msg.t === 'welcome' || msg.t === 'state') {
      if (msg.t === 'welcome') {
        if (msg.host && msg.host.name) together.hostName = String(msg.host.name);
        if (msg.queue) togetherApplyQueue(msg.queue, true);
      }
      if (msg.state) applyTogetherState(msg.state);
      setTimeout(androidFlushOfflineNext, 240);
      return;
    }
    if (msg.t === 'queue') {
      togetherApplyQueue(msg.q, false);
      updateTogetherLive();
      if (openSheetId === 'sheetTogether' && !$('#tgLive')) renderTogetherSheet();
      return;
    }
    if (msg.t === 'pong') { togetherApplyPong(msg); return; }
    if (msg.t === 'cmd-ack') {
      const p = together.pendingCmd;
      if (p && (!msg.id || msg.id === p.id)) p.acked = true;
      return;
    }
    if (msg.t === 'denied') {
      const p = together.pendingCmd;
      if (p && (!msg.id || msg.id === p.id)) togetherGuestClearPendingCmd(false);
      toast(msg.reason || '房主未允许该操作', 2200);
      return;
    }
    if (msg.t === 'kicked') { androidEndGuestNoReconnect((msg && msg.reason) || '你已被房主移出房间', true); return; }
    if (msg.t === 'room-locked') { androidEndGuestNoReconnect('房间已开启锁定，暂不接受新成员加入', false); return; }
    if (msg.t === 'room-auth-fail') { androidEndGuestNoReconnect((msg && msg.reason) || '房间密码不正确，请输入正确密码后重试', false); return; }
    if (msg.t === 'room-auth-required') { together.status = '正在验证房间密码…'; return; }
    if (msg.t === 'bye') { endTogether('房主已关闭一起听房间'); return; }
    if (msg.t === 'busy') { endTogether((msg && msg.msg) || '房间人数已满'); return; }
    if (msg.t === 'host-empty') { toast('房主还没有开始播放歌曲，稍等片刻', 2200); return; }
    if (msg.t === 'dj-cmd') { togetherGuestOnDjCmd(msg); return; }
    if (msg.t === 'dj-stop') {
      if (together.selfDj) {
        togetherGuestAbortSelfDj(true);
        toast(msg.reason === 'replaced' ? '房主已安排其他听众播放' : '房主已结束你的播放，切回房主音乐', 2200);
      }
      return;
    }
    if (msg.t === 'dj-denied') { toast(msg.reason || '房主未开启允许听众播放自己的歌', 2200); return; }
  }
  function androidEndGuestNoReconnect(reason, kickedFlag) {
    endTogether(reason || '');
    together.kicked = !!kickedFlag;
    together.intentionalClose = true;
    together.status = reason || '';
    together.statusType = reason ? 'err' : '';
    updateTogetherSubtitles();
    if (openSheetId === 'sheetTogether') renderTogetherSheet();
  }
  function scheduleTogetherRetry(reason) {
    if (together.role !== 'guest' || together.kicked || together.intentionalClose) return;
    clearTimeout(together.joinTimer);
    together.joinTimer = 0;
    clearTimeout(together.reconnectTimer);
    together.reconnectTimer = 0;
    stopTogetherPing();
    if (together.selfDj) {
      clearTimeout(together.selfDjGraceTimer);
      const seqDj = together.seq;
      together.selfDjGraceTimer = setTimeout(() => {
        if (together.role === 'guest' && together.selfDj && !together.connected && together.seq === seqDj) {
          togetherGuestAbortSelfDj(true);
          toast('15 秒内未恢复连接，已停止听众 DJ 播放', 2600);
        }
      }, 15000);
    }
    together.connected = false;
    together.joining = false;
    together.reconnecting = true;
    together.hostOffline = false;
    together.hasStream = false;
    closeTogetherLink(false);
    try { const a = together.audio || $('#tgAudio'); if (a) a.pause(); } catch (e) {}
    const reconnectPlan = TogetherTransport.computeReconnectPlan(Number(together.reconnectAttempt) || 0, TG_RECONNECT_MAX);
    const delay = reconnectPlan.delay;
    together.reconnectAttempt = reconnectPlan.nextAttempt;
    together.status = TogetherTransport.reconnectStatusText(together.reconnectAttempt, reconnectPlan.slowKeepAlive, reason);
    together.statusType = '';
    const seq = together.seq;
    together.reconnectTimer = setTimeout(() => {
      if (together.role === 'guest' && together.seq === seq) connectTogetherGuest(seq, true);
    }, delay);
    updateTogetherSubtitles();
    if (openSheetId === 'sheetTogether') renderTogetherSheet();
  }
  function handleTogetherDrop(reason) {
    if (together.role !== 'guest' || together.kicked || together.intentionalClose) return;
    if (together.reconnecting) return;
    together.reconnecting = true;
    together.connected = false;
    together.hostOffline = false;
    scheduleTogetherRetry(reason || '与房主的连接已断开，正在重新连接…');
  }
function togetherRandomSig() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let s = 'G';
    for (let i = 0; i < 8; i++) s += chars.charAt(Math.floor(Math.random() * chars.length));
    return s;
  }
  function togetherConnShim(peerId) {
    const listeners = { open: [], data: [], close: [], error: [] };
    let dc = null;
    const conn = {
      isShim: true, open: false, _dc: null, peer: peerId || '',
      on(ev, fn) { (listeners[ev] || (listeners[ev] = [])).push(fn); return conn; },
      _emit(ev, arg) { (listeners[ev] || []).slice().forEach((fn) => { try { fn(arg); } catch (e) {} }); },
      send(obj) {
        if (dc && dc.readyState === 'open') { try { dc.send(JSON.stringify(obj)); return true; } catch (e) {} }
        return false;
      },
      close() { try { if (dc) dc.close(); } catch (e) {} try { conn.open = false; } catch (e) {} },
      _bind(channel) {
        dc = channel; conn._dc = channel;
        const opened = () => { if (conn.open) return; conn.open = true; conn._emit('open'); };
        if (channel.readyState === 'open') setTimeout(opened, 0);
        channel.onopen = opened;
        channel.onmessage = (ev) => {
          let msg = null;
          try { msg = typeof ev.data === 'string' ? JSON.parse(ev.data) : null; } catch (e) { return; }
          if (msg) conn._emit('data', msg);
        };
        let closedOnce = false;
        channel.onclose = () => { if (closedOnce) return; closedOnce = true; conn.open = false; conn._emit('close'); };
        channel.onerror = (e) => { conn._emit('error', e); };
      }
    };
    return conn;
  }
  function connectTogetherGuest(seq, isReconnect) {
    if (together.role !== 'guest' || together.seq !== seq) return;
    closeTogetherLink(false);
    const attempt = (Number(together.attempt) || 0) + 1;
    const linkGen = together.linkGen;
    together.attempt = attempt;
    clearTimeout(together.joinTimer); together.joinTimer = 0;
    together.connected = false;
    together.joining = !isReconnect && !together.everConnected ? true : together.joining;
    together.reconnecting = !!isReconnect || !!together.everConnected;
    together.hasStream = false;
    together.status = isReconnect ? (together.status || '正在重新连接房主…') : '正在连接房主…';
    together.statusType = '';
    const isCur = () => together.role === 'guest' && together.seq === seq && together.attempt === attempt;
    let order = together.prefTransport === 'peerjs' ? ['peerjs', 'mqtt'] : ['mqtt', 'peerjs'];
    const hasPeer = typeof window.Peer === 'function';
    const hasMqtt = !!(window.TgSignal && typeof window.TgSignal.openRoom === 'function');
    order = order.filter((k) => (k === 'peerjs' ? hasPeer : hasMqtt));
    let idx = 0, finished = false, cleanup = null, lastFail = '', sawNoRoom = false;
    const failAll = () => {
      if (finished) return;
      finished = true;
      clearTimeout(together.joinTimer); together.joinTimer = 0;
      if (cleanup) { try { cleanup(); } catch (e) {} cleanup = null; }
      together.conn = null;
      if (!isCur()) return;
      let msg = lastFail || (together.everConnected ? '连接超时，正在自动重试…' : '暂未连上房主，正在自动重试（请确认房间码正确且房主在线）…');
      if (sawNoRoom && !together.everConnected) msg = '暂未找到房主房间，正在持续重试（请核对房间码）…';
      scheduleTogetherRetry(msg);
    };
    const tryNext = (prevMsg) => {
      if (finished || !isCur() || together.connected) return;
      if (prevMsg) {
        if (prevMsg.indexOf('找不到这个房间') >= 0) sawNoRoom = true;
        lastFail = prevMsg;
      }
      if (cleanup) { try { cleanup(); } catch (e) {} cleanup = null; }
      if (idx >= order.length) { failAll(); return; }
      const kind = order[idx++];
      if (idx > 1) {
        together.status = kind === 'mqtt'
          ? 'PeerJS 备用通道未通，切回公共信令直连（MQTT + HTTPS）…'
          : '公共信令直连暂未通，正在尝试 PeerJS 备用通道…';
        together.statusType = '';
        updateTogetherSubtitles();
        if (openSheetId === 'sheetTogether') renderTogetherSheet();
      }
      try {
        cleanup = kind === 'peerjs'
          ? tryTogetherGuestPeer(seq, attempt, linkGen, isReconnect, (m) => tryNext(m))
          : tryTogetherGuestMqtt(seq, attempt, linkGen, isReconnect, (m) => tryNext(m));
      } catch (e) {
        lastFail = '连接失败：' + ((e && e.message) || '未知错误');
        tryNext(lastFail);
      }
    };
    together.joinTimer = setTimeout(() => {
      if (finished || !isCur() || together.connected) return;
      together.guestFailCount = (together.guestFailCount || 0) + 1;
      failAll();
    }, together.everConnected ? 42000 : 52000);
    tryNext();
    updateTogetherSubtitles();
    if (openSheetId === 'sheetTogether') renderTogetherSheet();
  }
  function tryTogetherGuestPeer(seq, attempt, linkGen, isReconnect, onFail) {
    const hostId = 'fairylisten-v1-' + together.room;
    together.transport = 'peerjs';
    let peer = null, conn = null, call = null, deadline = 0, settled = false, done = false;
    const isCur = () => together.role === 'guest' && together.seq === seq && together.attempt === attempt;
    const cleanup = () => {
      if (done) return;
      done = true;
      clearTimeout(deadline); deadline = 0;
      if (together.peer === peer) together.peer = null;
      if (together.conn === conn) together.conn = null;
      if (together.call === call) together.call = null;
      try { if (conn) conn.close(); } catch (e) {}
      try { if (call) call.close(); } catch (e) {}
      try { if (peer) peer.destroy(); } catch (e) {}
    };
    const fail = (msg) => {
      if (done || !isCur()) return;
      if (settled) { if (together.connected) handleTogetherDrop(msg); return; }
      together.guestFailCount = (together.guestFailCount || 0) + 1;
      settled = true;
      cleanup();
      onFail(msg);
    };
    try { peer = new window.Peer(undefined, togetherIceOptions()); }
    catch (e) {
      const t = setTimeout(() => onFail('直连线路初始化失败，正在切换备用线路…'), 0);
      return () => clearTimeout(t);
    }
    together.peer = peer;
    together.conn = null;
    together.call = null;
    deadline = setTimeout(() => {
      if (done || settled || together.connected) return;
      settled = true;
      cleanup();
      onFail(isReconnect ? '直连线路超时，正在切换备用线路…' : '直连线路未通，正在切换备用线路…');
    }, 20000);
    peer.on('open', () => {
      if (done || settled || !isCur()) return;
      try {
        const c = peer.connect(hostId, { reliable: true });
        conn = c;
        together.conn = c;
        c.on('open', () => {
          if (done || settled || !isCur() || together.conn !== c) return;
          settled = true;
          clearTimeout(deadline); deadline = 0;
          try { c.send(togetherHelloPayload()); } catch (e) {}
          together.status = isReconnect && together.everConnected ? '已连接信令，正在恢复同步…' : '已连接信令，等待房主同步…';
          updateTogetherSubtitles();
          if (openSheetId === 'sheetTogether') renderTogetherSheet();
          startTogetherPing(seq, linkGen);
        });
        c.on('data', (msg) => {
          if (done || !isCur() || together.conn !== c || together.kicked || together.intentionalClose) return;
          togetherOnData(msg);
        });
        c.on('close', () => {
          if (done || !isCur() || together.conn !== c || together.kicked || together.intentionalClose) return;
          together.conn = null;
          stopTogetherPing();
          if (together.connected) {
            const pc = together.call && together.call.peerConnection;
            const ice = pc && (pc.iceConnectionState || pc.connectionState);
            if (ice === 'connected' || ice === 'completed') {
              together.status = '控制信道短暂波动，音乐保持播放…';
              if (openSheetId === 'sheetTogether') renderTogetherSheet();
              const closeGen = (Number(together.linkGen) || 0);
              setTimeout(() => {
                if (done || !isCur() || together.kicked || together.intentionalClose || together.conn) return;
                if ((Number(together.linkGen) || 0) !== closeGen) return;
                handleTogetherDrop('与房主的连接已断开，正在重新连接…');
              }, 6500);
              return;
            }
            handleTogetherDrop('与房主的连接已断开，正在重新连接…');
            return;
          }
          settled = true;
          cleanup();
          if (together.everConnected) scheduleTogetherRetry('与房主的连接中断，正在重试…');
          else onFail('与直连信令的连接中断，正在切换备用线路…');
        });
        c.on('error', () => {});
        const stream = together.silentStream || makeSilentStream();
        if (stream) {
          const cl = peer.call(hostId, stream, { sdpTransform: togetherLowLatencySdp });
          call = cl;
          together.call = cl;
          if (cl) {
            togetherTuneCall(cl);
            cl.on('stream', (remote) => {
              if (done || !isCur() || together.call !== cl) return;
              together.hasStream = true;
              together.audioBlocked = false;
              const a = ensureTogetherAudio();
              try { a.srcObject = remote; a.volume = 1; } catch (e) {}
              driveTogetherAudio(!!(together.connected && !together.hostOffline && together.state && together.state.playing));
              updateTogetherLive();
              if (openSheetId === 'sheetTogether' && !$('#tgLive')) renderTogetherSheet();
            });
            cl.on('error', () => {});
            cl.on('close', () => {
              if (done) return;
              if (together.call === cl) together.call = null;
              together.hasStream = false;
              updateTogetherLive();
            });
          }
        }
      } catch (e) {
        fail('直连线路连接出错，正在切换备用线路…');
      }
    });
    peer.on('error', (err) => {
      if (done || !isCur()) return;
      const type = err && err.type;
      if (settled) {
        if (together.connected) handleTogetherDrop(type === 'network' ? '信令连接中断，正在重新连接…' : '一起听连接出错，正在重新连接…');
        return;
      }
      let msg = type === 'peer-unavailable'
        ? '找不到这个房间：房间码不对，或房主已关闭房间'
        : type === 'network'
          ? '主信令服务器连接失败，正在切换备用线路…'
          : '直连线路出错（' + (type || '未知错误') + '），正在切换备用线路…';
      if (!together.everConnected && type === 'peer-unavailable') msg = '找不到这个房间：直连未找到房主，正在尝试备用线路…';
      settled = true;
      cleanup();
      onFail(msg);
    });
    return cleanup;
  }
  function tryTogetherGuestMqtt(seq, attempt, linkGen, isReconnect, onFail) {
    if (!(window.TgSignal && typeof window.TgSignal.openRoom === 'function')) {
      const t = setTimeout(() => onFail('公共信令组件不可用'), 0);
      return () => clearTimeout(t);
    }
    together.transport = 'mqtt';
    together.peer = null;
    together.call = null;
    const sig = togetherRandomSig();
    let bus = null, pc = null, conn = null, dc = null, deadline = 0, offerTimer = 0, done = false, settled = false, answerGot = false, offerSdp = '';
    let recovering = false, restartTimer = 0, restartResendTimer = 0, answerFailTimer = 0, noBrokerFailTimer = 0;
    const sentCands = [], seenLocalIce = new Set();
    const iceInbox = new TogetherTransport.IceCandidateInbox({ maxSeen: 500, maxPending: 160 });
    const isCur = () => together.role === 'guest' && together.seq === seq && together.attempt === attempt;
    const setSt = (s) => {
      if (done || !isCur() || !s || together.status === s) return;
      together.status = s;
      updateTogetherSubtitles();
      if (openSheetId === 'sheetTogether') renderTogetherSheet();
    };
    const pub = (obj) => { try { if (bus) bus.publish(obj); } catch (e) {} };
    const sendOffer = () => {
      if (done || settled || answerGot || !offerSdp || !bus || !isCur()) return;
      pub({ v: 1, room: together.room, from: 'g:' + sig, to: 'h', kind: 'offer', sdp: offerSdp, candidates: sentCands.slice(0, 64) });
    };
    const cleanup = () => {
      if (done) return;
      done = true;
      clearTimeout(deadline); deadline = 0;
      clearInterval(offerTimer); offerTimer = 0;
      clearTimeout(answerFailTimer); answerFailTimer = 0;
      clearTimeout(noBrokerFailTimer); noBrokerFailTimer = 0;
      clearTimeout(restartTimer); restartTimer = 0;
      clearInterval(restartResendTimer); restartResendTimer = 0;
      if (together.mqttBus === bus) together.mqttBus = null;
      if (together.mqttPc === pc) together.mqttPc = null;
      if (together.mqttGuestSig === sig) together.mqttGuestSig = '';
      if (together.conn === conn) together.conn = null;
      try { if (conn) conn.close(); } catch (e) {}
      if (pc) {
        try { pc.onicecandidate = null; pc.ontrack = null; pc.onconnectionstatechange = null; } catch (e) {}
        try { pc.close(); } catch (e) {}
      }
      try { if (bus) bus.close(); } catch (e) {}
    };
    const fail = (msg) => {
      if (done || !isCur()) return;
      if (settled) { if (together.connected) handleTogetherDrop(msg); return; }
      settled = true;
      cleanup();
      onFail(msg);
    };
    const addRemoteList = (list) => iceInbox.add(pc, list);
    const tryInPlaceRestart = () => {
      if (done || recovering || !together.connected || !pc || !bus || pc.connectionState === 'closed') return false;
      if (!dc || dc.readyState !== 'open') return false;
      recovering = true;
      setSt('网络波动，正在原地恢复跨网链路（保留当前播放）…');
      const doOffer = async () => {
        if (!recovering || done || !pc) return;
        try {
          const off = await pc.createOffer({ iceRestart: true });
          if (!recovering || done || !pc) return;
          await pc.setLocalDescription({ type: 'offer', sdp: togetherLowLatencySdp(off.sdp) });
          if (!recovering || done || !pc.localDescription) return;
          offerSdp = pc.localDescription.sdp;
          pub({ v: 1, room: together.room, from: 'g:' + sig, to: 'h', kind: 'offer', iceRestart: true, sdp: offerSdp, candidates: sentCands.slice(0, 64) });
        } catch (e) {}
      };
      doOffer();
      restartResendTimer = setInterval(() => {
        if (!recovering || done || !offerSdp) return;
        pub({ v: 1, room: together.room, from: 'g:' + sig, to: 'h', kind: 'offer', iceRestart: true, sdp: offerSdp, candidates: sentCands.slice(0, 64) });
      }, 3500);
      restartTimer = setTimeout(() => {
        if (!recovering || !isCur() || done) return;
        recovering = false;
        clearInterval(restartResendTimer); restartResendTimer = 0;
        if (together.connected) handleTogetherDrop('链路原地恢复超时，正在重新连接…');
      }, 14000);
      return true;
    };
    together.mqttGuestSig = sig;
    deadline = setTimeout(() => {
      if (done || settled) return;
      settled = true;
      cleanup();
      onFail(isReconnect ? '跨网重连暂未成功，正在自动重试…' : '信令或 NAT 穿透暂未成功，正在自动重试…');
    }, isReconnect ? 28000 : 45000);
    const guestMqttOpts = together.roomKey ? { topic: TogetherCore.secureRoomTopic(together.room, together.roomKey) } : undefined;
    const guestMqttHandlers = {
      onReady: () => {
        if (done || settled || answerGot) return;
        setSt('公共信令总线已就绪，正在呼叫房主…');
        sendOffer();
      },
      onUp: () => { if (!done && !settled && !answerGot) sendOffer(); },
      onMessage: (msg) => {
        if (done || !isCur() || !msg || msg.v !== 1) return;
        if (String(msg.room || '').toUpperCase() !== together.room) return;
        if (String(msg.from || '') !== 'h') return;
        if (String(msg.to || '') !== 'g:' + sig) return;
        if (msg.kind === 'bye') {
          if (settled) return;
          settled = true; cleanup();
          endTogether('房主已关闭一起听房间');
          return;
        }
        if (msg.kind === 'busy') {
          if (settled) return;
          settled = true; cleanup();
          endTogether(msg.msg || '房间人数已满');
          return;
        }
        if (msg.kind === 'room-locked') {
          if (settled) return;
          settled = true; cleanup();
          androidEndGuestNoReconnect('房间已开启锁定，暂不接受新成员加入', false);
          return;
        }
        if (msg.kind === 'answer') {
          if (!pc || pc.signalingState !== 'have-local-offer') return;
          const extraCands = Array.isArray(msg.candidates) ? msg.candidates : [];
          pc.setRemoteDescription({ type: 'answer', sdp: msg.sdp }).then(() => {
            if (done || !pc || !isCur()) return;
            if (!recovering) {
              answerGot = true;
              clearInterval(offerTimer); offerTimer = 0;
            }
            iceInbox.flush(pc);
            addRemoteList(extraCands);
            if (!together.connected) setSt('已收到房主应答，正在跨运营商打洞 / 建立 TURN 中继…');
          }).catch(() => {
            if (done || !isCur()) return;
            settled = true; cleanup();
            onFail('信令协商异常，正在重试…');
          });
          return;
        }
        if (msg.kind === 'ice') {
          const list = Array.isArray(msg.candidates) && msg.candidates.length ? msg.candidates : (msg.candidate ? [msg.candidate] : []);
          addRemoteList(list);
        }
      },
      onUnavailable: () => {
        if (done || settled || answerGot || together.connected) return;
        setSt('MQTT 公共总线在当前网络连接受阻，准备切换 PeerJS 直连…');
        clearTimeout(noBrokerFailTimer);
        noBrokerFailTimer = setTimeout(() => {
          if (done || settled || answerGot || together.connected || !isCur()) return;
          fail('MQTT 公共信令受阻，正在切换 PeerJS 直连…');
        }, 1200);
      },
      onDown: () => {}
    };
    if (together.roomKey) {
      const mTopic = guestMqttOpts.topic;
      guestMqttHandlers.encrypt = (obj) => TogetherCore.encryptJsonEnvelope(together.roomKey, obj, mTopic);
      guestMqttHandlers.decrypt = (wire) => TogetherCore.decryptJsonEnvelope(together.roomKey, wire, mTopic);
      guestMqttHandlers.allowPlain = false;
    }
    bus = (window.TgSignal.openHybridRoom || window.TgSignal.openRoom)(together.room, guestMqttHandlers, guestMqttOpts);
    together.mqttBus = bus;
    const relayPolicy = !together.connected && ((together.guestFailCount || 0) % 2 === 1) ? 'relay' : null;
    if (relayPolicy) setSt('直连受阻，正在通过 TURN 中继线路连接…');
    try {
      pc = new RTCPeerConnection(togetherIceOptions(relayPolicy).config);
    } catch (e) {
      settled = true; cleanup();
      const t = setTimeout(() => onFail('WebRTC 初始化失败，正在重试…'), 0);
      return () => clearTimeout(t);
    }
    together.mqttPc = pc;
    try { togetherTunePcTimed(pc); } catch (e) {}
    conn = togetherConnShim();
    together.conn = conn;
    dc = pc.createDataChannel('tg', { ordered: true });
    conn._bind(dc);
    conn.on('open', () => {
      if (done || settled || !isCur() || together.conn !== conn) return;
      settled = true;
      clearTimeout(deadline); deadline = 0;
      recovering = false;
      clearTimeout(restartTimer); restartTimer = 0;
      clearInterval(restartResendTimer); restartResendTimer = 0;
      together.connEstablishedAt = Date.now();
      together.guestFailCount = 0;
      try { conn.send(togetherHelloPayload()); } catch (e) {}
      together.status = isReconnect && together.everConnected ? '已重新连上房主，正在恢复同步…' : '跨网链路已建立，正在同步房间…';
      updateTogetherSubtitles();
      if (openSheetId === 'sheetTogether') renderTogetherSheet();
      startTogetherPing(seq, linkGen);
    });
    conn.on('data', (msg) => {
      if (done || !isCur() || together.conn !== conn || together.kicked || together.intentionalClose) return;
      togetherOnData(msg);
    });
    conn.on('close', () => {
      if (done || !isCur() || together.conn !== conn || together.kicked || together.intentionalClose) return;
      together.conn = null;
      stopTogetherPing();
      if (together.connected) { handleTogetherDrop('与房主的连接已断开，正在重新连接…'); return; }
      settled = true;
      cleanup();
      onFail('数据通道中断，正在重试…');
    });
    conn.on('error', () => {});
    pc.onicecandidate = (ev) => {
      if (done || !ev || !ev.candidate || !ev.candidate.candidate || !isCur()) return;
      const key = String(ev.candidate.candidate);
      if (seenLocalIce.has(key)) return;
      seenLocalIce.add(key);
      const cand = { candidate: ev.candidate.candidate, sdpMid: ev.candidate.sdpMid, sdpMLineIndex: ev.candidate.sdpMLineIndex };
      if (sentCands.length < 64) sentCands.push(cand);
      if (offerSdp && !answerGot) pub({ v: 1, room: together.room, from: 'g:' + sig, to: 'h', kind: 'ice', candidate: cand });
    };
    pc.ontrack = (ev) => {
      if (done || !isCur()) return;
      together.hasStream = true;
      together.audioBlocked = false;
      const a = ensureTogetherAudio();
      const remote = ev.streams && ev.streams[0] ? ev.streams[0] : new MediaStream([ev.track]);
      try { a.srcObject = remote; a.volume = 1; } catch (e) {}
      driveTogetherAudio(!!(together.connected && !together.hostOffline && together.state && together.state.playing));
      updateTogetherLive();
      if (openSheetId === 'sheetTogether' && !$('#tgLive')) renderTogetherSheet();
    };
    pc.onconnectionstatechange = () => {
      if (done || !pc || !isCur()) return;
      const st = pc.connectionState;
      if (st === 'connected' && recovering) {
        recovering = false;
        clearTimeout(restartTimer); restartTimer = 0;
        clearInterval(restartResendTimer); restartResendTimer = 0;
        setSt('跨网链路已原地恢复，同步保持正常。');
        setTimeout(() => { if (isCur() && together.connected && !together.hostOffline) { together.status = ''; updateTogetherSubtitles(); } }, 1800);
        return;
      }
      if (st === 'failed') {
        if (together.connected || settled) {
          if (!tryInPlaceRestart()) { if (settled) fail('与房主跨网链路已断开，正在重新连接…'); }
        } else {
          settled = true; cleanup(); onFail('跨网 ICE 打洞未成功，正在重试…');
        }
      }
    };
    const stream = together.silentStream || makeSilentStream();
    const track = stream && stream.getAudioTracks && stream.getAudioTracks()[0];
    if (track) { try { pc.addTrack(track, stream); } catch (e) {} }
    (async () => {
      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription({ type: 'offer', sdp: togetherLowLatencySdp(offer.sdp) });
        if (done || settled || !isCur() || !pc || !bus) return;
        offerSdp = pc.localDescription.sdp;
        sendOffer();
        offerTimer = setInterval(sendOffer, 3400);
        setSt(together.roomKey ? '正在发送加密连接请求，等待房主应答…' : '正在呼叫房主，等待房主应答…');
        clearTimeout(answerFailTimer);
        answerFailTimer = setTimeout(() => {
          if (done || settled || answerGot || together.connected || !isCur()) return;
          fail('15 秒内未收到房主应答，正在切换 PeerJS 直连线路…');
        }, 15000);
      } catch (e) {
        if (done || settled) return;
        settled = true; cleanup();
        onFail('连接请求构造失败，正在重试…');
      }
    })();
    return cleanup;
  }
  async function joinTogether(rawCode, opts) {
    opts = opts || {};
    if (together.role || together.joining || together.hostBusy) return;
    if (typeof window.Peer !== 'function' && !(window.TgSignal && typeof window.TgSignal.openRoom === 'function')) {
      setTogetherStatus('一起听组件未加载，请检查安装包是否完整', 'err');
      renderTogetherSheet();
      return;
    }
    const inv = TogetherCore.parseTogetherInvite(rawCode);
    const code = inv.room;
    if (code.length !== 6) {
      setTogetherStatus('请输入 6 位房间码，或粘贴邀请链接', 'err');
      return;
    }
    const passInp = document.getElementById('tgPassInputAndroid');
    const pwdRaw = opts.password != null ? String(opts.password) : (passInp ? String(passInp.value || '') : '');
    const roomKeyVal = opts.roomKey != null ? String(opts.roomKey || '') : (inv.key || '');
    const seq = ++together.seq;
    makeSilentStream();
    together.role = 'guest';
    together.room = code;
    together.roomKey = roomKeyVal;
    together.roomPassHash = pwdRaw && TogetherCore.isValidRoomPassword(pwdRaw) ? TogetherCore.hashRoomPassword(code, pwdRaw) : '';
    together.kicked = false;
    together.intentionalClose = false;
    together.clockEst = TogetherCore.createClockEstimator(8);
    together.connected = false;
    together.joining = true;
    together.everConnected = false;
    together.reconnecting = false;
    together.reconnectAttempt = 0;
    together.state = null;
    together.recvAt = 0;
    together.hostName = '';
    together.hasStream = false;
    together.audioBlocked = false;
    together.peer = null;
    together.conn = null;
    together.call = null;
    together.rev = 0;
    together.qRev = 0;
    together.queue = null;
    together.members = [];
    together.settings = Object.assign({}, TG_DEFAULT_SETTINGS);
    together.rtt = 0;
    together.clockOffset = 0;
    together.clockSynced = false;
    together.lastStateAt = 0;
    together.hostOffline = false;
    together.selfId = togetherSelfId();
    together.selfName = togetherSelfName();
    together.transport = '';
    together.prefTransport = '';
    together.attempt = 0;
    together.mqttBus = null;
    together.mqttPc = null;
    together.mqttGuestSig = '';
    together.status = '正在准备跨网络连接…';
    together.statusType = '';
    stopLocalForTogether();
    startTogetherTick();
    startTogetherWatchdog(seq);
    renderTogetherSheet();
    updateTogetherSubtitles();
    try {
      await ensureTogetherIce(true).catch(() => {});
      if (together.seq !== seq || together.role !== 'guest' || !together.joining) return;
      together.status = '正在连接房主…';
      connectTogetherGuest(seq, false);
    } catch (err) {
      if (together.role === 'guest' && together.seq === seq) endTogether((err && err.message) || '加入房间失败');
    }
  }

  /* ============================ 一起听房主端（v2.4） ============================ */
  // 手机端作为房主：原生 AudioPlaybackCapture 采集本机 MediaPlayer 输出 → 本地 PCM 流 → WebAudio → WebRTC 广播
  function togetherRandomCode(n = 6) {
    let out = '';
    try {
      const buf = new Uint32Array(n);
      crypto.getRandomValues(buf);
      for (let i = 0; i < n; i++) out += TG_ALPHABET[buf[i] % TG_ALPHABET.length];
    } catch (e) {
      for (let i = 0; i < n; i++) out += TG_ALPHABET[Math.floor(Math.random() * TG_ALPHABET.length)];
    }
    return out;
  }
  function togetherHostHelloGuests() {
    const out = [];
    if (together.guests && typeof together.guests.values === 'function') {
      for (const g of together.guests.values()) { if (g && g.hello) out.push(g); }
    }
    return out;
  }
  function togetherSanitizeSong(song, durMs) {
    if (!song) return null;
    const rawDur = Number(song.duration) || 0;
    return {
      uid: String(song.uid || ''),
      platform: String(song.platform || ''),
      id: String(song.id != null ? song.id : ''),
      title: String(song.title || ''),
      artist: String(song.artist || ''),
      album: String(song.album || ''),
      duration: Number(durMs) || (rawDur > 10000 ? rawDur : rawDur * 1000),
      cover: /^https?:\/\//i.test(String(song.cover || '')) ? String(song.cover) : ''
    };
  }
  /* ---- v2.10：听众 DJ（允许听众播放自己的歌，房主端转发与本地播放） ---- */
  function togetherHostDjPositionSec(d) {
    if (!d) return 0;
    const base = Math.max(0, Number(d.position) || 0);
    if (!d.playing) return base;
    const elapsed = Math.max(0, (Date.now() - (Number(d.ts) || Date.now())) / 1000);
    let dur = Number(d.duration) || 0;
    if (dur > 10000) dur = dur / 1000;
    if (!dur && d.song) {
      const sd = Number(d.song.duration) || 0;
      dur = sd > 10000 ? sd / 1000 : sd;
    }
    const pos = base + Math.min(elapsed, 30);
    return dur > 0 ? Math.max(0, Math.min(dur, pos)) : Math.max(0, pos);
  }
  function togetherHostDjRemoteTrack(d) {
    if (!d) return null;
    const g = together.guests && together.guests.get(d.peerId);
    let stream = g && g.remoteStream;
    if (!stream && String(d.peerId).indexOf('mqtt-') === 0 && together.mqttHostPcs) {
      const s = together.mqttHostPcs.get(String(d.peerId).slice(5));
      stream = s && s.remoteStream;
    }
    let tr = stream && stream.getAudioTracks ? stream.getAudioTracks()[0] : null;
    if (!tr && stream && stream.getTracks) {
      const all = stream.getTracks();
      for (const x of all) { if (x && x.kind === 'audio') { tr = x; break; } }
    }
    return tr && tr.readyState === 'live' ? tr : null;
  }
  function togetherHostOutgoingStream() {
    const d = together.guestDj;
    if (d) {
      const tr = togetherHostDjRemoteTrack(d);
      if (tr) return new MediaStream([tr]);
    }
    return together.captureStream || makeSilentStream();
  }
  function togetherHostReplaceOutTracks(track, excludePeerId) {
    if (!track || !together.guests) return;
    for (const [pid, g] of together.guests) {
      if (excludePeerId && pid === excludePeerId) continue;
      const pcs = [];
      const call = (together.calls && together.calls.get(pid)) || (g && g.call) || null;
      if (call && call.peerConnection) pcs.push(call.peerConnection);
      if (String(pid).indexOf('mqtt-') === 0 && together.mqttHostPcs) {
        const sess = together.mqttHostPcs.get(String(pid).slice(5));
        if (sess && sess.pc) pcs.push(sess.pc);
      }
      for (const pc of pcs) {
        try {
          for (const s of pc.getSenders()) {
            if (!s || !s.track || s.track.kind !== 'audio') continue;
            if (s.track === track) continue;
            try { const pr = s.replaceTrack(track); if (pr && pr.catch) pr.catch(() => {}); } catch (e) {}
          }
        } catch (e) {}
      }
    }
  }
  function togetherHostAttachDjAudio() {
    const d = together.guestDj;
    if (together.role !== 'host' || !d) return;
    const tr = togetherHostDjRemoteTrack(d);
    if (!tr) return;
    try {
      const a = ensureTogetherAudio();
      const cur = a.srcObject && a.srcObject.getAudioTracks ? a.srcObject.getAudioTracks()[0] : null;
      if (cur !== tr) {
        try { a.srcObject = new MediaStream([tr]); a.volume = 1; } catch (e) {}
      }
      togetherHostReplaceOutTracks(tr, d.peerId);
      if (d.playing) {
        if (a.paused) { const pr = a.play(); if (pr && pr.catch) pr.catch(() => {}); }
      } else {
        try { a.pause(); } catch (e) {}
      }
    } catch (e) {}
  }
  function togetherHostApplyDjSong(d, forceReload) {
    if (!d || !d.song) return;
    const raw = d.song;
    let durSec = Number(d.duration) || 0;
    if (durSec > 10000) durSec = durSec / 1000;
    if (durSec <= 0) {
      const sd = Number(raw.duration) || 0;
      durSec = sd > 10000 ? sd / 1000 : sd;
    }
    const durMs = Math.round(durSec * 1000);
    const song = togetherSanitizeSong(raw, durMs);
    const uid = song.uid || ('tg-dj:' + (d.peerId || '') + ':' + (song.title || ''));
    song.uid = uid;
    const t = togetherTrackFromSong(song, durMs);
    if (!t) return;
    t.uid = uid;
    const prev = currentTrack();
    const changed = !!forceReload || !prev || prev.uid !== uid;
    player.queue = [t];
    player.index = 0;
    player.mode = 1;
    player.duration = durMs || Number(t.duration) || 0;
    player.position = Math.round(togetherHostDjPositionSec(d) * 1000);
    player.status = d.playing ? 'playing' : 'paused';
    player.errorSeq = 0;
    player.pendingUid = '';
    player.pendingUntil = 0;
    player.pendingSeek = 0;
    player.nativeTrackId = '';
    regTrack(t);
    if (changed) {
      enterHasTrack(t);
      loadLyrics(t);
      updateNowPlayingTrack(t);
      updateCurrentMarkers();
      refreshSearchCurrent();
    }
    updatePlayerUI();
    updateActiveLyric(player.position, changed);
  }
  function togetherHostDjUpdatePlayback(d) {
    if (!d || !together.guestDj) return;
    const cur = currentTrack();
    if (cur && d.song && String(cur.uid) === String(d.song.uid || cur.uid)) {
      player.position = Math.round(togetherHostDjPositionSec(d) * 1000);
      const durMs = Math.round((Number(d.duration) > 10000 ? Number(d.duration) : (Number(d.duration) || 0) * 1000));
      if (durMs > 0) player.duration = durMs;
      player.status = d.playing ? 'playing' : 'paused';
      updatePlayerUI();
      updateActiveLyric(player.position, false);
    }
  }
  function togetherHostBeginGuestDj(g, msg) {
    if (together.role !== 'host' || !g || !msg || !msg.song) return;
    const st = togetherSettings(together.settings);
    if (!st.allowGuestSongs) {
      togetherHostSendToGuest(g, { t: 'dj-denied', reason: '房主未开启「允许听众播放自己的歌」' });
      return;
    }
    const prev = together.guestDj;
    if (prev && prev.peerId !== g.peerId) {
      const oldG = together.guests.get(prev.peerId);
      togetherHostSendToGuest(oldG, { t: 'dj-stop', reason: 'replaced' });
    }
    if (!together.hostHandover) {
      const cur = currentTrack();
      together.hostSaved = cur ? {
        queue: player.queue.slice(),
        index: player.index,
        position: Number(player.position) || 0,
        duration: Number(player.duration) || 0,
        status: player.status,
        mode: player.mode,
        wasPlaying: player.status === 'playing'
      } : null;
      together.hostHandover = true;
      try { NF.call('player', { action: 'control', cmd: 'pause' }).catch(() => {}); } catch (e) {}
    }
    let durSec = Number(msg.duration) || 0;
    if (durSec > 10000) durSec = durSec / 1000;
    if (durSec <= 0) {
      const sd = Number(msg.song.duration) || 0;
      durSec = sd > 10000 ? sd / 1000 : sd;
    }
    const durMs = Math.round(durSec * 1000);
    const samRaw = togetherSanitizeSong(msg.song, durMs);
    const next = {
      peerId: g.peerId,
      id: g.id || g.peerId,
      name: g.name || '听众',
      song: samRaw,
      rev: Number(msg.rev) || 0,
      queue: togetherNormalizeQueuePayload(msg.queue) || (prev && prev.peerId === g.peerId ? prev.queue : null),
      playing: !!msg.playing,
      position: Math.max(0, Number(msg.position) || 0),
      duration: durSec,
      ts: Number(msg.ts) || Date.now(),
      at: Date.now()
    };
    const changed = !prev || prev.peerId !== next.peerId || String((prev.song && prev.song.uid) || '') !== String(next.song.uid || '');
    together.guestDj = next;
    together.hostLastQSig = '';
    together.hostLastQSigAt = 0;
    if (changed) {
      togetherHostApplyDjSong(next, true);
      if (!prev || prev.peerId !== next.peerId) toast('「' + (next.name || '听众') + '」正在播放自己的歌', 1800);
    }
    togetherHostAttachDjAudio();
    togetherHostDjUpdatePlayback(next);
    togetherHostBroadcastSoon();
    updateTogetherSubtitles();
    if (openSheetId === 'sheetTogether') { updateTogetherLive(); if (!$('#tgLive')) renderTogetherSheet(); }
  }
  function togetherHostEndGuestDj(reason, opts) {
    opts = opts || {};
    if (together.role !== 'host' || !together.guestDj) return;
    const d = together.guestDj;
    const g = together.guests.get(d.peerId);
    const rev = Math.max(Number(d.rev) || 0, Number(opts.rev) || 0);
    if (g) g.djEndedRev = Math.max(Number(g.djEndedRev) || 0, rev);
    togetherHostSendToGuest(g, { t: 'dj-stop', reason: reason || 'ended' });
    together.guestDj = null;
    together.hostLastQSig = '';
    together.hostLastQSigAt = 0;
    const a = together.audio || $('#tgAudio');
    if (a) { try { a.pause(); a.srcObject = null; } catch (e) {} }
    const restoreHost = opts.restoreHost !== false;
    if (together.hostHandover) {
      const saved = together.hostSaved;
      together.hostHandover = false;
      together.hostSaved = null;
      if (restoreHost && saved && Array.isArray(saved.queue) && saved.queue.length) {
        const list = saved.queue.slice();
        const idx = Math.max(0, Math.min(list.length - 1, Number(saved.index) || 0));
        const pos = Math.max(0, Number(saved.position) || 0);
        const wasPlaying = !!saved.wasPlaying;
        if (Number(saved.mode) >= 0) player.mode = Number(saved.mode);
        try {
          const pr = playQueueAt(list, idx, { startMs: pos, startPaused: !wasPlaying });
          if (pr && pr.catch) pr.catch(() => {});
        } catch (e) {}
      } else if (restoreHost) {
        try { clearPlaybackClient(); } catch (e) {}
      }
    }
    let capTrack = null;
    try {
      capTrack = (together.captureStream || makeSilentStream()).getAudioTracks()[0];
    } catch (e) {}
    if (capTrack) togetherHostReplaceOutTracks(capTrack, null);
    if (opts.toast && d.name) toast('「' + d.name + '」已结束播放自己的歌，切回房主', 2000);
    togetherHostBroadcastSoon();
    updateTogetherSubtitles();
    if (openSheetId === 'sheetTogether') { updateTogetherLive(); renderTogetherSheet(); }
  }
  function togetherHostForwardToDj(cmd, extra) {
    const d = together.guestDj;
    if (!d) return false;
    const g = together.guests.get(d.peerId);
    if (!g) return false;
    togetherHostSendToGuest(g, Object.assign({ t: 'dj-cmd', cmd }, extra || {}));
    return true;
  }
  function togetherHostQueueSource() {
    return { list: Array.isArray(player.queue) ? player.queue : [], index: player.index };
  }
  function togetherHostSnapshot() {
    together.rev = (Number(together.rev) || 0) + 1;
    const dj = together.guestDj;
    let song = null;
    let playing = false;
    let position = 0;
    let duration = 0;
    if (dj) {
      const raw = dj.song || {};
      let dsec = Number(dj.duration) || 0;
      if (dsec > 10000) dsec = dsec / 1000;
      song = togetherSanitizeSong(raw, Math.round(dsec * 1000) || Number(raw.duration) || 0);
      playing = !!dj.playing;
      position = togetherHostDjPositionSec(dj);
      duration = dsec || (Number(raw.duration) > 10000 ? Number(raw.duration) / 1000 : Number(raw.duration) || 0);
    } else {
      const cur = currentTrack();
      if (cur) {
        const durRaw = Number(player.duration) || Number(cur.duration) || 0;
        song = togetherSanitizeSong(cur, durRaw > 10000 ? durRaw : durRaw * 1000);
        playing = !!((cur) && player.status === 'playing');
        position = Math.max(0, (Number(player.position) || 0) / 1000);
        duration = durRaw > 10000 ? durRaw / 1000 : durRaw;
      }
    }
    return {
      v: 2,
      rev: together.rev,
      song,
      playing,
      position,
      duration,
      ts: Date.now(),
      host: { id: together.selfId, name: together.selfName },
      members: [{ id: together.selfId, name: together.selfName, role: 'host' }].concat(
        togetherHostHelloGuests().map((g) => ({ id: g.id || g.peerId, name: g.name || '听众', role: 'guest' }))
      ),
      settings: togetherSettings(together.settings),
      dj: dj ? { id: dj.id || '', name: dj.name || '听众' } : null
    };
  }
  function togetherHostQueueView() {
    const s = togetherSettings(together.settings);
    if (!s.shareQueue) return { share: false, index: -1, base: 0, total: 0, songs: [] };
    const dj = together.guestDj;
    if (dj) {
      const dq = togetherNormalizeQueuePayload(dj.queue);
      if (dq && dq.share !== false && dq.songs.length) {
        dq.share = true;
        return dq;
      }
      const single = dj.song ? [Object.assign(togetherSanitizeSong(dj.song, Math.round((Number(dj.duration) || 0) * 1000)), { index: 0 })] : [];
      return { share: true, index: single.length ? 0 : -1, base: 0, total: single.length, songs: single };
    }
    const src = togetherHostQueueSource();
    const list = Array.isArray(src.list) ? src.list : [];
    const total = list.length;
    const cur = total ? Math.max(0, Math.min(total - 1, Number(src.index) || 0)) : -1;
    if (!total) return { share: true, index: -1, base: 0, total: 0, songs: [] };
    const base = Math.max(0, Math.min(cur - 15, Math.max(0, total - 60)));
    const songs = list.slice(base, base + 60).map((song, i) => Object.assign({}, togetherSanitizeSong(song), { index: base + i }));
    return { share: true, index: cur, base, total, songs };
  }
  function togetherHostQueueSig() {
    const s = togetherSettings(together.settings);
    if (!s.shareQueue) return 'off';
    const dj = together.guestDj;
    if (dj) {
      const dq = togetherNormalizeQueuePayload(dj.queue);
      if (dq && dq.songs.length) return 'dj|' + dj.peerId + '|' + dq.index + '|' + dq.total + '|' + dq.songs.map((x) => x.uid || '').join('|');
      return 'dj|' + dj.peerId + '|' + ((dj.song && dj.song.uid) || '') + '|1';
    }
    const src = togetherHostQueueSource();
    const q = Array.isArray(src.list) ? src.list : [];
    return 'host|' + (Number(src.index) || 0) + '|' + q.length + '|' + q.map((x) => (x && x.uid) || '').join('|');
  }
  function togetherHostSendQueueNow(targets) {
    const list = targets || togetherHostOpenGuests();
    if (!list.length) return;
    const q = Object.assign({ rev: (Number(together.qRev) || 0) + 1 }, togetherHostQueueView());
    together.qRev = q.rev;
    together.hostLastQSig = togetherHostQueueSig();
    together.hostLastQSigAt = Date.now();
    for (const g of list) {
      try { if (g.conn && g.conn.open) g.conn.send({ t: 'queue', q }); } catch (e) {}
    }
  }
  function togetherHostOpenGuests() {
    const out = [];
    if (!together.guests) return out;
    for (const g of together.guests.values()) {
      if (g && g.conn && g.conn.open) out.push(g);
    }
    return out;
  }
  function togetherHostSendWelcome(g) {
    if (!g || !g.conn) return;
    const snap = togetherHostSnapshot();
    const q = Object.assign({ rev: (Number(together.qRev) || 0) + 1 }, togetherHostQueueView());
    together.qRev = q.rev;
    together.hostLastQSig = togetherHostQueueSig();
    together.hostLastQSigAt = Date.now();
    try { g.conn.send({ t: 'welcome', v: 2, host: snap.host, state: snap, queue: q }); } catch (e) {}
  }
  function togetherHostBroadcastSoon() {
    if (together.role !== 'host' || together.hostBroadcasting) return;
    clearTimeout(together.hostSoonTimer);
    together.hostSoonTimer = setTimeout(() => {
      together.hostSoonTimer = 0;
      togetherHostBroadcastNow();
    }, 18);
  }
  function togetherHostBroadcastNow() {
    if (together.role !== 'host' || together.hostBroadcasting) return;
    const now = Date.now();
    // v2.11：定期清理断线/半开连接和从未 hello 的幽灵听众
    if (now - (Number(together.guestSweepAt) || 0) > 4000) {
      together.guestSweepAt = now;
      for (const [pid, g] of Array.from(together.guests.entries())) {
        if (!g) continue;
        const last = Number(g.lastSeenAt) || Number(g.joinedAt) || now;
        const limit = g.hello ? TG_GUEST_TIMEOUT_MS : TG_GUEST_UNHELLO_MS;
        if (!g.conn || g.conn.open !== true || now - last > limit) {
          togetherHostRemoveGuest(pid, { timeout: true });
        }
      }
    }
    if (together.guestDj) {
      // v2.11：更新播放进度时屏蔽任何广播，避免房客 DJ 期间形成 16ms 一次的快照风暴
      together.hostBroadcasting = true;
      try { togetherHostDjUpdatePlayback(together.guestDj); } finally { together.hostBroadcasting = false; }
    }
    const targets = togetherHostOpenGuests();
    if (!targets.length) {
      if (together.hostTimer) { clearInterval(together.hostTimer); together.hostTimer = 0; }
      if (openSheetId === 'sheetTogether' && $('#tgLive')) updateTogetherLive();
      return;
    }
    const snap = togetherHostSnapshot();
    for (const g of targets) {
      try { g.conn.send({ t: 'state', state: snap }); } catch (e) {}
    }
    if (!together.hostLastQSigAt || now - together.hostLastQSigAt > 1200) {
      if (togetherHostQueueSig() !== together.hostLastQSig) togetherHostSendQueueNow(targets);
      else together.hostLastQSigAt = now;
    }
    if (openSheetId === 'sheetTogether' && $('#tgLive')) updateTogetherLive();
  }
  function togetherStartHostBroadcast() {
    clearInterval(together.hostTimer);
    together.hostTimer = setInterval(() => {
      if (together.role !== 'host') return;
      togetherHostBroadcastNow();
    }, 400);
  }
  function togetherHostAfterLocalChange() {
    if (together.role === 'host') togetherHostBroadcastSoon();
  }
  function togetherHostActiveFor(code) {
    return together.role === 'host' && together.room === code;
  }
  function togetherHostSendToGuest(g, msg) {
    try { if (g && g.conn && g.conn.open) g.conn.send(msg); } catch (e) {}
  }
  function togetherHostRefuse(conn, msg) {
    try { if (conn && conn.open !== false) conn.send(msg); } catch (e) {}
    setTimeout(() => { try { if (conn && conn.open !== false) conn.send(msg); } catch (e) {} }, 70);
    setTimeout(() => { try { conn && conn.close && conn.close(); } catch (e) {} }, 400);
  }
  function togetherHostKickGuest(peerId) {
    if (together.role !== 'host' || !together.guests) return;
    const g = together.guests.get(peerId);
    if (!g) return;
    if (!together.banKeys) together.banKeys = new Set();
    for (const k of [peerId, g.id, g.uid, g.deviceId]) { const ks = String(k || '').trim(); if (ks) together.banKeys.add(ks); }
    if (together.guestDj && together.guestDj.peerId === peerId) {
      try { togetherHostEndGuestDj('guest-left', { restoreHost: true, toast: false }); } catch (e) {}
    }
    const sk = () => togetherHostSendToGuest(g, { t: 'kicked', reason: '你已被房主移出房间' });
    sk(); setTimeout(sk, 70);
    toast('已移出「' + (g.name || '听众') + '」并拦截自动重连', 2400);
    setTimeout(() => {
      if (together.role === 'host' && together.guests.get(peerId) === g) {
        togetherHostRemoveGuest(peerId, { silent: true });
        togetherHostBroadcastSoon();
      }
    }, 420);
  }
  function togetherHostRemoveGuest(peerId, opts) {
    opts = opts || {};
    if (together.role !== 'host' || !together.guests) return;
    const g = together.guests.get(peerId);
    if (!g) return;
    together.guests.delete(peerId);
    if (String(peerId).indexOf('mqtt-') === 0) {
      const sig = String(peerId).slice(5);
      if (together.mqttHostPcs && together.mqttHostPcs.has(sig)) togetherHostMqttDrop(sig);
    }
    const call = together.calls.get(peerId) || g.call || null;
    if (together.guestDj && together.guestDj.peerId === peerId) {
      try { togetherHostEndGuestDj('guest-left', { restoreHost: true, toast: false }); } catch (e) {}
    }
    together.calls.delete(peerId);
    try { if (g.conn) g.conn.close(); } catch (e) {}
    try { if (call) call.close(); } catch (e) {}
    if (!opts.silent && (g.hello || opts.timeout)) {
      const name = g.name || '听众';
      if (opts.timeout) {
        toast('「' + name + '」连接超时，已移出房间', 2200);
      } else if (g.hello && together.settings && together.settings.autoPauseOnMemberChange && player.status === 'playing') {
        try { togglePlay(); } catch (e) {}
        toast('「' + name + '」离开了房间，已自动暂停', 2200);
      } else if (g.hello) {
        toast('「' + name + '」离开了房间', 1800);
      }
      togetherHostBroadcastSoon();
    }
    updateTogetherSubtitles();
    if (openSheetId === 'sheetTogether') updateTogetherLive();
  }
  function togetherHostQueuePlay(idx) {
    if (together.role !== 'host') return false;
    const i = Number(idx);
    if (!Number.isInteger(i) || i < 0) return false;
    const d = together.guestDj;
    if (d) {
      const dq = togetherNormalizeQueuePayload(d.queue);
      if (!dq || !dq.songs.some((x) => Number(x.index) === i)) {
        toast('这首歌不在当前 DJ 歌单里', 1800);
        return false;
      }
      return togetherHostForwardToDj('playAt', { index: i });
    }
    if (i >= player.queue.length) return false;
    togetherHostPlayAt(i);
    return true;
  }
  function togetherHostCommand(msg, guest) {
    if (together.role !== 'host' || !guest) return;
    const now = Date.now();
    const id = typeof msg.id === 'string' ? msg.id.slice(0, 48) : '';
    const ack = () => { if (id) togetherHostSendToGuest(guest, { t: 'cmd-ack', id }); };
    const deny = (reason) => {
      const r = reason || '房主未允许该操作';
      togetherHostSendToGuest(guest, id ? { t: 'denied', id, reason: r } : { t: 'denied', reason: r });
      togetherHostSendToGuest(guest, { t: 'state', state: togetherHostSnapshot() });
    };
    // v2.11：同一条指令重试只执行一次
    if (id) {
      if (!(guest.seenCmdIds instanceof Set)) guest.seenCmdIds = new Set();
      if (guest.seenCmdIds.has(id)) { ack(); return; }
      guest.seenCmdIds.add(id);
      if (guest.seenCmdIds.size > 96) {
        const first = guest.seenCmdIds.values().next().value;
        guest.seenCmdIds.delete(first);
      }
    }
    const rl = together.rateLimiter || (together.rateLimiter = new TogetherCore.RoomRateLimiter());
    if (!rl.allowCmd(guest.id || guest.peerId, String(msg.cmd || '')).ok) return;
    guest.lastCmdAt = now;
    const s = togetherSettings(together.settings);
    if (!s.allowMemberControl) { deny('房主已关闭成员控制'); return; }
    if (together.guestDj) {
      if (msg.cmd === 'playAt') {
        const idx = Number(msg.index);
        const dq = togetherNormalizeQueuePayload(together.guestDj.queue);
        const inList = !!(dq && dq.songs.some((x) => Number(x.index) === idx));
        if (!inList) { deny('这首歌不在当前 DJ 歌单里'); return; }
        if (togetherHostForwardToDj('playAt', { index: idx })) ack();
        return;
      }
      const map = { toggle: 'toggle', play: 'play', pause: 'pause', seek: 'seek', next: 'next', prev: 'prev', restart: 'restart' };
      const c = map[msg.cmd];
      if (!c) return;
      if (togetherHostForwardToDj(c, c === 'seek' ? { pos: Math.max(0, Number(msg.pos) || 0) } : null)) ack();
      return;
    }
    if (msg.cmd === 'playAt') {
      const idx = Number(msg.index);
      if (!Number.isInteger(idx) || idx < 0 || idx >= player.queue.length) { deny('歌曲已不在播放队列中'); return; }
      if (idx === player.index) {
        if (player.status !== 'playing') togglePlay();
      } else {
        playQueueAt(player.queue.slice(), idx);
      }
      ack();
      togetherHostBroadcastSoon();
      return;
    }
    if (!currentTrack()) { deny('房主还没有开始播放歌曲'); return; }
    switch (msg.cmd) {
      case 'toggle': togglePlay(); break;
      case 'play': if (player.status !== 'playing') togglePlay(); break;
      case 'pause': if (player.status === 'playing') togglePlay(); break;
      case 'seek': seekTo(Math.max(0, (Number(msg.pos) || 0) * 1000)); break;
      case 'next': nextAction(); break;
      case 'prev': prevAction(); break;
      case 'restart': seekTo(0); break;
      default: return;
    }
    ack();
    togetherHostBroadcastSoon();
  }
  function togetherHostOnGuestDjState(g, msg) {
    if (together.role !== 'host' || !g || !msg) return;
    const rev = Number(msg.rev) || 0;
    const ended = Number(g.djEndedRev) || 0;
    if (msg.stop) {
      g.djEndedRev = Math.max(ended, rev);
      if (together.guestDj && together.guestDj.peerId === g.peerId) togetherHostEndGuestDj('guest-stop', { restoreHost: true, rev });
      return;
    }
    if (rev && rev <= ended) return;
    togetherHostBeginGuestDj(g, msg);
  }
  function togetherHostOnConn(conn) {
    if (together.role !== 'host' || !together.room) { try { conn.close(); } catch (e) {} return; }
    const peerId = conn.peer || '';
    if (!peerId) { try { conn.close(); } catch (e) {} return; }
    if (together.banKeys && together.banKeys.has(peerId)) { togetherHostRefuse(conn, { t: 'kicked', reason: '你已被房主移出房间' }); return; }
    if (together.settings && together.settings.roomLocked) { togetherHostRefuse(conn, { t: 'room-locked' }); return; }
    const old = together.guests.get(peerId);
    if (old) togetherHostRemoveGuest(peerId, { silent: true });
    if (together.guests.size >= TG_MAX_GUESTS) {
      conn.on('open', () => {
        try { conn.send({ t: 'busy', msg: '房间人数已满' }); } catch (e) {}
        try { conn.close(); } catch (e) {}
      });
      return;
    }
    const callRef = together.calls && together.calls.get(peerId);
    let initStream = callRef && callRef._tgStream ? callRef._tgStream : null;
    if (!initStream && String(peerId).indexOf('mqtt-') === 0 && together.mqttHostPcs) {
      const ms = together.mqttHostPcs.get(String(peerId).slice(5));
      if (ms && ms.remoteStream) initStream = ms.remoteStream;
    }
    const g = { peerId, conn, call: null, id: '', name: '', joinedAt: Date.now(), lastSeenAt: Date.now(), hello: false, lastCmdAt: 0, seenCmdIds: new Set(), djEndedRev: 0, remoteStream: initStream || null };
    together.guests.set(peerId, g);
    conn.on('open', () => {
      if (together.guests.get(peerId) !== g || together.role !== 'host') return;
      if (together.passHash) togetherHostSendToGuest(g, { t: 'room-auth-required' });
      else { togetherHostSendWelcome(g); g.welcomed = true; }
      togetherStartHostBroadcast();
      updateTogetherSubtitles();
      if (openSheetId === 'sheetTogether') updateTogetherLive();
    });
    conn.on('data', (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (together.role !== 'host' || together.guests.get(peerId) !== g) return;
      g.lastSeenAt = Date.now();
      if (msg.t === 'sync-req') {
        if (!together.passHash || g.welcomed) togetherHostSendWelcome(g);
      } else if (msg.t === 'hello') {
        const from = msg.from || {};
        const id = String(from.id || peerId).slice(0, 48);
        const name = String(from.name || '听众').trim().slice(0, 24) || '听众';
        const uid = String(from.uid || '').slice(0, 64);
        const devId = String(from.deviceId || '').slice(0, 64);
        if (together.banKeys && (together.banKeys.has(peerId) || together.banKeys.has(id) || (uid && together.banKeys.has(uid)) || (devId && together.banKeys.has(devId)))) {
          togetherHostRefuse(conn, { t: 'kicked', reason: '你已被房主移出该房间' });
          return;
        }
        if (together.settings && together.settings.roomLocked && !g.hello) { togetherHostRefuse(conn, { t: 'room-locked' }); return; }
        if (together.passHash && String(msg.passHash || '') !== together.passHash) {
          togetherHostRefuse(conn, { t: 'room-auth-fail', reason: '房间密码不正确，请输入正确密码后重试' });
          return;
        }
        g.uid = uid; g.deviceId = devId; g.authOk = true;
        if (!g.welcomed) { togetherHostSendWelcome(g); g.welcomed = true; }
        let duplicate = null;
        for (const [pid, other] of together.guests) {
          if (pid !== peerId && other.hello && other.id === id) { duplicate = pid; break; }
        }
        if (duplicate) togetherHostRemoveGuest(duplicate, { silent: true });
        g.id = id;
        g.name = name;
        g.hello = true;
        const autoPaused = !!(together.settings && together.settings.autoPauseOnMemberChange && player.status === 'playing');
        if (autoPaused) {
          try { togglePlay(); } catch (e) {}
          toast('「' + name + '」加入了房间，已自动暂停', 2200);
        } else {
          toast('「' + name + '」加入了房间', 1800);
        }
        togetherHostBroadcastSoon();
        updateTogetherSubtitles();
        if (openSheetId === 'sheetTogether') updateTogetherLive();
      } else if (msg.t === 'ping') {
        togetherHostSendToGuest(g, { t: 'pong', cid: msg.cid, now: Date.now() });
      } else if (msg.t === 'bye') {
        togetherHostRemoveGuest(peerId, { silent: false });
      } else if (msg.t === 'queue-add') {
        const s = msg.song ? cleanTrack(msg.song) : null;
        if (!s || !s.title) return;
        const nowQ = Date.now();
        if (g.lastQueueAddAt && nowQ - g.lastQueueAddAt < 600) return;
        g.lastQueueAddAt = nowQ;
        const stQ = togetherSettings(together.settings);
        if (!msg.next && !stQ.shareQueue) {
          try { if (g.conn && g.conn.open) g.conn.send({ t: 'queue-denied', id: msg.id || '', reason: '房主未开启共享歌单，可改用下一首插队' }); } catch (e) {}
          return;
        }
        const insertAt = Math.max(Number(player.index || 0) + 1, Math.min(player.queue.length, Number.isFinite(Number(msg.pos)) ? Math.floor(Number(msg.pos)) : Number(player.index || 0) + 1));
        s.uid = s.uid || ('tg-' + (s.platform || 'net') + '-' + (s.id || nowQ));
        regTrack(s);
        player.queue.splice(insertAt, 0, s);
        try { saveState(); syncNativeQueue(); updateCurrentMarkers(); } catch (e) {}
        try { togetherHostSendQueueNow(); } catch (e) {}
        try { if (g.conn && g.conn.open) g.conn.send({ t: 'queue-ack', id: msg.id || '', kind: 'add' }); } catch (e) {}
        toast('「' + (g.name || '听众') + '」把《' + s.title + '》点到了下一首', 2000);
      } else if (msg.t === 'cmd') {
        togetherHostCommand(msg, g);
      } else if (msg.t === 'dj-state') {
        togetherHostOnGuestDjState(g, msg);
      } else if (msg.t === 'dj-stop') {
        const rev = Number(msg.rev) || 0;
        g.djEndedRev = Math.max(Number(g.djEndedRev) || 0, rev);
        if (together.guestDj && together.guestDj.peerId === peerId) togetherHostEndGuestDj('guest-stop', { restoreHost: true, rev });
      }
    });
    conn.on('close', () => {
      if (together.role === 'host' && together.guests.get(peerId) === g) {
        togetherHostRemoveGuest(peerId, { silent: false });
      }
    });
    conn.on('error', () => {});
  }
  function togetherHostMqttDrop(sig) {
    if (!together.mqttHostPcs) return;
    const s = together.mqttHostPcs.get(sig);
    if (!s) return;
    together.mqttHostPcs.delete(sig);
    s.closed = true;
    clearTimeout(s.deadline);
    s.deadline = 0;
    if (s.failTimer) { clearTimeout(s.failTimer); s.failTimer = 0; }
    try { s.pc.onicecandidate = null; s.pc.ondatachannel = null; s.pc.onconnectionstatechange = null; s.pc.close(); } catch (e) {}
    try { if (s.conn) s.conn.close(); } catch (e) {}
    const peerId = 'mqtt-' + sig;
    if (together.guests && together.guests.get(peerId)) togetherHostRemoveGuest(peerId, { silent: false });
  }
  async function togetherHostMqttOnMessage(msg, sig, bus, code) {
    if (!msg || msg.v !== 1 || msg.to !== 'h') return;
    if (typeof msg.from !== 'string' || msg.from.indexOf('g:') !== 0) return;
    if (msg.from.slice(2) !== sig) return;
    if (!/^[A-Z0-9]{6,14}$/.test(sig)) return;
    const active = () => together.role === 'host' && together.room === code && (together.mqttHostBus === bus || together.mqttSecureHostBus === bus);
    const sendTo = (to, kind, extra) => {
      if (!active()) return;
      try { bus.publish(Object.assign({ v: 1, room: code, from: 'h', to, kind }, extra || {})); } catch (e) {}
    };
    const sendCandsBatched = (to, list) => {
      const arr = (list || []).filter((c) => c && c.candidate);
      for (let i = 0; i < arr.length; i += 8) {
        const chunk = arr.slice(i, i + 8);
        sendTo(to, 'ice', { candidate: chunk[0], candidates: chunk });
      }
    };
    const resendSession = (sess, to) => {
      if (!sess || sess.closed) return;
      if (sess.answerSdp) sendTo(to, 'answer', { sdp: sess.answerSdp, candidates: sess.cands.slice(0, 64) });
      if (!sess.initialIceSent) {
        sess.initialIceSent = true;
        for (const c of sess.cands) sendTo(to, 'ice', { candidate: c });
      } else sendCandsBatched(to, sess.cands);
    };
    const pushCandidates = (sess, rawList, onlyQueue) => {
      if (!sess || !Array.isArray(rawList)) return;
      if (!sess.seenIce) sess.seenIce = new Set();
      for (const c of rawList) {
        if (!c || !c.candidate) continue;
        const key = String(c.candidate);
        if (sess.seenIce.has(key) || sess.seenIce.size > 400) continue;
        sess.seenIce.add(key);
        if (onlyQueue || !sess.remoteSet) { if (sess.pending.length < 120) sess.pending.push(c); }
        else { try { sess.pc.addIceCandidate(c).catch(() => {}); } catch (e) {} }
      }
    };
    const msgCandidates = (m) => Array.isArray(m && m.candidates) && m.candidates.length ? m.candidates : (m && m.candidate ? [m.candidate] : []);
    const renegotiate = (sess, msgObj, to) => {
      sess.negChain = (sess.negChain || Promise.resolve()).then(async () => {
        if (sess.closed || !sess.pc) return;
        try {
          pushCandidates(sess, msgCandidates(msgObj), true);
          sess.offerSdp = msgObj.sdp;
          await sess.pc.setRemoteDescription({ type: 'offer', sdp: msgObj.sdp });
          sess.remoteSdp = msgObj.sdp;
          sess.remoteSet = true;
          for (const c of sess.pending.splice(0)) { try { await sess.pc.addIceCandidate(c); } catch (e) {} }
          const answer = await sess.pc.createAnswer();
          await sess.pc.setLocalDescription({ type: 'answer', sdp: togetherLowLatencySdp(answer.sdp) });
          if (sess.closed || !sess.pc.localDescription) return;
          sess.answerSdp = sess.pc.localDescription.sdp;
          sess.initialIceSent = false;
          resendSession(sess, to);
        } catch (e) {}
      });
      return sess.negChain;
    };
    if (msg.kind === 'bye') { togetherHostMqttDrop(sig); return; }
    if (msg.kind === 'ice') {
      const list = msgCandidates(msg);
      if (!list.length) return;
      const s = together.mqttHostPcs.get(sig);
      if (!s || s.closed) {
        if (!together.mqttOrphanIce) together.mqttOrphanIce = new Map();
        const now = Date.now();
        for (const [k, v] of together.mqttOrphanIce) if (now - v.at > 25000) together.mqttOrphanIce.delete(k);
        if (together.mqttOrphanIce.size < 60 || together.mqttOrphanIce.has(sig)) {
          let rec = together.mqttOrphanIce.get(sig);
          if (!rec) { rec = { at: now, list: [] }; together.mqttOrphanIce.set(sig, rec); }
          rec.at = now;
          for (const c of list) if (c && c.candidate && rec.list.length < 80) rec.list.push(c);
        }
        return;
      }
      pushCandidates(s, list);
      return;
    }
    if (msg.kind !== 'offer' || typeof msg.sdp !== 'string' || !msg.sdp) return;
    if (!active()) return;
    if (together.settings && together.settings.roomLocked) { sendTo(msg.from, 'room-locked', {}); return; }
    const old = together.mqttHostPcs.get(sig);
    if (old && !old.closed) {
      if (old.failTimer) { clearTimeout(old.failTimer); old.failTimer = 0; }
      if (old.remoteSdp === msg.sdp || old.offerSdp === msg.sdp) {
        pushCandidates(old, msg.candidates || []);
        resendSession(old, msg.from);
      } else {
        await renegotiate(old, msg, msg.from);
      }
      return;
    }
    const peerId = 'mqtt-' + sig;
    if (together.guests.size >= TG_MAX_GUESTS) {
      sendTo(msg.from, 'busy', { msg: '房间人数已满' });
      return;
    }
    let pc = null;
    try { pc = new RTCPeerConnection(togetherIceOptions().config); } catch (e) { return; }
    try { togetherTunePcTimed(pc); } catch (e) {}
    const sess = { sig, peerId, pc, conn: null, pending: [], remoteSet: false, remoteSdp: '', offerSdp: msg.sdp || '', answerSdp: '', cands: [], sentSet: new Set(), seenIce: new Set(), initialIceSent: false, closed: false, deadline: 0, failTimer: 0, everConnected: false, negChain: Promise.resolve(), remoteStream: null };
    together.mqttHostPcs.set(sig, sess);
    if (together.mqttOrphanIce && together.mqttOrphanIce.has(sig)) {
      const rec = together.mqttOrphanIce.get(sig);
      together.mqttOrphanIce.delete(sig);
      if (Date.now() - rec.at < 25000 && Array.isArray(rec.list)) sess.pending.push(...rec.list);
    }
    const endSess = () => {
      if (sess.closed) return;
      sess.closed = true;
      clearTimeout(sess.deadline);
      sess.deadline = 0;
      if (sess.failTimer) { clearTimeout(sess.failTimer); sess.failTimer = 0; }
      if (together.mqttHostPcs.get(sig) === sess) together.mqttHostPcs.delete(sig);
      try { pc.onicecandidate = null; pc.ondatachannel = null; pc.ontrack = null; pc.onconnectionstatechange = null; pc.close(); } catch (e) {}
      if (sess.conn) { try { sess.conn.close(); } catch (e) {} }
      if (together.guests.get(peerId)) togetherHostRemoveGuest(peerId, { silent: false });
    };
    sess.deadline = setTimeout(() => {
      if (sess.closed) return;
      if (pc.connectionState !== 'connected') endSess();
    }, 42000);
    pc.onicecandidate = (e) => {
      if (!e.candidate || sess.closed) return;
      const c = e.candidate.toJSON ? e.candidate.toJSON() : { candidate: e.candidate.candidate };
      if (!c || !c.candidate) return;
      const k = String(c.candidate);
      if (sess.sentSet.has(k) || sess.cands.length >= 64) return;
      sess.sentSet.add(k);
      sess.cands.push(c);
      sendTo(msg.from, 'ice', { candidate: c });
    };
    pc.ondatachannel = (e) => {
      const shim = togetherConnShim(peerId);
      sess.conn = shim;
      shim._bind(e.channel);
      togetherHostOnConn(shim);
    };
    pc.ontrack = (ev) => {
      if (sess.closed) return;
      try {
        const remote = ev.streams && ev.streams[0] ? ev.streams[0] : new MediaStream([ev.track]);
        sess.remoteStream = remote;
        const gg = together.guests.get(peerId);
        if (gg) gg.remoteStream = remote;
        if (together.guestDj && together.guestDj.peerId === peerId) togetherHostAttachDjAudio();
      } catch (e) {}
    };
    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      if (st === 'connected') {
        sess.everConnected = true;
        clearTimeout(sess.deadline); sess.deadline = 0;
        if (sess.failTimer) { clearTimeout(sess.failTimer); sess.failTimer = 0; }
        return;
      }
      if (st === 'failed') {
        if (sess.everConnected) {
          if (!sess.failTimer) sess.failTimer = setTimeout(() => { sess.failTimer = 0; if (!sess.closed && pc.connectionState !== 'connected') endSess(); }, 16000);
        } else endSess();
        return;
      }
      if (st === 'closed') endSess();
    };
    try {
      pushCandidates(sess, msg.candidates || [], true);
      const stream = togetherHostOutgoingStream();
      const track = stream && stream.getAudioTracks()[0];
      if (track) pc.addTrack(track, stream);
      await renegotiate(sess, msg, msg.from);
    } catch (e) {
      endSess();
    }
  }
  function togetherHostMqttStart(code) {
    if (!(window.TgSignal && typeof window.TgSignal.openRoom === 'function')) return;
    const old = together.mqttHostBus;
    if (old) { try { old.close(); } catch (e) {} together.mqttHostBus = null; }
    const oldSec = together.mqttSecureHostBus;
    if (oldSec) { try { oldSec.close(); } catch (e) {} together.mqttSecureHostBus = null; }
    if (!(together.mqttHostPcs instanceof Map)) together.mqttHostPcs = new Map();
    const bus = (window.TgSignal.openHybridRoom || window.TgSignal.openRoom)(code, {
      onReady: () => {
        if (!togetherHostActiveFor(code) || together.mqttHostBus !== bus) return;
        together.mqttHostReady = true;
        if (!together.peer || together.hostPeerDown) together.transport = 'mqtt';
        if (openSheetId === 'sheetTogether') updateTogetherLive();
      },
      onDown: () => {
        if (together.mqttHostBus !== bus) return;
        together.mqttHostReady = false;
      },
      onMessage: (msg) => {
        if (!togetherHostActiveFor(code) || together.mqttHostBus !== bus) return;
        let sig = '';
        if (msg && typeof msg.from === 'string' && msg.from.indexOf('g:') === 0) sig = msg.from.slice(2);
        if (!sig) return;
        togetherHostMqttOnMessage(msg, sig, bus, code).catch(() => {});
      }
    });
    together.mqttHostBus = bus;
    if (together.roomKey) {
      const sTopic = TogetherCore.secureRoomTopic(code, together.roomKey);
      const sHandlers = {
        allowPlain: false,
        encrypt: (obj) => TogetherCore.encryptJsonEnvelope(together.roomKey, obj, sTopic),
        decrypt: (wire) => TogetherCore.decryptJsonEnvelope(together.roomKey, wire, sTopic),
        onReady: () => {
          if (!togetherHostActiveFor(code) || together.mqttSecureHostBus !== sbus) return;
          together.mqttHostReady = true;
          if (openSheetId === 'sheetTogether') updateTogetherLive();
        },
        onMessage: (msg) => {
          if (!togetherHostActiveFor(code) || together.mqttSecureHostBus !== sbus) return;
          let sig = '';
          if (msg && typeof msg.from === 'string' && msg.from.indexOf('g:') === 0) sig = msg.from.slice(2);
          if (!sig) return;
          togetherHostMqttOnMessage(msg, sig, sbus, code).catch(() => {});
        }
      };
      const sbus = (window.TgSignal.openHybridRoom || window.TgSignal.openRoom)(code, sHandlers, { topic: sTopic });
      together.mqttSecureHostBus = sbus;
    }
  }
  function togetherHostSignalReissue(code, retry) {
    if (!togetherHostActiveFor(code)) return;
    const nextCode = togetherRandomCode(6);
    together.room = nextCode;
    together.peer = null;
    together.hostPeerDown = false;
    together.transport = '';
    togetherHostMqttStart(nextCode);
    togetherHostStartPeer(nextCode, (retry || 0) + 1);
    toast('房间码已更新为 ' + nextCode, 2200);
    updateTogetherSubtitles();
    renderTogetherSheet();
  }
  function togetherHostStartPeer(code, retry) {
    if (!togetherHostActiveFor(code)) return;
    if (typeof window.Peer !== 'function') return;
    let peer;
    try { peer = new window.Peer('fairylisten-v1-' + code, togetherIceOptions()); } catch (e) { return; }
    together.peer = peer;
    const alive = () => togetherHostActiveFor(code) && together.peer === peer;
    peer.on('open', () => {
      if (!alive()) return;
      together.hostPeerDown = false;
      if (together.role === 'host' && together.transport !== 'peerjs') together.transport = 'peerjs';
      updateTogetherSubtitles();
      if (openSheetId === 'sheetTogether') updateTogetherLive();
      togetherStartHostBroadcast();
    });
    peer.on('connection', (conn) => {
      if (!alive()) { try { conn.close(); } catch (e) {} return; }
      togetherHostOnConn(conn);
    });
    peer.on('call', (call) => {
      if (!alive()) { try { call.close(); } catch (e) {} return; }
      const pid = call.peer || '';
      const prev = pid ? together.calls.get(pid) : null;
      if (prev && prev !== call) { try { prev.close(); } catch (e) {} }
      if (pid) together.calls.set(pid, call);
      const g = pid ? together.guests.get(pid) : null;
      if (g) { g.call = call; if (call._tgStream) g.remoteStream = call._tgStream; }
      togetherTuneCall(call);
      const clean = () => {
        if (pid && together.calls.get(pid) === call) together.calls.delete(pid);
        const gg = pid ? together.guests.get(pid) : null;
        if (gg && gg.call === call) gg.call = null;
        if (gg && gg.remoteStream && call._tgStream === gg.remoteStream) gg.remoteStream = null;
      };
      call.on('close', clean);
      call.on('stream', (remote) => {
        if (!remote) return;
        call._tgStream = remote;
        const gg = pid ? together.guests.get(pid) : null;
        if (gg) gg.remoteStream = remote;
        if (together.guestDj && together.guestDj.peerId === pid) togetherHostAttachDjAudio();
      });
      call.on('error', () => {});
      try {
        const answer = togetherHostOutgoingStream();
        call.answer(answer, { sdpTransform: togetherLowLatencySdp });
      } catch (e) {
        try { call.close(); } catch (e2) {}
        clean();
      }
    });
    peer.on('error', (err) => {
      if (!alive()) return;
      const type = err && err.type;
      if (type === 'unavailable-id') {
        try { peer.destroy(); } catch (e) {}
        if (together.peer === peer) together.peer = null;
        if ((retry || 0) < 2) togetherHostSignalReissue(code, retry || 0);
        else {
          together.status = '房间码冲突，请关闭房间后重试';
          together.statusType = 'err';
          renderTogetherSheet();
        }
        return;
      }
      together.hostPeerDown = true;
      if (together.mqttHostReady) together.transport = 'mqtt';
      if (peer.destroyed || peer.disconnected) {
        if (peer.destroyed && together.peer === peer) together.peer = null;
        clearTimeout(together.hostRetryTimer);
        together.hostRetryTimer = setTimeout(() => {
          if (!togetherHostActiveFor(code)) return;
          if (together.peer && !together.peer.destroyed) return;
          togetherHostStartPeer(code, (retry || 0) + 1);
        }, Math.min(15000, 2500 * Math.pow(1.6, Math.min(retry || 0, 4))));
      }
    });
  }
  /* ---------- 房主端：原生 PCM 采集 → WebAudio → MediaStream ---------- */
  function closeTogetherHost(sendBye) {
    clearInterval(together.hostTimer);
    together.hostTimer = 0;
    clearTimeout(together.hostSoonTimer);
    together.hostSoonTimer = 0;
    clearTimeout(together.hostRetryTimer);
    together.hostRetryTimer = 0;
    clearTimeout(together.hostDjTimer);
    together.hostDjTimer = 0;
    if (together.role === 'host' && sendBye && together.guests) {
      for (const g of together.guests.values()) {
        try { if (g.conn && g.conn.open) g.conn.send({ t: 'bye' }); } catch (e) {}
      }
    }
    const mqttBus = together.mqttHostBus;
    const mqttPcs = together.mqttHostPcs;
    together.mqttHostBus = null;
    together.mqttHostPcs = new Map();
    const gracePcs = [];
    let needGrace = false;
    if (mqttPcs && mqttPcs.size && sendBye && together.role === 'host' && mqttBus && together.room) {
      // v2.10：给备用线路听众发定向 bye，并短暂保留信令通道以便送达
      for (const [sig, s] of mqttPcs.entries()) {
        try {
          if (s.pc && s.pc.connectionState === 'connected') {
            mqttBus.publish({ v: 1, room: together.room, from: 'h', to: 'g:' + sig, kind: 'bye' });
            needGrace = true;
            gracePcs.push(s);
            continue;
          }
        } catch (e) {}
        try {
          s.closed = true;
          clearTimeout(s.deadline);
          s.deadline = 0;
          s.pc.onicecandidate = null; s.pc.ondatachannel = null; s.pc.ontrack = null; s.pc.onconnectionstatechange = null;
          s.pc.close();
        } catch (e) {}
        try { if (s.conn) s.conn.close(); } catch (e) {}
      }
    } else if (mqttPcs) {
      for (const [, s] of Array.from(mqttPcs.entries())) {
        try {
          s.closed = true;
          clearTimeout(s.deadline);
          s.deadline = 0;
          s.pc.onicecandidate = null; s.pc.ondatachannel = null; s.pc.ontrack = null; s.pc.onconnectionstatechange = null;
          s.pc.close();
        } catch (e) {}
        try { if (s.conn) s.conn.close(); } catch (e) {}
      }
    }
    const finishMqtt = () => {
      for (const s of gracePcs) {
        try {
          s.closed = true;
          clearTimeout(s.deadline);
          s.deadline = 0;
          s.pc.onicecandidate = null; s.pc.ondatachannel = null; s.pc.ontrack = null; s.pc.onconnectionstatechange = null;
          s.pc.close();
        } catch (e) {}
        try { if (s.conn) s.conn.close(); } catch (e) {}
      }
      if (mqttBus) { try { mqttBus.close(); } catch (e) {} }
    };
    if (needGrace) setTimeout(finishMqtt, 380);
    else if (mqttBus) { try { mqttBus.close(); } catch (e) {} }
    if (together.calls) {
      for (const call of Array.from(together.calls.values())) { try { call.close(); } catch (e) {} }
      together.calls.clear();
    }
    if (together.guests) {
      for (const g of Array.from(together.guests.values())) {
        try { if (g.call) g.call.close(); } catch (e) {}
        try { if (g.conn) g.conn.close(); } catch (e) {}
      }
      together.guests.clear();
    }
    const peer = together.peer;
    together.peer = null;
    if (peer) { try { peer.destroy(); } catch (e) {} }
    const savedHost = together.hostHandover ? together.hostSaved : null;
    together.guestDj = null;
    together.hostSaved = null;
    together.hostHandover = false;
    if (savedHost && Array.isArray(savedHost.queue) && savedHost.queue.length) {
      try {
        const list = savedHost.queue.slice();
        const idx = Math.max(0, Math.min(list.length - 1, Number(savedHost.index) || 0));
        if (Number(savedHost.mode) >= 0) player.mode = Number(savedHost.mode);
        playQueueAt(list, idx, { startMs: Math.max(0, Number(savedHost.position) || 0), startPaused: !savedHost.wasPlaying });
      } catch (e) {}
    }
    together.mqttHostReady = false;
    together.hostPeerDown = false;
    together.hostLastQSig = '';
    together.hostLastQSigAt = 0;
    together.transport = '';
  }
  function togetherStopCaptureLocal() {
    if (together.captureAbort) {
      try { together.captureAbort.abort(); } catch (e) {}
      together.captureAbort = null;
    }
    together.captureReader = null;
    if (together.captureProc) {
      try { together.captureProc.onaudioprocess = null; together.captureProc.disconnect(); } catch (e) {}
      together.captureProc = null;
    }
    if (together.captureMute) {
      try { together.captureMute.disconnect(); } catch (e) {}
      together.captureMute = null;
    }
    if (together.captureStream) {
      try { together.captureStream.getTracks().forEach((t) => t.stop()); } catch (e) {}
      together.captureStream = null;
    }
    if (together.captureCtx) {
      try { together.captureCtx.close(); } catch (e) {}
      together.captureCtx = null;
    }
  }
  async function togetherPrepareCapture(timeoutMs) {
    const r = await NF.call('togetherCapture', { action: 'prepare' }, timeoutMs || 180000);
    if (!r || !r.ok) {
      const code = (r && r.code) || 'unknown';
      let msg = (r && r.message) || '无法启动音频采集';
      if (code === 'os') msg = '手机端当房主需要 Android 10 及以上系统';
      else if (code === 'permission') msg = '需要授予录音权限，才能采集本机正在播放的歌曲声音';
      else if (code === 'denied') msg = '未允许音频共享授权，无法创建一起听房间';
      const err = new Error(msg);
      err.code = code;
      throw err;
    }
    together.captureActive = true;
    const port = Number(r.port) || 0;
    if (!port) throw new Error('音频采集端口不可用');
    await togetherStartPcmPipeline(port);
  }
  async function togetherStartPcmPipeline(port) {
    togetherStopCaptureLocal();
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) throw new Error('当前系统不支持 WebAudio，无法创建房间');
    let ctx;
    try { ctx = new AC({ latencyHint: 'interactive', sampleRate: 48000 }); }
    catch (e) { ctx = new AC({ latencyHint: 'interactive' }); }
    try { if (ctx.state === 'suspended') await ctx.resume().catch(() => {}); } catch (e) {}
    const dest = ctx.createMediaStreamDestination();
    const proc = ctx.createScriptProcessor(1024, 2, 2);
    const mute = ctx.createGain();
    mute.gain.value = 0;
    proc.connect(dest);
    proc.connect(mute);
    mute.connect(ctx.destination);
    together.captureCtx = ctx;
    together.captureStream = dest.stream;
    together.captureProc = proc;
    together.captureMute = mute;
    let chunks = [];
    let curChunk = null;
    let curPos = 0;
    let pending = new Uint8Array(0);
    let closed = false;
    const feedBytes = (u8) => {
      if (closed) return;
      let data;
      if (pending.length) {
        data = new Uint8Array(pending.length + u8.length);
        data.set(pending, 0);
        data.set(u8, pending.length);
      } else data = u8;
      const usable = Math.floor(data.length / 4) * 4;
      const rem = data.length - usable;
      pending = rem ? data.slice(usable) : new Uint8Array(0);
      if (usable < 4) return;
      const frames = usable >> 2;
      const out = new Float32Array(frames * 2);
      const dv = new DataView(data.buffer, data.byteOffset, usable);
      for (let i = 0, n = frames * 2; i < n; i++) {
        const v = dv.getInt16(i * 2, true);
        out[i] = v < 0 ? (v / 32768) : (v / 32767);
      }
      chunks.push(out);
      // 音频流到达比播放快时丢弃最旧数据，保证听众听到的是最新进度（总缓存不超过约 0.55 秒）
      if (chunks.length > 26) chunks.splice(0, chunks.length - 18);
    };
    proc.onaudioprocess = (e) => {
      const ob = e.outputBuffer;
      const l = ob.getChannelData(0);
      const r = ob.numberOfChannels > 1 ? ob.getChannelData(1) : l;
      const n = l.length;
      let o = 0;
      if (!closed) {
        while (o < n) {
          if (!curChunk || curPos >= curChunk.length) {
            curChunk = chunks.length ? chunks.shift() : null;
            curPos = 0;
            if (!curChunk) break;
          }
          const avail = (curChunk.length - curPos) >> 1;
          const take = Math.min(n - o, avail);
          for (let i = 0; i < take; i++) {
            l[o + i] = curChunk[curPos++];
            r[o + i] = curChunk[curPos++];
          }
          o += take;
        }
      }
      for (let i = o; i < n; i++) { l[i] = 0; if (r !== l) r[i] = 0; }
    };
    const ctrl = new AbortController();
    together.captureAbort = ctrl;
    let resp;
    try {
      resp = await fetch('http://127.0.0.1:' + port + '/capture.pcm?t=' + Date.now(), {
        method: 'GET', cache: 'no-store', signal: ctrl.signal
      });
    } catch (e) {
      togetherStopCaptureLocal();
      throw new Error('连接本机音频采集流失败');
    }
    if (!resp || !resp.ok || !resp.body) {
      togetherStopCaptureLocal();
      throw new Error('本机音频采集流不可用');
    }
    const reader = resp.body.getReader();
    together.captureReader = reader;
    (async () => {
      try {
        while (true) {
          const rd = await reader.read();
          if (rd.done) break;
          if (rd.value && rd.value.byteLength) feedBytes(rd.value);
        }
      } catch (e) {}
      closed = true;
      if (together.captureReader === reader) {
        together.captureReader = null;
        if (together.role === 'host' && !together.captureStopped) {
          together.captureStopped = true;
          setTimeout(() => {
            if (together.role === 'host' && together.captureStopped) {
              toast('音频共享已被系统停止，一起听房间已关闭', 2600);
              leaveTogether(true);
            }
          }, 150);
        }
      }
    })();
  }
  async function togetherHostCreate() {
    if (together.role || together.joining || together.hostBusy) return;
    if (typeof window.Peer !== 'function' && !(window.TgSignal && typeof window.TgSignal.openRoom === 'function')) {
      together.status = '一起听组件未加载，请检查安装包是否完整';
      together.statusType = 'err';
      if (openSheetId === 'sheetTogether') renderTogetherSheet();
      return;
    }
    together.hostBusy = true;
    together.status = '正在准备音频共享…';
    together.statusType = '';
    if (openSheetId === 'sheetTogether') renderTogetherSheet();
    updateTogetherSubtitles();
    try {
      await ensureTogetherIce(true).catch(() => {});
      await togetherPrepareCapture(180000);
      const code = togetherRandomCode(6);
      together.role = 'host';
      together.room = code;
      together.roomKey = TogetherCore.randomHex(24);
      together.passHash = '';
      together.banKeys = new Set();
      together.rateLimiter = new TogetherCore.RoomRateLimiter();
      together.kicked = false;
      together.intentionalClose = false;
      together.hostBusy = false;
      together.connected = true;
      together.joining = false;
      together.reconnecting = false;
      together.everConnected = false;
      together.hostOffline = false;
      together.reconnectAttempt = 0;
      together.selfId = togetherSelfId();
      together.selfName = togetherSelfName();
      together.rev = 0;
      together.qRev = 0;
      together.queue = null;
      together.members = [];
      together.settings = Object.assign({}, TG_DEFAULT_SETTINGS);
      together.guests = new Map();
      together.calls = new Map();
      together.hostLastQSig = '';
      together.hostLastQSigAt = 0;
      together.mqttHostReady = false;
      together.hostPeerDown = false;
      together.transport = '';
      together.captureStopped = false;
      together.status = '';
      together.statusType = '';
      togetherHostMqttStart(code);
      togetherHostStartPeer(code, 0);
      togetherStartHostBroadcast();
      updateTogetherSubtitles();
      if (openSheetId === 'sheetTogether') renderTogetherSheet();
      toast('房间已创建：' + code, 2200);
    } catch (err) {
      together.hostBusy = false;
      together.status = (err && err.message) || '创建房间失败';
      together.statusType = 'err';
      togetherStopCaptureLocal();
      together.captureActive = false;
      try { NF.call('togetherCapture', { action: 'stop' }).catch(() => {}); } catch (e) {}
      updateTogetherSubtitles();
      if (openSheetId === 'sheetTogether') renderTogetherSheet();
      toast(together.status, 2600);
    }
  }
  function togetherHostSetSetting(key, val) {
    if (together.role !== 'host') return;
    if (key !== 'allowMemberControl' && key !== 'autoPauseOnMemberChange' && key !== 'shareQueue' && key !== 'allowGuestSongs' && key !== 'roomLocked') return;
    const cur = togetherSettings(together.settings);
    cur[key] = !!val;
    together.settings = cur;
    if (key === 'shareQueue') { together.hostLastQSig = ''; together.hostLastQSigAt = 0; }
    if (key === 'allowGuestSongs' && !cur[key] && together.guestDj) {
      try { togetherHostEndGuestDj('host-disabled', { restoreHost: true, toast: true }); } catch (e) {}
    }
    togetherHostBroadcastSoon();
    togetherHostBroadcastNow();
    if (openSheetId === 'sheetTogether') updateTogetherLive(true);
  }
  async function togetherCopyRoomCode() {
    const code = together.room || '';
    if (!code) return;
    let ok = false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(code);
        ok = true;
      }
    } catch (e) {}
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = code;
        ta.style.position = 'fixed'; ta.style.left = '-9999px'; ta.style.top = '0';
        document.body.appendChild(ta);
        ta.focus(); ta.select();
        ok = document.execCommand('copy');
        ta.remove();
      } catch (e) {}
    }
    toast(ok ? '已复制房间码 ' + code : '复制失败，请手动记下房间码 ' + code, 2000);
    const btn = $('#tgCopyBtn');
    if (btn && ok) { btn.textContent = '已复制'; btn.classList.add('done'); setTimeout(() => { if (btn.isConnected) { btn.textContent = '复制'; btn.classList.remove('done'); } }, 1600); }
  }
  function togetherHostPlayAt(idx) {
    if (together.role !== 'host') return;
    const i = Number(idx);
    if (!Number.isInteger(i) || i < 0 || i >= player.queue.length) return;
    if (i === player.index) {
      if (player.status !== 'playing') togglePlay();
    } else {
      playQueueAt(player.queue.slice(), i);
    }
    togetherHostBroadcastSoon();
  }
  function togetherHostQueueHtml() {
    const q = togetherHostQueueView();
    const s = togetherSettings(together.settings);
    if (!s.shareQueue) {
      return '<div class="tg-sec tg-queue-sec"><div class="tg-sec-head"><b>房间歌单</b><span>未共享</span></div><div class="tg-queue-empty">已关闭共享，听众看不到你的播放队列</div></div>';
    }
    const songs = Array.isArray(q.songs) ? q.songs : [];
    const hostDj = together.guestDj;
    const qTitle = hostDj ? ('「' + (hostDj.name || '听众') + '」的歌单') : '房间歌单';
    if (!songs.length) {
      return '<div class="tg-sec tg-queue-sec"><div class="tg-sec-head"><b>' + esc(qTitle) + '</b><span>0 首</span></div><div class="tg-queue-empty">' + (hostDj ? 'DJ 暂未共享歌单' : '播放队列为空，先播放几首歌吧') + '</div></div>';
    }
    const rows = songs.map((song) => {
      const idx = Number(song.index);
      const cur = idx === Number(q.index);
      return '<button type="button" class="tg-qrow' + (cur ? ' cur' : '') + '" data-tg-play="' + idx + '">' +
        '<span class="tg-qidx">' + (cur ? icon('volume', 13) : (idx + 1)) + '</span>' +
        '<span class="tg-qmain"><b>' + esc(song.title || '—') + '</b><span>' + esc(song.artist || '未知歌手') + '</span></span>' +
        (cur ? '<span class="tg-qnow">正在播</span>' : '') +
      '</button>';
    }).join('');
    const total = Number(q.total) || songs.length;
    const range = total > songs.length ? (' · ' + (Number(q.base) + 1) + '–' + (Number(q.base) + songs.length)) : '';
    return '<div class="tg-sec tg-queue-sec">' +
      '<div class="tg-sec-head"><b>' + esc(qTitle) + '</b><span>' + total + ' 首' + range + '</span></div>' +
      '<div class="tg-qlist">' + rows + '</div>' +
    '</div>';
  }
  function togetherHostSig() {
    const cur = currentTrack();
    const guests = togetherHostHelloGuests();
    const s = togetherSettings(together.settings);
    const q = togetherHostQueueView();
    return [
      'host', together.room, cur ? cur.uid : '', cur ? cur.cover : '', player.status,
      guests.length, guests.map((g) => (g.id || g.peerId) + ':' + (g.name || '')).join(','),
      (s.allowMemberControl ? 1 : 0) + '' + (s.autoPauseOnMemberChange ? 1 : 0) + '' + (s.shareQueue ? 1 : 0) + '' + (s.allowGuestSongs ? 1 : 0),
      together.guestDj ? ('dj:' + together.guestDj.peerId + ':' + ((together.guestDj.song && together.guestDj.song.uid) || '') + ':' + (together.guestDj.playing ? 1 : 0)) : '',
      together.transport || '', together.mqttHostReady ? 1 : 0,
      q.total, q.index, q.songs.map((x) => x.uid).join('|')
    ].join('~');
  }
  function togetherHostInner() {
    const cur = currentTrack();
    const playing = !!(cur && player.status === 'playing');
    const s = togetherSettings(together.settings);
    const guests = togetherHostHelloGuests();
    const title = cur ? cur.title : '还没有播放歌曲';
    const artist = cur ? cur.artist : '打开任意歌曲播放，好友会同步听到';
    const cover = cur && cur.cover ? sizedCover(cur.cover, 320) : PLACEHOLDER;
    const members = [{ id: together.selfId, name: together.selfName, role: 'host' }].concat(
      guests.map((g) => ({ id: g.id || g.peerId, name: g.name || '听众', role: 'guest' }))
    );
    const memberHtml = members.map((m) => {
      const role = m.role === 'host' ? 'host' : 'guest';
      const isMe = m.id === together.selfId;
      const name = String(m.name || (role === 'host' ? '房主' : '听众')).slice(0, 24);
      let kickChip = '';
      if (!isMe && role === 'guest') {
        const gg = [...together.guests.values()].find((x) => (x.id || x.peerId) === m.id && x.hello);
        if (gg) kickChip = '<button type="button" data-tg-kick="' + esc(gg.peerId) + '" style="margin-left:4px;border:none;background:rgba(127,127,127,0.16);color:inherit;border-radius:8px;font-size:11px;padding:2px 5px">移出</button>';
      }
      return '<span class="tg-member' + (isMe ? ' me' : '') + '">' +
        '<i>' + esc(name.slice(0, 1)) + '</i>' +
        '<b>' + esc(name) + '</b>' +
        '<em class="' + role + '">' + (role === 'host' ? '房主' : '听众') + '</em>' + kickChip +
      '</span>';
    }).join('');
    const settingRows = [
      ['allowMemberControl', '成员可控制播放', '允许听众暂停、切歌、点歌与拖动进度'],
      ['allowGuestSongs', '允许听众播放自己的歌', '听众可播放自己的歌单，全房间同步听到'],
      ['shareQueue', '共享房间歌单', '听众能看到并点播你的播放队列'],
      ['autoPauseOnMemberChange', '成员进出自动暂停', '有人加入或离开时先暂停播放'],
      ['roomLocked', '锁定房间', '开启后拒绝新成员加入，已在房间不受影响']
    ].map(([key, label, desc]) =>
      '<label class="tg-switch-row">' +
        '<span class="tg-switch-txt"><b>' + esc(label) + '</b><small>' + esc(desc) + '</small></span>' +
        '<span class="tg-switch"><input type="checkbox" data-tg-setting="' + key + '"' + (s[key] ? ' checked' : '') + '><i></i></span>' +
      '</label>'
    ).join('');
    const lineText = together.transport === 'mqtt' ? '备用线路' : '直连线路';
    const dj = together.guestDj;
    const djBar = dj
      ? '<div class="tg-dj-bar"><span class="tg-dj-tag">' + icon('volume', 14) + '<b>' + esc(dj.name || '听众') + '</b> 正在播放自己的歌</span><button type="button" class="tg-btn tg-dj-btn" id="tgTakeBack">收回播放权</button></div>'
      : '';
    const meta = [
      playing ? '正在播放' : '已暂停',
      dj ? ('DJ：' + (dj.name || '听众')) : (guests.length ? (guests.length + ' 位听众在房间') : '等待好友加入'),
      lineText
    ].map((t) => '<span>' + esc(t) + '</span>').join('');
    return '<div class="tg-session tg-host-session">' +
      '<div class="tg-session-top">' +
        '<span class="tg-live-dot' + (playing ? ' on' : '') + '"></span>' +
        '<div class="tg-session-main"><b>我的房间</b><span>把房间码告诉好友，输入即可加入</span></div>' +
        '<span class="tg-host-pill">房主</span>' +
      '</div>' +
      '<div class="tg-roomcode-card">' +
        '<span class="tg-roomcode" id="tgRoomCode">' + esc(together.room) + '</span>' +
        '<button type="button" class="tg-copybtn" id="tgCopyBtn">复制</button>' +
      '</div>' +
      '<div style="display:flex;gap:8px;margin-bottom:10px">' +
        '<button type="button" class="tg-btn ghost" id="tgCopyInviteAndroid" style="flex:1;font-size:12px">复制邀请链接</button>' +
        '<button type="button" class="tg-btn ghost" id="tgToggleQrAndroid" style="flex:1;font-size:12px">二维码邀请</button>' +
      '</div>' +
      '<div id="tgQrWrapAndroid" style="display:none;text-align:center;margin-bottom:10px"><img id="tgQrImgAndroid" width="168" height="168" alt="邀请二维码" style="border-radius:12px;background:#fff;padding:8px"><div class="tg-hint" style="font-size:11px">扫码或点链接自动带密钥进房</div></div>' +
      '<div class="tg-audio-row">' +
        '<span class="tg-audio ok">' + icon('check', 15) + '实时共享本机播放声音</span>' +
        '<span class="tg-audio-sub">' + (guests.length ? '好友正在同步收听' : '等待好友加入后自动推送音频') + '</span>' +
      '</div>' +
      djBar +
      '<div class="tg-now">' +
        '<span class="tg-now-art"><img src="' + esc(cover) + '" alt="" onerror="this.onerror=null;this.dataset.fallback=1;this.classList.add(&quot;is-fallback&quot;);this.src=window.__PH"></span>' +
        '<div class="tg-now-main"><b>' + esc(title) + '</b><span>' + esc(artist) + '</span></div>' +
        '<span class="tg-now-state">' + icon(playing ? 'pause' : 'play', 15) + '</span>' +
      '</div>' +
      '<div class="tg-sec">' +
        '<div class="tg-sec-head"><b>房间成员</b><span>' + members.length + ' 人</span></div>' +
        '<div class="tg-members">' + memberHtml + '</div>' +
        '<div class="tg-room-meta">' + meta + '</div>' +
      '</div>' +
      '<div class="tg-sec tg-host-settings">' +
        '<div class="tg-sec-head"><b>房间设置</b><span>仅房主可改</span></div>' +
        '<div class="tg-settings">' + settingRows + '</div>' +
        '<div style="margin-top:10px"><div class="tg-hint" style="font-size:12px;margin-bottom:5px">房间密码 ' + (together.passHash ? '（已启用）' : '（未启用）') + '</div>' +
        '<div style="display:flex;gap:6px"><input id="tgHostPassAndroid" type="password" maxlength="32" placeholder="2–32 位密码" style="flex:1;padding:7px 9px;border-radius:10px;border:1px solid rgba(127,127,127,0.25);background:transparent;color:inherit;font-size:13px">' +
        '<button type="button" class="tg-btn primary" data-tg-pass-act="set" style="padding:6px 10px;font-size:12px">保存</button>' +
        '<button type="button" class="tg-btn ghost" data-tg-pass-act="clear" style="padding:6px 10px;font-size:12px">清除</button></div></div>' +
      togetherHostQueueHtml() +
      '<p class="tg-hint">你播放、暂停、切歌或拖动进度时，好友会同步听到并更新状态；创建房间期间请保持 Fairy Music 在后台运行，不要强行结束应用。</p>' +
    '</div>';
  }

  /* ============================ 跨设备凭证、同步与续播 + 安全邀请 ============================ */
  let identityMgrAndroid = null;
  function hydrateAndroidInviteQr() {
    const img = document.getElementById('tgQrImgAndroid');
    if (!img || !together.room) return;
    const url = TogetherCore.buildTogetherInviteUrl({ room: together.room, key: together.roomKey || '' });
    if (img.dataset.u !== url && typeof window.qrcode === 'function') {
      try { const qr = window.qrcode(0, 'M'); qr.addData(url); qr.make(); img.src = qr.createDataURL(4, 2); img.dataset.u = url; } catch (e) {}
    }
  }
  function androidTrackUid(t) { return String((t && (t.uid || (t.platform && t.id != null ? t.platform + ':' + t.id : ''))) || ''); }
  function tgAndroidIdPanelHTML() {
    if (!identityMgrAndroid) return '';
    const v = identityMgrAndroid.getViewState();
    const myId = v.deviceId;
    const esc = (x) => escHtmlSafe(x);
    const peers = Object.values(v.members || {}).filter((m) => m && m.deviceId !== myId).map((m) => {
      const online = (Date.now() - (Number(m.lastSeenAt) || 0)) < 45000;
      const song = m.session && m.session.song && m.session.song.title ? String(m.session.song.title) : '';
      const room = m.session && m.session.together && m.session.together.room ? String(m.session.together.room) : '';
      return { m, online, song, room };
    });
    const pairBox = v.pairHost ? '<div style="margin-top:8px;padding:8px 10px;border-radius:12px;background:rgba(90,160,255,0.12);text-align:center"><div class="tg-hint" style="font-size:12px">' + (v.pairHost.role === 'joiner' ? '正在用配对码请求绑定（自动重试中）' : '本机配对码（3 分钟内有效）') + '</div><div style="font-size:26px;font-weight:800;letter-spacing:6px">' + esc(v.pairHost.code) + '</div></div>' : '';
    const peerRows = peers.length ? peers.map(({ m, online, song, room }) =>
      '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 0;border-bottom:1px solid rgba(127,127,127,0.1)">' +
        '<div style="flex:1;min-width:140px"><b style="font-size:13px">' + esc(m.name || '设备') + '</b> <small style="opacity:0.7">(' + (m.kind === 'android' ? '手机' : '电脑') + ' · ' + (online ? '在线' : '离线') + ')</small>' +
          '<div class="tg-hint" style="font-size:11px">' + (song ? '正在听《' + esc(song) + '》' : (room ? '一起听房间 ' + esc(room) : '凭证已统一')) + '</div></div>' +
        '<div style="display:flex;gap:6px;flex-wrap:wrap">' +
          '<button type="button" class="tg-btn ghost" data-tg-id-act="push-play" data-dev="' + esc(m.deviceId) + '" style="font-size:11px;padding:4px 8px">推送继续听</button>' +
          (room ? '<button type="button" class="tg-btn primary" data-tg-id-act="take-otg" data-dev="' + esc(m.deviceId) + '" style="font-size:11px;padding:4px 8px">接力一起听</button>' : '') +
        '</div>' +
      '</div>'
    ).join('') : '<div class="tg-hint" style="font-size:12px;margin-top:6px">暂无其他已统一凭证的设备。配对后可双向同步平台账号与收藏，并跨设备续播。</div>';
    return '<div class="tg-sec" id="tgAndroidIdBlock" style="margin-top:12px">' +
      '<div class="tg-sec-head"><b>跨设备身份与继续听</b><span>' + (v.bound ? '已统一凭证' : '独立凭证') + '</span></div>' +
      '<div class="tg-hint" style="font-size:12px;line-height:1.6">本机：' + esc(v.deviceName) + '（' + esc(myId.slice(0, 8)) + '）· 凭证号 ' + esc(v.identityId.slice(0, 10)) + '</div>' +
      '<div style="display:flex;gap:6px;margin-top:6px"><input id="tgAndroidDevName" type="text" maxlength="24" value="' + esc(v.deviceName) + '" placeholder="设备名称" style="flex:1;padding:7px 9px;border-radius:10px;border:1px solid rgba(127,127,127,0.25);background:transparent;color:inherit;font-size:13px"><button type="button" class="tg-btn ghost" data-tg-id-act="save-name" style="font-size:12px">改名</button></div>' +
      pairBox +
      '<div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap"><button type="button" class="tg-btn ghost" data-tg-id-act="pair-host" style="font-size:12px">生成配对码</button><input id="tgAndroidPairInput" type="text" maxlength="40" placeholder="6 位配对码" style="flex:1;min-width:120px;padding:7px 9px;border-radius:10px;border:1px solid rgba(127,127,127,0.25);background:transparent;color:inherit;font-size:13px"><button type="button" class="tg-btn primary" data-tg-id-act="pair-join" style="font-size:12px">绑定</button></div>' +
      '<div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap"><button type="button" class="tg-btn ghost" data-tg-id-act="sync-now" style="font-size:12px">同步账号与收藏</button><button type="button" class="tg-btn ghost" data-tg-id-act="unbind" style="font-size:12px">解绑</button></div>' +
      '<div style="margin-top:6px">' + peerRows + '</div>' +
    '</div>';
  }
  function escHtmlSafe(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function mountAndroidIdPanel() {
    if (openSheetId !== 'sheetTogether') return;
    const box = document.getElementById('tgBody');
    if (!box || document.getElementById('tgAndroidIdBlock')) return;
    box.insertAdjacentHTML('beforeend', tgAndroidIdPanelHTML());
  }
  setInterval(() => {
    if (openSheetId !== 'sheetTogether' || !identityMgrAndroid) return;
    const cur = document.getElementById('tgAndroidIdBlock');
    if (!cur) { mountAndroidIdPanel(); return; }
    const ae = document.activeElement;
    if (ae && cur.contains(ae) && ae.tagName === 'INPUT') return;
    const tmp = document.createElement('div');
    tmp.innerHTML = tgAndroidIdPanelHTML();
    if (tmp.firstElementChild) cur.replaceWith(tmp.firstElementChild);
  }, 2500);
  const _origRenderTogetherSheetWrap = renderTogetherSheet;
  renderTogetherSheet = function () {
    _origRenderTogetherSheetWrap.apply(this, arguments);
    try { mountAndroidIdPanel(); } catch (e) {}
  };
  function initAndroidIdentitySync() {
    if (identityMgrAndroid) return identityMgrAndroid;
    if (!window.TgSignal || typeof window.TgSignal.openMesh !== 'function' || !NF || typeof NF.call !== 'function') return null;
    const PFS = ['netease', 'qq', 'kugou', 'bilibili', 'qishui', 'youtube', 'spotify'];
    identityMgrAndroid = new IdentitySyncManager({
      openMesh: (topic, handlers) => (window.TgSignal.openHybridMesh || window.TgSignal.openMesh)(topic, handlers),
      loadIdentity: () => (state.settings && state.settings.identitySync) || null,
      saveIdentity: (st) => { state.settings = Object.assign({}, state.settings, { identitySync: st }); try { saveState(); } catch (e) {} },
      deviceMeta: () => ({ kind: 'android', name: (state.settings.identitySync && state.settings.identitySync.deviceName) || '' }),
      getAccountsBundle: async () => {
        const res = await NF.call('platformAuth', { action: 'all' }, 8000).catch(() => null);
        const accs = (res && res.accounts) || {};
        const out = {};
        for (const pf of PFS) {
          const it = accs[pf];
          if (it && it.cookie && it.loggedIn !== false) out[pf] = { cookie: String(it.cookie), updatedAt: Number(it.at) || 1, meta: { nickname: String(it.nickname || '') } };
        }
        return out;
      },
      applyAccountsBundle: async (merged) => {
        const res = await NF.call('platformAuth', { action: 'all' }, 8000).catch(() => null);
        const cur = (res && res.accounts) || {};
        let n = 0;
        for (const pf of PFS) {
          const it = merged[pf];
          if (!it || !it.cookie) continue;
          if (cur[pf] && cur[pf].cookie === it.cookie) continue;
          const r = await NF.call('platformAuth', {
            action: 'save', platform: pf, cookie: it.cookie,
            at: Number(it.updatedAt) || Date.now(),
            meta: { nickname: (it.meta && it.meta.nickname) || '' }
          }, 8000).catch(() => null);
          if (r && r.ok !== false) n++;
        }
        if (n > 0) { accountsState.loaded = false; try { await loadAccounts(); } catch (e) {} }
        return n;
      },
      getLibraryBundle: async () => ({
        favorites: state.liked.slice(0, 3000).map((t) => Object.assign({}, cleanTrack(t), { uid: androidTrackUid(t) })).filter((t) => t.uid),
        localPlaylists: state.playlists.slice(0, 200).map((p) => ({ id: p.id, name: p.name, songs: p.tracks.map((t) => Object.assign({}, cleanTrack(t), { uid: androidTrackUid(t) })) })),
        recent: state.recent.slice(0, 60).map((t) => Object.assign({}, cleanTrack(t), { uid: androidTrackUid(t) })),
        history: []
      }),
      applyLibraryBundle: async (incoming) => {
        try {
          const byUid = new Map();
          state.liked.forEach((t) => { const u = androidTrackUid(t); if (u) byUid.set(u, t); });
          (incoming.favorites || []).forEach((s) => {
            const nt = normalizeTrack(s);
            if (nt) { const u = androidTrackUid(nt); if (!byUid.has(u)) byUid.set(u, nt); }
          });
          state.liked = Array.from(byUid.values()).slice(0, 3000);
          (incoming.localPlaylists || []).slice(0, 200).forEach((ip) => {
            if (!ip || !ip.name) return;
            let local = state.playlists.find((p) => p.id === ip.id) || state.playlists.find((p) => p.name === ip.name);
            const tracks = (ip.songs || ip.tracks || []).map(normalizeTrack).filter(Boolean);
            if (!local) { local = { id: String(ip.id || genId()), name: String(ip.name).slice(0, 60), tracks: [] }; state.playlists.push(local); }
            const set = new Set(local.tracks.map(androidTrackUid));
            tracks.forEach((t) => { const u = androidTrackUid(t); if (u && !set.has(u)) { local.tracks.push(t); set.add(u); } });
          });
          saveState();
          try { if (typeof renderHome === 'function') renderHome(); } catch (e) {}
          try { if (typeof renderLibrarySheet === 'function' && openSheetId === 'sheetLibrary') renderLibrarySheet(); } catch (e) {}
        } catch (e) {}
        return { bundle: incoming };
      },
      getSessionSnapshot: () => ({
        queue: player.queue.slice(0, 80).map((t) => cleanTrack(t)),
        index: Number(player.index) || 0,
        positionSec: (Number(player.position) || 0) / 1000,
        isPlaying: player.status === 'playing',
        song: currentTrack() || null,
        together: together.role ? { role: together.role, room: together.room, roomKey: together.roomKey || '' } : null
      }),
      applyHandoff: async ({ kind, playback, together: tgField }) => {
        const posMs = Math.max(0, Math.round((Number(playback && playback.positionSec) || 0) * 1000));
        const tg = (tgField && tgField.room) ? tgField : (playback && playback.together);
        if (kind === 'together' && tg && tg.room) {
          openTogetherSheet();
          if (together.role === 'guest' && together.room !== tg.room) leaveTogether(true);
          if (!together.role) joinTogether(tg.room, { roomKey: tg.roomKey || '' }).catch(() => {});
          return { ok: true, message: '已在手机加入一起听房间' };
        }
        if (together.role === 'guest') leaveTogether(true);
        const q = Array.isArray(playback && playback.queue) ? playback.queue.filter(Boolean).map(normalizeTrack).filter(Boolean) : [];
        if (!q.length && playback && playback.song) q.push(normalizeTrack(playback.song));
        if (!q.length) return { ok: false, message: '没有可续播的歌曲' };
        await playQueueAt(q, Math.max(0, Number(playback.index) || 0), { startMs: posMs });
        toast('已跨设备接力播放', 2200);
        return { ok: true, message: '手机已继续播放' };
      },
      stopLocalPlayback: () => {
        if (together.role === 'guest') leaveTogether(true);
        if (player.status === 'playing') { try { togglePlay(); } catch (e) {} }
      },
      releaseTogether: () => {
        if (together.role === 'guest') leaveTogether(true);
        else if (player.status === 'playing') { try { togglePlay(); } catch (e) {} }
      },
      onStateChange: () => {},
      onSyncCompleted: ({ appliedAccounts }) => { if (appliedAccounts > 0) toast('已同步并统一 ' + appliedAccounts + ' 个平台账号', 2400); },
      toast: (text) => toast(text, 2600)
    });
    identityMgrAndroid.start();
    return identityMgrAndroid;
  }
  setTimeout(() => { try { initAndroidIdentitySync(); } catch (e) {} }, 2000);

  function handleFairyDeepLink(url) {
    const u = String(url || '').trim();
    if (!u.startsWith('fairymusic://')) return false;
    const m = initAndroidIdentitySync();
    if (u.indexOf('pair') >= 0) {
      openTogetherSheet();
      if (m) { const r = m.joinPair(u); toast((r && r.message) || '正在配对…', 3000); }
      return true;
    }
    const inv = TogetherCore.parseTogetherInvite(u);
    if (inv.room) {
      openTogetherSheet();
      setTimeout(() => {
        if (together.role === 'guest' && together.room === inv.room) return;
        if (together.role) leaveTogether(true);
        joinTogether(inv.room, { roomKey: inv.key || '' }).catch(() => {});
      }, 150);
      return true;
    }
    return false;
  }
  window.__fairyDeepLink = (url) => {
    try { NF.sync('consumeDeepLink'); } catch (e) {}
    handleFairyDeepLink(url);
  };
  setTimeout(() => {
    try {
      const link = NF.sync('consumeDeepLink');
      if (link && typeof link === 'string' && link) handleFairyDeepLink(link);
    } catch (e) {}
  }, 2600);

  (function bindAndroidSecurityEvents() {
    const root = document.getElementById('sheetTogether') || document.getElementById('tgBody');
    if (!root || root._secBound) return;
    root._secBound = true;
    root.addEventListener('click', async (e) => {
      const kick = e.target.closest('[data-tg-kick]');
      if (kick) { togetherHostKickGuest(kick.dataset.tgKick); return; }
      if (e.target.closest('#tgCopyInviteAndroid')) {
        const text = TogetherCore.buildTogetherInviteText({ room: together.room, key: together.roomKey || '' });
        try { await navigator.clipboard.writeText(text); toast('邀请链接已复制（含加密密钥）', 2200); } catch (err) { toast('复制失败，请手动分享房间码 ' + together.room, 2600); }
        return;
      }
      if (e.target.closest('#tgToggleQrAndroid')) {
        const w = document.getElementById('tgQrWrapAndroid');
        if (w) { const open = w.style.display === 'none'; w.style.display = open ? 'block' : 'none'; if (open) hydrateAndroidInviteQr(); }
        return;
      }
      if (e.target.closest('#tgPasteInviteAndroid')) {
        try {
          const t = await navigator.clipboard.readText();
          const inp = document.getElementById('tgCode');
          if (inp) inp.value = String(t || '').slice(0, 200);
          if (!inp || !inp.value.trim()) { toast('剪贴板为空', 1800); return; }
          joinTogether(inp.value);
        } catch (err) { toast('请直接粘贴邀请链接到房间码输入框后点加入', 2400); }
        return;
      }
      const pBtn = e.target.closest('[data-tg-pass-act]');
      if (pBtn) {
        if (together.role !== 'host') return;
        if (pBtn.dataset.tgPassAct === 'clear') {
          together.passHash = '';
          toast('已清除房间密码', 2000);
        } else {
          const inp = document.getElementById('tgHostPassAndroid');
          const raw = inp ? inp.value.trim() : '';
          if (!TogetherCore.isValidRoomPassword(raw)) { toast('密码长度需 2–32 位', 2200); return; }
          together.passHash = TogetherCore.hashRoomPassword(together.room, TogetherCore.sanitizeRoomPasswordInput(raw));
          toast('房间密码已设置生效', 2000);
        }
        updateTogetherLive(true);
        return;
      }
      const idBtn = e.target.closest('[data-tg-id-act]');
      if (idBtn) {
        const m = initAndroidIdentitySync();
        if (!m) { toast('跨设备模块未就绪', 2000); return; }
        const act = idBtn.dataset.tgIdAct, dev = idBtn.dataset.dev || '';
        if (act === 'save-name') {
          const inp = document.getElementById('tgAndroidDevName');
          m.setDeviceName(inp ? inp.value : ''); toast('已更新设备名称', 1600);
        } else if (act === 'pair-host') {
          const r = m.startPairHost(); if (r && r.ok) toast('配对码：' + r.code + '（3 分钟有效）', 3600);
        } else if (act === 'pair-join') {
          const inp = document.getElementById('tgAndroidPairInput');
          const r = m.joinPair(inp ? inp.value.trim() : '');
          toast((r && r.message) || '正在配对', r && r.ok ? 2600 : 2600);
          if (inp && r && r.ok) inp.value = '';
        } else if (act === 'sync-now') {
          toast('正在同步平台账号与收藏…', 2000);
          m.syncAllNow().then((r) => toast(r && r.ok ? '已与在线设备合并同步' : '暂未发现在线协同设备', 2400));
        } else if (act === 'unbind') {
          m.unbindLocal(); toast('已恢复本机独立凭证', 2200);
        } else if (act === 'push-play' && dev) {
          m.requestHandoff(dev, 'play').then((r) => toast((r && r.message) || '已处理', 2600));
        } else if (act === 'take-otg' && dev) {
          const v = m.getViewState();
          const mem = Object.values(v.members || {}).find((x) => x && x.deviceId === dev);
          const tg = mem && mem.session && mem.session.together;
          if (!tg || !tg.room) { toast('对方当前不在一起听中', 2000); return; }
          if (together.role === 'guest' && together.room === tg.room) { toast('本机已在该房间', 2000); return; }
          if (together.role) leaveTogether(true);
          const target = tg.room;
          joinTogether(target, { roomKey: tg.roomKey || '' }).then(async () => {
            const t0 = Date.now();
            while (Date.now() - t0 < 18000) {
              if (together.role === 'guest' && together.room === target && together.connected) {
                const rel = await m.requestHandoff(dev, 'release');
                toast(rel && rel.ok ? '已接力一起听，原设备已释放' : '已在本机加入一起听', 2800);
                return;
              }
              if (!together.role) return;
              await new Promise((r) => setTimeout(r, 300));
            }
          });
        }
      }
    });
  })();

  /* ============================ 下载管理（v1.4） ============================ */
  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n <= 0) return '0 B';
    if (n < 1024) return Math.round(n) + ' B';
    if (n < 1048576) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB';
    return (n / 1048576).toFixed(1) + ' MB';
  }
  function downloadDone() { return downloads.items.filter((x) => x && x.status === 'completed'); }
  function downloadActive() { return downloads.items.filter((x) => x && x.status !== 'completed'); }
  function downloadTaskFor(uid) {
    if (!uid) return null;
    return downloads.items.find((x) => x && (x.id === uid || x.uid === uid || ('netease:' + x.songId) === uid)) || null;
  }
  function dlProgressInfo(x) {
    const total = Number(x.total) || 0;
    const rec = Number(x.received) || 0;
    if (x.status === 'failed') return { pct: 0, indet: false, text: '下载失败：' + (x.error || '请重试') };
    if (total > 0) {
      const pct = clamp(Math.floor(rec / total * 100), 0, 99);
      return { pct, indet: false, text: '正在下载 ' + pct + '% · ' + fmtBytes(rec) + ' / ' + fmtBytes(total) };
    }
    if (rec > 0) return { pct: 0, indet: true, text: '正在下载 · 已接收 ' + fmtBytes(rec) };
    return { pct: 0, indet: true, text: '正在连接下载源…' };
  }
  function refreshDownloads(render = true) {
    let list = [];
    try {
      const res = NF.sync('downloads');
      if (res && Array.isArray(res.items)) list = res.items;
      else if (Array.isArray(res)) list = res;
    } catch (e) { list = []; }
    downloads.items = list.filter((x) => x && x.id);
    const structSig = downloads.items.map((x) => [x.id, x.status, x.error || '', x.quality || ''].join(':')).join('|');
    const structChanged = structSig !== downloads.structSig;
    downloads.structSig = structSig;
    updateDownloadSubtitles();
    if (render && openSheetId === 'sheetDownloads') {
      if (structChanged) renderDownloadSheet();
      else updateDownloadProgress();
    }
    syncDownloadPoll();
    return downloads.items;
  }
  function startDownloadPoll() {
    if (downloads.pollTimer) return;
    downloads.pollTimer = setInterval(() => {
      refreshDownloads(true);
    }, 650);
  }
  function stopDownloadPoll() {
    if (downloads.pollTimer) { clearInterval(downloads.pollTimer); downloads.pollTimer = 0; }
  }
  function stopDownloadPollIfIdle() {
    const busy = downloadActive().some((x) => x.status === 'downloading');
    if (openSheetId !== 'sheetDownloads' && !busy) stopDownloadPoll();
  }
  function syncDownloadPoll() {
    const busy = downloadActive().some((x) => x.status === 'downloading');
    if (openSheetId === 'sheetDownloads' || busy) startDownloadPoll();
    else stopDownloadPoll();
  }
  function updateDownloadSubtitles() {
    const done = downloadDone().length;
    const act = downloadActive().filter((x) => x.status === 'downloading').length;
    const fail = downloadActive().filter((x) => x.status === 'failed').length;
    const mineText = !done && !act && !fail ? '暂无下载' : ('已完成 ' + done + ' 首' + (act ? ' · 正在下载 ' + act + ' 首' : '') + (fail ? ' · 失败 ' + fail + ' 首' : ''));
    ['mineDownloadSub', 'setDownloadSub'].forEach((id) => { const el = $('#' + id); if (el) el.textContent = mineText; });
    const more = $('#moreDlSub');
    if (more) {
      const cur = currentTrack();
      const st = cur ? downloadTaskFor(cur.uid) : null;
      if (!cur) more.textContent = '保存到手机，离线也能听';
      else if (!st) more.textContent = '保存到手机，离线也能听';
      else if (st.status === 'completed') more.textContent = '已下载到手机 · 点击播放';
      else if (st.status === 'downloading') more.textContent = '正在下载 ' + dlProgressInfo(st).text.replace(/^正在下载\s*/, '');
      else more.textContent = '上次下载失败 · 点击重试';
    }
  }
  function dlEmpty(name, title, sub) {
    return '<div class="sheet-empty dl-empty">' + icon(name, 30) + '<b>' + esc(title) + '</b><span>' + esc(sub) + '</span></div>';
  }
  function dlArtHtml(x) {
    return '<span class="dl-art">' + (x.cover ? '<img src="' + esc(sizedCover(x.cover, 120)) + '" alt="" loading="lazy" onerror="this.style.display=\'none\'">' : icon('music', 20)) + '</span>';
  }
  function dlDoneRow(x) {
    const quality = x.quality || '标准音质';
    return '<div class="dl-row" data-dl-row="' + esc(x.id) + '">' + dlArtHtml(x) +
      '<span class="dl-main"><b>' + esc(x.title || '未知歌曲') + '</b><small>' + esc(x.artist || '未知歌手') + ' · ' + esc(quality) + ' · ' + fmtBytes(x.size || x.total) + '</small></span>' +
      '<button type="button" class="dl-act play" data-dl-play="' + esc(x.id) + '" aria-label="播放">' + icon('play', 16) + '</button>' +
      '<button type="button" class="dl-act del" data-dl-del="' + esc(x.id) + '" aria-label="删除">' + icon('trash', 16) + '</button>' +
      '</div>';
  }
  function dlActiveRow(x) {
    const info = dlProgressInfo(x);
    const failed = x.status === 'failed';
    const bar = failed ? '' : '<span class="dl-bar' + (info.indet ? ' indet' : '') + '"><i data-dl-bar="' + esc(x.id) + '" style="width:' + info.pct + '%"></i></span>';
    const main = failed
      ? '<b>' + esc(x.title || '未知歌曲') + '</b><small class="dl-prog err" data-dl-prog="' + esc(x.id) + '">' + esc(info.text) + '</small>'
      : '<b>' + esc(x.title || '未知歌曲') + '</b><small class="dl-prog" data-dl-prog="' + esc(x.id) + '">' + esc(info.text) + '</small>' + bar;
    const actBtn = failed
      ? '<button type="button" class="dl-act play" data-dl-retry="' + esc(x.id) + '" aria-label="重试">' + icon('refresh', 16) + '</button>'
      : '<button type="button" class="dl-act del" data-dl-cancel="' + esc(x.id) + '" aria-label="取消下载">' + icon('close', 16) + '</button>';
    return '<div class="dl-row dl-active-row' + (failed ? ' failed' : '') + '" data-dl-row="' + esc(x.id) + '">' + dlArtHtml(x) +
      '<span class="dl-main">' + main + '</span>' + actBtn +
      '<button type="button" class="dl-act del" data-dl-del="' + esc(x.id) + '" aria-label="移除">' + icon('trash', 16) + '</button>' +
      '</div>';
  }
  function renderDownloadSheet() {
    const done = downloadDone();
    const active = downloadActive();
    const running = active.filter((x) => x.status === 'downloading').length;
    const failed = active.length - running;
    const dc = $('#dlDoneCount'); if (dc) dc.textContent = String(done.length);
    const ac = $('#dlActiveCount'); if (ac) ac.textContent = String(active.length);
    const tabs = $('#dlTabs');
    if (tabs) {
      tabs.dataset.tab = downloads.tab;
      $$('#dlTabs button').forEach((b) => b.classList.toggle('active', b.dataset.dltab === downloads.tab));
    }
    const sub = $('#dlSub');
    if (sub) sub.textContent = running || failed
      ? ('已完成 ' + done.length + ' 首 · 正在下载 ' + running + ' 首' + (failed ? ' · 失败 ' + failed + ' 首' : ''))
      : ('已完成 ' + done.length + ' 首 · 保存在手机应用目录');
    const clearBtn = $('#dlClearDone');
    if (clearBtn) {
      clearBtn.hidden = !(downloads.tab === 'done' && done.length > 0);
      clearBtn.disabled = !!downloads.clearing;
      clearBtn.textContent = downloads.clearing ? '清空中…' : '清空已完成';
    }
    const body = $('#dlBody');
    if (!body) return;
    if (downloads.tab === 'done') {
      body.innerHTML = done.length ? done.map(dlDoneRow).join('') : dlEmpty('download', '还没有下载的歌曲', '在播放页点击「更多」→「下载当前歌曲」，保存后没有网络也能听');
    } else {
      body.innerHTML = active.length ? active.map(dlActiveRow).join('') : dlEmpty('cloud', '当前没有下载任务', '下载中的歌曲会显示在这里，可查看进度、取消或重试');
    }
  }
  async function clearCompletedDownloads() {
    if (downloads.clearing) return;
    const before = downloadDone().length;
    if (!before) return;
    const ok = await openDialog({
      title: '清空已完成下载',
      message: '将删除 ' + before + ' 首已下载歌曲及其本地文件，此操作不可恢复。',
      confirmText: '清空',
      cancelText: '取消',
      danger: true,
    });
    if (!ok) return;
    downloads.clearing = true;
    renderDownloadSheet();
    try {
      await NF.call('download', { action: 'clearDone' });
      downloads.structSig = '';
      refreshDownloads(false);
      renderDownloadSheet();
      toast('已清空 ' + before + ' 首已下载歌曲');
    } catch (e) {
      toast('清空失败：' + ((e && e.message) || '请稍后再试'));
    } finally {
      downloads.clearing = false;
      if (openSheetId === 'sheetDownloads') renderDownloadSheet();
    }
  }
  function updateDownloadProgress() {
    downloadActive().forEach((x) => {
      if (x.status !== 'downloading') return;
      const info = dlProgressInfo(x);
      const prog = document.querySelector('[data-dl-prog="' + cssEsc(x.id) + '"]');
      if (prog) prog.textContent = info.text;
      const bar = document.querySelector('[data-dl-bar="' + cssEsc(x.id) + '"]');
      if (bar) {
        bar.style.width = info.pct + '%';
        const wrap = bar.parentElement;
        if (wrap) wrap.classList.toggle('indet', !!info.indet);
      }
    });
  }
  function openDownloadSheet() {
    toggleVolumePop(false);
    downloads.tab = 'done';
    refreshDownloads(false);
    renderDownloadSheet();
    showSheet('sheetDownloads');
    startDownloadPoll();
  }
  function sourceFromId(id) {
    const p = String(id || '').split(':')[0];
    return ['netease', 'qq', 'kugou'].includes(p) ? p : 'netease';
  }
  function downloadedTrack(x) {
    const source = x.source || sourceFromId(x.id);
    let sid = String(x.songId || x.id || '');
    if (sid.startsWith(source + ':')) sid = sid.slice(source.length + 1);
    return {
      id: sid,
      source,
      uid: x.uid || x.id || (source + ':' + sid),
      title: x.title || '未知歌曲',
      artist: x.artist || '未知歌手',
      album: x.album || '未知专辑',
      cover: x.cover || '',
      duration: Number(x.duration) || 0,
      url: x.url || '',
      downloaded: true
    };
  }
  function playDownloaded(id) {
    const done = downloadDone();
    const idx = done.findIndex((x) => x.id === id);
    if (idx < 0) return;
    const list = done.map(downloadedTrack);
    hideSheet();
    playQueueAt(list, idx);
  }
  async function downloadTrack(track) {
    if (!track) return false;
    if (track.source === 'local' || track.source === 'remote') { toast('这首歌无需下载'); return false; }
    if (track.downloaded) { toast('已下载到手机'); return false; }
    if (!canDownloadOnCurrentNetwork()) { toast('已开启仅 Wi-Fi 下载，请连接 Wi‑Fi 或到设置中关闭', 2400); return false; }
    const id = track.uid || ((track.source || 'netease') + ':' + track.id);
    refreshDownloads(false);
    const existing = downloads.items.find((x) => x.id === id);
    if (existing && existing.status === 'downloading') { toast('这首歌正在下载中'); return false; }
    if (existing && existing.status === 'completed') { toast('这首歌已下载到手机'); return false; }
    if (downloads.starting.has(id)) { toast('正在准备下载…'); return false; }
    downloads.starting.add(id);
    toast('正在获取下载地址…');
    try {
      let url = '';
      const q = qualityFor(track.source, 'download');
      try {
        url = await resolveTrackUrl(track, { download: true });
      } catch (e) {
        if (/VIP_NO_URL|NO_URL/.test(String(e.message || ''))) { toast('这首歌需要会员或登录，换一首免费歌曲试试', 2400); return false; }
        url = '';
      }
      if (!url) { toast('暂时无法获取下载地址，请换一首歌试试'); return false; }
      const res = await NF.call('download', {
        action: 'start', id, uid: id, songId: String(track.id), source: track.source || 'netease', url,
        title: track.title || '未知歌曲', artist: track.artist || '未知歌手', album: track.album || '未知专辑',
        cover: track.cover || '', duration: Number(track.duration) || 0, quality: q.label
      });
      if (res && Array.isArray(res.items)) downloads.items = res.items;
      refreshDownloads(true);
      updateDownloadSubtitles();
      toast('已开始下载：' + (track.title || '歌曲'));
      return true;
    } catch (e) {
      toast('下载失败：' + ((e && e.message) || '请稍后重试'));
      return false;
    } finally {
      downloads.starting.delete(id);
    }
  }
  function downloadCurrentTrack() {
    const t = currentTrack();
    if (!t) { toast('当前没有正在播放的歌曲'); return; }
    downloadTrack(t);
  }
  async function cancelDownload(id) {
    try {
      const res = await NF.call('download', { action: 'cancel', id });
      if (res && Array.isArray(res.items)) downloads.items = res.items;
      refreshDownloads(true);
      toast('已取消下载');
    } catch (e) { toast('取消失败，请重试'); }
  }
  function removeDownload(id) {
    openDialog({ title: '删除下载', message: '删除后将从手机中移除这首歌的离线文件，确定删除吗？', confirmText: '删除', danger: true }).then(async (ok) => {
      if (!ok) return;
      try {
        const res = await NF.call('download', { action: 'remove', id });
        if (res && Array.isArray(res.items)) downloads.items = res.items;
        refreshDownloads(true);
        toast('已删除下载');
      } catch (e) { toast('删除失败，请重试'); }
    });
  }
  function retryDownload(id) {
    const x = downloads.items.find((it) => it.id === id);
    if (!x) return;
    downloadTrack(downloadedTrack(x));
  }

  /* ============================ 分享歌曲（v2.9） ============================ */
  function shareLinkForTrack(t) {
    if (!t) return '';
    const raw = String(t.url || '').trim();
    if (/^https?:\/\//i.test(raw)) return raw;
    const source = String(t.source || '').toLowerCase();
    const id = t.id != null ? String(t.id).trim() : '';
    if (source === 'netease' && id) return 'https://music.163.com/#/song?id=' + encodeURIComponent(id);
    if (source === 'qq' && (t.mid || id)) return 'https://y.qq.com/n/ryqq/songDetail/' + encodeURIComponent(String(t.mid || id));
    if (source === 'kugou' && (t.hash || id)) return 'https://www.kugou.com/song/#hash=' + encodeURIComponent(String(t.hash || id));
    return '';
  }
  function shareTextForTrack(t) {
    const title = String((t && t.title) || '未知歌曲').trim() || '未知歌曲';
    const artist = String((t && t.artist) || '未知歌手').trim() || '未知歌手';
    const link = shareLinkForTrack(t);
    return '我在听《' + title + '》—— ' + artist + (link ? '\n' + link : '') + '\n来自 Fairy Music';
  }
  function copyShareTextFallback(text) {
    const done = () => toast('已复制分享文案，可粘贴给好友', 2200);
    const legacy = () => {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.top = '-1000px';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        if (ok) done(); else toast('分享失败，请稍后重试', 2200);
      } catch (e) { toast('分享失败，请稍后重试', 2200); }
    };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done).catch(legacy);
      else legacy();
    } catch (e) { legacy(); }
  }
  function shareTrack(track) {
    const t = track || currentTrack();
    if (!t) { toast('当前没有正在播放的歌曲'); return; }
    const text = shareTextForTrack(t);
    const subject = '分享歌曲：' + (t.title || '未知歌曲');
    const webShare = () => {
      if (navigator.share) {
        navigator.share({ title: subject, text }).catch((err) => {
          if (err && err.name === 'AbortError') return;
          copyShareTextFallback(text);
        });
      } else copyShareTextFallback(text);
    };
    if (fairyPlatform.canCallNative()) {
      NF.call('shareText', { title: subject, text }, 9000).then((res) => {
        if (res && res.ok === false) webShare();
      }).catch(webShare);
    } else webShare();
  }

  /* ============================ 播放页更多弹层 ============================ */
  function clampSpeed(v) {
    const n = Number(v);
    return PLAYBACK_SPEEDS.find((x) => Math.abs(x - n) < 0.001) || 1;
  }
  function speedLabel(v) {
    const n = clampSpeed(v);
    return (Math.abs(n - 1) < 0.001 ? '1.0' : String(n)) + '×';
  }
  function speedLockedForTogether() {
    return together.role === 'guest' && !together.selfDj;
  }
  function syncSpeedUI() {
    const sp = clampSpeed(player.speed || 1);
    const chip = $('#npSpeedChip');
    if (chip) {
      const show = Math.abs(sp - 1) > 0.001;
      chip.hidden = !show;
      if (show) chip.textContent = speedLabel(sp);
    }
    if (openSheetId === 'sheetMore') {
      const now = $('#speedNow');
      if (now) now.textContent = speedLabel(sp);
      $$('#moreBody [data-speed]').forEach((b) => {
        const on = Math.abs(Number(b.dataset.speed) - sp) < 0.001;
        b.classList.toggle('active', on);
        b.disabled = speedLockedForTogether();
      });
    }
  }
  function setPlaybackSpeed(v) {
    if (speedLockedForTogether()) {
      toast('一起听跟随房间播放时不能单独调节速度');
      return;
    }
    const sp = clampSpeed(v);
    player.speed = sp;
    NF.call('player', { action: 'control', cmd: 'speed', value: Math.round(sp * 100) }).catch(() => {});
    updatePlayerUI();
    if (openSheetId === 'sheetMore') syncSpeedUI();
    toast('播放速度 ' + speedLabel(sp));
    vibrate(6);
  }
  function renderMoreSheet() {
    const box = $('#moreBody'); if (!box) return;
    updateFxSubtitles(); updateSleepSubtitles(); updateTogetherSubtitles(); updateDownloadSubtitles();
    const cur = currentTrack();
    const canDownload = cur && cur.source !== 'local' && cur.source !== 'remote';
    const curDl = downloadTaskFor(cur && cur.uid);
    const dlSub = !curDl ? '保存到手机，离线也能听' : (curDl.status === 'completed' ? '已下载到手机 · 点击播放' : (curDl.status === 'downloading' ? '正在下载 ' + dlProgressInfo(curDl).text.replace(/^正在下载\s*/, '') : '上次下载失败 · 点击重试'));
    const dlRow = canDownload ? '<button class="menu-row" data-more="download"><span class="menu-ico">' + icon('download', 19) + '</span><span class="menu-main"><b>' + (curDl && curDl.status === 'completed' ? '播放已下载歌曲' : (curDl && curDl.status === 'downloading' ? '正在下载当前歌曲' : (curDl && curDl.status === 'failed' ? '重试下载当前歌曲' : '下载当前歌曲'))) + '</b><small id="moreDlSub">' + esc(dlSub) + '</small></span>' + icon('chevronRight', 18) + '</button>' : '';
    const rematchRow = cur && cur.source === 'local' ? '<button class="menu-row" data-more="rematch"><span class="menu-ico">' + icon('refresh', 19) + '</span><span class="menu-main"><b>重新匹配歌词与封面</b><small>按歌名与歌手在网易云 / QQ 音乐重新查找</small></span>' + icon('chevronRight', 18) + '</button>' : '';
    const shareRow = cur ? '<button class="menu-row" data-more="share"><span class="menu-ico">' + icon('share', 19) + '</span><span class="menu-main"><b>分享歌曲</b><small>调用系统分享发送给好友</small></span>' + icon('chevronRight', 18) + '</button>' : '';
    const sp = clampSpeed(player.speed || 1);
    const speedLocked = speedLockedForTogether();
    const speedCard = '<div class="speed-card">' +
      '<div class="speed-head"><b>播放速度</b><span id="speedNow">' + speedLabel(sp) + '</span></div>' +
      '<div class="speed-chips">' + PLAYBACK_SPEEDS.map((x) => '<button type="button" class="speed-chip' + (Math.abs(x - sp) < 0.001 ? ' active' : '') + '" data-speed="' + x + '"' + (speedLocked ? ' disabled' : '') + '>' + speedLabel(x) + '</button>').join('') + '</div>' +
      (speedLocked ? '<div class="speed-note">一起听跟随房间播放时保持原速，自己点歌播放时可以调节。</div>' : '') +
    '</div>';
    box.innerHTML = speedCard + '<div class="menu-card">' + dlRow + rematchRow + shareRow +
      '<button class="menu-row" data-more="tg"><span class="menu-ico">' + icon('cupPhone', 19) + '</span><span class="menu-main"><b>一起听</b><small id="moreTgSub">' + esc(togetherSubText()) + '</small></span>' + icon('chevronRight', 18) + '</button>' +
      '<button class="menu-row" data-more="fx"><span class="menu-ico">' + icon('equalizer', 19) + '</span><span class="menu-main"><b>音效均衡器</b><small id="moreFxSub">' + esc(fxStatusText()) + '</small></span>' + icon('chevronRight', 18) + '</button>' +
      '<button class="menu-row" data-more="sleep"><span class="menu-ico">' + icon('clock', 19) + '</span><span class="menu-main"><b>睡眠定时</b><small id="moreSleepSub">' + esc(sleepLabel()) + '</small></span>' + icon('chevronRight', 18) + '</button>' +
      '<button class="menu-row" data-more="video"><span class="menu-ico">' + icon('video', 19) + '</span><span class="menu-main"><b>看 MV / B站视频</b><small>搜索当前歌曲的 MV 或现场视频</small></span>' + icon('chevronRight', 18) + '</button>' +
      '<button class="menu-row" data-more="comments"><span class="menu-ico">' + icon('comment', 19) + '</span><span class="menu-main"><b>歌曲评论</b><small>查看热门与最新评论（网易云 / QQ / 酷狗）</small></span>' + icon('chevronRight', 18) + '</button>' +
      '<button class="menu-row" data-more="info"><span class="menu-ico">' + icon('info', 19) + '</span><span class="menu-main"><b>歌曲信息</b><small>查看当前歌曲的详细信息</small></span>' + icon('chevronRight', 18) + '</button>' +
      '</div>';
  }
  function openMoreSheet() {
    toggleVolumePop(false);
    const s = NF.sync('playerState');
    if (s && ('sleepAt' in s || 'sleepEnd' in s)) applySleepState(s);
    renderMoreSheet();
    showSheet('sheetMore');
  }

  /* ============================ 歌曲评论（v2.0） ============================ */
  function fmtCommentDate(ms) {
    const n = Number(ms) || 0;
    if (!n) return '';
    const d = new Date(n);
    if (isNaN(d.getTime())) return '';
    const now = new Date();
    const pad = (x) => (x < 10 ? '0' + x : String(x));
    const sameYear = d.getFullYear() === now.getFullYear();
    return (sameYear ? '' : d.getFullYear() + '-') + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function mapNeteaseComment(c) {
    if (!c || !c.content) return null;
    const u = c.user || {};
    const rep = Array.isArray(c.beReplied) && c.beReplied[0];
    let avatar = String(u.avatarUrl || '').replace(/^http:\/\//, 'https://');
    if (avatar && /music\.126\.net/.test(avatar) && !/[?&]param=/.test(avatar)) avatar += '?param=80y80';
    return {
      id: String(c.commentId || ''),
      user: String(u.nickname || '网易云用户'),
      avatar, content: String(c.content).slice(0, 1200),
      time: Number(c.time) || 0, likes: Number(c.likedCount) || 0,
      reply: rep && rep.content ? { user: String((rep.user && rep.user.nickname) || ''), content: String(rep.content).slice(0, 400) } : null
    };
  }
  function mapQQComment(c) {
    if (!c) return null;
    const content = String(c.rootcommentcontent || c.content || c.replycontent || '').trim();
    if (!content) return null;
    let t = Number(c.time || c.ctime || 0) || 0;
    if (t && t < 1e11) t *= 1000;
    return {
      id: String(c.rootcommentid || c.commentid || c.id || ''),
      user: String(c.nick || c.nickname || c.encrypt_uin || 'QQ音乐用户'),
      avatar: String(c.avatarurl || c.avatar || '').replace(/^http:\/\//, 'https://'),
      content: content.slice(0, 1200), time: t,
      likes: Number(c.praisenum || c.praise_num || 0) || 0, reply: null
    };
  }
  function mapKgComment(c) {
    if (!c) return null;
    const content = String(c.content || c.comment || '').trim();
    if (!content) return null;
    let t = Number(c.addtime || c.time || 0) || 0;
    if (t && t < 1e11) t *= 1000;
    return {
      id: String(c.id || c.commentid || c.comment_id || ''),
      user: String(c.user_name || c.nickname || c.nick || c.username || '酷狗用户'),
      avatar: String(c.user_pic || c.avatar || c.user_avatar || '').replace(/^http:\/\//, 'https://'),
      content: content.slice(0, 1200), time: t,
      likes: Number(c.like || c.likes || c.praise_num || 0) || 0, reply: null
    };
  }
  async function fetchCommentsPage(track, page) {
    const size = 20;
    const source = track.source;
    if (source === 'netease') {
      const offset = (page - 1) * size;
      const j = await httpJson('https://music.163.com/api/v1/resource/comments/R_SO_4_' + encodeURIComponent(track.id) + '?limit=' + size + '&offset=' + offset + '&beforeTime=0', { timeout: 12000 });
      const hot = page === 1 ? ((j && j.hotComments) || []).map(mapNeteaseComment).filter(Boolean) : [];
      const list = ((j && j.comments) || []).map(mapNeteaseComment).filter(Boolean);
      return { hot, list, total: Number(j && j.total) || 0, more: !!(j && j.more) || list.length >= size, source };
    }
    if (source === 'qq') {
      const pn = page - 1;
      const base = 'https://c.y.qq.com/base/fcgi-bin/';
      const q = 'format=json&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0&cid=205&mid=' + encodeURIComponent(track.id) + '&topid=' + encodeURIComponent(track.id) + '&cmd=';
      const out = { hot: [], list: [], total: 0, more: false, source };
      let ok = 0;
      if (pn === 0) {
        try {
          const h = await httpJson(base + 'fcg_global_comment_hot?g_tk=5381&' + q + '4&pagenum=0&pagesize=' + size, { headers: { Referer: 'https://y.qq.com/' }, timeout: 12000 });
          const hl = (h && (h.hotlist || (h.data && h.data.hotlist))) || [];
          out.hot = hl.map(mapQQComment).filter(Boolean); ok++;
          if (!out.total) out.total = Number((h && (h.commenttotal || (h.data && h.data.commenttotal))) || 0) || 0;
        } catch (e) { /* ignore */ }
      }
      try {
        const r = await httpJson(base + 'fcg_global_comment?g_tk=5381&' + q + '6&pagenum=' + pn + '&pagesize=' + size, { headers: { Referer: 'https://y.qq.com/' }, timeout: 12000 });
        const cl = (r && (r.commentlist || (r.data && r.data.commentlist))) || [];
        out.list = cl.map(mapQQComment).filter(Boolean); ok++;
        const total = Number((r && (r.commenttotal || (r.data && r.data.commenttotal))) || 0) || 0;
        if (total) out.total = total;
        out.more = out.list.length >= size;
      } catch (e) { /* ignore */ }
      if (!out.hot.length && !out.list.length && pn === 0) {
        try {
          const h = await httpJson(base + 'fcg_global_comment_hot?g_tk=5381&' + q + '4&pagenum=0&pagesize=' + size, { headers: { Referer: 'https://y.qq.com/' }, timeout: 12000 });
          out.hot = ((h && (h.hotlist || (h.data && h.data.hotlist))) || []).map(mapQQComment).filter(Boolean); ok++;
        } catch (e) { /* ignore */ }
      }
      if (!ok) throw new Error('评论加载失败');
      return out;
    }
    if (source === 'kugou') {
      const hash = String(track.hash || track.id || '');
      let data = null;
      for (const url of [
        'https://mcomment.kugou.com/index.php?r=commentsv2/getCommentWithLike&music_hash=' + encodeURIComponent(hash) + '&p=' + page + '&pagesize=' + size,
        'http://mobilecdn.kugou.com/api/v3/comment/song?hash=' + encodeURIComponent(hash) + '&page=' + page + '&pagesize=' + size
      ]) {
        try {
          const j = await httpJson(url, { headers: { Referer: 'https://m.kugou.com/' }, timeout: 12000 });
          const arr = (j && (j.list || (j.data && (j.data.list || j.data.info)) || j.comments)) || null;
          if (Array.isArray(arr) && arr.length) { data = { arr, total: Number((j && (j.total || (j.data && j.data.total))) || 0) || 0, hot: (j && (j.hot_list || (j.data && j.data.hot_list))) || null }; break; }
          if (Array.isArray(arr)) { data = { arr: [], total: 0, hot: null }; }
        } catch (e) { /* 试下一个接口 */ }
      }
      if (!data) return { hot: [], list: [], total: 0, more: false, source, unsupported: true };
      return {
        hot: page === 1 && Array.isArray(data.hot) ? data.hot.map(mapKgComment).filter(Boolean) : [],
        list: data.arr.map(mapKgComment).filter(Boolean), total: data.total || data.arr.length,
        more: data.arr.length >= size, source
      };
    }
    throw new Error('当前歌曲暂不支持评论');
  }
  function renderComments() {
    const c = commentState;
    const sub = $('#commentsSub');
    const body = $('#commentBody');
    if (!body) return;
    const track = findTrackByUid(c.uid) || currentTrack();
    if (sub) sub.textContent = track ? ('「' + track.title + '」· ' + track.artist) : '';
    $$('#commentTabs button').forEach((b) => {
      const isHot = b.dataset.ctab === 'hot';
      b.classList.toggle('active', c.tab === b.dataset.ctab);
      b.disabled = isHot && !c.loading && !c.error && !c.hot.length;
    });
    if (c.loading) {
      let sk = '';
      for (let i = 0; i < 5; i++) sk += '<div class="comment-item comment-sk"><div class="sk comment-sk-avatar"></div><div class="comment-main"><div class="sk" style="height:11px;width:30%"></div><div class="sk" style="height:12px;width:92%;margin-top:8px"></div><div class="sk" style="height:12px;width:64%"></div></div></div>';
      body.innerHTML = sk;
      return;
    }
    if (c.error) {
      body.innerHTML = '<div class="sheet-empty">' + icon('wifiOff', 28) + '<div>' + esc(c.error) + '</div><button class="retry-btn" data-comment-retry="1">重试</button></div>';
      return;
    }
    const list = c.tab === 'hot' ? c.hot : c.list;
    if (!list.length) {
      body.innerHTML = '<div class="sheet-empty">' + icon('comment', 30) + '<div>' + (c.tab === 'hot' ? '还没有热门评论，去「全部」看看吧' : '这首歌还没有评论，来听首歌吧') + '</div></div>';
      return;
    }
    let html = '<div class="comment-summary"><span>' + (c.tab === 'hot' ? '热门评论' : '全部评论') + ' ' + list.length + (c.tab === 'all' && c.total ? ' / ' + fmtPlayCount(c.total) : '') + '</span><span>' + esc(sourceName(c.source)) + '公开评论</span></div>';
    html += list.map((x) => {
      const initial = (x.user || '?').trim().slice(0, 1).toUpperCase();
      const av = x.avatar ? '<img src="' + esc(x.avatar) + '" alt="" loading="lazy" onerror="this.onerror=null;this.style.display=&quot;none&quot;;this.nextElementSibling.style.display=&quot;flex&quot;">' : '';
      const date = fmtCommentDate(x.time);
      return '<article class="comment-item">' +
        '<div class="comment-avatar">' + av + '<span class="comment-initial"' + (x.avatar ? ' style="display:none"' : '') + '>' + esc(initial) + '</span></div>' +
        '<div class="comment-main"><div class="comment-head"><b>' + esc(x.user) + '</b><span>' + esc(date) + '</span></div>' +
        '<p class="comment-text">' + esc(x.content) + '</p>' +
        (x.reply && x.reply.content ? '<div class="comment-reply"><b>' + esc(x.reply.user || '回复') + '：</b>' + esc(x.reply.content) + '</div>' : '') +
        '<div class="comment-foot"><span class="comment-like">' + icon('heart', 14) + (x.likes ? fmtPlayCount(x.likes) : '赞') + '</span></div>' +
        '</div></article>';
    }).join('');
    if (c.tab === 'all' && c.more) {
      html += '<button type="button" class="comment-more-btn" data-comment-more="1">' + (c.loadingMore ? '正在加载…' : '加载更多评论') + '</button>';
    }
    body.innerHTML = html;
  }
  function applyCommentsResponse(res, append) {
    const c = commentState;
    if (res.hot && res.hot.length) c.hot = res.hot;
    if (append) c.list = c.list.concat(res.list || []); else c.list = res.list || [];
    c.total = res.total || c.total;
    c.more = !!res.more;
    c.source = res.source || c.source;
    if (res.unsupported && !c.list.length) c.error = '当前平台评论暂不可用';
  }
  function openComments(track) {
    track = track || currentTrack();
    if (!track) { toast('当前没有正在播放的歌曲'); return; }
    if (!['netease', 'qq', 'kugou'].includes(track.source)) { toast('本地歌曲 / 一起听歌曲暂不支持评论'); return; }
    toggleVolumePop(false);
    const seq = ++commentState.seq;
    Object.assign(commentState, { uid: track.uid, tab: 'hot', page: 1, hot: [], list: [], total: 0, more: false, loading: true, loadingMore: false, error: '', source: track.source, seq });
    const em = $('#commentEmpty'); if (em) em.hidden = true;
    renderComments();
    showSheet('sheetComments');
    const cached = commentCache.get(track.uid);
    if (cached && Date.now() - cached.t < 5 * 60000) {
      commentState.loading = false;
      applyCommentsResponse(cached.res, false);
      if (!commentState.hot.length && commentState.list.length) commentState.tab = 'all';
      renderComments();
      return;
    }
    fetchCommentsPage(track, 1).then((res) => {
      if (commentState.seq !== seq || commentState.uid !== track.uid) return;
      commentState.loading = false;
      applyCommentsResponse(res, false);
      if (!commentState.hot.length && commentState.list.length) commentState.tab = 'all';
      if (commentCache.size >= 20) commentCache.delete(commentCache.keys().next().value);
      commentCache.set(track.uid, { t: Date.now(), res });
      renderComments();
    }).catch((e) => {
      if (commentState.seq !== seq || commentState.uid !== track.uid) return;
      commentState.loading = false;
      commentState.error = '评论加载失败，请检查网络后重试';
      renderComments();
    });
  }
  function loadMoreComments() {
    const c = commentState;
    if (c.loadingMore || c.loading || c.tab !== 'all' || !c.more) return;
    const track = findTrackByUid(c.uid) || currentTrack();
    if (!track) return;
    const seq = c.seq;
    const nextPage = c.page + 1;
    c.loadingMore = true;
    renderComments();
    fetchCommentsPage(track, nextPage).then((res) => {
      c.loadingMore = false;
      if (c.seq !== seq || c.uid !== track.uid) return;
      c.page = nextPage;
      applyCommentsResponse(res, true);
      renderComments();
    }).catch(() => {
      c.loadingMore = false;
      if (c.seq !== seq || c.uid !== track.uid) return;
      toast('评论加载失败，请稍后再试');
      renderComments();
    });
  }
  function switchCommentTab(tab) {
    tab = tab === 'all' ? 'all' : 'hot';
    if (commentState.tab === tab) return;
    commentState.tab = tab;
    renderComments();
  }

  /* ============================ 听歌统计（v1.5） ============================ */
  function fmtListenMs(ms) {
    const totalMin = Math.round((Number(ms) || 0) / 60000);
    if (totalMin >= 60) return Math.floor(totalMin / 60) + ' 小时 ' + (totalMin % 60) + ' 分';
    return totalMin + ' 分钟';
  }
  function statsStreak() {
    const days = state.stats.days || {};
    const d = new Date();
    if (!(Number(days[todayKey(d)]) > 0)) d.setDate(d.getDate() - 1);
    let streak = 0;
    while (Number(days[todayKey(d)]) > 0) { streak++; d.setDate(d.getDate() - 1); }
    return streak;
  }
  function statsDaysCount() {
    const days = state.stats.days || {};
    return Object.keys(days).filter((k) => Number(days[k]) > 0).length;
  }
  function renderStatsSheet() {
    const box = $('#statsBody'); if (!box) return;
    const sub = $('#statsSub'); if (sub) sub.textContent = '共记录 ' + state.stats.plays + ' 次播放 · 今日 ' + fmtListenMs(state.stats.days[todayKey()] || 0);
    const hours = Array.isArray(state.stats.hours) && state.stats.hours.length === 24 ? state.stats.hours : new Array(24).fill(0);
    const maxHour = Math.max(1, ...hours.map((v) => Number(v) || 0));
    const hourBars = hours.map((v, i) => '<span class="stat-hour' + (i % 6 === 0 ? ' major' : '') + '" title="' + i + ' 点 · ' + fmtListenMs(v) + '"><i style="height:' + Math.max(4, Math.round((Number(v) || 0) / maxHour * 100)) + '%;--i:' + i + '"></i></span>').join('');
    const srcKeys = Array.from(new Set(Object.keys(state.stats.sources || {}).concat(Object.keys(state.stats.sourceMs || {}))));
    const srcMax = Math.max(1, ...srcKeys.map((k) => (Number(state.stats.sources[k]) || 0) + (Number(state.stats.sourceMs[k]) || 0) / 60000));
    const srcRows = srcKeys.map((k) => {
      const plays = Number(state.stats.sources[k]) || 0;
      const mins = Math.round((Number(state.stats.sourceMs[k]) || 0) / 60000);
      const score = plays + mins / 60;
      return { k, plays, mins, pct: Math.max(3, Math.round(score / srcMax * 100)) };
    }).sort((a, b) => (b.plays + b.mins / 60) - (a.plays + a.mins / 60));
    const srcHtml = srcRows.length
      ? srcRows.map((r, i) => '<div class="stat-src-row" style="--i:' + i + '"><span class="stat-src-name">' + esc(sourceName(r.k)) + '</span><div class="stat-src-bar"><i style="width:' + r.pct + '%"></i></div><span class="stat-src-val">' + r.plays + ' 次' + (r.mins ? ' · ' + r.mins + ' 分' : '') + '</span></div>').join('')
      : '<div class="stats-empty">还没有平台播放记录</div>';
    const songs = Object.keys(state.stats.songs || {}).map((uid) => Object.assign({ uid }, state.stats.songs[uid]))
      .sort((a, b) => (Number(b.count) || 0) - (Number(a.count) || 0)).slice(0, 8);
    const topHtml = songs.length
      ? songs.map((s, i) => '<div class="stat-song-row"><b class="stat-rank' + (i < 3 ? ' top' : '') + '">' + (i + 1) + '</b><div class="stat-song-main"><span>' + esc(s.title || '未知歌曲') + '</span><small>' + esc(s.artist || '未知歌手') + ' · ' + esc(sourceName(s.source)) + '</small></div><em>' + (Number(s.count) || 0) + ' 次</em></div>').join('')
      : '<div class="stats-empty">播放几首歌后，这里会出现你的常听歌曲</div>';
    box.innerHTML =
      '<div class="stats-hero">' +
        '<div class="stats-tile"><b>' + (state.stats.plays || 0) + '</b><span>累计播放</span></div>' +
        '<div class="stats-tile"><b>' + esc(fmtListenMs(state.stats.listeningMs)) + '</b><span>累计时长</span></div>' +
        '<div class="stats-tile"><b>' + statsDaysCount() + '</b><span>听歌天数</span></div>' +
        '<div class="stats-tile"><b>' + statsStreak() + '</b><span>连续天数</span></div>' +
      '</div>' +
      '<div class="stats-card"><div class="stats-card-head"><b>24 小时听歌分布</b><span>0 点 — 23 点</span></div><div class="stat-hours">' + hourBars + '</div><div class="stat-hours-axis"><span>0</span><span>6</span><span>12</span><span>18</span><span>23</span></div></div>' +
      '<div class="stats-card"><div class="stats-card-head"><b>平台偏好</b><span>按播放次数与时长</span></div>' + srcHtml + '</div>' +
      '<div class="stats-card"><div class="stats-card-head"><b>常听歌曲</b><span>Top ' + songs.length + '</span></div>' + topHtml + '</div>' +
      '<p class="stats-note">统计只保存在本机，不会上传到任何服务器。</p>';
  }
  function openStatsSheet() {
    toggleVolumePop(false);
    renderStatsSheet();
    showSheet('sheetStats');
  }

  /* ============================ 看 MV / B 站视频（v1.5） ============================ */
  function fmtPlayCount(n) {
    n = Number(n) || 0;
    if (n >= 100000000) return (n / 100000000).toFixed(1) + '亿';
    if (n >= 10000) return (n / 10000).toFixed(1) + '万';
    return String(n);
  }
  function renderVideoSheet() {
    const box = $('#videoBody'); if (!box) return;
    const sub = $('#videoSub');
    if (videoState.playing) {
      const item = videoState.list.find((x) => x.bvid === videoState.playing);
      if (sub) sub.textContent = '正在播放 · ' + (item ? item.title.slice(0, 20) : videoState.playing);
      const bvid = encodeURIComponent(videoState.playing);
      const url = 'https://www.bilibili.com/video/' + bvid;
      box.innerHTML = '<div class="video-player-wrap">' +
        '<div class="video-frame-box"><iframe class="video-frame" src="https://player.bilibili.com/player.html?bvid=' + bvid + '&page=1&high_quality=1&danmaku=0&autoplay=1" allow="autoplay; fullscreen; picture-in-picture" allowfullscreen scrolling="no" frameborder="0"></iframe></div>' +
        '<div class="video-player-bar"><button type="button" class="pill-btn" data-video-back="1">返回列表</button><button type="button" class="pill-btn accent" data-video-open="' + esc(url) + '">在浏览器打开</button></div>' +
        '<p class="video-note">' + esc(item ? item.title : '') + (item ? ' · ' + esc(item.author) : '') + '</p></div>';
      return;
    }
    if (videoState.loading) {
      if (sub) sub.textContent = '正在搜索「' + videoState.q + '」…';
      box.innerHTML = '<div class="video-list">' + '<div class="video-skeleton"><div class="sk video-sk-cover"></div><div class="video-sk-lines"><div class="sk video-sk-line"></div><div class="sk video-sk-line short"></div></div></div>'.repeat(4) + '</div>';
      return;
    }
    if (videoState.error) {
      if (sub) sub.textContent = 'B 站视频搜索';
      box.innerHTML = '<div class="empty-block" style="display:block"><div class="empty-ico">' + icon('wifiOff', 24) + '</div><b>' + esc(videoState.error) + '</b><span>请检查网络连接后再试一次</span><button type="button" class="retry-btn" data-video-retry="1">重试</button></div>';
      return;
    }
    if (!videoState.list.length) {
      if (sub) sub.textContent = videoState.q ? '没有找到相关视频' : '搜索并内嵌播放 B 站视频';
      box.innerHTML = '<div class="empty-block" style="display:block"><div class="empty-ico">' + icon('video', 26) + '</div><b>' + (videoState.q ? '没有找到「' + esc(videoState.q) + '」相关的视频' : '想看哪首歌的 MV？') + '</b><span>输入歌名、歌手或“歌名 MV”搜索 B 站视频</span></div>';
      return;
    }
    if (sub) sub.textContent = '找到 ' + videoState.list.length + ' 个视频 · B 站公开搜索';
    box.innerHTML = '<div class="video-list">' + videoState.list.map((v) =>
      '<button type="button" class="video-card" data-bvid="' + esc(v.bvid) + '">' +
        '<span class="video-thumb"><img src="' + esc(v.pic || PLACEHOLDER) + '" alt="" loading="lazy" onerror="this.onerror=null;this.dataset.fallback=1;this.classList.add(&quot;is-fallback&quot;);this.src=window.__PH"><i class="video-play-ico">' + icon('play', 17) + '</i><em class="video-dur">' + esc(v.duration) + '</em></span>' +
        '<span class="video-info"><b>' + esc(v.title) + '</b><small>' + esc(v.author) + ' · ' + fmtPlayCount(v.play) + ' 播放</small></span>' +
      '</button>').join('') + '</div>';
  }
  async function fetchBilibiliVideos(q) {
    const kw = encodeURIComponent(q);
    const mobileUA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';
    const tail = '&search_type=video&keyword=' + kw + '&page=1&page_size=12&order=totalrank';
    // B 站搜索风控会按 IP / UA 间歇返回 412，依次切换接口与 UA/Cookie 组合
    const attempts = [
      { url: 'https://api.bilibili.com/x/web-interface/wbi/search/type?' + tail.slice(1), headers: { Referer: 'https://www.bilibili.com/', 'User-Agent': mobileUA } },
      { url: 'https://api.bilibili.com/x/web-interface/wbi/search/type?' + tail.slice(1), headers: { Referer: 'https://www.bilibili.com/', Cookie: 'buvid3=0' } },
      { url: 'https://api.bilibili.com/x/web-interface/search/type?' + tail.slice(1), headers: { Referer: 'https://www.bilibili.com/', 'User-Agent': mobileUA } },
      { url: 'https://api.bilibili.com/x/web-interface/search/type?' + tail.slice(1), headers: { Referer: 'https://www.bilibili.com/', Cookie: 'buvid3=0' } }
    ];
    let lastErr = null;
    for (const at of attempts) {
      try {
        const data = await httpJson(at.url, { headers: at.headers, timeout: 10000 });
        const result = data && data.code === 0 && data.data && Array.isArray(data.data.result) ? data.data.result : null;
        if (result) return result;
        lastErr = new Error('视频搜索返回异常');
      } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error('视频搜索失败');
  }
  async function runVideoSearch(raw) {
    const q = String(raw == null ? '' : raw).trim();
    videoState.q = q;
    const inp = $('#videoInput'); if (inp && inp.value !== q) inp.value = q;
    if (!q) { videoState.list = []; videoState.error = ''; videoState.loading = false; renderVideoSheet(); return; }
    const seq = ++videoState.seq;
    videoState.loading = true; videoState.error = ''; videoState.playing = null;
    renderVideoSheet();
    try {
      const rawList = await fetchBilibiliVideos(q);
      if (seq !== videoState.seq) return;
      videoState.list = (Array.isArray(rawList) ? rawList : []).filter((x) => x && x.bvid).map((x) => ({
        bvid: String(x.bvid), title: stripTags(x.title || '未命名视频'), author: String(x.author || 'B站 UP主'),
        duration: String(x.duration || ''), play: Number(x.play) || 0,
        pic: String(x.pic || '').replace(/^\/\//, 'https://').replace(/^http:\/\//, 'https://')
      }));
      videoState.loading = false;
      renderVideoSheet();
    } catch (e) {
      if (seq !== videoState.seq) return;
      videoState.loading = false; videoState.error = '视频搜索失败'; videoState.list = [];
      renderVideoSheet();
    }
  }
  function openVideoSheet(q) {
    toggleVolumePop(false);
    const cur = currentTrack();
    const query = q != null ? String(q) : (cur ? (cur.title + ' ' + String(cur.artist || '').split(' / ')[0] + ' MV') : '');
    videoState.playing = null; videoState.error = '';
    if (query) runVideoSearch(query);
    else renderVideoSheet();
    showSheet('sheetVideo');
  }

  /* ============================ 播放器核心 ============================ */
  let notifAsked = false;
  try { notifAsked = localStorage.getItem(NOTIF_KEY) === '1'; } catch (e) {}
  async function ensureNotificationsOnce() {
    if (notifAsked) return;
    notifAsked = true;
    try { localStorage.setItem(NOTIF_KEY, '1'); } catch (e) {}
    try { await NF.call('requestNotifications', {}); } catch (e) {}
  }
  function currentNetwork() {
    try { const r = NF.sync('networkInfo'); return r && typeof r === 'object' ? r : null; } catch (e) { return null; }
  }
  function canDownloadOnCurrentNetwork() {
    if (!state.settings.wifiOnlyDownload) return true;
    const ni = currentNetwork();
    if (!ni) return true;
    if (ni.connected === false) return false;
    return !!ni.wifi || !!ni.ethernet || !ni.cellular;
  }
  let mobileTipAt = 0;
  function maybeMobileDataTip() {
    if (!state.settings.mobileDataTip) return;
    const ni = currentNetwork();
    if (!ni || !ni.cellular || ni.wifi) return;
    if (Date.now() - mobileTipAt < 10 * 60000) return;
    mobileTipAt = Date.now();
    toast('正在使用移动网络播放，请注意流量消耗', 2400);
  }
  async function resolveQQUrl(track, qOpt) {
    const mid = String(track.mid || track.id || '');
    if (!mid) throw new Error('NO_URL');
    const mediaMid = String(track.mediaMid || track.strMediaMid || mid);
    const q = qOpt || qualityFor('qq', 'online');
    const tiers = q.br >= 320000
      ? [['M800', 'mp3'], ['C400', 'm4a'], ['M500', 'mp3']]
      : (q.br >= 192000 ? [['C400', 'm4a'], ['M500', 'mp3']] : [['M500', 'mp3']]);
    const filenames = tiers.map(([p, ext]) => p + mid + mediaMid + '.' + ext);
    let qqUin = '';
    if (isAccountBound('qq')) {
      const m = /(?:^|;\s*)(?:uin|p_uin|luin)=o?(\d+)/.exec(accountsState.cookies.qq || '');
      if (m) qqUin = m[1];
    }
    const payload = {
      req_0: { module: 'vkey.GetVkeyServer', method: 'CgiGetVkey', param: { guid: '10000', songmid: filenames.map(() => mid), songtype: filenames.map(() => 0), filename: filenames, uin: qqUin || '0', loginflag: 1, platform: '20' } },
      comm: { uin: qqUin ? Number(qqUin) : 0, format: 'json', ct: 24, cv: 0 }
    };
    const data = await httpJson('https://u.y.qq.com/cgi-bin/musicu.fcg?format=json', {
      method: 'POST', headers: { Referer: 'https://y.qq.com/', 'Content-Type': 'application/json' },
      body: JSON.stringify(payload), timeout: 8000
    });
    const d = (data && data.req_0 && data.req_0.data) || {};
    const info = (d.midurlinfo || []).find((x) => x && x.purl);
    if (!info) throw new Error('VIP_NO_URL');
    let sip = (d.sip && d.sip[0]) || 'https://aqqmusic.tc.qq.com/';
    sip = sip.replace(/^http:\/\//, 'https://');
    return sip + info.purl;
  }
  async function resolveKugouUrl(track, qOpt) {
    const q = qOpt || qualityFor('kugou', 'online');
    const hashes = [];
    if (q.br >= 320000 && track.hqHash) hashes.push(String(track.hqHash));
    if (track.hash) hashes.push(String(track.hash));
    if (track.id) hashes.push(String(track.id));
    const tried = new Set();
    for (const h of hashes) {
      if (!h || tried.has(h)) continue;
      tried.add(h);
      try {
        const data = await httpJson('https://m.kugou.com/app/i/getSongInfo.php?cmd=playInfo&hash=' + encodeURIComponent(h), { headers: { Referer: 'https://m.kugou.com/' }, timeout: 8000 });
        if (data && data.url) return String(data.url);
      } catch (e) { /* 尝试下一个音质哈希 */ }
    }
    throw new Error('VIP_NO_URL');
  }
  async function resolveTrackUrl(track, opts = {}) {
    if (!track) return '';
    if (track.source === 'local' || track.source === 'remote') return track.url || '';
    if (track.downloaded && track.url) return track.url;
    const kind = opts && opts.download ? 'download' : 'online';
    if (track.source === 'qq') return resolveQQUrl(track, qualityFor('qq', kind));
    if (track.source === 'kugou') return resolveKugouUrl(track, qualityFor('kugou', kind));
    const q = qualityFor('netease', kind);
    const id = encodeURIComponent(track.id);
    const bound = isAccountBound('netease');
    try {
      const data = await Promise.race([
        httpJson('https://music.163.com/api/song/enhance/player/url?id=' + id + '&ids=%5B' + id + '%5D&br=' + q.br, { timeout: bound ? 5600 : 6000 }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('resolve timeout')), bound ? 5200 : 1900))
      ]);
      const item = data && data.data && data.data[0];
      if (item && item.url) {
        if (kind === 'download') return String(item.url);
        // 30/45 秒试听片段交给原生解析，才能在播放状态里带上 preview 标记并提示用户
        const trial = item.freeTrialInfo != null || (!bound && Number(item.fee) === 1);
        if (!trial) return String(item.url);
      }
      // v2.7：拿到空地址（未登录/会员/试听）时不在前端偷偷回退外链，交给原生解析出准确原因与试听标记
      if (kind !== 'download') return '';
    } catch (e) { /* 解析超时或失败：在线播放交给原生再试一次并给出准确原因 */ }
    if (kind === 'download') return neteaseOuter(track.id);
    return '';
  }
  function defaultNativeUrl(t) {
    if (t.source === 'local') return t.url || '';
    if (t.downloaded && t.url) return t.url;
    return '';
  }
  function buildNativeQueue(tracks, currentIndex, currentUrl) {
    return (tracks || []).map((x, idx) => ({
      id: x.uid,
      title: x.title,
      artist: x.artist,
      album: x.album,
      cover: x.cover && !String(x.cover).startsWith('data:') ? x.cover : '',
      duration: Number(x.duration) || 0,
      source: x.source,
      mid: x.mid || '',
      mediaMid: x.mediaMid || x.strMediaMid || '',
      hash: x.hash || x.id || '',
      hqHash: x.hqHash || '',
      br: qualityFor(x.source, 'online').br,
      url: idx === currentIndex ? (currentUrl || defaultNativeUrl(x)) : defaultNativeUrl(x)
    }));
  }
  // 不打断当前播放，只同步队列内容与当前索引（原生 setQueue 会保留当前曲目已解析的播放地址）
  function syncNativeQueue() {
    setSharedSlice('queue', { length: player.queue.length, index: player.index, repeat: String(player.mode || 'off') });
    if (together.role === 'guest' && !together.selfDj) return Promise.resolve();
    if (!player.queue.length || player.index < 0) return Promise.resolve();
    const queue = buildNativeQueue(player.queue, player.index, '');
    return NF.call('player', { action: 'setQueue', queue, index: player.index, mode: player.mode }).then(() => {
      togetherHostAfterLocalChange();
    }).catch(() => {});
  }
  function recordPlay(track) {
    if (!track) return;
    state.recent = [cleanTrack(track)].concat(state.recent.filter((t) => t.uid !== track.uid)).slice(0, 60);
    reg(state.recent);
    state.stats.plays = (state.stats.plays || 0) + 1;
    const src = track.source || 'netease';
    state.stats.sources[src] = (Number(state.stats.sources[src]) || 0) + 1;
    if (track.uid) {
      const prev = state.stats.songs[track.uid];
      state.stats.songs[track.uid] = { title: track.title || '未知歌曲', artist: track.artist || '未知歌手', source: src, count: ((prev && Number(prev.count)) || 0) + 1, last: Date.now() };
      const keys = Object.keys(state.stats.songs);
      if (keys.length > 120) {
        const top = keys.map((k) => [k, state.stats.songs[k]]).sort((a, b) => (Number(b[1].count) || 0) - (Number(a[1].count) || 0)).slice(0, 100);
        state.stats.songs = {};
        top.forEach(([k, v]) => { state.stats.songs[k] = v; });
      }
    }
    saveState();
    renderRecent();
    updateStatsUI();
  }
  function todayKey(d = new Date()) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function addListeningTime(ms) {
    const d = new Date();
    state.stats.listeningMs = (state.stats.listeningMs || 0) + ms;
    const key = todayKey(d);
    state.stats.days[key] = (Number(state.stats.days[key]) || 0) + ms;
    const h = d.getHours();
    state.stats.hours[h] = (Number(state.stats.hours[h]) || 0) + ms;
    const t = currentTrack();
    const src = (t && t.source) || 'netease';
    state.stats.sourceMs[src] = (Number(state.stats.sourceMs[src]) || 0) + ms;
  }

  async function playQueueAt(list, startIndex, opts) {
    if (together.role === 'guest' && !together.selfDj) {
      const st = togetherSettings(together.settings);
      if (st.allowGuestSongs && together.connected && !together.hostOffline) { await togetherGuestPlayOwn(list, startIndex, opts); return; }
      if (list[startIndex]) { androidGuestSendNextToHost(list[startIndex]); return; }
      toast('正在一起听，歌曲已改为下一首插队'); return;
    }
    if (!Array.isArray(list) || !list.length) { toast('没有可播放的歌曲'); return; }
    const startMs = Math.max(0, Number(opts && opts.startMs) || 0);
    const token = ++playToken;
    const tracks = list.slice();
    reg(tracks);
    const i = clamp(Number(startIndex) | 0, 0, tracks.length - 1);
    const t = tracks[i];
    if (!t) return;
    player.queue = tracks;
    player.index = i;
    player.status = 'preparing';
    player.position = startMs;
    player.duration = Number(t.duration) || 0;
    player.errorSeq = 0;
    player.requestedAt = Date.now();
    player.pendingUid = t.uid;
    player.pendingUntil = Date.now() + 3200;
    player.pendingSeek = startMs > 0 ? startMs : 0;
    player.restored = false;
    player.nativeTrackId = '';
    enterHasTrack(t);
    recordPlay(t);
    maybeMobileDataTip();
    loadLyrics(t);
    updateNowPlayingTrack(t);
    updatePlayerUI();
    updateCurrentMarkers();
    refreshSearchCurrent();
    ensureNotificationsOnce();
    if (t.source === 'local') enqueueCover(t);
    try {
      const url = await resolveTrackUrl(t);
      if (token !== playToken) return;
      const nativeQueue = buildNativeQueue(tracks, i, url);
      await NF.call('player', { action: 'playQueue', queue: nativeQueue, index: i, mode: player.mode });
      if (token !== playToken) return;
      if (opts && opts.startPaused) {
        try { await NF.call('player', { action: 'control', cmd: 'pause' }); } catch (e) {}
        if (token !== playToken) return;
        player.status = 'paused';
      }
      syncPlayerState();
      if (together.selfDj) togetherGuestDjSendState();
    } catch (e) {
      if (token !== playToken) return;
      player.status = 'error';
      player.pendingUid = '';
      player.pendingSeek = 0;
      updatePlayerUI();
      const vip = e && /VIP_NO_URL|NO_URL|会员|登录/.test(String(e.message || ''));
      toast(vip ? '这首歌需要会员或登录，换一首免费歌曲试试' : '播放请求失败，请重试');
    }
  }

  function enterHasTrack(t) {
    document.body.classList.add('has-track');
    updateNowPlayingTrack(t);
  }
  function setCoverImg(img, src, isBg) {
    if (!img) return;
    const markFallback = (on) => {
      if (on) { img.dataset.fallback = '1'; img.classList.add('is-fallback'); }
      else { img.dataset.fallback = ''; img.classList.remove('is-fallback'); }
    };
    img.onload = function () {
      // 占位图自身的 load 事件不清除 fallback 标记，方便与桌面端一样识别默认封面状态
      if (img.dataset.fallback === '1') return;
      img.onload = null;
      markFallback(false);
    };
    img.onerror = function () {
      img.onerror = null;
      markFallback(true);
      if (isBg) { img.classList.add('none'); img.src = PLACEHOLDER; }
      else img.src = PLACEHOLDER;
    };
    if (!src) {
      markFallback(true);
      if (isBg) { img.classList.add('none'); img.removeAttribute('src'); }
      else img.src = PLACEHOLDER;
      return;
    }
    img.classList.remove('none');
    markFallback(false);
    img.src = src;
  }
  let npSwapSeq = 0;
  function pulseTrackSwap() {
    const els = [$('#npBg'), $('#npCoverPanel .np-cover-area'), $('#npCoverPanel .np-meta'), $('#npLyricPreview')].filter(Boolean);
    if (!els.length) return;
    const seq = ++npSwapSeq;
    els.forEach((el) => el.classList.remove('swap'));
    void els[0].offsetWidth;
    els.forEach((el) => el.classList.add('swap'));
    setTimeout(() => { if (seq === npSwapSeq) els.forEach((el) => el.classList.remove('swap')); }, 640);
  }
  function setTabletBarTrack(t) {
    const cover = $('#tbCover'); if (cover) setCoverImg(cover, t ? (t.cover || '') : '', false);
    const ti = $('#tbTitle'); if (ti) ti.textContent = t ? t.title : 'Fairy Music';
    const ar = $('#tbArtist'); if (ar) ar.textContent = t ? (t.artist + (t.album && t.album !== '未知专辑' ? ' · ' + t.album : '')) : '搜索一首歌开始吧';
    const rnCover = $('#railNowCover'); if (rnCover) setCoverImg(rnCover, t ? (t.cover || '') : '', false);
    const rnBtn = $('#railNow'); if (rnBtn) rnBtn.setAttribute('aria-label', t ? '正在播放：' + t.title : '打开正在播放');
  }
  let resumeCardUid = '';
  function syncResumeCard() {
    const card = $('#resumeCard'); if (!card) return;
    const cur = currentTrack();
    const show = !!(player.restored && cur && together.role !== 'guest');
    if (!show) {
      if (!card.hidden) card.hidden = true;
      resumeCardUid = '';
      return;
    }
    if (card.hidden) card.hidden = false;
    if (resumeCardUid !== cur.uid) {
      resumeCardUid = cur.uid;
      setCoverImg($('#resumeCover'), cur.cover || '', false);
      const rt = $('#resumeTitle'); if (rt) rt.textContent = cur.title;
      const ra = $('#resumeArtist'); if (ra) ra.textContent = cur.artist + (cur.album && cur.album !== '未知专辑' ? ' · ' + cur.album : '');
    }
    const dur = player.duration || cur.duration || 0;
    const pos = clamp(player.position || 0, 0, dur || 0);
    const bar = $('#resumeBar'); if (bar) bar.style.width = (dur > 0 ? pos / dur * 100 : 0).toFixed(1) + '%';
    const tm = $('#resumeTime'); if (tm) tm.textContent = fmtTime(pos) + ' / ' + fmtTime(dur);
  }
  function restorePlaybackSession() {
    const sess = state.session;
    if (!sess || !Array.isArray(sess.queue) || !sess.queue.length) return false;
    if (Date.now() - (sess.savedAt || 0) > 30 * 86400000) { state.session = null; return false; }
    const queue = reg(sess.queue.map(normalizeTrack).filter(Boolean));
    if (!queue.length) { state.session = null; return false; }
    const index = clamp(Number(sess.index) | 0, 0, queue.length - 1);
    const t = queue[index];
    const dur = Number(sess.duration) || Number(t.duration) || 0;
    const pos = Math.max(0, Number(sess.position) || 0);
    player.queue = queue;
    player.index = index;
    player.mode = [0, 1, 2, 3].includes(Number(sess.mode)) ? Number(sess.mode) : state.playMode;
    state.playMode = player.mode;
    player.status = 'paused';
    player.duration = dur;
    player.position = dur > 0 ? clamp(pos, 0, Math.max(0, dur - 1000)) : pos;
    player.restored = true;
    player.pendingSeek = 0;
    player.pendingUid = '';
    player.pendingUntil = 0;
    player.requestedAt = 0;
    player.nativeTrackId = '';
    return true;
  }
  function resumeRestoredSession() {
    if (together.role === 'guest') { toast('正在一起听，先退出再播放本机歌曲'); return; }
    const t = currentTrack();
    if (!t || !player.queue.length) return;
    const dur = player.duration || t.duration || 0;
    const pos = dur > 0 ? clamp(Number(player.position) || 0, 0, Math.max(0, dur - 500)) : Math.max(0, Number(player.position) || 0);
    playQueueAt(player.queue, player.index, { startMs: pos });
    vibrate(6);
  }
  /* ============================ 动态 MV 封面（v2.0） ============================ */
  const MV_BAD_TITLE_RE = /(教程|教学|指弹教学|翻弹|乐理|识谱|简谱|乐评|解析|reaction|测评|开箱|试听对比|购买建议|耳机评测|调音|混音|编曲|制作过程|鬼畜|混剪|台词|影视解说|电影解说|剧情|解说|采访|综艺|相声|小品|游戏实况|直播回放|vlog|伴奏|卡拉ok|ktv)/i;
  const MV_COMPIL_RE = /(合集|串烧|歌单|盘点|循环|一小时|1小时|\d+\s*小时|联唱|medley|playlist|top\s*\d+|首经典|首歌曲|热门歌曲|抖音热歌|听歌识曲|猜歌|挑战)/i;
  const MV_LIVE_RE = /(live|现场|演唱会|音乐节|翻唱|cover|翻自|remix|dj版|加速版|慢放版|纯音乐|instrumental)/i;
  function mvCompactText(s) {
    return String(s || '')
      .toLowerCase()
      .replace(/[\s\u3000]+/g, '')
      .replace(/[()[\]{}（）【】《》〈〉「」『』"'“”‘’·•・,，.。!！?？:：;；、~～_\-—–/\\|+&@#%^*=]/g, '')
      .replace(/official|mv|hd|4k|1080p|720p|完整版|高清|超清|修复|中字|字幕|歌词版|lyricvideo/gi, '');
  }
  function mvTitleCore(title) {
    return mvCompactText(String(title || '').replace(/[（(【\[].*?[）)】\]]/g, ' '));
  }
  function mvArtistTokens(artist) {
    return String(artist || '')
      .split(/[/、,&，;；×xX]|\s+(?:feat\.?|ft\.?|with)\s+/i)
      .map((s) => mvCompactText(s))
      .filter((s) => s.length >= 1);
  }
  function mvDurationSec(v) {
    if (typeof v === 'number') return v > 3600 ? Math.round(v / 1000) : Math.round(v);
    const parts = String(v || '').split(':').map((x) => Number(x) || 0);
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return Number(v) || 0;
  }
  function mvScoreCandidate(track, cand) {
    const st = mvTitleCore(track.title);
    const stFull = mvCompactText(track.title);
    const ct = mvCompactText(cand.title);
    if (!st || !ct) return -100;
    let score = 0;
    if (ct === st || ct === stFull) score += 58;
    else if (ct.includes(st) || (stFull.length > 2 && ct.includes(stFull))) score += 42;
    else {
      let hit = 0;
      const src = st.length >= 2 ? st : stFull;
      const step = src.length > 6 ? 2 : 1;
      let total = 0;
      for (let i = 0; i + 2 <= src.length; i += step) {
        total++;
        if (ct.includes(src.slice(i, i + 2))) hit++;
      }
      score += total ? Math.round((hit / total) * 34) : 0;
    }
    const at = mvArtistTokens(track.artist);
    const hay = ct + mvCompactText(cand.author);
    let artistHit = 0;
    for (const tk of at) if (tk && tk.length >= 2 && hay.includes(tk)) artistHit++;
    if (at.length && artistHit) score += 22 + Math.min(10, artistHit * 4);
    const sd = Math.round((Number(track.duration) || 0) / 1000);
    const cd = Number(cand.duration) || 0;
    if (sd > 30 && cd > 30) {
      const diff = Math.abs(sd - cd);
      if (diff <= 4) score += 28;
      else if (diff <= 10) score += 16;
      else if (diff <= 20) score += 5;
      else if (diff > 45) score -= 8;
    }
    const rawTitle = String(cand.title || '');
    if (MV_BAD_TITLE_RE.test(rawTitle) || MV_COMPIL_RE.test(rawTitle)) score -= 55;
    if (MV_LIVE_RE.test(rawTitle)) score -= 24;
    if (/\bmv\b|official|官方|1080|4k|高清|修复/i.test(rawTitle)) score += 6;
    const play = Number(cand.play) || 0;
    if (play > 100000) score += 5;
    return score;
  }
  async function findBilibiliMv(track) {
    if (!track || !String(track.title || '').trim()) return null;
    const primaryArtist = String(track.artist || '').split(/[/、,&，;；]|\s+(?:feat\.?|ft\.?)/i)[0].trim();
    const base = [track.title, primaryArtist].filter(Boolean).join(' ');
    const queries = [base + ' MV', base, track.title + ' MV'].filter((q, i, arr) => q && arr.indexOf(q) === i);
    let best = null;
    for (const q of queries.slice(0, 2)) {
      let list = [];
      try {
        const j = await httpJson('https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=' + encodeURIComponent(q) + '&page=1&page_size=20', { headers: { Referer: 'https://www.bilibili.com/' }, timeout: 10000 });
        list = (j && j.data && Array.isArray(j.data.result)) ? j.data.result : [];
      } catch (e) { list = []; }
      for (const raw of list) {
        if (!raw || !/^BV[0-9A-Za-z]+$/.test(String(raw.bvid || ''))) continue;
        const cand = { bvid: String(raw.bvid), title: stripTags(raw.title || ''), author: stripTags(raw.author || ''), duration: mvDurationSec(raw.duration), play: Number(raw.play) || 0 };
        const score = mvScoreCandidate(track, cand);
        if (!best || score > best.score) best = { cand, score };
      }
      if (best && best.score >= 62) break;
    }
    if (!best || best.score < 48) return null;
    const bvid = best.cand.bvid;
    const hdr = { Referer: 'https://www.bilibili.com/', Origin: 'https://www.bilibili.com' };
    try {
      const view = await httpJson('https://api.bilibili.com/x/web-interface/view?bvid=' + encodeURIComponent(bvid), { headers: hdr, timeout: 10000 });
      const d = (view && view.data) || {};
      const cid = d.cid || (Array.isArray(d.pages) && d.pages[0] && d.pages[0].cid);
      if (!cid) return null;
      const play = await httpJson('https://api.bilibili.com/x/player/playurl?bvid=' + encodeURIComponent(bvid) + '&cid=' + encodeURIComponent(cid) + '&qn=64&fnval=1&platform=html5&high_quality=1', { headers: hdr, timeout: 10000 });
      const durl = play && play.data && Array.isArray(play.data.durl) ? play.data.durl[0] : null;
      const url = durl && durl.url;
      if (!url) return null;
      return { url: String(url), bvid, cid, title: d.title || best.cand.title || track.title };
    } catch (e) { return null; }
  }
  function stopMvVideoElement(removeSrc) {
    const v = $('#npMv');
    if (!v) return;
    v.onloadeddata = null;
    v.onerror = null;
    try { v.pause(); } catch (e) { /* ignore */ }
    if (removeSrc) {
      try { v.removeAttribute('src'); v.load(); } catch (e) { /* ignore */ }
    }
  }
  function setMvPresentation(status, text, showBadge) {
    mvCover.status = status;
    const wrap = $('#plainCover');
    const badge = $('#npMvBadge');
    const bt = $('#npMvBadgeText');
    if (wrap) wrap.dataset.mv = status || '';
    if (badge) badge.hidden = !showBadge;
    if (bt && text) bt.textContent = text;
  }
  function attachMvCoverVideo(res, seq, uid) {
    const v = $('#npMv');
    if (!v) { setMvPresentation('fallback', '动态封面 · 呼吸动效', true); return; }
    mvCover.status = 'loading';
    mvCover.url = res.url;
    mvCover.bvid = res.bvid || '';
    mvCover.title = res.title || '';
    setMvPresentation('loading', '动态封面加载中…', true);
    stopMvVideoElement(false);
    v.muted = true;
    v.loop = true;
    v.playsInline = true;
    try { v.setAttribute('muted', ''); v.setAttribute('playsinline', ''); v.setAttribute('webkit-playsinline', ''); } catch (e) { /* ignore */ }
    const ready = () => {
      if (seq !== mvCover.seq || mvCover.uid !== uid) return;
      if (player.status !== 'playing') {
        setMvPresentation('paused', '动态封面', true);
        try { v.pause(); } catch (e) { /* ignore */ }
        return;
      }
      setMvPresentation('playing', '动态封面', true);
      try {
        const pr = v.play();
        if (pr && pr.catch) pr.catch(() => {
          if (seq === mvCover.seq && mvCover.uid === uid) setMvPresentation('fallback', '动态封面 · 呼吸动效', true);
        });
      } catch (e) { setMvPresentation('fallback', '动态封面 · 呼吸动效', true); }
    };
    v.onloadeddata = ready;
    v.oncanplay = ready;
    v.onerror = () => {
      if (seq !== mvCover.seq || mvCover.uid !== uid) return;
      stopMvVideoElement(false);
      setMvPresentation('fallback', '动态封面 · 呼吸动效', true);
    };
    v.src = res.url;
    try { v.load(); } catch (e) { /* ignore */ }
  }
  function startMvCoverLookup(track) {
    const seq = ++mvCover.seq;
    mvCover.uid = track.uid;
    mvCover.url = '';
    mvCover.bvid = '';
    mvCover.title = '';
    setMvPresentation('searching', '正在匹配动态封面…', true);
    const cached = mvMatchCache.get(track.uid);
    const hit = cached && Date.now() - cached.t < 30 * 60000 ? cached : null;
    const promise = hit ? Promise.resolve(hit.val) : findBilibiliMv(track).catch(() => null);
    promise.then((res) => {
      if (seq !== mvCover.seq || mvCover.uid !== track.uid) return;
      if (!hit) {
        if (mvMatchCache.size >= 30) mvMatchCache.delete(mvMatchCache.keys().next().value);
        mvMatchCache.set(track.uid, { t: Date.now(), val: res || null });
      }
      if (!res || !res.url) { stopMvVideoElement(true); setMvPresentation('fallback', '动态封面 · 呼吸动效', true); return; }
      attachMvCoverVideo(res, seq, track.uid);
    }).catch(() => {
      if (seq !== mvCover.seq || mvCover.uid !== track.uid) return;
      stopMvVideoElement(true);
      setMvPresentation('fallback', '动态封面 · 呼吸动效', true);
    });
  }
  function syncMvCover() {
    const wrap = $('#plainCover');
    const v = $('#npMv');
    if (!wrap || !v) return;
    const active = state.settings.coverShape === 'mv';
    if (!active) {
      if (wrap.dataset.mv || mvCover.status !== 'idle' || v.getAttribute('src')) {
        mvCover.seq++;
        stopMvVideoElement(true);
        mvCover.key = ''; mvCover.uid = ''; mvCover.url = ''; mvCover.bvid = ''; mvCover.title = '';
        setMvPresentation('idle', '', false);
      }
      return;
    }
    const np = $('#nowPlaying');
    const onCover = !!(np && np.classList.contains('open') && np.dataset.page === 'cover');
    const t = currentTrack();
    if (!onCover || !t) {
      try { v.pause(); } catch (e) { /* ignore */ }
      const badge = $('#npMvBadge'); if (badge) badge.hidden = true;
      if (mvCover.status === 'playing' || mvCover.status === 'loading') wrap.dataset.mv = mvCover.url ? 'paused' : 'idle';
      return;
    }
    const key = t.uid + '|' + String(t.title || '') + '|' + String(t.artist || '');
    if (mvCover.key !== key) {
      mvCover.seq++;
      stopMvVideoElement(true);
      mvCover.key = key; mvCover.uid = t.uid; mvCover.url = ''; mvCover.bvid = ''; mvCover.title = '';
      setMvPresentation('idle', '', false);
    }
    const playingNow = player.status === 'playing';
    if (mvCover.status === 'playing' || mvCover.status === 'paused') {
      setMvPresentation(playingNow ? 'playing' : 'paused', '动态封面', true);
      if (playingNow) {
        if (v.paused) {
          try {
            const pr = v.play();
            if (pr && pr.catch) pr.catch(() => { /* 等待下一次交互继续 */ });
          } catch (e) { /* ignore */ }
        }
      } else { try { v.pause(); } catch (e) { /* ignore */ } }
      return;
    }
    if (!playingNow) {
      if (mvCover.status === 'fallback') setMvPresentation('fallback', '动态封面 · 呼吸动效', true);
      else { setMvPresentation('idle', '', false); }
      return;
    }
    if (mvCover.status === 'searching' || mvCover.status === 'loading') {
      setMvPresentation(mvCover.status, mvCover.status === 'searching' ? '正在匹配动态封面…' : '动态封面加载中…', true);
      return;
    }
    if (mvCover.status === 'fallback') {
      setMvPresentation('fallback', '动态封面 · 呼吸动效', true);
      return;
    }
    startMvCoverLookup(t);
  }

  /* v6.0 跨端：设备监听 —— 显示当前正在使用的音频输出设备 */
  const audioRouteState = { data: null, sig: '', ts: 0, available: true };
  function audioRouteIconName(kind) {
    if (kind === 'usb') return 'usb';
    if (kind === 'bluetooth') return 'bluetooth';
    if (kind === 'wired') return 'headphones';
    if (kind === 'hdmi') return 'monitor';
    if (kind === 'speaker') return 'speaker';
    return 'headphones';
  }
  function renderAudioRoute() {
    const d = audioRouteState.data;
    const chip = $('#npDevice');
    const text = $('#npDeviceText');
    if (chip) {
      if (d && d.name) {
        chip.hidden = false;
        if (text) text.textContent = d.name;
        const ic = $('#npDeviceIc');
        if (ic) setIcon(ic, audioRouteIconName(d.kind), 13);
        chip.title = '当前听歌设备：' + d.name;
      } else {
        chip.hidden = true;
      }
    }
    const row = $('#setAudioDevice');
    const kind = $('#setAudioDeviceKind');
    const rIc = $('#setAudioDeviceIc');
    if (row) row.textContent = d && d.name ? d.name : (audioRouteState.available ? '正在检测音频输出设备…' : '浏览器预览模式');
    if (kind) kind.textContent = d && d.kind ? (d.kindLabel || '当前输出') : (audioRouteState.available ? '' : '未连接原生');
    if (rIc) setIcon(rIc, audioRouteIconName(d && d.kind), 19);
    const hint = $('#setAudioDeviceHint');
    if (hint) hint.textContent = d && d.name
      ? '连接蓝牙耳机、有线耳机或 USB 声卡后会自动切换，播放页也会同步显示'
      : '连接蓝牙耳机、有线耳机或 USB 声卡后会自动切换';
  }
  function refreshAudioRoute(force = false) {
    const now = Date.now();
    if (!force && now - audioRouteState.ts < 1800) return audioRouteState.data;
    audioRouteState.ts = now;
    let r = null;
    try { r = NF.sync('audioRoute'); } catch (e) { r = null; }
    if (!r || typeof r !== 'object' || r.ok === false) {
      audioRouteState.available = false;
      if (force || audioRouteState.sig !== 'none') {
        audioRouteState.sig = 'none';
        audioRouteState.data = null;
        renderAudioRoute();
      }
      return null;
    }
    audioRouteState.available = true;
    const sig = String(r.kind || '') + '|' + String(r.name || '') + '|' + String(r.product || '');
    if (force || sig !== audioRouteState.sig) {
      audioRouteState.sig = sig;
      audioRouteState.data = r;
      renderAudioRoute();
    }
    return r;
  }

  function updateNowPlayingTrack(t) {
    const title = $('#npTitle');
    if (!title) return;
    const np = $('#nowPlaying');
    const trackKey = t ? String(t.uid || t.id || ((t.title || '') + '|' + (t.artist || ''))) : '';
    if (np && np.dataset.trackUid !== trackKey) {
      np.dataset.trackUid = trackKey;
      if (t) pulseTrackSwap();
    }
    if (!t) {
      title.textContent = '选择一首歌开始';
      $('#npArtist').textContent = 'Fairy Music';
      $('#npAlbum').textContent = '—';
      $('#npSource').textContent = '网易云';
      const qc0 = $('#npQuality'); if (qc0) qc0.hidden = true;
      setCoverImg($('#npBg'), '', true);
      setCoverImg($('#npDiscCover'), '', false);
      setCoverImg($('#npPlainImg'), '', false);
      setCoverImg($('#miniCover'), '', false);
      $('#miniTitle').textContent = 'Fairy Music';
      $('#miniArtist').textContent = '选择一首歌开始';
      setTabletBarTrack(null);
      updateNpFav(null);
      try { syncMvCover(); } catch (e) { /* ignore */ }
      return;
    }
    title.textContent = t.title;
    $('#npArtist').textContent = t.artist;
    $('#npAlbum').textContent = t.album || '未知专辑';
    $('#npSource').textContent = sourceName(t.source);
    const qChip = $('#npQuality');
    if (qChip) {
      const online = t.source === 'netease' || t.source === 'qq' || t.source === 'kugou';
      qChip.hidden = !online;
      if (online) qChip.textContent = qualityFor(t.source, 'online').short;
    }
    const big = t.cover && !String(t.cover).startsWith('data:') ? sizedCover(t.cover, 600) : (t.cover || '');
    setCoverImg($('#npBg'), big, true);
    setCoverImg($('#npDiscCover'), t.cover || '', false);
    setCoverImg($('#npPlainImg'), t.cover || '', false);
    setCoverImg($('#miniCover'), t.cover || '', false);
    $('#miniTitle').textContent = t.title;
    $('#miniArtist').textContent = t.artist + (t.album && t.album !== '未知专辑' ? ' · ' + t.album : '');
    setTabletBarTrack(t);
    updateNpFav(t);
    try { syncMvCover(); } catch (e) { /* ignore */ }
  }
  function updateNpFav(t) {
    const cur = t || currentTrack();
    const liked = !!(cur && isLiked(cur.uid));
    const btn = $('#npFav');
    if (!btn) return;
    btn.classList.toggle('liked', liked);
    setIcon(btn, liked ? 'heartFill' : 'heart', 20);
    const tbF = $('#tbFav');
    if (tbF) {
      tbF.classList.toggle('liked', liked);
      setIcon(tbF, liked ? 'heartFill' : 'heart', 19);
    }
  }
  function updatePlayerUI() {
    const cur = currentTrack();
    const st = player.status;
    const active = st === 'playing' || st === 'preparing';
    document.body.classList.toggle('playing', st === 'playing');
    document.body.classList.toggle('has-track', !!cur || player.queue.length > 0);
    const np = $('#nowPlaying');
    if (np) np.classList.toggle('playing', st === 'playing');
    setIcon($('#miniPlay'), active ? 'pause' : 'play', 22);
    setIcon($('#npPlay'), active ? 'pause' : 'play', 28);
    setIcon($('#tbPlay'), active ? 'pause' : 'play', 22);
    const dur = player.duration || (cur && cur.duration) || 0;
    const pos = clamp(player.position || 0, 0, dur || 0);
    if (!seekDragging) {
      const pct = dur > 0 ? clamp(pos / dur * 100, 0, 100) : 0;
      const mp = $('#miniProgress');
      if (mp) mp.style.width = pct.toFixed(2) + '%';
      const seek = $('#npSeek');
      if (seek) {
        seek.value = String(Math.round(pct * 10));
        seek.style.setProperty('--p', pct.toFixed(1) + '%');
      }
      const ts = $('#tbSeek');
      if (ts) {
        ts.value = String(Math.round(pct * 10));
        ts.style.setProperty('--p', pct.toFixed(1) + '%');
      }
      const nc = $('#npCur'); if (nc) nc.textContent = fmtTime(pos);
      const nd = $('#npDur'); if (nd) nd.textContent = fmtTime(dur);
      const tc = $('#tbCur'); if (tc) tc.textContent = fmtTime(pos);
      const td = $('#tbDur'); if (td) td.textContent = fmtTime(dur);
    }
    const modeIco = MODE_ICONS[player.mode] || 'repeat';
    setIcon($('#npMode'), modeIco, 20);
    setIcon($('#tbMode'), modeIco, 20);
    const railNow = $('#railNow');
    if (railNow) railNow.classList.toggle('playing', st === 'playing');
    updateNpFav(cur);
    try { syncSpeedUI(); } catch (e) { /* ignore */ }
    syncResumeCard();
    try { syncMvCover(); } catch (e) { /* ignore */ }
  }

  function syncPlayerState() {
    const s = NF.sync('playerState');
    if (!s) return;
    if ('sleepAt' in s || 'sleepEnd' in s) applySleepState(s);
    if (together.role === 'guest' && !together.selfDj) return;
    if (!player.queue.length) return;
    if (player.restored) {
      const savedIdx = player.queue.findIndex((t) => t.uid === s.trackId);
      if (s.queueSize === player.queue.length && savedIdx >= 0 && s.status && s.status !== 'idle') {
        player.restored = false;
      } else {
        return;
      }
    }
    if (player.pendingUid) {
      if (s.trackId === player.pendingUid && s.queueSize === player.queue.length) {
        player.pendingUid = '';
        player.pendingUntil = 0;
      } else if (Date.now() < player.pendingUntil) {
        return;
      } else {
        player.pendingUid = '';
      }
    }
    const active = s.queueSize === player.queue.length && s.trackId;
    if (!active) {
      if (s.status === 'idle' && s.queueSize === 0 && Date.now() - (player.requestedAt || 0) > 3200) {
        clearPlaybackClient();
      }
      return;
    }
    const idx = player.queue.findIndex((t) => t.uid === s.trackId);
    if (idx < 0) return;
    const prevUid = currentTrack() ? currentTrack().uid : '';
    const changed = idx !== player.index;
    player.index = idx;
    player.nativeTrackId = s.trackId;
    if (changed && prevUid && prevUid !== s.trackId) {
      onNativeTrackChanged(player.queue[idx]);
    }
    const prevStatus = player.status;
    const nextStatus = s.status || player.status;
    const d = Number(s.duration) || 0;
    if (player.pendingSeek > 0 && nextStatus === 'playing') {
      const seekMs = player.pendingSeek;
      player.pendingSeek = 0;
      player.status = nextStatus;
      player.position = seekMs;
      if (d > 0) player.duration = d;
      else if (!player.duration) player.duration = Number(player.queue[idx].duration) || 0;
      updatePlayerUI();
      updateActiveLyric(seekMs);
      NF.call('player', { action: 'control', cmd: 'seek', value: Math.round(seekMs) }).catch(() => {});
      if (together.selfDj) togetherGuestDjSendState(); else togetherHostAfterLocalChange();
      setTimeout(syncPlayerState, 240);
      return;
    }
    player.status = nextStatus;
    player.position = Number(s.position) || 0;
    if (Number(s.speed) > 0) player.speed = clampSpeed(Number(s.speed));
    if (d > 0) player.duration = d;
    else if (!player.duration) player.duration = Number(player.queue[idx].duration) || 0;
    if (Number(s.errorSeq) > player.errorSeq) {
      player.errorSeq = Number(s.errorSeq);
      if (nextStatus === 'error') notifyPlayError(s);
    }
    if (s.preview && nextStatus === 'playing' && player.previewToastUid !== s.trackId && !isAccountBound('netease')) {
      player.previewToastUid = s.trackId;
      const sec = Number(s.previewEnd) > 0 ? Number(s.previewEnd) : 30;
      toast('当前为 ' + sec + ' 秒试听 · 在账号绑定里登录网易云可听完整版', 3200);
    }
    updatePlayerUI();
    updateActiveLyric(player.position);
    if (changed || prevStatus !== nextStatus) {
      updateCurrentMarkers();
      refreshSearchCurrent();
      if (together.selfDj) togetherGuestDjSendState(); else togetherHostAfterLocalChange();
    }
  }
  function onNativeTrackChanged(track) {
    if (!track) return;
    document.body.classList.add('has-track');
    recordPlay(track);
    loadLyrics(track);
    updateNowPlayingTrack(track);
    updatePlayerUI();
    updateCurrentMarkers();
    refreshSearchCurrent();
    if (track.source === 'local') enqueueCover(track);
    if (openSheetId === 'sheetList' && listSheetState && listSheetState.type !== 'queue') {
      // 非队列弹层保持滚动位置，不重绘
    }
  }
  let lastErrToastAt = 0;
  let authPromptSeq = 0;
  function notifyPlayError(state) {
    const now = Date.now();
    const s = state || NF.sync('playerState') || {};
    const errText = String(s.lastError || '');
    const cur = currentTrack();
    const name = cur ? '《' + cur.title + '》' : '这首歌';
    if (/会员|登录|凭证/.test(errText)) {
      if (now - lastErrToastAt >= 1600) {
        lastErrToastAt = now;
        const bound = isAccountBound('netease');
        toast(bound ? '网易云账号凭证可能已失效，请在账号绑定里重新登录' : (name + '需要网易云会员或登录，绑定账号后可听完整版'), 3200);
      }
      const bound = isAccountBound('netease');
      if (!bound && authPromptSeq !== player.errorSeq && openSheetId !== 'sheetAccounts' && !dialogState) {
        authPromptSeq = player.errorSeq;
        setTimeout(() => {
          if (openSheetId === 'sheetAccounts' || dialogState) return;
          openDialog({
            title: '需要登录网易云音乐',
            message: name + '需要网易云会员或登录。绑定网易云账号后即可播放完整版，支持 App 扫码登录或官方网页登录。',
            confirmText: '去绑定账号',
            cancelText: '以后再说'
          }).then((ok) => {
            if (!ok) return;
            openAccountSheet('netease');
            if (!isAccountBound('netease') && !accountsState.qrLogin) {
              setTimeout(() => {
                if (openSheetId === 'sheetAccounts' && !isAccountBound('netease') && !accountsState.qrLogin) startNeteaseQrLogin();
              }, 260);
            }
          });
        }, 280);
      }
      return;
    }
    if (now - lastErrToastAt < 2200) return;
    lastErrToastAt = now;
    if (player.queue.length > 1) toast(name + '暂时无法播放，正在尝试下一首', 2200);
    else toast(name + '暂时无法播放，请稍后再试或换一首歌', 2400);
  }
  function clearPlaybackClient() {
    playToken++;
    player.queue = [];
    player.index = -1;
    player.status = 'idle';
    player.position = 0;
    player.duration = 0;
    player.pendingUid = '';
    player.pendingUntil = 0;
    player.pendingSeek = 0;
    player.restored = false;
    player.nativeTrackId = '';
    state.session = null;
    document.body.classList.remove('playing', 'has-track');
    const np = $('#nowPlaying');
    if (np) np.classList.remove('playing');
    updateNowPlayingTrack(null);
    updatePlayerUI();
    resetLyrics();
    updateCurrentMarkers();
    refreshSearchCurrent();
    saveState();
    if (together.role === 'host') togetherHostBroadcastSoon();
  }
  function stopAndClear() {
    if (together.role === 'guest' && together.selfDj) { togetherGuestAbortSelfDj(true); return; }
    if (together.role === 'guest') { leaveTogether(false); return; }
    playToken++;
    NF.call('player', { action: 'control', cmd: 'stop' }).catch(() => {});
    clearPlaybackClient();
    toggleVolumePop(false);
    if (openSheetId === 'sheetList' && listSheetState && listSheetState.type === 'queue') renderListSheet();
    toast('已停止播放并清空队列');
  }
  function androidGuestSendNextToHost(track, opts = {}) {
    const copy = cleanTrack(track);
    if (!copy) return false;
    copy.uid = track.uid || copy.uid;
    const msg = { t: 'queue-add', id: 'aq-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e4), song: copy, next: true, pos: Math.max(0, (Number(player.index) || 0) + 1) };
    if (!together.connected || together.hostOffline || !together.conn || !together.conn.open) {
      if (!Array.isArray(together.offlineNextQueue)) together.offlineNextQueue = [];
      together.offlineNextQueue.push(copy);
      if (together.offlineNextQueue.length > 40) together.offlineNextQueue.shift();
      toast('已加入下一首待同步，重连后自动发给房主');
      return true;
    }
    try {
      together.conn.send(msg);
      toast(opts.silent ? '已排到下一首播放' : '已请房主把《' + (copy.title || '歌曲') + '》排到下一首');
      return true;
    } catch {
      if (!Array.isArray(together.offlineNextQueue)) together.offlineNextQueue = [];
      together.offlineNextQueue.push(copy);
      toast('线路波动，已暂存下一首稍后同步');
      return true;
    }
  }
  function androidFlushOfflineNext() {
    if (together.role !== 'guest' || !Array.isArray(together.offlineNextQueue) || !together.offlineNextQueue.length) return;
    if (!together.connected || together.hostOffline || !together.conn || !together.conn.open) return;
    const items = together.offlineNextQueue.splice(0, together.offlineNextQueue.length);
    items.forEach((song, i) => {
      setTimeout(() => {
        if (together.role !== 'guest' || !together.conn || !together.conn.open) { if (!Array.isArray(together.offlineNextQueue)) together.offlineNextQueue = []; together.offlineNextQueue.push(song); return; }
        try { together.conn.send({ t: 'queue-add', id: 'aqo-' + Date.now().toString(36) + '-' + i, song, next: true, pos: Math.max(0, (Number(player.index) || 0) + 1) + i }); } catch (e) {}
      }, 200 + i * 180);
    });
    if (items.length) toast('已把离线时点的 ' + items.length + ' 首歌同步到房主下一首');
  }
  function queueAddTrack(track, where) {
    if (together.role === 'guest' && !together.selfDj) {
      return androidGuestSendNextToHost(track, { where });
    }
    if (!track) return false;
    const copy = cleanTrack(track);
    if (!copy) return false;
    copy.uid = track.uid;
    regTrack(copy);
    if (!player.queue.length || player.index < 0 || !currentTrack()) {
      closeTrackActions();
      playQueueAt([copy], 0);
      toast('已开始播放');
      return true;
    }
    const q = player.queue;
    const curUid = currentTrack().uid;
    const planAction = SharedQueue.classifyMobileQueueAdd(q, player.index, copy.uid, where);
    if (planAction === 'isPlaying') { toast('这首歌正在播放'); return false; }
    if (planAction === 'alreadyNext') { toast('这首歌已经在下一首了'); return false; }
    if (planAction === 'next') {
      player.index = SharedQueue.applyMobilePlayNextInPlace(q, player.index, curUid, copy);
      saveState();
      syncNativeQueue();
      updateCurrentMarkers();
      if (openSheetId === 'sheetList' && listSheetState && listSheetState.type === 'queue') renderListSheet();
      toast('已设为下一首播放');
      return true;
    }
    if (planAction === 'alreadyInQueue') { toast('播放队列里已经有这首歌了'); return false; }
    q.push(copy);
    saveState();
    syncNativeQueue();
    updateCurrentMarkers();
    if (openSheetId === 'sheetList' && listSheetState && listSheetState.type === 'queue') renderListSheet();
    toast('已加入播放队列');
    return true;
  }
  function queueRemoveUid(uid) {
    if (together.role === 'guest' && !together.selfDj) { toast('正在一起听，暂不能修改本机播放队列'); return; }
    const i = player.queue.findIndex((t) => t.uid === uid);
    const removeKind = SharedQueue.classifyMobileQueueRemove(player.queue.length, i);
    if (removeKind === 'notFound') return;
    if (removeKind === 'clearAll') {
      stopAndClear();
      return;
    }
    if (i === player.index) {
      const cur = currentTrack();
      const nextQueue = player.queue.filter((t) => t.uid !== cur.uid);
      const nextIdx = SharedQueue.nextIndexAfterMobileCurrentRemove(i, nextQueue.length);
      playQueueAt(nextQueue, nextIdx);
      toast('已从队列移除，继续播放下一首');
    } else {
      const curUid = currentTrack().uid;
      player.queue.splice(i, 1);
      player.index = SharedQueue.resolveIndexAfterMobileOtherRemove(player.queue, curUid, player.index);
      saveState();
      syncNativeQueue();
      updateCurrentMarkers();
      toast('已从播放队列移除');
    }
    if (openSheetId === 'sheetList' && listSheetState && listSheetState.type === 'queue') renderListSheet();
  }

  function togglePlay() {
    if (together.role === 'host' && together.guestDj) { togetherHostForwardToDj('toggle'); vibrate(6); return; }
    if (together.role === 'guest' && !together.selfDj) {
      if (!togetherCanControl()) return;
      if (!together.connected || !together.state || !together.state.song) { toast('房主还没有开始播放歌曲'); return; }
      const want = !together.state.playing;
      if (!togetherGuestSendControl(want ? 'play' : 'pause')) return;
      vibrate(6);
      return;
    }
    if (!player.queue.length || !currentTrack()) { toast('先挑一首歌开始播放吧'); return; }
    if (player.restored) { resumeRestoredSession(); return; }
    const st = player.status;
    if (st === 'playing') { player.status = 'paused'; updatePlayerUI(); updateCurrentMarkers(); refreshSearchCurrent(); }
    else if (st === 'paused') { player.status = 'playing'; updatePlayerUI(); updateCurrentMarkers(); refreshSearchCurrent(); }
    NF.call('player', { action: 'control', cmd: 'toggle' }).catch(() => {});
    if (together.selfDj) togetherGuestDjSendState(); else togetherHostAfterLocalChange();
    vibrate(6);
    setTimeout(syncPlayerState, 120);
    setTimeout(syncPlayerState, 520);
  }
  function nextAction() {
    if (together.role === 'host' && together.guestDj) { togetherHostForwardToDj('next'); vibrate(6); return; }
    if (together.role === 'guest' && !together.selfDj) {
      if (!togetherCanControl()) return;
      togetherGuestSendControl('next');
      vibrate(6);
      return;
    }
    const q = player.queue;
    if (!q.length) return;
    if (q.length === 1) {
      if (player.status === 'ended' || player.status === 'error' || player.status === 'idle') playQueueAt(q, 0);
      else seekTo(0);
      return;
    }
    let ni;
    if (player.mode === 3) {
      ni = player.index;
      for (let k = 0; k < 9 && ni === player.index; k++) ni = Math.floor(Math.random() * q.length);
    } else {
      ni = (player.index + 1) % q.length;
    }
    vibrate(6);
    playQueueAt(q, ni);
  }
  function prevAction() {
    if (together.role === 'host' && together.guestDj) { togetherHostForwardToDj('prev'); vibrate(6); return; }
    if (together.role === 'guest' && !together.selfDj) {
      if (!togetherCanControl()) return;
      if (player.position > 3500) seekTo(0);
      else togetherGuestSendControl('prev');
      vibrate(6);
      return;
    }
    const q = player.queue;
    if (!q.length) return;
    if (player.position > 3500) { seekTo(0); return; }
    if (q.length === 1) { seekTo(0); return; }
    let pi;
    if (player.mode === 3) {
      pi = player.index;
      for (let k = 0; k < 9 && pi === player.index; k++) pi = Math.floor(Math.random() * q.length);
    } else {
      pi = (player.index - 1 + q.length) % q.length;
    }
    vibrate(6);
    playQueueAt(q, pi);
  }
  function cycleMode() {
    if (together.role === 'guest' && !together.selfDj) { toast('一起听时播放模式由房主控制'); return; }
    const order = [1, 2, 3, 0];
    const idx = order.indexOf(player.mode);
    player.mode = order[(idx < 0 ? 0 : idx + 1) % order.length];
    state.playMode = player.mode;
    saveState();
    NF.call('player', { action: 'control', cmd: 'mode', value: player.mode }).catch(() => {});
    updatePlayerUI();
    if (openSheetId === 'sheetList' && listSheetState && listSheetState.type === 'queue') renderListSheet();
    toast('播放模式：' + MODE_NAMES[player.mode]);
    vibrate(6);
  }
  function seekTo(ms) {
    if (together.role === 'host' && together.guestDj) {
      const dd = player.duration || 0;
      const pp = dd > 0 ? clamp(ms, 0, dd) : Math.max(0, ms);
      togetherHostForwardToDj('seek', { pos: pp / 1000 });
      return;
    }
    if (together.role === 'guest' && !together.selfDj) {
      if (!togetherCanControl()) return;
      if (!together.connected || !together.state || !together.state.song) { toast('房主还没有开始播放歌曲'); return; }
      const dur = player.duration || 0;
      const pos = dur > 0 ? clamp(ms, 0, dur) : Math.max(0, ms);
      togetherGuestSendControl('seek', { pos: pos / 1000 });
      return;
    }
    if (!player.queue.length) return;
    const dur = player.duration || 0;
    const pos = dur > 0 ? clamp(ms, 0, dur) : Math.max(0, ms);
    player.position = pos;
    updatePlayerUI();
    updateActiveLyric(pos);
    if (player.restored) { saveState(); return; }
    NF.call('player', { action: 'control', cmd: 'seek', value: Math.round(pos) }).catch(() => {});
    if (together.selfDj) { togetherGuestDjSendState(); return; }
    togetherHostAfterLocalChange();
    setTimeout(syncPlayerState, 160);
  }
  function toggleFavCurrent() {
    const t = currentTrack();
    if (!t) { toast('还没有正在播放的歌曲'); return; }
    toggleLike(t);
  }

  /* ============================ 歌词 ============================ */
  function parseLrcMap(txt) {
    return SharedLyrics.parseLrcTimeMap(txt);
  }
  function parseLyrics(data) {
    return SharedLyrics.parseMobileLyricPayload(data);
  }
  function resetLyrics() {
    lyricsToken++;
    lyricsState.uid = '';
    lyricsState.lines = [];
    lyricsState.active = -1;
    lyricsState.loading = false;
    lyricsState.loaded = false;
    lyricsState.note = '';
    lyricsState.match = null;
    lyrics = [];
    renderLyrics();
    const prev = $('#npLyricPreview');
    if (prev) { prev.textContent = '在歌词页查看完整歌词'; prev.classList.add('empty'); }
  }
  let lyrics = [];
  function renderLyrics() {
    const box = $('#npLyrics');
    if (!box) return;
    if (lyricsState.loading) {
      box.innerHTML = '<div class="ly-empty">' + icon('music', 30) + '<div>正在加载歌词…</div></div>';
      return;
    }
    const lines = lyricsState.lines;
    if (!lines.length) {
      box.innerHTML = '<div class="ly-empty">' + icon('mic', 30) + '<div>' + esc(lyricsState.note || '纯音乐，请欣赏') + '</div></div>';
      return;
    }
    box.innerHTML = lines.map((l, i) => '<button class="ly-line ' + (l.tr ? 'has-tr' : '') + '" data-lyric="' + i + '"><b>' + esc(l.text) + '</b>' + (l.tr ? '<span class="ly-tr">' + esc(l.tr) + '</span>' : '') + '</button>').join('');
  }
  function b64ToUtf8(b64) {
    try {
      const bin = atob(String(b64 || '').replace(/\s+/g, ''));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      let text = new TextDecoder('utf-8').decode(bytes);
      return text.replace(/^\uFEFF/, '');
    } catch (e) { return ''; }
  }
  async function fetchLyricsPayload(track) {
    if (track.source === 'qq') {
      const mid = String(track.mid || track.id || '');
      const data = await httpJson('https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=' + encodeURIComponent(mid) + '&format=json&nobase64=1', { headers: { Referer: 'https://y.qq.com/' }, timeout: 9000 });
      const lyric = decodeEntities((data && data.lyric) || '').replace(/\r/g, '');
      const trans = decodeEntities((data && data.trans) || '').replace(/\r/g, '');
      return { lrc: { lyric }, tlyric: { lyric: trans } };
    }
    if (track.source === 'kugou') {
      const hash = String(track.hash || track.id || '');
      const kw = encodeURIComponent(((track.title || '') + ' ' + (track.artist || '')).trim());
      const dur = Math.round(Number(track.duration) || 0);
      const data = await httpJson('https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&keyword=' + kw + '&duration=' + dur + '&hash=' + encodeURIComponent(hash), { headers: { Referer: 'https://m.kugou.com/' }, timeout: 9000 });
      const cand = data && Array.isArray(data.candidates) && data.candidates[0];
      if (!cand || !cand.id) return { lrc: { lyric: '' } };
      const dl = await httpJson('https://lyrics.kugou.com/download?ver=1&client=pc&id=' + encodeURIComponent(cand.id) + '&accesskey=' + encodeURIComponent(cand.accesskey || '') + '&fmt=lrc&charset=utf8', { timeout: 9000 });
      return { lrc: { lyric: b64ToUtf8((dl && dl.content) || '').replace(/\r/g, '') } };
    }
    return null;
  }
  async function loadLyrics(track, force = false) {
    if (!track) { resetLyrics(); return; }
    const uid = track.uid;
    if (!force && lyricsState.uid === uid && (lyricsState.loading || lyricsState.loaded)) return;
    const token = ++lyricsToken;
    lyricsState.uid = uid;
    lyricsState.lines = [];
    lyricsState.active = -1;
    lyricsState.loading = true;
    lyricsState.loaded = false;
    lyricsState.note = '';
    lyricsState.match = null;
    lyrics = [];
    renderLyrics();
    const prev = $('#npLyricPreview');
    if (prev) { prev.textContent = '正在加载歌词…'; prev.classList.remove('empty'); }
    if (track.source === 'local') {
      // v2.2：本地歌曲按「歌名 + 歌手」在在线曲库匹配歌词与缺失封面
      try {
        const match = await matchLocalTrack(track);
        if (token !== lyricsToken) return;
        const curLocal = currentTrack();
        if (!curLocal || curLocal.uid !== uid) return;
        if (!match || !match.id) {
          lyricsState.loading = false;
          lyricsState.loaded = true;
          lyricsState.note = '没有找到匹配的歌词，可在「更多」中重新匹配';
          renderLyrics();
          updateLyricPreview();
          return;
        }
        lyricsState.match = match;
        let data = lyricsCache.get(uid);
        if (!data) {
          if (match.from === 'qq') {
            data = await fetchLyricsPayload({ source: 'qq', id: match.mid || match.id, mid: match.mid || match.id, title: match.title, artist: match.artist, duration: match.duration });
          } else if (match.from === 'kugou') {
            data = await fetchLyricsPayload({ source: 'kugou', id: match.hash || match.id, hash: match.hash || match.id, title: match.title, artist: match.artist, duration: match.duration });
          } else {
            data = await httpJson('https://music.163.com/api/song/lyric?id=' + encodeURIComponent(match.id) + '&lv=1&kv=1&tv=-1', { timeout: 9000 });
          }
          lyricsCache.set(uid, data);
        }
        if (token !== lyricsToken) return;
        const curAfter = currentTrack();
        if (!curAfter || curAfter.uid !== uid) return;
        const lines = parseLyrics(data);
        lyricsState.lines = lines;
        lyricsState.loading = false;
        lyricsState.loaded = true;
        lyrics = lines;
        lyricsState.active = -1;
        if (!lines.length) lyricsState.note = '纯音乐，请欣赏';
        renderLyrics();
        updateActiveLyric(player.position, true);
      } catch (e) {
        if (token !== lyricsToken) return;
        lyricsState.loading = false;
        lyricsState.loaded = true;
        lyricsState.note = (lyricsState.match || localMatchCache.get(uid)) ? '歌词加载失败，检查网络后再试' : '本地歌曲暂未匹配到歌词，可在「更多」中重新匹配';
        renderLyrics();
        updateLyricPreview();
      }
      return;
    }
    if (!['netease', 'qq', 'kugou'].includes(track.source)) {
      lyricsState.loading = false;
      lyricsState.loaded = true;
      lyricsState.note = track.source === 'remote' ? '一起听歌曲暂无歌词' : '暂无歌词';
      renderLyrics();
      updateLyricPreview();
      return;
    }
    try {
      let data = lyricsCache.get(uid);
      if (!data) {
        data = track.source === 'netease'
          ? await httpJson('https://music.163.com/api/song/lyric?id=' + encodeURIComponent(track.id) + '&lv=1&kv=1&tv=-1', { timeout: 9000 })
          : await fetchLyricsPayload(track);
        lyricsCache.set(uid, data);
      }
      if (token !== lyricsToken) return;
      const cur = currentTrack();
      if (!cur || cur.uid !== uid) return;
      const lines = parseLyrics(data);
      lyricsState.lines = lines;
      lyricsState.loading = false;
      lyricsState.loaded = true;
      lyrics = lines;
      lyricsState.active = -1;
      if (!lines.length) lyricsState.note = '纯音乐，请欣赏';
      renderLyrics();
      updateActiveLyric(player.position, true);
    } catch (e) {
      if (token !== lyricsToken) return;
      lyricsState.loading = false;
      lyricsState.loaded = true;
      lyricsState.note = '歌词加载失败，检查网络后再试';
      renderLyrics();
      updateLyricPreview();
    }
  }
  function updateLyricPreview() {
    const prev = $('#npLyricPreview');
    if (!prev) return;
    const lines = lyricsState.lines;
    if (lyricsState.loading) { prev.textContent = '正在加载歌词…'; prev.classList.remove('empty'); return; }
    if (!lines.length) { prev.textContent = lyricsState.note || '暂无歌词'; prev.classList.add('empty'); return; }
    const a = lyricsState.active;
    const text = a >= 0 && lines[a] ? lines[a].text : (lines[0] ? lines[0].text : '');
    prev.textContent = text || '♪';
    prev.classList.toggle('empty', !text);
  }
  function updateActiveLyric(pos, force = false) {
    const lines = lyricsState.lines;
    if (!lines.length) { updateLyricPreview(); return; }
    const offsetMs = (Number(state.settings.lyricOffset) || 0) * 1000;
    const p = (Number(pos) || 0) - offsetMs + 120;
    let lo = 0, hi = lines.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid].t <= p) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    if (ans === lyricsState.active && !force) return;
    lyricsState.active = ans;
    const box = $('#npLyrics');
    if (box) {
      const nodes = box.querySelectorAll('.ly-line');
      nodes.forEach((n, i) => {
        n.classList.toggle('active', i === ans);
        n.classList.toggle('near', i === ans - 1 || i === ans + 1);
      });
    }
    updateLyricPreview();
    if (ans >= 0) scrollToActiveLyric(false, force);
  }
  function scrollToActiveLyric(instant = false, force = false) {
    if (!force && Date.now() < lyricsUserScrollUntil) return;
    if (Date.now() < lyricsUserScrollUntil) return;
    if (lyricsScrollRaf) cancelAnimationFrame(lyricsScrollRaf);
    lyricsScrollRaf = requestAnimationFrame(() => {
      lyricsScrollRaf = 0;
      const box = $('#npLyricsScroll');
      const inner = $('#npLyrics');
      if (!box || !inner) return;
      const active = inner.querySelector('.ly-line.active');
      if (!active) return;
      const delta = active.getBoundingClientRect().top - box.getBoundingClientRect().top;
      const target = box.scrollTop + delta - box.clientHeight * 0.38 + active.clientHeight * 0.2;
      try { box.scrollTo({ top: Math.max(0, target), behavior: instant ? 'auto' : 'smooth' }); }
      catch (e) { box.scrollTop = Math.max(0, target); }
    });
  }

  /* ============================ 全屏播放页 UI ============================ */
  function buildSpectrum() {
    const box = $('#npSpectrum');
    if (!box) return;
    let html = '';
    const N = 28;
    for (let i = 0; i < N; i++) {
      const wave = Math.sin(i * 0.72) * 0.5 + 0.5;
      const h = (0.26 + wave * 0.46 + (((i * 37) % 11) / 11) * 0.26).toFixed(2);
      const dur = (0.68 + ((i * 13) % 9) / 10 * 0.55).toFixed(2) + 's';
      const delay = (-((i * 7) % 13) / 10).toFixed(2) + 's';
      html += '<i style="--h:' + h + ';--dur:' + dur + ';--delay:' + delay + '"></i>';
    }
    box.innerHTML = html;
  }
  function openNowPlaying() {
    toggleVolumePop(false);
    refreshAudioRoute(true);
    const np = $('#nowPlaying');
    if (!np) return;
    syncPlayerState();
    updatePlayerUI();
    np.classList.add('open');
    np.setAttribute('aria-hidden', 'false');
    document.documentElement.dataset.npOpen = '1';
    try { syncMvCover(); } catch (e) { /* ignore */ }
    if (np.dataset.page === 'lyrics') setTimeout(() => { lyricsUserScrollUntil = 0; scrollToActiveLyric(false, true); }, 360);
  }
  function closeNowPlaying() {
    const np = $('#nowPlaying');
    if (!np) return;
    toggleVolumePop(false);
    np.classList.remove('open');
    np.setAttribute('aria-hidden', 'true');
    document.documentElement.dataset.npOpen = '0';
    const mv = $('#npMv');
    try { if (mv) mv.pause(); } catch (e) { /* ignore */ }
    const badge = $('#npMvBadge'); if (badge) badge.hidden = true;
  }
  function setNpPage(page) {
    const np = $('#nowPlaying');
    if (!np) return;
    page = page === 'lyrics' ? 'lyrics' : 'cover';
    np.dataset.page = page;
    $$('.np-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.page === page));
    toggleVolumePop(false);
    if (page === 'lyrics') {
      lyricsUserScrollUntil = 0;
      setTimeout(() => scrollToActiveLyric(false, true), 80);
    }
    try { syncMvCover(); } catch (e) { /* ignore */ }
  }
  function setVolumeControls(percent) {
    const pct = clamp(Math.round(Number(percent) || 0), 0, 100);
    const slider = $('#volSlider');
    if (slider) { slider.value = String(pct); slider.style.setProperty('--p', pct + '%'); }
    const vp = $('#volPct');
    if (vp) vp.textContent = pct + '%';
    const tv = $('#tbVol');
    if (tv) { tv.value = String(pct); tv.style.setProperty('--p', pct + '%'); }
    return pct;
  }
  function toggleVolumePop(force) {
    const pop = $('#volumePop');
    if (!pop) return;
    const show = force !== undefined ? !!force : !pop.classList.contains('show');
    clearTimeout(volHideTimer);
    if (!show) { pop.classList.remove('show'); return; }
    const v = NF.sync('volume') || { percent: 80 };
    setVolumeControls(v.percent);
    pop.classList.add('show');
    volHideTimer = setTimeout(() => pop.classList.remove('show'), 5000);
  }
  function showTrackInfo(track) {
    const t = track || currentTrack();
    if (!t) { toast('还没有正在播放的歌曲'); return; }
    const srcLabel = t.source === 'local' ? '本地音乐' : t.source === 'remote' ? ('一起听' + (t.platform && t.platform !== 'remote' ? ' · ' + t.platform : '')) : sourceName(t.source) + '音乐';
    const qLabel = t.source === 'remote' ? '一起听 · 房主实时音频' : (t.source === 'local' ? '本地音频' : qualityFor(t.source, 'online').label);
    const info = '歌名：' + t.title + '\n歌手：' + t.artist + '\n专辑：' + (t.album || '未知专辑') + '\n来源：' + srcLabel + '\n音质：' + qLabel;
    openDialog({ title: '歌曲信息', message: info, confirmText: '复制信息', cancelText: '关闭' }).then((ok) => {
      if (ok === true) {
        if (copyText(t.title + ' - ' + t.artist + '\n' + (t.album || ''))) toast('已复制歌曲信息');
        else toast('复制失败');
      }
    });
  }

  /* ============================ 视图切换 ============================ */
  const VIEW_ORDER = ['home', 'search', 'mine'];
  function updateRailBack() {
    const rb = $('#railBack');
    if (!rb) return;
    const show = isTabletLayout() && currentView !== 'home' && !(openSheetId && openSheetId !== 'sheetSettings');
    rb.hidden = !show;
    rb.classList.toggle('show', show);
  }
  function switchView(name, focusSearch = false) {
    if (!VIEW_ORDER.includes(name)) name = 'home';
    const prev = currentView;
    const prevIdx = VIEW_ORDER.indexOf(prev);
    const nextIdx = VIEW_ORDER.indexOf(name);
    if (prev !== name && prevIdx >= 0) {
      const views = $('#views');
      if (views) views.dataset.dir = nextIdx >= prevIdx ? 'forward' : 'back';
    }
    currentView = name;
    const tb = $('.tabbar');
    if (tb) tb.style.setProperty('--tab-idx', String(nextIdx));
    $$('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + name));
    $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
    $$('.rail-tab').forEach((t) => {
      const on = t.dataset.railTab === name;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    if (name === 'mine') renderMine();
    updateRailBack();
    if (name === 'search') {
      renderSearchHints();
      if (!searchState.q) renderSearchIdle();
      if (focusSearch) setTimeout(() => { try { $('#searchInput').focus(); } catch (e) {} }, 220);
    }
  }

  /* ============================ 事件绑定 ============================ */
  function bindEvents() {
    $('#brandBtn').addEventListener('click', () => switchView('home'));
    $('#btnMode').addEventListener('click', toggleQuickMode);
    $('#btnSettings').addEventListener('click', openSettings);
    $$('.tab').forEach((tab) => tab.addEventListener('click', () => switchView(tab.dataset.tab)));
    // 平板左侧导航栏
    const railBrand = $('#railBrand');
    if (railBrand) railBrand.addEventListener('click', () => switchView('home'));
    $$('.rail-tab').forEach((tab) => tab.addEventListener('click', () => switchView(tab.dataset.railTab)));
    const railMode = $('#railMode');
    if (railMode) railMode.addEventListener('click', toggleQuickMode);
    const railSettings = $('#railSettings');
    if (railSettings) railSettings.addEventListener('click', openSettings);
    const railBack = $('#railBack');
    if (railBack) railBack.addEventListener('click', () => { if (window.__handleBack()) vibrate(6); });
    const railNow = $('#railNow');
    if (railNow) railNow.addEventListener('click', () => {
      if (!player.queue.length || !currentTrack()) { toast('先挑一首歌开始播放吧'); return; }
      openNowPlaying();
    });
    const resumeCard = $('#resumeCard');
    if (resumeCard) resumeCard.addEventListener('click', resumeRestoredSession);
    $('#homeSearch').addEventListener('click', () => switchView('search', true));
    const homeAccountsEl = $('#homeAccounts');
    if (homeAccountsEl) homeAccountsEl.addEventListener('click', (e) => {
      const b = e.target.closest('[data-acct-jump]');
      if (b) openAccountSheet(b.dataset.acctJump);
    });
    const btnHomeLayout = $('#btnHomeLayout');
    if (btnHomeLayout) btnHomeLayout.addEventListener('click', () => { openHomeLayoutSheet(); vibrate(5); });
    const homeLayoutClose = $('#homeLayoutClose');
    if (homeLayoutClose) homeLayoutClose.addEventListener('click', hideSheet);
    const homeLayoutReset = $('#homeLayoutReset');
    if (homeLayoutReset) homeLayoutReset.addEventListener('click', () => {
      state.settings.homeHidden = [];
      saveState(); applyHomeSections(); renderHomeLayoutSheet();
      toast('首页栏目已恢复默认'); vibrate(5);
    });
    const homeLayoutBody = $('#homeLayoutBody');
    if (homeLayoutBody) homeLayoutBody.addEventListener('click', (e) => {
      const row = e.target.closest('[data-home-toggle]');
      if (!row) return;
      const id = row.dataset.homeToggle;
      const cur = new Set(state.settings.homeHidden || []);
      if (cur.has(id)) cur.delete(id); else cur.add(id);
      state.settings.homeHidden = Array.from(cur);
      saveState(); applyHomeSections(); renderHomeLayoutSheet();
      vibrate(5);
    });

    // 首页
    $('#dailyScroll').addEventListener('click', (e) => {
      const retry = e.target.closest('[data-retry-home]');
      if (retry) { renderHomeSkeleton(); loadHome(); return; }
      const card = e.target.closest('.daily-card[data-uid]');
      if (!card) return;
      const idx = homeData.daily.findIndex((t) => t.uid === card.dataset.uid);
      if (idx >= 0) playQueueAt(homeData.daily, idx);
    });
    $('#playDaily').addEventListener('click', () => {
      if (!homeData.daily.length) { toast('每日推荐还没加载好，稍等一下'); return; }
      playQueueAt(homeData.daily, 0);
    });
    $('#radioCard').addEventListener('click', playRadio);
    $('#chartList').addEventListener('click', (e) => {
      const retry = e.target.closest('[data-retry-home]');
      if (retry) { renderHomeSkeleton(); loadHome(); return; }
      const card = e.target.closest('.chart-card[data-chart]');
      if (!card) return;
      const list = homeData.charts[card.dataset.chart];
      if (list && list.length) playQueueAt(list, 0);
    });
    $('#clearRecent').addEventListener('click', () => {
      if (!state.recent.length) { toast('最近播放已经是空的'); return; }
      openDialog({ title: '清空最近播放', message: '清空后不会影响收藏和歌单。', confirmText: '清空', danger: true }).then((ok) => {
        if (!ok) return;
        state.recent = [];
        saveState(); renderRecent(); renderMine(); toast('已清空最近播放');
      });
    });
    $('#recentRow').addEventListener('click', (e) => {
      const item = e.target.closest('.recent-item[data-uid]');
      if (!item) return;
      const idx = state.recent.findIndex((t) => t.uid === item.dataset.uid);
      if (idx >= 0) playQueueAt(state.recent, idx);
    });

    // 搜索
    const form = $('#searchForm');
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      clearTimeout(searchTimer);
      const q = $('#searchInput').value.trim();
      try { $('#searchInput').blur(); } catch (err) {}
      if (q) runSearch(q, true);
      else renderSearchIdle();
    });
    $('#searchInput').addEventListener('input', () => {
      syncSearchInput();
      clearTimeout(searchTimer);
      const q = $('#searchInput').value.trim();
      if (!q) {
        searchSeq++;
        searchState.q = '';
        clearSearchResultsState();
        renderSearchIdle();
        return;
      }
      if (q.length >= 2) {
        searchTimer = setTimeout(() => {
          if ($('#searchInput').value.trim() === q) runSearch(q, false);
        }, 680);
      }
    });
    $('#searchClear').addEventListener('click', () => {
      $('#searchInput').value = '';
      syncSearchInput();
      searchSeq++;
      searchState.q = '';
      clearSearchResultsState();
      renderSearchIdle();
      try { $('#searchInput').focus(); } catch (e) {}
    });
    $('#searchPlatforms').addEventListener('click', (e) => {
      const b = e.target.closest('.source-chip[data-source]');
      if (!b) return;
      setSearchPlatform(b.dataset.source);
      vibrate(5);
    });
    $('#searchTabs').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-stype]');
      if (!b) return;
      setSearchType(b.dataset.stype);
      vibrate(6);
    });
    $('#albumSort').addEventListener('click', (e) => {
      const b = e.target.closest('.sort-chip[data-sort]');
      if (!b) return;
      setAlbumSort(b.dataset.sort);
      vibrate(5);
    });
    $('#searchSuggest').addEventListener('click', (e) => {
      const del = e.target.closest('[data-del-word]');
      if (del) {
        e.stopPropagation();
        removeSearchHistory(del.dataset.delWord);
        vibrate(5);
        return;
      }
      const chip = e.target.closest('.chip-btn[data-word]');
      if (!chip) return;
      const w = chip.dataset.word;
      $('#searchInput').value = w;
      syncSearchInput();
      runSearch(w, true);
    });
    const clearHistoryBtn = $('#clearHistory');
    if (clearHistoryBtn) clearHistoryBtn.addEventListener('click', () => {
      const n = (state.historySearch || []).length;
      if (!n) return;
      state.historySearch = [];
      saveState();
      renderSearchHints();
      toast('已清空 ' + n + ' 条搜索记录');
    });
    $('#searchResults').addEventListener('click', (e) => {
      const album = e.target.closest('.album-card[data-album]');
      if (album) { openAlbum(album.dataset.album); return; }
      const artist = e.target.closest('.artist-card[data-artist]');
      if (artist) { openArtist(artist.dataset.artist, artist.dataset.artistPlatform); return; }
      const playlist = e.target.closest('.curated-card[data-playlist]');
      if (playlist) { openPlaylist(playlist.dataset.playlist, playlist.dataset.playlistPlatform); return; }
      const more = e.target.closest('[data-track-more]');
      if (more) {
        e.stopPropagation();
        const t = findTrackByUid(more.dataset.trackMore);
        if (t) openTrackActions(t);
        return;
      }
      const fav = e.target.closest('[data-fav]');
      if (fav) {
        e.stopPropagation();
        const t = findTrackByUid(fav.dataset.fav);
        if (t) toggleLike(t);
        return;
      }
      const row = e.target.closest('.song-row[data-uid]');
      if (!row) return;
      const uid = row.dataset.uid;
      if (isCurrentUid(uid)) {
        if (player.status === 'paused' || player.status === 'ended') togglePlay();
        else openNowPlaying();
        return;
      }
      const idx = searchState.list.findIndex((t) => t.uid === uid);
      if (idx >= 0) playQueueAt(searchState.list, idx);
    });

    // 我的
    $('#playlistGrid').addEventListener('click', (e) => {
      const card = e.target.closest('.pl-card');
      if (!card || card.classList.contains('new')) return;
      const type = card.dataset.plType;
      if (type === 'pl') openListSheet('pl', card.dataset.plId);
      else if (type) openListSheet(type);
    });
    $('#btnNewPlaylist').addEventListener('click', promptNewPlaylist);
    const mineQuickEl = $('#mineQuick');
    if (mineQuickEl) mineQuickEl.addEventListener('click', (e) => {
      const b = e.target.closest('[data-mine-quick]');
      if (!b) return;
      const act = b.dataset.mineQuick;
      if (act === 'recent') openListSheet('recent');
      else if (act === 'local') { if (localTracks.length) openListSheet('local'); else scanLocal({ thenOpen: true }); }
      else if (act === 'download') openDownloadSheet();
      else if (act === 'radio') playRadio();
      vibrate(5);
    });
    $('#editName').addEventListener('click', promptEditNickname);
    $('#profileAvatar').addEventListener('click', openProfileSheet);
    $('#btnScanLocal').addEventListener('click', () => scanLocal({ thenOpen: true }));
    $('#localCard').addEventListener('click', (e) => {
      const b = e.target.closest('[data-local-action]');
      if (!b) return;
      const act = b.dataset.localAction;
      if (act === 'open') openListSheet('local');
      else scanLocal({ thenOpen: true });
    });
    $('#mineTogether').addEventListener('click', openTogetherSheet);
    $('#mineDownloads').addEventListener('click', openDownloadSheet);
    const manageAcctBtn = $('#btnManageAccounts');
    if (manageAcctBtn) manageAcctBtn.addEventListener('click', () => openAccountSheet());
    const mineAcctEl = $('#mineAccounts');
    if (mineAcctEl) mineAcctEl.addEventListener('click', (e) => {
      const b = e.target.closest('[data-acct-jump]');
      if (b) openAccountSheet(b.dataset.acctJump);
    });
    const acctCloseBtn = $('#acctClose');
    if (acctCloseBtn) acctCloseBtn.addEventListener('click', hideSheet);
    const setAcctLink = $('#setAccountLink');
    if (setAcctLink) setAcctLink.addEventListener('click', () => { hideSheet(); openAccountSheet(); });
    const acctBody = $('#acctBody');
    if (acctBody) {
      acctBody.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        if (b.dataset.acctQr) { startNeteaseQrLogin(); return; }
        if (b.dataset.acctQrClose) { stopNeteaseQr(true); renderAccountsSheet(); return; }
        if (b.dataset.acctQrSave) { saveNeteaseQr(); return; }
        if (b.dataset.acctQrOpenApp) { openNeteaseApp(); return; }
        if (b.dataset.acctQrWeb) { stopNeteaseQr(true); renderAccountsSheet(); bindPlatform('netease'); return; }
        if (b.dataset.acctBind) { bindPlatform(b.dataset.acctBind); return; }
        if (b.dataset.acctManual) { openAccountManual(b.dataset.acctManual); return; }
        if (b.dataset.acctUnbind) { unbindPlatform(b.dataset.acctUnbind); return; }
        if (b.dataset.acctManualSave) { submitAccountManual(b.dataset.acctManualSave); return; }
        if (b.dataset.acctManualCancel) { accountsState.manual = null; renderAccountsSheet(); return; }
        if (b.dataset.acctPlRefresh) { loadAccountPlaylists(true); return; }
        if (b.dataset.acctPl) {
          const pl = accountsState.playlists.netease.list.find((p) => String(p.id) === String(b.dataset.acctPl));
          if (!pl) return;
          hideSheet();
          openPlaylist(pl.id, 'netease', pl);
          vibrate(6);
        }
      });
      acctBody.addEventListener('input', (e) => {
        if (e.target && e.target.id === 'acctManualInput' && accountsState.manual) accountsState.manual.value = e.target.value;
      });
    }
    $('#mineStats').addEventListener('click', openStatsSheet);
    $('#mineVideo').addEventListener('click', () => openVideoSheet());
    $('#mineSettings').addEventListener('click', openSettings);
    $('#mineAbout').addEventListener('click', openAboutSheet);
    $('#profileClose').addEventListener('click', hideSheet);
    $('#aboutClose').addEventListener('click', hideSheet);
    $('#profileBody').addEventListener('click', (e) => {
      const opt = e.target.closest('.avatar-opt[data-avatar]');
      if (opt) {
        const next = opt.dataset.avatar || '';
        state.settings.avatar = AVATARS.includes(next) ? next : '';
        saveState();
        renderMine();
        renderProfileSheet();
        vibrate(6);
        return;
      }
      if (e.target.closest('#profileEditName')) promptEditNickname();
    });
    $('#aboutBody').addEventListener('click', (e) => {
      if (e.target.closest('#aboutCheck') || e.target.closest('#aboutRetry')) { checkAppUpdate(); return; }
      if (e.target.closest('#aboutDownload')) {
        const asset = aboutState.release && aboutState.release.asset;
        if (asset && asset.url) openReleaseUrl(asset.url);
        return;
      }
      if (e.target.closest('#aboutRelease')) {
        openReleaseUrl((aboutState.release && aboutState.release.page) || RELEASE_PAGE);
      }
    });
    $('#dlClose').addEventListener('click', hideSheet);
    $('#dlClearDone').addEventListener('click', clearCompletedDownloads);
    $('#setDownloadLink').addEventListener('click', openDownloadSheet);
    $('#dlTabs').addEventListener('click', (e) => {
      const b = e.target.closest('[data-dltab]');
      if (!b) return;
      if (downloads.tab === b.dataset.dltab) return;
      downloads.tab = b.dataset.dltab;
      refreshDownloads(false);
      renderDownloadSheet();
    });
    $('#dlBody').addEventListener('click', (e) => {
      const play = e.target.closest('[data-dl-play]');
      if (play) { playDownloaded(play.dataset.dlPlay); return; }
      const del = e.target.closest('[data-dl-del]');
      if (del) { removeDownload(del.dataset.dlDel); return; }
      const cancel = e.target.closest('[data-dl-cancel]');
      if (cancel) { cancelDownload(cancel.dataset.dlCancel); return; }
      const retry = e.target.closest('[data-dl-retry]');
      if (retry) { retryDownload(retry.dataset.dlRetry); return; }
      const row = e.target.closest('[data-dl-row]');
      if (row) {
        const x = downloads.items.find((it) => it.id === row.dataset.dlRow);
        if (x && x.status === 'completed') playDownloaded(x.id);
      }
    });

    // 迷你播放栏
    $('#miniOpen').addEventListener('click', openNowPlaying);
    $('#miniPlay').addEventListener('click', togglePlay);
    $('#miniNext').addEventListener('click', nextAction);

    // 平板底部播放条
    const tbOpen = $('#tbOpen');
    if (tbOpen) tbOpen.addEventListener('click', openNowPlaying);
    const tbPlay = $('#tbPlay');
    if (tbPlay) tbPlay.addEventListener('click', togglePlay);
    const tbPrev = $('#tbPrev');
    if (tbPrev) tbPrev.addEventListener('click', prevAction);
    const tbNext = $('#tbNext');
    if (tbNext) tbNext.addEventListener('click', nextAction);
    const tbMode = $('#tbMode');
    if (tbMode) tbMode.addEventListener('click', cycleMode);
    const tbQueue = $('#tbQueue');
    if (tbQueue) tbQueue.addEventListener('click', openQueueSheet);
    const tbFav = $('#tbFav');
    if (tbFav) tbFav.addEventListener('click', toggleFavCurrent);
    const tbMore = $('#tbMore');
    if (tbMore) tbMore.addEventListener('click', openMoreSheet);
    const tbSeek = $('#tbSeek');
    if (tbSeek) {
      tbSeek.addEventListener('input', () => {
        seekDragging = true;
        const pct = Number(tbSeek.value) / 10;
        const dur = player.duration || 0;
        tbSeek.style.setProperty('--p', pct.toFixed(1) + '%');
        const tc = $('#tbCur'); if (tc) tc.textContent = fmtTime(dur * pct / 100);
      });
      tbSeek.addEventListener('change', () => {
        const pct = Number(tbSeek.value) / 10;
        const dur = player.duration || 0;
        seekDragging = false;
        seekTo(dur * pct / 100);
      });
    }

    // 全屏播放页
    $('#npClose').addEventListener('click', closeNowPlaying);
    $$('.np-tabs button').forEach((b) => b.addEventListener('click', () => setNpPage(b.dataset.page)));
    $('#npQueue').addEventListener('click', openQueueSheet);
    $('#npQueue2').addEventListener('click', openQueueSheet);
    $('#npPlay').addEventListener('click', togglePlay);
    $('#npPrev').addEventListener('click', prevAction);
    $('#npNext').addEventListener('click', nextAction);
    $('#npMode').addEventListener('click', cycleMode);
    $('#npFav').addEventListener('click', toggleFavCurrent);
    $('#npAdd').addEventListener('click', openPickSheet);
    $('#npVolume').addEventListener('click', () => toggleVolumePop());
    $('#npMore').addEventListener('click', openMoreSheet);
    $('#npLyricPreview').addEventListener('click', () => setNpPage('lyrics'));
    $('#volSlider').addEventListener('input', () => {
      const v = setVolumeControls($('#volSlider').value);
      clearTimeout(volSendTimer);
      volSendTimer = setTimeout(() => { NF.call('volumeSet', { percent: v }).catch(() => {}); }, 70);
      clearTimeout(volHideTimer);
      volHideTimer = setTimeout(() => { const pop = $('#volumePop'); if (pop) pop.classList.remove('show'); }, 3200);
    });
    const tbVol = $('#tbVol');
    if (tbVol) tbVol.addEventListener('input', () => {
      const v = setVolumeControls(tbVol.value);
      clearTimeout(volSendTimer);
      volSendTimer = setTimeout(() => { NF.call('volumeSet', { percent: v }).catch(() => {}); }, 70);
    });
    const seek = $('#npSeek');
    seek.addEventListener('input', () => {
      seekDragging = true;
      const pct = Number(seek.value) / 10;
      const dur = player.duration || 0;
      seek.style.setProperty('--p', pct.toFixed(1) + '%');
      const nc = $('#npCur'); if (nc) nc.textContent = fmtTime(dur * pct / 100);
    });
    seek.addEventListener('change', () => {
      const pct = Number(seek.value) / 10;
      const dur = player.duration || 0;
      seekDragging = false;
      seekTo(dur * pct / 100);
    });
    $('#npLyrics').addEventListener('click', (e) => {
      const line = e.target.closest('.ly-line[data-lyric]');
      if (!line) return;
      const idx = Number(line.dataset.lyric);
      const l = lyricsState.lines[idx];
      if (!l) return;
      seekTo(l.t + 20);
    });
    $('#npLyricsScroll').addEventListener('touchstart', () => { lyricsUserScrollUntil = Date.now() + 4500; }, { passive: true });
    $('#npLyricsScroll').addEventListener('wheel', () => { lyricsUserScrollUntil = Date.now() + 4500; }, { passive: true });

    // 舞台手势（v2.5 平板触控适配）：手机左右滑切换封面 / 歌词、上滑收起；平板双栏下滑收起；均支持双击播放 / 暂停
    let swipe = null;
    let lastStageTap = 0;
    const stage = $('.np-stage');
    const stageNp = $('#nowPlaying');
    const resetStageDrag = () => {
      if (!stage) return;
      stage.classList.remove('swiping');
      if (stageNp) stageNp.style.transform = '';
      [$('#npCoverPanel'), $('#npLyricsPanel')].forEach((panel) => {
        if (!panel) return;
        panel.style.transform = '';
        panel.style.opacity = '';
      });
    };
    stage.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1) { swipe = null; return; }
      const t = e.touches[0];
      if (state.settings.touchGestures !== false && t.clientX < 26) { swipe = null; return; }
      swipe = { x: t.clientX, y: t.clientY, t: Date.now(), target: e.target, axis: '' };
    }, { passive: true });
    stage.addEventListener('touchmove', (e) => {
      if (!swipe || e.touches.length !== 1) return;
      const t = e.touches[0];
      const dx = t.clientX - swipe.x;
      const dy = t.clientY - swipe.y;
      const np = stageNp;
      if (!np || !np.classList.contains('open')) return;
      const tablet = isTabletLayout();
      if (!swipe.axis) {
        if (tablet) {
          const interactive = swipe.target && swipe.target.closest && swipe.target.closest('button, input, a, .np-lyrics-scroll');
          if (interactive) return;
          if (dy > 16 && dy > Math.abs(dx) * 1.25) swipe.axis = 'ydown';
          else return;
        } else {
          const page = np.dataset.page;
          if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.35) swipe.axis = 'x';
          else if (page === 'cover' && dy < -12 && Math.abs(dy) > Math.abs(dx) * 1.35) swipe.axis = 'y';
          else return;
        }
        stage.classList.add('swiping');
      }
      if (swipe.axis === 'ydown') {
        try { e.preventDefault(); } catch (err) {}
        np.style.transform = 'translateY(' + Math.max(0, dy * .82).toFixed(1) + 'px)';
        return;
      }
      const cover = $('#npCoverPanel');
      const lyr = $('#npLyricsPanel');
      const page = np.dataset.page;
      if (swipe.axis === 'x') {
        try { e.preventDefault(); } catch (err) {}
        const w = stage.clientWidth || 1;
        if (page === 'cover') {
          const eff = Math.min(0, dx);
          const p = Math.min(1, Math.abs(eff) / w * 1.6);
          if (cover) { cover.style.transform = 'translateX(' + eff.toFixed(1) + 'px)'; cover.style.opacity = String((1 - p * .55).toFixed(3)); }
          if (lyr) { lyr.style.transform = 'translateX(' + (30 * (1 - p)).toFixed(1) + 'px)'; lyr.style.opacity = p.toFixed(3); }
        } else {
          const eff = Math.max(0, dx);
          const p = Math.min(1, eff / w * 1.6);
          if (lyr) { lyr.style.transform = 'translateX(' + eff.toFixed(1) + 'px)'; lyr.style.opacity = String((1 - p * .55).toFixed(3)); }
          if (cover) { cover.style.transform = 'translateX(' + (-26 * (1 - p)).toFixed(1) + 'px)'; cover.style.opacity = p.toFixed(3); }
        }
      } else if (swipe.axis === 'y' && cover) {
        const eff = Math.min(0, dy);
        cover.style.transform = 'translateY(' + (eff * .85).toFixed(1) + 'px)';
        cover.style.opacity = String(Math.max(.25, 1 + eff / 380).toFixed(3));
      }
    }, { passive: false });
    stage.addEventListener('touchend', (e) => {
      if (!swipe) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - swipe.x;
      const dy = t.clientY - swipe.y;
      const dt = Date.now() - swipe.t;
      const startTarget = swipe.target;
      swipe = null;
      resetStageDrag();
      const np = stageNp;
      if (!np || !np.classList.contains('open')) return;
      const page = np.dataset.page;
      const tablet = isTabletLayout();
      if (tablet) {
        if (dt < 1200 && dy > 74 && Math.abs(dy) > Math.abs(dx) * 1.3) { closeNowPlaying(); return; }
        if (dt < 300 && Math.abs(dx) < 14 && Math.abs(dy) < 14 && !(startTarget && startTarget.closest && startTarget.closest('button, input, .ly-line, .np-lyrics-scroll'))) {
          const now = Date.now();
          if (now - lastStageTap < 320) { lastStageTap = 0; togglePlay(); vibrate(8); }
          else lastStageTap = now;
        }
        return;
      }
      if (dt < 700 && Math.abs(dx) > 58 && Math.abs(dx) > Math.abs(dy) * 1.6) {
        setNpPage(page === 'cover' ? 'lyrics' : 'cover');
        return;
      }
      if (page === 'cover' && dt < 550 && dy < -72 && Math.abs(dy) > Math.abs(dx) * 1.4) {
        closeNowPlaying();
        return;
      }
      if (dt < 300 && Math.abs(dx) < 14 && Math.abs(dy) < 14 && !(startTarget && startTarget.closest && startTarget.closest('.ly-line'))) {
        const now = Date.now();
        if (now - lastStageTap < 320) {
          lastStageTap = 0;
          togglePlay();
          vibrate(8);
        } else {
          lastStageTap = now;
        }
      }
    }, { passive: true });
    stage.addEventListener('touchcancel', () => { swipe = null; resetStageDrag(); }, { passive: true });

    // 弹层下滑关闭（v2.5：手机与平板触控都支持；平板保持居中位移）
    let sheetSwipe = null;
    document.addEventListener('touchstart', (e) => {
      if (state.settings.touchGestures === false) { sheetSwipe = null; return; }
      if (e.touches.length !== 1) { sheetSwipe = null; return; }
      if (!e.target.closest) return;
      if (e.target.closest('button, input, select, textarea')) return;
      const handle = e.target.closest('.sheet-grab, .sheet-head');
      if (!handle) return;
      const sheet = handle.closest('.sheet.show');
      if (!sheet) return;
      sheetSwipe = { sheet, x: e.touches[0].clientX, y: e.touches[0].clientY, dy: 0, moved: false, tablet: isTabletLayout() };
    }, { passive: true });
    document.addEventListener('touchmove', (e) => {
      if (!sheetSwipe || e.touches.length !== 1) return;
      const t = e.touches[0];
      const dx = t.clientX - sheetSwipe.x;
      const dy = t.clientY - sheetSwipe.y;
      if (!sheetSwipe.moved) {
        if (Math.abs(dy) < 8 || Math.abs(dy) < Math.abs(dx) * 1.2) return;
        if (dy < 0) { sheetSwipe = null; return; }
        sheetSwipe.moved = true;
        sheetSwipe.sheet.classList.add('dragging');
      }
      try { e.preventDefault(); } catch (err) {}
      sheetSwipe.dy = Math.max(0, dy);
      sheetSwipe.sheet.style.transform = sheetSwipe.tablet
        ? 'translate(-50%, ' + sheetSwipe.dy.toFixed(1) + 'px) scale(' + Math.max(.94, 1 - sheetSwipe.dy / 2600).toFixed(3) + ')'
        : 'translateY(' + sheetSwipe.dy.toFixed(1) + 'px)';
    }, { passive: false });
    const finishSheetSwipe = () => {
      if (!sheetSwipe) return;
      const s = sheetSwipe;
      sheetSwipe = null;
      s.sheet.classList.remove('dragging');
      s.sheet.style.transform = '';
      if (s.moved && s.dy > 76) hideSheet();
    };
    document.addEventListener('touchend', finishSheetSwipe, { passive: true });
    document.addEventListener('touchcancel', finishSheetSwipe, { passive: true });

    // 主视图左右滑动切换页面（v2.5：手机 / 平板触控均可；可在设置内关闭）
    let viewSwipe = null;
    const viewsEl = $('#views');
    if (viewsEl) {
      viewsEl.addEventListener('touchstart', (e) => {
        viewSwipe = null;
        if (state.settings.touchGestures === false) return;
        if (e.touches.length !== 1) return;
        const t = e.touches[0];
        if (t.clientX < 26) return;
        if (openSheetId || dialogState || document.body.classList.contains('sheet-open')) return;
        const npOpen = $('#nowPlaying');
        if (npOpen && npOpen.classList.contains('open')) return;
        const target = e.target;
        if (target && target.closest && target.closest('input, textarea, select, .source-row, .cover-row, .cover-seg, .daily-scroll, .recent-row, .tablet-bar, .tablet-rail, .tabbar, .sheet, .dialog')) return;
        viewSwipe = { x: t.clientX, y: t.clientY, t: Date.now(), axis: '', dx: 0, dy: 0 };
      }, { passive: true });
      viewsEl.addEventListener('touchmove', (e) => {
        if (!viewSwipe || e.touches.length !== 1) return;
        const t = e.touches[0];
        const dx = t.clientX - viewSwipe.x;
        const dy = t.clientY - viewSwipe.y;
        viewSwipe.dx = dx; viewSwipe.dy = dy;
        if (!viewSwipe.axis) {
          if (Math.abs(dx) > 18 && Math.abs(dx) > Math.abs(dy) * 1.35) viewSwipe.axis = 'x';
          else if (Math.abs(dy) > 18) { viewSwipe = null; return; }
          else return;
        }
        if (viewSwipe.axis === 'x') {
          try { e.preventDefault(); } catch (err) {}
        }
      }, { passive: false });
      viewsEl.addEventListener('touchend', (e) => {
        if (!viewSwipe) return;
        const sw = viewSwipe;
        viewSwipe = null;
        if (sw.axis !== 'x') return;
        const dx = sw.dx;
        const dy = sw.dy;
        const dt = Date.now() - sw.t;
        if (dt > 700 || Math.abs(dx) < 64 || Math.abs(dx) < Math.abs(dy) * 1.3) return;
        const idx = VIEW_ORDER.indexOf(currentView);
        if (dx < 0 && idx < VIEW_ORDER.length - 1) {
          switchView(VIEW_ORDER[idx + 1]);
          vibrate(7);
        } else if (dx > 0 && idx > 0) {
          switchView(VIEW_ORDER[idx - 1]);
          vibrate(7);
        }
      }, { passive: true });
      viewsEl.addEventListener('touchcancel', () => { viewSwipe = null; });
    }

    // 左边缘右滑返回：适配全面屏手势与平板触控（三键导航同样可用屏幕手势）
    let edgeSwipe = null;
    document.addEventListener('touchstart', (e) => {
      edgeSwipe = null;
      if (state.settings.touchGestures === false) return;
      if (e.touches.length !== 1) return;
      const t = e.touches[0];
      if (t.clientX > 26) return;
      const target = e.target;
      if (target && target.closest && target.closest('input[type="range"], textarea, .fx-track')) return;
      edgeSwipe = { x: t.clientX, y: t.clientY, t: Date.now(), active: false };
    }, { passive: true });
    document.addEventListener('touchmove', (e) => {
      if (!edgeSwipe || e.touches.length !== 1) return;
      const t = e.touches[0];
      const dx = t.clientX - edgeSwipe.x;
      const dy = t.clientY - edgeSwipe.y;
      if (!edgeSwipe.active) {
        if (dx > 14 && dx > Math.abs(dy) * 1.5) edgeSwipe.active = true;
        else if (Math.abs(dy) > 18 && !edgeSwipe.active) { edgeSwipe = null; return; }
        else return;
      }
      try { e.preventDefault(); } catch (err) {}
    }, { passive: false });
    document.addEventListener('touchend', (e) => {
      if (!edgeSwipe) return;
      const sw = edgeSwipe;
      edgeSwipe = null;
      if (!sw.active) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - sw.x;
      const dt = Date.now() - sw.t;
      if (dx > 56 && dt < 650) {
        if (typeof window.__handleBack === 'function') window.__handleBack();
        vibrate(8);
      }
    }, { passive: true });
    document.addEventListener('touchcancel', () => { edgeSwipe = null; }, { passive: true });

    // 浮层
    $('#backdrop').addEventListener('click', () => {
      if (dialogState) { closeDialog(false); return; }
      hideSheet();
    });
    $('#listSheetClose').addEventListener('click', hideSheet);
    $('#listSheetAction').addEventListener('click', () => {
      const tracks = getListSheetTracks();
      if (!tracks.length) return;
      playQueueAt(tracks, 0);
      hideSheet();
    });
    $('#listSheetExtra').addEventListener('click', (e) => {
      const sortBtn = e.target.closest('[data-artist-sort]');
      if (sortBtn) { changeArtistSort(sortBtn.dataset.artistSort); vibrate(5); return; }
      const retryBtn = e.target.closest('[data-detail-retry]');
      if (retryBtn) {
        if (listSheetState.type === 'artist' && !artistDetail.loading) {
          artistDetail.error = ''; artistDetail.loading = true; artistDetail.seq++;
          renderListSheet();
          fetchArtistDetail(artistDetail.platform, artistDetail.id, artistDetail.sort, artistDetail.seq);
        } else if (listSheetState.type === 'playlist' && !playlistDetail.loading) {
          playlistDetail.error = ''; playlistDetail.loading = true; playlistDetail.seq++;
          renderListSheet();
          fetchPlaylistDetail(playlistDetail.platform, playlistDetail.id, playlistDetail.seq);
        }
        return;
      }
      const btn = e.target.closest('[data-pl-rename],[data-pl-delete],[data-rescan],[data-queue-mode],[data-queue-clear],[data-local-sort]');
      if (!btn) return;
      if (btn.hasAttribute('data-local-sort')) {
        if (listSheetState && listSheetState.type === 'local') {
          listSheetState.sort = LOCAL_SORTS.some((s) => s.id === btn.dataset.localSort) ? btn.dataset.localSort : 'default';
          renderListSheet({ keepExtra: true });
          vibrate(4);
        }
        return;
      }
      if (btn.hasAttribute('data-rescan')) { scanLocal({}); return; }
      if (btn.hasAttribute('data-queue-mode')) { cycleMode(); return; }
      if (btn.hasAttribute('data-queue-clear')) { stopAndClear(); hideSheet(); return; }
      if (btn.hasAttribute('data-pl-rename')) {
        const p = state.playlists.find((x) => x.id === btn.dataset.plRename);
        if (!p) return;
        openDialog({ title: '重命名歌单', value: p.name, confirmText: '保存', validate: (v) => (v.length > 20 ? '歌单名称最多 20 个字' : '') }).then((name) => {
          if (!name) return;
          p.name = name; saveState(); renderMine(); renderListSheet(); toast('已重命名歌单');
        });
        return;
      }
      if (btn.hasAttribute('data-pl-delete')) {
        const p = state.playlists.find((x) => x.id === btn.dataset.plDelete);
        if (!p) return;
        openDialog({ title: '删除歌单', message: '确定删除「' + p.name + '」吗？歌单里的歌曲不会从收藏中移除。', confirmText: '删除', danger: true }).then((ok) => {
          if (!ok) return;
          state.playlists = state.playlists.filter((x) => x.id !== p.id);
          saveState(); hideSheet(); renderMine(); toast('已删除歌单');
        });
      }
    });
    $('#listSheetBody').addEventListener('click', (e) => {
      const retry = e.target.closest('[data-album-retry],[data-detail-retry]');
      if (retry) {
        if (listSheetState.type === 'artist' && !artistDetail.loading) {
          artistDetail.error = ''; artistDetail.loading = true; artistDetail.seq++;
          renderListSheet();
          fetchArtistDetail(artistDetail.platform, artistDetail.id, artistDetail.sort, artistDetail.seq);
          return;
        }
        if (listSheetState.type === 'playlist' && !playlistDetail.loading) {
          playlistDetail.error = ''; playlistDetail.loading = true; playlistDetail.seq++;
          renderListSheet();
          fetchPlaylistDetail(playlistDetail.platform, playlistDetail.id, playlistDetail.seq);
          return;
        }
        if (!albumState.id || albumState.loading) return;
        albumState.loading = true; albumState.error = '';
        renderListSheet();
        fetchAlbumDetail(albumState.id);
        return;
      }
      const more = e.target.closest('[data-track-more]');
      if (more) {
        e.stopPropagation();
        const t = findTrackByUid(more.dataset.trackMore);
        if (t) openTrackActions(t);
        return;
      }
      const rm = e.target.closest('[data-remove]');
      if (rm) { e.stopPropagation(); handleListRemove(rm.dataset.remove); return; }
      const fav = e.target.closest('[data-fav]');
      if (fav) {
        e.stopPropagation();
        const t = findTrackByUid(fav.dataset.fav);
        if (t) toggleLike(t);
        return;
      }
      const row = e.target.closest('.song-row[data-uid]');
      if (!row || !listSheetState) return;
      const tracks = getListSheetTracks();
      const idx = tracks.findIndex((t) => t.uid === row.dataset.uid);
      if (idx < 0) return;
      if (listSheetState.type === 'queue') {
        if (idx === player.index) { hideSheet(); openNowPlaying(); return; }
        playQueueAt(tracks, idx);
        hideSheet();
      } else {
        playQueueAt(tracks, idx);
        hideSheet();
      }
    });
    $('#pickClose').addEventListener('click', hideSheet);
    $('#pickBody').addEventListener('click', async (e) => {
      const row = e.target.closest('[data-pick]');
      if (!row) return;
      const val = row.dataset.pick;
      const t = pickTarget || currentTrack();
      if (!t) { hideSheet(); return; }
      if (val === '__new') {
        const name = await openDialog({ title: '新建歌单', value: '', placeholder: '输入歌单名称（最多 20 字）', confirmText: '创建', validate: (v) => (v.length > 20 ? '歌单名称最多 20 个字' : '') });
        if (!name) return;
        const pl = { id: genId(), name: name, tracks: [] };
        state.playlists.push(pl);
        saveState(); renderMine();
        addToPlaylist(pl, t);
        hideSheet();
        return;
      }
      if (val === 'liked') {
        if (!isLiked(t.uid)) toggleLike(t);
        else toast('已经在「我喜欢的音乐」里面了');
        hideSheet();
        return;
      }
      const pl = state.playlists.find((x) => x.id === val);
      if (!pl) return;
      addToPlaylist(pl, t);
      hideSheet();
    });
    $('#trackActionsClose').addEventListener('click', hideSheet);
    $('#trackActionsBody').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-ta]');
      if (!btn) return;
      const t = trackActionsTrack;
      if (!t) return;
      const act = btn.dataset.ta;
      if (act === 'next' || act === 'end') {
        const ok = queueAddTrack(t, act === 'next' ? 'next' : 'end');
        if (ok) hideSheet();
        vibrate(5);
      } else if (act === 'pick') {
        openPickSheet(t);
      } else if (act === 'like') {
        const now = toggleLike(t);
        toast(now ? '已添加到「我喜欢的音乐」' : '已取消喜欢');
        renderTrackActions(t);
        vibrate(6);
      } else if (act === 'rematch') {
        hideSheet();
        rematchLocalTrack(t);
      } else if (act === 'share') {
        hideSheet();
        shareTrack(t);
      } else if (act === 'info') {
        hideSheet();
        showTrackInfo(t);
      }
    });

    // 播放页更多 / 音效 / 睡眠
    $('#moreClose').addEventListener('click', hideSheet);
    $('#fxClose').addEventListener('click', hideSheet);
    $('#sleepClose').addEventListener('click', hideSheet);
    $('#commentsClose').addEventListener('click', hideSheet);
    $('#commentTabs').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-ctab]');
      if (!b) return;
      switchCommentTab(b.dataset.ctab);
      vibrate(5);
    });
    $('#commentBody').addEventListener('click', (e) => {
      if (e.target.closest('[data-comment-retry]')) { openComments(findTrackByUid(commentState.uid) || currentTrack()); return; }
      if (e.target.closest('[data-comment-more]')) { loadMoreComments(); return; }
    });
    $('#moreBody').addEventListener('click', (e) => {
      const spBtn = e.target.closest('[data-speed]');
      if (spBtn) {
        if (!spBtn.disabled) setPlaybackSpeed(Number(spBtn.dataset.speed));
        return;
      }
      const b = e.target.closest('[data-more]');
      if (!b) return;
      const act = b.dataset.more;
      if (act === 'tg') { hideSheet(); openTogetherSheet(); }
      else if (act === 'fx') { hideSheet(); openFxSheet(); }
      else if (act === 'sleep') { hideSheet(); openSleepSheet(); }
      else if (act === 'video') { hideSheet(); openVideoSheet(); }
      else if (act === 'comments') { hideSheet(); openComments(); }
      else if (act === 'share') { hideSheet(); shareTrack(currentTrack()); }
      else if (act === 'rematch') { hideSheet(); rematchLocalTrack(); }
      else if (act === 'info') { hideSheet(); showTrackInfo(); }
      else if (act === 'download') {
        const t = currentTrack();
        if (!t) { toast('当前没有正在播放的歌曲'); return; }
        const st = downloadTaskFor(t.uid);
        hideSheet();
        if (st && st.status === 'completed') { playDownloaded(st.id); return; }
        if (st && st.status === 'downloading') { openDownloadSheet(); return; }
        downloadTrack(t);
      }
    });
    $('#tgClose').addEventListener('click', hideSheet);
    $('#tgBody').addEventListener('click', (e) => {
      if (together.role === 'host' && together.captureCtx && together.captureCtx.state === 'suspended') {
        try { together.captureCtx.resume().catch(() => {}); } catch (err) {}
      }
      const qrow = e.target.closest('[data-tg-play]');
      if (qrow) {
        if (qrow.disabled) return;
        const idx = Number(qrow.dataset.tgPlay);
        if (together.role === 'host') { togetherHostQueuePlay(idx); vibrate(5); return; }
        if (together.selfDj) {
          if (!Number.isInteger(idx) || idx < 0 || idx >= player.queue.length) return;
          if (idx === player.index) {
            if (player.status !== 'playing') togglePlay();
          } else {
            playQueueAt(player.queue.slice(), idx);
          }
          vibrate(6);
          return;
        }
        if (!togetherCanControl()) return;
        if (Number.isInteger(idx)) togetherGuestSendControl('playAt', { index: idx });
        return;
      }
      const createBtn = e.target.closest('#tgCreateBtn');
      if (createBtn) { togetherHostCreate(); return; }
      const copyBtn = e.target.closest('#tgCopyBtn');
      if (copyBtn) { togetherCopyRoomCode(); return; }
      const unlock = e.target.closest('#tgUnlockBtn');
      if (unlock) {
        const a = ensureTogetherAudio();
        const pr = a && a.play();
        if (pr && pr.then) pr.then(() => { together.audioBlocked = false; updateTogetherLive(); }).catch(() => toast('无法播放声音，请检查媒体音量'));
        else { together.audioBlocked = false; updateTogetherLive(); }
        return;
      }
      const recent = e.target.closest('#tgRecentBtn');
      if (recent) { joinTogether(recent.dataset.code); return; }
      if (e.target.closest('#tgLeaveBtn')) { leaveTogether(false); return; }
      if (e.target.closest('#tgStopOwn')) { togetherGuestAbortSelfDj(true); if (openSheetId === 'sheetTogether') renderTogetherSheet(); vibrate(6); return; }
      if (e.target.closest('#tgTakeBack')) { togetherHostEndGuestDj('host-takeover', { restoreHost: true, toast: true }); vibrate(6); return; }
      if (e.target.closest('#tgCancelBtn')) { leaveTogether(false); }
    });
    $('#tgBody').addEventListener('change', (e) => {
      const inp = e.target.closest('input[data-tg-setting]');
      if (!inp) return;
      togetherHostSetSetting(inp.dataset.tgSetting, !!inp.checked);
      vibrate(5);
    });
    $('#tgBody').addEventListener('input', (e) => {
      if (e.target.id !== 'tgCode') return;
      const inp = e.target;
      const looksUrl = /fairymusic:\/\/|room=/i.test(inp.value) || inp.value.trim().length > 8;
      if (!looksUrl) {
        const clean = inp.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
        if (inp.value !== clean) inp.value = clean;
      }
      const btn = $('#tgJoinBtn');
      if (btn) btn.disabled = !TogetherCore.parseTogetherInvite(inp.value).room;
      if (together.statusType === 'err' && together.role !== 'guest') setTogetherStatus('');
    });
    $('#tgBody').addEventListener('submit', (e) => {
      if (e.target.id !== 'tgForm') return;
      e.preventDefault();
      const inp = $('#tgCode');
      joinTogether(inp ? inp.value : '');
    });
    $('#sleepBody').addEventListener('click', (e) => {
      const b = e.target.closest('[data-sleep]');
      if (!b) return;
      setSleepOption(b.dataset.sleep);
    });
    $('#setTogetherLink').addEventListener('click', () => { openTogetherSheet(); });
    $('#setFxLink').addEventListener('click', () => { openFxSheet(); });
    $('#setSleepLink').addEventListener('click', () => { openSleepSheet(); });

    let fxDragTrack = null;
    $('#fxBody').addEventListener('click', (e) => {
      const master = e.target.closest('#fxMaster');
      if (master) {
        fxState.enabled = !fxState.enabled;
        master.classList.toggle('on', fxState.enabled);
        master.setAttribute('aria-checked', fxState.enabled ? 'true' : 'false');
        const bodyEl = $('#fxBody'); if (bodyEl) bodyEl.classList.toggle('fx-off', !fxState.enabled);
        const sub = $('#fxSub'); if (sub) sub.textContent = fxState.enabled ? ('已开启 · ' + fxPresetName(fxState.preset)) : '已关闭 · 打开开关后生效';
        updateFxSubtitles();
        vibrate(6);
        applyFxNow();
        return;
      }
      const presetBtn = e.target.closest('[data-fx-preset]');
      if (presetBtn) {
        const id = presetBtn.dataset.fxPreset;
        if (id === 'custom') {
          fxState.preset = 'custom';
          $$('#fxBody .fx-preset').forEach((b) => b.classList.toggle('active', b.dataset.fxPreset === 'custom'));
          const sub = $('#fxSub'); if (sub) sub.textContent = fxState.enabled ? '已开启 · 自定义' : '已关闭 · 打开开关后生效';
          return;
        }
        const p = (fxState.presets || []).find((x) => x.id === id);
        if (!p) return;
        fxState.preset = id;
        fxState.levels = fitFxLevels(p.levels, fxState.bandCount);
        renderFxSheetBody();
        updateFxSubtitles();
        vibrate(6);
        applyFxNow();
        return;
      }
      const reset = e.target.closest('[data-fx-reset]');
      if (reset) {
        fxState.levels = fxState.levels.map(() => 0);
        fxState.bass = 0; fxState.virtual = 0; fxState.loud = 0; fxState.preset = 'custom';
        renderFxSheetBody();
        updateFxSubtitles();
        vibrate(6);
        applyFxNow();
      }
    });
    $('#fxBody').addEventListener('input', (e) => {
      const inp = e.target.closest('[data-fx-extra]');
      if (!inp) return;
      const key = inp.dataset.fxExtra;
      if (key !== 'bass' && key !== 'virtual' && key !== 'loud') return;
      const v = clamp(Math.round(Number(inp.value) || 0), 0, 100);
      fxState[key] = v;
      fxState.preset = 'custom';
      const lab = document.getElementById('fx_' + key + 'Val');
      if (lab) lab.textContent = v + '%';
      $$('#fxBody .fx-preset').forEach((b) => b.classList.toggle('active', b.dataset.fxPreset === 'custom'));
      const sub = $('#fxSub'); if (sub) sub.textContent = fxState.enabled ? '已开启 · 自定义' : '已关闭 · 打开开关后生效';
      updateFxSubtitles();
      scheduleFxApply();
    });
    $('#fxBody').addEventListener('change', (e) => {
      if (e.target.closest('[data-fx-extra]')) applyFxNow();
    });
    $('#fxBody').addEventListener('pointerdown', (e) => {
      const track = e.target.closest('.fx-track');
      if (!track) return;
      e.preventDefault();
      fxDragging = true;
      fxDragTrack = track;
      try { track.setPointerCapture(e.pointerId); } catch (err) {}
      fxTrackPointer(track, e.clientY);
    });
    $('#fxBody').addEventListener('pointermove', (e) => {
      if (!fxDragging || !fxDragTrack) return;
      e.preventDefault();
      fxTrackPointer(fxDragTrack, e.clientY);
    });
    const fxDragEnd = () => {
      if (!fxDragging) return;
      fxDragging = null;
      fxDragTrack = null;
      applyFxNow();
    };
    $('#fxBody').addEventListener('pointerup', fxDragEnd);
    $('#fxBody').addEventListener('pointercancel', fxDragEnd);

    // 设置
    $('#setClose').addEventListener('click', hideSheet);
    const setNavEl = $('#setNav');
    if (setNavEl) {
      hydrateIcons(setNavEl);
      setNavEl.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-setsec]');
        if (!b) return;
        scrollSettingsTo(b.dataset.setsec, true);
        vibrate(5);
      });
    }
    const settingsBodyEl = $('#settingsBody');
    if (settingsBodyEl) {
      let setSpyRaf = 0;
      settingsBodyEl.addEventListener('scroll', () => {
        if (setSpyRaf) return;
        setSpyRaf = requestAnimationFrame(() => { setSpyRaf = 0; updateSettingsNavSpy(); });
      }, { passive: true });
    }
    $('#setTheme').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-v]'); if (!b) return;
      state.settings.theme = b.dataset.v; saveState(); applyTheme(); syncSettingsUI();
    });
    $('#setMode').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-v]'); if (!b) return;
      state.settings.mode = b.dataset.v; saveState(); applyTheme(); syncSettingsUI();
    });
    $('#setCoverShape').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-v]'); if (!b) return;
      state.settings.coverShape = b.dataset.v; saveState(); applyTheme(); syncSettingsUI(); vibrate(6);
    });
    $('#setQualityPlatform').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-plat]');
      if (!b || !QUALITY_PLATFORMS.some((p) => p.id === b.dataset.plat)) return;
      qualityPanelPlatform = b.dataset.plat;
      syncSettingsUI();
      vibrate(4);
    });
    $('#setOnlineQuality').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-v]'); if (!b || !QUALITY[b.dataset.v]) return;
      state.settings.onlineQuality[qualityPanelPlatform] = b.dataset.v;
      if (qualityPanelPlatform === 'netease') state.settings.quality = b.dataset.v;
      saveState(); syncSettingsUI();
      const pn = (QUALITY_PLATFORMS.find((p) => p.id === qualityPanelPlatform) || QUALITY_PLATFORMS[0]).name;
      toast('在线音质（' + pn + '）：' + QUALITY[b.dataset.v].label);
    });
    $('#setDownloadQuality').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-v]'); if (!b || !QUALITY[b.dataset.v]) return;
      state.settings.downloadQuality[qualityPanelPlatform] = b.dataset.v;
      saveState(); syncSettingsUI();
      const pn = (QUALITY_PLATFORMS.find((p) => p.id === qualityPanelPlatform) || QUALITY_PLATFORMS[0]).name;
      toast('下载音质（' + pn + '）：' + QUALITY[b.dataset.v].label);
    });
    $('#setAccent').addEventListener('click', (e) => {
      const b = e.target.closest('[data-accent]'); if (!b) return;
      const id = b.dataset.accent;
      if (id === 'custom') {
        const hex = normalizeHex(state.settings.accentCustom) || '#ff4d6d';
        applyCustomAccent(hex, false);
        return;
      }
      if (id === 'system') {
        const sp = refreshSystemPalette();
        if (!sp.supported) { toast('当前系统不支持动态取色（需要 Android 12 及以上）', 2200); return; }
        state.settings.accent = 'system';
        saveState(); applyTheme(); syncSettingsUI();
        toast('已跟随系统壁纸取色', 1600);
        vibrate(6);
        return;
      }
      if (!ACCENTS.some((a) => a.id === id)) return;
      state.settings.accent = id; saveState(); applyTheme(); syncSettingsUI(); vibrate(6);
    });
    const accentColorInput = $('#setAccentColor');
    if (accentColorInput) {
      accentColorInput.addEventListener('input', (e) => {
        const hex = normalizeHex(e.target.value);
        if (!hex) return;
        state.settings.accent = 'custom';
        state.settings.accentCustom = hex;
        applyTheme();
        const acd = $('#accentCustomDot'); if (acd) acd.style.background = hex;
        const acb = $('#accentCustomBtn'); if (acb) acb.classList.add('active');
      });
      accentColorInput.addEventListener('change', (e) => {
        const hex = normalizeHex(e.target.value);
        if (!hex) return;
        applyCustomAccent(hex, true);
        toast('已应用自定义主色 ' + hex.toUpperCase());
      });
    }
    const accentRecent = $('#accentRecent');
    if (accentRecent) {
      accentRecent.addEventListener('click', (e) => {
        const b = e.target.closest('[data-recent-color]');
        if (!b) return;
        applyCustomAccent(b.dataset.recentColor, true);
      });
    }
    $('#setLyricSize').addEventListener('input', (e) => {
      state.settings.lyricSize = clamp(Number(e.target.value) || 1, 0.85, 1.3);
      document.documentElement.style.setProperty('--lyric-scale', String(state.settings.lyricSize));
      const lh = $('#lyricSizeHint'); if (lh) lh.textContent = Math.round(state.settings.lyricSize * 100) + '%';
    });
    $('#setLyricSize').addEventListener('change', () => { saveState(); });
    $('#setLyricOffset').addEventListener('input', (e) => {
      const v = clamp(Math.round((Number(e.target.value) || 0) * 10) / 10, -2, 2);
      state.settings.lyricOffset = v;
      const loh = $('#lyricOffsetHint'); if (loh) loh.textContent = lyricOffsetLabel(v);
      updateActiveLyric(player.position, true);
    });
    $('#setLyricOffset').addEventListener('change', () => {
      saveState();
      if (lyricsState.lines.length) updateActiveLyric(player.position, true);
    });
    $('#setWidgetLink').addEventListener('click', requestWidgetPin);
    $('#setTrans').addEventListener('click', () => {
      state.settings.showTrans = !state.settings.showTrans; saveState(); applyTheme(); syncSettingsUI();
    });
    [['setGlow', 'glowCover'], ['setBreath', 'lyricBreath'], ['setSpectrum', 'showSpectrum'], ['setWifiOnly', 'wifiOnlyDownload'], ['setMobileTip', 'mobileDataTip'], ['setTouchGestures', 'touchGestures'], ['setHaptic', 'hapticFeedback'], ['setReduceMotion', 'reduceMotion']].forEach(([id, key]) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('click', () => {
        state.settings[key] = !state.settings[key];
        saveState(); applyTheme(); syncSettingsUI(); vibrate(6);
        if (key === 'wifiOnlyDownload') toast(state.settings[key] ? '已开启仅 Wi‑Fi 下载' : '已关闭仅 Wi‑Fi 下载，移动网络也可下载');
        if (key === 'touchGestures') toast(state.settings[key] ? '已开启滑动手势' : '已关闭滑动手势');
        if (key === 'hapticFeedback') toast(state.settings[key] ? '已开启触感反馈' : '已关闭触感反馈');
        if (key === 'reduceMotion') toast(state.settings[key] ? '已开启减弱动态效果' : '已关闭减弱动态效果');
      });
    });
    $('#statsClose').addEventListener('click', hideSheet);
    $('#videoClose').addEventListener('click', hideSheet);
    $('#videoForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const inp = $('#videoInput');
      const q = inp ? inp.value.trim() : '';
      try { if (inp) inp.blur(); } catch (err) {}
      if (q) runVideoSearch(q); else runVideoSearch('');
    });
    $('#videoBody').addEventListener('click', (e) => {
      const back = e.target.closest('[data-video-back]');
      if (back) { videoState.playing = null; renderVideoSheet(); return; }
      const open = e.target.closest('[data-video-open]');
      if (open) { NF.call('openUrl', { url: open.dataset.videoOpen }).catch(() => toast('无法打开浏览器')); return; }
      const retry = e.target.closest('[data-video-retry]');
      if (retry) { runVideoSearch(videoState.q); return; }
      const card = e.target.closest('.video-card[data-bvid]');
      if (card) { videoState.playing = card.dataset.bvid; renderVideoSheet(); vibrate(7); }
    });

    // 对话框
    $('#dialogOk').addEventListener('click', submitDialog);
    $('#dialogCancel').addEventListener('click', () => closeDialog(false));
    $('#dialog').addEventListener('click', (e) => { if (e.target === $('#dialog')) closeDialog(false); });
    $('#dialogInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); submitDialog(); }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (dialogState) closeDialog(false);
        else if (openSheetId) hideSheet();
        else if ($('#nowPlaying').classList.contains('open')) closeNowPlaying();
      }
    });

    // 可见性
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { saveState(); }
      else {
        syncPlayerState();
        const q = accountsState.qrLogin;
        if (q && q.key && openSheetId === 'sheetAccounts' && (q.status === 'waiting' || q.status === 'scanned')) {
          stopNeteaseQrTimer();
          pollNeteaseQr(accountsState.qrSeq);
        }
      }
    });
    window.addEventListener('pagehide', saveState);
    window.addEventListener('beforeunload', saveState);
  }

  /* ============================ 返回键处理 ============================ */
  window.__handleBack = function () {
    if (dialogState) { closeDialog(false); return true; }
    const pop = $('#volumePop');
    if (pop && pop.classList.contains('show')) { toggleVolumePop(false); return true; }
    if (openSheetId) { hideSheet(); return true; }
    const np = $('#nowPlaying');
    if (np && np.classList.contains('open')) { closeNowPlaying(); return true; }
    if (currentView === 'search') {
      const si = $('#searchInput');
      if (si && si.value) {
        si.value = ''; syncSearchInput();
        searchSeq++; searchState.q = ''; searchState.list = []; searchState.albums = [];
        renderSearchIdle();
        return true;
      }
      switchView('home');
      return true;
    }
    if (currentView !== 'home') { switchView('home'); return true; }
    return false;
  };

  /* ============================ 初始化 ============================ */
  let pollTimer = null;
  let layoutSyncTimer = 0;
  function syncLayoutMode() {
    const landscape = isLandscapeLayout();
    document.documentElement.dataset.layout = landscape ? 'landscape' : 'portrait';
    const pop = $('#volumePop');
    if (pop) toggleVolumePop(false);
    const dev = NF.sync('device') || {};
    applyDeviceInfo(dev);
    updateRailBack();
  }
  function queueLayoutSync() {
    clearTimeout(layoutSyncTimer);
    layoutSyncTimer = setTimeout(syncLayoutMode, 90);
  }
  function startPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(() => {
      if (document.hidden) return;
      syncPlayerState();
    }, 450);
    setInterval(() => {
      if (player.status !== 'playing' || document.hidden) return;
      addListeningTime(5000);
      statsTurn++;
      if (currentView === 'mine') updateStatsUI();
      if (openSheetId === 'sheetStats') renderStatsSheet();
      if (statsTurn % 3 === 0) saveState();
    }, 5000);
    // 设备监听：插拔耳机 / 连接蓝牙 / USB 声卡后自动刷新显示
    setInterval(() => {
      if (document.hidden) return;
      refreshAudioRoute();
    }, 2500);
  }

  function init() {
    fairyPlatform.syncToAppStore();
  NF.init();
    hydrateIcons();
    loadState();
    refreshSystemPalette();
    loadLocalMatchCache();
    initInputDetection();
    const dev = NF.sync('device') || {};
    if (dev && typeof dev.night === 'boolean') deviceNight = dev.night;
    applyDeviceInfo(dev);
    buildSpectrum();
    bindEvents();
    syncLayoutMode();
    restorePlaybackSession();
    if (LANDSCAPE_MQ) {
      if (LANDSCAPE_MQ.addEventListener) LANDSCAPE_MQ.addEventListener('change', syncLayoutMode);
      else if (LANDSCAPE_MQ.addListener) LANDSCAPE_MQ.addListener(syncLayoutMode);
    }
    window.addEventListener('resize', queueLayoutSync);
    window.addEventListener('orientationchange', () => { syncLayoutMode(); setTimeout(syncLayoutMode, 180); });
    if (screen.orientation && screen.orientation.addEventListener) {
      screen.orientation.addEventListener('change', () => { syncLayoutMode(); setTimeout(syncLayoutMode, 180); });
    }
    updateNowPlayingTrack(currentTrack());
    updatePlayerUI();
    if (player.restored && currentTrack()) loadLyrics(currentTrack());
    try { setVolumeControls((NF.sync('volume') || { percent: 80 }).percent); } catch (e) { /* ignore */ }
    updateHomeHead();
    applyTheme();
    renderMine();
    refreshDownloads(false);
    renderSearchIdle();
    renderRecent();
    syncSettingsUI();
    refreshAudioRoute(true);
    {
      const ps0 = NF.sync('playerState');
      if (ps0 && ('sleepAt' in ps0 || 'sleepEnd' in ps0)) applySleepState(ps0);
    }
    refreshFxState().then(() => { if (openSheetId === 'sheetFx' && !fxDragging) renderFxSheetBody(); });
    switchView('home');
    loadHome();
    startPolling();
    syncPlayerState();
    loadAccounts();
    setTimeout(() => {
      if (!localAutoTried && localScanned === false) {
        localAutoTried = true;
        const h = NF.sync('hasAudioPermission');
        if (h && h.granted) scanLocal({ silent: true });
      }
    }, 700);
    if (mq) {
      const onMq = () => { if (state.settings.mode === 'auto') { applyTheme(); } };
      if (mq.addEventListener) mq.addEventListener('change', onMq);
      else if (mq.addListener) mq.addListener(onMq);
    }
    setInterval(updateHomeHead, 60000);
  }

  window.__app = {
    state, player, homeData, searchState, searchCache, lyricsState, NF, albumState, albumCache, fxState, sleepState, together, downloads, videoState,
    playQueueAt, togglePlay, nextAction, prevAction, cycleMode, seekTo, resumeRestoredSession, restorePlaybackSession,
    openNowPlaying, closeNowPlaying, setNpPage, switchView, runSearch, setSearchPlatform,
    scanLocal, openListSheet, openSettings, renderMine, applyTheme,
    toggleLike, loadHome, toggleFavCurrent, toggleVolumePop, openPickSheet, openDialog, hideSheet, stopAndClear,
    setSearchType, setAlbumSort, openAlbum, fetchAlbumDetail, openFxSheet, openSleepSheet, openMoreSheet,
    refreshAudioRoute, renderAudioRoute,
    openStatsSheet, renderStatsSheet, openVideoSheet, runVideoSearch, resolveTrackUrl, addListeningTime,
    qualityFor, qualityIdFor, matchLocalTrack, rematchLocalTrack, scoreLocalMatch, localMatchCache, loadLyrics,
    setSleepOption, refreshFxState, renderFxSheetBody, showTrackInfo,
    updateActiveLyric, queueAddTrack, queueRemoveUid, openTrackActions, renderTrackActions, filterSortLocalTracks, requestWidgetPin,
    openTogetherSheet, joinTogether, leaveTogether, applyTogetherState, ensureTogetherIce,
    togetherHostCreate, togetherHostOnConn, togetherHostCommand, togetherHostSnapshot, togetherHostRemoveGuest,
    togetherHostBroadcastNow, togetherHostMqttOnMessage, togetherHostSetSetting, togetherConnShim, togetherStartHostBroadcast,
    refreshDownloads, openDownloadSheet, downloadTrack, playDownloaded, cancelDownload, retryDownload,
    syncPlayerState, updatePlayerUI, isTabletLayout, isLandscapeLayout, syncLayoutMode, applyDeviceInfo, loadAccounts, openAccountSheet, bindPlatform, unbindPlatform,
    submitAccountManual, loadAccountPlaylists, openAccountManual, setInputMode,
    refreshAll() { renderMine(); renderSearchSubtitles && renderSearchSubtitles(); renderSearchHints(); applyTheme(); updatePlayerUI(); refreshDownloads(false); updateAccountEntryUI(); },
    shareTrack, shareTextForTrack, shareLinkForTrack,
    applyHomeSections, renderHomeLayoutSheet, setPlaybackSpeed, updateMineQuick, renderMoreSheet
  };
  Object.defineProperty(window.__app, 'deviceState', { get() { return deviceState; } });
  Object.defineProperty(window.__app, 'inputMode', { get() { return inputMode; } });
  Object.defineProperty(window.__app, 'accountsState', { get() { return accountsState; } });
  Object.defineProperty(window.__app, 'localTracks', { get() { return localTracks; } });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
