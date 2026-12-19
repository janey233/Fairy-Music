'use strict';

/**
 * 汽水音乐（抖音音乐版 / Luna PC）适配器 —— v5.40
 *
 * 协议参考了公开的社区研究资料（MusicFree / Coda 插件、guowenye/qishui-api 等）：
 *  - 业务接口：https://api.qishui.com/luna/pc/*，需要 LunaPC 客户端标识与 X-Helios / X-Medusa 签名；
 *    签名由公开的社区签名服务生成（可在环境变量 QISHUI_SIGNER 中改成自建地址）。
 *  - 播放地址与歌词：公开分享页接口 /luna/h5/seo_track（无需登录即可拿到试听/免费曲目的音频与逐字歌词）。
 *  - 登录：由主进程打开汽水音乐官方网页登录窗口或粘贴 Cookie，凭证只保存在本机。
 */
const crypto = require('node:crypto');
const { ProviderError, normalizeCover } = require('./util');
const { effectiveTier, rankOf, ladder } = require('../quality');

const meta = { id: 'qishui', name: '汽水音乐', color: '#1fc36b' };

const PC = 'https://api.qishui.com';
const APP = 'https://beta-luna.douyin.com';
const SIGNER = process.env.QISHUI_SIGNER || 'http://103.236.75.83:8899/sign';
const SIGNER_TOKEN = process.env.QISHUI_SIGNER_TOKEN || 'b356ad402bc31ee9e5a99cfdbf41eaa39961a562251c3359';
const PC_AGENT = 'LunaPC/3.3.0(359450208)';
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

function sortedJSON(v) {
  if (Array.isArray(v)) return '[' + v.map(sortedJSON).join(',') + ']';
  if (v && typeof v === 'object') {
    return (
      '{' +
      Object.keys(v)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + sortedJSON(v[k]))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(v);
}

function prune(obj) {
  if (Array.isArray(obj)) return obj.map(prune);
  if (obj && typeof obj === 'object') {
    const o = {};
    for (const k of Object.keys(obj)) {
      const val = prune(obj[k]);
      if (val !== undefined) o[k] = val;
    }
    return o;
  }
  return obj === undefined ? undefined : obj;
}

async function signerSign(url, method, body, headers, ts) {
  let res;
  try {
    res = await fetch(SIGNER, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + SIGNER_TOKEN },
      body: JSON.stringify({ url, method, body: body || '', headers, ts_ms: ts }),
      signal: AbortSignal.timeout(9000),
    });
  } catch {
    throw new ProviderError('FAIL', '汽水音乐签名服务暂时连接不上，请稍后再试');
  }
  if (!res.ok) throw new ProviderError('FAIL', '汽水音乐签名服务暂时不可用，请稍后再试');
  let sig;
  try {
    sig = await res.json();
  } catch {
    throw new ProviderError('FAIL', '汽水音乐签名服务返回异常，请稍后再试');
  }
  if (!sig || sig.ok === false) throw new ProviderError('FAIL', '汽水音乐签名服务拒绝了请求，请稍后再试');
  return sig;
}

/**
 * 带签名的 Luna PC 请求。
 * @param {string} path 例如 /luna/pc/search/track
 * @param {{params?: object, payload?: object, cookie?: string, timeout?: number}} opts
 */
async function signed(path, { params = {}, payload = null, cookie = '', timeout = 15000 } = {}) {
  const ts = Date.now();
  const dev = String(ts);
  const query = Object.assign(
    {
      aid: '386088',
      app_name: 'luna_pc',
      region: 'cn',
      geo_region: 'cn',
      os_region: 'cn',
      sim_region: '',
      device_id: dev,
      cdid: '',
      iid: String(ts + 1),
      version_name: '3.3.0',
      version_code: '30030000',
      channel: 'official',
      build_mode: 'master',
      network_carrier: '',
      ac: 'wifi',
      tz_name: 'Asia/Shanghai',
      resolution: '',
      device_platform: 'windows',
      device_type: 'Windows',
      os_version: 'Windows 11',
      fp: dev,
    },
    prune(params || {})
  );
  let url = PC + path + '?' + new URLSearchParams(query).toString();
  const body = payload != null ? sortedJSON(payload) : null;
  const headers = {
    'User-Agent': PC_AGENT,
    'x-luna-background-type': 'foreground',
    'x-luna-is-background-req': '0',
    'x-luna-is-local-user': '1',
  };
  if (cookie) headers.Cookie = cookie;
  if (body != null) {
    headers['Content-Type'] = 'application/json; charset=utf-8';
    headers['X-SS-STUB'] = crypto.createHash('md5').update(body).digest('hex').toUpperCase();
  }
  const sig = await signerSign(url, body == null ? 'GET' : 'POST', body, headers, ts);
  const flat = { ...(sig.headers || {}), ...sig };
  for (const k of Object.keys(flat)) {
    if (/^x-(helios|medusa)$/i.test(k) && typeof flat[k] === 'string') headers[k.toLowerCase()] = flat[k];
  }
  for (const [key, name] of [
    ['ms_token', 'msToken'],
    ['a_bogus', 'a_bogus'],
  ]) {
    if (typeof sig[key] === 'string' && sig[key]) url += '&' + name + '=' + encodeURIComponent(sig[key]);
  }
  let res;
  try {
    res = await fetch(url, {
      method: body == null ? 'GET' : 'POST',
      headers,
      body: body == null ? undefined : body,
      signal: AbortSignal.timeout(timeout),
    });
  } catch {
    throw new ProviderError('FAIL', '汽水音乐请求超时，请检查网络后重试');
  }
  const text = await res.text();
  if (res.status === 401 || res.status === 403) {
    throw Object.assign(new ProviderError('FAIL', '汽水音乐登录已过期，请重新关联账号'), { code: 'NOT_LOGGED_IN' });
  }
  if (res.status < 200 || res.status >= 300) {
    throw new ProviderError('FAIL', `汽水音乐接口请求失败（HTTP ${res.status}）`);
  }
  if (!text || !text.trim()) throw new ProviderError('FAIL', '汽水音乐接口返回为空，请稍后再试');
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ProviderError('FAIL', '汽水音乐接口返回异常，请稍后再试');
  }
  const code = data && data.status_code;
  if (code !== undefined && String(code) !== '0') {
    const msg = String((data.status_info && data.status_info.message) || data.message || '');
    if (String(code) === '1000016' || /login|session|登录/i.test(msg)) {
      throw Object.assign(new ProviderError('FAIL', '汽水音乐登录已过期，请重新关联账号'), { code: 'NOT_LOGGED_IN' });
    }
    throw new ProviderError('FAIL', `汽水音乐：${msg || '请求未被接受（' + code + '）'}`);
  }
  return data;
}

async function seoTrack(id) {
  const url = `${APP}/luna/h5/seo_track?track_id=${encodeURIComponent(id)}&device_platform=web`;
  let res;
  try {
    res = await fetch(url, {
      headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json, text/plain, */*' },
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new ProviderError('FAIL', '汽水音乐暂时无法连接，请检查网络后重试');
  }
  const text = await res.text();
  if (!res.ok || !text) throw new ProviderError('FAIL', '汽水音乐：无法获取歌曲信息');
  try {
    return JSON.parse(text);
  } catch {
    throw new ProviderError('FAIL', '汽水音乐：歌曲信息解析失败');
  }
}

/* ---------------------------------------------------------------- 映射 */

function imageURL(value) {
  if (!value) return '';
  if (typeof value === 'string') return normalizeCover(value);
  if (Array.isArray(value)) return imageURL(value[0]);
  const uri = String(value.uri || '');
  const tpl = String(value.template_prefix || '');
  if (uri && tpl && !/^https?:\/\//i.test(uri)) {
    return normalizeCover(`https://p3-luna.douyinpic.com/img/${uri}~${tpl}-resize:960:960.png`);
  }
  const urls = Array.isArray(value.urls) ? value.urls.filter((u) => typeof u === 'string' && u) : [];
  if (urls.length) {
    if (!uri || urls[0].includes(uri)) return normalizeCover(urls[0]);
    return normalizeCover(urls[0].replace(/\/?$/, '/') + uri.replace(/^\//, ''));
  }
  return normalizeCover(value.url || '');
}

function artistName(a) {
  if (!a) return '';
  return String(a.name || (a.user_info && (a.user_info.nickname || a.user_info.name)) || (a.user && (a.user.nickname || a.user.name)) || '').trim();
}

function durationSec(t) {
  const raw = Number(t && (t.duration || t.duration_ms || t.durationMs));
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return raw > 10000 ? Math.round(raw / 1000) : Math.round(raw);
}

function mapTrack(t) {
  if (!t || t.id == null) return null;
  const album = t.album || {};
  const artists = Array.isArray(t.artists) ? t.artists : Array.isArray(t.artist) ? [t.artist] : [];
  return {
    uid: `qishui:${t.id}`,
    platform: 'qishui',
    id: String(t.id),
    title: String(t.name || t.title || '未知歌曲'),
    artist: artists.map(artistName).filter(Boolean).join(' / ') || '未知歌手',
    album: String(album.name || t.album_name || ''),
    cover: imageURL(album.url_cover || t.url_cover || t.cover),
    duration: durationSec(t),
    vip: !!(t.is_vip || t.vip || t.need_vip || (t.label_info && t.label_info.is_vip)),
    extra: { albumId: album.id ? String(album.id) : '' },
    url: `https://music.douyin.com/qishui/share/track?track_id=${encodeURIComponent(t.id)}`,
  };
}

function mapPlaylist(p) {
  if (!p || p.id == null) return null;
  const owner = p.owner || {};
  const type = Number(p.type != null ? p.type : p.playlist_type);
  return {
    platform: 'qishui',
    kind: 'playlist',
    id: String(p.id),
    name: String(p.title || p.name || p.public_title || '未命名歌单'),
    cover: imageURL(p.url_cover || p.cover_url || p.cover),
    creator: String(owner.nickname || p.creator || ''),
    songCount: Number(p.count_tracks || p.track_count || 0) || 0,
    playCount: Number(p.play_count || p.playCount || 0) || 0,
    description: String(p.desc || p.description || ''),
    special: type === 1,
  };
}

function mapAlbum(a) {
  if (!a || a.id == null) return null;
  const artists = Array.isArray(a.artists) ? a.artists : a.artist ? [a.artist] : [];
  return {
    platform: 'qishui',
    id: String(a.id),
    name: String(a.name || a.title || '未知专辑'),
    cover: imageURL(a.url_cover || a.cover_url || a.cover),
    artist: artists.map(artistName).filter(Boolean).join(' / ') || '未知歌手',
    songCount: Number(a.count_tracks || a.track_count || 0) || 0,
    publishTime: Number(a.release_date || 0) || 0,
  };
}

function mapArtist(a) {
  if (!a || a.id == null) return null;
  const user = a.user || {};
  return {
    platform: 'qishui',
    id: String(a.id),
    name: String(a.name || user.nickname || '未知歌手'),
    cover: imageURL(a.url_avatar || a.medium_avatar_url || user.medium_avatar_url || user.url_avatar),
    alias: String(a.alias || ''),
    desc: String(a.intro || a.description || (a.artist_profile && a.artist_profile.intro) || ''),
    songCount: Number(a.count_tracks || 0) || 0,
    albumCount: Number(a.count_albums || 0) || 0,
    playCount: Number((a.stats && a.stats.count_collected) || 0) || 0,
  };
}

function groupItems(body, type) {
  const groups = Array.isArray(body && body.result_groups) ? body.result_groups : [];
  const wanted = type === 'track' ? ['tracks', 'track'] : [type + 's', type];
  const out = [];
  const seen = new Set();
  const push = (entity) => {
    if (!entity || typeof entity !== 'object') return;
    const id = entity.id != null ? String(entity.id) : '';
    if (id && seen.has(id)) return;
    if (id) seen.add(id);
    out.push(entity);
  };
  // 优先匹配同名分组
  const matched = groups.filter((g) => wanted.includes(String(g.id || '')));
  const scan = (list) => {
    for (const row of list || []) {
      const entity = (row && row.entity) || row || {};
      const item = entity[type] || (type === 'track' ? entity.track_wrapper || entity : null);
      if (item) push(item);
    }
  };
  if (matched.length) matched.forEach((g) => scan(g.data));
  // 某些接口不返回分组名，退化为扫描所有分组里对应实体
  if (!out.length) groups.forEach((g) => scan(g.data));
  return out;
}

function trackFromResource(resource) {
  const entity = (resource && resource.entity) || resource || {};
  if (entity.track_wrapper) {
    const tw = entity.track_wrapper;
    return tw.track || tw.track_info || tw;
  }
  if (entity.track) return entity.track;
  if (entity.name || entity.title) return entity;
  return null;
}

/* ---------------------------------------------------------------- 搜索 */

async function search(keyword, { limit = 50, page = 1 } = {}) {
  const q = String(keyword || '').trim();
  if (!q) return [];
  const size = Math.max(1, Math.min(50, Number(limit) || 50));
  const cursor = String((Math.max(1, Number(page) || 1) - 1) * 20);
  const data = await signed('/luna/pc/search/track', {
    params: { q, cursor, count: String(Math.min(50, size)), search_id: '', search_method: 'input', search_scene: '' },
  });
  return groupItems(data, 'track')
    .slice(0, size)
    .map(mapTrack)
    .filter(Boolean);
}

async function searchExt(keyword, type, { limit = 20, page = 1 } = {}) {
  const q = String(keyword || '').trim();
  if (!q) return { list: [] };
  const kind = type === 'album' ? 'album' : type === 'artist' ? 'artist' : 'playlist';
  const size = Math.max(1, Math.min(50, Number(limit) || 20));
  const cursor = String((Math.max(1, Number(page) || 1) - 1) * 20);
  const data = await signed('/luna/pc/search/' + kind, {
    params: { q, cursor, count: String(Math.min(50, size)), search_id: '', search_method: 'input', search_scene: '' },
  });
  const mapper = kind === 'album' ? mapAlbum : kind === 'artist' ? mapArtist : mapPlaylist;
  return { list: groupItems(data, kind).slice(0, size).map(mapper).filter(Boolean) };
}

async function searchArtists(keyword, opts = {}) {
  const r = await searchExt(keyword, 'artist', opts);
  return r.list;
}

/* ---------------------------------------------------------------- 歌单 / 专辑 / 歌手 */

async function playlistDetailWith(id, { cookie = '', max = 500 } = {}) {
  const pid = String(id || '').trim();
  if (!pid) throw new ProviderError('FAIL', '汽水音乐：歌单编号为空');
  let cursor = '';
  let info = null;
  let total = 0;
  const songs = [];
  const seen = new Set();
  const visited = new Set();
  for (let pageNo = 0; pageNo < 12 && songs.length < max; pageNo++) {
    const data = await signed('/luna/pc/playlist/detail', {
      params: {
        aid: '386088',
        playlist_id: pid,
        cursor,
        count: '50',
        app_name: 'luna_pc',
        device_platform: 'windows',
        version_code: '30030000',
      },
      cookie,
    });
    if (data && data.playlist) {
      info = info || mapPlaylist(data.playlist);
      const count = Number(data.playlist.count_tracks || data.playlist.track_count || 0);
      if (count) total = Math.max(total, count);
    }
    const resources = Array.isArray(data && data.media_resources) ? data.media_resources : [];
    for (const r of resources) {
      const s = mapTrack(trackFromResource(r));
      if (s && !seen.has(s.id)) {
        seen.add(s.id);
        songs.push(s);
      }
    }
    const more = !!(data && data.has_more);
    const next = String((data && data.next_cursor) || '');
    if (!more || !next || visited.has(next) || next === cursor) break;
    visited.add(next);
    cursor = next;
  }
  if (!info) info = { platform: 'qishui', kind: 'playlist', id: pid, name: '汽水音乐歌单', cover: '', creator: '', songCount: total || songs.length, description: '' };
  if (total) info.songCount = Math.max(total, info.songCount || 0);
  return { info, songs: songs.slice(0, max), total: total || songs.length };
}

async function playlistDetail(id) {
  const r = await playlistDetailWith(id, {});
  return r;
}

async function albumSongs(id, metaIn = {}) {
  const aid = String(id || metaIn.id || '').trim();
  if (!aid) throw new ProviderError('FAIL', '汽水音乐：专辑编号为空');
  const data = await signed('/luna/pc/albums/' + encodeURIComponent(aid), { params: { aid: '386088' } });
  const info = mapAlbum(data && data.album_info) || {
    platform: 'qishui',
    id: aid,
    name: metaIn.name || '专辑',
    cover: metaIn.cover || '',
    artist: metaIn.artist || '',
    songCount: 0,
    publishTime: 0,
  };
  if (data && data.album_info && data.album_info.intro) info.description = String(data.album_info.intro);
  const tracks = Array.isArray(data && data.tracks) ? data.tracks : [];
  const songs = tracks
    .map((t) => {
      const withAlbum = t && t.album === undefined ? { ...t, album: data.album_info } : t;
      return mapTrack(withAlbum);
    })
    .filter(Boolean);
  return { info, songs };
}

async function artistSongs(id, metaIn = {}, opts = {}) {
  const aid = String(id || metaIn.id || '').trim();
  if (!aid) throw new ProviderError('FAIL', '汽水音乐：歌手编号为空');
  const sort = opts && opts.sort === 'new' ? 'new' : 'hot';
  const info = {
    platform: 'qishui',
    id: aid,
    name: metaIn.name || '歌手',
    cover: metaIn.cover || '',
    alias: metaIn.alias || '',
    desc: metaIn.desc || '',
    songCount: Number(metaIn.songCount) || 0,
    albumCount: Number(metaIn.albumCount) || 0,
  };
  const detail = signed('/luna/pc/artists/' + encodeURIComponent(aid), { params: { aid: '386088' } }).catch(() => null);
  const tracksPage = signed('/luna/pc/artists/' + encodeURIComponent(aid) + '/tracks', {
    params: { aid: '386088', cursor: '', count: '50' },
  }).catch(() => null);
  const albumPage = sort === 'new'
    ? signed('/luna/pc/artists/' + encodeURIComponent(aid) + '/albums', {
        params: { aid: '386088', cursor: '', count: '50' },
      }).catch(() => null)
    : Promise.resolve(null);
  const [d, tp, ap] = await Promise.all([detail, tracksPage, albumPage]);
  if (d) {
    const mapped = mapArtist(d.artist_info);
    if (mapped) {
      info.name = mapped.name || info.name;
      info.cover = mapped.cover || info.cover;
      info.desc = mapped.desc || info.desc;
      info.songCount = mapped.songCount || info.songCount;
      info.albumCount = mapped.albumCount || info.albumCount;
    }
  }
  let songs = [];
  if (sort === 'new' && ap) {
    // 专辑列表按发行时间倒序，再逐张取歌曲（最多 8 张，避免请求过多）
    const albums = (Array.isArray(ap.albums) ? ap.albums : Array.isArray(ap.album_list) ? ap.album_list : [])
      .map(mapAlbum)
      .filter(Boolean)
      .sort((a, b) => (b.publishTime || 0) - (a.publishTime || 0))
      .slice(0, 8);
    for (const al of albums) {
      try {
        const r = await albumSongs(al.id, al);
        songs.push(...r.songs);
      } catch {
        /* 忽略单张专辑失败 */
      }
    }
  }
  if (!songs.length && tp) {
    const list = tp.tracks || tp.track_list || tp.items || [];
    songs = list.map((item) => mapTrack(trackFromResource(item) || item)).filter(Boolean);
  }
  if (!songs.length && d) {
    const hot = d.hot_tracks || d.tracks || [];
    songs = hot.map((item) => mapTrack(trackFromResource(item) || item)).filter(Boolean);
  }
  const seen = new Set();
  songs = songs.filter((s) => (seen.has(s.id) ? false : (seen.add(s.id), true)));
  return { info, songs };
}

/* ---------------------------------------------------------------- 播放地址 */

/** 常见封装/档位映射：汽水网页最高一般是 256kbps AAC m4a，无损/Hi-Res 只在 VIP 客户端出现 */
function tierOfStream(s) {
  const meta = s.meta || {};
  const br = Number(meta.real_bitrate || meta.bitrate || 0) || 0;
  const qname = String(meta.quality || '').toLowerCase();
  const vtype = String(meta.vtype || meta.format || '').toLowerCase();
  const lossless = /^(flac|alac|wav|ape)$/.test(vtype);
  if (lossless) return Number(meta.audio_sample_rate || 0) > 48000 || Number(meta.bit_depth || 16) > 16 ? 'hires' : 'lossless';
  if (/lossless|sq/.test(qname)) return 'lossless';
  if (/hires|hi_res|hi-res/.test(qname)) return 'hires';
  if (/highest|exhigh|ex_high/.test(qname) || br >= 200000) return 'exhigh';
  if (/higher|high/.test(qname) || br >= 100000) return 'higher';
  return 'standard';
}

function parseVideoModel(tp) {
  let vm = tp && tp.video_model;
  for (let i = 0; i < 3 && typeof vm === 'string'; i++) {
    try {
      vm = JSON.parse(vm);
    } catch {
      vm = null;
    }
  }
  if (!vm || typeof vm !== 'object') return [];
  const list = Array.isArray(vm.video_list) ? vm.video_list : Array.isArray(vm.videoList) ? vm.videoList : [];
  const out = [];
  for (const v of list) {
    const url = v.main_url || v.main_play_url || v.backup_url || v.backup_play_url || v.url;
    if (!url || !/^https?:\/\//i.test(url)) continue;
    let meta = v.video_meta || {};
    if (typeof meta === 'string') {
      try {
        meta = JSON.parse(meta);
      } catch {
        meta = {};
      }
    }
    // 加密音频（CENC / spade）没有密钥时无法直接播放，跳过
    const enc = v.encrypt_info || v.EncryptInfo || meta.encrypt_info;
    if (enc && (enc.spade_a || enc.key_id || enc.encrypt_type || enc.EncryptType)) continue;
    out.push({ url, backup: v.backup_url || v.backup_play_url || '', meta, tier: tierOfStream({ meta }) });
  }
  return out;
}

async function resolveUrl(song, opts = {}) {
  const id = String(song.id || '').trim();
  if (!id) throw new ProviderError('FAIL', '汽水音乐：无效的歌曲编号');
  const requested = opts.quality && opts.quality !== 'auto' && ladder('qishui', opts.quality).includes(opts.quality) ? opts.quality : 'auto';
  let streams = [];
  let lastErr = null;

  // 已登录时优先走客户端取链（音质更全）；失败或无权限时回退公开 SEO 接口
  if (opts.cookie) {
    try {
      const body = await signed('/luna/pc/track_v2', {
        params: { aid: '386088', app_name: 'luna_pc', device_platform: 'windows', version_code: '30030000' },
        payload: { track_id: id, media_type: 'track', queue_type: 'favorite_track_playlist', scene_name: 'library' },
        cookie: opts.cookie,
      });
      const tp = (body && body.track_player) || (body && body.seo_track && body.seo_track.track_player) || {};
      streams = parseVideoModel(tp);
    } catch (e) {
      lastErr = e;
    }
  }
  if (!streams.length) {
    try {
      const body = await seoTrack(id);
      const tp = (body && body.track_player) || (body && body.seo_track && body.seo_track.track_player) || {};
      streams = parseVideoModel(tp);
    } catch (e) {
      lastErr = e;
    }
  }
  if (!streams.length) {
    throw new ProviderError(
      'VIP',
      (lastErr && lastErr.message && lastErr.code !== 'VIP') ? lastErr.message : '汽水音乐：这首歌曲暂时没有可播放的音源（可能需要 VIP 或受版权保护）'
    );
  }
  const available = ladder('qishui', 'auto').filter((t) => streams.some((s) => s.tier === t));
  if (!available.length) available.push(streams[0].tier);
  const eff = effectiveTier('qishui', requested, available);
  const effRank = rankOf('qishui', eff);
  const pick =
    streams
      .filter((s) => rankOf('qishui', s.tier) <= effRank)
      .sort((a, b) => rankOf('qishui', b.tier) - rankOf('qishui', a.tier) || Number((b.meta && b.meta.bitrate) || 0) - Number((a.meta && a.meta.bitrate) || 0))[0] ||
    streams.sort((a, b) => rankOf('qishui', b.tier) - rankOf('qishui', a.tier))[0];
  const tier = pick.tier;
  const target = requested === 'auto' ? eff : requested;
  const bitrate = Number((pick.meta && (pick.meta.real_bitrate || pick.meta.bitrate)) || 0);
  const rateText = bitrate > 0 ? (bitrate >= 1000 ? Math.round(bitrate / 1000) + 'kbps' : Math.round(bitrate) + 'kbps') : '';
  const ext = /flac/i.test(String((pick.meta && pick.meta.vtype) || '')) ? 'flac' : 'm4a';
  const tierNames = { standard: '标准', higher: '较高', exhigh: '极高', lossless: '无损', hires: 'Hi-Res' };
  const codec = String((pick.meta && (pick.meta.vtype || pick.meta.codec_type)) || 'm4a').toUpperCase();
  return {
    url: pick.url,
    ext,
    qualityTier: tier,
    quality: `${tierNames[tier] || tier}${rateText ? ' · ' + rateText : ''}`,
    qualityDetail: `${codec}${rateText ? ' · ' + rateText : ''}${(pick.meta && pick.meta.audio_sample_rate) ? ' · ' + pick.meta.audio_sample_rate + 'Hz' : ''}`,
    requestedTier: target,
    fallback: tier !== target,
    topTier: available[0] || tier,
    available,
    headers: { Referer: 'https://www.qishui.com/', 'User-Agent': BROWSER_UA },
  };
}

/* ---------------------------------------------------------------- 歌词 */

/** 汽水歌词是 KRC 逐字格式：[起始ms,时长ms]<字偏移,字时长,?>字... 转成软件统一的 LRC */
function krcToLrc(raw) {
  const out = [];
  const lines = String(raw || '').split(/\r?\n/);
  for (const line of lines) {
    const m = line.match(/^\s*\[(\d+),(\d+)\](.*)$/);
    if (!m) continue;
    const start = Number(m[1]);
    const text = String(m[3] || '').replace(/<\d+,\d+(?:,\d+)?>/g, '').trim();
    if (!text) continue;
    const sec = Math.max(0, start / 1000);
    const mm = Math.floor(sec / 60);
    const ss = (sec - mm * 60).toFixed(2).padStart(5, '0');
    out.push(`[${String(mm).padStart(2, '0')}:${ss}]${text}`);
  }
  return out.join('\n');
}

function lrcToLrc(raw) {
  return String(raw || '')
    .split(/\r?\n/)
    .filter((l) => /^\s*\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]/.test(l) && l.replace(/\[[^\]]*\]/g, '').trim())
    .join('\n');
}

async function lyric(song) {
  const id = String(song.id || '').trim();
  if (!id) return { lrc: '', tlyric: '' };
  let body;
  try {
    body = await seoTrack(id);
  } catch {
    return { lrc: '', tlyric: '' };
  }
  const ly = (body && body.lyric) || {};
  let lrc = '';
  const content = String(ly.content || '');
  if (/^\s*\[\d+,\d+\]/m.test(content)) lrc = krcToLrc(content);
  else lrc = lrcToLrc(content);
  if (!lrc && body && body.seo_track && body.seo_track.track && body.seo_track.track.vocal === 2) {
    return { lrc: '', tlyric: '' };
  }
  let tlyric = '';
  try {
    const translations = ly.translations || {};
    const langTrans = ly.lang_translations || {};
    const cn = (translations && translations.cn) || (langTrans && langTrans.CHINESE && langTrans.CHINESE.content) || '';
    if (cn) tlyric = /^\s*\[\d+,\d+\]/m.test(String(cn)) ? krcToLrc(cn) : lrcToLrc(cn);
  } catch {
    /* ignore */
  }
  return { lrc, tlyric };
}

/* ---------------------------------------------------------------- 每日推荐（听歌偏好推荐流） */

async function dailyRecommend(cookie) {
  if (!cookie) throw new ProviderError('FAIL', '请先关联汽水音乐账号');
  const body = await signed('/luna/pc/feed/song-tab', {
    params: { aid: '386088', app_name: 'luna_pc', device_platform: 'windows', version_code: '30030000' },
    payload: {
      played_media: [],
      did_first_use_time: Date.now(),
      is_first_request: true,
      is_did_first_request: true,
      feed_counts: { mix_session_count: 0 },
    },
    cookie,
  });
  const items = Array.isArray(body && body.items) ? body.items : [];
  const songs = [];
  const seen = new Set();
  for (const it of items) {
    const entity = (it && it.entity) || it;
    const s = mapTrack(trackFromResource(entity) || entity);
    if (s && !seen.has(s.id)) {
      seen.add(s.id);
      songs.push(s);
    }
  }
  return { songs: songs.slice(0, 40) };
}

/* ---------------------------------------------------------------- 账号辅助（供 accounts.js 调用） */

function normalProfile(body) {
  const info = (body && (body.my_info || body.user || body.user_info || body.profile)) || body || {};
  const user = info.user || info;
  const vipType = Number(info.vip_type || user.vip_type || 0) || 0;
  const svip = !!(info.is_svip || info.svip || vipType >= 2);
  const vip = svip || !!(info.is_vip || info.vip || vipType === 1 || info.vip_status === 1);
  return {
    uid: String(info.id || info.user_id || user.id || user.user_id || info.uid || ''),
    nickname: String(info.nickname || info.name || user.nickname || user.name || '汽水音乐用户'),
    avatar: imageURL(info.medium_avatar_url || info.large_avatar_url || info.avatar_url || info.avatar || user.medium_avatar_url || user.avatar),
    vip,
    svip,
    vipLabel: svip ? 'SVIP' : vip ? 'VIP' : '',
  };
}

async function me(cookie) {
  const body = await signed('/luna/pc/me', { params: { aid: '386088' }, cookie });
  const p = normalProfile(body);
  if (!p.uid) throw new ProviderError('FAIL', '汽水音乐：读取账号信息失败，请检查 Cookie 是否有效');
  return p;
}

async function userPlaylists(cookie) {
  const lists = [];
  const seen = new Set();
  let cursor = '';
  const visited = new Set();
  for (let i = 0; i < 8; i++) {
    const body = await signed('/luna/pc/me/playlist', {
      params: { aid: '386088', iid: '27960026095955', version_code: '30020100', cursor, count: '50' },
      cookie,
    });
    const rows = Array.isArray(body && body.playlists) ? body.playlists : [];
    for (const row of rows) {
      const p = mapPlaylist(row);
      if (!p || seen.has(p.id)) continue;
      seen.add(p.id);
      lists.push({
        platform: 'qishui',
        kind: 'playlist',
        id: p.id,
        name: p.name,
        cover: p.cover,
        count: p.songCount,
        creator: p.creator,
        mine: true,
        special: !!p.special,
      });
    }
    const more = !!(body && body.has_more);
    const next = String((body && body.next_cursor) || '');
    if (!more || !next || visited.has(next)) break;
    visited.add(next);
    cursor = next;
  }
  // 星标/「我喜欢的音乐」固定放最前
  lists.sort((a, b) => (b.special ? 1 : 0) - (a.special ? 1 : 0));
  return lists;
}

async function userPlaylistSongs(cookie, id, { page = 1, pageSize = 500 } = {}) {
  const pg = Math.max(1, Number(page) || 1);
  const ps = Math.min(500, Math.max(1, Number(pageSize) || 500));
  const r = await playlistDetailWith(id, { cookie, max: ps });
  return {
    platform: 'qishui',
    playlist: r.info,
    songs: r.songs,
    total: r.total,
    page: pg,
    more: r.songs.length < r.total,
  };
}

async function likedSet(cookie) {
  const ids = new Set();
  let cursor = '';
  const visited = new Set();
  for (let i = 0; i < 5; i++) {
    const body = await signed('/luna/pc/me/collection/mixed', {
      params: { aid: '386088', app_name: 'luna_pc', device_platform: 'windows', version_code: '30030000', cursor, count: '100', item_types: 'track' },
      cookie,
    }).catch(() => null);
    if (!body) break;
    const rows = body.mixed_collections || body.collections || body.items || [];
    if (!Array.isArray(rows)) break;
    for (const row of rows) {
      const t = (row && (row.track || (row.track_wrapper && row.track_wrapper.track) || (row.entity && row.entity.track))) || row;
      const id = t && (t.id != null ? t.id : row && row.item_id);
      if (id != null) ids.add(String(id));
    }
    const more = !!body.has_more;
    const next = String(body.next_cursor || '');
    if (!more || !next || visited.has(next)) break;
    visited.add(next);
    cursor = next;
  }
  return ids;
}

async function setLike(cookie, trackId, like) {
  const path = like ? '/luna/pc/me/collection/track' : '/luna/pc/me/collection/track/delete';
  await signed(path, {
    params: { aid: '386088', app_name: 'luna_pc', device_platform: 'windows', version_code: '30030000' },
    payload: { track_ids: [String(trackId)] },
    cookie,
  });
  return true;
}

module.exports = {
  meta,
  signed,
  search,
  searchExt,
  searchArtists,
  playlistDetail,
  playlistDetailWith,
  albumSongs,
  artistSongs,
  resolveUrl,
  lyric,
  dailyRecommend,
  mapTrack,
  mapPlaylist,
  mapAlbum,
  mapArtist,
  imageURL,
  krcToLrc,
  me,
  userPlaylists,
  userPlaylistSongs,
  likedSet,
  setLike,
};