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

/* v6.5：kuromoji 迁入独立 Worker 线程（词典约 300MB 不进入主进程 V8 堆）
   - 词典路径指向 app.asar.unpacked（打包时由 pack-release.mjs 的 asar.unpack 解包），Worker 内原生 fs 直接可读
   - Worker 入口为序列化函数代码（eval: true），不依赖 asar 内脚本路径重定向
   - 闲置 TOKENIZER_IDLE_MS 且无在途任务时 terminate()，由 OS 立即回收整块词典内存，主进程零强制 GC 停顿 */
const fs = require('node:fs');
const { Worker } = require('node:worker_threads');

const TOKENIZER_IDLE_MS = 2500;
let worker = null;
let idleTimer = 0;
let nextJobId = 1;
const pending = new Map();

function kuromojiModuleDir() {
  const raw = path.join(__dirname, '..', 'node_modules', 'kuromoji');
  if (raw.includes('app.asar')) {
    const unpacked = raw.replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');
    try { if (fs.existsSync(unpacked)) return unpacked; } catch (_) { /* ignore */ }
  }
  return raw;
}

function kuromojiWorkerMain() {
  const wpath = require('node:path');
  const { parentPort, workerData } = require('node:worker_threads');
  const { createRequire } = require('node:module');
  let tkPromise = null;
  function getTk() {
    if (tkPromise) return tkPromise;
    tkPromise = new Promise((resolve, reject) => {
      try {
        const req = createRequire(wpath.join(workerData.moduleDir, 'package.json'));
        const kuromoji = req('kuromoji');
        const dicPath = wpath.join(workerData.moduleDir, 'dict');
        kuromoji.builder({ dicPath }).build((err, tk) => {
          if (err) { reject(err); return; }
          resolve(tk);
        });
      } catch (e) { reject(e); }
    });
    return tkPromise;
  }
  let queue = Promise.resolve();
  parentPort.on('message', (msg) => {
    if (!msg || msg.type !== 'tokenize') return;
    queue = queue.then(async () => {
      const results = [];
      try {
        const tk = await getTk();
        for (const text of msg.texts) {
          try {
            results.push(tk.tokenize(text).map((t) => ({ surface_form: t.surface_form || '', reading: t.reading || '' })));
          } catch (_) { results.push(null); }
        }
        parentPort.postMessage({ id: msg.id, ok: true, results });
      } catch (err) {
        parentPort.postMessage({ id: msg.id, ok: false, error: String(err && err.message ? err.message : err) });
      }
    });
  });
}

function failJobsOfWorker(w, err) {
  for (const [id, job] of Array.from(pending.entries())) {
    if (job.worker !== w) continue;
    pending.delete(id);
    job.reject(err || new Error('kuromoji worker terminated'));
  }
  if (worker === w) {
    worker = null;
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = 0; }
  }
}

function scheduleWorkerIdle() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    idleTimer = 0;
    if (pending.size > 0) { scheduleWorkerIdle(); return; }
    const w = worker;
    worker = null;
    if (w) w.terminate().catch(() => {});
  }, TOKENIZER_IDLE_MS);
  if (idleTimer && typeof idleTimer.unref === 'function') idleTimer.unref();
}

function ensureWorker() {
  if (worker) return worker;
  const w = new Worker('(' + kuromojiWorkerMain.toString() + ')()', {
    eval: true,
    workerData: { moduleDir: kuromojiModuleDir() },
  });
  // 默认 unref：不阻止主进程退出；有在途任务时临时 ref，全部完成后恢复 unref
  w.unref();
  w.on('message', (msg) => {
    const job = msg && pending.get(msg.id);
    if (!job) return;
    pending.delete(msg.id);
    if (pending.size === 0) { try { w.unref(); } catch (_) {} }
    if (msg.ok) job.resolve(msg.results);
    else job.reject(new Error(msg.error || 'kuromoji tokenize failed'));
    if (pending.size === 0) scheduleWorkerIdle();
  });
  w.on('error', (err) => {
    console.error('[annotate] kuromoji worker error:', err && err.message ? err.message : err);
    failJobsOfWorker(w, err instanceof Error ? err : new Error(String(err)));
  });
  w.on('exit', (code) => {
    if (worker === w || Array.from(pending.values()).some((j) => j.worker === w)) {
      failJobsOfWorker(w, new Error('kuromoji worker exited (code ' + code + ')'));
    }
  });
  worker = w;
  return w;
}

function tokenizeJaBatch(texts) {
  const arr = Array.isArray(texts) ? texts.map((x) => String(x == null ? '' : x)) : [];
  if (!arr.length) return Promise.resolve([]);
  const w = ensureWorker();
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = 0; }
  return new Promise((resolve, reject) => {
    const id = nextJobId++;
    pending.set(id, { resolve, reject, worker: w });
    try { w.ref(); } catch (_) {}
    try { w.postMessage({ id, type: 'tokenize', texts: arr }); }
    catch (e) {
      pending.delete(id);
      reject(e);
    }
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

/** 将 kuromoji 原始 token 序列格式化为注音分段（v6.10：所有日文汉字与假名都注音，英文/数字/符号不注音） */
function jaSegsFromTokens(toks) {
  const JA_CH = '[\\u3040-\\u30ff\\u31f0-\\u31ff\\u3400-\\u4dbf\\u4e00-\\u9fff\\uff66-\\uff9fー々〆ヵヶ]';
  const JA_ONLY = new RegExp('^' + JA_CH + '+$');
  const JA_SPLIT = new RegExp('(' + JA_CH + '+)', 'g');
  const segs = [];
  const pushJa = (run, fullReading, isWholeToken) => {
    if (!run) return;
    const hasHanRun = HAN_RE.test(run);
    if (hasHanRun) {
      if (fullReading && isWholeToken) segs.push({ s: run, r: fullReading });
      else if (JA_ONLY.test(run) && !/[\u3040-\u30ff]/.test(run)) {
        // 片段里的纯汉字子段在混合 token 中无法单独对齐读音时，尽力取整词读音不标（避免张冠李戴），纯假名必有读音
        const kOnly = run.replace(/[^぀-ゟ゠-ヿー]/g, '');
        if (kOnly && kOnly === run) segs.push({ s: run, r: kanaToRomaji(run) });
        else if (fullReading) segs.push({ s: run, r: fullReading });
        else segs.push({ s: run });
      } else if (fullReading) {
        segs.push({ s: run, r: fullReading });
      } else {
        segs.push({ s: run });
      }
    } else {
      const rk = kanaToRomaji(run);
      if (rk) segs.push({ s: run, r: rk });
      else segs.push({ s: run });
    }
  };
  for (const t of toks || []) {
    const s = t.surface_form || '';
    if (!s) continue;
    const raw = t.reading || '';
    const rFull = raw && raw !== '*' ? kanaToRomaji(raw) : '';
    const parts = s.split(JA_SPLIT).filter((x) => x !== '' && x != null);
    const jaParts = parts.filter((p) => JA_ONLY.test(p));
    for (const p of parts) {
      if (!JA_ONLY.test(p)) {
        // 英文、数字、拉丁符号等非日文原样拼接不加注音
        segs.push({ s: p });
      } else {
        pushJa(p, rFull, jaParts.length === 1 && parts.length === 1);
      }
    }
  }
  return segs;
}

/**
 * 为一组歌词行生成注音分段（日文行统一合并为单次 Worker 批请求，避免逐行跨线程往返）
 * @returns {Promise<Array<{segs:Array<{s:string,r?:string}>}|null>>} 与输入等长；null 表示该行无需注音
 */
let lastHadTokenizer = false;
async function annotateLines(lines, mode) {
  const arr = Array.isArray(lines) ? lines.map((x) => String(x == null ? '' : x)) : [];
  const out = new Array(arr.length).fill(null);
  lastHadTokenizer = false;
  if (!mode || mode === 'off') return out;
  const jaIndices = [];
  const jaTexts = [];
  for (let i = 0; i < arr.length; i++) {
    const text = arr[i];
    if (!text.trim()) continue;
    const hasKana = KANA_RE.test(text);
    const hasHan = HAN_RE.test(text);
    if (!hasHan && !hasKana) continue;
    if (hasKana) {
      if (mode === 'ja' || mode === 'both') {
        lastHadTokenizer = true;
        jaIndices.push(i);
        jaTexts.push(text);
      }
    } else {
      if (mode === 'zh' || mode === 'both') {
        const segs = zhSegs(text);
        if (segs.some((x) => x.r)) out[i] = { segs };
      }
    }
  }
  if (jaTexts.length) {
    try {
      const tokenBatches = await tokenizeJaBatch(jaTexts);
      for (let k = 0; k < jaIndices.length; k++) {
        const toks = tokenBatches[k];
        if (!toks) continue;
        const segs = jaSegsFromTokens(toks);
        if (segs && segs.some((x) => x.r)) out[jaIndices[k]] = { segs };
      }
    } catch (e) {
      console.error('[annotate] kuromoji batch failed:', e && e.message ? e.message : e);
    }
  }
  if (worker && pending.size === 0) scheduleWorkerIdle();
  return out;
}

module.exports = {
  annotateLines,
  tokenizeJaBatch,
  hadTokenizer: () => lastHadTokenizer,
  _workerState: () => ({ alive: !!worker, pending: pending.size }),
  _jaSegsFromTokens: jaSegsFromTokens,
};
