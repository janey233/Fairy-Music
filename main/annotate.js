'use strict';

/**
 * 读音注释（注音）
 * - 日文：kuromoji 分词后把汉字词的读音转成 Hepburn 罗马音（如 君 → kimi、今日 → kyou），作为 ruby 注音
 * - 中文：pinyin-pro 逐字带声调拼音（如 晴 → qíng）
 * mode: 'off' | 'ja' | 'zh' | 'both'
 */
const path = require('node:path');

/* v5.37：按需加载 + 用完即卸，避免常驻吃掉上百 MB 主进程内存
   - pinyin-pro 的词典常驻约 10–17MB：只有真的给中文歌词注音时才 require
   - kuromoji 分词器整套词典常驻约 300MB+（释放后 V8 才能回收），单次构建约 0.25s，
     注音是一次性批处理，用完短暂保留（防止连续切歌/切换开关时重复构建）后释放 */
let pinyinFn = null;
function getPinyin() {
  if (pinyinFn) return pinyinFn;
  try {
    pinyinFn = require('pinyin-pro').pinyin;
  } catch (e) {
    console.error('[annotate] pinyin-pro load failed:', e && e.message ? e.message : e);
    pinyinFn = null;
  }
  return pinyinFn;
}

let tokenizer = null;
let building = null;
let releaseTimer = 0;
const TOKENIZER_IDLE_MS = 2500;

let gcRunner = null;
function forceMainGc() {
  try {
    if (typeof global.gc === 'function') {
      global.gc();
      return;
    }
    if (!gcRunner) {
      const v8 = require('node:v8');
      const vm = require('node:vm');
      v8.setFlagsFromString('--expose_gc');
      gcRunner = vm.runInNewContext('gc');
    }
    if (typeof gcRunner === 'function') gcRunner();
  } catch { /* ignore */ }
}

function releaseTokenizer() {
  releaseTimer = 0;
  if (building) return; // 正在构建，等构建完成后的调度再回收
  if (!tokenizer) return;
  tokenizer = null;
  // 词典是大块 TypedArray 外部内存，V8 不一定会立刻回收：主进程强制做一次 GC 把 ~300MB 还给系统
  forceMainGc();
}

function scheduleReleaseTokenizer() {
  if (releaseTimer) clearTimeout(releaseTimer);
  releaseTimer = setTimeout(releaseTokenizer, TOKENIZER_IDLE_MS);
  if (releaseTimer && typeof releaseTimer.unref === 'function') releaseTimer.unref();
}

function getTokenizer() {
  return new Promise((resolve) => {
    if (tokenizer) {
      scheduleReleaseTokenizer();
      return resolve(tokenizer);
    }
    if (building) {
      building.then((tk) => { scheduleReleaseTokenizer(); resolve(tk); });
      return;
    }
    building = new Promise((res) => {
      try {
        const kuromoji = require('kuromoji');
        const dicPath = path.join(__dirname, '..', 'node_modules', 'kuromoji', 'dict');
        kuromoji.builder({ dicPath }).build((err, tk) => {
          if (err) {
            console.error('[annotate] kuromoji init failed:', err && err.message ? err.message : err);
            res(null);
            return;
          }
          tokenizer = tk;
          res(tk);
        });
      } catch (e) {
        console.error('[annotate] kuromoji load failed:', e.message);
        res(null);
      }
    });
    building.then((tk) => {
      building = null;
      scheduleReleaseTokenizer();
      resolve(tk);
    });
  });
}

const KANA_RE = /[\u3040-\u309f\u30a0-\u30ff\u31f0-\u31ff\uff66-\uff9f]/;
const HAN_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

function kataToHira(s) {
  return String(s || '').replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

/* ---------------- 平假名 → Hepburn 罗马音 ---------------- */
const ROMAJI_1 = {
  あ: 'a', い: 'i', う: 'u', え: 'e', お: 'o',
  か: 'ka', き: 'ki', く: 'ku', け: 'ke', こ: 'ko',
  が: 'ga', ぎ: 'gi', ぐ: 'gu', げ: 'ge', ご: 'go',
  さ: 'sa', し: 'shi', す: 'su', せ: 'se', そ: 'so',
  ざ: 'za', じ: 'ji', ず: 'zu', ぜ: 'ze', ぞ: 'zo',
  た: 'ta', ち: 'chi', つ: 'tsu', て: 'te', と: 'to',
  だ: 'da', ぢ: 'ji', づ: 'zu', で: 'de', ど: 'do',
  な: 'na', に: 'ni', ぬ: 'nu', ね: 'ne', の: 'no',
  は: 'ha', ひ: 'hi', ふ: 'fu', へ: 'he', ほ: 'ho',
  ば: 'ba', び: 'bi', ぶ: 'bu', べ: 'be', ぼ: 'bo',
  ぱ: 'pa', ぴ: 'pi', ぷ: 'pu', ぺ: 'pe', ぽ: 'po',
  ま: 'ma', み: 'mi', む: 'mu', め: 'me', も: 'mo',
  や: 'ya', ゆ: 'yu', よ: 'yo',
  ら: 'ra', り: 'ri', る: 'ru', れ: 're', ろ: 'ro',
  わ: 'wa', ゐ: 'i', ゑ: 'e', を: 'o', ん: 'n',
  ゔ: 'vu', ゕ: 'ka', ゖ: 'ke',
  ぁ: 'a', ぃ: 'i', ぅ: 'u', ぇ: 'e', ぉ: 'o',
  ゃ: 'ya', ゅ: 'yu', ょ: 'yo', ゎ: 'wa',
};
const ROMAJI_2 = {
  きゃ: 'kya', きゅ: 'kyu', きょ: 'kyo',
  しゃ: 'sha', しゅ: 'shu', しょ: 'sho',
  ちゃ: 'cha', ちゅ: 'chu', ちょ: 'cho',
  にゃ: 'nya', にゅ: 'nyu', にょ: 'nyo',
  ひゃ: 'hya', ひゅ: 'hyu', ひょ: 'hyo',
  みゃ: 'mya', みゅ: 'myu', みょ: 'myo',
  りゃ: 'rya', りゅ: 'ryu', りょ: 'ryo',
  ぎゃ: 'gya', ぎゅ: 'gyu', ぎょ: 'gyo',
  じゃ: 'ja', じゅ: 'ju', じょ: 'jo',
  びゃ: 'bya', びゅ: 'byu', びょ: 'byo',
  ぴゃ: 'pya', ぴゅ: 'pyu', ぴょ: 'pyo',
};

/** 把假名读音（片假名/平假名）转成 Hepburn 罗马音：きょう → kyou、がっこう → gakkou、しゃしん → shashin */
function kanaToRomaji(input) {
  const chars = Array.from(kataToHira(input).replace(/[\u30fc\u2014\u2015\u2013\uff0d]/g, 'ー'));
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (c === 'っ') {
      const next2 = chars[i + 1] && chars[i + 2] ? chars[i + 1] + chars[i + 2] : '';
      const nx = (chars[i + 1] || '');
      const nr = ROMAJI_2[next2] || ROMAJI_1[nx] || '';
      if (nr) out += nr.startsWith('ch') ? 't' : nr[0];
      continue;
    }
    if (c === 'ー') {
      const m = out.match(/[aeiou](?=[^aeiou]*$)/);
      if (m) out += m[0];
      continue;
    }
    const two = c + (chars[i + 1] || '');
    if (ROMAJI_2[two]) {
      out += ROMAJI_2[two];
      i++;
      continue;
    }
    if (ROMAJI_1[c]) {
      out += ROMAJI_1[c];
      continue;
    }
    if (/[A-Za-z0-9]/.test(c)) out += c.toLowerCase();
    else if (c === '、' || c === '。' || c === '，' || c === ' ') out += ' ';
  }
  return out.replace(/\s+/g, ' ').trim();
}

/** 中文逐字拼音：返回 [{ s: '字', r: 'zì' } | { s: '，' }] */
function zhSegs(text) {
  const chars = Array.from(text);
  const pinyin = getPinyin();
  let arr = null;
  try {
    if (pinyin) arr = pinyin(text, { type: 'array', toneType: 'symbol' });
  } catch { /* ignore */ }
  const segs = [];
  if (arr && arr.length === chars.length) {
    for (let i = 0; i < chars.length; i++) {
      const c = chars[i];
      const r = arr[i];
      if (HAN_RE.test(c) && r && r !== c && /^[a-zāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜüńňǹḿ]+$/i.test(r)) segs.push({ s: c, r });
      else segs.push({ s: c });
    }
  } else {
    for (const c of chars) {
      if (HAN_RE.test(c)) {
        let r = '';
        try { if (pinyin) r = pinyin(c, { toneType: 'symbol' }); } catch { /* ignore */ }
        segs.push(r && r !== c ? { s: c, r } : { s: c });
      } else segs.push({ s: c });
    }
  }
  return segs;
}

/** 日文分词注音（罗马音）：返回 [{ s: '今日', r: 'kyou' } | { s: 'は' }] */
async function jaSegs(text) {
  const tk = await getTokenizer();
  if (!tk) return null;
  let toks = [];
  try {
    toks = tk.tokenize(text);
  } catch {
    return null;
  }
  const segs = [];
  let buf = '';
  const flush = () => {
    if (buf) {
      segs.push({ s: buf });
      buf = '';
    }
  };
  for (const t of toks) {
    const s = t.surface_form || '';
    if (!s) continue;
    const raw = t.reading || '';
    const orig = kataToHira(s);
    const hasHan = HAN_RE.test(s);
    const r = raw && raw !== '*' ? kanaToRomaji(raw) : '';
    // 只用 kuromoji 的片假名读音判定「读音是否与写法一致」，避免把假名原样再注一遍
    const readingKana = raw && raw !== '*' ? kataToHira(raw) : '';
    if (hasHan && r && readingKana !== orig) {
      flush();
      segs.push({ s, r });
    } else {
      buf += s;
    }
  }
  flush();
  return segs;
}

/**
 * 为一组歌词行生成注音分段
 * @returns {Promise<Array<{segs:Array<{s:string,r?:string}>}|null>>} 与输入等长；null 表示该行无需注音
 */
let lastHadTokenizer = false;
async function annotateLines(lines, mode) {
  const arr = Array.isArray(lines) ? lines.map((x) => String(x == null ? '' : x)) : [];
  const out = new Array(arr.length).fill(null);
  lastHadTokenizer = false;
  if (!mode || mode === 'off') return out;
  for (let i = 0; i < arr.length; i++) {
    const text = arr[i];
    if (!text.trim()) continue;
    const hasKana = KANA_RE.test(text);
    const hasHan = HAN_RE.test(text);
    if (!hasHan) continue;
    if (hasKana) {
      // 含假名：只有日文模式才注音（日文汉字 → 平假名）
      if (mode === 'ja' || mode === 'both') {
        lastHadTokenizer = true;
        const segs = await jaSegs(text);
        if (segs && segs.some((x) => x.r)) out[i] = { segs };
      }
    } else {
      // 纯汉字行：中文模式注拼音；只开日文模式时不注（否则会用日文读音读中文歌词）
      if (mode === 'zh' || mode === 'both') {
        const segs = zhSegs(text);
        if (segs.some((x) => x.r)) out[i] = { segs };
      }
    }
  }
  // 这一轮注音结束：安排回收 kuromoji 词典（约 2.5s 后释放，期间切歌/重注可直接复用）
  if (releaseTimer) scheduleReleaseTokenizer();
  return out;
}

module.exports = { annotateLines, getTokenizer, hadTokenizer: () => lastHadTokenizer };