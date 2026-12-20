'use strict';

/**
 * v5.38：按歌名 / 歌手 / 时长跨平台匹配封面与歌词。
 * 用于本地音乐自动补全、哔哩哔哩无 AI 字幕时的回退歌词匹配。
 */

const { providers } = require('./providers');
const { requestBuffer } = require('./providers/http');

const SEARCH_PLATFORMS = ['netease', 'qq', 'kugou'];
const SEARCH_LIMIT = 8;

const JUNK_CN = [
  '官方MV', '官方mv', '高音质', '无损音质', '无损', 'Hi-Res', 'HiRes', 'hi-res', 'hires', 'FLAC', 'flac',
  '4K超清', '4K修复', '4K', '8K', '1080P', '1080p', '720P', '720p', '超清', '高清', '修复版', '修复', '重制版', '重制',
  '完整版', '纯享版', '纯享', '现场版', 'live版', '演唱会版', '演唱会', '翻唱版', '翻唱', 'cover', 'Cover',
  '动态歌词', '歌词版', '歌词MV', '歌词', '中文字幕', '中字', '双语字幕', '双语', '字幕版', '字幕', '可视化', 'visualizer', 'Visualizer',
  '官方音频', '官方', '原版', '原唱', '原曲', '伴奏版', '伴奏', '钢琴版', '吉他版', 'Remix', 'remix', 'DJ版', 'dj版',
  '循环版', '循环', '一小时', '1小时', '合集', '串烧', '完整', '首发', '新歌', '超燃', '燃向', '神级现场', 'live', 'Live', 'LIVE',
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

function cleanDecor(s) {
  let out = decodeHtml(s);
  out = out.replace(/[（(【\[{][^）)】\]}]{0,60}[）)】\]}]/g, ' ');
  out = out.replace(/[《》]/g, ' ');
  out = stripJunk(out);
  out = out.replace(/\s{2,}/g, ' ').trim();
  return collapse(out);
}

/** 从歌名 / 视频标题中尽量解析出「歌名」和「歌手」 */
function extractSongInfo(title, artist) {
  const rawTitle = decodeHtml(title || '').trim();
  let rawArtist = decodeHtml(artist || '').trim();
  if (RE_GENERIC_ARTIST.test(rawArtist)) rawArtist = '';
  let artistGuess = rawArtist;
  let song = '';
  const alts = [];
  const artistHints = [];
  const pushAlt = (v) => { const c = cleanDecor(v); if (c && !alts.includes(c) && c !== song) alts.push(c); };
  const pushHint = (v) => {
    const c = collapse(cleanDecor(v || ''));
    if (!c || c.length > 24) return '';
    if (/^[\d\s.,:：\-–—]+$/.test(c)) return '';
    if (RE_GENERIC_ARTIST.test(c)) return '';
    if (!artistHints.some((x) => norm(x) === norm(c))) artistHints.push(c);
    return c;
  };
  if (rawArtist) pushHint(rawArtist);

  const book = rawTitle.match(/《([^》]{1,80})》/);
  if (book && book[1].trim()) {
    song = book[1].trim();
    // v5.38.1：书引号前后紧挨着的短词通常是歌手名，如「《夜曲》周杰伦丨百万级录音棚试听」「周杰伦《夜曲》」
    const bIdx = rawTitle.indexOf(book[0]);
    const beforeTxt = bIdx > 0 ? rawTitle.slice(0, bIdx) : '';
    const afterTxt = rawTitle.slice(bIdx + book[0].length);
    const SPLIT_RE = /[丨|｜\-–—_/／·:：,，、;；\s\[\]【】()（）「」『』]+/;
    const afterFirst = afterTxt.split(SPLIT_RE).map((x) => x.trim()).filter(Boolean)[0] || '';
    const beforeLast = (beforeTxt.split(SPLIT_RE).map((x) => x.trim()).filter(Boolean).pop()) || '';
    const hAfter = afterFirst ? pushHint(afterFirst) : '';
    const hBefore = beforeLast ? pushHint(beforeLast) : '';
    if (!artistGuess) {
      if (hAfter) artistGuess = hAfter;
      else if (hBefore) artistGuess = hBefore;
    }
  }
  // 括号里的短词也可能是歌手，如「【周杰伦】夜曲」（cleanDecor 会过滤掉 4K / 修复 / Hi-Res 等噪声）
  const bracketRe = /[【\[（(]([^】\]）)]{1,14})[】\]）)]/g;
  let bm;
  while ((bm = bracketRe.exec(rawTitle))) pushHint(bm[1]);

  let cleaned = rawTitle.replace(/[《》]/g, ' ');
  cleaned = cleanDecor(cleaned);

  if (!song) {
    // 先按分隔符切：常见 "歌手 - 歌名" / "歌名 | 歌手" / "【歌名】歌手"
    const parts = cleaned.split(/\s*(?:[-–—|｜_~•]|\s{2,})\s*/).map(collapse).filter(Boolean);
    if (parts.length >= 2) {
      let songPart = '';
      if (artistGuess) {
        const aIdx = parts.findIndex((p) => sim(norm(p), norm(artistGuess)) >= 0.55);
        if (aIdx >= 0) songPart = parts.filter((_, i) => i !== aIdx).join(' ');
        else {
          // 歌手不认识时，默认「歌手 - 歌名」
          songPart = parts.slice(1).join(' ');
        }
      } else {
        songPart = parts[1];
        if (parts[0].length <= 20 && parts[0].length >= 1) artistGuess = parts[0];
      }
      song = songPart;
      for (const pt of parts) pushAlt(pt);
      pushAlt(parts.join(' '));
    } else {
      song = cleaned;
      if (artistGuess) {
        const a = escapeRe(artistGuess);
        const re = new RegExp(`^${a}\\s*[-–—]?\\s*|\\s*[-–—]?\\s*${a}$`, 'i');
        const trimmed = collapse(cleaned.replace(re, ''));
        if (trimmed && trimmed.length >= 1) song = trimmed;
      }
    }
  }

  song = cleanDecor(song) || cleaned || rawTitle;
  if (!song) song = rawTitle;
  const rawClean = cleanDecor(cleaned);
  const altFinal = alts.filter((a) => a !== song);
  if (rawClean && rawClean !== song && !altFinal.includes(rawClean)) altFinal.push(rawClean);
  return {
    title: song.slice(0, 120),
    artist: (artistGuess || '').slice(0, 80),
    artistHints: artistHints.slice(0, 6).map((a) => a.slice(0, 80)),
    alts: altFinal.slice(0, 5).map((a) => a.slice(0, 120)),
    rawClean: rawClean.slice(0, 140),
    rawTitle,
    rawArtist,
  };
}

function norm(s) {
  return String(s == null ? '' : s)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\-_/\\|｜·•.,，。!！?？'"“”‘’`~～@#%^&*+=:：;；()（）\[\]【】《》<>〈〉「」『』]/g, '');
}

/** 去掉候选歌名里的版本说明，如 "晴天 (Live)" → "晴天" */
function baseTitle(s) {
  return norm(decodeHtml(s).replace(/[（(【\[{][^）)】\]}]{0,40}[）)】\]}]/g, ' '));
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
    return Math.min(1, 0.58 + 0.4 * (mn / mx));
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
  let ts = 0;
  for (const t of titles) ts = Math.max(ts, titleSimilarity(t, cand.title));
  const hasArtist = !!(info.artist && info.artist.trim());
  // 歌手是从「歌手 - 歌名」猜出来的情形：歌名/歌手可能写反，altOnly 时把各个片段都当作候选歌手再比一次
  const altOnly = titles.some((t) => t !== info.title && titleSimilarity(t, cand.title) >= ts - 1e-6);
  const rawArtist = info.rawArtist || '';
  let as = 0;
  // v5.38.1：歌手候选 = 原歌手 + 从标题里解析出的歌手线索（如《歌名》后紧跟的歌手名、括号内的歌手名）
  const hintSet = [];
  const addH = (h) => {
    const v = norm(h);
    if (!v || hintSet.includes(v)) return;
    hintSet.push(v);
    as = Math.max(as, artistSimilarity(h, cand.artist));
  };
  for (const h of (info.artistHints || [])) addH(h);
  if (info.artist) addH(info.artist);
  if (rawArtist) addH(rawArtist);
  if (altOnly) {
    for (const part of (info.alts || [])) addH(part);
  }
  if (!hasArtist && !as) as = 0;
  // 候选歌名带「伴奏 / 粤语版 / Live / Remix」等版本标签、而要找的歌名没写这些版本时适度降权
  ts = ts * versionPenalty(titles, cand.title);
  const ds = (info.duration > 0 && cand.duration > 0) ? durationScore(info.duration, cand.duration) : 0;
  const hasDur = info.duration > 0 && cand.duration > 0;
  let score;
  let weak = false;
  if (altOnly && as <= 0) {
    // 歌名/歌手次序不明、候选歌手又对不上任何片段：低置信度，只作兜底
    weak = true;
    score = ts * 0.45 + (hasDur ? ds * 0.08 : 0.03);
  } else if (as > 0) {
    score = ts * 0.72 + as * 0.2 + (hasDur ? ds * 0.08 : 0.04);
  } else if (hasArtist && !altOnly) {
    score = ts * 0.8 + (hasDur ? ds * 0.1 : 0.05);
  } else {
    score = ts * 0.86 + (hasDur ? ds * 0.14 : 0.07);
  }
  return { score, ts, as, ds, weak };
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
    if (v && !out.includes(v)) out.push(v);
  };
  if (info.rawArtist) {
    // 优先用标题里解析出的歌手（B 站的上传者往往不是歌手），没有时退回原歌手
    const preferred = (info.artistHints || []).filter((h) => norm(h) !== norm(info.rawArtist))[0] || info.artist || '';
    if (preferred) add(`${info.title} ${preferred}`);
  }
  if (info.rawClean) add(info.rawClean);
  add(info.title);
  for (const a of info.alts || []) add(a);
  return out.slice(0, 3);
}

/**
 * 跨平台检索最佳匹配
 * @param {{title:string, artist?:string, duration?:number, needCover?:boolean, needLyric?:boolean}} input
 */
async function findOnce(input) {
  const info = extractSongInfo(input.title, input.artist || '');
  info.duration = Number(input.duration) || 0;
  const needCover = input.needCover !== false;
  const needLyric = input.needLyric !== false;
  const queries = buildQueries(info);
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
        const item = { ...s, _score: sc.score, _ts: sc.ts, _as: sc.as, _weak: sc.weak };
        if (!seen.has(key)) seen.set(key, item);
        pool.push(item);
      }
    }
    pool.sort((a, b) => b._score - a._score);
    for (const it of pool) {
      const old = bestPool.find((x) => x.uid === it.uid);
      if (!old || it._score > old._score) {
        if (old) bestPool = bestPool.filter((x) => x.uid !== it.uid);
        bestPool.push(it);
      } else {
        const old2 = seen.get(it.uid);
        if (old2 && it._score > old2._score) Object.assign(old2, it);
      }
    }
    bestPool = Array.from(seen.values()).sort((a, b) => b._score - a._score);
    const top = bestPool[0];
    if (top && top._score >= 0.66 && top._ts >= 0.72) break;
  }

  bestPool.sort((a, b) => b._score - a._score);
  const strong = bestPool.filter((c) => !c._weak && c._ts >= 0.55 && c._score >= 0.42);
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