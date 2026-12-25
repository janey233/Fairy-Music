/**
 * Fairy Music — 全局同曲置信度评分器（v2 第二阶段）
 * 纯 JS、无副作用、不依赖 Node / DOM，桌面端与安卓端通过 tools/build-web.mjs 共用。
 *
 * scoreTrackMatch(candidate, target) → { score: 0..100, reason, breakdown }
 * pickBestMatch(candidates, target, options) → 最佳候选评分结果或 null
 *
 * 设计目标：解决多平台音源中同名翻唱、DJ 变速版、Live 剪辑版被误配成原唱的问题。
 * 版本修饰词只从「括号内片段」与「连字符分隔的后缀片段」识别，绝不对整首歌名做 includes('live')。
 */

const VERSION_TAG_PATTERNS = [
  ['dj', /(?:^|[^a-z0-9])dj(?:版|mix|remix|舞曲|慢摇|串烧)?(?:$|[^a-z0-9])/i],
  ['remix', /\bremix\b|混音|重混|\bbootleg\b|\bmashup\b/i],
  ['cover', /翻唱|翻自|(?:^|[^a-z])cover(?:$|[^a-z])/i],
  ['live', /现场版?|演唱会版?|演唱会|音乐会|(?:^|[^a-z])live(?:版|现场)?(?:$|[^a-z])|\bunplugged\b|\bconcert\b/i],
  ['accompaniment', /伴奏版?|伴唱|卡拉ok|\bkaraoke\b|消音版?/i],
  ['instrumental', /纯音乐|纯享版?|器乐版?|(?:^|[^a-z])instrumental(?:$|[^a-z])|(?:^|[^a-z])inst\.?(?:版)?(?:$|[^a-z])/i],
  ['speed', /变速版?|加速版?|降速版?|慢速版?|慢摇版?|sped\s*up|speed\s*up|nightcore|slowed|降调|升调|降key|升key|调高|调低/i],
  ['clip', /片段版?|剪辑版?|截取版?|试听版?|高潮版?|副歌版?|(?:^|[^a-z0-9])30\s*秒|\b1\s*分钟/i],
  ['piano', /钢琴版?|钢琴曲|(?:^|[^a-z])piano(?:$|[^a-z])/i],
  ['guitar', /吉他版?|吉他曲|(?:^|[^a-z])guitar(?:$|[^a-z])/i],
  ['acoustic', /(?:^|[^a-z])acoustic(?:$|[^a-z])|不插电/i],
  ['demo', /(?:^|[^a-z])demo(?:$|[^a-z])|小样/i],
  ['8d', /(?:^|[^a-z0-9])8d(?:$|[^a-z0-9])|环绕版?/i],
  ['vocal', /女声版?|男声版?|女生版?|男生版?|童声版?|合唱版?|人声版?/i],
  ['language', /粤语版?|国语版?|日语版?|英文版?|韩语版?|中文版?/i],
  ['remaster', /重制版?|修复版?|高清版?|高音质版?|无损版?/i],
];

const HARD_VARIANT_TAGS = new Set(['dj', 'remix', 'cover', 'live', 'accompaniment', 'instrumental', 'speed', 'clip']);

const HAS_CJK_RE = /[\u3400-\u9fff]/;

function toText(v) {
  return String(v == null ? '' : v).normalize('NFKC');
}

function decodeLoose(v) {
  return toText(v)
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ');
}

/** 歌名 / 歌手归一化：全半角、大小写、空格、标点全部拉平 */
export function normalizeMatchText(v) {
  return decodeLoose(v)
    .toLowerCase()
    .replace(/[\s\-_/\\|｜·•.,，。!！?？'"“”‘’`~～@#%^&*+=:：;；()（）\[\]【】《》<>〈〉「」『』、]/g, '');
}

function canonicalTagKey(s) {
  const out = [];
  const text = toText(s);
  for (const [key, re] of VERSION_TAG_PATTERNS) {
    if (re.test(text)) out.push(key);
  }
  return out;
}

function looksLikeVersionSegment(s) {
  const t = toText(s).trim();
  if (!t || t.length > 36) return false;
  return canonicalTagKey(t).length > 0;
}

/**
 * 拆出歌名核心与版本后缀片段。
 * 只处理两类片段：括号内（全半角 [] () 【】 {}）与连字符分隔的尾部片段。
 */
export function splitTitleSuffixes(rawTitle) {
  let text = decodeLoose(rawTitle).trim();
  const tags = new Set();
  const extras = [];
  const segments = [];

  // 1) 括号内片段
  const bracketRe = /[（(【\[{]([^（）()【】\[\]{}]{1,40})[）)】\]}]/g;
  const brackets = [];
  let m;
  while ((m = bracketRe.exec(text))) brackets.push({ full: m[0], inner: m[1].trim() });
  for (const b of brackets) {
    const inner = b.inner;
    if (/^(?:feat\.?|ft\.?|with)\s+/i.test(inner)) {
      extras.push(inner.replace(/^(?:feat\.?|ft\.?|with)\s+/i, '').trim());
      text = text.split(b.full).join(' ');
      continue;
    }
    if (looksLikeVersionSegment(inner)) {
      for (const k of canonicalTagKey(inner)) tags.add(k);
      segments.push(inner);
      text = text.split(b.full).join(' ');
      continue;
    }
    // 非版本说明的括号（副标题 / 影视说明等）从核心剥离，但不当作版本扣分
    text = text.split(b.full).join(' ');
  }

  // 2) 连字符分隔的尾部片段：仅在尾部片段确实命中版本修饰词时剥离
  let parts = text.split(/\s*[-–—]\s*/).map((x) => x.trim()).filter(Boolean);
  while (parts.length > 1 && looksLikeVersionSegment(parts[parts.length - 1])) {
    const tail = parts.pop();
    for (const k of canonicalTagKey(tail)) tags.add(k);
    segments.push(tail);
  }
  // 也支持「歌名 - DJ版 - 变速版」这类连续尾部，上面循环已覆盖

  let core = parts.join(' - ').replace(/\s+/g, ' ').trim();
  if (!core) core = decodeLoose(rawTitle).trim();
  // 清理孤立括号与首尾分隔符
  core = core.replace(/[（(【\[{]\s*[）)】\]}]/g, ' ').replace(/^[\s\-–—|｜·•/]+|[\s\-–—|｜·•/]+$/g, '').replace(/\s+/g, ' ').trim();

  return { core, coreNorm: normalizeMatchText(core), tags, segments, extras };
}

/** 歌手拆词：支持 / 、 , ， 空格 feat. ft. & x × 等分隔，顺序无关 */
export function splitArtists(raw) {
  let text = decodeLoose(raw).trim();
  if (!text) return [];
  // 先处理括号里的 feat 信息
  text = text.replace(/[（(【\[{]\s*(?:feat\.?|ft\.?|with)\s+([^）)】\]}]+)[）)】\]}]/gi, ' $1 ');
  // 英文歌手名自身含空格（如 Taylor Swift）：只有存在显式分隔符时才拆分，否则整体保留。
  if (!/[\/／、,，;；&＆+×]|\bfeat\.?\b|\bft\.?\b|\bwith\b|\bx\b/i.test(text)) {
    const whole = text.replace(/\s+/g, ' ').trim();
    return whole ? [whole] : [];
  }
  const parts = text
    .split(/\s*(?:\/|／|、|,|，|;|；|&|＆|\+|\bx\b|×|\bfeat\.?\b|\bft\.?\b|\bwith\b)\s*/i)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const out = [];
  for (const p of parts) {
    const clean = p.replace(/^[\s\-–—·•]+|[\s\-–—·•]+$/g, '').trim();
    if (clean && !out.some((x) => normalizeMatchText(x) === normalizeMatchText(clean))) out.push(clean);
  }
  // 英文名在显式分隔场景下也尽量保留原文整体
  return out;
}

function artistTokens(raw, extra) {
  const list = [];
  const push = (v) => {
    const t = String(v || '').trim();
    if (!t) return;
    if (/^(未知|未知歌手|未知艺人|未知艺术家|unknown|various artists?|群星|网络歌手)$/i.test(t)) return;
    const n = normalizeMatchText(t);
    if (!n) return;
    if (!list.some((x) => normalizeMatchText(x) === n)) list.push(t);
  };
  for (const a of splitArtists(raw)) push(a);
  if (Array.isArray(extra)) for (const a of extra) for (const p of splitArtists(a)) push(p);
  return list;
}

function bigramDice(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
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
  return (2 * inter) / (a.length - 1 + b.length - 1);
}

function titleSimilarity(aNorm, bNorm) {
  if (!aNorm || !bNorm) return 0;
  if (aNorm === bNorm) return 1;
  // 单字歌名只认完全一致，避免「晴」匹配到「晴天」
  if (aNorm.length === 1 || bNorm.length === 1) return 0;
  if (HAS_CJK_RE.test(aNorm) || HAS_CJK_RE.test(bNorm)) {
    return bigramDice(aNorm, bNorm);
  }
  return bigramDice(aNorm, bNorm);
}

function durationValue(v) {
  if (v == null) return 0;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  // 兼容毫秒字段：> 36000 视为毫秒
  return n > 36000 ? n / 1000 : n;
}

function candidateField(c, ...keys) {
  for (const k of keys) {
    if (c && c[k] != null && c[k] !== '') return c[k];
  }
  return '';
}

function normalizeCandidate(c) {
  const title = candidateField(c, 'title', 'name', 'songName', 'songname');
  const artistRaw = candidateField(c, 'artist', 'artists', 'singer', 'artistsText');
  const artist = Array.isArray(artistRaw) ? artistRaw.join(' / ') : artistRaw;
  const album = candidateField(c, 'album', 'albumName', 'albumname');
  const duration = durationValue(candidateField(c, 'duration', 'durationSec', 'durationSeconds', 'durationMs'));
  return { title: String(title || ''), artist: String(artist || ''), album: String(album || ''), duration };
}

function scoreArtist(targetArtists, candArtists, breakdown) {
  if (!targetArtists.length && !candArtists.length) {
    breakdown.artist = 'unknown:both';
    return 13; // 双方都没有歌手信息，按中性处理，不奖励也不否决
  }
  if (!targetArtists.length || !candArtists.length) {
    breakdown.artist = 'missing:one';
    return 5;
  }
  const tn = targetArtists.map(normalizeMatchText).filter(Boolean);
  const cn = candArtists.map(normalizeMatchText).filter(Boolean);
  if (!tn.length || !cn.length) {
    breakdown.artist = 'missing:empty';
    return 5;
  }
  const targetSet = new Set(tn);
  const candSet = new Set(cn);
  let overlap = 0;
  for (const a of targetSet) if (candSet.has(a)) overlap++;
  const exactSet = overlap === targetSet.size && overlap === candSet.size;
  const primaryHit = targetSet.has(cn[0]);
  if (exactSet) {
    breakdown.artist = 'full';
    return 26;
  }
  // 主唱命中且只是多出合作歌手（feat.）
  if (primaryHit && overlap >= Math.min(targetSet.size, 2)) {
    breakdown.artist = 'primary+extra';
    return 22;
  }
  const union = new Set([...targetSet, ...candSet]).size;
  const jaccard = overlap / Math.max(1, union);
  if (overlap > 0) {
    breakdown.artist = jaccard >= 0.5 ? 'partial-high' : 'partial';
    return Math.round(6 + jaccard * 16 + (primaryHit ? 3 : 0));
  }
  // 一名歌手名包含另一名（如 "周杰伦" vs "周杰伦乐队"）给低分，不当作完全命中
  let weak = 0;
  for (const a of targetSet) {
    for (const b of candSet) {
      if ((a.length >= 3 && b.includes(a)) || (b.length >= 3 && a.includes(b))) {
        const ratio = Math.min(a.length, b.length) / Math.max(a.length, b.length);
        weak = Math.max(weak, ratio);
      }
    }
  }
  if (weak > 0) {
    breakdown.artist = 'wrong-name';
    return Math.round(weak * 8);
  }
  breakdown.artist = 'mismatch';
  return 0;
}

/**
 * 评分候选与目标歌曲（0～100）。
 * @param {object} candidate 候选曲（title/name, artist, duration 秒, album 可选）
 * @param {object} target 目标曲（同字段；另支持 artists 数组、titleExtras）
 * @returns {{score:number, reason:string, breakdown:object}}
 */
export function scoreTrackMatch(candidate, target) {
  const cand = normalizeCandidate(candidate || {});
  const tgt = normalizeCandidate(target || {});
  const breakdown = {};

  const candT = splitTitleSuffixes(cand.title);
  const tgtT = splitTitleSuffixes(tgt.title);

  // 1) 歌名核心（50）：核心不一致直接进入低分区
  const sim = titleSimilarity(candT.coreNorm, tgtT.coreNorm);
  const titleScore = Math.round(50 * Math.pow(sim, 1.25) * 100) / 100;
  breakdown.title = Number(sim.toFixed(3));
  breakdown.titleScore = titleScore;

  // 2) 歌手分词匹配（26）
  const candArtists = artistTokens(cand.artist, candT.extras);
  const tgtArtists = artistTokens(tgt.artist, tgtT.extras);
  const artistScore = scoreArtist(tgtArtists, candArtists, breakdown);

  // 3) 时长容差（14）：≤3s 满分，≤6s 中高，>12s 明显扣分；缺一方只降权不否决
  let durationScore = 7;
  let durationNote = 'missing';
  if (tgt.duration > 0 && cand.duration > 0) {
    const diff = Math.abs(tgt.duration - cand.duration);
    if (diff <= 3) { durationScore = 14; durationNote = `match<=3(${diff.toFixed(0)}s)`; }
    else if (diff <= 6) { durationScore = 10; durationNote = `near<=6(${diff.toFixed(0)}s)`; }
    else if (diff <= 12) { durationScore = 4; durationNote = `off<=12(${diff.toFixed(0)}s)`; }
    else { durationScore = 0; durationNote = `off>12(${diff.toFixed(0)}s)`; }
  } else if (tgt.duration > 0 || cand.duration > 0) {
    durationScore = 5;
    durationNote = 'missing:one';
  } else {
    durationScore = 6;
    durationNote = 'missing:both';
  }
  breakdown.duration = durationNote;
  breakdown.durationScore = durationScore;

  // 4) 版本修饰词（基础 8，多出候选版本重扣，同版本加分）
  let versionScore = 8;
  const extraTags = [...candT.tags].filter((t) => !tgtT.tags.has(t));
  const matchedTags = [...candT.tags].filter((t) => tgtT.tags.has(t));
  const missingTags = [...tgtT.tags].filter((t) => !candT.tags.has(t));
  if (extraTags.length) {
    const hard = extraTags.filter((t) => HARD_VARIANT_TAGS.has(t)).length;
    const soft = extraTags.length - hard;
    const penalty = Math.min(55, hard * 40 + soft * 22);
    versionScore -= penalty;
    breakdown.version = `extra:${extraTags.join(',')}`;
  } else if (missingTags.length) {
    versionScore -= 10 + Math.min(10, missingTags.length * 4);
    breakdown.version = `missing:${missingTags.join(',')}`;
  } else if (matchedTags.length) {
    versionScore += 6;
    breakdown.version = `same:${matchedTags.join(',')}`;
    breakdown.versionScore = versionScore;
  } else {
    breakdown.version = 'none';
  }
  if (breakdown.versionScore == null) breakdown.versionScore = versionScore;

  // 5) 专辑名一致只加分，不否决
  let albumBonus = 0;
  const ta = normalizeMatchText(tgt.album);
  const ca = normalizeMatchText(cand.album);
  if (ta && ca && ta === ca) albumBonus = 4;
  breakdown.album = albumBonus ? 'match' : 'none';

  let score = titleScore + artistScore + durationScore + versionScore + albumBonus;

  // 核心歌名完全不一致时直接压入低分区，防止仅靠歌手/时长串歌
  if (sim < 0.35) score = Math.min(score, 28);
  // 双方歌手都明确但完全不匹配：同名翻唱嫌疑，压低上限
  if (tgtArtists.length && candArtists.length && artistScore === 0) score = Math.min(score, 68);
  // 版本不同且目标无该修饰时，进一步限制上限（同名翻唱/DJ 不应凭歌手+时长冲上高分）
  if (extraTags.some((t) => HARD_VARIANT_TAGS.has(t))) score = Math.min(score, 58);

  score = Math.max(0, Math.min(100, Math.round(score * 10) / 10));

  const reasonBits = [
    `标题 ${breakdown.title === 1 ? '完全一致' : `相似度 ${Math.round(sim * 100)}%`}`,
    `歌手 ${({ full: '完全命中', 'primary+extra': '主唱命中', 'partial-high': '部分命中', partial: '少量重合', 'wrong-name': '名称近似', mismatch: '不匹配', 'missing:one': '一方缺失', 'missing:both': '双方缺失', 'missing:empty': '无有效歌手', 'unknown:both': '未知' }[breakdown.artist] || breakdown.artist)}`,
    `时长 ${durationNote}`,
    `版本 ${breakdown.version}`,
    albumBonus ? '专辑一致' : '',
  ].filter(Boolean);

  return { score, reason: reasonBits.join('；'), breakdown };
}

/**
 * 从候选中选出最可信的同曲。
 * @param {Array} candidates
 * @param {object} target
 * @param {{minScore?:number, exclude?:Function, limit?:number}} options
 * @returns {{candidate:any, index:number, score:number, reason:string, breakdown:object}|null}
 */
export function pickBestMatch(candidates, target, options = {}) {
  if (!Array.isArray(candidates) || !candidates.length) return null;
  const minScore = Number.isFinite(Number(options.minScore)) ? Number(options.minScore) : 70;
  const exclude = typeof options.exclude === 'function' ? options.exclude : null;
  let best = null;
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (!c || (exclude && exclude(c, i))) continue;
    const res = scoreTrackMatch(c, target);
    if (res.score < minScore) continue;
    if (!best || res.score > best.score || (res.score === best.score && res.breakdown.title > best.breakdown.title)) {
      best = { candidate: c, index: i, score: res.score, reason: res.reason, breakdown: res.breakdown };
    }
  }
  return best;
}

export default { scoreTrackMatch, pickBestMatch, splitTitleSuffixes, splitArtists, normalizeMatchText };
