'use strict';

/**
 * v5.38：按歌名 / 歌手 / 时长跨平台匹配封面与歌词。
 * 用于本地音乐自动补全、哔哩哔哩无 AI 字幕时的回退歌词匹配。
 */

const { providers } = require('./providers');
const { requestBuffer } = require('./providers/http');

// 第二阶段：全局同曲置信度评分器（shared/track-match.js 为 ESM，主进程按需动态加载并缓存）
let _trackMatchPromise = null;
function loadTrackMatch() {
  if (!_trackMatchPromise) {
    try {
      const { pathToFileURL } = require('node:url');
      const path = require('node:path');
      const url = pathToFileURL(path.join(__dirname, '..', 'shared', 'track-match.js')).href;
      _trackMatchPromise = import(url).catch(() => null);
    } catch {
      _trackMatchPromise = Promise.resolve(null);
    }
  }
  return _trackMatchPromise;
}

const SEARCH_PLATFORMS = ['netease', 'qq', 'kugou'];
const SEARCH_LIMIT = 8;

const JUNK_CN = [
  '官方MV', '官方mv', '高音质', '无损音质', '无损', 'Hi-Res', 'HiRes', 'hi-res', 'hires', 'FLAC', 'flac',
  '4K超清', '4K修复', '4K', '8K', '2K', '2160P', '2160p', '1440P', '1440p', '1080P', '1080p', '720P', '720p', '60帧', '超清', '高清', '修复版', '修复', '重制版', '重制',
  '完整版', '纯享版', '纯享', '现场版', 'live版', '演唱会版', '演唱会', '翻唱版', '翻唱', 'cover', 'Cover',
  '动态歌词', '歌词版', '歌词MV', '歌词', '中文字幕', '中字', '双语字幕', '双语', '字幕版', '字幕', '可视化', 'visualizer', 'Visualizer',
  '官方音频', '官方', '原版', '原唱', '原曲', '伴奏版', '伴奏', '钢琴版', '吉他版', 'Remix', 'remix', 'DJ版', 'dj版',
  '循环版', '循环', '一小时', '1小时', '合集', '串烧', '歌单', '完整', '首发', '新歌', '超燃', '燃向', '神级现场', 'live', 'Live', 'LIVE',
  'MV', 'M/V', 'm/v', 'Official Video', 'Official MV', 'Official Music Video', 'Music Video', 'Lyric Video', 'Audio', 'audio',
];

const RE_GENERIC_ARTIST = /^(未知|未知歌手|未知艺人|未知艺术家|未知\s*UP\s*主|网络歌手|群星|various|unknown|unknown artist|本地音乐)$/i;

function decodeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return ''; } })
    .replace(/&#(\d+);/g, (_, d) => { try { return String.fromCodePoint(Number(d)); } catch { return ''; } });
}

function collapse(s) {
  return String(s == null ? '' : s).replace(/\s+/g, ' ').replace(/^[\s\-–—|｜_~·•/,，、:：]+|[\s\-–—|｜_~·•/,，、:：]+$/g, '').trim();
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripJunk(s) {
  let out = ` ${String(s == null ? '' : s)} `;
  const words = JUNK_CN.slice().sort((a, b) => b.length - a.length);
  for (const w of words) {
    if (/^[A-Za-z0-9/\-. ]+$/.test(w)) {
      const re = new RegExp(`(^|[\\s\\-_/|·•,，、:：【\\[（(])${escapeRe(w)}(?=$|[\\s\\-_/|·•,，、:：】\\]）)])`, 'gi');
      out = out.replace(re, '$1 ');
    } else {
      out = out.split(w).join(' ');
    }
  }
  // feat. / ft. 后的客串歌手
  out = out.replace(/\b(?:feat\.?|ft\.?)\s+[^\s)\]】]+/gi, ' ');
  return collapse(out);
}

function stripAttachedJunk(s) {
  // v5.71：清理紧贴中文的英文 / 数字噪声，如「晴天MV」「晴天4K修复」→「晴天」；以及「翻唱：」「原Key」等修饰
  let out = String(s == null ? '' : s);
  out = out.replace(/([\u3400-\u9fff])(?=(?:MV|M\/V|Official(?: Video| MV)?|Music Video|Lyric Video|Visualizer|Audio|Remix|Live|LIVE|HD|4K|8K|2K|2160P|1440P|1080P|720P|60帧|FLAC|Hi-?Res))/gi, '$1 ');
  out = out.replace(/(?:^|\s)(?:MV|M\/V|Official(?: Video| MV)?|Music Video|Lyric Video|Visualizer|Audio|HD|4K|8K|2K|2160P|1440p|1440P|1080P|720P|60帧|FLAC|Hi-?Res|原Key|升Key|降Key)(?=$|\s)/gi, ' ');
  return out;
}

function cleanDecor(s) {
  let out = decodeHtml(s);
  out = out.replace(/[（(【\[{][^）)】\]}]{0,60}[）)】\]}]/g, ' ');
  out = out.replace(/[《》]/g, ' ');
  out = stripJunk(out);
  out = stripAttachedJunk(out);
  out = out.replace(/\s{2,}/g, ' ').trim();
  return collapse(out);
}

const NON_ARTIST_RE = /[，。！？!?；;：:、“”"'‘’《》〈〉「」『』【】\[\]()（）\n\r]|翻唱|原唱|演唱|纯享|现场|完整|无损|音质|伴奏|钢琴|吉他|合集|串烧|歌单|循环|动态歌词|歌词版|官方|高清|超清|修复|重制|试听|录音棚|音乐|歌曲|男声|女声|女版|男版|合唱|混剪|原key|升key|降key|最好听|开口脆|开口跪|耳朵怀孕|神级|百万|宝藏|惊艳|翻火|爆火|经典|版$|第[一二三四五六七八九十\d]+|[\d]+\s*(?:首|分钟|小时)/i;
const ARTIST_PREFIX_RE = /^(?:原唱|翻唱|演唱|歌手|歌曲|音乐|来源|by|cover|翻自|来自|致敬)\s*[:：]?\s*/i;
const ARTIST_KEYWORD_RE = /(?:翻唱|原唱|演唱|翻自|cover|by)\s*[:：]?/i;

function cleanArtistHint(v) {
  let s = collapse(decodeHtml(v || '').replace(/[“”"'‘’「」『』（）()【】\[\]]/g, ' '));
  if (!s) return '';
  // 「原Key翻唱周董」→ 取最后一段 → 「周董」
  const parts = s.split(ARTIST_KEYWORD_RE).map((x) => collapse(x.replace(ARTIST_PREFIX_RE, ''))).filter(Boolean);
  if (parts.length > 1) s = parts[parts.length - 1];
  s = collapse(s.replace(ARTIST_PREFIX_RE, '').replace(/^(?:原key|升key|降key|key)\s*/i, ''));
  if (!s || s.length < 2 || s.length > 16) return '';
  if (/^[\d\s.,:：\-–—]+$/.test(s)) return '';
  if (NON_ARTIST_RE.test(s)) return '';
  if (RE_GENERIC_ARTIST.test(s)) return '';
  if (/^(?:版|live|remix|cover|dj|翻唱|完整版|纯音乐)$/i.test(s)) return '';
  return s;
}

/** 从歌名 / 视频标题中尽量解析出「歌名」和「歌手」 */
function extractSongInfo(title, artist) {
  const rawTitle = decodeHtml(title || '').trim();
  let rawArtist = decodeHtml(artist || '').trim();
  if (RE_GENERIC_ARTIST.test(rawArtist)) rawArtist = '';
  let song = '';
  let artistGuess = '';
  const alts = [];
  const artistHints = [];
  const pushAlt = (v) => { const c = cleanDecor(v); if (c && !alts.some((x) => norm(x) === norm(c)) && norm(c) !== norm(song)) alts.push(c); };
  const pushHint = (v) => {
    const c = cleanArtistHint(v);
    if (!c) return '';
    if (!artistHints.some((x) => norm(x) === norm(c))) artistHints.push(c);
    return c;
  };

  // v5.71：收集全部书名号内的歌名；多个不同《》视为串烧 / 合集，标记为高歧义
  const books = [];
  const bookRe = /[《〈]([^》〉]{1,80})[》〉]/g;
  let bmBook;
  while ((bmBook = bookRe.exec(rawTitle))) {
    const v = collapse(decodeHtml(bmBook[1]));
    if (v && !books.some((x) => norm(x) === norm(v))) books.push(v);
  }
  const ambiguous = books.length > 1;
  const bookTitle = books.length === 1 ? books[0] : '';

  // 把「」『』或较长的中文引号当作歌词摘句，解析歌名/歌手时忽略
  const titleForParse = rawTitle
    .replace(/[「『][^」』]{5,}[」』]/g, ' ')
    .replace(/“[^”]{6,}”/g, ' ');

  if (bookTitle) {
    song = bookTitle;
    // 书名号前后紧挨着的短词通常是歌手，如「周杰伦《夜曲》」「《夜曲》- 周杰伦」「原Key翻唱周董《晴天》」
    const bm = titleForParse.match(/[《〈]([^》〉]{1,80})[》〉]/);
    const full = bm ? bm[0] : '';
    const bIdx = full ? titleForParse.indexOf(full) : -1;
    const beforeTxt = bIdx > 0 ? titleForParse.slice(0, bIdx) : '';
    const afterTxt = bIdx >= 0 ? titleForParse.slice(bIdx + full.length) : '';
    const SPLIT_RE = /[丨|｜\-–—_/／·:：,，、;；+＋\s\[\]【】()（）]+/;
    const afterParts = afterTxt.split(SPLIT_RE).map((x) => x.trim()).filter(Boolean);
    const beforeParts = beforeTxt.split(SPLIT_RE).map((x) => x.trim()).filter(Boolean);
    // 歌手最可能出现在：书名号后第一个有效短词，或书名号前最后一个有效短词
    const hAfter = pushHint(afterParts[0] || '');
    const hBefore = pushHint(beforeParts[beforeParts.length - 1] || '');
    // 若前一个词是「翻唱周董」这类粘连词，cleanArtistHint 已取最后一段
    artistGuess = hAfter || hBefore || '';
    pushAlt(bookTitle);
  }

  if (ambiguous) {
    for (const b of books) pushAlt(b);
  }

  // 括号 / 方括号中的短词：可能是歌手（【周杰伦】夜曲）也可能是被忽略修饰（【4K修复】【翻唱】）
  const bracketRe = /[【\[（(]([^】\]）)]{1,24})[】\]）)]/g;
  let bm;
  while ((bm = bracketRe.exec(titleForParse))) {
    const inner = bm[1];
    const hint = pushHint(inner);
    if (!bookTitle && !ambiguous) {
      // 括号里也可能是歌名（如「【晴天】周杰伦」）：入选备选歌名时必须通过干净度 / 非修饰词校验
      const c = cleanDecor(inner);
      if (c && c.length >= 1 && c.length <= 30 && !VERSION_TAG_RE.test(inner) && !NON_ARTIST_RE.test(c) && !JUNK_CN.includes(c)) pushAlt(c);
      else if (hint && !JUNK_CN.includes(hint)) pushAlt(hint);
    }
  }

  let cleaned = titleForParse.replace(/[《》〈〉]/g, ' ');
  cleaned = cleanDecor(cleaned);

  if (!song) {
    // v5.71：拆分「歌手 - 歌名」/「歌名 - 歌手」：不默认偏信上传者（rawArtist），把各片段都放进 alts，由匹配分数决定顺序
    const parts = cleaned.split(/\s*(?:[-–—|｜_~•丨/／]|\s{2,})\s*/).map(collapse).filter(Boolean);
    if (parts.length >= 2) {
      const cleanRaw = norm(rawArtist);
      let rawIdx = -1;
      if (cleanRaw) rawIdx = parts.findIndex((p) => norm(p) === cleanRaw || sim(norm(p), cleanRaw) >= 0.82);
      if (rawIdx >= 0 && parts.length === 2) {
        const other = parts[1 - rawIdx];
        if (other) { song = other; artistGuess = parts[rawIdx]; }
      } else {
        // 常见歌名文件命名是「歌手 - 歌名」，但用户上传的 B 站标题经常反过来；保留主猜 + 全部片段作为候选
        const first = parts[0];
        const rest = parts.slice(1).join(' ');
        song = rest || first;
        const hFirst = pushHint(first);
        artistGuess = hFirst || '';
        for (const pt of parts) pushAlt(pt);
        pushAlt(rest);
        pushAlt(cleaned);
      }
    } else {
      song = cleaned;
      // 单段标题也可能是「【歌手】歌名」或「【歌名】歌手」，把剩余文字与括号内容都当歌手线索
      pushHint(cleaned);
      // 只有上传者与标题长度相近且确实出现在标题里时才剔除，避免把歌名里的词当上传者删掉
      if (rawArtist) {
        const a = escapeRe(rawArtist);
        const re = new RegExp(`^${a}\\s*[-–—]?\\s*|\\s*[-–—]?\\s*${a}$`, 'i');
        const trimmed = collapse(cleaned.replace(re, ''));
        if (trimmed && trimmed.length >= 1 && trimmed !== cleaned) song = trimmed;
      }
    }
  }

  if (!artistGuess) artistGuess = artistHints[0] || rawArtist || '';
  // 上传者只作为弱提示，不冒充从标题里解析出的歌手
  song = cleanDecor(song) || cleaned || rawTitle;
  if (!song) song = rawTitle;
  const rawClean = cleanDecor(cleaned);
  const altFinal = alts.filter((a) => norm(a) !== norm(song));
  if (rawClean && norm(rawClean) !== norm(song) && !altFinal.some((x) => norm(x) === norm(rawClean))) altFinal.push(rawClean);
  return {
    title: song.slice(0, 120),
    artist: (artistGuess || '').slice(0, 80),
    artistHints: artistHints.slice(0, 6).map((a) => a.slice(0, 80)),
    alts: altFinal.slice(0, 6).map((a) => a.slice(0, 120)),
    rawClean: rawClean.slice(0, 140),
    rawTitle,
    rawArtist,
    bookTitle: bookTitle.slice(0, 120),
    ambiguous,
  };
}

function norm(s) {
  return String(s == null ? '' : s)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\-_/\\|｜·•.,，。!！?？'"“”‘’`~～@#%^&*+=:：;；()（）\[\]【】《》<>〈〉「」『』]/g, '');
}

/** 去掉候选歌名里的版本说明，如 "晴天 (Live)" → "晴天"；并清理紧贴的 MV / 4K 等噪声 */
function baseTitle(s) {
  const raw = decodeHtml(s).replace(/[（(【\[{][^）)】\]}]{0,40}[）)】\]}]/g, ' ');
  return norm(stripAttachedJunk(stripJunk(raw)));
}

function bigramDice(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const ga = new Map();
  for (let i = 0; i < a.length - 1; i++) {
    const g = a.slice(i, i + 2);
    ga.set(g, (ga.get(g) || 0) + 1);
  }
  let inter = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const g = b.slice(i, i + 2);
    const n = ga.get(g) || 0;
    if (n > 0) { inter++; ga.set(g, n - 1); }
  }
  return (2 * inter) / (a.length - 1 + (b.length - 1));
}

function sim(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.includes(b) || b.includes(a)) {
    const mn = Math.min(a.length, b.length);
    const mx = Math.max(a.length, b.length);
    // v5.71：包含关系不再给高分（「晴天」vs「晴天漫话」只有 0.70），避免短歌名串到无关长歌名
    return Math.min(0.92, 0.56 + 0.28 * (mn / mx));
  }
  const d = bigramDice(a, b);
  // 单字歌名（如「枫」「晴」）退化为字符包含 / 编辑距离近似
  if (a.length <= 2 || b.length <= 2) {
    const sa = new Set(a.split(''));
    let hit = 0;
    for (const ch of b) if (sa.has(ch)) hit++;
    return Math.min(0.7, hit / Math.max(a.length, b.length) * 0.7);
  }
  return d;
}

function titleSimilarity(wantTitle, candTitle) {
  const w1 = norm(wantTitle);
  const c1 = norm(candTitle);
  const cBase = baseTitle(candTitle);
  const wBase = norm(String(wantTitle || '').replace(/[（(【\[{][^）)】\]}]{0,40}[）)】\]}]/g, ' '));
  const scores = [sim(w1, c1), sim(wBase, cBase), sim(w1, cBase), sim(wBase, c1)];
  return Math.max(...scores);
}

function artistSimilarity(wantArtist, candArtist) {
  if (!wantArtist || !candArtist) return 0;
  const split = (s) => String(s).split(/\s*(?:\/|&|、|,|，|;|；|\bfeat\.?\b|\bft\.?\b)\s*/i).map(norm).filter(Boolean);
  const wa = split(wantArtist);
  const ca = split(candArtist);
  if (!wa.length || !ca.length) return 0;
  let best = 0;
  for (const a of wa) {
    if (RE_GENERIC_ARTIST.test(a)) continue;
    for (const b of ca) best = Math.max(best, sim(a, b));
  }
  // 整体字符串再比一次（艺人名里带空格 / 分隔符的情况）
  return Math.max(best, sim(norm(wantArtist).replace(/[、,/&]/g, ''), norm(candArtist).replace(/[、,/&]/g, '')));
}

function durationScore(d1, d2) {
  if (!(d1 > 0) || !(d2 > 0)) return 0;
  const diff = Math.abs(d1 - d2);
  if (diff <= 2) return 1;
  if (diff <= 6) return 0.8;
  if (diff <= 12) return 0.5;
  if (diff <= 25) return 0.2;
  return 0;
}

const VERSION_TAG_RE = /(伴奏|纯音乐|钢琴版|钢琴|吉他版|翻唱|粤语版|粤语|现场版|演唱会|加速版|降调|升调|慢速版|\bremix\b|\bdj\b|\blive\b|\bcover\b|\binstrumental\b|\bkaraoke\b|\bacoustic\b|\bdemo\b)/i;
function versionPenalty(wantTitles, candTitle) {
  const c = decodeHtml(candTitle || '');
  const m = c.match(VERSION_TAG_RE);
  if (!m) return 1;
  const key = String(m[1] || '').toLowerCase();
  const wanted = (wantTitles || []).some((t) => decodeHtml(t || '').toLowerCase().includes(key));
  return wanted ? 1 : 0.84;
}

function scoreCandidate(info, cand) {
  const titles = [info.title, ...(info.alts || [])].filter(Boolean);
  const primaryTs = info.title ? titleSimilarity(info.title, cand.title) : 0;
  let altTs = 0;
  for (const t of (info.alts || [])) altTs = Math.max(altTs, titleSimilarity(t, cand.title));
  let ts = Math.max(primaryTs, altTs);
  // 歌名/歌手次序不明时，只有「备选片段」比主歌名更像候选歌名才算 altOnly
  const altOnly = altTs > primaryTs + 1e-6;
  let as = 0;
  const addH = (h) => {
    if (!h || !norm(h)) return;
    as = Math.max(as, artistSimilarity(h, cand.artist));
  };
  // 歌手候选 = 从标题里解析出的歌手线索 + 解析出的歌手 + 上传者（弱提示）
  for (const h of (info.artistHints || [])) addH(h);
  if (info.artist) addH(info.artist);
  if (info.rawArtist) addH(info.rawArtist);
  if (altOnly) {
    for (const part of (info.alts || [])) addH(part);
  }
  // 候选歌名带「伴奏 / 粤语版 / Live / Remix」等版本标签、而要找的歌名没写这些版本时适度降权
  ts = ts * versionPenalty(titles, cand.title);
  const ds = (info.duration > 0 && cand.duration > 0) ? durationScore(info.duration, cand.duration) : 0;
  const hasDur = info.duration > 0 && cand.duration > 0;
  let score;
  let weak = false;
  if (altOnly && as <= 0) {
    weak = true;
    score = ts * 0.45 + (hasDur ? ds * 0.08 : 0.03);
  } else if (as > 0) {
    score = ts * 0.72 + as * 0.2 + (hasDur ? ds * 0.08 : 0.04);
  } else if (info.artist && !altOnly) {
    score = ts * 0.8 + (hasDur ? ds * 0.1 : 0.05);
  } else {
    score = ts * 0.86 + (hasDur ? ds * 0.14 : 0.07);
  }
  if (!altOnly && primaryTs >= 0.999) score += 0.02; // 主歌名精确命中优先于备选片段
  // v5.71：B 站视频标签里的歌名 / 歌手作为辅助佐证（只加分，不单独决定结果）
  let tagTitle = false;
  let tagArtist = false;
  if (Array.isArray(info.tags) && info.tags.length) {
    const cBase = baseTitle(cand.title);
    if (cBase && cBase.length >= 2) {
      tagTitle = info.tags.some((t) => {
        const n = norm(t);
        if (!n || n.length < 2) return false;
        return n === cBase || (n.length >= cBase.length && n.includes(cBase)) || (cBase.length > n.length && cBase.includes(n) && n.length >= Math.max(2, cBase.length - 2));
      });
    }
    if (cand.artist) tagArtist = info.tags.some((t) => artistSimilarity(t, cand.artist) >= 0.8);
  }
  const tagConfirmed = tagTitle && tagArtist;
  if (tagConfirmed) score = Math.min(1, score + 0.1); // 标签同时命中歌名与歌手：强佐证（可压过翻唱版本的时长误差）
  else if (tagTitle || tagArtist) score = Math.min(1, score + 0.03);
  return { score, ts, primaryTs, as, ds, weak, altOnly, tagTitle, tagArtist, tagConfirmed };
}

/** v5.71：B 站回退歌词时使用更严格的接收条件，宁可没有歌词也不串到无关歌曲 */
function strictAccept(c, info) {
  if (!c || c._weak || info.ambiguous) return false;
  if (c._tm != null && c._tm < 78) return false;
  const hasDur = info.duration > 0 && c.duration > 0;
  if (info.bookTitle) {
    const want = norm(info.bookTitle);
    const cBase = baseTitle(c.title);
    const exact = !!(want && cBase && want === cBase) || titleSimilarity(info.bookTitle, c.title) >= 0.94;
    if (!exact) return false;
    if (c._as <= 0.3 && !c._tagConfirmed) {
      // 没有歌手佐证时：排除与标题版本不符的现场 / 伴奏版，并要求时长不差太多
      if (c._ts < 0.9) return false;
      if (VERSION_TAG_RE.test(String(c.title || '')) && !VERSION_TAG_RE.test(info.rawTitle || '')) return false;
      if (hasDur && Math.abs(info.duration - c.duration) > Math.max(40, info.duration * 0.25)) return false;
    }
    return c._score >= (c._as >= 0.5 || c._tagConfirmed ? 0.58 : 0.68);
  }
  if (c._ts < 0.88) return false;
  // 没解析出书名号时，必须有歌手匹配（含标签佐证），或时长高度吻合且歌名几乎完全一致
  if (c._as <= 0 && !c._tagConfirmed && !(hasDur && c._ds >= 0.8 && c._ts >= 0.96)) return false;
  if (VERSION_TAG_RE.test(String(c.title || '')) && !VERSION_TAG_RE.test(info.rawTitle || '')) return false;
  return c._score >= 0.68;
}

function looksLikeLyric(lrc) {
  const text = String(lrc || '').trim();
  if (text.length < 8) return false;
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const stamped = /\[\d{1,2}:\d{2}/.test(text);
  if (!stamped && lines.length < 3) return false;
  return !/^[\s\S]{0,20}(纯音乐|此歌曲为没有填词的纯音乐|请您欣赏)[\s\S]{0,10}$/.test(text);
}

function withTimeout(p, ms) {
  let timer;
  const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('timeout')), ms); });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

async function searchOne(platform, query) {
  const p = providers[platform];
  if (!p || typeof p.search !== 'function') return [];
  try {
    const list = await withTimeout(p.search(query, { limit: SEARCH_LIMIT, page: 1 }), 8000);
    return (Array.isArray(list) ? list : []).map((s) => ({ ...s, _platform: platform }));
  } catch {
    return [];
  }
}

function buildQueries(info) {
  const out = [];
  const add = (q) => {
    const v = collapse(q);
    if (v && v.length <= 60 && !out.includes(v)) out.push(v);
  };
  // v5.71：只用从标题里解析出的有效歌手线索；不用上传者（B 站 UP 主）拼查询，避免把无关歌名带进检索
  const preferred = (info.artistHints || []).find((h) => norm(h) && norm(h) !== norm(info.rawArtist)) || '';
  if (preferred && norm(info.title)) add(`${info.title} ${preferred}`);
  // 纯歌名查询命中率最高，始终放在前两位
  if (norm(info.title)) add(info.title);
  if (info.ambiguous) return out.slice(0, 2);
  const cleanQuery = (s) => s && s.length <= 28 && !/[，。！？!?；;]/.test(s);
  if (cleanQuery(info.rawClean) && norm(info.rawClean) && norm(info.rawClean) !== norm(info.title)) add(info.rawClean);
  for (const a of info.alts || []) if (cleanQuery(a)) add(a);
  return out.slice(0, 3);
}

/**
 * 跨平台检索最佳匹配
 * @param {{title:string, artist?:string, duration?:number, needCover?:boolean, needLyric?:boolean}} input
 */
async function findOnce(input) {
  const info = extractSongInfo(input.title, input.artist || '');
  info.duration = Number(input.duration) || 0;
  info.tags = (Array.isArray(input.tags) ? input.tags : []).map((t) => collapse(decodeHtml(t || ''))).filter(Boolean).slice(0, 24);
  const strict = !!input.strict;
  const needCover = input.needCover !== false;
  const needLyric = input.needLyric !== false;
  if (strict && info.ambiguous) return { ok: false, info, cover: null, lyric: null, reason: '歌名包含多首歌曲，跳过猜测' };
  const queries = buildQueries(info);
  const tm = await loadTrackMatch();
  const tmTarget = {
    title: info.title || input.title || '',
    artist: info.artist || (info.artistHints && info.artistHints[0]) || '',
    album: input.album || '',
    duration: info.duration || 0,
  };
  const rank = (a, b) => (Number(b._tm) || 0) - (Number(a._tm) || 0) || b._score - a._score;
  const seen = new Map();
  let bestPool = [];

  for (const q of queries) {
    const groups = await Promise.all(SEARCH_PLATFORMS.map((pf) => searchOne(pf, q)));
    const pool = [];
    for (const g of groups) {
      for (const s of g) {
        if (!s || !s.uid) continue;
        const key = s.uid;
        const sc = scoreCandidate(info, s);
        const tmr = tm ? tm.scoreTrackMatch(s, tmTarget) : null;
        const tmScore = tmr ? tmr.score : null;
        const score = tmr ? sc.score * 0.4 + (tmr.score / 100) * 0.6 : sc.score;
        const item = { ...s, _score: score, _tm: tmScore, _tmReason: tmr ? tmr.reason : '', _ts: sc.ts, _as: sc.as, _ds: sc.ds, _weak: sc.weak, _tagConfirmed: sc.tagConfirmed };
        if (!seen.has(key)) seen.set(key, item);
        pool.push(item);
      }
    }
    pool.sort(rank);
    for (const it of pool) {
      const old = bestPool.find((x) => x.uid === it.uid);
      if (!old || it._score > old._score) {
        if (old) bestPool = bestPool.filter((x) => x.uid !== it.uid);
        bestPool.push(it);
        seen.set(it.uid, it);
      }
    }
    bestPool = Array.from(seen.values()).sort(rank);
    const top = bestPool[0];
    // v5.71：只有分数和歌名都非常可靠时才提前结束，否则把所有查询跑完再比（避免 0.66 的噪声候选抢先命中）
    // 严格模式下还要求歌手匹配或分数极高，防止第一轮「翻唱 / 女版」词查询的翻唱候选截胡原唱
    const topGood = top && (!strict
      ? (top._score >= 0.86 && top._ts >= 0.9)
      : ((top._score >= 0.86 && top._ts >= 0.92 && top._as >= 0.55 && strictAccept(top, info))
        || (top._score >= 0.96 && top._ts >= 0.95 && strictAccept(top, info))));
    if (topGood) break;
  }

  bestPool.sort(rank);
  const strong = bestPool.filter((c) => {
    if (c._tm != null && c._tm < (strict ? 78 : 62)) return false;
    return strict ? strictAccept(c, info) : (!c._weak && c._ts >= 0.55 && c._score >= 0.42);
  });
  if (!strong.length) return { ok: false, info, cover: null, lyric: null, reason: '没有找到足够相似的歌曲' };

  // 封面：取分数最高且有封面的候选
  let cover = null;
  let coverSource = null;
  if (needCover) {
    for (const c of strong.slice(0, 4)) {
      if (!c.cover) continue;
      const referer = (providers[c._platform] && providers[c._platform].meta && (c._platform === 'netease' ? 'https://music.163.com/' : c._platform === 'qq' ? 'https://y.qq.com/' : c._platform === 'kugou' ? 'https://www.kugou.com/' : '')) || '';
      const img = await downloadCover(c.cover, referer);
      if (img) { cover = img; coverSource = c; break; }
    }
  }

  // 歌词：按分数依次尝试，直到拿到可用歌词
  let lyric = null;
  let lyricSource = null;
  if (needLyric) {
    for (const c of strong.slice(0, 4)) {
      const p = providers[c._platform];
      if (!p || typeof p.lyric !== 'function') continue;
      try {
        const l = await withTimeout(p.lyric(c), 9000);
        if (l && looksLikeLyric(l.lrc)) {
          lyric = { lrc: String(l.lrc || ''), tlyric: String(l.tlyric || ''), source: c._platform };
          lyricSource = c;
          break;
        }
      } catch { /* 尝试下一个候选 */ }
    }
  }

  const src = lyricSource || coverSource || strong[0];
  const cleanM = (v) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim();
  return {
    ok: !!(cover || lyric),
    info,
    cover,
    coverSource,
    lyric,
    lyricSource,
    source: {
      platform: src._platform,
      id: String(src.id || ''),
      title: src.title || '',
      artist: src.artist || '',
      score: Math.round((src._score || 0) * 100) / 100,
    },
    // v5.60：供本地曲库回填干净的歌名 / 歌手 / 专辑 / 时长（来自匹配度最高的平台候选）
    meta: {
      platform: src._platform || '',
      id: String(src.id || ''),
      title: cleanM(src.title),
      artist: cleanM(src.artist),
      album: cleanM(src.album),
      duration: Number(src.duration) || 0,
      score: Math.round((src._score || 0) * 100) / 100,
    },
  };
}

function matchQuality(r, input) {
  if (!r) return -1;
  let q = 0;
  if (r.ok) q += 1;
  if (input.needLyric !== false && r.lyric && r.lyric.lrc) q += 1.5;
  if (input.needCover !== false && r.cover && r.cover.buffer) q += 1.5;
  q += (r.source && Number(r.source.score)) || 0;
  return q;
}

/**
 * 跨平台检索最佳匹配。
 * swapFallback：当歌名/歌手先后顺序不确定（例如从「A - B」文件名猜出来的），第一次结果不够理想时把两者对调再试一次，取更好的那个。
 */
async function findBestMatch(input) {
  const first = await findOnce(input);
  // 严格模式（B 站回退歌词）不做歌名/歌手对调猜测，避免把歌手名当歌名搜出无关歌曲
  if (input && input.strict) return first;
  const t = cleanDecor(input && input.title);
  const a = cleanDecor(input && input.artist);
  const canSwap = input && input.swapFallback && t && a && t !== a;
  const firstScore = (first && first.source && Number(first.source.score)) || 0;
  const firstGood = !!(first && first.ok && firstScore >= 0.8 && (!input || input.needLyric === false || (first.lyric && first.lyric.lrc)));
  if (!canSwap || firstGood) return first;
  const second = await findOnce({ ...input, title: input.artist, artist: input.title });
  if (matchQuality(second, input) > matchQuality(first, input)) return { ...second, swapped: true };
  return first;
}

/** 仅按歌名/歌手找歌词（哔哩哔哩回退用） */
async function findLyricByTitle(input) {
  const r = await findBestMatch({ ...input, needCover: false, needLyric: true });
  return {
    ok: !!(r && r.lyric),
    lrc: r && r.lyric ? r.lyric.lrc : '',
    tlyric: r && r.lyric ? r.lyric.tlyric : '',
    source: r && r.source ? r.source : null,
    info: r && r.info ? r.info : null,
  };
}

/** 仅按歌名/歌手找封面（返回图片字节） */
async function findCoverByTitle(input) {
  const r = await findBestMatch({ ...input, needCover: true, needLyric: false });
  return r && r.cover ? r.cover : null;
}

/* v5.38.1：酷狗对失效 / 歌手头像地址会返回统一的占位图（不是歌曲封面），按地址与内容指纹双重过滤 */
const COVER_PLACEHOLDER_SHA1 = new Set([
  '3f20afb04beb5d0a4751b3356c22b0a855e44ffa', // imge.kugou.com 默认黑胶占位图（17853 字节）
  '754a87deab23eb00b4a4429b4c9a386582a96319', // singerimg.kugou.com/uploadpic/softhead 歌手默认头像（519029 字节）
]);
function isPlaceholderCoverUrl(url) {
  return /singerimg\.kugou\.com\/uploadpic\/softhead/i.test(String(url || ''));
}

async function downloadCover(url, referer) {
  if (!url || !/^https?:\/\//i.test(url)) return null;
  if (isPlaceholderCoverUrl(url)) return null;
  try {
    const r = await withTimeout(requestBuffer(url, { headers: referer ? { Referer: referer } : {}, timeout: 12000 }), 14000);
    if (!r || r.status >= 400 || !r.buffer || r.buffer.length < 200) return null;
    try {
      const sha1 = require('node:crypto').createHash('sha1').update(r.buffer).digest('hex');
      if (COVER_PLACEHOLDER_SHA1.has(sha1)) return null;
    } catch { /* ignore */ }
    const ct = String((r.headers && r.headers.get && r.headers.get('content-type')) || '').toLowerCase();
    let ext = 'jpg';
    if (ct.includes('png')) ext = 'png';
    else if (ct.includes('webp')) ext = 'webp';
    else if (ct.includes('gif')) ext = 'gif';
    else if (/\.png(\?|$)/i.test(url)) ext = 'png';
    else if (/\.webp(\?|$)/i.test(url)) ext = 'webp';
    return { buffer: r.buffer, ext };
  } catch {
    return null;
  }
}

module.exports = {
  loadTrackMatch,
  extractSongInfo,
  cleanDecor,
  cleanQuery: cleanDecor,
  normalizeText: norm,
  titleSimilarity,
  artistSimilarity,
  scoreCandidate,
  findBestMatch,
  findLyricByTitle,
  findCoverByTitle,
  downloadCover,
  looksLikeLyric,
};
