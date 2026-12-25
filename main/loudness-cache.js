'use strict';

/**
 * Fairy Music — 在线流响度增益 LRU 缓存（v2 第二阶段）
 * 按「曲目 uid + 音质档位」缓存估算得到的响度与增益，上限 5000 条；
 * 原子写入本地 JSON（tmp + rename），写入失败不阻塞播放。
 */

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_LIMIT = 5000;

function numOrNaN(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return NaN;
  return Number(v);
}

class LoudnessCache {
  constructor(file, { limit = DEFAULT_LIMIT, writeDelay = 800 } = {}) {
    this.file = file || '';
    this.limit = Math.max(16, Number(limit) || DEFAULT_LIMIT);
    this.writeDelay = Math.max(0, Number(writeDelay) || 0);
    this.map = new Map();
    this._timer = 0;
    this._dirty = false;
    this.load();
  }

  static key(uid, tier) {
    return `${String(uid == null ? '' : uid).trim().slice(0, 180)}|${String(tier || 'default').trim().slice(0, 40) || 'default'}`;
  }

  load() {
    if (!this.file) return this;
    try {
      if (!fs.existsSync(this.file)) return this;
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const entries = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.entries) ? raw.entries : []);
      for (const e of entries) {
        if (!Array.isArray(e) || e.length < 2) continue;
        const k = String(e[0] || '');
        const v = e[1];
        if (!k || !v || typeof v !== 'object') continue;
        const lufs = numOrNaN(v.lufs);
        const gainDb = numOrNaN(v.gainDb);
        if (!Number.isFinite(lufs) && !Number.isFinite(gainDb)) continue;
        this.map.set(k, {
          lufs: Number.isFinite(lufs) ? lufs : null,
          gainDb: Number.isFinite(gainDb) ? gainDb : null,
          at: Number(v.at) || 0,
        });
      }
      this._trim();
    } catch { /* 缓存损坏时从空缓存重新开始，不影响播放 */ }
    return this;
  }

  _trim() {
    while (this.map.size > this.limit) {
      const first = this.map.keys().next().value;
      this.map.delete(first);
    }
  }

  get(uid, tier) {
    const k = LoudnessCache.key(uid, tier);
    const v = this.map.get(k);
    if (!v) return null;
    // 命中后移到队尾，保持 LRU 顺序
    this.map.delete(k);
    this.map.set(k, v);
    return { ...v };
  }

  set(uid, tier, value) {
    if (!uid || !value || typeof value !== 'object') return false;
    const lufs = numOrNaN(value.lufs);
    const gainDb = numOrNaN(value.gainDb);
    if (!Number.isFinite(lufs) && !Number.isFinite(gainDb)) return false;
    const k = LoudnessCache.key(uid, tier);
    if (this.map.has(k)) this.map.delete(k);
    this.map.set(k, {
      lufs: Number.isFinite(lufs) ? Math.round(lufs * 100) / 100 : null,
      gainDb: Number.isFinite(gainDb) ? Math.round(gainDb * 100) / 100 : null,
      at: Number(value.at) || Date.now(),
    });
    this._trim();
    this._dirty = true;
    this.scheduleSave();
    return true;
  }

  delete(uid, tier) {
    const k = LoudnessCache.key(uid, tier);
    const ok = this.map.delete(k);
    if (ok) { this._dirty = true; this.scheduleSave(); }
    return ok;
  }

  batchSet(items) {
    if (!Array.isArray(items)) return 0;
    let n = 0;
    for (const [uid, tier, value] of items) {
      const before = this.map.size;
      if (this.set(uid, tier, value)) n++;
      if (this.map.size === before) continue;
    }
    return n;
  }

  scheduleSave() {
    if (!this.file || this._timer) return;
    if (!this.writeDelay) { this.flush(); return; }
    this._timer = setTimeout(() => {
      this._timer = 0;
      this.flush();
    }, this.writeDelay);
    try { if (typeof this._timer.unref === 'function') this._timer.unref(); } catch { /* ignore */ }
  }

  flush() {
    if (this._timer) { clearTimeout(this._timer); this._timer = 0; }
    if (!this.file || !this._dirty) return true;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const entries = Array.from(this.map.entries());
      const payload = JSON.stringify({ version: 1, updatedAt: Date.now(), entries });
      const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, payload, 'utf8');
      try {
        fs.renameSync(tmp, this.file);
      } catch (err) {
        // Windows 上目标文件被占用时兜底覆盖再改名
        try { fs.rmSync(this.file, { force: true }); fs.renameSync(tmp, this.file); }
        catch { try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ } throw err; }
      }
      this._dirty = false;
      return true;
    } catch { return false; }
  }

  get size() { return this.map.size; }
}

module.exports = { LoudnessCache, DEFAULT_LIMIT };