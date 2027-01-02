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
const { createByteLru } = require('../renderer/js/lru-cache');
const { getSharedImgCore } = require('./img-native');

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

/* 列表小封面缩略图分桶：只有显式带 ?s= 参数的请求才走缩略图，默认返回原图保证原有用法像素级不变 */
const THUMB_SIZE_BUCKETS = [48, 64, 96, 112, 128, 160, 192, 240, 256, 320, 384, 512];
function normalizeThumbSize(raw) {
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n) || n < 16 || n >= 512) return 0;
  for (const b of THUMB_SIZE_BUCKETS) {
    if (n <= b) return b;
  }
  return 0;
}

let nativeImageLoader = null;
function setNativeImageLoaderForTest(fn) { nativeImageLoader = fn; }

function loadNativeImage() {
  if (nativeImageLoader) return nativeImageLoader();
  try { return require('electron').nativeImage; } catch { return null; }
}

function buildThumbItem(orig, targetPx) {
  if (!targetPx || !orig || !orig.buf || orig.buf.length < 64) return null;
  const ni = loadNativeImage();
  if (!ni || typeof ni.createFromBuffer !== 'function') return null;
  try {
    const img = ni.createFromBuffer(orig.buf);
    if (!img || (img.isEmpty && img.isEmpty())) return null;
    const sz = img.getSize();
    // 原图本身已小于目标尺寸时无需缩放，避免二次压缩损失画质
    if (!sz || !sz.width || !sz.height || Math.max(sz.width, sz.height) <= targetPx * 1.15) return null;
    const resized = img.resize({ width: targetPx, height: targetPx, quality: 'good' });
    const out = resized.toJPEG(86);
    if (!out || !out.length) return null;
    return { buf: out, type: 'image/jpeg' };
  } catch { return null; }
}

/* v5.82：下一首预缓冲 —— 先把开头 1.5MB 读进内存并保持上游连接，真正切歌时 /s/:token 直接从缓冲续传 */
const PREBUFFER_BYTES = 1536 * 1024;
const PREBUFFER_TTL_MS = 4 * 60 * 1000;

function waitDrainOrClose(res) {
  return new Promise((resolve) => {
    const done = () => {
      res.removeListener('drain', done);
      res.removeListener('close', done);
      res.removeListener('error', done);
      resolve();
    };
    res.once('drain', done);
    res.once('close', done);
    res.once('error', done);
  });
}

class StreamServer {
  constructor() {
    this.port = 0;
    this.streams = new Map(); // token -> { url, headers }
    this.files = new Map(); // token -> filePath
    this.fileTokens = new Map(); // filePath -> token
    // v6.3：图片内存缓存改为字节 + 条数双上限 LRU（.get 自动刷新热度，超限自动驱逐最老项）
    this.imageCache = createByteLru({ maxEntries: 160, maxBytes: 96 * 1024 * 1024, sizeOf: (v) => (v && v.buf ? v.buf.length : 0) });
    // v6.10.13：最近成功过的原图备份（不受后台 trim 影响），网络瞬时抖动时以 stale-if-error 方式兜底，避免整页封面空白
    this.imageStale = createByteLru({ maxEntries: 64, maxBytes: 40 * 1024 * 1024, sizeOf: (v) => (v && v.buf ? v.buf.length : 0) });
    this.thumbCache = createByteLru({ maxEntries: 480, maxBytes: 32 * 1024 * 1024, sizeOf: (v) => (v && v.buf ? v.buf.length : 0) });
    this.imageInflight = new Map(); // key -> Promise
    this.thumbDiskDir = '';
    this.thumbDiskWrites = 0;
    this.thumbDiskCleaning = null;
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
      this.dropPrefetch(first);
      this.streams.delete(first);
    }
    this.streams.set(token, { url, headers: headers || {}, pre: null });
    return `${this.base}/s/${token}`;
  }

  /* ------------------------------------------------------------------ v5.82：预缓冲 */

  /** 开始为某个已注册的远程流 / 流地址做开头预缓冲（幂等；token 已失效时静默忽略） */
  prefetch(urlOrToken, opts = {}) {
    let token = String(urlOrToken || '');
    const m = /\/s\/([a-f0-9]+)/.exec(token);
    if (m) token = m[1];
    const item = this.streams.get(token);
    if (!item || item.pre) return false;
    const limit = Math.max(256 * 1024, Math.min(Number(opts.bytes) || PREBUFFER_BYTES, 8 * 1024 * 1024));
    const pre = {
      status: 0, contentType: '', total: 0, chunks: [], bytes: 0,
      done: false, error: null, reading: null, reader: null, abort: null,
      consumed: false, timer: null, limit, ready: null, resolveReady: null,
    };
    pre.ready = new Promise((resolve) => { pre.resolveReady = resolve; });
    item.pre = pre;
    (async () => {
      try {
        const ac = new AbortController();
        pre.abort = ac;
        const headers = { 'User-Agent': DEFAULT_UA, 'Accept-Encoding': 'identity', Range: 'bytes=0-', ...item.headers };
        const upstream = await fetch(item.url, { headers, signal: ac.signal });
        if (!upstream.ok || !upstream.body) throw new Error('prefetch http ' + upstream.status);
        pre.status = upstream.status;
        pre.contentType = upstream.headers.get('content-type') || 'application/octet-stream';
        const cr = upstream.headers.get('content-range');
        const cl = Number(upstream.headers.get('content-length') || 0) || 0;
        if (cr) {
          const mm = /\/(\d+)\s*$/.exec(cr);
          if (mm) pre.total = Number(mm[1]) || 0;
        }
        if (!pre.total && upstream.status === 200) pre.total = cl;
        pre.reader = upstream.body.getReader();
        pre.timer = setTimeout(() => this.dropPrefetch(token), PREBUFFER_TTL_MS);
        if (pre.timer && typeof pre.timer.unref === 'function') pre.timer.unref();
        try { pre.resolveReady(true); } catch { /* ignore */ }
        while (!pre.consumed && !pre.done && pre.bytes < limit) {
          const ok = await this.pumpPrefetch(pre);
          if (!ok) break;
        }
      } catch (e) {
        pre.error = e;
        pre.done = true;
        try { pre.resolveReady(false); } catch { /* ignore */ }
      }
    })();
    return true;
  }

  /** 单飞读取一块上游数据追加到预缓冲队列（后台填充与真实播放请求可安全共用） */
  pumpPrefetch(pre) {
    if (pre.done || pre.error) return Promise.resolve(false);
    if (pre.reading) return pre.reading;
    pre.reading = (async () => {
      try {
        const { value, done } = await pre.reader.read();
        if (done) { pre.done = true; return false; }
        if (value && value.length) {
          const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
          pre.chunks.push(buf);
          pre.bytes += buf.length;
        }
        return true;
      } catch (e) {
        pre.error = e;
        pre.done = true;
        return false;
      } finally {
        pre.reading = null;
      }
    })();
    return pre.reading;
  }

  /** 丢弃某个流的预缓冲：断开上游连接、释放已缓冲数据（token 被淘汰 / 超时 / 播放结束） */
  dropPrefetch(urlOrToken) {
    let token = String(urlOrToken || '');
    const m = /\/s\/([a-f0-9]+)/.exec(token);
    if (m) token = m[1];
    const item = this.streams.get(token);
    const pre = item && item.pre;
    if (!pre) return;
    // v6.9.93：已被真实播放消费的预缓冲属于当前播放连接，严禁因 4 分钟 TTL 或淘汰清理把它掐断（B站长音频中途卡顿/断流根因）
    if (pre.consumed || pre.serving) {
      try { clearTimeout(pre.timer); } catch { /* ignore */ }
      pre.timer = null;
      item.pre = null;
      return;
    }
    item.pre = null;
    try { clearTimeout(pre.timer); } catch { /* ignore */ }
    try { if (pre.abort) pre.abort(); } catch { /* ignore */ }
    try { if (pre.reader) pre.reader.cancel().catch(() => {}); } catch { /* ignore */ }
    try { pre.resolveReady(false); } catch { /* ignore */ }
    pre.done = true;
    pre.chunks = [];
    pre.bytes = 0;
  }

  /** 等待预缓冲拿到响应头（最多等 4 秒；失败 / 超时返回 false，由调用方回落到常规直连代理） */
  async waitPrefetchReady(pre) {
    if (!pre || !pre.ready) return false;
    const timeout = new Promise((resolve) => {
      const t = setTimeout(() => resolve(false), 4000);
      if (t && typeof t.unref === 'function') t.unref();
    });
    try {
      const ok = await Promise.race([pre.ready, timeout]);
      return !!ok && !pre.error;
    } catch { return false; }
  }

  /** 把预缓冲好的开头数据 + 上游连接剩余部分连续写给播放器 */
  async servePrefetched(item, pre, req, res) {
    const rangeHeader = req.headers.range ? String(req.headers.range).trim() : '';
    const wantRange = !!rangeHeader;
    const total = pre.total || 0;
    const out = {
      'Content-Type': pre.contentType || 'application/octet-stream',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    };
    let status = 200;
    if (wantRange && total > 0) {
      status = 206;
      out['Content-Range'] = `bytes 0-${total - 1}/${total}`;
      out['Content-Length'] = String(total);
    } else if (total > 0) {
      out['Content-Length'] = String(total);
    }
    res.writeHead(status, out);
    pre.consumed = true; // 通知后台填充循环停止继续预读，后面的数据由本次播放请求直接消费
    pre.serving = true;
    if (pre.timer) { clearTimeout(pre.timer); pre.timer = null; }
    if (item.pre !== pre) item.pre = pre;
    let cursor = 0;
    let sentBytes = 0;
    let closed = false;
    let resumes = 0;
    const onClose = () => { if (!res.writableEnded) closed = true; };
    res.on('close', onClose);
    try {
      while (!closed) {
        while (cursor < pre.chunks.length && !closed) {
          const chunk = pre.chunks[cursor++];
          sentBytes += chunk.length;
          if (!res.write(chunk)) await waitDrainOrClose(res);
        }
        // 已缓冲数据全部写出后即可释放引用，避免长音频把整首缓冲留在内存里
        if (cursor > 48) {
          pre.chunks.splice(0, cursor);
          cursor = 0;
        }
        if (closed) break;
        if (pre.done) {
          // v6.9.93：上游 CDN 中途连接异常断开时，按已发送字节数 Range 续传剩余内容（最多 2 次），避免 <audio> 直接 EOF 卡住
          if (pre.error && resumes < 2 && (!total || sentBytes < total)) {
            resumes += 1;
            pre.error = null;
            pre.done = false;
            try {
              const upRes = await fetch(item.url, { headers: { ...(item.headers || {}), Range: `bytes=${sentBytes}-` } });
              if (!upRes.ok || !upRes.body) throw new Error('resume http ' + upRes.status);
              pre.reader = upRes.body.getReader();
              continue;
            } catch {
              pre.done = true;
            }
          }
          break;
        }
        await this.pumpPrefetch(pre);
      }
      if (!closed) res.end();
    } catch {
      try { res.destroy(); } catch { /* ignore */ }
    } finally {
      res.removeListener('close', onClose);
      pre.serving = false;
      if (item.pre === pre) item.pre = null;
      try { clearTimeout(pre.timer); } catch { /* ignore */ }
      if (closed) {
        try { if (pre.abort) pre.abort(); } catch { /* ignore */ }
        try { if (pre.reader) pre.reader.cancel().catch(() => {}); } catch { /* ignore */ }
      }
      pre.chunks = [];
    }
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

  /** v7：把本机 /f/:token 播放地址还原为本地文件路径，供原生音频引擎直接解码 */
  resolveFileUrl(url) {
    const m = /\/f\/([a-f0-9]+)/.exec(String(url || ''));
    if (!m) return '';
    return this.files.get(m[1]) || '';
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
    if (u.pathname.startsWith('/cover/')) return this.handleCover(decodeURIComponent(u.pathname.slice(7)), res, u);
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
    // v5.82：如果这个流已经预缓冲过且播放器从第 0 字节开始请求，直接吃预缓冲数据（秒开切歌）
    // 一起听音源直传 / 多路并发请求：预缓冲队列只能被首个消费者独占，后续并发请求必须直连上游独立拉流，
    // 否则多个请求共享 pre.chunks 会互相 splice 导致后到的请求被截断（音源缓存 93% 后重试的根因）
    const rangeRaw = req.headers.range ? String(req.headers.range).trim() : '';
    const wholeFromZero = !rangeRaw || /^bytes=0-$/.test(rangeRaw);
    if (item.pre && wholeFromZero && req.method !== 'HEAD' && !item.pre.consumed && !item.pre.serving) {
      const pre = item.pre;
      const ready = await this.waitPrefetchReady(pre);
      if (ready && item.pre === pre) {
        await this.servePrefetched(item, pre, req, res);
        return;
      }
      if (pre.error && item.pre === pre) this.dropPrefetch(token);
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
    const hit = this.imageCache.get(key);
    if (hit) return hit; // LRU .get 命中即刷新热度
    if (this.imageInflight.has(key)) return this.imageInflight.get(key);
    const task = (async () => {
      let lastErr = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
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
          this.imageCache.set(key, item); // LRU 按条数 + 96MB 字节预算自动驱逐最老项
          try { this.imageStale.set(key, item); } catch { /* ignore */ }
          return item;
        } catch (e) {
          lastErr = e;
          if (attempt === 0) await new Promise((r) => setTimeout(r, 240));
        }
      }
      const stale = this.imageStale && this.imageStale.get(key);
      if (stale) return stale;
      throw lastErr || new Error('image failed');
    })();
    this.imageInflight.set(key, task);
    try {
      return await task;
    } finally {
      this.imageInflight.delete(key);
    }
  }

  setThumbDiskDir(dir) { this.thumbDiskDir = dir || ''; }

  thumbDiskPath(tKey) {
    return path.join(this.thumbDiskDir, crypto.createHash('sha256').update(tKey).digest('hex') + '.jpg');
  }

  async readThumbDisk(tKey) {
    if (!this.thumbDiskDir) return null;
    try {
      const fp = this.thumbDiskPath(tKey);
      const buf = await fsp.readFile(fp);
      if (!buf || buf.length < 64 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
      const now = new Date();
      fsp.utimes(fp, now, now).catch(() => {});
      return { buf, type: 'image/jpeg' };
    } catch { return null; }
  }

  writeThumbDisk(tKey, thumb) {
    if (!this.thumbDiskDir || !thumb || thumb.type !== 'image/jpeg' || !thumb.buf) return;
    const fp = this.thumbDiskPath(tKey);
    const tmp = `${fp}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fsp.mkdir(this.thumbDiskDir, { recursive: true })
      .then(() => fsp.writeFile(tmp, thumb.buf))
      .then(() => fsp.rename(tmp, fp))
      .catch(() => { fsp.unlink(tmp).catch(() => {}); });
    if (++this.thumbDiskWrites % 40 === 0) this.pruneThumbDisk().catch(() => {});
  }

  async pruneThumbDisk(maxBytes = 48 * 1024 * 1024, maxFiles = 1600) {
    if (!this.thumbDiskDir || this.thumbDiskCleaning) return this.thumbDiskCleaning;
    this.thumbDiskCleaning = (async () => {
      try {
        const names = await fsp.readdir(this.thumbDiskDir);
        const list = [];
        let total = 0;
        for (const n of names) {
          if (!n.endsWith('.jpg')) continue;
          try {
            const st = await fsp.stat(path.join(this.thumbDiskDir, n));
            list.push({ n, size: st.size, mtime: st.mtimeMs });
            total += st.size;
          } catch { /* ignore */ }
        }
        if (total <= maxBytes && list.length <= maxFiles) return;
        list.sort((a, b) => a.mtime - b.mtime);
        const targetBytes = maxBytes * 0.82;
        const targetCount = Math.floor(maxFiles * 0.85);
        let count = list.length;
        for (const it of list) {
          if (total <= targetBytes && count <= targetCount) break;
          try { await fsp.unlink(path.join(this.thumbDiskDir, it.n)); total -= it.size; count--; } catch { /* ignore */ }
        }
      } finally {
        this.thumbDiskCleaning = null;
      }
    })();
    return this.thumbDiskCleaning;
  }

  /* Rust 进程内完成解码与高质量缩放（不占 Electron 主线程），任何失败原样回退 nativeImage 同步链 */
  async buildThumbAsync(orig, targetPx) {
    if (!targetPx || !orig || !orig.buf) return null;
    try {
      const rustOut = await getSharedImgCore().resizeJpeg(orig.buf, targetPx);
      if (rustOut && rustOut.length > 64) return { buf: rustOut, type: 'image/jpeg' };
    } catch { /* fall through to nativeImage */ }
    return buildThumbItem(orig, targetPx);
  }

  /* 按尺寸桶取缩略图：先查缩略图内存/磁盘缓存（命中不再加载原图进内存），再回退原图缓存与缩放 */
  async fetchScaledImage(key, url, referer, bucket) {
    if (!bucket) return this.fetchImage(key, url, referer);
    const tKey = `${key}|s${bucket}`;
    const tHit = this.thumbCache.get(tKey);
    if (tHit) return tHit;
    const dHit = await this.readThumbDisk(tKey);
    if (dHit) {
      this.thumbCache.set(tKey, dHit);
      return dHit;
    }
    const orig = await this.fetchImage(key, url, referer);
    const thumb = await this.buildThumbAsync(orig, bucket);
    if (!thumb) return orig;
    this.thumbCache.set(tKey, thumb);
    this.writeThumbDisk(tKey, thumb);
    return thumb;
  }

  /* 后台低内存 / 内存压力时主动收缩图片缓存，仅释放字节缓冲，不改 URL 映射 */
  trimImageCaches(aggressive = false) {
    this.imageCache.trim(aggressive ? 16 * 1024 * 1024 : 48 * 1024 * 1024, aggressive ? 40 : 96);
    this.thumbCache.trim(aggressive ? 4 * 1024 * 1024 : 12 * 1024 * 1024, aggressive ? 80 : 200);
  }

  async handleImage(u, res) {
    const url = u.searchParams.get('u') || '';
    const referer = u.searchParams.get('r') || '';
    if (!/^https?:\/\//.test(url)) {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      return res.end('bad url');
    }
    try {
      const bucket = normalizeThumbSize(u.searchParams.get('s'));
      const item = await this.fetchScaledImage(`${url}|${referer}`, url, referer, bucket);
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

  async handleCover(name, res, u) {
    if (!this.coverDir || name.includes('..') || name.includes('/') || name.includes('\\')) {
      res.writeHead(404);
      return res.end();
    }
    try {
      const bucket = u ? normalizeThumbSize(u.searchParams.get('s')) : 0;
      const tKey = `cover:${name}|s${bucket}`;
      let item = bucket ? this.thumbCache.get(tKey) : null;
      if (!item && bucket) {
        const dHit = await this.readThumbDisk(tKey);
        if (dHit) { this.thumbCache.set(tKey, dHit); item = dHit; }
      }
      if (!item) {
        const buf = await fsp.readFile(path.join(this.coverDir, name));
        const orig = { buf, type: guessImageType(buf) };
        item = (bucket && (await this.buildThumbAsync(orig, bucket))) || orig;
        if (bucket && item !== orig) {
          this.thumbCache.set(tKey, item);
          this.writeThumbDisk(tKey, item);
        }
      }
      res.writeHead(200, {
        'Content-Type': item.type,
        'Content-Length': item.buf.length,
        'Cache-Control': 'public, max-age=2592000',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(item.buf);
    } catch {
      res.writeHead(404);
      res.end();
    }
  }
}

module.exports = { StreamServer, normalizeThumbSize, buildThumbItem, setNativeImageLoaderForTest };