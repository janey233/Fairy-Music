'use strict';

/**
 * v5.73：MV / 视频检索与解析（主进程）
 *  - 搜索：网易云 MV、QQ 音乐 MV、酷狗 MV、哔哩哔哩视频
 *  - 解析：返回可直接交给本地代理播放的直链 + 请求头
 *  - 自动匹配：按当前歌曲的歌名 / 歌手 / 时长匹配最合适的 MV（动态 MV 封面使用）
 */

const { json } = require('./providers/http');
const { decodeEntities, normalizeCover } = require('./providers/util');
const { providers } = require('./providers');

const PLATFORM_LABEL = { netease: '网易云音乐', qq: 'QQ 音乐', kugou: '酷狗音乐', bilibili: '哔哩哔哩' };
const ALL_PLATFORMS = ['netease', 'qq', 'kugou', 'bilibili'];

const NE_HEADERS = { Referer: 'https://music.163.com/' };
const QQ_HEADERS = { Referer: 'https://y.qq.com/' };
const KG_HEADERS = { Referer: 'https://www.kugou.com/' };
const BILI_HEADERS = { Referer: 'https://www.bilibili.com/', Origin: 'https://www.bilibili.com' };

/* ---------------- 小型 TTL 缓存 ---------------- */
function makeCache(ttl, max) {
  const map = new Map();
  return {
    get(key) {
      const hit = map.get(key);
      if (!hit) return undefined;
      if (Date.now() - hit.at > ttl) { map.delete(key); return undefined; }
      return hit.v;
    },
    set(key, v) {
      if (map.size >= max) {
        const first = map.keys().next().value;
        map.delete(first);
      }
      map.set(key, { at: Date.now(), v });
      return v;
    },
  };
}
const searchCache = makeCache(10 * 60 * 1000, 120);
const resolveCache = makeCache(6 * 60 * 1000, 80);
const matchCache = makeCache(20 * 60 * 1000, 80);

/* ---------------- B 站匿名指纹 ---------------- */
let biliFp = '';
let biliFpAt = 0;
async function biliAnonCookie() {
  if (biliFp && Date.now() - biliFpAt < 6 * 3600 * 1000) return biliFp;
  try {
    const d = await json('https://api.bilibili.com/x/frontend/finger/spi', { headers: BILI_HEADERS, timeout: 7000 });
    if (d && d.data && d.data.b_3) biliFp = `buvid3=${d.data.b_3}; buvid4=${d.data.b_4 || ''}`;
  } catch { /* ignore */ }
  biliFpAt = Date.now();
  return biliFp;
}
async function biliHeaders(userCookie) {
  const anon = await biliAnonCookie();
  let ck = String(userCookie || '');
  if (ck && !/buvid3=/.test(ck) && anon) ck = `${ck}; ${anon}`;
  if (!ck) ck = anon;
  return { ...BILI_HEADERS, ...(ck ? { Cookie: ck } : {}) };
}

function toSeconds(v) {
  const n = Number(v) || 0;
  if (!n) return 0;
  return n > 3600 ? Math.round(n / 1000) : Math.round(n);
}
function stripHtml(s) {
  return decodeEntities(String(s || '').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
}

/* ---------------- 各平台 MV 搜索 ---------------- */
async function searchNetease(keyword, limit) {
  const j = await json(
    `https://music.163.com/api/cloudsearch/pc?s=${encodeURIComponent(keyword)}&type=1004&limit=${limit}&offset=0`,
    { headers: NE_HEADERS, timeout: 8000 }
  );
  const list = (j && j.result && Array.isArray(j.result.mvs) ? j.result.mvs : []).slice(0, limit);
  return list.map((m) => ({
    platform: 'netease',
    platformName: PLATFORM_LABEL.netease,
    id: String(m.id),
    title: String(m.name || '未命名 MV'),
    artist: String(m.artistName || (Array.isArray(m.artists) ? m.artists.map((a) => a && a.name).filter(Boolean).join(' / ') : '') || '未知歌手'),
    cover: normalizeCover(m.cover || ''),
    duration: toSeconds(m.duration),
    playCount: Number(m.playCount) || 0,
    url: `https://music.163.com/mv/?id=${m.id}`,
  }));
}

async function searchQQ(keyword, limit) {
  const payload = {
    comm: { g_tk: 5381, uin: '0', format: 'json', inCharset: 'utf-8', outCharset: 'utf-8', notice: 0, platform: 'h5', needNewCode: 1, ct: 23, cv: 0 },
    req_0: {
      module: 'music.search.SearchCgiService',
      method: 'DoSearchForQQMusicDesktop',
      param: { remoteplace: 'txt.mqq.all', searchid: '64237725668973550', search_type: 4, query: keyword, page_num: 1, num_per_page: limit },
    },
  };
  const j = await json('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    method: 'POST',
    headers: { ...QQ_HEADERS, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    timeout: 8000,
  });
  const list = (j && j.req_0 && j.req_0.data && j.req_0.data.body && j.req_0.data.body.mv && j.req_0.data.body.mv.list) || [];
  return list.slice(0, limit).map((m) => ({
    platform: 'qq',
    platformName: PLATFORM_LABEL.qq,
    id: String(m.v_id || m.vid || ''),
    title: stripHtml(m.mv_name || m.mvName_hilight || '未命名 MV'),
    artist: String(m.singer_name || (Array.isArray(m.singer_list) ? m.singer_list.map((s) => s && s.name).filter(Boolean).join(' / ') : '') || '未知歌手'),
    cover: normalizeCover(m.mv_pic_url || ''),
    duration: toSeconds(m.duration),
    playCount: Number(m.play_count) || 0,
    url: m.v_id ? `https://y.qq.com/n/ryqq/mv/${m.v_id}` : '',
  })).filter((x) => x.id);
}

async function searchKugou(keyword, limit) {
  const j = await json(
    `https://mobiles.kugou.com/api/v3/search/mv?format=json&keyword=${encodeURIComponent(keyword)}&page=1&pagesize=${limit}`,
    { headers: KG_HEADERS, timeout: 8000 }
  );
  const list = (j && j.data && Array.isArray(j.data.info) ? j.data.info : []).slice(0, limit);
  return list.map((m) => ({
    platform: 'kugou',
    platformName: PLATFORM_LABEL.kugou,
    id: String(m.hash || ''),
    title: String(m.filename || '未命名 MV'),
    artist: String(m.singername || '未知歌手'),
    cover: normalizeCover(m.imgurl || ''),
    duration: toSeconds(m.duration),
    playCount: Number(m.historyheat) || 0,
    url: m.hash ? `https://www.kugou.com/mv/${m.hash}` : '',
  })).filter((x) => x.id);
}

async function searchBilibili(keyword, limit) {
  const p = providers.bilibili;
  if (!p || typeof p.search !== 'function') return [];
  const list = await p.search(keyword, { limit, page: 1 });
  return (Array.isArray(list) ? list : []).slice(0, limit).map((v) => ({
    platform: 'bilibili',
    platformName: PLATFORM_LABEL.bilibili,
    id: String(v.id || ''),
    title: stripHtml(v.title || '未命名视频'),
    artist: stripHtml(v.artist || '未知 UP 主'),
    cover: normalizeCover(v.cover || ''),
    duration: toSeconds(v.duration),
    playCount: 0,
    url: v.url || `https://www.bilibili.com/video/${v.id}`,
  })).filter((x) => x.id);
}

const SEARCHERS = { netease: searchNetease, qq: searchQQ, kugou: searchKugou, bilibili: searchBilibili };

/**
 * 搜索 MV / 视频
 * @param {{ keyword?: string, platforms?: string[], limit?: number }} opts
 */
async function searchMV(opts = {}) {
  const keyword = String(opts.keyword || '').trim().slice(0, 80);
  if (!keyword) return { items: [], errors: [] };
  const want = Array.isArray(opts.platforms) && opts.platforms.length ? opts.platforms.filter((p) => SEARCHERS[p]) : ALL_PLATFORMS;
  const limit = Math.max(1, Math.min(20, Number(opts.limit) || 8));
  const errors = [];
  const results = await Promise.all(want.map(async (p) => {
    const key = `s:${p}:${keyword}:${limit}`;
    const hit = searchCache.get(key);
    if (hit) return hit;
    try {
      const arr = await (SEARCHERS[p])(keyword, limit);
      return searchCache.set(key, arr || []);
    } catch (err) {
      errors.push(`${PLATFORM_LABEL[p] || p}：${err && err.message ? err.message : '搜索失败'}`);
      return [];
    }
  }));
  // 交错合并：各平台结果轮流出现，避免首页被单一平台占满
  const items = [];
  const maxLen = Math.max(0, ...results.map((r) => r.length));
  for (let i = 0; i < maxLen; i++) {
    for (const arr of results) {
      if (arr[i] && arr[i].id) items.push(arr[i]);
    }
  }
  return { items, errors };
}

/* ---------------- 各平台 MV 解析 ---------------- */
async function resolveNetease(id, prefer) {
  const j = await json(`https://music.163.com/api/mv/detail?id=${encodeURIComponent(id)}`, { headers: NE_HEADERS, timeout: 9000 });
  const d = (j && j.data) || {};
  const brs = d.brs && typeof d.brs === 'object' ? d.brs : {};
  const order = prefer === 'high' ? ['1080', '720', '480', '240'] : ['720', '480', '1080', '240'];
  for (const k of order) {
    if (brs[k]) {
      return {
        url: brs[k],
        headers: NE_HEADERS,
        quality: `${k}P`,
        title: d.name || '',
        artist: d.artistName || '',
        duration: toSeconds(d.duration),
        cover: normalizeCover(d.cover || ''),
      };
    }
  }
  throw new Error('网易云没有返回可播放的 MV 地址');
}

async function resolveQQ(id, prefer) {
  const vid = String(id || '');
  if (!vid) throw new Error('缺少 MV 标识');
  const payload = {
    comm: { ct: 24, cv: 4747474, format: 'json', inCharset: 'utf-8', outCharset: 'utf-8', platform: 'yqq.json' },
    req_0: { module: 'gosrf.Stream.MvUrlProxy', method: 'GetMvUrls', param: { vids: [vid], request_typet: 10001 } },
  };
  const j = await json('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    method: 'POST',
    headers: { ...QQ_HEADERS, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    timeout: 9000,
  });
  const mv = j && j.req_0 && j.req_0.data && j.req_0.data[vid];
  const mp4 = (mv && Array.isArray(mv.mp4) ? mv.mp4 : []).filter((x) => x && (Array.isArray(x.freeflow_url) ? x.freeflow_url[0] : x.freeflow_url));
  if (!mp4.length) throw new Error('QQ 音乐没有返回可播放的 MV 地址');
  const rank = (x) => Number(x.filetype) || 0;
  const usable = mp4.filter((x) => Number(x.fileSize) > 0 && rank(x) > 0);
  const pools = prefer === 'high' ? usable : usable.filter((x) => rank(x) <= 30);
  const pickList = pools.length ? pools : usable.length ? usable : mp4;
  pickList.sort((a, b) => rank(a) - rank(b));
  const pick = prefer === 'high' ? pickList[pickList.length - 1] : pickList[pickList.length - 1];
  const rawUrl = Array.isArray(pick.freeflow_url) ? pick.freeflow_url[0] : pick.freeflow_url;
  const label = { 10: '360P', 20: '480P', 30: '720P', 40: '1080P', 50: '4K' }[rank(pick)] || 'MV';
  return { url: rawUrl, headers: QQ_HEADERS, quality: label, duration: toSeconds(mv.duration) };
}

async function resolveKugou(id, prefer) {
  const hash = String(id || '');
  if (!hash) throw new Error('缺少 MV 标识');
  const j = await json(
    `https://m.kugou.com/app/i/mv.php?cmd=100&hash=${encodeURIComponent(hash)}&ismp3=0&ext=mp4`,
    { headers: { ...KG_HEADERS, Referer: 'https://m.kugou.com/' }, timeout: 9000 }
  );
  const d = (j && j.mvdata) || {};
  const order = ['sq', 'hd', 'sd', 'ld'];
  if (prefer === 'high') { /* sq 优先 */ } else {
    const idx = order.indexOf('hd');
    if (idx >= 0) order.splice(idx, 1);
    order.unshift('hd');
  }
  for (const k of order) {
    const x = d[k];
    if (!x) continue;
    const u = x.downurl || (Array.isArray(x.backupdownurl) ? x.backupdownurl[0] : '');
    if (u) {
      const label = { sq: '超清', hd: '高清', sd: '标清', ld: '流畅' }[k] || 'MV';
      return { url: u, headers: KG_HEADERS, quality: label };
    }
  }
  throw new Error('酷狗没有返回可播放的 MV 地址');
}

async function resolveBilibili(id, prefer, userCookie) {
  const bvid = String(id || '');
  if (!/^BV[0-9A-Za-z]+$/.test(bvid)) throw new Error('无效的哔哩哔哩视频编号');
  const hdr = await biliHeaders(userCookie);
  let cid = '';
  let title = '';
  let duration = 0;
  let cover = '';
  try {
    const v = await json(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`, { headers: hdr, timeout: 8000 });
    const d = (v && v.data) || {};
    cid = d.cid || (Array.isArray(d.pages) && d.pages[0] && d.pages[0].cid) || '';
    title = d.title || '';
    duration = toSeconds(d.duration);
    cover = normalizeCover(d.pic || '');
  } catch { /* ignore */ }
  if (!cid) throw new Error('无法读取该 B 站视频的信息');
  let data = null;
  const qn = prefer === 'high' ? 80 : 64;
  try {
    const p = await json(
      `https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(bvid)}&cid=${cid}&qn=${qn}&fnval=1&fnver=0&fourk=0&otype=json&try_look=1`,
      { headers: hdr, timeout: 9000 }
    );
    data = p && p.data;
  } catch { /* ignore */ }
  if (!data) {
    const p = await json(
      `https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(bvid)}&cid=${cid}&qn=64&fnval=16&fnver=0&fourk=0&otype=json`,
      { headers: hdr, timeout: 9000 }
    );
    data = p && p.data;
  }
  let url = '';
  let label = '';
  if (data && Array.isArray(data.durl) && data.durl[0] && data.durl[0].url) {
    url = data.durl[0].url;
    const q = Number(data.quality) || 0;
    const map = { 16: '360P', 32: '480P', 64: '720P', 80: '1080P', 112: '1080P+', 116: '1080P60', 120: '4K' };
    label = map[q] || (data.quality ? `${data.quality}` : 'B站视频');
  } else if (data && data.dash && Array.isArray(data.dash.video) && data.dash.video.length) {
    const videos = data.dash.video.slice().sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0));
    const v = videos.find((x) => (x.codecid || 7) === 7) || videos[0];
    url = v.baseUrl || v.base_url || '';
    label = v.height ? `${v.height}P` : 'B站视频';
  }
  if (!url) throw new Error('该视频没有可用的播放地址（可能需要登录或为会员专享）');
  return { url, headers: hdr, quality: label, title, duration, cover };
}

const RESOLVERS = { netease: resolveNetease, qq: resolveQQ, kugou: resolveKugou, bilibili: resolveBilibili };

/**
 * 解析 MV / 视频直链
 * @param {{ platform: string, id: string }} item
 * @param {{ prefer?: 'high' | 'normal', cookie?: string }} opts
 */
async function resolveMV(item, opts = {}) {
  const platform = String((item && item.platform) || '');
  const id = String((item && item.id) || '');
  const fn = RESOLVERS[platform];
  if (!fn) throw new Error('不支持的视频来源');
  if (!id) throw new Error('缺少视频标识');
  const prefer = opts.prefer === 'high' ? 'high' : 'normal';
  const key = `r:${platform}:${id}:${prefer}`;
  const hit = resolveCache.get(key);
  if (hit) return hit;
  const out = await fn(id, prefer, opts.cookie || '');
  if (!out || !out.url) throw new Error('没有可用的播放地址');
  return resolveCache.set(key, { ...out, platform, id });
}

/* ---------------- 歌曲 → MV 自动匹配 ---------------- */
const BAD_TITLE_RE = /(教程|教学|指弹教学|翻弹|乐理|识谱|简谱|乐评|解析|reaction|测评|开箱|试听对比|购买建议|耳机评测|调音|混音|编曲|制作过程|鬼畜|混剪|台词|影视解说|电影解说|剧情|解说|采访|综艺|相声|小品|游戏实况|直播回放|vlog|伴奏|卡拉ok|ktv)/i;
const COMPIL_RE = /(合集|串烧|歌单|盘点|循环|一小时|1小时|\d+\s*小时|联唱|medley|playlist|top\s*\d+|首经典|首歌曲|热门歌曲|抖音热歌|听歌识曲|猜歌|挑战)/i;
const LIVE_RE = /(live|现场|演唱会|音乐节|翻唱|cover|翻自|remix|dj版|加速版|慢放版|纯音乐|instrumental)/i;

function compactText(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[()[\]{}（）【】《》〈〉「」『』"'“”‘’·•・,，.。!！?？:：;；、~～_\-—–/\\|+&@#%^*=]/g, '')
    .replace(/official|mv|hd|4k|1080p|720p|完整版|高清|超清|修复|中字|字幕|歌词版|lyricvideo/gi, '');
}
function artistTokens(artist) {
  return String(artist || '')
    .split(/[/、,&，;；×xX]|\s+(?:feat\.?|ft\.?|with)\s+/i)
    .map((s) => compactText(s))
    .filter((s) => s.length >= 1);
}
function titleCore(title) {
  return compactText(String(title || '').replace(/[（(【\[].*?[）)】\]]/g, ' '));
}
function scoreCandidate(song, cand) {
  const st = titleCore(song.title);
  const stFull = compactText(song.title);
  const ct = compactText(cand.title);
  if (!st || !ct) return -100;
  let score = 0;
  if (ct === st || ct === stFull) score += 58;
  else if (ct.includes(st) || (stFull.length > 2 && ct.includes(stFull))) score += 42;
  else {
    // 标题可能被拆开或带前后缀：用连续 2 字片段覆盖率判断
    let hit = 0;
    const src = st.length >= 2 ? st : stFull;
    const step = src.length > 6 ? 2 : 1;
    let total = 0;
    for (let i = 0; i + 2 <= src.length; i += step) {
      total++;
      if (ct.includes(src.slice(i, i + 2))) hit++;
    }
    score += total ? Math.round((hit / total) * 34) : 0;
  }
  const at = artistTokens(song.artist);
  const hay = `${ct}${compactText(cand.artist)}`;
  let artistHit = 0;
  for (const t of at) if (t && t.length >= 2 && hay.includes(t)) artistHit++;
  if (at.length && artistHit) score += 22 + Math.min(10, artistHit * 4);
  const sd = Number(song.duration) || 0;
  const cd = Number(cand.duration) || 0;
  if (sd > 30 && cd > 30) {
    const diff = Math.abs(sd - cd);
    if (diff <= 4) score += 28;
    else if (diff <= 10) score += 16;
    else if (diff <= 20) score += 5;
    else if (diff > 45) score -= 8;
  }
  const rawTitle = String(cand.title || '');
  if (BAD_TITLE_RE.test(rawTitle) || COMPIL_RE.test(rawTitle)) score -= 55;
  if (LIVE_RE.test(rawTitle)) score -= 24;
  if (/\bmv\b|official|官方|1080|4k|高清|修复/i.test(rawTitle)) score += 6;
  if (cand.platform === 'netease' || cand.platform === 'qq' || cand.platform === 'kugou') score += 6;
  if (cand.platform === song.platform) score += 8;
  const pc = Number(cand.playCount) || 0;
  if (pc > 100000) score += 5;
  return score;
}

async function resolveSongBilibiliDirect(song, opts) {
  const bvid = String((song && (song.id || (song.extra && song.extra.bvid))) || '');
  if (!/^BV[0-9A-Za-z]+$/.test(bvid)) return null;
  const item = {
    platform: 'bilibili',
    platformName: PLATFORM_LABEL.bilibili,
    id: bvid,
    title: song.title || '哔哩哔哩视频',
    artist: song.artist || '未知 UP 主',
    cover: normalizeCover(song.cover || ''),
    duration: toSeconds(song.duration),
    url: `https://www.bilibili.com/video/${bvid}`,
  };
  try {
    const resolved = await resolveMV(item, opts);
    return { item, resolved };
  } catch {
    return null;
  }
}

/**
 * 为正在播放的歌曲查找并解析 MV（动态 MV 封面使用）
 * @param {{ title?: string, artist?: string, duration?: number, platform?: string, id?: string, cover?: string }} song
 * @param {{ prefer?: 'high'|'normal', cookie?: string, searchOnly?: boolean }} opts
 */
async function findSongMV(song, opts = {}) {
  if (!song || !String(song.title || '').trim()) return null;
  if (song.platform === 'bilibili') {
    const direct = await resolveSongBilibiliDirect(song, opts);
    if (direct) return direct;
  }
  const key = `m:${compactText(song.title)}|${compactText(song.artist)}|${Math.round(Number(song.duration) || 0)}`;
  const cached = matchCache.get(key);
  if (cached !== undefined) {
    if (!cached) return null;
    if (opts.searchOnly) return { item: cached, resolved: null };
    try {
      const resolved = await resolveMV(cached, opts);
      return { item: cached, resolved };
    } catch {
      return null;
    }
  }
  const keyword = `${String(song.title || '').trim()} ${String((artistTokens(song.artist) || [])[0] ? String(song.artist).split(/[/、,&，]/)[0].trim() : '' || '').trim()}`.trim();
  const order = ['netease', 'qq', 'kugou', 'bilibili'];
  const candidates = [];
  await Promise.all(order.map(async (p) => {
    try {
      const arr = await (SEARCHERS[p])(p === 'bilibili' ? `${keyword} MV` : keyword, p === 'bilibili' ? 10 : 6);
      for (const c of arr || []) {
        const score = scoreCandidate(song, c);
        if (score >= 58) candidates.push({ c, score });
      }
    } catch { /* ignore */ }
  }));
  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0] ? candidates[0].c : null;
  matchCache.set(key, best);
  if (!best) return null;
  if (opts.searchOnly) return { item: best, resolved: null };
  try {
    const resolved = await resolveMV(best, opts);
    return { item: best, resolved };
  } catch {
    return null;
  }
}

module.exports = { searchMV, resolveMV, findSongMV, PLATFORM_LABEL, ALL_PLATFORMS, _scoreCandidate: scoreCandidate, _compactText: compactText };