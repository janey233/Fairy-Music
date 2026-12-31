'use strict';
/**
 * B站「非音乐片段」自动跳过数据拉取（参考 BilibiliSponsorBlock 开源方案）
 * 隐私保护：采用 k-anonymity 哈希前缀（SHA-256(BVID) 前 4 位），服务端返回同前缀批量条目后本地精确匹配 BV。
 * 分类：music_offtopic（非音乐部分，默认）；sponsor（恰饭推广，可选）；filler（无关闲聊，可选）。
 * 容错：多节点回退、6 秒超时、内存 + 磁盘缓存（有数据 24h，无片段 6h）、上游非数组响应严格丢弃。
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const SERVERS = ['https://bsbsb.top', 'https://bsbsb.cc'];
const MEM_CACHE = new Map(); // key: bvid -> { at, expires, segments }
const MAX_MEM = 200;

function bvidPrefix(bvid, len = 4) {
  return crypto.createHash('sha256').update(String(bvid || '')).digest('hex').slice(0, len);
}

function normalizeSegments(arr, { includeSponsor = false, includeFiller = false } = {}) {
  if (!Array.isArray(arr)) return [];
  const allow = new Set(['music_offtopic']);
  if (includeSponsor) allow.add('sponsor');
  if (includeFiller) allow.add('filler');
  const out = [];
  for (const seg of arr) {
    if (!seg || !Array.isArray(seg.segment)) continue;
    const cat = String(seg.category || 'music_offtopic');
    if (!allow.has(cat)) continue;
    const action = seg.actionType || 'skip';
    if (action !== 'skip' && action !== 'mute') continue;
    const start = Number(seg.segment[0]);
    const end = Number(seg.segment[1]);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end - start < 1.2) continue;
    out.push({ start: Math.round(start * 1000) / 1000, end: Math.round(end * 1000) / 1000, category: cat });
  }
  out.sort((a, b) => a.start - b.start);
  return out;
}

class BiliSkipService {
  constructor(userDataDir) {
    this.userDataDir = userDataDir;
    this.file = path.join(userDataDir, 'bili-skip-cache.json');
    this.disk = null;
    this.pending = new Map();
    this.loadDisk();
  }

  loadDisk() {
    try {
      this.disk = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!this.disk || typeof this.disk !== 'object') this.disk = {};
    } catch { this.disk = {}; }
  }

  saveDisk() {
    try {
      const keys = Object.keys(this.disk);
      if (keys.length > 300) {
        keys.sort((a, b) => (this.disk[a].at || 0) - (this.disk[b].at || 0));
        for (const k of keys.slice(0, keys.length - 250)) delete this.disk[k];
      }
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.disk), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch { /* 缓存失败不影响播放 */ }
  }

  /** 查询某 BV 的非音乐片段；服务器/网络异常一律返回 { ok:false, segments:[] } 静默不打扰 */
  async getSegments(bvid, opts = {}) {
    const id = String(bvid || '').trim();
    if (!/^BV[0-9A-Za-z]{6,14}$/.test(id)) return { ok: false, segments: [], reason: 'invalid_bvid' };
    const optKey = `${opts.includeSponsor ? 1 : 0}${opts.includeFiller ? 1 : 0}`;
    const ck = `${id}:${optKey}`;
    const now = Date.now();

    const mem = MEM_CACHE.get(ck);
    if (mem && mem.expires > now) return { ok: true, segments: mem.segments, cached: true };

    const d = this.disk[ck];
    if (d && now - d.at < d.ttl) {
      if (MEM_CACHE.size >= MAX_MEM) MEM_CACHE.delete(MEM_CACHE.keys().next().value);
      MEM_CACHE.set(ck, { at: d.at, expires: d.at + Math.min(d.ttl, 3600 * 1000), segments: d.segments });
      return { ok: true, segments: d.segments, cached: true };
    }
    if (this.pending.has(ck)) return this.pending.get(ck);

    const task = (async () => {
      const prefix = bvidPrefix(id, 4);
      for (const server of SERVERS) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 6000);
        try {
          const res = await fetch(`${server}/api/skipSegments/${prefix}`, {
            headers: { 'User-Agent': 'FairyMusic/6.10 (+https://github.com/janey233/Fairy-Music)', Accept: 'application/json' },
            signal: ctrl.signal,
          });
          if (res.status === 404) {
            const seg = [];
            this.putCache(ck, seg, true);
            return { ok: true, segments: seg, server };
          }
          if (!res.ok) continue;
          const text = await res.text();
          let data = null;
          try { data = JSON.parse(text); } catch { continue; } // 服务端异常时返回 "Service unavailable" 字符串
          if (!Array.isArray(data)) continue;
          const entry = data.find((x) => x && String(x.videoID) === id);
          const segs = normalizeSegments(entry && entry.segments, opts);
          this.putCache(ck, segs, segs.length > 0);
          return { ok: true, segments: segs, server };
        } catch {
          // 尝试下一个节点
        } finally {
          clearTimeout(timer);
        }
      }
      // 所有节点不可达：若有旧磁盘缓存则用旧缓存兜底，否则返回空
      if (d && Array.isArray(d.segments)) return { ok: true, segments: d.segments, stale: true };
      return { ok: false, segments: [], reason: 'unreachable' };
    })().finally(() => this.pending.delete(ck));

    this.pending.set(ck, task);
    return task;
  }

  putCache(ck, segments, hasData) {
    const now = Date.now();
    const ttl = hasData ? 24 * 3600 * 1000 : 6 * 3600 * 1000;
    if (MEM_CACHE.size >= MAX_MEM) MEM_CACHE.delete(MEM_CACHE.keys().next().value);
    MEM_CACHE.set(ck, { at: now, expires: now + Math.min(ttl, 3600 * 1000), segments });
    this.disk[ck] = { at: now, ttl, segments };
    this.saveDisk();
  }
}

module.exports = { BiliSkipService, bvidPrefix, normalizeSegments };
