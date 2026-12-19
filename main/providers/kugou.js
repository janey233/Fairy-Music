'use strict';

const crypto = require('node:crypto');
const { json, request } = require('./http');
const { ProviderError, normalizeCover } = require('./util');
const { effectiveTier, ladder, isTier } = require('../quality');

const meta = { id: 'kugou', name: '酷狗音乐', color: '#2f8fff' };

const HEADERS = { Referer: 'https://www.kugou.com/' };

function mapSong(x) {
  const hash = x.FileHash || x.Hash || '';
  return {
    uid: `kugou:${hash}`,
    platform: 'kugou',
    id: hash,
    title: x.SongName || x.FileName || '未知歌曲',
    artist: (x.SingerName || '').replace(/、/g, ' / ') || '未知歌手',
    album: x.AlbumName || '',
    cover: normalizeCover(x.Image || x.AlbumImage || '', ''),
    duration: x.Duration || 0,
    vip: x.PayType ? x.PayType >= 2 && Number(x.Privilege) !== 10 && Number(x.Privilege) !== 8 : false,
    extra: { albumId: x.AlbumID, mixSongId: x.MixSongID },
    url: `https://www.kugou.com/song/#hash=${hash}&album_id=${x.AlbumID}`,
  };
}

async function search(keyword, { limit = 50, page = 1 } = {}) {
  const size = Math.max(1, Math.min(50, Number(limit) || 50));
  const data = await json(
    `https://songsearch.kugou.com/song_search_v2?keyword=${encodeURIComponent(keyword)}&page=${Math.max(1, Number(page) || 1)}&pagesize=${size}&platform=WebFilter&filter=2&iscorrection=1&privilege_filter=0`,
    { headers: HEADERS }
  );
  const lists = data?.data?.lists || [];
  const seen = new Set();
  return lists
    .filter((x) => x.FileHash && !seen.has(x.FileHash) && seen.add(x.FileHash))
    .map(mapSong);
}

/** 从 Cookie 中解析酷狗登录凭据 */
function parseCookie(raw = '') {
  const map = {};
  String(raw)
    .split(/;\s*/)
    .forEach((kv) => {
      const i = kv.indexOf('=');
      if (i > 0) map[kv.slice(0, i).trim()] = kv.slice(i + 1).trim();
    });
  const userid = map.userid || map.UserId || map.KugooID || '';
  const token = map.t || map.token || '';
  return { userid: /^\d+$/.test(userid) ? userid : '', token, raw: String(raw || '').trim() };
}

/** 查询一首歌在酷狗的各档位哈希（128 / 320 / 无损 SQ） */
const infoCache = new Map();
async function qualityHashes(song) {
  const key = `${song.id}|${song.extra && song.extra.albumId ? song.extra.albumId : ''}`;
  const hit = infoCache.get(key);
  if (hit && Date.now() - hit.ts < 30 * 60 * 1000) return hit.data;
  const data = { 128: song.id, 320: '', sq: '', sqSize: 0, has320: false, hasSq: false };
  try {
    const albumId = (song.extra && song.extra.albumId) || '';
    const info = await json(
      `https://mobiles.kugou.com/api/v5/song/info?hash=${encodeURIComponent(song.id)}${albumId ? `&album_id=${albumId}` : ''}`,
      { headers: { Referer: 'https://m.kugou.com/' } }
    );
    const ex = info?.data?.extra || {};
    if (ex['320hash']) { data['320'] = String(ex['320hash']); data.has320 = true; }
    if (ex.sqhash) { data.sq = String(ex.sqhash); data.hasSq = true; data.sqSize = Number(ex.sqfilesize) || 0; }
  } catch { /* 取不到高品哈希时退回 128 */ }
  infoCache.set(key, { ts: Date.now(), data });
  return data;
}

async function playInfo(hash, cookie) {
  const data = await json(
    `https://m.kugou.com/app/i/getSongInfo.php?cmd=playInfo&hash=${encodeURIComponent(hash)}`,
    { headers: { Referer: 'https://m.kugou.com/', ...(cookie ? { Cookie: cookie } : {}) } }
  );
  return data;
}

const TIER_LABEL = { lossless: '无损 FLAC', high: '高品 320kbps', standard: '标准 128kbps' };

async function resolveUrl(song, opts = {}) {
  const requested = opts.quality && opts.quality !== 'auto' && isTier('kugou', opts.quality) ? opts.quality : 'auto';
  const cookie = opts.cookie || '';
  const hashes = await qualityHashes(song);
  // 探测：这首歌在酷狗能拿到的档位（无损 SQ / 高品 320 / 标准 128）
  const available = ['standard'];
  if (hashes.has320) available.push('high');
  if (hashes.hasSq) available.push('lossless');
  const eff = effectiveTier('kugou', requested, available);
  const target = requested === 'auto' ? eff : requested;

  // 档位 → 候选哈希（不高于 eff，从高到低依次尝试）
  const candidates = [];
  for (const tier of ladder('kugou', eff)) {
    const hash = tier === 'lossless' ? hashes.sq : tier === 'high' ? hashes['320'] : hashes['128'];
    if (hash && !candidates.some((c) => c.hash === hash)) candidates.push({ tier, hash });
  }

  let lastErr = '';
  /* 酷狗在无权限时会把高品 / 无损哈希静默回落成 128K MP3，所以必须按返回的扩展名与实际码率判定真实档位 */
  let best = null;
  const rank = (t) => (t === 'lossless' ? 3 : t === 'high' ? 2 : 1);
  for (const c of candidates) {
    try {
      const data = await playInfo(c.hash, cookie);
      if (!data || !data.url) {
        lastErr = String(data?.error || data?.errcode || '');
        continue;
      }
      const ext = String(data.extName || (c.tier === 'lossless' ? 'flac' : 'mp3')).toLowerCase();
      const bitRate = Number(data.bitRate) || 0;
      let actual;
      if (ext === 'flac' || ext === 'ape' || ext === 'wav') actual = 'lossless';
      else if (bitRate >= 300) actual = 'high';
      else actual = 'standard';
      const candidate = { data, ext, bitRate, actual };
      if (!best || rank(actual) > rank(best.actual)) best = candidate;
      // 返回的实际档位与请求的哈希档位一致时，就是能拿到的最好结果
      if (actual === c.tier) {
        best = candidate;
        break;
      }
      // 实际档位高于该哈希标注的档位（少见），也直接采用
      if (rank(actual) > rank(c.tier)) {
        best = candidate;
        break;
      }
    } catch (err) {
      lastErr = err?.message || String(err);
    }
  }
  if (best) {
    const tier = best.actual;
    const label = TIER_LABEL[tier] || TIER_LABEL.standard;
    return {
      url: best.data.url,
      ext: best.ext === 'flac' ? 'flac' : best.ext || 'mp3',
      qualityTier: tier,
      quality: label,
      qualityDetail: `${label} · ${best.ext.toUpperCase()}${best.bitRate ? ' ' + best.bitRate + 'kbps' : ''}`,
      requestedTier: target,
      fallback: tier !== target,
      topTier: available[available.length - 1],
      available,
      headers: { Referer: 'https://www.kugou.com/' },
    };
  }
  if (/付费|购买|版权|VIP|会员/i.test(lastErr)) {
    throw new ProviderError('VIP', cookie ? '酷狗音乐：当前登录账号没有这首歌的播放权限' : '酷狗音乐 VIP / 付费歌曲：关联酷狗账号（需有会员）后可在软件内播放');
  }
  throw new ProviderError('FAIL', lastErr ? `酷狗音乐暂时无法播放（${lastErr}）` : '酷狗音乐暂时无法播放这首歌曲');
}

async function lyric(song) {
  try {
    const keyword = encodeURIComponent(`${song.title} - ${song.artist}`.replace(/\s*\/\s*/g, ' '));
    const c = await json(
      `https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&keyword=${keyword}&duration=${(song.duration || 0) * 1000}&hash=${encodeURIComponent(song.id)}`,
      { headers: HEADERS }
    );
    const cand = c?.candidates?.[0];
    if (!cand) return { lrc: '', tlyric: '' };
    const d = await json(
      `https://lyrics.kugou.com/download?ver=1&client=pc&id=${cand.id}&accesskey=${encodeURIComponent(cand.accesskey)}&fmt=lrc&charset=utf8`,
      { headers: HEADERS }
    );
    const lrc = d?.content ? Buffer.from(d.content, 'base64').toString('utf8') : '';
    return { lrc, tlyric: '' };
  } catch {
    return { lrc: '', tlyric: '' };
  }
}

/* ---------------- 每日推荐 / 猜你喜欢（私人 FM） ---------------- */
const md5hex = (s) => crypto.createHash('md5').update(s).digest('hex');
const KG_SALT = 'OIlwieks28dk2k092lksi2UIkp';
const KG_APPID = 1005;
const KG_VER = 20489;

function kgSign(params, body) {
  const pairs = Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('');
  return md5hex(KG_SALT + pairs + body + KG_SALT);
}

function kgHeaders(mid, sec) {
  return {
    dfid: '-',
    mid,
    clienttime: String(sec),
    'kg-rc': '1',
    'kg-thash': '5d816a0',
    'kg-rec': '1',
    'kg-rf': 'B9EDA08A64250DEFFBCADDEE00F8F25F',
  };
}

/** 每日推荐 / 私人 FM 的条目 → 与搜索一致的歌曲结构 */
function mapRecItem(x) {
  const hash = x.hash || x.FileHash || x.Hash || '';
  if (!hash) return null;
  let cover = x.sizable_cover || x.cover || x.Image || '';
  if (cover) cover = String(cover).replace('{size}', '400').replace(/^http:\/\//, 'https://');
  const title =
    x.songname ||
    x.SongName ||
    (x.filename ? String(x.filename).split(' - ').slice(1).join(' - ') : '') ||
    '未知歌曲';
  const payType = Number(x.pay_type) || 0;
  const privilege = Number(x.privilege);
  return {
    uid: `kugou:${hash}`,
    platform: 'kugou',
    id: hash,
    title,
    artist: String(x.author_name || x.SingerName || '').replace(/、/g, ' / ') || '未知歌手',
    album: x.album_name || x.AlbumName || '',
    cover,
    duration: Number(x.time_length) || 0,
    vip: payType ? payType >= 2 && privilege !== 10 && privilege !== 8 : false,
    extra: {
      albumId: String(x.album_id || x.AlbumID || ''),
      mixSongId: x.mixsongid || x.MixSongID || '',
    },
    url: `https://www.kugou.com/song/#hash=${hash}${x.album_id ? `&album_id=${x.album_id}` : ''}`,
  };
}

/** 酷狗每日推荐（匿名即可用，登录后按账号口味个性化） */
async function dailyRecommend(cookie = '') {
  const cred = parseCookie(cookie);
  const now = Math.floor(Date.now() / 1000);
  const mid = md5hex(String(Date.now()) + Math.random());
  const params = {
    platform: 'android',
    appid: String(KG_APPID),
    clientver: String(KG_VER),
    clienttime: String(now),
    dfid: '-',
    mid,
    uuid: '-',
    token: cred.token || '',
    userid: cred.userid || '0',
  };
  params.signature = kgSign(params, '');
  const qs = new URLSearchParams(params).toString();
  const r = await request(`https://gateway.kugou.com/everydayrec.service/v3/everyday_song_recommend?${qs}`, {
    method: 'POST',
    headers: {
      ...kgHeaders(mid, now),
      'User-Agent': 'Android712-AndroidPhone-20489-130-0-RecommendListService-wifi',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    timeout: 15000,
  });
  let j = null;
  try { j = JSON.parse(r.text); } catch { throw new ProviderError('FAIL', '酷狗每日推荐接口返回异常'); }
  if (!j || j.status === 0 || (j.error_code && j.error_code !== 0)) {
    throw new ProviderError('FAIL', (j && (j.errmsg || j.error_msg)) || '读取酷狗每日推荐失败，请稍后再试');
  }
  const d = j.data || {};
  const raw = d.song_list || d.info || [];
  const songs = raw.map(mapRecItem).filter(Boolean);
  let cover = String(d.cover_img_url || '');
  if (cover.startsWith('http://')) cover = cover.replace('http://', 'https://');
  return { songs, subtitle: d.sub_title || '', date: String(d.creation_date || ''), cover };
}

/** 猜你喜欢（私人 FM）：可传入当前歌曲 hash 作为种子，连续取几批凑成一条推荐流 */
async function personalFm(cookie = '', seed = null, rounds = 3) {
  const cred = parseCookie(cookie);
  const mid = md5hex(String(Date.now()) + Math.random());
  const seen = new Set();
  const songs = [];
  let cursor = seed && seed.hash ? { hash: String(seed.hash), songid: seed.songid || '' } : null;
  for (let round = 0; round < rounds; round++) {
    const now = Math.floor(Date.now() / 1000);
    const ms = now * 1000;
    const dataMap = {
      appid: KG_APPID,
      clienttime: ms,
      mid,
      action: 'play',
      recommend_source_locked: 0,
      song_pool_id: 0,
      callerid: 0,
      m_type: 1,
      platform: 'ios',
      area_code: 1,
      remain_songcnt: 0,
      clientver: KG_VER,
      is_overplay: 0,
      mode: 'normal',
      fakem: 'ca981cfc583a4c37f28d2d49000013c16a0a',
      key: md5hex(`${KG_APPID}${KG_SALT}${KG_VER}${ms}`),
    };
    if (cred.userid) {
      dataMap.userid = cred.userid;
      dataMap.kguid = cred.userid;
    }
    if (cred.token) dataMap.token = cred.token;
    if (cursor && cursor.hash) {
      dataMap.hash = cursor.hash;
      if (cursor.songid) dataMap.songid = cursor.songid;
    }
    const query = {
      dfid: '-',
      mid,
      uuid: '-',
      appid: String(KG_APPID),
      clientver: String(KG_VER),
      clienttime: String(now),
    };
    if (cred.token) query.token = cred.token;
    if (cred.userid) query.userid = cred.userid;
    const body = JSON.stringify(dataMap);
    query.signature = kgSign(query, body);
    let j = null;
    try {
      const r = await request(`https://gateway.kugou.com/v2/personal_recommend?${new URLSearchParams(query).toString()}`, {
        method: 'POST',
        headers: {
          ...kgHeaders(mid, now),
          'Content-Type': 'application/json',
          'User-Agent': 'Android15-1070-11083-46-0-DiscoveryDRADProtocol-wifi',
          'x-router': 'persnfm.service.kugou.com',
        },
        body,
        timeout: 15000,
      });
      j = JSON.parse(r.text);
    } catch { break; }
    if (!j || j.status === 0 || (j.error_code && j.error_code !== 0)) break;
    const batch = (j.data && j.data.song_list) || [];
    let added = 0;
    let last = null;
    for (const item of batch) {
      const m = mapRecItem(item);
      if (!m) continue;
      last = item;
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      songs.push(m);
      added++;
    }
    if (!added || !last) break;
    cursor = { hash: last.hash, songid: last.songid || last.mixsongid || '' };
  }
  return { songs };
}

/* ---------------- v5.21：歌单 / 专辑搜索与公开详情 ---------------- */
const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

function kgImg(url) {
  return String(url || '').replace('{size}', '400').replace(/^http:\/\//, 'https://');
}

function mapKugouAlbum(a) {
  return {
    platform: 'kugou',
    id: String(a.albumid || ''),
    name: String(a.albumname || '未知专辑').replace(/<[^>]+>/g, ''),
    cover: kgImg(a.imgurl),
    artist: String(a.singername || '').replace(/、/g, ' / ') || '未知歌手',
    songCount: Number(a.songcount) || 0,
    publishTime: String(a.publishtime || '').slice(0, 10),
    description: a.intro || '',
  };
}

function mapKugouSpecial(p) {
  return {
    platform: 'kugou',
    id: String(p.specialid || ''),
    name: String(p.specialname || '未命名歌单').replace(/<[^>]+>/g, ''),
    cover: kgImg(p.imgurl),
    creator: p.nickname || p.singername || '',
    songCount: Number(p.songcount) || 0,
    playCount: Number(p.playcount) || 0,
    description: p.intro || '',
  };
}

/* ---------------- v5.32：歌手搜索与歌手歌曲 ---------------- */
function kgSingerCover(url) {
  const u = String(url || '').trim();
  if (!u) return '';
  return u.replace(/^http:\/\//, 'https://').replace('{size}', '400');
}

function mapSingerInfo(d, fallbackId = '') {
  return {
    platform: 'kugou',
    id: String(d.singerid || fallbackId || ''),
    name: String(d.singername || '未知歌手').replace(/<[^>]+>/g, ''),
    cover: kgSingerCover(d.imgurl),
    alias: String(d.alias || '').trim(),
    desc: String(d.profile || d.intro || '').trim(),
    songCount: Number(d.songcount || 0) || 0,
    albumCount: Number(d.albumcount || 0) || 0,
  };
}

async function singerInfo(id) {
  const data = await json(`https://mobiles.kugou.com/api/v3/singer/info?singerid=${encodeURIComponent(id)}`, {
    headers: { ...HEADERS, Referer: 'https://m.kugou.com/' },
  });
  const d = data?.data;
  if (!d) return null;
  const out = mapSingerInfo(d, id);
  return out.id ? out : null;
}

async function searchArtists(keyword, { limit = 10, page = 1 } = {}) {
  const size = Math.max(1, Math.min(12, Number(limit) || 10));
  const data = await json(
    `https://mobiles.kugou.com/api/v3/search/singer?keyword=${encodeURIComponent(keyword)}&page=${Math.max(1, Number(page) || 1)}&pagesize=${size}`,
    { headers: { ...HEADERS, Referer: 'https://m.kugou.com/' } }
  );
  const raw = (Array.isArray(data?.data) ? data.data : []).slice(0, size);
  const base = raw
    .map((x) => ({ platform: 'kugou', id: String(x.singerid || ''), name: String(x.singername || '未知歌手').replace(/<[^>]+>/g, ''), cover: '', alias: '', desc: '', songCount: 0, albumCount: 0 }))
    .filter((a) => a.id);
  // 搜索接口不带歌手头像 / 简介：前几位并发补查一次歌手信息（失败忽略）
  await Promise.all(base.slice(0, 6).map(async (a) => {
    try {
      const info = await singerInfo(a.id);
      if (info) {
        a.cover = info.cover || a.cover;
        a.alias = info.alias || a.alias;
        a.desc = info.desc || a.desc;
        a.songCount = info.songCount || a.songCount;
        a.albumCount = info.albumCount || a.albumCount;
        a.name = info.name || a.name;
      }
    } catch { /* ignore */ }
  }));
  return base;
}

async function artistSongs(id, metaIn = {}, opts = {}) {
  const sid = String(id || metaIn.id || '').trim();
  const sort = opts && opts.sort === 'new' ? 'new' : 'hot';
  let info = null;
  try { info = await singerInfo(sid); } catch { /* ignore */ }
  info = info || { platform: 'kugou', id: sid, name: metaIn.name || '歌手', cover: metaIn.cover || '', alias: '', desc: '', songCount: 0, albumCount: 0 };
  info.name = info.name || metaIn.name || '歌手';
  info.cover = info.cover || metaIn.cover || '';
  let raw = [];
  for (const pg of [1, 2, 3]) {
    try {
      // v5.36：酷狗歌手歌曲接口对 sort 参数做透传；「最新」优先请求时间排序，接口异常时回落默认列表
      const sortQ = sort === 'new' ? '&sort=time' : '';
      const data = await json(
        `https://mobiles.kugou.com/api/v3/singer/song?singerid=${encodeURIComponent(sid)}&page=${pg}&pagesize=100&version=8990${sortQ}`,
        { headers: { ...HEADERS, Referer: 'https://m.kugou.com/' } }
      );
      const arr = Array.isArray(data?.data?.info) ? data.data.info : [];
      if (!arr.length && pg === 1) break;
      raw = raw.concat(arr);
      const total = Number(data?.data?.total || 0) || 0;
      if (!arr.length || raw.length >= (sort === 'new' ? 300 : 100) || (total && raw.length >= total)) break;
    } catch { break; }
  }
  if (!raw.length && sort === 'new') return artistSongs(id, metaIn, { sort: 'hot' });
  const ctx = { cover: info.cover, artist: info.name };
  const seen = new Set();
  let songs = raw.map((x) => mapKgListItem(x, ctx)).filter((s) => s && !seen.has(s.id) && seen.add(s.id));
  // 若接口返回了时间戳字段，再按时间做一次稳定排序；没有时间信息时保持接口原序
  if (sort === 'new') {
    const ts = new Map();
    raw.forEach((x, i) => {
      const s = songs[i];
      if (!s) return;
      const t = Number(x.publish_time || x.publishTime || x.pubtime || x.addtime || x.time || 0) || 0;
      if (t) ts.set(s.id, t);
    });
    if (ts.size) songs = songs.slice().sort((a, b) => (ts.get(b.id) || 0) - (ts.get(a.id) || 0));
  }
  info.songCount = info.songCount || songs.length;
  return { info, songs };
}

/* v5.36：酷狗评论（优先歌曲评论接口；接口要求签名时优雅降级为「暂不可用」） */
async function comments(song, { page = 1, limit = 20 } = {}) {
  const hash = String(song && (song.extra && (song.extra.hash || song.extra.Hash)) || (song.id || '').split(':')[0] || '').trim();
  if (!hash) return { hot: [], list: [], total: 0, more: false, source: 'kugou' };
  const size = Math.max(1, Math.min(50, Number(limit) || 20));
  const pg = Math.max(1, Number(page) || 1);
  const mapOne = (c) => {
    if (!c) return null;
    const content = String(c.content || c.comment || '').trim();
    if (!content) return null;
    let t = Number(c.addtime || c.time || 0) || 0;
    if (t && t < 1e11) t *= 1000;
    return {
      id: String(c.id || c.commentid || c.cid || ''),
      user: String(c.user_name || c.nickname || c.nick || c.username || '酷狗用户'),
      avatar: String(c.user_pic || c.avatar || c.user_avatar || '').replace(/^http:\/\//, 'https://'),
      content: content.slice(0, 1200),
      time: t,
      likes: Number(c.like || c.likes || c.praise_num || 0) || 0,
      reply: null,
    };
  };
  let data = null;
  for (const url of [
    `https://mcomment.kugou.com/index.php?r=commentsv2/getCommentWithLike&music_hash=${encodeURIComponent(hash)}&p=${pg}&pagesize=${size}`,
    `http://mobilecdn.kugou.com/api/v3/comment/song?hash=${encodeURIComponent(hash)}&page=${pg}&pagesize=${size}`,
  ]) {
    try {
      const j = await json(url, { headers: { ...HEADERS, Referer: 'https://m.kugou.com/' } });
      const arr = j?.list || j?.data?.list || j?.data?.info || j?.comments || null;
      if (Array.isArray(arr) && arr.length) { data = { arr, total: Number(j?.total || j?.data?.total || 0) || 0, hot: j?.hot_list || j?.data?.hot_list || null }; break; }
    } catch { /* 试下一个接口 */ }
  }
  if (!data) return { hot: [], list: [], total: 0, more: false, source: 'kugou', unsupported: true };
  return {
    hot: pg === 1 && Array.isArray(data.hot) ? data.hot.map(mapOne).filter(Boolean) : [],
    list: data.arr.map(mapOne).filter(Boolean),
    total: data.total || data.arr.length,
    more: data.arr.length >= size,
    source: 'kugou',
  };
}

async function searchExt(keyword, type, { limit = 5, page = 1 } = {}) {
  if (type === 'artist') return { list: await searchArtists(keyword, { limit, page }) };
  const isAlbum = type === 'album';
  const size = Math.max(1, Math.min(20, Number(limit) || 5));
  // 酷狗移动端接口必须走 http（https 证书不匹配）
  const url = `http://mobilecdn.kugou.com/api/v3/search/${isAlbum ? 'album' : 'special'}?keyword=${encodeURIComponent(keyword)}&page=${Math.max(1, Number(page) || 1)}&pagesize=${size}`;
  const data = await json(url, { headers: { ...HEADERS, Referer: 'https://m.kugou.com/' } });
  const list = data?.data?.info || [];
  return { list: list.map(isAlbum ? mapKugouAlbum : mapKugouSpecial).filter((x) => x.id) };
}

/** 「歌手 - 歌名」拆分 */
function splitFilename(filename, fallbackArtist = '') {
  const full = String(filename || '').trim();
  const idx = full.indexOf(' - ');
  if (idx > 0) {
    return { artist: full.slice(0, idx).trim(), title: full.slice(idx + 3).trim() || full };
  }
  return { artist: fallbackArtist || '未知歌手', title: full || '未知歌曲' };
}

/** 酷狗列表条目（专辑歌曲 / 公开歌单歌曲共用结构） */
function mapKgListItem(x, ctx = {}) {
  const hash = x.hash || x.FileHash || '';
  if (!hash) return null;
  const { artist, title } = splitFilename(x.filename, ctx.artist || '');
  const payType = Number(x.pay_type) || 0;
  const privilege = Number(x.privilege);
  return {
    uid: `kugou:${hash}`,
    platform: 'kugou',
    id: hash,
    title,
    artist: artist.replace(/、/g, ' / '),
    album: x.remark || x.album_name || ctx.album || '',
    cover: ctx.cover || '',
    duration: Number(x.duration || x.timelen) || 0,
    vip: payType ? payType >= 2 && privilege !== 10 && privilege !== 8 : false,
    extra: { albumId: String(x.album_id || ctx.albumId || ''), mixSongId: x.album_audio_id || '' },
    url: `https://www.kugou.com/song/#hash=${hash}&album_id=${x.album_id || ctx.albumId || ''}`,
  };
}

async function albumSongs(id, meta = {}) {
  const data = await json(
    `http://mobilecdn.kugou.com/api/v3/album/song?albumid=${encodeURIComponent(id)}&page=1&pagesize=500&version=8990`,
    { headers: { ...HEADERS, Referer: 'https://m.kugou.com/' } }
  );
  const raw = data?.data?.info || [];
  const ctx = { cover: meta.cover || '', album: meta.name || '', artist: meta.artist || '', albumId: String(id) };
  const songs = raw.map((x) => mapKgListItem(x, ctx)).filter(Boolean);
  const info = {
    platform: 'kugou',
    id: String(id),
    name: meta.name || '未知专辑',
    cover: meta.cover || '',
    artist: meta.artist || '未知歌手',
    songCount: songs.length,
    publishTime: meta.publishTime || '',
    description: meta.description || '',
  };
  return { info, songs };
}

async function playlistDetail(id, meta = {}) {
  // 公开歌单：special/song 每页最多 100 首，带 total；最多取 300 首
  const sid = encodeURIComponent(id);
  const first = await json(
    `http://mobilecdn.kugou.com/api/v3/special/song?specialid=${sid}&page=1&pagesize=100&version=8990`,
    { headers: { ...HEADERS, Referer: 'https://m.kugou.com/' } }
  );
  const total = Number(first?.data?.total || (first?.data?.info || []).length) || 0;
  let raw = Array.isArray(first?.data?.info) ? first.data.info.slice() : [];
  if (!raw.length) throw new ProviderError('FAIL', '酷狗歌单不存在或未公开');
  const maxTake = Math.min(total || raw.length, 300);
  for (let page = 2; raw.length < maxTake && page <= 3; page++) {
    try {
      const next = await json(
        `http://mobilecdn.kugou.com/api/v3/special/song?specialid=${sid}&page=${page}&pagesize=100&version=8990`,
        { headers: { ...HEADERS, Referer: 'https://m.kugou.com/' } }
      );
      const arr = Array.isArray(next?.data?.info) ? next.data.info : [];
      if (!arr.length) break;
      raw = raw.concat(arr);
    } catch {
      break;
    }
  }
  const info = {
    platform: 'kugou',
    id: String(id),
    name: meta.name || '公开歌单',
    cover: meta.cover || '',
    creator: meta.creator || '',
    songCount: total || raw.length,
    playCount: Number(meta.playCount || 0) || 0,
    description: meta.description || '',
  };
  const ctx = { cover: info.cover };
  const seen = new Set();
  const songs = raw
    .map((x) => mapKgListItem(x, ctx))
    .filter((s) => s && !seen.has(s.id) && seen.add(s.id));
  return { info, songs, total: info.songCount };
}

module.exports = {
  meta, search, resolveUrl, lyric, mapSong, parseCookie, dailyRecommend, personalFm,
  searchExt, albumSongs, playlistDetail, searchArtists, artistSongs, comments,
};