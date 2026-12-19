'use strict';

/**
 * Spotify 适配器（v5.40，受限能力）
 *  - 使用 Spotify 官方 Web API（Client Credentials 或用户 Access Token）。
 *  - 官方 API 只返回 30 秒 preview_url，完整音频受 DRM 保护，无法像网易云那样直接解析整曲。
 *  - 凭证通过登录弹窗粘贴：client_id=...; client_secret=...（应用凭证）或 access_token=...（用户令牌，可读取「我的歌单」）。
 */
const { ProviderError, normalizeCover } = require('./util');

const meta = { id: 'spotify', name: 'Spotify', color: '#1ed760' };
const API = 'https://api.spotify.com/v1';
const TOKEN_URL = 'https://accounts.spotify.com/api/token';

function pfetch() {
  try {
    const { net } = require('electron');
    if (net && typeof net.fetch === 'function') return (input, init) => net.fetch(input, init);
  } catch {
    /* Node 环境 */
  }
  return fetch;
}

function netErr(e) {
  const raw = String((e && (e.message || e.cause?.message || e.code)) || '');
  if (/fetch failed|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|connect|socket|aborted|timeout|proxy/i.test(raw)) {
    return new ProviderError('FAIL', 'Spotify 当前无法连接：请确认网络可以访问 Spotify（需要开启可用的网络代理或加速器）');
  }
  return null;
}

function parseCreds(input) {
  const s = String(input || '').trim();
  const out = { clientId: '', clientSecret: '', token: '' };
  if (!s) return out;
  if (/^[A-Za-z0-9_-]{20,}$/.test(s) && s.split('.').length === 3) {
    out.token = s;
    return out;
  }
  // 支持 key=value; key=value / JSON / client_id:secret
  try {
    if (s.startsWith('{')) {
      const j = JSON.parse(s);
      out.clientId = String(j.client_id || j.clientId || '');
      out.clientSecret = String(j.client_secret || j.clientSecret || '');
      out.token = String(j.access_token || j.accessToken || j.token || '');
      return out;
    }
  } catch {
    /* 继续按 key=value 解析 */
  }
  for (const part of s.split(/[;\n]+/)) {
    const m = part.match(/^\s*([a-zA-Z_]+)\s*[=:]\s*(.+?)\s*$/);
    if (!m) continue;
    const k = m[1].toLowerCase().replace(/[-_]/g, '');
    const v = m[2].trim();
    if (k === 'clientid') out.clientId = v;
    else if (k === 'clientsecret') out.clientSecret = v;
    else if (k === 'accesstoken' || k === 'token' || k === 'bearer') out.token = v.replace(/^Bearer\s+/i, '');
  }
  if (!out.clientId && !out.token) {
    const pair = s.match(/^\s*([A-Za-z0-9]+)\s*[:|]\s*([A-Za-z0-9]+)\s*$/);
    if (pair) {
      out.clientId = pair[1];
      out.clientSecret = pair[2];
    }
  }
  return out;
}

const tokenCache = new Map(); // key: clientId:secret -> { token, exp }
const tokenPending = new Map();

async function appToken(creds) {
  if (creds.token) return creds.token;
  if (!creds.clientId || !creds.clientSecret) {
    throw new ProviderError('FAIL', 'Spotify 需要先在登录弹窗中填入 client_id 与 client_secret（或 access_token）');
  }
  const key = creds.clientId + ':' + creds.clientSecret;
  const hit = tokenCache.get(key);
  if (hit && hit.exp > Date.now() + 30000) return hit.token;
  if (tokenPending.has(key)) return tokenPending.get(key);
  const task = (async () => {
    const f = pfetch();
    let res;
    try {
      res = await f(TOKEN_URL, {
        method: 'POST',
        headers: {
          Authorization: 'Basic ' + Buffer.from(creds.clientId + ':' + creds.clientSecret).toString('base64'),
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: 'grant_type=client_credentials',
      });
    } catch (e) {
      throw netErr(e) || new ProviderError('FAIL', 'Spotify：获取访问令牌失败');
    }
    const text = await res.text();
    let j = null;
    try {
      j = JSON.parse(text);
    } catch {
      /* ignore */
    }
    if (!res.ok || !j || !j.access_token) {
      const msg = (j && (j.error_description || j.error)) || '';
      throw new ProviderError('FAIL', `Spotify 凭证无效或已过期${msg ? '：' + msg : ''}`);
    }
    const ttl = Number(j.expires_in || 3600) * 1000;
    tokenCache.set(key, { token: j.access_token, exp: Date.now() + ttl });
    return j.access_token;
  })();
  tokenPending.set(key, task);
  try {
    return await task;
  } finally {
    tokenPending.delete(key);
  }
}

async function api(path, creds, { timeout = 15000 } = {}) {
  const token = await appToken(creds);
  const f = pfetch();
  let res;
  try {
    res = await f(API + path, {
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
      signal: AbortSignal.timeout(timeout),
    });
  } catch (e) {
    throw netErr(e) || new ProviderError('FAIL', 'Spotify：请求超时或网络异常');
  }
  const text = await res.text();
  let j = null;
  try {
    j = text ? JSON.parse(text) : null;
  } catch {
    /* ignore */
  }
  if (res.status === 401) throw new ProviderError('FAIL', 'Spotify 访问令牌已过期，请更新凭证');
  if (res.status === 403) throw new ProviderError('FAIL', 'Spotify：该应用没有访问此内容的权限（个人应用需在 Developer Dashboard 配置）');
  if (res.status === 429) throw new ProviderError('FAIL', 'Spotify 请求过于频繁，请稍后再试');
  if (!res.ok) {
    const msg = (j && j.error && (j.error.message || j.error)) || `HTTP ${res.status}`;
    throw new ProviderError('FAIL', 'Spotify：' + msg);
  }
  return j;
}

/* ---------------------------------------------------------------- 映射 */

function imageOf(images) {
  if (!Array.isArray(images) || !images.length) return '';
  const mid = images.find((i) => i && i.width && i.width >= 300) || images[0];
  return normalizeCover((mid && (mid.url || mid)) || '');
}

function mapTrack(t, albumHint) {
  if (!t || t.type === 'episode' || t.is_local) return null;
  const album = (t.album && t.album !== undefined ? t.album : albumHint) || {};
  return {
    uid: `spotify:${t.id}`,
    platform: 'spotify',
    id: String(t.id),
    title: t.name || '未知歌曲',
    artist: (t.artists || []).map((a) => a && a.name).filter(Boolean).join(' / ') || '未知歌手',
    album: album.name || '',
    cover: imageOf(album.images) || imageOf(t.album && t.album.images),
    duration: Math.round(Number(t.duration_ms || 0) / 1000) || 0,
    vip: false,
    extra: { preview: true, hasPreview: !!t.preview_url },
    url: (t.external_urls && t.external_urls.spotify) || `https://open.spotify.com/track/${t.id}`,
  };
}

function mapAlbum(a) {
  if (!a || !a.id) return null;
  return {
    platform: 'spotify',
    id: String(a.id),
    name: a.name || '未知专辑',
    cover: imageOf(a.images),
    artist: (a.artists || []).map((x) => x && x.name).filter(Boolean).join(' / ') || '未知歌手',
    songCount: Number(a.total_tracks || 0) || 0,
    publishTime: a.release_date ? new Date(a.release_date).getTime() || 0 : 0,
  };
}

function mapPlaylist(p) {
  if (!p || !p.id) return null;
  return {
    platform: 'spotify',
    id: String(p.id),
    name: p.name || '未命名歌单',
    cover: imageOf(p.images),
    creator: (p.owner && (p.owner.display_name || p.owner.id)) || '',
    songCount: Number((p.tracks && p.tracks.total) || 0) || 0,
    description: p.description || '',
  };
}

function mapArtist(a) {
  if (!a || !a.id) return null;
  return {
    platform: 'spotify',
    id: String(a.id),
    name: a.name || '未知歌手',
    cover: imageOf(a.images),
    alias: '',
    desc: (a.genres || []).join(' / '),
    songCount: 0,
    albumCount: 0,
    playCount: Number((a.followers && a.followers.total) || 0) || 0,
  };
}

/* ---------------------------------------------------------------- 搜索 */

function credsOf(opts) {
  return opts && opts.cookie ? parseCreds(opts.cookie) : parseCreds('');
}

async function search(keyword, opts = {}) {
  const q = String(keyword || '').trim();
  if (!q) return [];
  const creds = credsOf(opts);
  const limit = Math.max(1, Math.min(50, Number(opts.limit) || 50));
  const offset = (Math.max(1, Number(opts.page) || 1) - 1) * limit;
  const j = await api(`/search?q=${encodeURIComponent(q)}&type=track&limit=${limit}&offset=${offset}`, creds);
  return ((j && j.tracks && j.tracks.items) || []).map((t) => mapTrack(t)).filter(Boolean);
}

async function searchExt(keyword, type, opts = {}) {
  const q = String(keyword || '').trim();
  if (!q) return { list: [] };
  const creds = credsOf(opts);
  const kind = type === 'album' ? 'album' : type === 'artist' ? 'artist' : 'playlist';
  const limit = Math.max(1, Math.min(50, Number(opts.limit) || 20));
  const offset = (Math.max(1, Number(opts.page) || 1) - 1) * limit;
  const j = await api(`/search?q=${encodeURIComponent(q)}&type=${kind}&limit=${limit}&offset=${offset}`, creds);
  const box = (j && j[kind + 's']) || {};
  const items = box.items || [];
  const mapper = kind === 'album' ? mapAlbum : kind === 'artist' ? mapArtist : mapPlaylist;
  return { list: items.map(mapper).filter(Boolean) };
}

async function searchArtists(keyword, opts = {}) {
  const r = await searchExt(keyword, 'artist', opts);
  return r.list;
}

/* ---------------------------------------------------------------- 详细内容 */

async function playlistDetailWith(id, { cookie = '', max = 500 } = {}) {
  const creds = parseCreds(cookie);
  const pid = String(id || '').trim();
  if (!pid) throw new ProviderError('FAIL', 'Spotify：歌单编号为空');
  const info0 = await api(`/playlists/${encodeURIComponent(pid)}`, creds);
  const info = mapPlaylist(info0) || { platform: 'spotify', id: pid, name: 'Spotify 歌单', cover: '', creator: '', songCount: 0, description: '' };
  const songs = [];
  const seen = new Set();
  let offset = 0;
  const total = Number((info0 && info0.tracks && info0.tracks.total) || 0) || 0;
  for (let page = 0; page < 12 && songs.length < max; page++) {
    const j = await api(`/playlists/${encodeURIComponent(pid)}/tracks?limit=50&offset=${offset}`, creds);
    const items = (j && j.items) || [];
    for (const row of items) {
      const t = (row && (row.track || row.item)) || null;
      const s = mapTrack(t, t && t.album);
      if (s && !seen.has(s.id)) {
        seen.add(s.id);
        songs.push(s);
      }
      if (songs.length >= max) break;
    }
    offset += items.length;
    const next = j && j.next;
    if (!items.length || !next) break;
  }
  return { info, songs, total: total || songs.length };
}

async function playlistDetail(id, opts = {}) {
  return playlistDetailWith(id, opts);
}

async function albumSongs(id, metaIn = {}, opts = {}) {
  const creds = credsOf(opts);
  const aid = String(id || metaIn.id || '').trim();
  const info0 = await api(`/albums/${encodeURIComponent(aid)}`, creds);
  const info = mapAlbum(info0) || { platform: 'spotify', id: aid, name: metaIn.name || '专辑', cover: metaIn.cover || '', artist: metaIn.artist || '', songCount: 0, publishTime: 0 };
  const songs = [];
  const seen = new Set();
  let offset = 0;
  for (let page = 0; page < 6; page++) {
    const j = await api(`/albums/${encodeURIComponent(aid)}/tracks?limit=50&offset=${offset}`, creds);
    const items = (j && j.items) || [];
    for (const t of items) {
      const s = mapTrack(t, { name: info.name, images: info0 && info0.images });
      if (s && !seen.has(s.id)) {
        seen.add(s.id);
        songs.push(s);
      }
    }
    offset += items.length;
    if (!items.length || !j || !j.next) break;
  }
  return { info, songs };
}

async function artistSongs(id, metaIn = {}, opts = {}) {
  const creds = credsOf(opts);
  const aid = String(id || metaIn.id || '').trim();
  const info0 = await api(`/artists/${encodeURIComponent(aid)}`, creds).catch(() => null);
  const info = mapArtist(info0) || { platform: 'spotify', id: aid, name: metaIn.name || '歌手', cover: metaIn.cover || '', alias: '', desc: '', songCount: 0, albumCount: 0 };
  const sort = opts && opts.sort === 'new' ? 'new' : 'hot';
  let songs = [];
  if (sort === 'new') {
    const j = await api(`/artists/${encodeURIComponent(aid)}/albums?include_groups=album,single&limit=10&market=US`, creds).catch(() => null);
    const albums = ((j && j.items) || [])
      .slice()
      .sort((a, b) => String(b.release_date || '').localeCompare(String(a.release_date || '')))
      .slice(0, 4);
    for (const al of albums) {
      try {
        const r = await albumSongs(al.id, mapAlbum(al), { cookie: creds.token || '' });
        songs.push(...r.songs);
      } catch {
        /* ignore */
      }
    }
  }
  if (!songs.length) {
    const j = await api(`/artists/${encodeURIComponent(aid)}/top-tracks?market=US`, creds);
    songs = ((j && j.tracks) || []).map((t) => mapTrack(t)).filter(Boolean);
  }
  const seen = new Set();
  songs = songs.filter((s) => (seen.has(s.id) ? false : (seen.add(s.id), true)));
  return { info, songs: songs.slice(0, 100) };
}

/* ---------------------------------------------------------------- 播放（30 秒试听） */

function trackIdFromUrl(url) {
  const m = String(url || '').match(/\/track\/([A-Za-z0-9]+)/);
  return m ? m[1] : '';
}

async function resolveUrl(song, opts = {}) {
  const id = String(song.id || trackIdFromUrl(song.url) || '').trim();
  if (!id) throw new ProviderError('FAIL', 'Spotify：无效的歌曲编号');
  const creds = parseCreds(opts.cookie || '');
  let t = null;
  try {
    t = await api(`/tracks/${encodeURIComponent(id)}`, creds);
  } catch (e) {
    if (e instanceof ProviderError && /无法连接|代理|凭证|令牌/.test(e.message)) throw e;
    // 凭证缺失时仍可用曲目缓存里的试听地址
  }
  const url = t && t.preview_url;
  if (!url) {
    throw new ProviderError('VIP', 'Spotify 完整歌曲受 DRM 保护，官方接口只提供 30 秒试听；这首歌目前没有可用的试听片段');
  }
  return {
    url,
    ext: 'mp3',
    qualityTier: 'preview',
    quality: '试听 · 30 秒',
    qualityDetail: 'MP3 · 128kbps · 30s',
    requestedTier: 'preview',
    fallback: false,
    topTier: 'preview',
    available: ['preview'],
    trial: true,
    headers: {},
  };
}

async function lyric() {
  return { lrc: '', tlyric: '' };
}

/* ---------------------------------------------------------------- 账号辅助 */

function emptyCredsError() {
  return new ProviderError('FAIL', 'Spotify 需要先在登录弹窗中填入 client_id 与 client_secret（或 access_token）');
}

async function me(cookie) {
  const creds = parseCreds(cookie);
  if (!creds.token && (!creds.clientId || !creds.clientSecret)) throw emptyCredsError();
  if (creds.token) {
    try {
      const u = await api('/me', creds);
      if (u && u.id) {
        return {
          uid: String(u.id),
          nickname: String(u.display_name || u.id || 'Spotify 用户'),
          avatar: imageOf(u.images),
          vip: String(u.product || '') === 'premium',
          svip: false,
          vipLabel: String(u.product || '') === 'premium' ? 'Premium' : '',
        };
      }
    } catch (e) {
      // token 可能没有 /me 权限（例如仅搜索令牌），仍校验一下搜索接口
      const probe = await api('/search?q=a&type=track&limit=1', creds).catch(() => null);
      if (!probe) throw e;
    }
  } else {
    await api('/search?q=a&type=track&limit=1', creds);
  }
  return { uid: 'spotify-app', nickname: 'Spotify Web API', avatar: '', vip: false, svip: false, vipLabel: '' };
}

async function userPlaylists(cookie) {
  const creds = parseCreds(cookie);
  if (!creds.token) return [];
  try {
    const out = [];
    const seen = new Set();
    let offset = 0;
    for (let i = 0; i < 4; i++) {
      const j = await api(`/me/playlists?limit=50&offset=${offset}`, creds);
      const items = (j && j.items) || [];
      for (const p of items) {
        const m = mapPlaylist(p);
        if (m && !seen.has(m.id)) {
          seen.add(m.id);
          out.push({ platform: 'spotify', kind: 'playlist', id: m.id, name: m.name, cover: m.cover, count: m.songCount, creator: m.creator, mine: true, special: false });
        }
      }
      offset += items.length;
      if (!items.length || !j || !j.next) break;
    }
    return out;
  } catch (e) {
    if (e instanceof ProviderError && /无法连接|代理|令牌/.test(e.message)) throw e;
    return [];
  }
}

async function userPlaylistSongs(cookie, id, { page = 1, pageSize = 500 } = {}) {
  const r = await playlistDetailWith(id, { cookie, max: Math.min(500, Math.max(1, Number(pageSize) || 500)) });
  return {
    platform: 'spotify',
    playlist: r.info,
    songs: r.songs,
    total: r.total,
    page: Math.max(1, Number(page) || 1),
    more: r.songs.length < r.total,
  };
}

module.exports = {
  meta,
  parseCreds,
  search,
  searchExt,
  searchArtists,
  playlistDetail,
  playlistDetailWith,
  albumSongs,
  artistSongs,
  resolveUrl,
  lyric,
  mapSong: mapTrack,
  me,
  userPlaylists,
  userPlaylistSongs,
};