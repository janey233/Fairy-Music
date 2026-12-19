'use strict';

/**
 * YouTube Music 适配器 —— v5.40
 * 使用 youtubei.js（InnerTube 非官方客户端）。登录方式：粘贴已登录 music.youtube.com 的浏览器 Cookie。
 * 注意：YouTube 在中国大陆无法直连，需要用户自备可用的网络环境；在 Electron 主进程中通过系统代理（net.fetch）发起请求。
 */
const { ProviderError, normalizeCover } = require('./util');

const meta = { id: 'youtube', name: 'YouTube Music', color: '#ff0033' };

let innertubeLib = null;
async function loadLib() {
  if (!innertubeLib) innertubeLib = await import('youtubei.js');
  return innertubeLib;
}

function withTimeout(init, ms = 14000) {
  const out = { ...(init || {}) };
  try {
    const to = AbortSignal.timeout(ms);
    out.signal = init && init.signal ? AbortSignal.any([init.signal, to]) : to;
  } catch {
    out.signal = AbortSignal.timeout(ms);
  }
  return out;
}

/** 优先走 Chromium 网络栈（遵循系统代理 / VPN），失败再回退 Node fetch；统一加 14 秒超时避免网络不通时拖慢聚合搜索 */
function pickFetch() {
  try {
    const { net } = require('electron');
    if (net && typeof net.fetch === 'function') {
      return (input, init) => net.fetch(input, withTimeout(init));
    }
  } catch {
    /* 非 Electron 环境（例如单测脚本）走 Node fetch */
  }
  return (input, init) => fetch(input, withTimeout(init));
}

function isNetworkError(e) {
  const s = String((e && (e.message || e.cause?.message || e.code)) || '');
  return /fetch failed|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|network|connect|socket|aborted|UND_ERR|timed? ?out|proxy/i.test(s);
}

function wrapError(e) {
  if (e instanceof ProviderError) return e;
  const raw = String((e && (e.message || e.cause?.message)) || e || '');
  if (isNetworkError(e)) {
    return new ProviderError('FAIL', 'YouTube Music 当前无法连接：请确认网络可以访问 YouTube（需要开启可用的网络代理或加速器）');
  }
  if (/sign in|login|cookies?|unauth/i.test(raw)) {
    return new ProviderError('FAIL', 'YouTube Music 登录已失效，请重新粘贴有效的 Cookie');
  }
  return new ProviderError('FAIL', 'YouTube Music：' + (raw || '请求失败'));
}

const clients = new Map();
function cookieKey(cookie) {
  const c = String(cookie || '');
  if (!c) return 'anon';
  // 只缓存最近几个会话，避免内存增长
  let h = 0;
  for (let i = 0; i < c.length; i++) h = (h * 31 + c.charCodeAt(i)) >>> 0;
  return 'c' + h.toString(36);
}

async function getClient(cookie) {
  const key = cookieKey(cookie);
  if (clients.has(key)) return clients.get(key);
  const { Innertube } = await loadLib();
  const opts = {
    generate_session_locally: true,
    retrieve_player: true,
  };
  const f = pickFetch();
  if (f) opts.fetch = f;
  if (cookie) opts.cookie = String(cookie);
  let yt;
  try {
    yt = await Innertube.create(opts);
  } catch (e) {
    throw wrapError(e);
  }
  if (clients.size >= 4) clients.delete(clients.keys().next().value);
  clients.set(key, yt);
  return yt;
}

/* ---------------------------------------------------------------- 映射辅助 */

function textOf(v, depth = 0) {
  if (v == null || depth > 4) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  if (Array.isArray(v)) {
    if (v.every((x) => typeof x === 'string')) return v.join('');
    return v.map((x) => textOf(x, depth + 1)).filter(Boolean).join(' / ');
  }
  if (typeof v === 'object') {
    if (typeof v.text === 'string') return v.text;
    if (v.text) return textOf(v.text, depth + 1);
    if (v.runs) return textOf(v.runs, depth + 1);
    if (v.simpleText) return String(v.simpleText);
    if (v.toString && v.toString !== Object.prototype.toString) {
      try {
        const s = String(v);
        if (s && s !== '[object Object]') return s;
      } catch {
        /* ignore */
      }
    }
  }
  return '';
}

function thumbOf(obj) {
  const tries = [];
  if (!obj) return '';
  if (Array.isArray(obj)) tries.push(obj);
  if (Array.isArray(obj.thumbnails)) tries.push(obj.thumbnails);
  if (obj.thumbnail) {
    if (typeof obj.thumbnail === 'string') return normalizeCover(obj.thumbnail);
    if (Array.isArray(obj.thumbnail)) tries.push(obj.thumbnail);
    if (Array.isArray(obj.thumbnail.contents)) tries.push(obj.thumbnail.contents);
    if (typeof obj.thumbnail.url === 'string') return normalizeCover(obj.thumbnail.url);
  }
  for (const arr of tries) {
    if (!arr || !arr.length) continue;
    const withUrl = arr.filter((t) => t && typeof t.url === 'string');
    if (!withUrl.length) continue;
    let best = withUrl[0];
    for (const t of withUrl) if (Number(t.width || 0) >= Number(best.width || 0)) best = t;
    return normalizeCover(best.url);
  }
  return '';
}

function parseDuration(v) {
  if (!v) return 0;
  if (typeof v === 'number') return Math.round(v) || 0;
  if (typeof v === 'object' && Number.isFinite(Number(v.seconds))) return Math.round(Number(v.seconds));
  const s = String(typeof v === 'object' ? v.text || '' : v);
  const m = s.match(/(\d+):(\d{1,2})(?::(\d{1,2}))?/);
  if (!m) return 0;
  if (m[3] != null) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  return Number(m[1]) * 60 + Number(m[2]);
}

function itemId(item) {
  if (!item) return '';
  if (typeof item.id === 'string') return item.id;
  const ep = item.endpoint || (item.navigation_endpoint && item.navigation_endpoint) || null;
  const payload = ep && ep.payload;
  if (payload) {
    if (payload.videoId) return String(payload.videoId);
    if (payload.playlistId) return String(payload.playlistId);
    if (payload.browseId) return String(payload.browseId).replace(/^VL/, '');
    if (payload.channelId) return String(payload.channelId);
  }
  return '';
}

function mapSong(item) {
  const id = itemId(item) || (item && item.video_id ? String(item.video_id) : '');
  if (!id) return null;
  const title = textOf(item.title) || textOf(item.name) || '未知歌曲';
  const artists = Array.isArray(item.artists) && item.artists.length
    ? item.artists.map((a) => a && a.name).filter(Boolean).join(' / ')
    : item.author && item.author.name
      ? item.author.name
      : textOf(item.subtitle).split(' • ')[0] || '未知歌手';
  const albumName = item.album && item.album.name ? String(item.album.name) : '';
  return {
    uid: `youtube:${id}`,
    platform: 'youtube',
    id,
    title,
    artist: artists || '未知歌手',
    album: albumName,
    cover: thumbOf(item),
    duration: parseDuration(item.duration),
    vip: false,
    extra: {},
    url: `https://music.youtube.com/watch?v=${encodeURIComponent(id)}`,
  };
}

function mapAlbum(item) {
  const id = itemId(item);
  if (!id) return null;
  return {
    platform: 'youtube',
    id,
    name: textOf(item.title) || textOf(item.name) || '未知专辑',
    cover: thumbOf(item),
    artist: (item.artists || []).map((a) => a && a.name).filter(Boolean).join(' / ') || (item.author && item.author.name) || textOf(item.subtitle) || '未知歌手',
    songCount: Number(String(item.song_count || item.item_count || '').replace(/[^\d]/g, '')) || 0,
    publishTime: Number(item.year || 0) || 0,
  };
}

function mapPlaylist(item) {
  const id = itemId(item);
  if (!id) return null;
  return {
    platform: 'youtube',
    id,
    name: textOf(item.title) || textOf(item.name) || '未命名歌单',
    cover: thumbOf(item),
    creator: (item.author && item.author.name) || textOf(item.subtitle).split(' • ')[0] || '',
    songCount: Number(String(item.item_count || item.song_count || '').replace(/[^\d]/g, '')) || 0,
    description: '',
  };
}

function mapArtist(item) {
  const id = itemId(item);
  if (!id) return null;
  return {
    platform: 'youtube',
    id,
    name: textOf(item.title) || textOf(item.name) || '未知歌手',
    cover: thumbOf(item),
    alias: '',
    desc: textOf(item.subtitle) || '',
    songCount: 0,
    albumCount: 0,
    playCount: 0,
  };
}

function collectItems(node, out = [], depth = 0) {
  if (!node || depth > 5 || out.length > 300) return out;
  if (Array.isArray(node)) {
    for (const x of node) collectItems(x, out, depth + 1);
    return out;
  }
  if (typeof node !== 'object') return out;
  const t = node.item_type || node.type;
  if (node.id && (t === 'song' || t === 'video' || t === 'non_music_track')) {
    out.push(node);
    return out;
  }
  if (Array.isArray(node.contents)) collectItems(node.contents, out, depth + 1);
  if (Array.isArray(node.items)) collectItems(node.items, out, depth + 1);
  if (Array.isArray(node.results)) collectItems(node.results, out, depth + 1);
  return out;
}

function resultList(res, key) {
  if (!res) return [];
  const direct = res[key];
  if (Array.isArray(direct)) return direct;
  if (direct && Array.isArray(direct.contents)) return direct.contents;
  // 某些版本统一放在 results 数组
  if (Array.isArray(res.results)) {
    const want = key.replace(/s$/, '');
    return res.results.filter((x) => !x || !x.item_type || String(x.item_type).startsWith(want));
  }
  if (Array.isArray(res.contents)) return res.contents;
  return [];
}

/* ---------------------------------------------------------------- 搜索 */

async function search(keyword, { limit = 50 } = {}) {
  const q = String(keyword || '').trim();
  if (!q) return [];
  try {
    const yt = await getClient('');
    const res = await yt.music.search(q, { type: 'song' });
    const list = resultList(res, 'songs');
    const songs = [];
    const seen = new Set();
    for (const item of list) {
      const s = mapSong(item);
      if (s && !seen.has(s.id)) {
        seen.add(s.id);
        songs.push(s);
      }
      if (songs.length >= Math.min(50, Number(limit) || 50)) break;
    }
    return songs;
  } catch (e) {
    throw wrapError(e);
  }
}

async function searchExt(keyword, type, { limit = 20 } = {}) {
  const q = String(keyword || '').trim();
  if (!q) return { list: [] };
  const kind = type === 'album' ? 'album' : type === 'artist' ? 'artist' : 'playlist';
  try {
    const yt = await getClient('');
    const res = await yt.music.search(q, { type: kind });
    const list = resultList(res, kind + 's');
    const mapper = kind === 'album' ? mapAlbum : kind === 'artist' ? mapArtist : mapPlaylist;
    const out = [];
    const seen = new Set();
    for (const item of list) {
      const m = mapper(item);
      if (m && !seen.has(m.id)) {
        seen.add(m.id);
        out.push(m);
      }
      if (out.length >= Math.min(50, Number(limit) || 20)) break;
    }
    return { list: out };
  } catch (e) {
    throw wrapError(e);
  }
}

async function searchArtists(keyword, opts = {}) {
  const r = await searchExt(keyword, 'artist', opts);
  return r.list;
}

/* ---------------------------------------------------------------- 歌单 / 专辑 / 歌手 */

function normalizePlaylistId(id) {
  const s = String(id || '').trim();
  if (!s) return '';
  if (/^(VL|FE)/.test(s)) return s;
  return s.startsWith('RD') || s.startsWith('MPRE') || s.startsWith('OLAK') ? 'VL' + s : 'VL' + s;
}

async function playlistDetailWith(id, { cookie = '', max = 500 } = {}) {
  const pid = normalizePlaylistId(id);
  if (!pid) throw new ProviderError('FAIL', 'YouTube Music：歌单编号为空');
  try {
    const yt = await getClient(cookie);
    const pl = await yt.music.getPlaylist(pid);
    const header = pl.header || {};
    const info = {
      platform: 'youtube',
      kind: 'playlist',
      id: String(id).replace(/^VL/, ''),
      name: textOf(header.title) || textOf(header.name) || 'YouTube Music 歌单',
      cover: thumbOf(header),
      creator: textOf(header.author) || textOf(header.subtitle) || '',
      songCount: Number(String(header.song_count || header.item_count || '').replace(/[^\d]/g, '')) || 0,
      description: textOf(header.description) || '',
    };
    let items = Array.isArray(pl.contents) ? pl.contents.slice() : [];
    let guard = 0;
    while (pl.has_continuation && items.length < max && guard < 12) {
      guard++;
      const next = await pl.getContinuation();
      const more = Array.isArray(next.contents) ? next.contents : [];
      if (!more.length) break;
      items = items.concat(more);
    }
    const songs = [];
    const seen = new Set();
    for (const item of items) {
      const s = mapSong(item);
      if (s && !seen.has(s.id)) {
        seen.add(s.id);
        songs.push(s);
      }
      if (songs.length >= max) break;
    }
    if (!info.songCount) info.songCount = songs.length;
    return { info, songs, total: Math.max(info.songCount, songs.length) };
  } catch (e) {
    throw wrapError(e);
  }
}

async function playlistDetail(id) {
  return playlistDetailWith(id, {});
}

async function albumSongs(id, metaIn = {}) {
  const aid = String(id || metaIn.id || '').trim();
  if (!aid) throw new ProviderError('FAIL', 'YouTube Music：专辑编号为空');
  try {
    const yt = await getClient('');
    const al = await yt.music.getAlbum(aid);
    const header = al.header || {};
    const info = {
      platform: 'youtube',
      id: aid,
      name: textOf(header.title) || textOf(header.name) || metaIn.name || '专辑',
      cover: thumbOf(header) || metaIn.cover || '',
      artist: textOf(header.author) || textOf(header.subtitle) || metaIn.artist || '',
      songCount: 0,
      publishTime: 0,
      description: textOf(header.description) || '',
    };
    const raw = collectItems(al);
    const songs = [];
    const seen = new Set();
    for (const item of raw) {
      const s = mapSong(item);
      if (s && !seen.has(s.id)) {
        seen.add(s.id);
        songs.push(s);
      }
    }
    info.songCount = songs.length;
    return { info, songs };
  } catch (e) {
    throw wrapError(e);
  }
}

async function artistSongs(id, metaIn = {}, opts = {}) {
  const aid = String(id || metaIn.id || '').trim();
  const info = {
    platform: 'youtube',
    id: aid,
    name: metaIn.name || '歌手',
    cover: metaIn.cover || '',
    alias: metaIn.alias || '',
    desc: metaIn.desc || '',
    songCount: Number(metaIn.songCount) || 0,
    albumCount: Number(metaIn.albumCount) || 0,
  };
  try {
    const yt = await getClient('');
    const name = info.name && info.name !== '歌手' ? info.name : aid;
    const res = await yt.music.search(name, { type: 'song' });
    const list = resultList(res, 'songs');
    let songs = list.map(mapSong).filter(Boolean);
    // 尽量只保留该歌手的曲目
    const lower = String(name).toLowerCase();
    const strict = songs.filter((s) => String(s.artist).toLowerCase().includes(lower));
    if (strict.length) songs = strict;
    const seen = new Set();
    songs = songs.filter((s) => (seen.has(s.id) ? false : (seen.add(s.id), true)));
    if (opts && opts.sort === 'new') {
      // YouTube Music 搜索结果没有稳定的发行时间字段，这里取反序避免与原顺序完全一致
      songs = songs.slice().reverse();
    }
    return { info, songs: songs.slice(0, 100) };
  } catch (e) {
    throw wrapError(e);
  }
}

/* ---------------------------------------------------------------- 播放地址 */

async function resolveUrl(song, opts = {}) {
  const id = String(song.id || '').trim();
  if (!id) throw new ProviderError('FAIL', 'YouTube Music：无效的歌曲编号');
  const requested = opts && opts.quality === 'higher' ? 'higher' : opts && opts.quality === 'standard' ? 'standard' : 'auto';
  try {
    const yt = await getClient(opts.cookie || '');
    const info = await yt.getInfo(id, { client: 'YTMUSIC' }).catch(() => yt.getInfo(id));
    const formats = [];
    const tryPush = (f) => {
      if (!f) return;
      // 只要纯音频
      if (f.has_video === true) return;
      if (f.mime_type && !/^audio\//i.test(String(f.mime_type))) return;
      formats.push(f);
    };
    try {
      const best = info.chooseFormat({ type: 'audio', quality: 'best' });
      tryPush(best);
    } catch {
      /* ignore */
    }
    let picked = formats[0];
    if (!picked && info.streaming_data && Array.isArray(info.streaming_data.adaptive_formats)) {
      const audios = info.streaming_data.adaptive_formats.filter((f) => /^audio\//i.test(String(f.mime_type || '')));
      audios.sort((a, b) => Number(b.bitrate || 0) - Number(a.bitrate || 0));
      if (requested === 'standard') picked = audios[audios.length - 1];
      if (!picked) picked = audios[0];
    }
    if (!picked) throw new ProviderError('VIP', 'YouTube Music：这首歌曲没有可用的音频流（可能需要登录或受地区限制）');
    let url = picked.url || '';
    if (!url && typeof picked.decipher === 'function') {
      url = await picked.decipher(yt.session.player);
    }
    if (!url) throw new ProviderError('FAIL', 'YouTube Music：音频地址解析失败');
    const bitrate = Number(picked.bitrate || 0) || 0;
    const mime = String(picked.mime_type || '');
    const ext = /webm/i.test(mime) ? 'webm' : 'm4a';
    const tier = requested === 'standard' ? 'standard' : bitrate && bitrate < 160000 ? 'standard' : 'higher';
    const rateText = bitrate ? Math.round(bitrate / 1000) + 'kbps' : '';
    return {
      url,
      ext,
      qualityTier: tier,
      quality: (tier === 'higher' ? '较高' : '标准') + (rateText ? ' · ' + rateText : ''),
      qualityDetail: `${/webm/i.test(mime) ? 'Opus/WebM' : 'AAC/M4A'}${rateText ? ' · ' + rateText : ''}`,
      requestedTier: requested === 'auto' ? tier : requested,
      fallback: requested !== 'auto' && requested !== tier,
      topTier: 'higher',
      available: ['higher', 'standard'],
      headers: {},
    };
  } catch (e) {
    throw wrapError(e);
  }
}

/* ---------------------------------------------------------------- 歌词 */

function toLrcFromPlain(text, durationSec) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) return '';
  // 无时间轴的纯文本按歌曲时长均匀铺开，保证歌词界面能滚动展示
  const total = Math.max(60, Number(durationSec) || 180);
  const step = total / lines.length;
  return lines
    .map((line, i) => {
      const sec = i * step;
      const mm = Math.floor(sec / 60);
      const ss = (sec - mm * 60).toFixed(2).padStart(5, '0');
      return `[${String(mm).padStart(2, '0')}:${ss}]${line}`;
    })
    .join('\n');
}

async function lyric(song) {
  const id = String(song.id || '').trim();
  if (!id) return { lrc: '', tlyric: '' };
  try {
    const yt = await getClient('');
    const shelf = await yt.music.getLyrics(id);
    if (!shelf) return { lrc: '', tlyric: '' };
    let raw = textOf(shelf.description) || textOf(shelf.text) || textOf(shelf);
    if (!raw) return { lrc: '', tlyric: '' };
    raw = raw.replace(/\r/g, '');
    // 若平台返回的已经是 LRC 就直接用，否则按歌曲时长铺成时间轴
    if (/\[\d{1,3}:\d{1,2}/.test(raw)) {
      return { lrc: raw, tlyric: '' };
    }
    return { lrc: toLrcFromPlain(raw, song.duration), tlyric: '' };
  } catch {
    return { lrc: '', tlyric: '' };
  }
}

/* ---------------------------------------------------------------- 账号辅助 */

function normalizeCookie(cookie) {
  return String(cookie || '')
    .replace(/^\s*cookie\s*[:=]\s*/i, '')
    .replace(/[\r\n]+/g, ' ')
    .trim();
}

function cookieLooksValid(cookie) {
  const c = normalizeCookie(cookie);
  return /(?:^|;\s*)(SAPISID|__Secure-3PAPISID|__Secure-1PAPISID|SID|HSID|SSID|APISID)=/i.test(c);
}

async function me(cookie) {
  const c = normalizeCookie(cookie);
  if (!cookieLooksValid(c)) {
    throw new ProviderError('FAIL', 'YouTube Music Cookie 不完整：需要包含 SAPISID、SID、HSID、SSID、APISID 等已登录 Cookie');
  }
  let nickname = 'YouTube Music 用户';
  let avatar = '';
  try {
    const yt = await getClient(c);
    const info = await yt.account.getInfo();
    const header = info && (info.header || info.contents);
    const txt =
      (header && header.header && (header.header.title || header.header.page_title)) ||
      (header && header.page_title) ||
      (header && header.title) ||
      '';
    const n = textOf(txt);
    if (n) nickname = n;
    const arr = [];
    if (header) arr.push(header);
    avatar = thumbOf(arr[0]) || '';
  } catch (e) {
    if (isNetworkError(e)) throw wrapError(e);
    // 账号信息接口异常时保留基本展示，不影响已保存的 Cookie
  }
  return { uid: 'youtube', nickname, avatar, vip: false, svip: false, vipLabel: '' };
}

async function userPlaylists(cookie) {
  const c = normalizeCookie(cookie);
  try {
    const yt = await getClient(c);
    const lib = await yt.music.getLibrary();
    const out = [];
    const seen = new Set();
    const visit = (node, depth = 0) => {
      if (!node || depth > 5 || out.length >= 100) return;
      if (Array.isArray(node)) {
        for (const x of node) visit(x, depth + 1);
        return;
      }
      if (typeof node !== 'object') return;
      const type = node.item_type || node.type || '';
      const looksPlaylist = type === 'playlist' || (node.endpoint && node.endpoint.payload && (node.endpoint.payload.playlistId || /^VL(PL|LL|OLAK|RD|MPRE)/.test(String(node.endpoint.payload.browseId || ''))));
      if (looksPlaylist && (node.title || node.name)) {
        const p = mapPlaylist(node);
        if (p && p.id && !seen.has(p.id)) {
          seen.add(p.id);
          out.push({ platform: 'youtube', kind: 'playlist', id: p.id, name: p.name, cover: p.cover, count: p.songCount, creator: p.creator, mine: true, special: /liked|喜欢/i.test(p.name) });
        }
        return;
      }
      if (Array.isArray(node.contents)) visit(node.contents, depth + 1);
      if (Array.isArray(node.items)) visit(node.items, depth + 1);
    };
    visit(lib && lib.contents);
    out.sort((a, b) => (b.special ? 1 : 0) - (a.special ? 1 : 0));
    return out;
  } catch (e) {
    if (isNetworkError(e)) throw wrapError(e);
    return [];
  }
}

async function userPlaylistSongs(cookie, id, { page = 1, pageSize = 500 } = {}) {
  const r = await playlistDetailWith(id, { cookie: normalizeCookie(cookie), max: Math.min(500, Math.max(1, Number(pageSize) || 500)) });
  return {
    platform: 'youtube',
    playlist: { ...r.info, platform: 'youtube' },
    songs: r.songs,
    total: r.total,
    page: Math.max(1, Number(page) || 1),
    more: r.songs.length < r.total,
  };
}

module.exports = {
  meta,
  search,
  searchExt,
  searchArtists,
  playlistDetail,
  playlistDetailWith,
  albumSongs,
  artistSongs,
  resolveUrl,
  lyric,
  mapSong,
  me,
  userPlaylists,
  userPlaylistSongs,
  normalizeCookie,
  cookieLooksValid,
};