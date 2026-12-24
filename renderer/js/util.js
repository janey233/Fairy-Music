/* 通用工具：平台元数据、时间/大小格式化、转义、封面代理地址、占位图 */
(function () {
  'use strict';

  const PLATFORMS = {
    all: { name: '聚合搜索', short: '全部', color: '#fa2d48', referer: '' },
    netease: { name: '网易云音乐', short: '网易云', color: '#e5423e', referer: 'https://music.163.com/' },
    qq: { name: 'QQ音乐', short: 'QQ音乐', color: '#1fb56f', referer: 'https://y.qq.com/' },
    kugou: { name: '酷狗音乐', short: '酷狗', color: '#2f8fff', referer: 'https://www.kugou.com/' },
    bilibili: { name: '哔哩哔哩', short: 'B站', color: '#fb7299', referer: 'https://www.bilibili.com/' },
    /* v5.40：新增四个平台 */
    qishui: { name: '汽水音乐', short: '汽水', color: '#1fc36b', referer: 'https://www.qishui.com/' },
    youtube: { name: 'YouTube Music', short: 'YouTube', color: '#ff0033', referer: 'https://music.youtube.com/' },
    spotify: { name: 'Spotify', short: 'Spotify', color: '#1ed760', referer: 'https://open.spotify.com/' },
    apple: { name: 'Apple Music', short: 'Apple', color: '#fa2d48', referer: 'https://music.apple.com/' },
    local: { name: '本地音乐', short: '本地', color: '#8e8e93', referer: '' },
  };

  const PLACEHOLDER =
    'data:image/svg+xml;charset=utf-8,' +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">' +
        '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#63636c"/><stop offset="1" stop-color="#2e2e33"/></linearGradient></defs>' +
        '<rect width="200" height="200" fill="url(#g)"/>' +
        '<g fill="none" stroke="#ffffff" stroke-opacity=".62" stroke-width="9" stroke-linecap="round" stroke-linejoin="round">' +
        '<path d="M84 128V62l50-10v56"/></g>' +
        '<circle cx="71" cy="128" r="13" fill="#ffffff" fill-opacity=".62"/>' +
        '<circle cx="121" cy="109" r="13" fill="#ffffff" fill-opacity=".62"/>' +
        '</svg>'
    );

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtTime(sec) {
    sec = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return h > 0
      ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
      : `${m}:${String(s).padStart(2, '0')}`;
  }

  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return `${n} B`;
    const units = ['KB', 'MB', 'GB'];
    let v = n / 1024;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024;
      i++;
    }
    return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
  }

  function fmtSpeed(bps) {
    if (!bps) return '';
    return `${fmtBytes(bps)}/s`;
  }

  function debounce(fn, wait) {
    let timer = null;
    const wrapped = function (...args) {
      clearTimeout(timer);
      timer = setTimeout(() => fn.apply(this, args), wait);
    };
    wrapped.cancel = () => clearTimeout(timer);
    return wrapped;
  }

  /**
   * 分平台音质档位（低 → 高），与主进程 main/quality.js 保持一致；
   * 启动后会被 bootstrap 返回的 qualityTiers 覆盖。
   */
  const QUALITY_META = {
    netease: [
      { id: 'standard', name: '标准', sub: '128kbps MP3 / AAC', badge: '', kind: 'mp3' },
      { id: 'higher', name: '较高', sub: '192kbps MP3', badge: '', kind: 'mp3' },
      { id: 'exhigh', name: '极高', sub: '320kbps MP3', badge: '', kind: 'mp3' },
      { id: 'lossless', name: '无损', sub: 'FLAC 16bit / 44.1kHz', badge: 'VIP', kind: 'lossless' },
      { id: 'hires', name: 'Hi-Res', sub: '24bit / 48–96kHz', badge: 'VIP', kind: 'hires' },
      { id: 'jyeffect', name: '高清臻音', sub: '臻音增强 · 空间感', badge: 'VIP', kind: 'hires' },
      { id: 'sky', name: '沉浸声', sub: '沉浸环绕声', badge: 'SVIP', kind: 'master' },
      { id: 'jymaster', name: '超清母带', sub: '24bit / 192kHz', badge: 'SVIP', kind: 'master' },
    ],
    qq: [
      { id: 'standard', name: '标准', sub: 'M4A 128kbps AAC', badge: '', kind: 'mp3' },
      { id: 'higher', name: '较高', sub: 'OGG 192kbps', badge: '', kind: 'mp3' },
      { id: 'high', name: '极高', sub: 'MP3 320kbps', badge: '', kind: 'mp3' },
      { id: 'lossless', name: '无损', sub: 'FLAC 16bit / 44.1kHz', badge: 'VIP', kind: 'lossless' },
      { id: 'hires', name: 'Hi-Res', sub: '24bit / 48–96kHz FLAC', badge: 'SVIP', kind: 'hires' },
    ],
    kugou: [
      { id: 'standard', name: '标准', sub: '128kbps MP3', badge: '', kind: 'mp3' },
      { id: 'high', name: '高品', sub: '320kbps MP3', badge: '', kind: 'mp3' },
      { id: 'lossless', name: '无损', sub: 'FLAC 16bit / 44.1kHz', badge: 'VIP', kind: 'lossless' },
    ],
    bilibili: [
      { id: 'b64', name: '流畅', sub: '64kbps AAC', badge: '', kind: 'mp3' },
      { id: 'b132', name: '标准', sub: '132kbps AAC', badge: '', kind: 'mp3' },
      { id: 'b192', name: '高品', sub: '192kbps AAC', badge: '', kind: 'mp3' },
      { id: 'dolby', name: '杜比全景声', sub: 'E-AC-3 多声道', badge: '大会员', kind: 'hires' },
      { id: 'hires', name: 'Hi-Res 无损', sub: 'FLAC 24bit', badge: '大会员', kind: 'master' },
    ],
    /* v5.40：汽水音乐 / YouTube Music / Spotify（试听） / Apple Music（试听） */
    qishui: [
      { id: 'standard', name: '标准', sub: 'AAC 64kbps', badge: '', kind: 'mp3' },
      { id: 'higher', name: '较高', sub: 'AAC 128kbps', badge: '', kind: 'mp3' },
      { id: 'exhigh', name: '极高', sub: 'AAC 256kbps', badge: '', kind: 'mp3' },
      { id: 'lossless', name: '无损', sub: 'FLAC 16bit / 44.1kHz', badge: 'VIP', kind: 'lossless' },
      { id: 'hires', name: 'Hi-Res', sub: '24bit 高解析', badge: 'SVIP', kind: 'master' },
    ],
    youtube: [
      { id: 'standard', name: '标准', sub: 'AAC / Opus 128kbps', badge: '', kind: 'mp3' },
      { id: 'higher', name: '较高', sub: 'AAC / Opus 256kbps', badge: '', kind: 'mp3' },
    ],
    spotify: [{ id: 'preview', name: '试听', sub: '30 秒 MP3 预览', badge: '', kind: 'mp3' }],
    apple: [{ id: 'preview', name: '试听', sub: '30 秒 AAC 预览', badge: '', kind: 'mp3' }],
  };
  const QUALITY_PLATFORM_IDS = ['netease', 'qq', 'kugou', 'bilibili', 'qishui', 'youtube', 'spotify', 'apple'];
  const AUTO_TIER = { id: 'auto', name: '自动', sub: '最高可用', badge: '', kind: 'auto' };

  function qualityTiers(platform) {
    return QUALITY_META[platform] || QUALITY_META.netease;
  }
  function qualityTier(platform, id) {
    if (id === 'auto') return AUTO_TIER;
    return qualityTiers(platform).find((q) => q.id === id) || qualityTiers(platform)[0];
  }

  function hashHue(key) {
    let h = 0;
    for (const c of String(key || '')) h = (h * 31 + c.charCodeAt(0)) % 360;
    return h;
  }

  function gradientFor(key) {
    const h = hashHue(key);
    return `linear-gradient(145deg, hsl(${h} 42% 38%), hsl(${(h + 55) % 360} 38% 18%))`;
  }

  const Util = {
    PLATFORMS,
    PLACEHOLDER,
    QUALITY_META,
    QUALITY_PLATFORM_IDS,
    AUTO_TIER,
    base: '',
    esc,
    fmtTime,
    fmtBytes,
    fmtSpeed,
    debounce,
    gradientFor,
    qualityTiers,
    qualityTier,
    /** 用主进程返回的档位表覆盖内置表 */
    setQualityMeta(meta) {
      if (meta && typeof meta === 'object') {
        for (const p of QUALITY_PLATFORM_IDS) if (Array.isArray(meta[p])) QUALITY_META[p] = meta[p];
      }
    },
    qualityName(platform, id) {
      if (id === undefined) return qualityTier('netease', platform).name;
      return qualityTier(platform, id).name;
    },
    qualityKind(platform, id) {
      return qualityTier(platform, id).kind || 'mp3';
    },
    /** 该平台是否允许该档位（或 auto） */
    isValidQuality(platform, id) {
      return id === 'auto' || qualityTiers(platform).some((q) => q.id === id);
    },
    /** 代理任意图片（头像 / 歌单封面），带平台 Referer；可选 size（16–511px）请求服务端缩放缩略图，不传保持原图地址逐字节不变 */
    imgProxy(url, platform, size) {
      if (!url) return '';
      if (!/^https?:\/\//i.test(url)) return url;
      if (!Util.base) return url;
      const ref = PLATFORMS[platform]?.referer || '';
      const s = Number(size);
      const thumb = Number.isFinite(s) && s >= 16 && s < 512 ? `&s=${Math.round(s)}` : '';
      return `${Util.base}/img?u=${encodeURIComponent(url)}${ref ? '&r=' + encodeURIComponent(ref) : ''}${thumb}`;
    },
    platformName(id) {
      return PLATFORMS[id]?.name || id;
    },
    platformShort(id) {
      return PLATFORMS[id]?.short || id;
    },
    platformColor(id) {
      return PLATFORMS[id]?.color || '#888';
    },
    /** 将歌曲封面转换为本地代理地址（带平台 Referer，避免防盗链）；可选 size 请求缩略图，不传返回原图 */
    coverSrc(song, size) {
      if (!song) return '';
      const s = Number(size);
      const q = Number.isFinite(s) && s >= 16 && s < 512 ? Math.round(s) : 0;
      if (song.coverFile && Util.base) return `${Util.base}/cover/${encodeURIComponent(song.coverFile)}${q ? `?s=${q}` : ''}`;
      if (song.cover && Util.base) {
        const ref = PLATFORMS[song.platform]?.referer || '';
        return `${Util.base}/img?u=${encodeURIComponent(song.cover)}${ref ? '&r=' + encodeURIComponent(ref) : ''}${q ? `&s=${q}` : ''}`;
      }
      return PLACEHOLDER;
    },
    sleep(ms) {
      return new Promise((r) => setTimeout(r, ms));
    },
  };

  window.Util = Util;
})();