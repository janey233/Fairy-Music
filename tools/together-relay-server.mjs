#!/usr/bin/env node
/* ==========================================================================
   Fairy Music — 一起听「临时分片中转站」参考实现（单文件、零依赖、Node >= 18）
   用途：把「一起听」VIP 歌曲的完整音源分片临时中转给房间听众，提升跨运营商/弱网稳定性。
   设计边界：
     - 服务端只保存 AES-GCM 加密后的不透明分片，不接触房间密钥、平台账号或明文音频；
     - 分片默认 10 分钟无访问自动过期，进程重启即清空；不写日志、不落盘；
     - 普通歌曲不走中转；VIP 歌曲优先本机解析，解析不到才由房主兜底传输；
     - 中转不可用（超时/5xx/校验失败）时客户端自动回落 DataChannel 直连，再回落实时流。
   启动：
     PORT=8787 HOST=0.0.0.0 node tools/together-relay-server.mjs
   反向代理：建议放在 HTTPS 域名后（例如 https://relay.example.com），客户端会预检 CORS。
   客户端设置：Fairy Music → 设置 → 后台与性能 → 一起听音源中转 → 填入根地址并保存。
   ========================================================================== */

import http from 'node:http';
import process from 'node:process';

const PORT = Math.max(1, Number(process.env.PORT) || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const TTL_MS = Math.max(30_000, Number(process.env.TTL_MS) || 10 * 60 * 1000);
const MAX_SOURCES = Math.max(16, Number(process.env.MAX_SOURCES) || 512);
const MAX_TOTAL_BYTES = Math.max(16 * 1024 * 1024, Number(process.env.MAX_TOTAL_BYTES) || 420 * 1024 * 1024);
const MAX_JSON_BYTES = 64 * 1024;
const MAX_CHUNK_BYTES = 256 * 1024;
const MAX_CHUNKS = 100_000;

const sources = new Map();
let totalBytes = 0;

function now() { return Date.now(); }
function roomByteLimit() { return Math.max(1024 * 1024, Number(process.env.MAX_ROOM_BYTES) || 240 * 1024 * 1024); }

function purgeExpired() {
  const t = now();
  for (const [key, src] of sources) {
    if (src.expiresAt > t) continue;
    totalBytes -= src.bytes || 0;
    sources.delete(key);
  }
  if (totalBytes < 0) totalBytes = 0;
}
setInterval(purgeExpired, 30_000).unref();

function touch(src) { src.expiresAt = now() + TTL_MS; }

function corsHeaders(extra) {
  return Object.assign({
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '600',
    'Cache-Control': 'no-store',
  }, extra || {});
}

function send(res, status, body, headers) {
  const h = corsHeaders(headers);
  if (body == null) { res.writeHead(status, h); res.end(); return; }
  if (Buffer.isBuffer(body) || body instanceof Uint8Array) {
    h['Content-Type'] = h['Content-Type'] || 'application/octet-stream';
    h['Content-Length'] = String(body.byteLength);
    res.writeHead(status, h);
    res.end(Buffer.from(body.buffer, body.byteOffset, body.byteLength));
    return;
  }
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  h['Content-Type'] = h['Content-Type'] || 'application/json; charset=utf-8';
  h['Content-Length'] = String(Buffer.byteLength(text));
  res.writeHead(status, h);
  res.end(text);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.byteLength;
      if (size > limit) { reject(Object.assign(new Error('too-large'), { status: 413 })); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const raw = await readBody(req, MAX_JSON_BYTES);
  if (!raw.byteLength) return {};
  try {
    const obj = JSON.parse(raw.toString('utf8'));
    return obj && typeof obj === 'object' ? obj : {};
  } catch { throw Object.assign(new Error('bad-json'), { status: 400 }); }
}

function cleanStr(v, max) {
  const s = String(v == null ? '' : v);
  return s.length > max ? s.slice(0, max) : s;
}

function validId(v, re) { return typeof v === 'string' && re.test(v); }
const ROOM_RE = /^[A-Za-z0-9_-]{1,80}$/;
const SID_RE = /^[A-Za-z0-9_-]{1,96}$/;

function roomBytes(room) {
  let n = 0;
  for (const src of sources.values()) if (src.room === room) n += src.bytes || 0;
  return n;
}

function handleCreate(req, res, room) {
  return readJson(req).then((body) => {
    const sid = cleanStr(body.sid, 96);
    if (!validId(sid, SID_RE)) return send(res, 400, { ok: false, error: 'bad-sid' });
    const key = `${room}/${sid}`;
    let src = sources.get(key);
    if (!src) {
      if (sources.size >= MAX_SOURCES) purgeExpired();
      if (sources.size >= MAX_SOURCES) return send(res, 503, { ok: false, error: 'busy' });
      src = {
        room, sid, createdAt: now(), expiresAt: now() + TTL_MS,
        offset: Math.max(0, Math.floor(Number(body.offset) || 0)),
        size: Math.max(0, Math.floor(Number(body.size) || 0)),
        mime: cleanStr(body.mime, 100), name: cleanStr(body.name, 200),
        quality: cleanStr(body.quality, 60), qualityTier: cleanStr(body.qualityTier, 40), qualityDetail: cleanStr(body.qualityDetail, 120),
        chunkSize: Math.max(1024, Math.min(MAX_CHUNK_BYTES, Number(body.chunkSize) || 16384)),
        chunks: new Map(), chunksCount: 0, bytes: 0, complete: false,
      };
      sources.set(key, src);
    } else {
      touch(src);
    }
    return send(res, 200, { ok: true, sid, expiresAt: src.expiresAt });
  }).catch((err) => send(res, err.status || 500, { ok: false, error: cleanStr(err.message, 80) }));
}

function handlePut(req, res, src, idx) {
  if (!Number.isInteger(idx) || idx < 0 || idx > MAX_CHUNKS) return Promise.resolve(send(res, 400, { ok: false, error: 'bad-index' }));
  return readBody(req, MAX_CHUNK_BYTES).then((raw) => {
    if (raw.byteLength < 30 || raw.byteLength > MAX_CHUNK_BYTES) return send(res, 400, { ok: false, error: 'bad-chunk' });
    if (raw[0] !== 1) return send(res, 400, { ok: false, error: 'bad-envelope' });
    // 只校验密文信封长度与版本，不做解密；服务端永远看不到房间密钥与明文音频
    const prev = src.chunks.get(idx);
    const prevSize = prev ? prev.byteLength : 0;
    const nextTotal = totalBytes - prevSize + raw.byteLength;
    if (nextTotal > MAX_TOTAL_BYTES) return send(res, 503, { ok: false, error: 'full' });
    if (roomBytes(src.room) - prevSize + raw.byteLength > roomByteLimit()) return send(res, 507, { ok: false, error: 'room-full' });
    const copy = new Uint8Array(raw.byteLength);
    copy.set(raw);
    src.chunks.set(idx, copy);
    src.bytes = (src.bytes || 0) - prevSize + copy.byteLength;
    src.chunksCount = Math.max(src.chunksCount || 0, idx + 1);
    totalBytes = nextTotal;
    touch(src);
    return send(res, 200, { ok: true });
  }).catch((err) => send(res, err.status || 500, { ok: false, error: cleanStr(err.message, 80) }));
}

function handleComplete(req, res, src) {
  return readJson(req).then((body) => {
    const declared = Math.max(0, Math.floor(Number(body.chunks) || 0));
    src.chunksCount = Math.max(src.chunksCount || 0, declared, src.chunks.size);
    src.complete = true;
    touch(src);
    return send(res, 200, { ok: true, chunks: src.chunksCount });
  }).catch((err) => send(res, err.status || 400, { ok: false, error: cleanStr(err.message, 80) }));
}

const server = http.createServer((req, res) => {
  if (!req || !req.url) return send(res, 400, { ok: false, error: 'bad-request' });
  if (req.method === 'OPTIONS') return send(res, 204, null);
  purgeExpired();
  let u;
  try { u = new URL(req.url, 'http://relay.local'); } catch { return send(res, 400, { ok: false, error: 'bad-url' }); }
  if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/health')) {
    return send(res, 200, { ok: true, service: 'fairy-together-relay', version: 1, ttlSec: Math.round(TTL_MS / 1000), maxSources: MAX_SOURCES });
  }
  const m = /^\/v1\/tg\/([^/]+)\/sources(?:\/([^/]+)(?:\/(chunks|complete|head)(?:\/(\d+))?)?)?\/?$/.exec(u.pathname);
  if (!m) return send(res, 404, { ok: false, error: 'not-found' });
  let room;
  let sid;
  try { room = decodeURIComponent(m[1]); sid = m[2] ? decodeURIComponent(m[2]) : ''; } catch { return send(res, 400, { ok: false, error: 'bad-path' }); }
  if (!validId(room, ROOM_RE)) return send(res, 400, { ok: false, error: 'bad-room' });
  const action = m[3] || '';
  const idx = m[4] != null ? Number(m[4]) : -1;
  const method = String(req.method || 'GET').toUpperCase();
  if (!sid) {
    if (method === 'POST') return void handleCreate(req, res, room);
    return send(res, 405, { ok: false, error: 'method' });
  }
  if (!validId(sid, SID_RE)) return send(res, 400, { ok: false, error: 'bad-sid' });
  const key = `${room}/${sid}`;
  const src = sources.get(key);
  if (method === 'DELETE' && !action) {
    if (src) { totalBytes -= src.bytes || 0; sources.delete(key); }
    if (totalBytes < 0) totalBytes = 0;
    return send(res, 200, { ok: true });
  }
  if (!src) return send(res, 404, { ok: false, error: 'no-source' });
  touch(src);
  if (method === 'PUT' && action === 'chunks') return void handlePut(req, res, src, idx);
  if (method === 'POST' && action === 'complete') return void handleComplete(req, res, src);
  if (method === 'GET' && action === 'head') {
    return send(res, 200, {
      ok: true, complete: !!src.complete,
      chunks: src.complete ? Math.max(src.chunksCount || 0, src.chunks.size) : src.chunks.size,
      size: src.size || 0, offset: src.offset || 0, mime: src.mime || '',
      chunkSize: src.chunkSize || 16384, expiresAt: src.expiresAt,
    });
  }
  if (method === 'GET' && action === 'chunks') {
    if (!Number.isInteger(idx) || idx < 0) return send(res, 400, { ok: false, error: 'bad-index' });
    const chunk = src.chunks.get(idx);
    if (!chunk) return send(res, 404, { ok: false, error: 'no-chunk' });
    return send(res, 200, chunk, { 'Content-Type': 'application/octet-stream' });
  }
  return send(res, 405, { ok: false, error: 'method' });
});

server.requestTimeout = 30_000;
server.headersTimeout = 15_000;
server.keepAliveTimeout = 10_000;
server.listen(PORT, HOST, () => {
  // eslint-disable-next-line no-console
  console.log(`[fairy-together-relay] listening on http://${HOST}:${PORT} (ttl ${Math.round(TTL_MS / 1000)}s, max ${Math.round(MAX_TOTAL_BYTES / 1024 / 1024)}MB)`);
});
