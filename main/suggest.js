'use strict';

/**
 * v5.41：搜索词联想（搜索引擎式下拉）
 * 聚合各平台公开的搜索联想接口；汽水 / YouTube / Spotify / Apple 没有公开联想接口，
 * 指定平台时退化为一次轻量搜索，取前几条歌曲名作为联想词。
 */

const { request } = require('./providers/http');
const { providers } = require('./providers');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const PLATFORM_LABEL = {
  netease: '网易云音乐',
  qq: 'QQ音乐',
  kugou: '酷狗音乐',
  bilibili: '哔哩哔哩',
  qishui: '汽水音乐',
  youtube: 'YouTube Music',
  spotify: 'Spotify',
  apple: 'Apple Music',
};

const stripTags = (s) => String(s || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();

/** 给一次异步请求加超时上限，超时按“无结果”处理 */
function cap(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms)),
  ]);
}

async function getText(url, headers = {}, timeout = 2400) {
  const r = await request(url, { headers: { 'User-Agent': UA, ...headers }, timeout });
  return r.text;
}

async function getJSON(url, headers = {}, timeout = 2400) {
  const text = await getText(url, headers, timeout);
  return JSON.parse(text);
}

/** 网易云：搜索联想词（云音乐搜索框下拉的同一接口） */
async function suggestNetease(kw) {
  const data = await getJSON(
    `https://music.163.com/api/search/suggest/keyword?s=${encodeURIComponent(kw)}&limit=8`,
    { Referer: 'https://music.163.com/' }
  );
  const list = data?.result?.allMatch || [];
  return list
    .map((x) => ({ text: stripTags(x.keyword), type: 'keyword', platform: 'netease' }))
    .filter((x) => x.text);
}

/** QQ 音乐：smartbox 智能提示（歌曲 + 歌手） */
async function suggestQQ(kw) {
  const data = await getJSON(
    `https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?format=json&inCharset=utf-8&outCharset=utf-8&key=${encodeURIComponent(kw)}`,
    { Referer: 'https://y.qq.com/' }
  );
  const out = [];
  const songs = data?.data?.song?.itemlist || [];
  for (const s of songs.slice(0, 7)) {
    const name = stripTags(s.name);
    const singer = stripTags(s.singer);
    if (!name) continue;
    out.push({ text: singer ? `${name} ${singer}` : name, type: 'song', sub: singer, platform: 'qq' });
  }
  const singers = data?.data?.singer?.itemlist || [];
  for (const a of singers.slice(0, 3)) {
    const name = stripTags(a.name);
    if (name) out.push({ text: name, type: 'artist', sub: '歌手', platform: 'qq' });
  }
  return out;
}

/** 酷狗音乐：搜索联想接口（响应带 HTML 注释标签，需要先剥离） */
async function suggestKugou(kw) {
  const raw = await getText(
    `http://msearchcdn.kugou.com/new/app/i/search.php?student=0&cmd=302&keyword=${encodeURIComponent(kw)}&with_res_tag=1`,
    { Referer: 'https://m.kugou.com/' }
  );
  const cleaned = String(raw || '').replace(/<!--[\s\S]*?-->/g, '').trim();
  let data;
  try {
    data = JSON.parse(cleaned);
  } catch {
    return [];
  }
  const list = data?.data || [];
  return list
    .map((x) => ({ text: stripTags(typeof x === 'string' ? x : x?.keyword), type: 'keyword', platform: 'kugou' }))
    .filter((x) => x.text);
}

/** 哔哩哔哩：搜索建议 */
async function suggestBilibili(kw) {
  const data = await getJSON(
    `https://s.search.bilibili.com/main/suggest?term=${encodeURIComponent(kw)}&main_ver=v1&highlight=`,
    { Referer: 'https://search.bilibili.com/' }
  );
  const list = data?.result?.tag || [];
  return list
    .map((x) => ({ text: stripTags(x.value || x.term), type: 'keyword', platform: 'bilibili' }))
    .filter((x) => x.text);
}

const DEDICATED = {
  netease: suggestNetease,
  qq: suggestQQ,
  kugou: suggestKugou,
  bilibili: suggestBilibili,
};

/** 没有公开联想接口的平台：用一次轻量搜索的歌曲名兜底 */
async function suggestBySearch(platform, kw) {
  const p = providers[platform];
  if (!p || typeof p.search !== 'function') return [];
  const list = await p.search(kw, { limit: 6, page: 1 });
  if (!Array.isArray(list)) return [];
  return list
    .map((s) => ({
      text: stripTags(s?.title || s?.name),
      type: 'song',
      sub: stripTags(s?.artist || s?.singer),
      platform,
    }))
    .filter((x) => x.text);
}

const ALL_SOURCES = ['netease', 'qq', 'kugou', 'bilibili'];
const ALL_CAP_MS = 2600;
const SINGLE_CAP_MS = 3200;

/** 归一化用于去重：去掉空白、统一小写 */
const normKey = (t) => String(t || '').replace(/\s+/g, '').toLowerCase();

/** 合并多来源结果：去重 + 轮询交错，避免被单一平台占满 */
function mergeInterleaved(lists, limit = 10) {
  const seen = new Set();
  const out = [];
  const maxLen = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < maxLen && out.length < limit; i++) {
    for (const list of lists) {
      const item = list[i];
      if (!item || !item.text) continue;
      const key = normKey(item.text);
      if (!key || seen.has(key)) continue;
      // 过滤掉与关键词完全相同、过短或过长的噪声
      if (key.length > 48) continue;
      seen.add(key);
      out.push({
        text: String(item.text).slice(0, 48),
        type: item.type || 'keyword',
        sub: item.sub || '',
        tag: PLATFORM_LABEL[item.platform] || '',
        platform: item.platform || '',
      });
      if (out.length >= limit) break;
    }
  }
  return out;
}

const cache = new Map();
const CACHE_TTL = 5 * 60 * 1000;
const CACHE_MAX = 180;

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.t > CACHE_TTL) {
    cache.delete(key);
    return null;
  }
  return hit.v;
}

function cacheSet(key, value) {
  cache.set(key, { t: Date.now(), v: value });
  if (cache.size > CACHE_MAX) {
    // 删除最早插入的若干项
    const keys = [...cache.keys()].slice(0, cache.size - CACHE_MAX);
    for (const k of keys) cache.delete(k);
  }
}

/**
 * @param {string} keyword
 * @param {string} scope  'all' 或具体平台 id
 * @returns {Promise<Array<{text:string,type:string,sub:string,tag:string,platform:string}>>}
 */
async function suggest(keyword, scope = 'all') {
  const kw = String(keyword || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!kw) return [];
  const sc = scope && (scope === 'all' || providers[scope]) ? scope : 'all';
  const key = `${sc}|${kw.toLowerCase()}`;
  const cached = cacheGet(key);
  if (cached) return cached;

  let items = [];
  if (sc === 'all') {
    const order = ALL_SOURCES;
    const settled = await Promise.allSettled(
      order.map((id) => cap(DEDICATED[id](kw), ALL_CAP_MS))
    );
    const lists = settled.map((r) => (r.status === 'fulfilled' && Array.isArray(r.value) ? r.value : []));
    // 网易云联想词质量最高，稍微加权：放两份参与轮询
    const weighted = [lists[0], lists[1], lists[2], lists[3], lists[0]];
    items = mergeInterleaved(weighted.filter(Boolean), 10);
  } else if (DEDICATED[sc]) {
    const list = await cap(DEDICATED[sc](kw), SINGLE_CAP_MS).catch(() => []);
    items = mergeInterleaved([Array.isArray(list) ? list : []], 8);
  } else {
    const list = await cap(suggestBySearch(sc, kw), SINGLE_CAP_MS).catch(() => []);
    items = mergeInterleaved([Array.isArray(list) ? list : []], 8);
  }

  cacheSet(key, items);
  return items;
}

module.exports = { suggest };