'use strict';

const { DEFAULT_UA, json } = require('./http');
const { ProviderError, normalizeCover } = require('./util');
const { weapi, eapi } = require('./netease-crypto');
const { PLATFORMS, effectiveTier, ladder } = require('../quality');

const meta = { id: 'netease', name: '网易云音乐', color: '#e5423e' };

const HEADERS = { Referer: 'https://music.163.com/' };

function mapSong(s) {
  const cover = normalizeCover(s.al?.picUrl || '', '?param=400y400');
  const artists = s.ar || s.artists || [];
  const album = s.al || s.album || {};
  return {
    uid: `netease:${s.id}`,
    platform: 'netease',
    id: String(s.id),
    title: s.name || '未知歌曲',
    artist: artists.map((a) => a.name).join(' / ') || '未知歌手',
    album: album.name || '',
    cover,
    duration: Math.round((s.dt || s.duration || 0) / (s.dt ? 1000 : 1)) || 0,
    vip: s.fee === 1 || s.fee === 4,
    publishTime: Number(album.publishTime) || 0,
    playCount: Number(s.playCount) || 0,
    extra: {},
    url: `https://music.163.com/#/song?id=${s.id}`,
  };
}

async function search(keyword, { limit = 100, page = 1 } = {}) {
  const size = Math.max(1, Math.min(100, Number(limit) || 100));
  const body = new URLSearchParams({
    s: keyword,
    type: '1',
    limit: String(size),
    offset: String((Math.max(1, Number(page) || 1) - 1) * size),
    total: 'true',
  }).toString();
  const data = await json('https://music.163.com/api/cloudsearch/pc', {
    method: 'POST',
    headers: { ...HEADERS, 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const songs = data?.result?.songs || [];
  return songs.map(mapSong);
}

/* ---------------- 音质 ---------------- */
/** 本平台档位 id 与网易云 v1 接口 level 同名：standard / higher / exhigh / lossless / hires / jyeffect / sky / jymaster */
const LEVEL_FOR_TIER = {
  standard: 'standard',
  higher: 'higher',
  exhigh: 'exhigh',
  lossless: 'lossless',
  hires: 'hires',
  jyeffect: 'jyeffect',
  sky: 'sky',
  jymaster: 'jymaster',
};
/** 网易云实际返回的 level → 本平台档位 */
const TIER_FOR_LEVEL = {
  standard: 'standard',
  higher: 'higher',
  exhigh: 'exhigh',
  lossless: 'lossless',
  hires: 'hires',
  jyeffect: 'jyeffect',
  sky: 'sky',
  jymaster: 'jymaster',
  dolby: 'sky',
  jyeffect_hi: 'jyeffect',
};

const ALL_TIERS = PLATFORMS.netease.map((t) => t.id);
const CLIENT_APPVER = '8.9.70';

/**
 * 网易云 v1 取流接口只有带上 PC 客户端标识（os=pc; appver）才会按真实档位返回
 * Hi-Res / 高清臻音 / 超清母带；不带时所有无损以上音源都会被标成 lossless。
 * 这里只在请求时临时拼接，不改写账号里保存的 Cookie。
 */
function withClientCookie(cookie) {
  const raw = String(cookie || '').trim().replace(/;+\s*$/, '');
  if (!raw) return '';
  let out = raw;
  if (!/(?:^|;\s*)os=/i.test(out)) out += '; os=pc';
  if (!/(?:^|;\s*)appver=/i.test(out)) out += `; appver=${CLIENT_APPVER}`;
  return out;
}

function fmtKhz(sr) {
  const k = Number(sr) / 1000;
  if (!k) return '';
  return `${Number.isInteger(k) ? k : k.toFixed(1)}kHz`;
}

function pickSkyType(d) {
  const list = Array.isArray(d.sks) ? d.sks.filter((x) => x && x.it) : [];
  if (list.length) {
    const best = list.slice().sort((a, b) => (Number(b.br) || 0) - (Number(a.br) || 0))[0];
    if (best && best.it) return best.it;
  }
  return (d.sk && d.sk.it) || 'c51';
}

/**
 * 歌曲音质详情：比 privileges.maxBrLevel 更全，能列出高清臻音(je)、沉浸环绕声(sk / sks)、超清母带(jm) 与采样率
 * 缓存 10 分钟（按歌曲 id）
 */
const detailCache = new Map();
async function fetchQualityDetail(song, cookie) {
  const key = String(song.id);
  const hit = detailCache.get(key);
  if (hit && Date.now() - hit.ts < 10 * 60 * 1000) return hit.data;
  let data = null;
  try {
    const j = await weapi('/song/music/detail/get', { songId: Number(song.id) }, withClientCookie(cookie));
    const d = (j && (j.data || j)) || null;
    if (d && (d.sq || d.hr || d.je || d.jm || d.sk || d.h || d.m || d.l)) {
      const tiers = [];
      if (d.l) tiers.push('standard');
      if (d.m) tiers.push('higher');
      if (d.h) tiers.push('exhigh');
      if (d.sq) tiers.push('lossless');
      if (d.hr) tiers.push('hires');
      if (d.je) tiers.push('jyeffect');
      if (d.sk) tiers.push('sky');
      if (d.jm) tiers.push('jymaster');
      const src = { lossless: d.sq, hires: d.hr, jyeffect: d.je, sky: d.sk, jymaster: d.jm };
      const sr = {};
      for (const t of Object.keys(src)) {
        if (src[t] && src[t].sr) sr[t] = Number(src[t].sr) || 0;
      }
      data = { tiers, skyIt: pickSkyType(d), sr };
    }
  } catch { /* 详情接口异常时回退到 privileges */ }
  detailCache.set(key, { ts: Date.now(), data });
  return data;
}

/**
 * 判断这首歌在当前账号权益下可切换的档位（缓存 10 分钟）
 * opts.vip / opts.svip 来自账号中心解析出的会员等级：普通/未登录最高极高，黑胶 VIP 最高高清臻音，黑胶 SVIP 可到沉浸声 / 超清母带
 */
const privCache = new Map();
async function detectAvailable(song, cookie = '', opts = {}) {
  const ent = opts.svip ? 'svip' : opts.vip ? 'vip' : 'free';
  const key = `${song.id}:${ent}`;
  const hit = privCache.get(key);
  if (hit && Date.now() - hit.ts < 10 * 60 * 1000) return hit;
  const ceiling = ent === 'svip' ? 'jymaster' : ent === 'vip' ? 'jyeffect' : 'exhigh';
  const maxIdx = ALL_TIERS.indexOf(ceiling);
  let available = ALL_TIERS.slice();
  let topTier = null;
  const detail = await fetchQualityDetail(song, cookie);
  if (detail && detail.tiers.length) {
    const have = new Set(detail.tiers);
    available = ALL_TIERS.filter((t, i) => have.has(t) && i <= maxIdx);
    if (!available.length) available = ['standard'];
    topTier = available[available.length - 1];
  } else {
    try {
      // 兜底：v3 详情接口的 privileges.maxBrLevel
      const j = await json(
        `https://music.163.com/api/v3/song/detail?c=${encodeURIComponent(JSON.stringify([{ id: Number(song.id) }]))}`,
        { headers: { ...HEADERS, ...(cookie ? { Cookie: withClientCookie(cookie) } : {}) } }
      );
      const priv = (Array.isArray(j?.privileges) && j.privileges[0]) || j?.songs?.[0]?.privilege;
      if (priv) {
        const lv = String(priv.maxBrLevel || priv.playMaxBrLevel || '').toLowerCase();
        const mapped = TIER_FOR_LEVEL[lv] || lv;
        if (mapped === 'none') {
          available = ['standard'];
        } else if (ALL_TIERS.includes(mapped)) {
          available = ALL_TIERS.slice(0, Math.min(ALL_TIERS.indexOf(mapped), maxIdx) + 1);
        }
        topTier = available[available.length - 1];
      }
    } catch { /* 读取失败时按全部档位请求，由接口自行降级 */ }
  }
  const data = { available, topTier, ts: Date.now() };
  privCache.set(key, data);
  return data;
}

function inferTier(d) {
  const lv = TIER_FOR_LEVEL[String(d.level || '').toLowerCase()];
  const type = String(d.type || '').toLowerCase();
  const br = Number(d.br) || 0;
  // 没有 PC 客户端标识时，24bit 高解析 FLAC 会被网易云标成 lossless，按码率修正
  if (lv === 'lossless' && type === 'flac' && br >= 1600000) return 'hires';
  if (lv) return lv;
  if (type === 'flac' || type === 'ape' || type === 'alac') return br >= 2000000 ? 'hires' : 'lossless';
  if (br >= 300000) return 'exhigh';
  if (br >= 190000) return 'higher';
  return 'standard';
}

function qualityShort(tier, d) {
  const type = String(d.type || 'mp3').toLowerCase();
  const br = Number(d.br) || 0;
  if (tier === 'jymaster') return '超清母带';
  if (tier === 'sky') return '沉浸声';
  if (tier === 'jyeffect') return '高清臻音';
  if (tier === 'hires') return 'Hi-Res';
  if (tier === 'lossless') return '无损 FLAC';
  if (tier === 'exhigh') return '320kbps';
  if (tier === 'higher') return '192kbps';
  if (br) return `${Math.round(br / 1000)}kbps`;
  return type === 'mp3' ? '128kbps' : '标准';
}

async function resolveV1(song, { quality, cookie, immerseType, sr }) {
  const level = LEVEL_FOR_TIER[quality] || 'exhigh';
  const data = { ids: `[${song.id}]`, level, encodeType: 'flac' };
  if (quality === 'sky') data.immerseType = immerseType || 'c51';
  const j = await weapi('/song/enhance/player/url/v1', data, withClientCookie(cookie));
  const d = j?.data?.[0];
  if (d && d.url) {
    const tier = inferTier(d);
    const label = qualityShort(tier, d);
    const rate = sr && sr[tier] ? ` ${fmtKhz(sr[tier])}` : '';
    return {
      url: d.url,
      ext: (d.type || 'mp3').toLowerCase(),
      qualityTier: tier,
      quality: label,
      qualityDetail: `${label} · ${(d.type || 'mp3').toUpperCase()}${rate}${d.br ? ' ' + Math.round(d.br / 1000) + 'kbps' : ''}`,
      br: d.br || 0,
      requestedTier: quality,
      fallback: tier !== quality,
      trial: !!d.freeTrialInfo,
      headers: { Referer: 'https://music.163.com/' },
    };
  }
  const err = new Error('no url');
  err.neCode = d ? d.code : j?.code;
  err.fee = d ? d.fee : undefined;
  throw err;
}

async function resolveLegacy(song, quality, cookie = '') {
  const br = quality === 'standard' ? 128000 : 320000;
  try {
    const data = await json(
      `https://music.163.com/api/song/enhance/player/url?ids=[${encodeURIComponent(song.id)}]&br=${br}`,
      { headers: { ...HEADERS, ...(cookie ? { Cookie: withClientCookie(cookie) } : {}) } }
    );
    const d = data?.data?.[0];
    if (d && d.url) {
      const tier = inferTier(d);
      return {
        url: d.url,
        ext: (d.type || 'mp3').toLowerCase(),
        qualityTier: tier,
        quality: qualityShort(tier, d),
        br: d.br || 0,
        requestedTier: quality,
        fallback: tier !== quality,
        headers: { Referer: 'https://music.163.com/' },
      };
    }
  } catch {
    /* 继续尝试外链 */
  }
  return null;
}

async function resolveOuter(song) {
  try {
    const res = await fetch(`https://music.163.com/song/media/outer/url?id=${encodeURIComponent(song.id)}.mp3`, {
      redirect: 'manual',
      headers: { 'User-Agent': DEFAULT_UA, Referer: 'https://music.163.com/' },
      signal: AbortSignal.timeout(12000),
    });
    const loc = res.headers.get('location') || '';
    if (loc && /music\.126\.net/.test(loc)) {
      return {
        url: loc,
        ext: 'mp3',
        qualityTier: 'standard',
        quality: '128kbps',
        br: 128000,
        requestedTier: 'standard',
        fallback: true,
        headers: { Referer: 'https://music.163.com/' },
      };
    }
  } catch {
    /* ignore */
  }
  return null;
}

function attach(r, det, requested, eff) {
  const target = requested === 'auto' ? eff : requested;
  return {
    ...r,
    requestedTier: target,
    fallback: r.qualityTier !== target,
    available: det.available,
    topTier: det.topTier || r.qualityTier || eff,
  };
}

async function resolveUrl(song, opts = {}) {
  const requested = opts.quality && opts.quality !== 'auto' ? opts.quality : 'auto';
  const cookie = opts.cookie || '';
  const det = await detectAvailable(song, cookie, opts);
  const eff = effectiveTier('netease', requested, det.available);
  const detail = await fetchQualityDetail(song, cookie);
  // 从目标档位开始逐级向下尝试（账号权益 / 曲目实际支持可能和标注不完全一致）
  const effIdx = det.available.indexOf(eff);
  const cands = det.available.slice(0, effIdx >= 0 ? effIdx + 1 : det.available.length).reverse();
  let lastErr = null;
  for (const tier of cands) {
    try {
      const r = await resolveV1(song, {
        quality: tier,
        cookie,
        immerseType: tier === 'sky' ? (detail && detail.skyIt) || 'c51' : '',
        sr: detail && detail.sr,
      });
      return attach(r, det, requested, eff);
    } catch (err) {
      lastErr = err;
      // -110：该档位不可取，继续向下尝试；其它异常（网络等）直接走旧接口兜底
      if (!err || err.neCode !== -110) break;
    }
  }
  const err = lastErr;
  // VIP / 版权受限：未登录或非会员拿不到地址
  if (err && err.neCode === -110) {
    // 少数老歌 v1 不返回地址但旧接口/外链可用，先兜底尝试
    const legacy = await resolveLegacy(song, eff, cookie);
    if (legacy) return attach(legacy, det, requested, eff);
    const outer = await resolveOuter(song);
    if (outer) return attach(outer, det, requested, eff);
    if (song.vip && !cookie) {
      throw new ProviderError('VIP', '网易云音乐 VIP / 版权歌曲：登录网易云账号（账号需有会员）后即可在软件内播放');
    }
    if (song.vip && cookie) {
      throw new ProviderError('VIP', '网易云音乐：当前登录账号没有该歌曲的 VIP 播放权限');
    }
    throw new ProviderError('VIP', '网易云音乐因版权限制无法播放这首歌曲');
  }
  // 网络 / 加密异常时退回旧接口
  const legacy = await resolveLegacy(song, eff, cookie);
  if (legacy) return attach(legacy, det, requested, eff);
  const outer = await resolveOuter(song);
  if (outer) return attach(outer, det, requested, eff);
  throw new ProviderError('FAIL', '网易云音乐暂时无法播放这首歌曲，请稍后重试');
}

async function lyric(song) {
  const data = await json(
    `https://music.163.com/api/song/lyric?id=${encodeURIComponent(song.id)}&lv=1&kv=1&tv=-1`,
    { headers: HEADERS }
  );
  return { lrc: data?.lrc?.lyric || '', tlyric: data?.tlyric?.lyric || '' };
}

/* ---------------- 每日推荐 / 心动电波（智能播放） ---------------- */
/** 每日推荐歌曲：需要登录 Cookie，返回 30 首左右并附带网易云给出的推荐理由 */
async function dailyRecommend(cookie) {
  const j = await weapi('/v3/discovery/recommend/songs', { limit: 30, offset: 0, total: true }, cookie || '');
  if (!j || (j.code && j.code !== 200)) {
    throw new ProviderError('FAIL', (j && (j.message || j.msg)) || '读取网易云每日推荐失败，请重新关联账号');
  }
  const raw = (j.data && j.data.dailySongs) || [];
  const reasons = new Map(((j.data && j.data.recommendReasons) || []).map((r) => [String(r.songId), r.reason]));
  const songs = raw.map((s) => {
    const m = mapSong(s);
    const reason = reasons.get(String(m.id));
    if (reason) m.extra = { ...m.extra, reason };
    return m;
  });
  return { songs };
}

/** v5.33：推荐歌单（登录后个性化）：「私人雷达」+ 每日推荐歌单列表 */
async function recommendPlaylists(cookie) {
  const j = await weapi('/v1/discovery/recommend/resource', {}, cookie || '');
  if (!j || (j.code && j.code !== 200)) {
    throw new ProviderError('FAIL', (j && (j.message || j.msg)) || '读取网易云推荐歌单失败，请重新关联账号');
  }
  const arr = (j.recommend || [])
    .map((p) => mapPlaylist(p, true))
    .filter((p) => p && p.id && p.id !== 'undefined');
  return { playlists: arr };
}

/**
 * 心动电波（心动模式 / 智能播放）：以一首歌 + 红心歌单为电波源，返回个性化推荐流
 * @param {string} cookie 网易云登录 Cookie
 * @param {{ seedId: string, playlistId: string, count?: number }} opts
 */
async function intelligence(cookie, { seedId, playlistId, count = 100 } = {}) {
  const j = await eapi(
    '/playmode/intelligence/list',
    {
      songId: Number(seedId),
      type: 'fromPlayOne',
      playlistId: String(playlistId),
      startMusicId: Number(seedId),
      count,
    },
    cookie || ''
  );
  if (!j || (j.code && j.code !== 200)) {
    throw new ProviderError('FAIL', (j && (j.message || j.msg)) || '心动电波暂时无法生成，请稍后再试');
  }
  const arr = Array.isArray(j.data) ? j.data : (j.data && (j.data.data || j.data.list)) || [];
  const seen = new Set();
  const songs = [];
  for (const it of arr) {
    const si = it && (it.songInfo || it.song);
    if (!si || !si.id) continue;
    const key = String(si.id);
    if (seen.has(key)) continue;
    seen.add(key);
    const m = mapSong(si);
    m.extra = { ...m.extra, radio: true, fresh: !!it.recommended };
    songs.push(m);
  }
  return { songs };
}

/* ---------------- v5.21：歌单 / 专辑搜索与公开详情 ---------------- */
function mapAlbum(a) {
  const artists = a.artists || (a.artist ? [a.artist] : []);
  return {
    platform: 'netease',
    id: String(a.id),
    name: a.name || '未知专辑',
    cover: normalizeCover(a.picUrl || a.blurPicUrl || '', '?param=400y400'),
    artist: artists.map((x) => x.name).filter(Boolean).join(' / ') || '未知歌手',
    songCount: Number(a.size || a.songCount || 0) || 0,
    publishTime: a.publishTime || 0,
  };
}

function mapPlaylist(p, keepDesc = false) {
  const out = {
    platform: 'netease',
    id: String(p.id),
    name: p.name || '未命名歌单',
    cover: normalizeCover(p.coverImgUrl || p.picUrl || '', '?param=400y400'),
    creator: (p.creator && (p.creator.nickname || p.creator.userId)) || p.nickname || '',
    songCount: Number(p.trackCount || 0) || 0,
    playCount: Number(p.playCount || 0) || 0,
    description: keepDesc ? p.description || '' : '',
  };
  return out;
}

/* ---------------- v5.32：歌手搜索与歌手热门歌曲 ---------------- */
function mapArtist(a) {
  return {
    platform: 'netease',
    id: String(a.id),
    name: a.name || '未知歌手',
    cover: normalizeCover(a.picUrl || a.img1v1Url || '', '?param=400y400'),
    alias: (a.alias || a.alia || []).join(' / '),
    desc: '',
    songCount: Number(a.musicSize || 0) || 0,
    albumCount: Number(a.albumSize || 0) || 0,
  };
}

async function searchArtists(keyword, { limit = 10, page = 1 } = {}) {
  const size = Math.max(1, Math.min(50, Number(limit) || 10));
  const body = new URLSearchParams({
    s: keyword,
    type: '100',
    limit: String(size),
    offset: String((Math.max(1, Number(page) || 1) - 1) * size),
    total: 'true',
  }).toString();
  const data = await json('https://music.163.com/api/cloudsearch/pc', {
    method: 'POST',
    headers: { ...HEADERS, 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  return (data?.result?.artists || []).map(mapArtist);
}

async function artistSongs(id, metaIn = {}, opts = {}) {
  const aid = String(id || metaIn.id || '').trim();
  const sort = opts && opts.sort === 'new' ? 'new' : 'hot';
  const info = {
    platform: 'netease',
    id: aid,
    name: metaIn.name || '歌手',
    cover: metaIn.cover || '',
    alias: metaIn.alias || '',
    desc: metaIn.desc || '',
    songCount: Number(metaIn.songCount) || 0,
    albumCount: Number(metaIn.albumCount) || 0,
  };
  const fix = (s) => mapSong({ ...s, dt: s.dt || (Number(s.duration) > 10000 ? Number(s.duration) : 0) });
  // v6.10.26：旧 /api/artists 已返回 404，改走 head/info/get 拿真实简介、头像、别名与作品数
  try {
    const h = await json(`https://music.163.com/api/artist/head/info/get?id=${encodeURIComponent(aid)}`, { headers: HEADERS });
    const a = h && h.data && h.data.artist;
    if (a) {
      info.name = a.name || info.name;
      info.cover = normalizeCover(a.avatar || a.cover || info.cover || '', '?param=400y400');
      const aliases = [...(a.alias || []), ...(a.transNames || [])].filter(Boolean);
      info.alias = aliases.join(' / ') || info.alias;
      info.desc = a.briefDesc || info.desc || '';
      info.songCount = Number(a.musicSize || info.songCount) || info.songCount || 0;
      info.albumCount = Number(a.albumSize || info.albumCount) || info.albumCount || 0;
    }
  } catch { /* 简介接口失败不影响歌曲读取 */ }
  let songs = [];
  // v5.36：「最新」走网易云歌手歌曲时间排序接口；为空时改用热门歌曲并按发行时间倒序
  if (sort === 'new') {
    try {
      const t = await json(`https://music.163.com/api/v1/artist/songs?id=${encodeURIComponent(aid)}&order=time&limit=100&offset=0`, { headers: HEADERS });
      songs = (t && t.songs || []).map(fix);
    } catch { /* ignore */ }
    if (!songs.length) {
      try {
        const t = await json(`https://music.163.com/api/artist/top/song?id=${encodeURIComponent(aid)}`, { headers: HEADERS });
        songs = (t && t.songs || []).map(fix).sort((a, b) => (Number(b.publishTime) || 0) - (Number(a.publishTime) || 0));
      } catch { /* ignore */ }
    }
    return { info, songs };
  }
  try {
    const t = await json(`https://music.163.com/api/artist/top/song?id=${encodeURIComponent(aid)}`, { headers: HEADERS });
    songs = (t && t.songs || []).map(fix);
  } catch { /* 走下面的兜底接口 */ }
  if (!songs.length) {
    try {
      const j = await json(`https://music.163.com/api/artists?id=${encodeURIComponent(aid)}`, { headers: HEADERS });
      const a = j && j.artist;
      if (a) {
        info.name = a.name || info.name;
        info.cover = normalizeCover(a.picUrl || a.img1v1Url || info.cover || '', '?param=400y400');
        info.alias = (a.alias || []).join(' / ') || info.alias;
        info.desc = a.briefDesc || info.desc || '';
      }
      songs = (j && j.hotSongs || []).map(fix);
    } catch { /* ignore */ }
  }
  return { info, songs };
}

/* v5.36：歌曲评论（热门 + 最新，匿名可读；带登录 Cookie 时能拿到更完整的数据） */
function mapNeteaseComment(c) {
  if (!c || !c.content) return null;
  const u = c.user || {};
  const rep = Array.isArray(c.beReplied) && c.beReplied[0];
  return {
    id: String(c.commentId || ''),
    user: u.nickname || '网易云用户',
    avatar: normalizeCover(u.avatarUrl || '', '?param=80y80'),
    content: String(c.content).slice(0, 1200),
    time: Number(c.time) || 0,
    likes: Number(c.likedCount) || 0,
    reply: rep && rep.content ? { user: (rep.user && rep.user.nickname) || '', content: String(rep.content).slice(0, 400) } : null,
  };
}

async function comments(song, { page = 1, limit = 20, cookie = '' } = {}) {
  const id = String(song && song.id || '').trim();
  if (!id) throw new ProviderError('FAIL', '缺少歌曲 ID');
  const size = Math.max(1, Math.min(50, Number(limit) || 20));
  const offset = (Math.max(1, Number(page) || 1) - 1) * size;
  const headers = { ...HEADERS };
  if (cookie) headers.Cookie = cookie;
  const j = await json(`https://music.163.com/api/v1/resource/comments/R_SO_4_${encodeURIComponent(id)}?limit=${size}&offset=${offset}&beforeTime=0`, { headers });
  const hot = page === 1 ? (j?.hotComments || []).map(mapNeteaseComment).filter(Boolean) : [];
  const list = (j?.comments || []).map(mapNeteaseComment).filter(Boolean);
  return { hot, list, total: Number(j?.total) || 0, more: !!j?.more, source: 'netease' };
}

async function searchExt(keyword, type, { limit = 30, page = 1 } = {}) {
  if (type === 'artist') return { list: await searchArtists(keyword, { limit, page }) };
  const isAlbum = type === 'album';
  const size = Math.max(1, Math.min(50, Number(limit) || 30));
  const body = new URLSearchParams({
    s: keyword,
    type: isAlbum ? '10' : '1000',
    limit: String(size),
    offset: String((Math.max(1, Number(page) || 1) - 1) * size),
    total: 'true',
  }).toString();
  const data = await json('https://music.163.com/api/cloudsearch/pc', {
    method: 'POST',
    headers: { ...HEADERS, 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const r = data?.result || {};
  return { list: isAlbum ? (r.albums || []).map(mapAlbum) : (r.playlists || []).map((p) => mapPlaylist(p)) };
}

/** 公开歌单详情：v6 接口只给前 10 首，其余按 trackIds 走 v3 详情分块补齐（最多 500 首） */
async function playlistDetail(id) {
  const data = await json(`https://music.163.com/api/v6/playlist/detail?id=${encodeURIComponent(id)}&n=1000&s=8`, { headers: HEADERS });
  const pl = data?.playlist;
  if (!pl) throw new ProviderError('FAIL', '网易云歌单不存在或已失效');
  const ids = (Array.isArray(pl.trackIds) ? pl.trackIds : []).slice(0, 500).map((x) => String(x.id));
  const got = new Map();
  for (const s of pl.tracks || []) if (s && s.id) got.set(String(s.id), s);
  const missing = ids.filter((x) => !got.has(x));
  if (missing.length) {
    for (let i = 0; i < missing.length && got.size < 500; i += 250) {
      const chunk = missing.slice(i, i + 250);
      try {
        const reqUrl = `https://music.163.com/api/v3/song/detail?c=${encodeURIComponent(JSON.stringify(chunk.map((x) => ({ id: Number(x) }))))}`;
        const d = await json(reqUrl, { headers: HEADERS });
        for (const s of d?.songs || []) {
          if (!s || !s.id) continue;
          const dt = s.dt || s.duration || 0;
          got.set(String(s.id), { ...s, dt: s.dt ? s.dt : dt > 10000 ? dt : 0 });
        }
      } catch { /* 单块补齐失败不影响已取到的歌曲 */ }
    }
  }
  let songs;
  if (ids.length) {
    songs = ids.map((x) => got.get(x)).filter(Boolean).map(mapSong);
    // trackIds 全缺失（极少见）时退回 tracks
    if (!songs.length && (pl.tracks || []).length) songs = pl.tracks.map(mapSong);
  } else {
    songs = (pl.tracks || []).map(mapSong);
  }
  return { info: mapPlaylist(pl, true), songs, total: Number(pl.trackCount) || songs.length };
}

async function albumSongs(id) {
  const j = await json(`https://music.163.com/api/v1/album/${encodeURIComponent(id)}`, { headers: HEADERS });
  const album = j?.album || {};
  const songs = (j?.songs || []).map((s) => {
    const dt = s.dt || s.duration || 0;
    return mapSong({ ...s, dt: s.dt ? s.dt : dt > 10000 ? dt : 0 });
  });
  return { info: mapAlbum(album), songs };
}

module.exports = {
  meta, search, resolveUrl, lyric, mapSong, dailyRecommend, recommendPlaylists, intelligence,
  searchExt, playlistDetail, albumSongs, mapAlbum, mapPlaylist, searchArtists, artistSongs, comments,
  ladder: (q) => ladder('netease', q),
};