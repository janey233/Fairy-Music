'use strict';

/**
 * v5.39：本地母带格式转码（DSD / APE / WV / AIFF / ALAC / MKA / TAK / TTA 等）
 *  - 浏览器内核不能直接解码的格式，首次播放时调用 ffmpeg 转成无损 FLAC 缓存到 userData/transcode-cache
 *  - 之后同一文件（路径 + 大小 + 修改时间）直接命中缓存秒播
 *  - ffmpeg 位置：打包后的 resources/audio/ffmpeg.exe（兼容旧版 resources/bin）；开发态 tools/audio-host/bin
 *  - v6.2.1：转码组件改由 tools/ffmpeg.lock.json 固定版本与哈希并在打包时校验；调用参数收紧为
 *    仅本地文件、无交互输入、限制单次内存分配，降低处理异常母带文件时的攻击面与资源占用
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

// Chromium <audio> 能直接播放的封装：其余格式都走转码
const NATIVE_EXTS = new Set(['.mp3', '.flac', '.wav', '.m4a', '.aac', '.ogg', '.opus', '.oga', '.webm']);
// 母带 / 无损 / 高规格格式
const MASTER_EXTS = new Set(['.dsf', '.dff', '.ape', '.wv', '.aiff', '.aif', '.alac', '.mka', '.tak', '.tta', '.wma', '.mpc', '.ofr', '.caf']);
const DSD_EXTS = new Set(['.dsf', '.dff']);

function resolveFfmpeg() {
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const cands = [];
  if (process.env.FAIRY_FFMPEG) cands.push(process.env.FAIRY_FFMPEG);
  if (process.resourcesPath) {
    cands.push(path.join(process.resourcesPath, 'audio', exe));
    cands.push(path.join(process.resourcesPath, 'bin', exe));
  }
  cands.push(path.join(__dirname, '..', 'tools', 'audio-host', 'bin', exe));
  for (const p of cands) {
    try { if (p && fs.existsSync(p)) return p; } catch { /* ignore */ }
  }
  // 系统 PATH 里的 ffmpeg
  const envPath = String(process.env.PATH || process.env.Path || '');
  for (const dir of envPath.split(path.delimiter)) {
    if (!dir) continue;
    try {
      const p = path.join(dir, exe);
      if (fs.existsSync(p)) return p;
    } catch { /* ignore */ }
  }
  return '';
}

function run(cmd, args, { timeoutMs = 15 * 60 * 1000 } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (err) {
      reject(err);
      return;
    }
    let err = '';
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      try { child.kill(); } catch { /* ignore */ }
      reject(new Error('转码超时，已取消'));
    }, timeoutMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
    child.stderr.on('data', (d) => { err += String(d || ''); if (err.length > 8000) err = err.slice(-4000); });
    child.on('error', (e) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error((err || '').trim().split(/\r?\n/).slice(-1)[0] || `转码失败（exit ${code}）`));
    });
  });
}

class Transcoder {
  constructor({ userData, onEvent }) {
    this.cacheDir = path.join(userData, 'transcode-cache');
    this.ffmpeg = resolveFfmpeg();
    this.onEvent = typeof onEvent === 'function' ? onEvent : () => {};
    this.jobs = new Map();
    try { fs.mkdirSync(this.cacheDir, { recursive: true }); } catch { /* ignore */ }
  }

  available() { return !!this.ffmpeg; }

  isNative(filePath) {
    return NATIVE_EXTS.has(path.extname(String(filePath || '')).toLowerCase());
  }

  isMaster(filePath) {
    return MASTER_EXTS.has(path.extname(String(filePath || '')).toLowerCase());
  }

  isDsd(filePath) {
    return DSD_EXTS.has(path.extname(String(filePath || '')).toLowerCase());
  }

  static extLabel(ext) {
    const e = String(ext || '').replace(/^\./, '').toLowerCase();
    if (e === 'dsf' || e === 'dff') return 'DSD';
    if (e === 'alac') return 'ALAC';
    return e.toUpperCase();
  }

  async cacheFileFor(filePath) {
    const st = await fsp.stat(filePath);
    const key = crypto.createHash('sha1')
      .update(`${path.resolve(filePath).toLowerCase()}|${st.size}|${Math.round(st.mtimeMs)}`)
      .digest('hex').slice(0, 24);
    return { file: path.join(this.cacheDir, key + '.flac'), key, stat: st };
  }

  async _pruneCache(keepFile, maxBytes = 3 * 1024 * 1024 * 1024) {
    try {
      const names = await fsp.readdir(this.cacheDir);
      const files = [];
      let total = 0;
      for (const n of names) {
        if (!/\.flac$/i.test(n)) continue;
        const p = path.join(this.cacheDir, n);
        try {
          const st = await fsp.stat(p);
          if (!st.isFile()) continue;
          total += st.size;
          files.push({ p, size: st.size, mtime: st.mtimeMs });
        } catch { /* ignore */ }
      }
      if (total <= maxBytes) return;
      files.sort((a, b) => a.mtime - b.mtime);
      for (const f of files) {
        if (total <= maxBytes) break;
        if (path.resolve(f.p) === path.resolve(keepFile || '')) continue;
        try { await fsp.rm(f.p, { force: true }); total -= f.size; } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
  }

  /**
   * 准备可播放文件：原生格式直接返回原路径；否则转码 / 命中 FLAC 缓存
   * @returns {Promise<{filePath:string, ext:string, transcoded:boolean, cached:boolean}>}
   */
  async prepare(filePath) {
    const src = path.resolve(String(filePath || ''));
    if (this.isNative(src)) return { filePath: src, ext: path.extname(src).slice(1).toLowerCase(), transcoded: false, cached: false };
    const ext = path.extname(src).slice(1).toLowerCase();
    const label = Transcoder.extLabel(ext);
    if (!this.ffmpeg) {
      throw Object.assign(new Error(`播放 ${label} 母带格式需要转码组件，当前未找到 ffmpeg`), { code: 'NO_DECODER' });
    }
    const { file, key, stat } = await this.cacheFileFor(src);
    try {
      const cst = await fsp.stat(file);
      if (cst.isFile() && cst.size > 1024) {
        try { const now = new Date(); await fsp.utimes(file, now, now); } catch { /* ignore */ }
        return { filePath: file, ext: 'flac', transcoded: true, cached: true };
      }
    } catch { /* 缓存不存在 */ }

    if (this.jobs.has(key)) return this.jobs.get(key);
    const job = (async () => {
      const part = file + '.part';
      // 仅允许本地 file 协议、禁用交互输入，并限制单次内存分配；只取第一条音轨转 FLAC
      const baseArgs = [
        '-nostdin', '-y', '-hide_banner', '-loglevel', 'error',
        '-max_alloc', String(512 * 1024 * 1024),
        '-protocol_whitelist', 'file',
        '-i', src,
        '-map', '0:a:0', '-vn', '-sn', '-dn', '-map_chapters', '-1',
      ];
      let args;
      if (DSD_EXTS.has('.' + ext)) {
        // DSD：先降到 88.2kHz / 24bit 无损 FLAC（保留母带细节，体积可控）
        args = [...baseArgs, '-c:a', 'flac', '-compression_level', '4', '-sample_fmt', 's32', '-ar', '88200', '-f', 'flac', part];
      } else {
        args = [...baseArgs, '-c:a', 'flac', '-compression_level', '4', '-sample_fmt', 's32', '-f', 'flac', part];
      }
      const started = Date.now();
      this.onEvent({ phase: 'start', filePath: src, ext, label, name: path.basename(src) });
      try {
        await run(this.ffmpeg, args);
      } catch (err) {
        // 某些版本 ffmpeg 不支持 s32 FLAC，退回默认位深重试一次
        try { await fsp.rm(part, { force: true }); } catch { /* ignore */ }
        const fb = [...baseArgs, '-c:a', 'flac', '-compression_level', '4', '-f', 'flac', part];
        try {
          await run(this.ffmpeg, fb);
        } catch (err2) {
          try { await fsp.rm(part, { force: true }); } catch { /* ignore */ }
          throw Object.assign(new Error(`解码 ${label} 文件失败：${(err2 && err2.message) || (err && err.message) || '未知错误'}`), { code: 'DECODE_FAIL' });
        }
      }
      try {
        const pst = await fsp.stat(part);
        if (!pst.isFile() || pst.size < 512) throw new Error('转码输出为空');
        await fsp.rm(file, { force: true });
        await fsp.rename(part, file);
      } catch (err) {
        try { await fsp.rm(part, { force: true }); } catch { /* ignore */ }
        throw Object.assign(new Error(`保存转码缓存失败：${err.message || err}`), { code: 'DECODE_FAIL' });
      }
      this.onEvent({ phase: 'done', filePath: src, ext, label, name: path.basename(src), ms: Date.now() - started });
      this._pruneCache(file).catch(() => {});
      return { filePath: file, ext: 'flac', transcoded: true, cached: false };
    })();
    this.jobs.set(key, job);
    try {
      return await job;
    } finally {
      this.jobs.delete(key);
    }
  }
}

module.exports = { Transcoder, NATIVE_EXTS, MASTER_EXTS };