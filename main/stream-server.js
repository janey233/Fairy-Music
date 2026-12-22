'use strict';

/**
 * 本地媒体代理服务（仅监听 127.0.0.1 随机端口）
 *  - /s/:token   代理远程音频流（支持 Range，附带平台所需的 Referer / Cookie 等请求头）
 *  - /f/:token   输出本地音频文件（支持 Range，用于已下载歌曲播放）
 *  - /img?u=&r=  图片代理（统一带 Referer/UA，避免防盗链并支持封面缓存）
 *  - /cover/:name 输出已下载歌曲的本地封面缓存
 */

const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { DEFAULT_UA } = require('./providers/http');

const AUDIO_MIME = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.opus': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.aiff': 'audio/aiff',
  '.aif': 'audio/aiff',
  '.ape': 'audio/x-ape',
  '.wv': 'audio/x-wavpack',
  '.dsf': 'audio/x-dsf',
  '.dff': 'audio/x-dff',
  '.mka': 'audio/x-matroska',
  '.mp4': 'video/mp4',
};

function guessImageType(buf) {
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf[0] === 0x89 && buf[1] === 0x50) return 'image/png';
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (buf.length > 3 && buf.toString('ascii', 0, 3) === 'GIF') return 'image/gif';
  return 'image/jpeg';
}

class StreamServer {
  constructor() {
    this.port = 0;
    this.streams = new Map(); // token -> { url, headers }
    this.files = new Map(); // token -> filePath
    this.fileTokens = new Map(); // filePath -> token
    this.imageCache = new Map(); // key -> { buf, type }
    this.imageInflight = new Map(); // key -> Promise
    this.coverDir = '';
    this.audioDir = '';
    // v5.36：渲染层目录（热补丁覆盖层优先，安装包自带 renderer 兜底）
    this.rendererOverlayDir = '';
    this.rendererBundledDir = '';
    this.server = http.createServer((req, res) => {
      this.handle(req, res).catch(() => {
        try {
          if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' });
          res.end('stream error');
        } catch { /* ignore */ }
      });
    });
  }

  setDirs({ coverDir, audioDir }) {
    this.coverDir = coverDir;
    this.audioDir = audioDir;
  }

  setRenderer({ overlayDir, bundledDir }) {
    this.rendererOverlayDir = overlayDir || '';
    this.rendererBundledDir = bundledDir || '';
  }

  start() {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => {
        this.port = this.server.address().port;
        resolve(this.port);
      });
    });
  }

  get base() {
    return `http://127.0.0.1:${this.port}`;
  }

  /** 注册远程音频流，返回给 <audio> 使用的本地地址 */
  registerStream({ url, headers }) {
    const token = crypto.randomBytes(12).toString('hex');
    // v5.73：限制代理表体积，避免长时间播放 MV / 切歌后已失效的签名地址常驻内存
    if (this.streams.size >= 500) {
      const first = this.streams.keys().next().value;
      this.streams.delete(first);
    }
    this.streams.set(token, { url, headers: headers || {} });
    return `${this.base}/s/${token}`;
  }

  /** 注册本地音频文件，返回给 <audio> 使用的本地地址 */
  registerFile(filePath) {
    let token = this.fileTokens.get(filePath);
    if (!token) {
      token = crypto.randomBytes(12).toString('hex');
      this.fileTokens.set(filePath, token);
      this.files.set(token, filePath);
    }
    return `${this.base}/f/${token}`;
  }

  async handle(req, res) {
    const u = new URL(req.url, this.base);
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': '*',
        'Access-Control-Allow-Methods': 'GET,HEAD,OPTIONS',
      });
      return res.end();
    }
    if (u.pathname.startsWith('/s/')) return this.handleStream(u.pathname.slice(3), req, res);
    if (u.pathname.startsWith('/f/')) return this.handleFile(u.pathname.slice(3), req, res);
    if (u.pathname === '/img') return this.handleImage(u, res);
    if (u.pathname.startsWith('/cover/')) return this.handleCover(decodeURIComponent(u.pathname.slice(7)), res);
    if (u.pathname === '/app' || u.pathname.startsWith('/app/')) return this.handleApp(u, req, res);
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
  }

  /* v5.36：渲染层静态文件（/app/index.html → 覆盖层优先，回落到安装包 renderer） */
  async handleApp(u, req, res) {
    if (!this.rendererBundledDir) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('renderer not configured');
    }
    let rel = decodeURIComponent(u.pathname.slice(5) || '/');
    if (rel === '/' || rel === '') rel = '/index.html';
    const roots = [this.rendererOverlayDir, this.rendererBundledDir].filter(Boolean);
    const segs = rel.split('/').filter((s) => s && s !== '.');
    if (segs.some((s) => s === '..' || s.includes('\\') || s.includes('\0'))) {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      return res.end('bad path');
    }
    const MIME = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
      '.mjs': 'text/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.webp': 'image/webp',
      '.gif': 'image/gif',
      '.svg': 'image/svg+xml',
      '.ico': 'image/x-icon',
      '.woff2': 'font/woff2',
      '.woff': 'font/woff',
      '.ttf': 'font/ttf',
      '.mp3': 'audio/mpeg',
      '.wav': 'audio/wav',
      '.ogg': 'audio/ogg',
    };
    for (const root of roots) {
      const file = path.join(root, ...segs);
      const resolved = path.resolve(file);
      if (!resolved.startsWith(path.resolve(root) + path.sep) && resolved !== path.resolve(root)) continue;
      let stat;
      try {
        stat = await fsp.stat(resolved);
      } catch { continue; }
      if (!stat.isFile()) continue;
      const type = MIME[path.extname(resolved).toLowerCase()] || 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': type,
        'Content-Length': stat.size,
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(resolved).on('error', () => { try { res.destroy(); } catch { /* ignore */ } }).pipe(res);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
  }

  async handleStream(token, req, res) {
    const item = this.streams.get(token);
    if (!item) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('expired');
    }
    const ac = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) ac.abort();
    });
    try {
      const headers = { 'User-Agent': DEFAULT_UA, 'Accept-Encoding': 'identity', ...item.headers };
      if (req.headers.range) headers.Range = req.headers.range;
      const upstream = await fetch(item.url, { headers, signal: ac.signal });
      if (!upstream.ok || !upstream.body) {
        if (!res.headersSent) {
          res.writeHead(upstream.status === 416 ? 416 : 502, { 'Content-Type': 'text/plain' });
        }
        return res.end('upstream error');
      }
      const out = {
        'Content-Type': upstream.headers.get('content-type') || 'application/octet-stream',
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      };
      const len = upstream.headers.get('content-length');
      const range = upstream.headers.get('content-range');
      if (len) out['Content-Length'] = len;
      if (range) out['Content-Range'] = range;
      res.writeHead(upstream.status, out);
      if (req.method === 'HEAD') {
        try { await upstream.body.cancel(); } catch { /* ignore */ }
        return res.end();
      }
      const nodeStream = Readable.fromWeb(upstream.body);
      nodeStream.on('error', () => { try { res.destroy(); } catch { /* ignore */ } });
      nodeStream.pipe(res);
      res.on('close', () => { try { nodeStream.destroy(); } catch { /* ignore */ } });
    } catch {
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' });
      try { res.end('stream error'); } catch { /* ignore */ }
    }
  }

  async handleFile(token, req, res) {
    const filePath = this.files.get(token);
    if (!filePath) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('not found');
    }
    let stat;
    try {
      stat = await fsp.stat(filePath);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('missing');
    }
    const type = AUDIO_MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
    const size = stat.size;
    const range = req.headers.range;
    const common = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*' };
    const pipeFile = (opts) => {
      const rs = fs.createReadStream(filePath, opts);
      rs.on('error', () => { try { res.destroy(); } catch { /* ignore */ } });
      // 拖动进度条/切歌会提前关闭连接：及时销毁读流，避免大文件继续空读到结束占用 fd 与磁盘
      res.on('close', () => { try { rs.destroy(); } catch { /* ignore */ } });
      rs.pipe(res);
    };
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range) || [];
      let start = m[1] ? parseInt(m[1], 10) : 0;
      let end = m[2] ? parseInt(m[2], 10) : size - 1;
      if (Number.isNaN(start) || start < 0) start = 0;
      if (Number.isNaN(end) || end >= size) end = size - 1;
      if (start >= size || start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${size}` });
        return res.end();
      }
      res.writeHead(206, { ...common, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${size}` });
      if (req.method === 'HEAD') return res.end();
      pipeFile({ start, end });
    } else {
      res.writeHead(200, { ...common, 'Content-Length': size });
      if (req.method === 'HEAD') return res.end();
      pipeFile({});
    }
  }

  async fetchImage(key, url, referer) {
    if (this.imageCache.has(key)) return this.imageCache.get(key);
    if (this.imageInflight.has(key)) return this.imageInflight.get(key);
    const task = (async () => {
      const r = await fetch(url, {
        headers: { 'User-Agent': DEFAULT_UA, Accept: 'image/*,*/*;q=0.8', ...(referer ? { Referer: referer } : {}) },
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) throw new Error(`image http ${r.status}`);
      const declared = Number(r.headers.get('content-length') || 0);
      if (declared > 20 * 1024 * 1024) throw new Error('image too large');
      const buf = Buffer.from(await r.arrayBuffer());
      if (!buf.length) throw new Error('empty image');
      if (buf.length > 20 * 1024 * 1024) throw new Error('image too large');
      const item = { buf, type: guessImageType(buf) };
      this.imageCache.set(key, item);
      if (this.imageCache.size > 600) {
        const first = this.imageCache.keys().next().value;
        this.imageCache.delete(first);
      }
      return item;
    })();
    this.imageInflight.set(key, task);
    try {
      return await task;
    } finally {
      this.imageInflight.delete(key);
    }
  }

  async handleImage(u, res) {
    const url = u.searchParams.get('u') || '';
    const referer = u.searchParams.get('r') || '';
    if (!/^https?:\/\//.test(url)) {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      return res.end('bad url');
    }
    try {
      const item = await this.fetchImage(`${url}|${referer}`, url, referer);
      res.writeHead(200, {
        'Content-Type': item.type,
        'Content-Length': item.buf.length,
        'Cache-Control': 'public, max-age=86400',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(item.buf);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('image error');
    }
  }

  async handleCover(name, res) {
    if (!this.coverDir || name.includes('..') || name.includes('/') || name.includes('\\')) {
      res.writeHead(404);
      return res.end();
    }
    try {
      const buf = await fsp.readFile(path.join(this.coverDir, name));
      res.writeHead(200, {
        'Content-Type': guessImageType(buf),
        'Content-Length': buf.length,
        'Cache-Control': 'public, max-age=2592000',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(buf);
    } catch {
      res.writeHead(404);
      res.end();
    }
  }
}

module.exports = { StreamServer };