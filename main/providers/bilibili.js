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
    title: decodeEntities(v.title || '').trim() || '未知视频',
    artist: decodeEntities(v.author || '').trim() || '未知 UP 主',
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

// B 站 playurl 常同时给主地址与 backupUrl；其中 *.mcdn.bilivideo.* / *.szbdyd.com 属于 P2P 节点，
// 容易断流。保持主/备候选同时，把正式 CDN 排到前面，P2P 节点仅作为最后兜底。
const BILI_P2P_HOST_RE = /(?:^|\.)mcdn\.bilivideo\.(?:com|cn)$|(?:^|\.)szbdyd\.com$/i;
function orderAudioUrls(rawList) {
  const official = [];
  const p2p = [];
  const seen = new Set();
  for (const raw of rawList || []) {
    const u = String(raw == null ? '' : raw).trim();
    if (!/^https?:\/\//i.test(u) || seen.has(u)) continue;
    seen.add(u);
    let host = '';
    try { host = new URL(u).hostname; } catch { host = ''; }
    (BILI_P2P_HOST_RE.test(host) ? p2p : official).push(u);
  }
  return official.concat(p2p);
}
function candidateUrlsFor(obj) {
  if (!obj) return [];
  const urls = [];
  for (const key of ['baseUrl', 'base_url', 'backupUrl', 'backup_url']) {
    const v = obj[key];
    if (Array.isArray(v)) urls.push(...v);
    else if (v) urls.push(v);
  }
  return orderAudioUrls(urls);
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
      const durlCandidates = candidateUrlsFor(data.durl[0]);
      return {
        url: durlCandidates[0] || data.durl[0].url,
        candidateUrls: durlCandidates,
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
  const candidates = candidateUrlsFor(pick.obj);
  const url = candidates[0] || pick.obj.baseUrl || pick.obj.base_url;
  const tier = pick.tier;
  const { label, detail } = streamLabel(pick);
  const target = requested === 'auto' ? eff : requested;
  return {
    url,
    candidateUrls: candidates,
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
 * v5.71：B 站歌词只认「视频本身确实是这首歌」：
 *  - 读视频信息（标题 / 分P / 分区 / 简介 / 标签 / 时长）判断是否为教程、盘点、串烧、歌单、超长循环等易误提取视频；
 *  - 优先取 B 站 AI 字幕（ai-zh）或人工字幕，过滤纯音乐符号、音效占位等噪声行；
 *  - 无可用字幕时顺带解析简介中的 LRC，并返回 meta 供上层做严格的书名号 / 歌名 / 歌手 / 标签 / 时长校验回退。
 */
function decodeEntities(s) {
  return String(s == null ? '' : s)
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return ''; } })
    .replace(/&#(\d+);/g, (_, d) => { try { return String.fromCodePoint(Number(d)); } catch { return ''; } });
}

const MUSIC_TIDS = new Set([3, 28, 29, 30, 31, 59, 130, 193]);
const BAD_VIDEO_RE = /(教程|教学|指弹教学|翻弹教学|乐理|识谱|简谱|谱例|乐评|解析|reaction|测评|开箱|试听对比|购买建议|耳机评测|调音|混音|母带|编曲|制作过程|鬼畜|混剪|台词|影视解说|电影解说|剧情|解说|采访|综艺|相声|小品|游戏实况|直播回放|vlog|MV解析|歌曲背后的故事|创作故事)/i;
const COMPILATION_RE = /(合集|串烧|歌单|盘点|循环|一小时|1小时|\d+\s*小时|联唱|medley|playlist|\bmix\b|top\s*\d+|首经典|首歌曲|热门歌曲|抖音热歌|金曲|听歌识曲|猜歌|挑战)/i;

function normalizeSubtitleText(raw) {
  let s = decodeEntities(raw || '').replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  // 去掉 B 站字幕里常见的提示音 / 掌声等占位
  if (/^[\[【(（]?\s*(?:音乐|纯音乐|伴奏|music|applause|笑声|掌声|laughter|instrumental|silence)\s*[\]】)）]?$/i.test(s)) return '';
  if (/^[♪♫♬🎵🎶\-—–_\s.。…~～]+$/.test(s)) return '';
  // 去掉首尾装饰符号
  s = s.replace(/^[♪♫♬🎵🎶\s]+/, '').replace(/[♪♫♬🎵🎶\s]+$/, '').trim();
  if (s.length > 160) s = s.slice(0, 160);
  return s;
}


/**
 * B站 AI 字幕碎片合并（纯函数）：B站 AI 字幕常把一句日文切成 0.3–0.8s 的短片段或前后缀重叠句，
 * 直接逐条转 LRC 会导致歌词以字幕碎片速度飞速略过。
 * 规则：去重相邻前缀重叠 → 按「句末标点优先断句、停顿 > 0.5s 断句、单句最长 3.4s / 38 字」合并 → 消除 <0.5s 的碎行。
 */
function mergeBiliSubtitleItems(items) {
  const clean = (Array.isArray(items) ? items : [])
    .map((x) => ({
      from: Math.max(0, Number(x && x.from) || 0),
      to: Math.max(0, Number(x && x.to) || 0),
      content: String((x && (x.content || x.text)) || '').replace(/\s+/g, ' ').trim(),
    }))
    .filter((x) => x.content && x.to >= x.from)
    .sort((a, b) => a.from - b.from);
  if (!clean.length) return [];

  // 合并前后缀重叠（如 "私は" + "私はこの" → "私はこの"）
  const isVocal = (str) => /^(啊+|嗯+|唔+|哦+|噢+|哈+|嘿+|呜+|啦+|la+|ら+|あ+|ん+|wow+|yeah|oh|ah)[~～!！…]?$/i.test(str);
  const deduped = [];
  for (const it of clean) {
    const prev = deduped[deduped.length - 1];
    if (prev && Math.abs(prev.from - it.from) < 0.02 && prev.content === it.content) continue;
    if (prev) {
      if (it.from >= prev.from && it.from - prev.from < 0.35 && (prev.content.includes(it.content) || it.content.includes(prev.content))) {
        if (it.content.length >= prev.content.length) { prev.content = it.content; prev.to = Math.max(prev.to, it.to); }
        else prev.to = Math.max(prev.to, it.to);
        continue;
      }
      let overlap = 0;
      const maxK = Math.min(prev.content.length, it.content.length, 18);
      for (let k = 1; k <= maxK; k++) {
        if (prev.content.slice(-k) === it.content.slice(0, k)) overlap = k;
      }
      if (overlap >= 2 && !isVocal(it.content) && it.content !== prev.content) {
        const rest = it.content.slice(overlap);
        if (rest) { prev.content += rest; prev.to = Math.max(prev.to, it.to); }
        continue;
      }
    }
    deduped.push({ from: it.from, to: Math.max(it.to, it.from + 0.2), content: it.content });
  }

  const endPunct = /[。！？!?…～~、，,；;：:・」』】）\)]$/;
  const out = [];
  let group = null;
  const flush = () => { if (group) { out.push(group); group = null; } };
  for (const it of deduped) {
    if (!group) { group = { from: it.from, to: it.to, content: it.content, lastPiece: it.content }; continue; }
    const gap = it.from - group.to;
    const newDur = it.to - group.from;
    const newLen = group.content.length + it.content.length;
    // 衬词（啊/la/ら 等）保留独立行与时间戳，普通日文碎片合并为完整短句
    const shouldBreak = gap > 0.55 || endPunct.test(group.content) || newDur > 3.4 || newLen > 38 || isVocal(it.content) || isVocal(group.lastPiece);
    if (shouldBreak) { flush(); group = { from: it.from, to: it.to, content: it.content, lastPiece: it.content }; }
    else {
      const sep = /[\u3040-\u30ff\u4e00-\u9fff]$/.test(group.content) && /[\u3040-\u30ff\u4e00-\u9fff]/.test(it.content[0]) ? '' : ' ';
      group.content += (/[a-zA-Z0-9]/.test(group.content.slice(-1)) && /[a-zA-Z0-9]/.test(it.content[0])) ? ' ' : sep;
      group.content += it.content;
      group.to = Math.max(group.to, it.to);
      group.lastPiece = it.content;
    }
  }
  flush();

  // 后处理：孤立 <0.45s 且文本极短的非叠词碎片并入相邻句（不影响真重复叠词行）
  const finalOut = [];
  for (const g of out) {
    const dur = g.to - g.from;
    const last = finalOut[finalOut.length - 1];
    if (dur < 0.42 && g.content.length <= 2 && !isVocal(g.content) && last && last.content !== g.content && g.from - last.to < 0.3 && (g.to - last.from) < 3.4) {
      last.content += g.content;
      last.to = Math.max(last.to, g.to);
    } else finalOut.push(g);
  }
  return finalOut;
}

/**
 * B站推荐音乐筛选（纯函数）：剔除游戏、日常、鬼畜、影视、科技等非音乐视频，只留音乐及音乐相关。
 */
function filterMusicBiliItems(list) {
  const arr = Array.isArray(list) ? list : [];
  const NEG_TNAME = /游戏|电竞|手游|单机|网游|王者荣耀|原神|日常|生活|搞笑|鬼畜|鬼畜调教|影视|电影|电视剧|纪录片|综艺|娱乐|明星|美食|科技|数码|汽车|时尚|美妆|穿搭|萌宠|动物|体育|健身|运动|舞蹈|翻跳|宅舞|动画综合|番剧|MAD|AMV|手书|绘画|手工|家居|房产|职场|财经|商业|知识|科学|科普|校园学习|考试|杂谈|资讯|军事|历史|人文历史|小剧场|乐评盘点/;
  const POS_TNAME = /音乐|翻唱|演奏|原创音乐|MV|VOCALOID|虚拟歌手|音乐现场|音乐综合|Hip-hop|电音|说唱|华语原创|日语翻唱/;
  const NEG_TITLE = /(实况|攻略|通关|解说|集锦|高光时刻|五杀|排位|吃鸡|抽卡|开箱|评测|测评|vlog|Vlog|VLOG|探店|穿搭|妆容|日常记录|整活|沙雕|爆笑|鬼畜|名场面|剧情剪辑|混剪|Reaction|reaction| reaction|游戏|手游|电竞)/;
  const POS_TITLE = /(MV|mv|Official|official|官方|完整版|歌曲|翻唱|原唱|新歌|单曲|主题曲|片尾曲|片头曲|OST|ost|cover|Cover|COVER|作曲|编曲|演唱|人声本家|音源|试听|歌词版|音频)/;

  return arr.filter((v) => {
    if (!v || !v.title) return false;
    const tname = String(v.tname || v.tname_v2 || v.catname || v.typename || v.partition || '');
    const tid = Number(v.tid || v.partition_id || 0);
    const title = String(v.title || '');
    const tagStr = String(Array.isArray(v.tag) ? v.tag.join(',') : (v.tag || v.tags || ''));
    const desc = String(v.desc || '');
    const dur = Number(v.duration || 0);

    // 时长过短（短视频日常）或过长（数小时录播合集）过滤
    if (dur > 0 && (dur < 35 || dur > 2400)) return false;

    if (tname) {
      if (NEG_TNAME.test(tname)) return false;
      if (POS_TNAME.test(tname)) return true;
    }
    // 音乐分区 tid：3(音乐总区) 及其常见子区、130(音乐综合)、28(原创音乐)、29(音乐现场)、30(VOCALOID)、31(翻唱)、59(演奏)、1003(MV)
    const musicTids = new Set([3, 28, 29, 30, 31, 59, 62, 1003, 130]);
    if (tid && musicTids.has(tid)) return true;

    if (NEG_TITLE.test(title)) {
      // 标题即使带歌名但含明显游戏/日常信号且无强音乐信号则剔除
      if (!POS_TITLE.test(title)) return false;
      if (NEG_TNAME.test(tname) || /游戏|鬼畜|生活|日常/.test(tagStr)) return false;
    }
    const posScore = (POS_TITLE.test(title) ? 2 : 0) + (/音乐|歌曲|翻唱|唱见|歌手|MV|PV/.test(tagStr) ? 2 : 0) + (/本家|歌ってみた|弾いてみた/.test(title + ' ' + tagStr) ? 2 : 0);
    // 分区为空时要求至少一点音乐信号；有非负分区时纯标题音乐信号也可通过
    if (posScore >= 2) return true;
    if (!tname && posScore === 0) return false;
    return !NEG_TITLE.test(title) && posScore >= 1 && dur >= 45;
  });
}

function subtitleToLrc(items) {
  const raw = (Array.isArray(items) ? items : [])
    .map((x) => ({
      from: Math.max(0, Number(x && x.from) || 0),
      to: Math.max(0, Number(x && x.to) || 0),
      content: normalizeSubtitleText((x && (x.content || x.text)) || ''),
    }))
    .filter((x) => x.content)
    .sort((a, b) => a.from - b.from);
  const arr = mergeBiliSubtitleItems(raw);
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
    // v6.9.93：只去掉「同一时间点同一文本」的完全重复字幕，保留连续重复歌词（如「啊 / 啊」「la / la」），否则时间轴整体错位
    const key = `${it.from.toFixed(2)}|${it.content}`;
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(`${fmt(it.from)}${it.content}`);
  }
  return lines.join('\n');
}

function parseLrcLastTime(lrc) {
  let last = 0;
  const re = /\[(\d+):(\d{1,2})(?:\.(\d{1,3}))?\]/g;
  let m;
  while ((m = re.exec(String(lrc || '')))) {
    const frac = m[3] ? Number('0.' + m[3].slice(0, 2)) : 0;
    const sec = Number(m[1]) * 60 + Number(m[2]) + frac;
    if (sec > last) last = sec;
  }
  return last;
}

/** 根据歌名、歌手与分区标签推断 B 站歌曲的原语言（ja / en / zh） */
function detectBiliLyricLang(song, tags) {
  const title = String((song && song.title) || '');
  const artist = String((song && song.artist) || '');
  const tagText = (Array.isArray(tags) ? tags : []).map((t) => String(t || '')).join(' ');
  const head = `${title} ${artist}`;
  if (/[぀-ゟ゠-ヿ]/.test(title) || /[぀-ゟ゠-ヿ]/.test(artist)) return 'ja';
  if (/(日语|日文|日本語|jpop|j-pop|日系|动漫歌曲|ACG)/i.test(tagText) || /日语|日文/.test(title)) return 'ja';
  const latin = (head.match(/[a-zA-Z]/g) || []).length;
  const cjk = (head.match(/[一-龥]/g) || []).length;
  if ((/(英语|英文|欧美|English)/i.test(tagText) && latin >= 4) || (latin >= 8 && latin > cjk * 1.5)) return 'en';
  return 'zh';
}

function isZhSubtitleLan(lan) {
  return /^(ai-zh|zh)/i.test(String(lan || '').trim());
}

/**
 * v6.9.93：按歌曲语言选择主字幕轨与中文翻译轨，不再无脑 ai-zh 优先把日语/英语歌强行配上中文字幕。
 * 返回 { primary, trans, onlyZhFallback }：
 *  - primary：主歌词轨（尽量与歌曲原语言一致）；
 *  - trans：中文翻译轨（主轨为非中文时附带，供歌词页译文开关显示）；
 *  - onlyZhFallback：歌曲是 ja/en 但 B 站只有中文字幕时为 true（上层优先走严格外部原语言歌词匹配，不拿中文字幕冒充原词）。
 */
function pickBiliSubtitle(subs, langHint = 'zh') {
  const usable = (Array.isArray(subs) ? subs : []).filter((s) => s && s.subtitle_url);
  const isManual = (s) => !/^ai[-_]/i.test(String(s.lan || ''));
  const zhSubs = usable.filter((s) => isZhSubtitleLan(s.lan));
  const nonZh = usable.filter((s) => !isZhSubtitleLan(s.lan));
  const byLan = (arr, re, manualFirst = true) => {
    const list = arr.filter((s) => re.test(String(s.lan || '')));
    if (!list.length) return null;
    if (manualFirst) return list.find(isManual) || list[0];
    return list[0];
  };
  const bestZh = byLan(zhSubs, /^zh/i, true) || zhSubs[0] || null;
  const hint = String(langHint || 'zh').toLowerCase();
  let primary = null;
  let onlyZhFallback = false;
  if (hint === 'ja') {
    primary = byLan(nonZh, /ja|jp/i, true) || nonZh.find(isManual) || nonZh[0] || null;
    if (!primary && zhSubs.length) onlyZhFallback = true;
  } else if (hint === 'en') {
    primary = byLan(nonZh, /^en|ai-en/i, true) || nonZh.find(isManual) || nonZh[0] || null;
    if (!primary && zhSubs.length) onlyZhFallback = true;
  } else {
    primary = byLan(zhSubs, /^zh/i, true) || zhSubs[0] || nonZh[0] || null;
  }
  const trans = primary && !isZhSubtitleLan(primary.lan) ? bestZh : null;
  return { primary, trans, onlyZhFallback };
}

/** 从视频信息判断是否适合提取 B 站字幕 / 回退匹配 */
const COMMENTARY_RE = /(为什么|为何|凭什么|怎么火的|如何|揭秘|幕后|背后的故事|故事|解读|解析|盘点|排行|排名|进化史|编年史|回忆杀|考古|你知道吗|一口气|带你|看懂|乐评|唱功|作词|作曲|编曲|爆火|翻火|神曲|冷知识|那些年|华语乐坛|回忆)/i;
function classifyVideo({ title, pageTitle, duration, pages, tid, tags }) {
  // 只检查视频标题 / 分P标题：标签和简介里的「歌单」「混音」等字样常出现在正常单曲投稿里，不能作为跳过依据
  const text = [title, pageTitle].join(' ');
  // 去掉《》/「」里的歌名后，剩余文案若像乐评 / 解说（为什么火、背后的故事、盘点…）则判为不可信
  const outside = text.replace(/[《〈][^》〉]*[》〉]/g, ' ').replace(/[「『][^」』]*[」』]/g, ' ');
  const commentary = COMMENTARY_RE.test(outside) && (outside.replace(/[\s\p{P}\p{S}]/gu, '').length >= 8);
  const bad = BAD_VIDEO_RE.test(text) || commentary;
  const comp = COMPILATION_RE.test(text);
  const tooLong = duration > 900;
  const multi = Number(pages) > 1;
  const inMusicZone = MUSIC_TIDS.has(Number(tid));
  // 教程 / 解说 / 盘点 / 合集类视频：字幕多半是口播或多首歌拼接而不是单曲歌词，一律不取字幕
  const skipSubtitle = bad || tooLong || comp;
  const skipFallback = bad || tooLong || comp;
  return { bad, comp, tooLong, multi, inMusicZone, skipSubtitle, skipFallback };
}

function extractDescLrc(desc) {
  const raw = decodeEntities(desc || '');
  if (!raw) return '';
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const stamped = lines.filter((l) => /^\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]/.test(l));
  if (stamped.length < 4) return '';
  return stamped.join('\n');
}

async function lyric(song, opts = {}) {
  const empty = {
    lrc: '', tlyric: '', source: '', subtitleLang: '', title: '', owner: '', subtitles: [],
    videoTitle: '', pageTitle: '', duration: 0, tid: 0, desc: '', tags: [], skipFallback: false,
  };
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

    // 始终读取 view：即使用歌里带了 cid，也需要标题 / 分P / 分区 / 时长 / 简介 / 标签来校验
    let d = {};
    try {
      const view = await json(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`, { headers: hdr });
      d = (view && view.data) || {};
    } catch { /* ignore */ }
    const videoTitle = decodeEntities(d.title || (song && song.title) || '').trim();
    const owner = String((d.owner && d.owner.name) || '');
    const pages = Array.isArray(d.pages) ? d.pages : [];
    let cid = (song && song.extra && song.extra.cid) || 0;
    let page = null;
    if (cid) page = pages.find((x) => String(x && x.cid) === String(cid)) || null;
    if (!page && pages.length) page = pages[0];
    if (!cid) cid = (page && page.cid) || d.cid || 0;
    let pageTitle = '';
    let duration = Number(d.duration) || 0;
    if (pages.length > 1) {
      const part = decodeEntities((page && page.part) || '').trim();
      if (part && !/^(?:p?\d+|第?\d+集|第?\d+p)$/i.test(part)) pageTitle = part;
      if (page && Number(page.duration)) duration = Number(page.duration);
    }
    const sourceTitle = pageTitle || videoTitle || String((song && song.title) || '');
    let tags = [];
    try {
      const t = await json(`https://api.bilibili.com/x/tag/archive/tags?bvid=${encodeURIComponent(bvid)}`, { headers: hdr, timeout: 8000 });
      tags = (Array.isArray(t && t.data) ? t.data : []).map((x) => String((x && x.tag_name) || '').trim()).filter(Boolean).slice(0, 24);
    } catch { /* ignore */ }
    const desc = decodeEntities(d.desc || '').trim();
    const meta = {
      title: sourceTitle,
      owner,
      videoTitle,
      pageTitle,
      duration: duration || Number((song && song.duration) || 0) || 0,
      tid: Number(d.tid) || 0,
      desc: desc.slice(0, 4000),
      tags,
      subtitles: [],
    };
    const info = classifyVideo({
      title: videoTitle, pageTitle, duration: meta.duration, pages: pages.length, tid: meta.tid, tags,
    });
    meta.skipFallback = info.skipFallback;
    meta.bad = info.bad;
    meta.comp = info.comp;
    meta.inMusicZone = info.inMusicZone;

    if (!cid) return { ...empty, ...meta, skipFallback: true };
    if (info.skipSubtitle) {
      // 教程 / 盘点 / 超长合集的字幕不可信，直接放弃，不猜
      return { ...empty, ...meta, skipFallback: info.skipFallback };
    }
    let subs = [];
    try {
      // v5.71：必须走 WBI 签名的 player/wbi/v2。未签名的 player/v2 在登录态下会下发随机/错位的 AI 字幕轨道
      // （同一 BV 连续请求返回不同视频的「中文」字幕，正是串到无关歌曲/口播内容的根因）。
      const qs = wbiSign({
        bvid,
        cid: Number(cid) || cid,
        ...(Number(d.aid) ? { aid: Number(d.aid) } : {}),
      }, await getWbiMixinKey());
      const p = await json(`https://api.bilibili.com/x/player/wbi/v2?${qs}`, { headers: hdr });
      subs = (p && p.data && p.data.subtitle && Array.isArray(p.data.subtitle.subtitles)) ? p.data.subtitle.subtitles : [];
    } catch { subs = []; }
    const lanList = subs.map((s) => String((s && s.lan) || ''));
    const langHint = detectBiliLyricLang({ title: String((song && song.title) || sourceTitle), artist: String((song && song.artist) || '') }, tags);
    const choice = pickBiliSubtitle(subs, langHint);
    const hdrSub = hdr;
    const fetchSub = async (track) => {
      if (!track || !track.subtitle_url) return null;
      let url = String(track.subtitle_url);
      if (url.startsWith('//')) url = 'https:' + url;
      try {
        const doc = await json(url, { headers: hdrSub, timeout: 12000 });
        const lrc = subtitleToLrc((doc && doc.body) || []);
        const lineCount = lrc ? lrc.split('\n').filter(Boolean).length : 0;
        if (!lrc || lineCount < 2 || lrc.replace(/\[[^\]]+\]/g, '').replace(/\s+/g, '').length < 6) return null;
        return { lrc, lan: String(track.lan || ''), lastTime: parseLrcLastTime(lrc) };
      } catch { return null; }
    };
    const validDur = Number(duration) || Number((song && song.duration) || 0) || 0;
    const timeOk = (lastTime) => !(validDur > 20 && lastTime > validDur + 20);
    const pick = choice.primary;
    const transPick = choice.trans;
    if (choice.onlyZhFallback) {
      // 只有中文字幕但歌曲是日语/英语：不要直接拿中文字幕当原词（交由上层严格外部原语言歌词匹配）
      return { ...empty, ...meta, subtitles: lanList, langMismatch: true, langHint };
    }
    if (pick && pick.subtitle_url) {
      const [mainSub, transSub] = await Promise.all([fetchSub(pick), transPick ? fetchSub(transPick) : Promise.resolve(null)]);
      if (mainSub && timeOk(mainSub.lastTime)) {
        return {
          lrc: mainSub.lrc,
          tlyric: transSub ? transSub.lrc : '',
          source: /^ai/i.test(String(pick.lan || '')) ? 'bilibili-ai' : 'bilibili-subtitle',
          subtitleLang: mainSub.lan,
          langHint,
          ...meta,
          subtitles: lanList,
        };
      }
    }
    const descLrc = extractDescLrc(desc);
    if (descLrc) {
      return { lrc: descLrc, tlyric: '', source: 'bilibili-desc', subtitleLang: '', ...meta, subtitles: lanList };
    }
    return { ...empty, ...meta, subtitles: lanList, langHint };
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
  const rawItems = ((j.data && j.data.item) || []).filter((x) => x && x.goto === 'av' && x.bvid);
  const musicItems = filterMusicBiliItems(rawItems);
  const seen = new Set();
  const songs = [];
  const pushV = (v) => {
    if (!v || seen.has(v.bvid) || songs.length >= 30) return;
    seen.add(v.bvid);
    songs.push(
      mapVideo({
        bvid: v.bvid,
        aid: v.id,
        cid: v.cid,
        title: v.title,
        author: (v.owner && v.owner.name) || (v.upname || '') || '',
        pic: v.pic || '',
        duration: typeof v.duration === 'number' ? v.duration : 0,
        tname: v.tname || '',
      })
    );
  };
  for (const v of musicItems) pushV(v);
  // 推荐流非音乐占比高时，自动从音乐区榜单补齐（只挑音乐相关）
  if (songs.length < 18) {
    try {
      const rk = await json('https://api.bilibili.com/x/web-interface/ranking/v2?rid=3&type=all', { headers: hdr, timeout: 8000 });
      const rkList = filterMusicBiliItems((rk && rk.data && rk.data.list) || []);
      for (const v of rkList) pushV(v);
    } catch { /* 补齐失败则返回已筛出的音乐条目 */ }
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

module.exports = { meta, search, resolveUrl, lyric, mapVideo, getCookie, dailyRecommend, related, searchExt, albumSongs, playlistDetail, searchArtists, artistSongs, comments, subtitleToLrc, mergeBiliSubtitleItems, filterMusicBiliItems, parseLrcLastTime, detectBiliLyricLang, pickBiliSubtitle, isZhSubtitleLan, __test: { orderAudioUrls, candidateUrlsFor } };