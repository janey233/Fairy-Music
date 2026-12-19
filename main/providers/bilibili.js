'use strict';

const { json } = require('./http');
const { ProviderError, normalizeCover } = require('./util');
const { effectiveTier, ladder, isTier, rankOf } = require('../quality');

const meta = { id: 'bilibili', name: '哔哩哔哩', color: '#fb7299' };

const HEADERS = {
  Referer: 'https://www.bilibili.com/',
  Origin: 'https://www.bilibili.com',
};

/* ---------------- 匿名指纹 Cookie（buvid3 / buvid4），缓存 6 小时 ---------------- */
let fingerprint = null;
let fingerprintAt = 0;
async function getCookie() {
  if (fingerprint && Date.now() - fingerprintAt < 6 * 3600 * 1000) return fingerprint;
  try {
    const j = await json('https://api.bilibili.com/x/frontend/finger/spi', { headers: HEADERS });
    const d = j?.data || {};
    if (d.b_3) fingerprint = `buvid3=${d.b_3}; buvid4=${d.b_4 || ''}`;
  } catch { /* ignore */ }
  fingerprintAt = Date.now();
  return fingerprint || '';
}

function parseDuration(str) {
  const parts = String(str || '0:00').split(':').map(Number);
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

function mapVideo(v) {
  let cover = v.pic || '';
  if (cover.startsWith('//')) cover = 'https:' + cover;
  cover = normalizeCover(cover, '@672w_400h_1c.webp');
  const bvid = v.bvid || '';
  return {
    uid: `bilibili:${bvid}`,
    platform: 'bilibili',
    id: bvid,
    title: (v.title || '').replace(/<[^>]+>/g, '') || '未知视频',
    artist: v.author || '未知 UP 主',
    album: '哔哩哔哩视频',
    cover,
    duration: typeof v.duration === 'number' ? v.duration : parseDuration(v.duration),
    vip: false,
    extra: { aid: v.aid, cid: v.cid },
    url: `https://www.bilibili.com/video/${bvid}`,
  };
}

async function search(keyword, { limit = 50, page = 1 } = {}) {
  const cookie = await getCookie();
  const size = Math.max(1, Math.min(50, Number(limit) || 50));
  const data = await json(
    `https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${encodeURIComponent(keyword)}&page=${Math.max(1, Number(page) || 1)}&page_size=${size}&order=totalrank`,
    { headers: { ...HEADERS, ...(cookie ? { Cookie: cookie } : {}) } }
  );
  const list = data?.data?.result || [];
  return list.map(mapVideo);
}

/**
 * 从 playurl 的 DASH 数据里识别这首歌可用的音频流（低 → 高）
 * 档位：b64（64k AAC）/ b132（132k AAC）/ b192（192k AAC）/ dolby（杜比全景声）/ hires（Hi-Res FLAC）
 */
function detectStreams(dash) {
  const audios = (dash && Array.isArray(dash.audio) ? dash.audio : []).slice().sort((a, b) => (a.bandwidth || 0) - (b.bandwidth || 0));
  const flac = dash?.flac && dash.flac.audio ? dash.flac.audio : null;
  const dolby = dash?.dolby && dash.dolby.audio && dash.dolby.type > 0 ? dash.dolby.audio : null;
  const byId = {};
  for (const a of audios) if (a && a.id != null) byId[a.id] = a;
  let b64 = byId[30216] || null;
  let b132 = byId[30232] || null;
  let b192 = byId[30280] || null;
  if (!b64 && !b132 && !b192 && audios.length) {
    if (audios.length === 1) {
      const bw = audios[0].bandwidth || 0;
      if (bw >= 250000) b192 = audios[0];
      else if (bw >= 110000) b132 = audios[0];
      else b64 = audios[0];
    } else {
      b64 = audios[0];
      b132 = audios[Math.floor((audios.length - 1) / 2)];
      b192 = audios[audios.length - 1];
    }
  }
  const streams = [];
  const add = (tier, obj, ext, note) => {
    if (obj && (obj.baseUrl || obj.base_url)) streams.push({ tier, obj, ext, note });
  };
  add('b64', b64, 'm4a', 'AAC');
  add('b132', b132, 'm4a', 'AAC');
  add('b192', b192, 'm4a', 'AAC');
  add('dolby', dolby, 'm4a', '杜比全景声');
  add('hires', flac, 'flac', 'FLAC');
  if (!streams.length && audios.length) add('b132', audios[audios.length - 1], 'm4a', 'AAC');
  return streams;
}

function streamLabel(pick) {
  const bw = pick.obj.bandwidth || 0;
  const kbps = bw ? Math.round(bw / 1000) : 0;
  if (pick.ext === 'flac') {
    return { label: 'Hi-Res FLAC', detail: `Hi-Res 无损 · FLAC${kbps ? ' ' + kbps + 'kbps' : ''}` };
  }
  if (pick.note === '杜比全景声') return { label: '杜比全景声', detail: '杜比全景声 · E-AC-3' };
  if (pick.tier === 'b192') return { label: kbps ? `AAC ${kbps}kbps` : '高品 AAC', detail: `高品 AAC${kbps ? ' · ' + kbps + 'kbps' : ''}` };
  if (pick.tier === 'b132') return { label: kbps ? `AAC ${kbps}kbps` : '标准 AAC', detail: `标准 AAC${kbps ? ' · ' + kbps + 'kbps' : ''}` };
  return { label: kbps ? `AAC ${kbps}kbps` : '流畅 AAC', detail: `流畅 AAC${kbps ? ' · ' + kbps + 'kbps' : ''}` };
}

async function resolveUrl(song, opts = {}) {
  const requested = opts.quality && opts.quality !== 'auto' && isTier('bilibili', opts.quality) ? opts.quality : 'auto';
  const userCookie = opts.cookie || '';
  const anon = await getCookie();
  let cookie = userCookie;
  if (userCookie) {
    if (!/buvid3=/.test(userCookie) && anon) cookie = `${userCookie}; ${anon}`;
  } else {
    cookie = anon;
  }
  const hdr = { ...HEADERS, ...(cookie ? { Cookie: cookie } : {}) };

  let cid = song.extra && song.extra.cid;
  if (!cid) {
    const view = await json(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(song.id)}`, { headers: hdr });
    cid = view?.data?.cid;
    if (!cid) throw new ProviderError('FAIL', '哔哩哔哩：无法获取视频信息');
  }
  let data = null;
  try {
    const j = await json(
      `https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(song.id)}&cid=${cid}&fnval=4048&fnver=0&fourk=1&otype=json&try_look=1`,
      { headers: hdr }
    );
    data = j?.data;
  } catch { /* ignore */ }
  if (!data) {
    const j = await json(
      `https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(song.id)}&cid=${cid}&fnval=16&fnver=0&fourk=1&otype=json`,
      { headers: hdr }
    );
    data = j?.data;
  }
  const dash = data?.dash;
  if (!dash) {
    if (data?.durl && data.durl[0] && data.durl[0].url) {
      const eff = effectiveTier('bilibili', requested, ['b132']);
      return {
        url: data.durl[0].url,
        ext: 'mp4',
        qualityTier: 'b132',
        quality: 'AAC',
        qualityDetail: 'AAC 音频（视频容器）',
        requestedTier: requested === 'auto' ? eff : requested,
        fallback: requested !== 'auto' ? effectiveTier('bilibili', requested, ['b132']) !== requested : false,
        topTier: 'b132',
        available: ['b132'],
        headers: { Referer: 'https://www.bilibili.com/' },
      };
    }
    throw new ProviderError('FAIL', '哔哩哔哩：无法获取播放地址（该视频可能为充电专属或已失效）');
  }
  const streams = detectStreams(dash);
  if (!streams.length) throw new ProviderError('FAIL', '哔哩哔哩：该视频没有可用的音频流');
  const available = ladder('bilibili', 'auto').filter((t) => streams.some((s) => s.tier === t));
  const eff = effectiveTier('bilibili', requested, available);
  const effRank = rankOf('bilibili', eff);
  const pick = streams
    .filter((s) => rankOf('bilibili', s.tier) <= effRank)
    .sort((a, b) => rankOf('bilibili', b.tier) - rankOf('bilibili', a.tier))[0] || streams[0];
  const url = pick.obj.baseUrl || pick.obj.base_url;
  const tier = pick.tier;
  const { label, detail } = streamLabel(pick);
  const target = requested === 'auto' ? eff : requested;
  return {
    url,
    ext: pick.ext,
    qualityTier: tier,
    quality: label,
    qualityDetail: detail,
    requestedTier: target,
    fallback: tier !== target,
    topTier: available[0] || tier,
    available,
    headers: { Referer: 'https://www.bilibili.com/' },
  };
}

/**
 * v5.38：读取哔哩哔哩自身的字幕（优先 AI 字幕 ai-zh / ai-en）并转换为 LRC。
 * 需要登录 Cookie（SESSDATA）B 站才会下发 AI 字幕；未登录或视频无字幕时返回空，由主进程按歌名到音乐平台回退匹配。
 * 返回的 title / owner 供上层提取歌名。
 */
function subtitleToLrc(items) {
  const arr = (Array.isArray(items) ? items : [])
    .map((x) => ({
      from: Math.max(0, Number(x && x.from) || 0),
      to: Math.max(0, Number(x && x.to) || 0),
      content: String((x && (x.content || x.text)) || '').replace(/\r?\n+/g, ' ').trim(),
    }))
    .filter((x) => x.content)
    .sort((a, b) => a.from - b.from);
  if (!arr.length) return '';
  const fmt = (sec) => {
    const t = Math.max(0, sec);
    const m = Math.floor(t / 60);
    const s = Math.floor(t % 60);
    const cs = Math.floor((t - Math.floor(t)) * 100);
    return `[${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}]`;
  };
  const seen = new Set();
  const lines = [];
  for (const it of arr) {
    const key = `${Math.round(it.from * 10)}|${it.content}`;
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(`${fmt(it.from)}${it.content}`);
  }
  return lines.join('\n');
}

function pickBiliSubtitle(subs) {
  const list = (Array.isArray(subs) ? subs : []).filter((s) => s && s.subtitle_url);
  if (!list.length) return null;
  const pickBy = (re) => list.find((s) => re.test(String(s.lan || '')));
  return (
    pickBy(/^ai-zh$/i) ||
    pickBy(/^ai[-_]?zh/i) ||
    pickBy(/^zh(-Hans|-CN|-TW|-HK)?$/i) ||
    pickBy(/^ai[-_]/i) ||
    pickBy(/^zh/i) ||
    pickBy(/^en/i) ||
    list[0]
  );
}

async function lyric(song, opts = {}) {
  const empty = { lrc: '', tlyric: '', source: '', subtitleLang: '', title: '', owner: '', subtitles: [] };
  try {
    const bvid = String((song && ((song.extra && (song.extra.bvid || song.id)) || song.id)) || '').trim();
    if (!/^BV[0-9A-Za-z]+$/.test(bvid)) return empty;
    const anon = await getCookie();
    const userCookie = String(opts && opts.cookie ? opts.cookie : '');
    let cookie = userCookie;
    if (userCookie) {
      if (!/buvid3=/.test(userCookie) && anon) cookie = `${userCookie}; ${anon}`;
    } else {
      cookie = anon;
    }
    const hdr = { ...HEADERS, ...(cookie ? { Cookie: cookie } : {}) };
    let cid = song && song.extra && song.extra.cid;
    let title = String((song && song.title) || '');
    let owner = '';
    if (!cid) {
      const view = await json(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`, { headers: hdr });
      const d = (view && view.data) || {};
      cid = d.cid || (d.pages && d.pages[0] && d.pages[0].cid);
      if (!title) title = String(d.title || '');
      owner = String((d.owner && d.owner.name) || '');
    }
    if (!cid) return { ...empty, title, owner };
    const p = await json(
      `https://api.bilibili.com/x/player/v2?bvid=${encodeURIComponent(bvid)}&cid=${encodeURIComponent(cid)}`,
      { headers: hdr }
    );
    const subs = (p && p.data && p.data.subtitle && Array.isArray(p.data.subtitle.subtitles)) ? p.data.subtitle.subtitles : [];
    if (!subs.length) return { ...empty, title, owner, subtitles: [] };
    const pick = pickBiliSubtitle(subs);
    if (!pick || !pick.subtitle_url) return { ...empty, title, owner, subtitles: subs.map((s) => s.lan) };
    let url = String(pick.subtitle_url);
    if (url.startsWith('//')) url = 'https:' + url;
    const doc = await json(url, { headers: hdr, timeout: 12000 });
    const lrc = subtitleToLrc((doc && doc.body) || []);
    if (!lrc) return { ...empty, title, owner, subtitles: subs.map((s) => s.lan) };
    return {
      lrc,
      tlyric: '',
      source: /^ai/i.test(String(pick.lan || '')) ? 'bilibili-ai' : 'bilibili-subtitle',
      subtitleLang: String(pick.lan || ''),
      title,
      owner,
      subtitles: subs.map((s) => s.lan),
    };
  } catch {
    return empty;
  }
}

/* ---------------- 每日推荐（首页推荐） / 心动电波（相关推荐连播） ---------------- */
const crypto = require('node:crypto');
const WBI_MIXIN = [46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52];
let wbiCache = null;

async function getWbiMixinKey() {
  if (wbiCache && Date.now() - wbiCache.at < 2 * 3600 * 1000) return wbiCache.key;
  const j = await json('https://api.bilibili.com/x/web-interface/nav', { headers: HEADERS });
  const img = String((j && j.data && j.data.wbi_img && j.data.wbi_img.img_url) || '');
  const sub = String((j && j.data && j.data.wbi_img && j.data.wbi_img.sub_url) || '');
  const imgKey = img.slice(img.lastIndexOf('/') + 1).split('.')[0];
  const subKey = sub.slice(sub.lastIndexOf('/') + 1).split('.')[0];
  if (!imgKey || !subKey) throw new ProviderError('FAIL', '哔哩哔哩：获取推荐签名失败，请稍后再试');
  const raw = imgKey + subKey;
  const key = WBI_MIXIN.map((i) => raw[i]).join('');
  wbiCache = { key, at: Date.now() };
  return key;
}

function wbiSign(params, mixinKey) {
  const p = { ...params, wts: Math.floor(Date.now() / 1000) };
  const query = Object.keys(p)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(String(p[k]).replace(/[!'()*]/g, ''))}`)
    .join('&');
  const w_rid = crypto.createHash('md5').update(query + mixinKey).digest('hex');
  return `${query}&w_rid=${w_rid}`;
}

function withBiliCookie(cookie, anon) {
  if (cookie && /buvid3=/.test(cookie)) return cookie;
  return [cookie, anon].filter(Boolean).join('; ');
}

/** 每日推荐：B 站首页推荐流（最多 30 条，仅保留普通视频） */
async function dailyRecommend(cookie = '') {
  const anon = await getCookie();
  const ck = withBiliCookie(cookie, anon);
  const hdr = { ...HEADERS, ...(ck ? { Cookie: ck } : {}) };
  const mixinKey = await getWbiMixinKey();
  const qs = wbiSign(
    {
      web_location: 1430650,
      y_num: 4,
      fresh_type: 4,
      feed_version: 'V8',
      fresh_idx: 1,
      fresh_idx_1h: 1,
      fetch_row: 1,
      brush: 1,
      homepage_ver: 1,
      ps: 30,
      last_y_num: 5,
      screen: '1920-1080',
      uniq_id: String(Date.now()),
    },
    mixinKey
  );
  const j = await json(`https://api.bilibili.com/x/web-interface/wbi/index/top/feed/rcmd?${qs}`, { headers: hdr });
  if (!j || j.code !== 0) throw new ProviderError('FAIL', (j && j.message) || '读取哔哩哔哩每日推荐失败，请稍后再试');
  const items = ((j.data && j.data.item) || []).filter((x) => x && x.goto === 'av' && x.bvid);
  const seen = new Set();
  const songs = [];
  for (const v of items) {
    if (seen.has(v.bvid)) continue;
    seen.add(v.bvid);
    songs.push(
      mapVideo({
        bvid: v.bvid,
        aid: v.id,
        cid: v.cid,
        title: v.title,
        author: (v.owner && v.owner.name) || '',
        pic: v.pic || '',
        duration: typeof v.duration === 'number' ? v.duration : 0,
      })
    );
  }
  return { songs };
}

/** 心动电波：以某个视频为种子取相关推荐，可一路连播 */
async function related(cookie = '', bvid = '') {
  if (!bvid) throw new ProviderError('FAIL', '缺少种子视频');
  const anon = await getCookie();
  const ck = withBiliCookie(cookie, anon);
  const hdr = { ...HEADERS, ...(ck ? { Cookie: ck } : {}) };
  const j = await json(`https://api.bilibili.com/x/web-interface/archive/related?bvid=${encodeURIComponent(bvid)}`, { headers: hdr });
  if (!j || j.code !== 0) throw new ProviderError('FAIL', (j && j.message) || '读取哔哩哔哩相关推荐失败，请稍后再试');
  const list = Array.isArray(j.data) ? j.data : [];
  const seen = new Set();
  const songs = [];
  for (const v of list) {
    if (!v || !v.bvid || seen.has(v.bvid)) continue;
    seen.add(v.bvid);
    songs.push(
      mapVideo({
        bvid: v.bvid,
        aid: v.aid,
        cid: v.cid,
        title: v.title,
        author: (v.owner && v.owner.name) || '',
        pic: v.pic || '',
        duration: typeof v.duration === 'number' ? v.duration : 0,
      })
    );
  }
  return { songs };
}

/* v5.21：B 站只有视频，没有歌单 / 专辑概念，明确标记不支持；v5.32：支持 UP 主（歌手）搜索 */
async function searchArtists(keyword, { limit = 10, page = 1 } = {}) {
  const cookie = await getCookie();
  const size = Math.max(1, Math.min(20, Number(limit) || 10));
  const data = await json(
    `https://api.bilibili.com/x/web-interface/search/type?search_type=bili_user&keyword=${encodeURIComponent(keyword)}&page=${Math.max(1, Number(page) || 1)}&page_size=${size}`,
    { headers: { ...HEADERS, ...(cookie ? { Cookie: cookie } : {}) } }
  );
  const list = Array.isArray(data?.data?.result) ? data.data.result : [];
  return list
    .filter((u) => u && (u.mid || u.mid === 0))
    .slice(0, size)
    .map((u) => ({
      platform: 'bilibili',
      id: String(u.mid),
      name: String(u.uname || '未知 UP 主').replace(/<[^>]+>/g, ''),
      cover: normalizeCover(u.upic || '', '@200w_200h_1c.webp'),
      alias: (u.official_verify && u.official_verify.desc) || String(u.usign || '').slice(0, 40),
      desc: String(u.usign || ''),
      songCount: Number(u.videos || 0) || 0,
      albumCount: 0,
    }));
}

async function artistSongs(id, metaIn = {}, opts = {}) {
  const name = String(metaIn.name || '').trim();
  const uid = String(id || metaIn.id || '');
  const cookie = await getCookie();
  const hdr = { ...HEADERS, ...(cookie ? { Cookie: cookie } : {}) };
  const sort = opts && opts.sort === 'new' ? 'new' : 'hot';
  // v5.36：最受欢迎 = 按播放量 click；最新 = 按投稿时间 pubdate
  const order = sort === 'new' ? 'pubdate' : 'click';
  let songs = [];
  const words = [name, uid].filter(Boolean).slice(0, 1);
  for (const kw of words) {
    try {
      const data = await json(
        `https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${encodeURIComponent(kw)}&page=1&page_size=50&order=${order}`,
        { headers: hdr }
      );
      const list = Array.isArray(data?.data?.result) ? data.data.result : [];
      const mine = list.filter((v) => v && (String(v.mid || '') === uid || !uid));
      songs = mine.map((v) => {
        const s = mapVideo(v);
        s.extra = { ...(s.extra || {}), playCount: Number(v.play || 0) || 0, pubTime: Number(v.pubdate || 0) || 0 };
        return s;
      });
      if (songs.length) break;
    } catch { /* 再试下一个关键词 */ }
  }
  if (songs.length > 1) {
    if (sort === 'hot' && songs.some((s) => s.extra && s.extra.playCount)) {
      songs = songs.slice().sort((a, b) => ((b.extra && b.extra.playCount) || 0) - ((a.extra && a.extra.playCount) || 0));
    } else if (sort === 'new' && songs.some((s) => s.extra && s.extra.pubTime)) {
      songs = songs.slice().sort((a, b) => ((b.extra && b.extra.pubTime) || 0) - ((a.extra && a.extra.pubTime) || 0));
    }
  }
  const info = {
    platform: 'bilibili',
    id: uid,
    name: name || 'UP 主',
    cover: metaIn.cover || '',
    alias: metaIn.alias || '',
    desc: metaIn.desc || '',
    songCount: Number(metaIn.songCount) || songs.length,
    albumCount: 0,
  };
  return { info, songs };
}

async function searchExt(keyword, type, { limit = 10, page = 1 } = {}) {
  if (type === 'artist') return { list: await searchArtists(keyword, { limit, page }) };
  return { list: [], unsupported: true };
}
async function albumSongs() {
  throw new ProviderError('UNSUPPORTED', '哔哩哔哩不支持专辑');
}
async function playlistDetail() {
  throw new ProviderError('UNSUPPORTED', '哔哩哔哩暂不支持公开歌单详情');
}

/* v5.36：哔哩哔哩视频评论（按点赞热度 + 最新分页） */
async function comments(song, { page = 1, limit = 20 } = {}) {
  const bvid = String(song && (song.extra && song.extra.bvid || song.id) || '').trim();
  let aid = Number(song && song.extra && song.extra.aid) || 0;
  const cookie = await getCookie();
  const hdr = { ...HEADERS, ...(cookie ? { Cookie: cookie } : {}) };
  if (!aid && /^BV/i.test(bvid)) {
    try {
      const v = await json(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`, { headers: hdr });
      aid = Number(v?.data?.aid) || 0;
    } catch { /* ignore */ }
  }
  const mapOne = (c) => {
    if (!c || !c.content || !c.content.message) return null;
    return {
      id: String(c.rpid || ''),
      user: (c.member && c.member.uname) || 'B站用户',
      avatar: String((c.member && c.member.avatar) || '').replace(/^http:\/\//, 'https://'),
      content: String(c.content.message).slice(0, 1200),
      time: (Number(c.ctime) || 0) * 1000,
      likes: Number(c.like) || 0,
      reply: null,
    };
  };
  if (!aid) return { hot: [], list: [], total: 0, more: false, source: 'bilibili', unsupported: true };
  const size = Math.max(1, Math.min(50, Number(limit) || 20));
  const pn = Math.max(1, Number(page) || 1);
  const sort = pn === 1 ? 1 : 0; // 首页按点赞热度，翻页按时间
  const j = await json(`https://api.bilibili.com/x/v2/reply?type=1&oid=${aid}&sort=${sort}&ps=${size}&pn=${pn}`, { headers: hdr });
  const d = j?.data || {};
  const hot = pn === 1 ? (d.hots || []).map(mapOne).filter(Boolean) : [];
  const list = (d.replies || []).map(mapOne).filter(Boolean);
  return { hot, list, total: Number(d?.page?.count || 0) || 0, more: list.length >= size, source: 'bilibili' };
}

module.exports = { meta, search, resolveUrl, lyric, mapVideo, getCookie, dailyRecommend, related, searchExt, albumSongs, playlistDetail, searchArtists, artistSongs, comments };