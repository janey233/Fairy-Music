'use strict';

/**
 * Apple Music 适配器（v5.40，受限能力）
 *  - 通过苹果公开的 iTunes Search / Lookup 接口搜索歌曲、专辑、歌手，并获取 30 秒试听片段（previewUrl）。
 *  - Apple Music 完整曲目由 FairPlay DRM 保护，需要 MusicKit 开发者令牌 + 订阅账号 + Widevine/FairPlay CDM，
 *    Electron 默认不带这类 CDM，因此第三方客户端无法像网易云那样直接解析整曲；本适配器只提供搜索与试听。
 *  - 无需登录账号：在登录弹窗里点「启用 Apple Music 试听」即可把平台显示在侧栏。
 */
const { ProviderError, normalizeCover } = require('./util');

const meta = { id: 'apple', name: 'Apple Music', color: '#fa2d48' };
// 中国大陆区 Apple 曲库对公开搜索接口返回很少，港区/台区曲库对华语歌曲覆盖最全
const COUNTRY = 'hk';

function pfetch() {
  try {
    const { net } = require('electron');
    if (net && typeof net.fetch === 'function') return (input, init) => net.fetch(input, init);
  } catch {
    /* Node 环境 */
  }
  return fetch;
}

async function itunes(path, params, timeout = 12000) {
  const q = new URLSearchParams(Object.assign({ country: COUNTRY, lang: 'zh_cn' }, params || {})).toString();
  const url = 'https://itunes.apple.com' + path + (q ? '?' + q : '');
  const f = pfetch();
  let res;
  try {
    res = await f(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(timeout) });
  } catch {
    throw new ProviderError('FAIL', 'Apple Music 曲库暂时无法连接，请检查网络后重试');
  }
  const text = await res.text();
  if (!res.ok) throw new ProviderError('FAIL', `Apple Music 曲库请求失败（HTTP ${res.status}）`);
  let j;
  try {
    j = JSON.parse(text);
  } catch {
    throw new ProviderError('FAIL', 'Apple Music 曲库返回异常，请稍后重试');
  }
  return Array.isArray(j && j.results) ? j.results : [];
}

function hiResArt(url) {
  return normalizeCover(String(url || '').replace(/\/\d+x\d+bb\.(jpg|png)$/i, '/600x600bb.$1'));
}

function mapTrack(t) {
  if (!t || !t.trackId) return null;
  // 过滤掉 Apple 曲库里的 MV / 非歌曲条目，只保留可试听的音频
  if (t.kind && t.kind !== 'song' && t.wrapperType !== 'track') return null;
  return {
    uid: `apple:${t.trackId}`,
    platform: 'apple',
    id: String(t.trackId),
    title: t.trackName || '未知歌曲',
    artist: t.artistName || '未知歌手',
    album: t.collectionName || '',
    cover: hiResArt(t.artworkUrl100 || t.artworkUrl60 || t.artworkUrl30),
    duration: Math.round(Number(t.trackTimeMillis || 0) / 1000) || 0,
    vip: false,
    extra: { preview: true, hasPreview: !!t.previewUrl, albumId: t.collectionId ? String(t.collectionId) : '' },
    url: t.trackViewUrl || `https://music.apple.com/cn/song/${t.trackId}`,
  };
}

function mapAlbum(a) {
  if (!a || !a.collectionId) return null;
  return {
    platform: 'apple',
    id: String(a.collectionId),
    name: a.collectionName || '未知专辑',
    cover: hiResArt(a.artworkUrl100 || a.artworkUrl60),
    artist: a.artistName || '未知歌手',
    songCount: Number(a.trackCount || 0) || 0,
    publishTime: a.releaseDate ? new Date(a.releaseDate).getTime() || 0 : 0,
  };
}

function mapArtist(a) {
  if (!a || !a.artistId) return null;
  return {
    platform: 'apple',
    id: String(a.artistId),
    name: a.artistName || '未知歌手',
    cover: '',
    alias: '',
    desc: a.primaryGenreName ? String(a.primaryGenreName) : '',
    songCount: 0,
    albumCount: 0,
    playCount: 0,
  };
}

/* ---------------------------------------------------------------- 搜索 */

async function search(keyword, { limit = 50, page = 1 } = {}) {
  const q = String(keyword || '').trim();
  if (!q) return [];
  const size = Math.max(1, Math.min(200, Number(limit) || 50));
  const offset = Math.max(0, (Math.max(1, Number(page) || 1) - 1) * size);
  const p = { term: q, media: 'music', entity: 'song', limit: String(size) };
  if (offset > 0 && offset + size <= 200) p.offset = String(offset);
  const rows = await itunes('/search', p);
  return rows.map(mapTrack).filter(Boolean);
}

async function searchExt(keyword, type, { limit = 20, page = 1 } = {}) {
  const q = String(keyword || '').trim();
  if (!q) return { list: [] };
  if (type === 'playlist') {
    // iTunes 公开搜索接口不提供 Apple Music 歌单检索
    return { list: [], unsupported: true };
  }
  const kind = type === 'album' ? 'album' : 'artist';
  const size = Math.max(1, Math.min(100, Number(limit) || 20));
  const p = {
    term: q,
    media: type === 'artist' ? 'music' : 'music',
    entity: type === 'artist' ? 'musicArtist' : 'album',
    limit: String(size),
  };
  const rows = await itunes('/search', p);
  const list = rows.map(kind === 'album' ? mapAlbum : mapArtist).filter(Boolean);
  return { list };
}

async function searchArtists(keyword, opts = {}) {
  const r = await searchExt(keyword, 'artist', opts);
  return r.list;
}

/* ---------------------------------------------------------------- 详细内容 */

async function playlistDetail(id) {
  throw new ProviderError('FAIL', 'Apple Music 公开接口不支持读取歌单，请使用搜索与专辑试听');
}

async function albumSongs(id, metaIn = {}) {
  const aid = String(id || metaIn.id || '').trim();
  if (!aid) throw new ProviderError('FAIL', 'Apple Music：专辑编号为空');
  const rows = await itunes('/lookup', { id: aid, entity: 'song', limit: '200' });
  const col = rows.find((r) => r && r.wrapperType === 'collection' && String(r.collectionId) === aid) || rows.find((r) => r && r.wrapperType === 'collection');
  const info = mapAlbum(col) || {
    platform: 'apple',
    id: aid,
    name: metaIn.name || '专辑',
    cover: metaIn.cover || '',
    artist: metaIn.artist || '',
    songCount: 0,
    publishTime: 0,
  };
  const songs = rows
    .filter((r) => r && (r.wrapperType === 'track' || r.kind === 'song'))
    .map((t) => mapTrack(col ? { ...t, collectionName: t.collectionName || (col && col.collectionName), artworkUrl100: t.artworkUrl100 || (col && col.artworkUrl100) } : t))
    .filter(Boolean);
  return { info, songs };
}

function releaseTs(s) {
  const t = Date.parse(String(s || ''));
  return Number.isFinite(t) ? t : 0;
}

async function artistSongs(id, metaIn = {}, opts = {}) {
  const aid = String(id || metaIn.id || '').trim();
  const sort = opts && opts.sort === 'new' ? 'new' : 'hot';
  const info = {
    platform: 'apple',
    id: aid,
    name: metaIn.name || '歌手',
    cover: metaIn.cover || '',
    alias: metaIn.alias || '',
    desc: metaIn.desc || '',
    songCount: Number(metaIn.songCount) || 0,
    albumCount: Number(metaIn.albumCount) || 0,
  };
  let songs = [];
  let rows = [];
  if (sort === 'new') {
    try {
      // 先取该歌手最新发行的专辑，再逐张取歌，保证「最新」排序准确
      const rows = await itunes('/lookup', { id: aid, entity: 'album', limit: '25', sort: 'recent' });
      const albums = rows
        .filter((r) => r && r.wrapperType === 'collection' && r.collectionId)
        .map(mapAlbum)
        .filter(Boolean)
        .sort((a, b) => (b.publishTime || 0) - (a.publishTime || 0))
        .filter((al, i, arr) => arr.findIndex((x) => x.name === al.name) === i)
        .slice(0, 4);
      const seen = new Set();
      for (const al of albums) {
        try {
          const r = await albumSongs(al.id, al);
          for (const s of r.songs) {
            if (s && !seen.has(s.id)) {
              seen.add(s.id);
              songs.push(s);
            }
          }
        } catch {
          /* 忽略单张专辑失败 */
        }
      }
    } catch {
      songs = [];
    }
  }
  if (!songs.length) {
    try {
      rows = await itunes('/lookup', { id: aid, entity: 'song', limit: '100' });
    } catch {
      rows = [];
    }
    songs = rows.filter((r) => r && (r.wrapperType === 'track' || r.kind === 'song')).map((t) => mapTrack(t)).filter(Boolean);
  }
  if (!songs.length && info.name && !/^歌手$/.test(info.name)) {
    try {
      const fallback = await itunes('/search', { term: info.name, media: 'music', entity: 'song', attribute: 'artistTerm', limit: '100' });
      const lower = info.name.toLowerCase();
      songs = fallback.map(mapTrack).filter((s) => s && String(s.artist).toLowerCase().includes(lower));
    } catch {
      /* ignore */
    }
  }
  const seen = new Set();
  songs = songs.filter((s) => (seen.has(s.id) ? false : (seen.add(s.id), true)));
  return { info, songs: songs.slice(0, 100) };
}

/* ---------------------------------------------------------------- 播放（30 秒试听） */

async function resolveUrl(song) {
  const id = String(song.id || '').trim();
  if (!id) throw new ProviderError('FAIL', 'Apple Music：无效的歌曲编号');
  let url = '';
  try {
    const rows = await itunes('/lookup', { id, entity: 'song' });
    const hit = rows.find((r) => r && String(r.trackId) === id) || rows.find((r) => r && r.previewUrl);
    url = (hit && hit.previewUrl) || '';
  } catch (e) {
    // 曲库暂时不可达时直接抛出可读的错误
    if (e instanceof ProviderError) throw e;
  }
  if (!url) {
    throw new ProviderError('VIP', 'Apple Music 完整歌曲受 FairPlay DRM 保护，只能播放 30 秒试听；这首歌目前没有可用的试听片段');
  }
  return {
    url,
    ext: 'm4a',
    qualityTier: 'preview',
    quality: '试听 · 30 秒',
    qualityDetail: 'AAC 256kbps · 30s',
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

/* ---------------------------------------------------------------- 账号辅助（免登录，启用即用） */

async function me() {
  return { uid: 'apple', nickname: 'Apple Music 试听', avatar: '', vip: false, svip: false, vipLabel: '' };
}

async function userPlaylists() {
  return [];
}

async function userPlaylistSongs() {
  return { platform: 'apple', playlist: null, songs: [], total: 0, page: 1, more: false };
}

module.exports = {
  meta,
  search,
  searchExt,
  searchArtists,
  playlistDetail,
  albumSongs,
  artistSongs,
  resolveUrl,
  lyric,
  mapSong: mapTrack,
  me,
  userPlaylists,
  userPlaylistSongs,
};