/**
 * Fairy Music 一起听核心纯逻辑层（桌面 / 安卓 / Node 单测共用）
 *  - 纯 JS SHA-256 与密码哈希（同步、无环境依赖）
 *  - AES-256-GCM 信令加密信封（WebCrypto，桌面 Electron 与安卓 https WebView 均支持）
 *  - 令牌桶限频（聊天 / 点歌 / 播控）、投票与队列纯函数、最低 RTT 优先时钟估计
 *  - 邀请链接构建与解析、大报文安全分片与重组（防公共 MQTT Broker 单包上限截断）
 */
'use strict';

export const INVITE_SCHEME = 'fairymusic://together';
export const SECURE_TOPIC_PREFIX = 'fairymusic/listen/v3/';

/* ---------------- 纯 JS SHA-256（用于同步 Topic 派生、密码哈希，避免 file:// 非安全域无 subtle 时崩溃） ---------------- */
const SHA_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x, n) { return ((x >>> n) | (x << (32 - n))) >>> 0; }

export function utf8Bytes(str) {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(String(str));
  return Uint8Array.from(unescape(encodeURIComponent(String(str))), (c) => c.charCodeAt(0));
}

export function sha256HexSync(input) {
  const msg = typeof input === 'string' ? utf8Bytes(input) : new Uint8Array(input || []);
  const len = msg.length;
  const bitLenHi = Math.floor((len * 8) / 0x100000000);
  const bitLenLo = (len * 8) >>> 0;
  const totalLen = (((len + 9) + 63) & ~63);
  const buf = new Uint8Array(totalLen);
  buf.set(msg, 0);
  buf[len] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(totalLen - 8, bitLenHi >>> 0);
  dv.setUint32(totalLen - 4, bitLenLo >>> 0);
  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  for (let off = 0; off < totalLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((n) => n.toString(16).padStart(8, '0')).join('');
}

/* ---------------- Base64URL / 随机数 ---------------- */
export function bytesToB64Url(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < u8.length; i += step) {
    bin += String.fromCharCode.apply(null, Array.from(u8.subarray(i, i + step)));
  }
  const b64 = typeof btoa === 'function'
    ? btoa(bin)
    : Buffer.from(bin, 'binary').toString('base64');
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function b64UrlToBytes(str) {
  const pad = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
  const b64 = pad + '='.repeat((4 - (pad.length % 4)) % 4);
  const bin = typeof atob === 'function'
    ? atob(b64)
    : Buffer.from(b64, 'base64').toString('binary');
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function randomHex(byteLen = 16) {
  const n = Math.max(4, Math.min(64, Number(byteLen) || 16));
  const arr = new Uint8Array(n);
  const g = globalThis.crypto;
  if (g && typeof g.getRandomValues === 'function') g.getRandomValues(arr);
  else for (let i = 0; i < n; i++) arr[i] = Math.floor(Math.random() * 256);
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}

/* ---------------- AES-256-GCM 信封 ---------------- */
const _keyCache = new Map();
async function importAesKey(secret) {
  const key = String(secret || '');
  if (!key) throw new Error('EMPTY_SECRET');
  if (_keyCache.has(key)) return _keyCache.get(key);
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (!subtle) throw new Error('WEBCRYPTO_UNAVAILABLE');
  const hex = sha256HexSync(key);
  const raw = new Uint8Array(32);
  for (let i = 0; i < 32; i++) raw[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  const ck = await subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  if (_keyCache.size > 64) _keyCache.delete(_keyCache.keys().next().value);
  _keyCache.set(key, ck);
  return ck;
}

/**
 * 加密为自描述信封；outerMeta 里的 mid/from/ts 由调用方放在外层用于去重与防风暴
 */
export async function encryptJsonEnvelope(secret, plainObj, aad = '') {
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (!subtle) throw new Error('WEBCRYPTO_UNAVAILABLE');
  const ck = await importAesKey(secret);
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(iv);
  const data = utf8Bytes(JSON.stringify(plainObj || {}));
  const params = { name: 'AES-GCM', iv };
  if (aad) params.additionalData = utf8Bytes(aad);
  const ct = new Uint8Array(await subtle.encrypt(params, ck, data));
  return { v: 1, enc: 1, iv: bytesToB64Url(iv), ct: bytesToB64Url(ct) };
}

export async function decryptJsonEnvelope(secret, env, aad = '') {
  try {
    const subtle = globalThis.crypto && globalThis.crypto.subtle;
    if (!subtle || !env || env.enc !== 1 || !env.iv || !env.ct) return null;
    const ck = await importAesKey(secret);
    const params = { name: 'AES-GCM', iv: b64UrlToBytes(env.iv) };
    if (aad) params.additionalData = utf8Bytes(aad);
    const pt = await subtle.decrypt(params, ck, b64UrlToBytes(env.ct));
    const text = new TextDecoder().decode(new Uint8Array(pt));
    const obj = JSON.parse(text);
    return obj && typeof obj === 'object' ? obj : null;
  } catch {
    return null;
  }
}

export function secureRoomTopic(roomCode, secret) {
  const room = String(roomCode || '').trim().toUpperCase();
  return SECURE_TOPIC_PREFIX + sha256HexSync('fm-topic-v3:' + room + ':' + String(secret || '')).slice(0, 28);
}

/* ---------------- 邀请链接 / 房间密码 ---------------- */
export function normalizeRoomCode(raw) {
  const s = String(raw || '').trim().toUpperCase();
  const m = s.match(/[A-Z0-9]{6}/g);
  if (s.length === 6 && /^[A-Z0-9]{6}$/.test(s)) return s;
  return m && m.length === 1 ? m[0] : '';
}

export function buildTogetherInviteUrl({ room, key = '' } = {}) {
  const code = normalizeRoomCode(room) || String(room || '').trim().toUpperCase().slice(0, 12);
  let url = INVITE_SCHEME + '?room=' + encodeURIComponent(code);
  if (key) url += '&k=' + encodeURIComponent(String(key));
  return url;
}

export function buildTogetherInviteText({ room, key = '' } = {}) {
  const url = buildTogetherInviteUrl({ room, key });
  const code = normalizeRoomCode(room);
  return '一起来 Fairy Music 听歌：' + url + '\n房间码：' + code + (key ? '（加密房间，优先点上面的链接自动带密钥进房）' : '');
}

export function parseTogetherInvite(rawInput) {
  const text = String(rawInput || '').trim();
  if (!text) return { room: '', key: '' };
  const urlMatch = text.match(/fairymusic:\/\/[^\s"'<>]+/i);
  if (urlMatch) {
    try {
      const u = new URL(urlMatch[0]);
      const room = String(u.searchParams.get('room') || '').toUpperCase();
      const key = String(u.searchParams.get('k') || '');
      if (/^[A-Z0-9]{6}$/.test(room)) return { room, key: /^[A-Za-z0-9_-]{8,160}$/.test(key) ? key : '' };
    } catch { /* fall through */ }
  }
  const direct = normalizeRoomCode(text);
  if (direct) {
    // 纯房间码或整段文本恰好只含一个 6 位码
    const kMatch = text.match(/[?&]k=([A-Za-z0-9_-]{8,160})/);
    return { room: direct, key: kMatch ? kMatch[1] : '' };
  }
  const rm = text.match(/[?&]room=([A-Za-z0-9]{6})\b/i) || text.match(/房间码[:：\s]+([A-Za-z0-9]{6})/);
  if (rm) {
    const km = text.match(/[?&]k=([A-Za-z0-9_-]{8,160})/);
    return { room: rm[1].toUpperCase(), key: km ? km[1] : '' };
  }
  return { room: '', key: '' };
}

export function sanitizeRoomPasswordInput(raw) {
  return String(raw == null ? '' : raw).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 32);
}

export function isValidRoomPassword(pwd) {
  const s = String(pwd || '');
  return s.length >= 2 && s.length <= 32;
}

export function hashRoomPassword(roomCode, password) {
  const pwd = sanitizeRoomPasswordInput(password);
  if (!pwd) return '';
  return sha256HexSync('fm-room-pass-v1:' + String(roomCode || '').trim().toUpperCase() + ':' + pwd);
}

/* ---------------- 令牌桶与房间限频 ---------------- */
export class TokenBucket {
  constructor(capacity, refillPerSec, nowFn) {
    this.capacity = capacity;
    this.refill = refillPerSec;
    this.now = typeof nowFn === 'function' ? nowFn : () => Date.now();
    this.tokens = capacity;
    this.last = this.now();
  }
  _tick() {
    const t = this.now();
    const dt = Math.max(0, (t - this.last) / 1000);
    this.last = t;
    this.tokens = Math.min(this.capacity, this.tokens + dt * this.refill);
  }
  tryTake(n = 1) {
    this._tick();
    if (this.tokens >= n) { this.tokens -= n; return true; }
    return false;
  }
}

/**
 * 房主侧针对每个 guestId 的防滥用限流器
 */
export class RoomRateLimiter {
  constructor(nowFn) {
    this.now = typeof nowFn === 'function' ? nowFn : () => Date.now();
    this.chatBuckets = new Map();
    this.queueBuckets = new Map();
    this.cmdBuckets = new Map();
    this.lastAt = new Map(); // key = kind:guestId
    this.songAt = new Map(); // key = guestId|songUid -> ts
  }
  _gap(kind, guestId, minGapMs) {
    const k = kind + ':' + guestId;
    const now = this.now();
    const prev = this.lastAt.get(k) || 0;
    if (now - prev < minGapMs) return false;
    this.lastAt.set(k, now);
    return true;
  }
  _bucket(map, guestId, cap, perSec) {
    let b = map.get(guestId);
    if (!b) { b = new TokenBucket(cap, perSec, this.now); map.set(guestId, b); }
    return b;
  }
  allowChat(guestId) {
    if (!this._bucket(this.chatBuckets, guestId, 5, 0.5).tryTake(1) || !this._gap('chat', guestId, 650)) {
      return { ok: false, reason: '发言太频繁，请稍等几秒再发' };
    }
    return { ok: true };
  }
  allowQueue(guestId, songUid = '') {
    if (!this._bucket(this.queueBuckets, guestId, 8, 8 / 60).tryTake(1)) {
      return { ok: false, reason: '点歌太频繁，请稍后再添加（每分钟最多 8 首）' };
    }
    const uid = String(songUid || '');
    if (uid) {
      const k = guestId + '|' + uid;
      const last = this.songAt.get(k) || 0;
      if (this.now() - last < 30000) return { ok: false, reason: '这首歌曲刚刚已经点过了' };
      if (this.songAt.size > 3000) {
        const cutoff = this.now() - 60000;
        for (const [key, ts] of this.songAt) if (ts < cutoff) this.songAt.delete(key);
      }
      this.songAt.set(k, this.now());
    }
    return { ok: true };
  }
  allowCmd(guestId, cmd = '') {
    const isToggle = cmd === 'toggle';
    const minGap = isToggle ? 360 : 170;
    if (!this._bucket(this.cmdBuckets, guestId, 12, 5).tryTake(1) || !this._gap('cmd:' + cmd, guestId, minGap)) {
      return { ok: false };
    }
    return { ok: true };
  }
  forget(guestId) {
    this.chatBuckets.delete(guestId);
    this.queueBuckets.delete(guestId);
    this.cmdBuckets.delete(guestId);
    for (const k of Array.from(this.lastAt.keys())) if (k.endsWith(':' + guestId)) this.lastAt.delete(k);
  }
}

/* ---------------- 最低 RTT 优先时钟估计 ---------------- */
export function createClockEstimator(maxSamples = 8) {
  let samples = [];
  let est = null;
  let bestRtt = 0;
  return {
    addSample(rttMs, offsetMs, nowMs = Date.now()) {
      const rtt = Number(rttMs);
      const off = Number(offsetMs);
      if (!Number.isFinite(rtt) || rtt < 0 || rtt > 15000 || !Number.isFinite(off)) return this.get();
      samples.push({ rtt, offset: off, at: nowMs });
      samples = samples.filter((s) => nowMs - s.at <= 20000).slice(-Math.max(2, maxSamples));
      const pool = samples.slice().sort((a, b) => a.rtt - b.rtt).slice(0, Math.min(3, samples.length));
      let wSum = 0, oSum = 0;
      for (const s of pool) { const w = 1 / (s.rtt + 15); wSum += w; oSum += s.offset * w; }
      const poolOff = wSum ? oSum / wSum : off;
      est = est == null ? poolOff : est * 0.6 + poolOff * 0.4;
      bestRtt = pool[0] ? pool[0].rtt : rtt;
      return this.get();
    },
    get() {
      return { offset: est == null ? 0 : est, rtt: bestRtt };
    },
    reset() { samples = []; est = null; bestRtt = 0; },
  };
}

/* ---------------- 投票 / 队列纯函数 ---------------- */
export function toggleVoteIn(votes, uid, voter) {
  const key = String(uid || '');
  const who = String(voter || '');
  if (!key || !who || !votes || typeof votes !== 'object') return votes;
  const arr = Array.isArray(votes[key]) ? votes[key].slice() : [];
  const i = arr.indexOf(who);
  if (i >= 0) arr.splice(i, 1);
  else arr.push(who);
  if (arr.length) votes[key] = arr;
  else delete votes[key];
  return votes;
}

export function voteCountIn(votes, uid) {
  if (!votes || typeof votes !== 'object') return 0;
  const arr = votes[String(uid || '')];
  if (!Array.isArray(arr)) return 0;
  return new Set(arr.map((x) => String(x))).size;
}

/** 清理无效投票项并剔除已不在队列里的 uid（房主端每次队列变化后调用） */
export function pruneVotesToQueue(votes, queueOrUids) {
  const valid = new Set();
  const list = Array.isArray(queueOrUids) ? queueOrUids : [];
  for (const item of list) {
    const uid = typeof item === 'string' ? item : item && item.uid;
    if (uid) valid.add(String(uid));
  }
  const out = {};
  if (!votes || typeof votes !== 'object') return out;
  for (const k of Object.keys(votes).slice(0, 500)) {
    if (queueOrUids && !valid.has(String(k))) continue;
    const arr = Array.isArray(votes[k]) ? Array.from(new Set(votes[k].map((x) => String(x)).filter(Boolean))).slice(0, 64) : [];
    if (arr.length) out[k] = arr;
  }
  return out;
}

/** 与双端现有共享窗口逻辑完全一致：围绕播放索引前后取窗并换算本地 index */
export function buildQueueWindow(queue, index, maxItems = 200) {
  const list = Array.isArray(queue) ? queue : [];
  const win = Math.max(20, Number(maxItems) || 200);
  const idx = Math.max(0, Number(index) || 0);
  const start = Math.max(0, Math.min(idx, list.length) - 80);
  const end = Math.min(list.length, start + win);
  const items = list.slice(start, end);
  return { share: true, index: idx - start, base: start, items, total: list.length };
}

/* ---------------- 一起听队列：听众乐观新增的待确认条目 ---------------- */
export function addPendingQueueAdd(list, item, maxItems = 16) {
  const out = Array.isArray(list) ? list.slice() : [];
  if (!item || !item.song) return out;
  const id = String(item.id || '').slice(0, 80);
  if (!id) return out;
  const clean = {
    id,
    uid: String(item.uid || item.song.uid || ''),
    song: item.song,
    pos: Math.max(0, Math.floor(Number(item.pos) || 0)),
    next: !!item.next,
    play: !!item.play,
    at: Number(item.at) || Date.now(),
    ackedAt: 0,
    baseRev: Math.max(0, Math.floor(Number(item.baseRev) || 0)),
    lastSentAt: Number(item.lastSentAt) || 0,
  };
  const idx = out.findIndex((x) => x && x.id === id);
  if (idx >= 0) out[idx] = clean;
  else out.push(clean);
  return out.slice(-Math.max(1, Number(maxItems) || 16));
}

/** 房主确认（保留到权威队列快照里出现该 uid）或拒绝（立即移除） */
export function settlePendingQueueAdd(list, id, accepted) {
  if (!Array.isArray(list)) return [];
  const key = String(id || '');
  if (!key) return list;
  if (!accepted) return list.filter((x) => x && x.id !== key);
  const now = Date.now();
  return list.map((x) => (x && x.id === key ? { ...x, ackedAt: x.ackedAt || now } : x));
}

/**
 * 把尚未出现在房主权威队列里的乐观新增条目叠回快照，避免旧快照/高延迟期间
 * 刚点进列表的歌从界面消失；权威快照已包含该 uid 或超时后自动清理待确认项。
 */
export function mergePendingQueueAdds(songs, pending, base = 0, nowMs = Date.now()) {
  const out = Array.isArray(songs) ? songs.map((s) => ({ ...s })) : [];
  if (!Array.isArray(pending) || !pending.length) return out;
  const has = new Set(out.map((s) => s && String(s.uid || '')).filter(Boolean));
  const b = Math.max(0, Number(base) || 0);
  const keep = [];
  for (const p of pending) {
    if (!p || !p.song) continue;
    const now = Number(nowMs) || Date.now();
    const at = Number(p.at) || 0;
    const ackedAt = Number(p.ackedAt) || 0;
    if (now - at > 15000) continue;
    if (ackedAt && now - ackedAt > 6000) continue;
    const uid = String(p.uid || p.song.uid || '');
    if (uid && has.has(uid)) continue;
    const clean = { ...p.song };
    delete clean.index;
    const local = Math.max(0, Math.min(out.length, Math.floor((Number(p.pos) || 0) - b)));
    out.splice(local, 0, clean);
    if (uid) has.add(uid);
    keep.push(p);
  }
  try { pending.length = 0; for (const p of keep) pending.push(p); } catch { /* ignore */ }
  return out;
}

/** 未确认的乐观新增定时重发（沿用同一 id，房主按 id 幂等重放） */
export function resendPendingQueueAdds(list, send, force, now = Date.now()) {
  const pending = Array.isArray(list) ? list : [];
  for (const p of pending) {
    if (!p || p.ackedAt || !p.id) continue;
    if (!force && now - (Number(p.lastSentAt) || Number(p.at) || 0) < 2500) continue;
    p.lastSentAt = now;
    try { send({ t: 'queue-add', id: p.id, song: p.song, next: !!p.next, play: !!p.play, pos: p.pos, rev: Number(p.baseRev) || 0 }); } catch { /* ignore */ }
  }
}

export function sanitizeVoteMap(raw, maxSongs = 400) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const k of Object.keys(raw).slice(0, maxSongs)) {
    const arr = Array.isArray(raw[k]) ? Array.from(new Set(raw[k].map((x) => String(x || '').slice(0, 80)).filter(Boolean))).slice(0, 64) : [];
    if (arr.length) out[String(k).slice(0, 80)] = arr;
  }
  return out;
}

/* ---------------- 大报文安全分片与重组 ---------------- */
export function chunkStringSafe(str, size = 48000) {
  const s = String(str || '');
  const n = Math.max(1024, Number(size) || 48000);
  if (s.length <= n) return [s];
  const out = [];
  let i = 0;
  while (i < s.length) {
    let end = Math.min(s.length, i + n);
    // 防止切开 UTF-16 代理对（否则单独 UTF-8 编码会替换 U+FFFD）
    if (end < s.length) {
      const c = s.charCodeAt(end);
      if (c >= 0xdc00 && c <= 0xdfff) end -= 1;
    }
    out.push(s.slice(i, end));
    i = end;
  }
  return out;
}

export class ChunkAssembler {
  constructor({ timeoutMs = 25000, maxBatches = 12, nowFn } = {}) {
    this.timeoutMs = timeoutMs;
    this.maxBatches = maxBatches;
    this.now = typeof nowFn === 'function' ? nowFn : () => Date.now();
    this.batches = new Map();
  }
  prune() {
    const t = this.now();
    for (const [k, b] of this.batches) if (t - b.at > this.timeoutMs) this.batches.delete(k);
  }
  /**
   * @returns {string|null} 收齐时返回完整字符串，否则返回 null
   */
  add(groupId, idx, total, part) {
    const gid = String(groupId || '').slice(0, 80);
    const n = Number(total);
    const i = Number(idx);
    if (!gid || !Number.isInteger(n) || n < 1 || n > 256 || !Number.isInteger(i) || i < 0 || i >= n) return null;
    this.prune();
    let b = this.batches.get(gid);
    if (!b) {
      if (this.batches.size >= this.maxBatches) this.batches.delete(this.batches.keys().next().value);
      b = { total: n, parts: new Array(n), got: 0, at: this.now() };
      this.batches.set(gid, b);
    }
    b.at = this.now();
    if (b.total !== n) return null;
    if (typeof part !== 'string' || part.length > 200000) return null;
    if (b.parts[i] === undefined) { b.parts[i] = part; b.got += 1; }
    if (b.got === b.total) {
      this.batches.delete(gid);
      return b.parts.join('');
    }
    return null;
  }
}
