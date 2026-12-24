'use strict';

/**
 * OPRA（Open Portable Replay Audio）开源耳机参数均衡方案库搜索（桌面端）
 *
 * 数据源：https://github.com/opra-project/OPRA
 *  - 通过 jsDelivr / Fastly / GitHub Raw 拉取 dist/database_v1.jsonl，并缓存到用户数据目录
 *  - 仅提取 parametric_eq 方案，转换为 Fairy Music 的参数均衡结构
 *  - 支持中英文品牌别名与多关键词搜索
 */

const fs = require('node:fs');
const path = require('node:path');

const CACHE_VERSION = 1;
const CACHE_FILE = 'opra-presets-v1.json';
const SOURCES = [
  'https://cdn.jsdelivr.net/gh/opra-project/OPRA@main/dist/database_v1.jsonl',
  'https://fastly.jsdelivr.net/gh/opra-project/OPRA@main/dist/database_v1.jsonl',
  'https://raw.githubusercontent.com/opra-project/OPRA/main/dist/database_v1.jsonl',
];

// 英文品牌 -> 常见中文称呼（写入搜索索引，方便中文搜索）
const BRAND_ALIASES = [
  ['sennheiser', '森海塞尔 森海'],
  ['sony', '索尼'],
  ['audio technica', '铁三角'],
  ['audiotechnica', '铁三角'],
  ['beyerdynamic', '拜亚动力 拜雅'],
  ['akg', '爱科技'],
  ['grado', '歌德'],
  ['shure', '舒尔'],
  ['philips', '飞利浦'],
  ['edifier', '漫步者'],
  ['moondrop', '水月雨'],
  ['simgot', '兴戈'],
  ['dunu', '达音科'],
  ['hiby', '海贝'],
  ['fiio', '飞傲'],
  ['shanling', '山灵'],
  ['cayin', '凯音'],
  ['tanchjim', '天使吉米'],
  ['rose technics', '弱水时砂'],
  ['rose', '弱水时砂'],
  ['apple', '苹果'],
  ['huawei', '华为'],
  ['xiaomi', '小米'],
  ['redmi', '红米'],
  ['honor', '荣耀'],
  ['oneplus', '一加'],
  ['meizu', '魅族'],
  ['samsung', '三星'],
  ['panasonic', '松下'],
  ['pioneer', '先锋'],
  ['denon', '天龙'],
  ['marshall', '马歇尔'],
  ['soundcore', '声阔'],
  ['baseus', '倍思'],
  ['razer', '雷蛇'],
  ['logitech', '罗技'],
  ['steelseries', '赛睿'],
  ['hyperx', '极度未知'],
  ['nothing', 'nothing'],
  ['final', 'final'],
  ['kz', 'kz'],
  ['truthear', '翠声'],
  ['7hz', '七赫兹'],
  ['letshuoer', '铄耳'],
  ['kiwi ears', '奇异果'],
  ['tin hifi', '天天动听'],
  ['blon', '布洛芬'],
];

const BAND_TYPES = {
  low_shelf: 'lowshelf',
  lowshelf: 'lowshelf',
  high_shelf: 'highshelf',
  highshelf: 'highshelf',
  low_pass: 'lowpass',
  lowpass: 'lowpass',
  high_pass: 'highpass',
  highpass: 'highpass',
  band_pass: 'bandpass',
  bandpass: 'bandpass',
  band_stop: 'notch',
  notch: 'notch',
  all_pass: 'allpass',
  allpass: 'allpass',
  peak_dip: 'peaking',
  peaking: 'peaking',
};

let database = null;
let loadPromise = null;

function normalizeText(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function clamp(v, lo, hi, d = 0) {
  const n = Number(v);
  if (!Number.isFinite(n)) return d;
  return Math.max(lo, Math.min(hi, n));
}

function mapFilter(b) {
  const type = BAND_TYPES[String((b && b.type) || '').toLowerCase()] || 'peaking';
  const gain = type === 'peaking' || type === 'lowshelf' || type === 'highshelf' ? clamp(b.gain_db, -30, 30, 0) : 0;
  return {
    type,
    freq: clamp(b.frequency, 10, 24000, 1000),
    gain,
    q: clamp(b.q, 0.05, 30, 0.7),
  };
}

function aliasesFor(text) {
  const low = normalizeText(text);
  const out = [];
  for (const [en, cn] of BRAND_ALIASES) {
    if (low.includes(en)) out.push(cn);
  }
  return out.join(' ');
}

function decorate(item) {
  const nameNorm = normalizeText(item.name);
  const hay = normalizeText([
    item.name,
    item.vendor,
    item.product,
    item.author,
    item.details,
    item.description,
    item.searchId || '',
    aliasesFor(`${item.vendor} ${item.product}`),
  ].filter(Boolean).join(' '));
  item._name = nameNorm;
  item._hay = hay;
  return item;
}

/** 解析 OPRA database_v1.jsonl，输出内部方案数组 */
function parseOpraDatabase(text) {
  const vendors = new Map();
  const products = new Map();
  const eqs = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if (!obj || !obj.type || !obj.id) continue;
    if (obj.type === 'vendor') vendors.set(obj.id, obj.data || {});
    else if (obj.type === 'product') products.set(obj.id, obj.data || {});
    else if (obj.type === 'eq') eqs.push(obj);
  }
  const items = [];
  const seen = new Set();
  for (const eq of eqs) {
    const d = eq.data || {};
    if (d.type !== 'parametric_eq') continue;
    const params = d.parameters || {};
    const rawBands = Array.isArray(params.bands) ? params.bands : [];
    if (!rawBands.length) continue;
    const productId = String(d.product_id || '');
    const product = products.get(productId);
    if (!product) continue;
    const vendorId = product.vendor_id || productId.split('::')[0];
    const vendor = vendors.get(vendorId) || {};
    const vendorName = String(vendor.name || vendorId || '').trim();
    const productName = String(product.name || '').trim();
    if (!productName) continue;
    const name = vendorName && !normalizeText(productName).includes(normalizeText(vendorName))
      ? `${vendorName} ${productName}`
      : productName;
    const filters = rawBands.map(mapFilter).filter((f) => f.freq > 0);
    if (!filters.length) continue;
    const rawId = String(eq.id || `${productId}::${d.author || ''}`);
    const id = `opra:${rawId}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const author = String(d.author || '').trim();
    const details = String(d.details || '').trim();
    const description = [author, details].filter(Boolean).join(' · ');
    items.push(decorate({
      id,
      name: name.slice(0, 110),
      vendor: vendorName.slice(0, 70),
      product: productName.slice(0, 70),
      author: author.slice(0, 60),
      details: details.slice(0, 140),
      description: description.slice(0, 180) || 'OPRA 在线方案',
      device: `${vendorName} ${productName}`.trim().slice(0, 100),
      preamp: clamp(params.gain_db, -30, 30, 0),
      filters: filters.slice(0, 20),
      source: 'opra',
      test: false,
      lastConfig: false,
      searchId: rawId,
    }));
  }
  return items;
}

function cacheFilePath(userData) {
  return path.join(String(userData || process.cwd()), CACHE_FILE);
}

function readCache(userData) {
  const file = cacheFilePath(userData);
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || raw.version !== CACHE_VERSION || !Array.isArray(raw.items) || raw.items.length < 100) return null;
    const items = raw.items.filter((x) => x && x.id && Array.isArray(x.filters) && x.filters.length).map(decorate);
    if (items.length < 100) return null;
    return { items, fetchedAt: raw.fetchedAt || 0, fromCache: true, source: raw.source || 'cache' };
  } catch {
    return null;
  }
}

function writeCache(userData, items, source) {
  try {
    const file = cacheFilePath(userData);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const plain = items.map((x) => {
      const c = { ...x };
      delete c._name;
      delete c._hay;
      delete c.searchId;
      return c;
    });
    fs.writeFileSync(file, JSON.stringify({ version: CACHE_VERSION, fetchedAt: Date.now(), source, items: plain }), 'utf8');
  } catch { /* 缓存写入失败不影响搜索 */ }
}

async function fetchDatabaseText() {
  let lastErr = null;
  for (const url of SOURCES) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 45000);
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'FairyMusic-OPRA/1.0', Accept: '*/*' },
        signal: ac.signal,
        redirect: 'follow',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      if (!text || text.length < 100000 || text.indexOf('"type":"eq"') < 0) throw new Error('返回内容无效');
      return { text, source: url };
    } catch (err) {
      lastErr = err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr || new Error('无法连接在线方案库');
}

async function loadDatabase(userData, opts = {}) {
  if (database && !opts.force) return database;
  if (loadPromise && !opts.force) return loadPromise;
  loadPromise = (async () => {
    if (!opts.force) {
      const cache = readCache(userData);
      if (cache) {
        database = { ...cache, loadedAt: Date.now() };
        return database;
      }
    }
    const { text, source } = await fetchDatabaseText();
    const items = parseOpraDatabase(text);
    if (items.length < 100) throw new Error('在线方案库解析失败');
    writeCache(userData, items, source);
    database = { items, fetchedAt: Date.now(), fromCache: false, source, loadedAt: Date.now() };
    return database;
  })();
  try {
    return await loadPromise;
  } finally {
    loadPromise = null;
  }
}

function scoreItem(item, q, tokens) {
  let score = 0;
  let hitTokens = 0;
  for (const tok of tokens) {
    if (item._hay.includes(tok)) hitTokens += 1;
  }
  if (!hitTokens) return 0;
  // 多词查询要求命中全部关键词（除非只输入了一个词）
  if (tokens.length > 1 && hitTokens < tokens.length) return 0;
  if (item._name === q) score += 140;
  else if (item._name.startsWith(q)) score += 90;
  else if (item._name.includes(q)) score += 60;
  else if (item._hay.includes(q)) score += 40;
  score += hitTokens * 25;
  if (item.author === 'oratory1990') score += 10;
  else if (/autoeq/i.test(item.author || '')) score += 4;
  if (item.preamp <= -0.1) score += 1;
  return score;
}

function publicItem(item) {
  const { _name, _hay, searchId, ...rest } = item;
  return rest;
}

async function search(userData, opts = {}) {
  const query = String(opts.query || '').trim().slice(0, 80);
  const limit = Math.max(1, Math.min(60, Number(opts.limit) || 36));
  const db = await loadDatabase(userData, { force: !!opts.force });
  const q = normalizeText(query);
  if (!q) {
    return { ok: true, query, items: [], total: db.items.length, products: new Set(db.items.map((x) => x.product)).size, fromCache: db.fromCache };
  }
  const tokens = q.split(/\s+/).filter(Boolean).slice(0, 6);
  const scored = [];
  for (const item of db.items) {
    const s = scoreItem(item, q, tokens);
    if (s > 0) scored.push([s, item]);
  }
  scored.sort((a, b) => b[0] - a[0]
    || String(a[1].name).localeCompare(String(b[1].name), 'zh-Hans-CN')
    || String(a[1].description).localeCompare(String(b[1].description)));
  return {
    ok: true,
    query,
    total: scored.length,
    items: scored.slice(0, limit).map((x) => publicItem(x[1])),
    fromCache: db.fromCache,
  };
}

module.exports = {
  parseOpraDatabase,
  loadDatabase,
  search,
  cacheFilePath,
  normalizeText,
};