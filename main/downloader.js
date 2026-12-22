'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { DEFAULT_UA } = require('./providers/http');

const REFERERS = {
  netease: 'https://music.163.com/',
  qq: 'https://y.qq.com/',
  kugou: 'https://www.kugou.com/',
  bilibili: 'https://www.bilibili.com/',
};

function sanitizeName(name) {
  return (
    String(name || '未知')
      .replace(/[\\/:*?"<>|\r\n\t]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120) || '未知'
  );
}

/**
 * 下载管理器：队列（最多 2 个并发）、断点续传、进度事件、完成后写入已下载曲库并缓存封面
 */
class DownloadManager {
  constructor({ store, resolveStream, coversDir, onChange }) {
    this.store = store;
    this.resolveStream = resolveStream;
    this.coversDir = coversDir;
    this.onChange = onChange || (() => {});
    this.tasks = store.get('downloads') || [];
    // 已完成但本地文件已被外部删除的记录自动清理，避免之后重复下载被“已完成”记录挡住
    const beforeClean = this.tasks.length;
    this.tasks = this.tasks.filter((t) => !(t && t.status === 'done' && (!t.filePath || !fs.existsSync(t.filePath))));
    this.runtime = new Map(); // id -> { controller, cancel, pause, removed }
    this.streamCache = new Map(); // id -> { url, ext, headers, quality }
    this.activeCount = 0;
    this.maxActive = 2;
    this.timer = null;
    // 上次退出时未完成的任务：已有进度的转为“已暂停”，可手动继续
    for (const t of this.tasks) {
      if (t.status === 'downloading' || t.status === 'queued') {
        t.status = t.received > 0 ? 'paused' : 'queued';
        t.speed = 0;
      }
    }
    if (this.tasks.length !== beforeClean) this.persist();
  }

  get dir() {
    return this.store.get('settings').downloadDir;
  }

  publicTask(t) {
    const out = {};
    for (const k of Object.keys(t)) {
      if (!k.startsWith('_')) out[k] = t[k];
    }
    return out;
  }

  list() {
    return this.tasks.map((t) => this.publicTask(t));
  }

  persist() {
    this.store.set('downloads', this.list());
  }

  emit() {
    this.onChange(this.list());
  }

  add(song, opts = {}) {
    let existing = this.tasks.find(
      (t) => t.song.uid === song.uid && ['done', 'downloading', 'queued', 'paused'].includes(t.status)
    );
    if (existing && existing.status === 'done' && (!existing.filePath || !fs.existsSync(existing.filePath))) {
      this.tasks = this.tasks.filter((t) => t !== existing);
      existing = null;
    }
    if (existing) {
      if (existing.status === 'paused') this.resume(existing.id);
      return { ok: true, task: this.publicTask(existing), existed: true };
    }
    const requestedTier = String((opts && opts.quality) || '').trim();
    const requestedFormat = String((opts && opts.format) || '').trim().toLowerCase();
    const task = {
      id: crypto.randomBytes(6).toString('hex'),
      song,
      status: 'queued',
      received: 0,
      total: 0,
      speed: 0,
      filePath: '',
      ext: '',
      error: '',
      quality: '',
      qualityTier: '',
      qualityDetail: '',
      requestedTier,
      requestedFormat,
      formatNote: '',
      createdAt: Date.now(),
    };
    this.tasks.unshift(task);
    this.persist();
    this.emit();
    this.kick();
    return { ok: true, task: this.publicTask(task), existed: false };
  }

  kick() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.pump();
    }, 30);
  }

  pump() {
    while (this.activeCount < this.maxActive) {
      // tasks 头部是最新任务，从尾部找最早的 queued 任务（FIFO）
      const next = [...this.tasks].reverse().find((t) => t.status === 'queued');
      if (!next) break;
      this.start(next);
    }
  }

  async start(task) {
    this.activeCount++;
    const rt = { controller: new AbortController(), cancel: false, pause: false, removed: false };
    this.runtime.set(task.id, rt);
    task.status = 'downloading';
    task.error = '';
    task.speed = 0;
    this.emit();
    try {
      const dir = this.dir;
      await fsp.mkdir(dir, { recursive: true });
      let stream = this.streamCache.get(task.id);
      if (!stream) {
        // v5.32：把下载弹窗里选择的音质档位与格式传给地址解析（主进程会校验两者是否匹配）
        stream = await this.resolveStream(task.song, { quality: task.requestedTier || '', format: task.requestedFormat || '' });
        if (!stream || !stream.url) throw new Error('无法获取下载地址');
        task.quality = stream.quality || '';
        task.qualityTier = stream.qualityTier || '';
        task.qualityDetail = stream.qualityDetail || stream.quality || '';
        const gotExt = String(stream.ext || 'mp3').toLowerCase();
        if (task.requestedFormat && gotExt !== task.requestedFormat) {
          task.formatNote = `所选格式 ${task.requestedFormat.toUpperCase()} 不可用，已按平台实际格式 ${gotExt.toUpperCase()} 保存`;
        }
        this.streamCache.set(task.id, stream);
      }
      if (rt.cancel) throw new Error('已取消');
      if (rt.pause) throw new Error('已暂停');
      const ext = (stream.ext || 'mp3').toLowerCase();
      task.ext = ext;
      if (!task.filePath) {
        const base = sanitizeName(`${task.song.artist || '未知歌手'} - ${task.song.title || '未知歌曲'}`);
        let fp = path.join(dir, `${base}.${ext}`);
        let i = 2;
        while (fs.existsSync(fp)) {
          fp = path.join(dir, `${base} (${i}).${ext}`);
          i++;
        }
        task.filePath = fp;
      }
      const baseHeaders = { 'User-Agent': DEFAULT_UA, 'Accept-Encoding': 'identity', ...(stream.headers || {}) };
      let resumeAt = Number(task.received) || 0;
      let res = null;
      // 本地已下载长度与服务端文件不一致时，部分 CDN 会返回 416；自动丢弃旧进度从头下载一次
      for (let attempt = 0; attempt < 2; attempt++) {
        const headers = resumeAt > 0 ? { ...baseHeaders, Range: `bytes=${resumeAt}-` } : baseHeaders;
        res = await fetch(stream.url, { headers, signal: rt.controller.signal });
        if (res.status === 416 && resumeAt > 0 && attempt === 0) {
          try { if (res.body) await res.body.cancel(); } catch { /* ignore */ }
          resumeAt = 0;
          task.received = 0;
          continue;
        }
        break;
      }
      if (!res || !res.ok || !res.body) {
        throw new Error(res && (res.status === 403 || res.status === 404 || res.status === 416) ? '资源地址已失效，请重试' : `下载失败（HTTP ${res ? res.status : '无响应'}）`);
      }
      let received = resumeAt;
      if (res.status === 200 && resumeAt > 0) {
        received = 0;
        task.received = 0;
      }
      const cl = Number(res.headers.get('content-length') || 0);
      task.total = res.status === 206 ? received + cl : cl;
      const ws = fs.createWriteStream(task.filePath, { flags: received > 0 ? 'a' : 'w' });
      let wsError = null;
      ws.on('error', (e) => { wsError = e; });
      const waitDrain = () => new Promise((resolve, reject) => {
        const cleanup = () => { ws.removeListener('drain', onDrain); ws.removeListener('error', onErr); };
        const onDrain = () => { cleanup(); resolve(); };
        const onErr = (e) => { cleanup(); reject(e); };
        ws.once('drain', onDrain);
        ws.once('error', onErr);
      });
      let lastTick = Date.now();
      let lastBytes = received;
      let lastEmit = 0;
      try {
        for await (const chunk of res.body) {
          if (rt.cancel || rt.pause) throw new Error('aborted');
          if (wsError) throw wsError;
          if (!ws.write(chunk)) await waitDrain();
          received += chunk.length;
          task.received = received;
          const now = Date.now();
          if (now - lastTick >= 500) {
            task.speed = Math.round(((received - lastBytes) * 1000) / (now - lastTick));
            lastTick = now;
            lastBytes = received;
          }
          if (now - lastEmit >= 200) {
            lastEmit = now;
            this.emit();
          }
        }
        if (rt.cancel || rt.pause) throw new Error('aborted');
        if (wsError) throw wsError;
        await new Promise((resolve, reject) => {
          const cleanup = () => { ws.removeListener('finish', onFinish); ws.removeListener('error', onErr); };
          const onFinish = () => { cleanup(); resolve(); };
          const onErr = (e) => { cleanup(); reject(e); };
          ws.once('finish', onFinish);
          ws.once('error', onErr);
          ws.end();
        });
      } catch (err) {
        try { ws.destroy(); } catch { /* ignore */ }
        throw err;
      }
      if (rt.cancel || rt.pause) throw new Error('aborted');
      task.status = 'done';
      task.speed = 0;
      task.total = task.total || task.received;
      task.completedAt = Date.now();
      this.streamCache.delete(task.id);
      await this.onCompleted(task);
      this.emit();
    } catch (err) {
      task.speed = 0;
      if (rt.cancel || rt.removed) {
        task.status = 'cancelled';
        task.error = '已取消';
        task.received = 0;
        if (task.filePath) {
          try { await fsp.rm(task.filePath, { force: true }); } catch { /* ignore */ }
        }
      } else if (rt.pause) {
        task.status = 'paused';
        task.error = '';
      } else {
        task.status = 'error';
        task.error = err?.message || String(err);
        if (task.received === 0 && task.filePath) {
          try { await fsp.rm(task.filePath, { force: true }); } catch { /* ignore */ }
        }
      }
      this.emit();
    } finally {
      this.runtime.delete(task.id);
      this.activeCount--;
      this.persist();
      this.kick();
    }
  }

  async onCompleted(task) {
    const song = task.song;
    let coverFile = '';
    try {
      if (song.cover) {
        await fsp.mkdir(this.coversDir, { recursive: true });
        const r = await fetch(song.cover, {
          headers: { 'User-Agent': DEFAULT_UA, Referer: REFERERS[song.platform] || '' },
          signal: AbortSignal.timeout(15000),
        });
        if (r.ok) {
          const buf = Buffer.from(await r.arrayBuffer());
          if (buf.length) {
            coverFile = crypto.createHash('md5').update(song.uid).digest('hex') + '.jpg';
            await fsp.writeFile(path.join(this.coversDir, coverFile), buf);
          }
        }
      }
    } catch { /* 封面失败不影响下载 */ }
    task.coverFile = coverFile;
    const entry = {
      uid: song.uid,
      song: { ...song, local: true, filePath: task.filePath, coverFile },
      filePath: task.filePath,
      size: task.received,
      quality: task.quality || '',
      qualityTier: task.qualityTier || '',
      downloadedAt: Date.now(),
    };
    const lib = (this.store.get('library') || []).filter((x) => x.uid !== song.uid);
    lib.unshift(entry);
    this.store.set('library', lib);
  }

  pause(id) {
    const t = this.tasks.find((x) => x.id === id);
    if (!t) return;
    const rt = this.runtime.get(id);
    if (rt && t.status === 'downloading') {
      rt.pause = true;
      rt.controller.abort();
    } else if (t.status === 'queued') {
      t.status = 'paused';
      this.persist();
      this.emit();
    }
  }

  resume(id) {
    const t = this.tasks.find((x) => x.id === id);
    if (!t || t.status !== 'paused') return;
    t.status = 'queued';
    t.error = '';
    this.persist();
    this.emit();
    this.kick();
  }

  cancel(id) {
    const t = this.tasks.find((x) => x.id === id);
    if (!t) return;
    const rt = this.runtime.get(id);
    if (rt) {
      rt.cancel = true;
      rt.controller.abort();
    } else {
      t.status = 'cancelled';
      t.error = '已取消';
      t.speed = 0;
      t.received = 0;
      if (t.filePath) { try { fs.rmSync(t.filePath, { force: true }); } catch { /* ignore */ } }
      this.persist();
      this.emit();
    }
  }

  retry(id) {
    const t = this.tasks.find((x) => x.id === id);
    if (!t || t.status === 'done' || t.status === 'downloading') return;
    if (t.status === 'cancelled') {
      // 取消后重试：从头开始
      t.received = 0;
    }
    this.streamCache.delete(id);
    t.status = 'queued';
    t.error = '';
    this.persist();
    this.emit();
    this.kick();
  }

  remove(id) {
    const t = this.tasks.find((x) => x.id === id);
    if (!t) return;
    const rt = this.runtime.get(id);
    if (rt) {
      rt.cancel = true;
      rt.removed = true;
      rt.controller.abort();
    } else if (t.status !== 'done' && t.filePath) {
      try { fs.rmSync(t.filePath, { force: true }); } catch { /* ignore */ }
    }
    this.tasks = this.tasks.filter((x) => x.id !== id);
    this.streamCache.delete(id);
    this.persist();
    this.emit();
  }

  clearFinished() {
    const removable = this.tasks.filter((t) => t.status === 'done' || t.status === 'cancelled');
    for (const t of removable) this.streamCache.delete(t.id);
    this.tasks = this.tasks.filter((t) => !(t.status === 'done' || t.status === 'cancelled'));
    this.persist();
    this.emit();
  }
}

module.exports = { DownloadManager };