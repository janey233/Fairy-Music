'use strict';

const { json, request } = require('./http');
const { ProviderError, decodeEntities } = require('./util');
const { ladder, effectiveTier, rankOf, isTier } = require('../quality');

const meta = { id: 'qq', name: 'QQ音乐', color: '#22b573' };

const HEADERS = { Referer: 'https://y.qq.com/' };

/**
 * 本平台音质档位：standard / higher / high / lossless / hires
 * 每个档位对应 vkey 接口里可请求的文件前缀：
 *   C400 = m4a 128k AAC；M500 = mp3 128k；O600 = ogg 192k；M800 = mp3 320k；F000 = FLAC 无损；Q000 = Hi-Res FLAC
 */
const PREFIX_BY_TIER = {
  hires: [['Q000', 'flac', 'Hi-Res FLAC']],
  lossless: [['F000', 'flac', '无损 FLAC']],
  high: [['M800', 'mp3', '320kbps']],
  higher: [['O600', 'ogg', '192kbps OGG'], ['M500', 'mp3', '128kbps']],
  standard: [['C400', 'm4a', '128kbps AAC'], ['M500', 'mp3', '128kbps']],
};

/** 全档位候选文件列表（高 → 低）；一次 vkey 请求即可同时探测哪些前缀真正有播放地址 */
function allCandidates(mid) {
  const out = [];
  const seen = new Set();
  for (const tier of ladder('qq', 'auto')) {
    for (const [prefix, ext] of PREFIX_BY_TIER[tier] || []) {
      if (seen.has(prefix)) continue;
      seen.add(prefix);
      out.push({ tier, prefix, ext, name: `${prefix}${mid}${mid}.${ext}` });
    }
  }
  return out;
}

function mapSong(s) {
  const albumMid = (s.album && s.album.mid) || s.albummid || '';
  const singers = s.singer || [];
  return {
    uid: `qq:${s.mid}`,
    platform: 'qq',
    id: s.mid,
    title: s.title || s.name || '未知歌曲',
    artist: singers.map((x) => x.name).join(' / ') || '未知歌手',
    album: (s.album && s.album.name) || s.albumname || '',
    cover: albumMid ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${albumMid}.jpg?max_age=2592000` : '',
    duration: s.interval || 0,
    vip: !!(s.pay && s.pay.pay_play === 1),
    extra: { albumMid },
    url: `https://y.qq.com/n/ryqq/songDetail/${s.mid}`,
  };
}

/** v5.64：musicu 统一搜索接口（单曲 type=0 / 专辑 type=2），响应约 200–300ms，替代长期超时的旧 soso 接口 */
async function musicuSearch(keyword, searchType, { limit = 60, page = 1 } = {}) {
  const per = Math.max(1, Math.min(60, Number(limit) || 60));
  const pn = Math.max(1, Number(page) || 1);
  const payload = {
    comm: { g_tk: 5381, uin: '0', format: 'json', inCharset: 'utf-8', outCharset: 'utf-8', notice: 0, platform: 'h5', needNewCode: 1, ct: 23, cv: 0 },
    req_0: {
      module: 'music.search.SearchCgiService',
      method: 'DoSearchForQQMusicDesktop',
      param: { remoteplace: 'txt.mqq.all', searchid: '64237725668973550', search_type: searchType, query: keyword, page_num: pn, num_per_page: per },
    },
  };
  const data = await json('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    method: 'POST',
    headers: { ...HEADERS, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    timeout: 5000,
  });
  const body = data?.req_0?.data?.body || {};
  return searchType === 2 ? (body.album?.list || []) : (body.song?.list || []);
}

async function search(keyword, { limit = 60, page = 1 } = {}) {
  const size = Math.max(1, Math.min(60, Number(limit) || 60));
  const pn = Math.max(1, Number(page) || 1);
  try {
    const fast = await musicuSearch(keyword, 0, { limit: size, page: pn });
    if (fast.length) return fast.map(mapSong).filter((s) => s.id);
  } catch { /* musicu 偶发失败时回落到旧接口 */ }
  const data = await json(
    `https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w=${encodeURIComponent(keyword)}&format=json&n=${size}&p=${pn}&cr=1&new_json=1&catZhida=0`,
    { headers: HEADERS }
  );
  const list = data?.data?.song?.list || [];
  return list.map(mapSong);
}

/** 从 Cookie 中解析 QQ 音乐登录凭据（uin / qm_keystones / skey） */
function parseCookie(raw = '') {
  const map = {};
  String(raw)
    .split(/;\s*/)
    .forEach((kv) => {
      const i = kv.indexOf('=');
      if (i > 0) map[kv.slice(0, i).trim()] = kv.slice(i + 1).trim();
    });
  const pick = (...keys) => keys.map((k) => map[k]).find((v) => v) || '';
  let uin = pick('uin', 'p_uin', 'o_uin', 'p_skey_uin', 'luin');
  uin = String(uin).replace(/^o/, '').replace(/^0+(?=\d)/, '');
  if (!/^\d{5,12}$/.test(uin)) {
    const lq = pick('qqmusic_uin', 'wxuin', 'luin');
    if (/^\d{5,12}$/.test(String(lq))) uin = String(lq);
  }
  return {
    uin,
    authst: pick('qm_keystones'),
    skey: pick('skey', 'p_skey'),
    key: pick('qqmusic_key', 'music_key', 'p_luin', 'qqmusic_key'),
    raw: String(raw || '').trim(),
  };
}

/** 由 skey 计算 g_tk（QQ 空间接口通用） */
function hash33(skey = '') {
  let h = 5381;
  for (let i = 0; i < skey.length; i++) h += (h << 5) + skey.charCodeAt(i);
  return h & 0x7fffffff;
}

async function resolveUrl(song, opts = {}) {
  const requested = opts.quality && opts.quality !== 'auto' && isTier('qq', opts.quality) ? opts.quality : 'auto';
  const cookie = opts.cookie || '';
  const cred = parseCookie(cookie);
  const uin = cred.uin || '0';
  const mid = song.id;
  const cands = allCandidates(mid);
  const names = cands.map((c) => c.name);
  const param = {
    guid: '10000',
    songmid: names.map(() => mid),
    songtype: names.map(() => 0),
    filename: names,
    uin,
    loginflag: 1,
    platform: '20',
  };
  if (cred.authst) param.authst = cred.authst;
  const comm = { uin: Number(uin) || 0, format: 'json', ct: 24, cv: 0 };
  if (cred.authst) comm.authst = cred.authst;
  const payload = {
    req_0: { module: 'vkey.GetVkeyServer', method: 'CgiGetVkey', param },
    comm,
  };
  const data = await json('https://u.y.qq.com/cgi-bin/musicu.fcg?format=json', {
    method: 'POST',
    headers: { ...HEADERS, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(payload),
  });
  const infos = data?.req_0?.data?.midurlinfo || [];
  const sip = data?.req_0?.data?.sip || [];

  // 探测：哪些前缀真正返回了播放地址
  const hits = [];
  for (let i = 0; i < cands.length; i++) {
    const info = infos[i];
    if (info && info.purl) hits.push({ ...cands[i], purl: info.purl, realExt: (info.purl.split('?')[0].split('.').pop() || cands[i].ext || 'm4a').toLowerCase() });
  }
  const tierSet = new Set(hits.map((h) => h.tier));
  const available = ladder('qq', 'auto').filter((t) => tierSet.has(t));

  if (!hits.length) {
    if (song.vip) {
      throw new ProviderError('VIP', cookie ? 'QQ音乐：当前登录账号没有这首歌的播放权限' : 'QQ音乐 VIP 歌曲：关联 QQ 音乐账号（需有会员）后可在软件内播放');
    }
    throw new ProviderError('FAIL', 'QQ音乐暂时无法获取这首歌的播放地址');
  }

  const eff = effectiveTier('qq', requested, available);
  const effRank = rankOf('qq', eff);
  // 允许的档位：不高于 eff；按候选顺序（高 → 低）取第一个命中
  // v5.32：下载时指定的格式（如 standard 档可选 m4a / mp3）优先取对应扩展名的源文件
  const wantFmt = String(opts.format || '').toLowerCase();
  let hit = (wantFmt && hits.find((h) => rankOf('qq', h.tier) <= effRank && (h.realExt === wantFmt || h.ext === wantFmt))) || null;
  if (!hit) hit = hits.find((h) => rankOf('qq', h.tier) <= effRank) || null;
  if (!hit) hit = hits[0];
  const purl = hit.purl;
  const url = /^https?:\/\//.test(purl) ? purl : (sip.find((s) => /^https?:\/\//.test(s)) || 'https://dl.stream.qqmusic.qq.com/') + purl;
  const ext = (purl.split('?')[0].split('.').pop() || hit.ext || 'm4a').toLowerCase();
  const tier = hit.tier;
  const short = (PREFIX_BY_TIER[tier] || []).find((x) => x[0] === hit.prefix)?.[2] || tier;
  const target = requested === 'auto' ? eff : requested;
  return {
    url,
    ext: ['mp3', 'm4a', 'flac', 'ape', 'ogg'].includes(ext) ? ext : 'm4a',
    qualityTier: tier,
    quality: short,
    qualityDetail: `${short} · ${ext.toUpperCase()}（${hit.prefix}）`,
    requestedTier: target,
    fallback: tier !== target,
    topTier: available[0] || tier,
    available,
    headers: { Referer: 'https://y.qq.com/' },
  };
}

async function lyric(song) {
  const data = await json(
    `https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=${encodeURIComponent(song.id)}&format=json&nobase64=1&g_tk=5381&pcachetime=${Date.now()}`,
    { headers: { Referer: 'https://y.qq.com/portal/player.html' } }
  );
  let lrc = data?.lyric || '';
  let trans = data?.trans || '';
  const maybeBase64 = (s) => s && !s.includes('[') && /^[A-Za-z0-9+/=\s]+$/.test(s) && s.trim().length > 24;
  if (maybeBase64(lrc)) {
    try { lrc = Buffer.from(lrc, 'base64').toString('utf8'); } catch { /* ignore */ }
  }
  if (maybeBase64(trans)) {
    try { trans = Buffer.from(trans, 'base64').toString('utf8'); } catch { /* ignore */ }
  }
  return { lrc: decodeEntities(lrc), tlyric: decodeEntities(trans) };
}

/**
 * 每日推荐：QQ 音乐 Mac 网页版的「今日私享」歌单
 * 登录后首页「为你推荐」第一项即今日私享，解析出歌单 id 后复用歌单详情接口取歌
 */
async function dailyRecommend(cookie = '') {
  if (!cookie) throw new ProviderError('FAIL', '请先关联 QQ 音乐账号');
  const r = await request('https://c.y.qq.com/node/musicmac/v6/index.html', {
    headers: { Referer: 'https://y.qq.com/', Cookie: cookie },
    timeout: 15000,
  });
  const html = r.text || '';
  let rid = '';
  const blocks = html.split('playlist__item').slice(1);
  for (const b of blocks) {
    if (/今日私享|每日推荐|每日30首/.test(b)) {
      const m = b.match(/data-rid=["'](\d+)["']/);
      if (m) { rid = m[1]; break; }
    }
  }
  if (!rid) {
    const m = html.match(/今日私享[\s\S]{0,800}?data-rid=["'](\d+)["']/);
    if (m) rid = m[1];
  }
  if (!rid) throw new ProviderError('FAIL', '没有读到 QQ 音乐的「今日私享」歌单，请确认 QQ 音乐账号已登录后重试');
  return { id: rid };
}

/* ---------------- v5.21：专辑搜索（旧版 t=8 接口）、公开歌单 / 专辑详情 ---------------- */
function albumCover(mid) {
  return mid ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${mid}.jpg?max_age=2592000` : '';
}

/** 旧版搜索结果的专辑条目（new_json=0） */
function mapOldAlbum(x) {
  const mid = x.albumMID || x.albummid || '';
  return {
    platform: 'qq',
    id: mid,
    name: decodeEntities(x.albumName || x.albumname || x.name || '未知专辑'),
    cover: albumCover(mid),
    artist: decodeEntities(x.singerName || x.singername || ((x.singer_list || []).map((s) => s.name).join(' / '))) || '未知歌手',
    songCount: Number(x.song_count || x.songcount || 0) || 0,
    publishTime: x.publicTime || x.publishtime || '',
  };
}

/** 旧版搜索结果的歌单条目 */
function mapOldPlaylist(x) {
  const id = x.dissid || x.dissId || x.tid || x.id || '';
  let pic = x.imgurl || x.pic || x.cover || '';
  if (pic) pic = String(pic).replace(/^http:\/\//, 'https://').replace(/\/600x600\//, '/300x300/');
  return {
    platform: 'qq',
    id: String(id),
    name: decodeEntities(x.dissname || x.dissName || x.title || '未命名歌单'),
    cover: pic,
    creator: decodeEntities(x.nickname || x.creator || ''),
    songCount: Number(x.song_count || x.songnum || 0) || 0,
    playCount: Number(x.listen_num || x.visitnum || 0) || 0,
    description: '',
  };
}

/** 专辑/歌单详情里的歌曲（字段为 songmid / songname，与搜索接口不同） */
function mapListSong(s) {
  const pay = s.pay && typeof s.pay === 'object' ? s.pay : {};
  const pp = Number(pay.payplay != null ? pay.payplay : pay.pay_play) || 0;
  return mapSong({
    mid: s.songmid || s.mid || '',
    title: s.songname || s.title || s.name || '未知歌曲',
    singer: s.singer || [],
    album: { mid: s.albummid || '', name: s.albumname || '' },
    interval: Number(s.interval) || 0,
    pay: { pay_play: pp },
  });
}

async function searchExt(keyword, type, { limit = 10, page = 1 } = {}) {
  if (type === 'artist') return { list: await searchArtists(keyword, { limit, page }) };
  if (type === 'playlist') return { list: [], unsupported: true };
  // v5.64：优先走 musicu 专辑搜索（约 200ms），失败或为空再回落旧版接口
  const n = Math.max(1, Math.min(60, Number(limit) || 10));
  const p = Math.max(1, Number(page) || 1);
  let list = [];
  try {
    list = await musicuSearch(keyword, 2, { limit: n, page: p });
  } catch { list = []; }
  if (list.length) {
    const out = list.map(mapOldAlbum).filter((a) => a.id);
    if (out.length) return { list: out };
  }
  // 旧版接口：t=8 且 new_json=0 才会返回专辑列表（一页最多 10 条）
  const oldN = Math.max(1, Math.min(10, n));
  for (const size of [oldN, 5]) {
    try {
      const data = await json(
        `https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w=${encodeURIComponent(keyword)}&format=json&n=${size}&p=${p}&t=8&new_json=0`,
        { headers: HEADERS }
      );
      list = data?.data?.album?.list || [];
      if (list.length) break;
    } catch { /* 旧搜索接口偶尔限流，继续尝试或走智能提示兜底 */ }
  }
  let out = list.map(mapOldAlbum).filter((a) => a.id);
  if (!out.length && p === 1) {
    // 兜底：搜索框联想接口（匿名可用，最多返回 2 张专辑）
    try {
      const data = await json(
        `https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?key=${encodeURIComponent(keyword)}&format=json&g_tk=5381&inCharset=utf-8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0`,
        { headers: HEADERS }
      );
      const items = data?.data?.album?.itemlist || [];
      out = items
        .map((x) => {
          const mid = x.mid || '';
          return {
            platform: 'qq',
            id: mid,
            name: String(x.name || '未知专辑').replace(/<[^>]+>/g, ''),
            cover: albumCover(mid),
            artist: decodeEntities(x.singer || '') || '未知歌手',
            songCount: 0,
            publishTime: '',
          };
        })
        .filter((a) => a.id);
    } catch { /* ignore */ }
  }
  return { list: out };
}

async function albumSongs(id, meta = {}) {
  const mid = String(id || meta.id || '').trim();
  const data = await json(
    `https://c.y.qq.com/v8/fcg-bin/fcg_v8_album_info_cp.fcg?albummid=${encodeURIComponent(mid)}&format=json&newsong=1`,
    { headers: HEADERS }
  );
  const d = data?.data;
  if (!d) throw new ProviderError('FAIL', 'QQ音乐专辑不存在或已下架');
  const info = {
    platform: 'qq',
    id: mid,
    name: d.name || meta.name || '未知专辑',
    cover: albumCover(mid),
    artist: d.singername || meta.artist || '未知歌手',
    songCount: Number(d.total_song_num || (d.list || []).length) || 0,
    publishTime: d.aDate || '',
    description: d.desc || '',
  };
  const songs = (d.list || [])
    .map((it) => mapListSong({
      ...it,
      songmid: it.songmid || it.mid,
      songname: it.songname || it.name || it.title,
      albummid: it.albummid || mid,
      albumname: it.albumname || d.name || '',
      singer: it.singer || (d.singername ? [{ name: d.singername }] : []),
    }))
    .filter((s) => s.id);
  return { info, songs };
}

async function playlistDetail(id, meta = {}) {
  const data = await json(
    `https://c.y.qq.com/qzone-music/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?type=1&json=1&utf8=1&onlysong=0&disstid=${encodeURIComponent(id)}&format=json&g_tk=5381&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq&needNewCode=0`,
    { headers: HEADERS }
  );
  const cd = (data?.cdlist || [])[0];
  if (!cd) throw new ProviderError('FAIL', 'QQ音乐歌单不存在或未公开');
  const info = {
    platform: 'qq',
    id: String(cd.disstid || id),
    name: cd.dissname || meta.name || '未命名歌单',
    cover: meta.cover || '',
    creator: cd.nickname || '',
    songCount: Number(cd.songnum || (cd.songlist || []).length) || 0,
    playCount: Number(cd.visitnum || 0) || 0,
    description: cd.desc || '',
  };
  const songs = (cd.songlist || []).map(mapListSong).filter((s) => s.id);
  return { info, songs, total: info.songCount || songs.length };
}

/* ---------------- v5.32：歌手搜索（搜索框联想接口）与歌手歌曲 ---------------- */
function singerAvatar(mid) {
  return mid ? `https://y.gtimg.cn/music/photo_new/T001R300x300M000${mid}.jpg?max_age=2592000` : '';
}

async function searchArtists(keyword, { limit = 10, page = 1 } = {}) {
  if (Number(page) > 1) return [];
  const data = await json(
    `https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?key=${encodeURIComponent(keyword)}&format=json&g_tk=5381&inCharset=utf-8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0`,
    { headers: HEADERS }
  );
  const items = data?.data?.singer?.itemlist || [];
  const size = Math.max(1, Math.min(20, Number(limit) || 10));
  return items.slice(0, size).map((x) => ({
    platform: 'qq',
    id: String(x.mid || x.id || ''),
    name: decodeEntities(String(x.name || x.singer || '') || '未知歌手').replace(/<[^>]+>/g, ''),
    cover: singerAvatar(x.mid),
    alias: '',
    desc: '',
    songCount: 0,
    albumCount: 0,
  })).filter((a) => a.id);
}

async function artistSongs(id, metaIn = {}, opts = {}) {
  const mid = String(id || metaIn.id || '').trim();
  const name = String(metaIn.name || '').trim();
  const sort = opts && opts.sort === 'new' ? 'new' : 'hot';
  const info = {
    platform: 'qq',
    id: mid,
    name: name || '歌手',
    cover: singerAvatar(mid) || metaIn.cover || '',
    alias: metaIn.alias || '',
    desc: metaIn.desc || '',
    songCount: Number(metaIn.songCount) || 0,
    albumCount: 0,
  };
  // v5.36：优先走 QQ 歌手歌曲列表接口，按「最热 listen / 最新 time」原生排序
  if (mid) {
    try {
      const order = sort === 'new' ? 'time' : 'listen';
      const d = await json(
        `https://c.y.qq.com/v8/fcg-bin/fcg_v8_singer_track_cp.fcg?format=json&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0&singermid=${encodeURIComponent(mid)}&order=${order}&begin=0&num=80&songstatus=1`,
        { headers: HEADERS }
      );
      const arr = d?.data?.list || [];
      const seen0 = new Set();
      let songs = arr.map((x) => mapSong(x.musicData || x)).filter((s) => s.id && !seen0.has(s.id) && seen0.add(s.id));
      if (songs.length) {
        // 接口自身可能忽略 order：再做一次本地排序兜底
        if (sort === 'new') {
          songs = songs.map((s, i) => ({ s, i, t: Number(arr[i]?.musicData?.pubtime || arr[i]?.pubtime || 0) }));
          if (songs.some((x) => x.t > 0)) songs.sort((a, b) => (b.t - a.t) || (a.i - b.i));
          songs = songs.map((x) => x.s);
        }
        if (!name && d?.data?.singer_name) info.name = d.data.singer_name;
        return { info, songs };
      }
    } catch { /* 走下面的搜索兜底 */ }
  }
  if (!name) throw new ProviderError('FAIL', 'QQ音乐：缺少歌手名称');
  // 按歌手名搜索歌曲，再按歌手 mid / 名称精确过滤（排除同名翻唱、合集）
  let data = null;
  let lastErr = null;
  for (const n of [60, 30, 10]) {
    try {
      data = await json(
        `https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w=${encodeURIComponent(name)}&format=json&n=${n}&p=1&cr=1&new_json=1&catZhida=0`,
        { headers: HEADERS }
      );
      if (data?.data?.song?.list) break;
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 350));
    }
  }
  const raw = data?.data?.song?.list || [];
  if (!raw.length) {
    if (lastErr) throw new ProviderError('FAIL', 'QQ音乐搜索接口暂时不可用，请稍后再试');
    return { info, songs: [] };
  }
  let hits = raw.filter((s) => (s.singer || []).some((x) => String(x.mid || '') === mid || String(x.name || '') === name));
  if (!hits.length) hits = raw;
  const seen = new Set();
  let songs = hits.map(mapSong).filter((s) => s.id && !seen.has(s.id) && seen.add(s.id));
  // 搜索兜底无法原生排序：「最新」按歌曲自带发行时间排（QQ 搜索 new_json 提供 pubtime/sa）
  if (sort === 'new') {
    const pub = new Map();
    hits.forEach((s) => {
      const id0 = String(s.mid || s.songmid || '');
      const t = Number(s.time_public || s.pubtime || s.publicTime || 0) || 0;
      if (id0 && t) pub.set(id0, t);
    });
    if (pub.size) songs = songs.slice().sort((a, b) => (pub.get(b.id) || 0) - (pub.get(a.id) || 0));
  }
  return { info, songs };
}

/* v5.36：QQ 音乐评论（热门 + 最新） */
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
    content: content.slice(0, 1200),
    time: t,
    likes: Number(c.praisenum || c.praise_num || 0) || 0,
    reply: null,
  };
}

async function comments(song, { page = 1, limit = 20 } = {}) {
  const mid = String(song && (song.extra && song.extra.songmid || song.id) || '').trim();
  if (!mid) throw new ProviderError('FAIL', '缺少歌曲 mid');
  const size = Math.max(1, Math.min(50, Number(limit) || 20));
  const pn = Math.max(1, Number(page) || 1) - 1;
  const base = `https://c.y.qq.com/base/fcgi-bin/`;
  const q = `format=json&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0&cid=205&mid=${encodeURIComponent(mid)}&topid=${encodeURIComponent(mid)}&cmd=`;
  const out = { hot: [], list: [], total: 0, more: false, source: 'qq' };
  if (pn === 0) {
    try {
      const h = await json(`${base}fcg_global_comment_hot?g_tk=5381&${q}4&pagenum=0&pagesize=${size}`, { headers: HEADERS });
      const hl = (h?.hotlist || h?.data?.hotlist || []);
      out.hot = hl.map(mapQQComment).filter(Boolean);
      if (!out.total) out.total = Number(h?.commenttotal || h?.data?.commenttotal || 0) || 0;
    } catch { /* ignore */ }
  }
  try {
    const r = await json(`${base}fcg_global_comment?g_tk=5381&${q}6&pagenum=${pn}&pagesize=${size}`, { headers: HEADERS });
    const cl = (r?.commentlist || r?.data?.commentlist || []);
    out.list = cl.map(mapQQComment).filter(Boolean);
    const total = Number(r?.commenttotal || r?.data?.commenttotal || 0) || 0;
    if (total) out.total = total;
    out.more = out.list.length >= size;
  } catch { /* ignore */ }
  if (!out.hot.length && !out.list.length) {
    // 再尝试一次纯热门接口（部分歌曲只有热门评论）
    try {
      const h = await json(`${base}fcg_global_comment_hot?g_tk=5381&${q}4&pagenum=0&pagesize=${size}`, { headers: HEADERS });
      out.hot = (h?.hotlist || h?.data?.hotlist || []).map(mapQQComment).filter(Boolean);
    } catch { /* ignore */ }
  }
  return out;
}

module.exports = {
  meta, search, resolveUrl, lyric, mapSong, parseCookie, hash33, dailyRecommend,
  searchExt, albumSongs, playlistDetail, searchArtists, artistSongs, comments,
};