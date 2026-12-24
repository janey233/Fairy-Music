/**
 * 歌曲 / 队列数据模型纯函数（两端共用模块，首阶段迁移自安卓 src/android/app.js 的高频纯函数）
 */

/** 安卓原 normalizeTrack 函数体：把各来源原始条目统一为内部 Track 数据模型 */
export function normalizeMobileTrack(raw) {
  if (!raw) return null;
  const source = ['local', 'remote', 'netease', 'qq', 'kugou'].includes(raw.source) ? raw.source : 'netease';
  let id = raw.id != null ? String(raw.id) : '';
  if (source !== 'remote' && id.startsWith(source + ':')) id = id.slice(source.length + 1);
  if (!id) return null;
  const uid = source === 'remote' ? String(raw.uid || ('remote:' + id)) : source + ':' + id;
  const artists = raw.ar || raw.artists;
  let artist = raw.artist || '';
  if (!artist && Array.isArray(artists)) artist = artists.map((a) => a && a.name).filter(Boolean).join(' / ');
  if (!artist) artist = '未知歌手';
  const albumObj = raw.al || (raw.album && typeof raw.album === 'object' ? raw.album : null);
  let album = typeof raw.album === 'string' ? raw.album : ((albumObj && albumObj.name) || '未知专辑');
  let cover = raw.cover || raw.picUrl || (albumObj && albumObj.picUrl) || '';
  if (!cover && raw.albumMid) cover = 'https://y.qq.com/music/photo_new/T002R300x300M000' + raw.albumMid + '.jpg';
  if (cover) {
    cover = cover.replace(/^http:\/\//, 'https://').replace(/\{size\}/g, '400');
    if (/music\.126\.net/.test(cover) && !/[?&]param=/.test(cover)) cover += '?param=300y300';
  }
  const duration = Number(raw.duration != null ? raw.duration : (raw.dt || 0)) || 0;
  const title = String(raw.title || raw.name || '未知歌曲');
  const t = {
    id, source, uid,
    title, artist: String(artist), album: String(album || '未知专辑'),
    cover, url: (source === 'local' || raw.downloaded) ? (raw.url || '') : '',
    duration, fee: raw.fee, downloaded: !!raw.downloaded
  };
  if (raw.albumId != null) t.albumId = raw.albumId;
  else if (albumObj && albumObj.id != null) t.albumId = albumObj.id;
  ['mid', 'hash', 'hqHash', 'mediaMid', 'strMediaMid', 'albumMid', 'payPlay'].forEach((k) => {
    if (raw[k] != null && raw[k] !== '') t[k] = raw[k];
  });
  return t;
}

/** 安卓原 cleanTrack 函数体：生成可安全持久化 / 入原生播放器的精简曲目对象（去除 base64 data: 封面） */
export function cleanMobileTrack(t) {
  if (!t) return null;
  const local = t.source === 'local';
  const out = {
    id: t.id, source: t.source, uid: t.uid,
    title: t.title, artist: t.artist, album: t.album,
    cover: local && t.cover && t.cover.startsWith('data:') ? '' : (t.cover || ''),
    url: (local || t.downloaded) ? (t.url || '') : '',
    duration: Number(t.duration) || 0,
    fee: t.fee,
    downloaded: !!t.downloaded,
    albumId: t.albumId
  };
  ['mid', 'hash', 'hqHash', 'mediaMid', 'strMediaMid', 'albumMid', 'payPlay'].forEach((k) => {
    if (t[k] != null && t[k] !== '') out[k] = t[k];
  });
  return out;
}

/** 安卓原 splitKgFilename 函数体：拆分酷狗 "歌手 - 歌名" 文件名 */
export function splitKugouFilename(filename, fallbackArtist = '') {
  const full = String(filename || '').trim();
  const idx = full.indexOf(' - ');
  if (idx > 0) return { artist: full.slice(0, idx).trim() || fallbackArtist, title: full.slice(idx + 3).trim() || full };
  return { artist: fallbackArtist || '未知歌手', title: full || '未知歌曲' };
}
