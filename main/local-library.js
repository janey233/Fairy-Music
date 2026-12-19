'use strict';

/**
 * v5.38：本地音乐曲库
 *  - 递归扫描用户选择的文件夹，读取音频标签 / 时长 / 码率 / 内嵌封面与歌词
 *  - 内嵌封面、同目录 sidecar 封面 / 歌词缓存；缺封面或歌词时按歌名跨平台自动匹配
 *  - 数据保存在 <userData>/local-library.json，封面在 coversDir，歌词在 local-lyrics/
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const lyricMatch = require('./lyric-match');

// v5.39：新增母带 / 高规格本地格式（DSD / APE / WV / AIFF / ALAC / MKA / TAK / TTA / WMA / MPC）
const AUDIO_EXTS = new Set([
  '.mp3', '.flac', '.wav', '.m4a', '.aac', '.ogg', '.opus', '.oga',
  '.dsf', '.dff', '.ape', '.wv', '.aiff', '.aif', '.alac', '.mka', '.tak', '.tta', '.wma', '.mpc', '.ofr', '.caf',
]);
const DSD_EXTS = new Set(['.dsf', '.dff']);
const MASTER_EXTS = new Set(['.dsf', '.dff', '.ape', '.wv', '.aiff', '.aif', '.alac', '.flac', '.wav', '.mka', '.tak', '.tta', '.caf']);
const IMAGE_EXTS = ['.jpg', '.jpeg', '.png', '.webp'];
const SKIP_DIRS = new Set(['system volume information', '$recycle.bin', 'node_modules', '.git', '.svn', 'recycler', 'windows', 'program files', 'program files (x86)']);
const MAX_DEPTH = 12;
const MATCH_CONCURRENCY = 2;

let mmPromise = null;
function getMM() {
  if (!mmPromise) {
    // music-metadata 是纯 ESM 包：先试 require(esm)（CJS 解析对打包后的 asar 最稳），失败再退回动态 import()
    mmPromise = new Promise((resolve, reject) => {
      try {
        const m = require('music-metadata');
        if (m && typeof m.parseFile === 'function') return resolve(m);
      } catch { /* 交给动态 import 再试一次 */ }
      import('music-metadata').then(resolve, reject);
    });
  }
  return mmPromise;
}

function hashPath(p) {
  return crypto.createHash('sha1').update(path.resolve(p).toLowerCase()).digest('hex').slice(0, 20);
}

function normDir(p) {
  return path.resolve(String(p || '')).replace(/[\\/]+$/, '');
}

function sameDir(a, b) {
  return normDir(a).toLowerCase() === normDir(b).toLowerCase();
}

function parseFileName(filePath) {
  let base = path.basename(filePath, path.extname(filePath));
  base = base.replace(/^\s*\d{1,3}\s*[.\-_、]\s*/, '').trim();
  const m = base.match(/^(.{1,40}?)\s+[-–—]\s+(.{1,80})$/);
  if (m) return { artist: m[1].trim(), title: m[2].trim() };
  return { artist: '', title: base || path.basename(filePath) };
}

function extFromFormat(fmt) {
  const f = String(fmt || '').toLowerCase();
  if (f.includes('png')) return '.png';
  if (f.includes('webp')) return '.webp';
  if (f.includes('gif')) return '.gif';
  return '.jpg';
}

function cleanText(v) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
}

/** v5.39：读取 DSF / DFF 文件头里的采样率与时长（毫秒），解析失败返回 null */
function readDsdHeader(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(4096);
    const n = fs.readSync(fd, buf, 0, 4096, 0);
    if (n < 16) return null;
    const magic = buf.toString('ascii', 0, 4);
    // DSF: "DSD "，fmt 块在 28 字节处
    if (magic === 'DSD ' && n >= 80 && buf.toString('ascii', 28, 32) === 'fmt ') {
      const sampleRate = buf.readUInt32LE(56);
      const sampleCount = Number(buf.readBigUInt64LE(64));
      if (sampleRate > 0 && sampleCount > 0) return { sampleRate, duration: sampleCount / sampleRate };
      return null;
    }
    // DFF / DSDIFF: "FRM8" ... "FS  " (采样率) / "CHNL"（声道数）/ "DSD " 块（64 位大端数据字节数）
    if (magic === 'FRM8') {
      let sampleRate = 0;
      let channels = 2;
      let dataBytes = 0;
      for (let i = 0; i + 12 <= n; i++) {
        const id = buf.toString('ascii', i, i + 4);
        if (id === 'FS  ' && !sampleRate) sampleRate = buf.readUInt32BE(i + 12);
        else if (id === 'CHNL' && channels === 2) channels = Math.max(1, buf.readUInt16BE(i + 12) || 2);
        else if (id === 'DSD ' && !dataBytes) {
          const hi = buf.readUInt32BE(i + 4);
          const lo = buf.readUInt32BE(i + 8);
          dataBytes = hi * 4294967296 + lo;
        }
        if (sampleRate && dataBytes) break;
      }
      if (sampleRate > 0 && dataBytes > 0) {
        const duration = (dataBytes * 8) / sampleRate / channels;
        if (duration > 0.2 && duration < 36000) return { sampleRate, duration };
      }
    }
    return null;
  } finally {
    try { fs.closeSync(fd); } catch { /* ignore */ }
  }
}

class LocalLibrary {
  constructor({ userData, coversDir, onChange }) {
    this.userData = userData;
    this.coversDir = coversDir;
    this.lyricsDir = path.join(userData, 'local-lyrics');
    this.file = path.join(userData, 'local-library.json');
    this.onChange = typeof onChange === 'function' ? onChange : () => {};
    try { fs.mkdirSync(this.coversDir, { recursive: true }); } catch { /* ignore */ }
    try { fs.mkdirSync(this.lyricsDir, { recursive: true }); } catch { /* ignore */ }
    this.data = { version: 1, folders: [], tracks: [] };
    this._load();
    this._scanning = false;
    this._rescanQueued = false;
    this._scanPromise = null;
    this._queue = [];
    this._active = 0;
    this._matchDone = 0;
    this._matchTotal = 0;
    this._matching = false;
    this._matchPromise = null;
    this._saveTimer = 0;
  }

  _load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (raw && typeof raw === 'object') {
        this.data = {
          version: 1,
          folders: Array.isArray(raw.folders) ? raw.folders.filter((x) => typeof x === 'string' && x.trim()) : [],
          tracks: Array.isArray(raw.tracks) ? raw.tracks.filter((t) => t && t.uid && t.filePath) : [],
        };
      }
    } catch { /* 首次使用 */ }
    // 清理已不存在文件的封面 / 歌词缓存引用
    for (const t of this.data.tracks) {
      if (t.coverFile && !fs.existsSync(path.join(this.coversDir, t.coverFile))) {
        t.coverFile = '';
        if (t.coverSource === 'match') t.coverSource = '';
      }
    }
  }

  _emit(type, payload) {
    try { this.onChange(type, payload); } catch { /* ignore */ }
  }

  saveNow() {
    clearTimeout(this._saveTimer);
    this._saveTimer = 0;
    try {
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error('[local] 保存本地曲库失败：', err.message);
    }
  }

  saveSoon() {
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = 0;
      this.saveNow();
    }, 600);
    if (this._saveTimer && typeof this._saveTimer.unref === 'function') this._saveTimer.unref();
  }

  /* ---------------- 状态 / 对外数据 ---------------- */

  sidecarLyricPath(track) {
    const fp = String(track && track.filePath ? track.filePath : '');
    if (!fp) return '';
    return fp.replace(/\.[^.\\/]+$/, '.lrc');
  }

  lyricCachePath(id) { return path.join(this.lyricsDir, `${id}.lrc`); }
  tlyricCachePath(id) { return path.join(this.lyricsDir, `${id}.tlyric.lrc`); }

  _readIfNonEmpty(file) {
    try {
      const t = fs.readFileSync(file, 'utf8');
      if (t && t.replace(/^\uFEFF/, '').trim()) return t.replace(/^\uFEFF/, '');
    } catch { /* ignore */ }
    return '';
  }

  lyricInfo(track) {
    if (!track) return { lrc: '', tlyric: '', source: '' };
    const side = this._readIfNonEmpty(this.sidecarLyricPath(track));
    if (side) return { lrc: side, tlyric: '', source: 'sidecar' };
    const cache = this._readIfNonEmpty(this.lyricCachePath(track.id));
    if (cache) {
      const tly = this._readIfNonEmpty(this.tlyricCachePath(track.id));
      return { lrc: cache, tlyric: tly, source: track.lyricSource || 'cache' };
    }
    return { lrc: '', tlyric: '', source: '' };
  }

  hasLyric(track) {
    if (!track) return false;
    if (this._readIfNonEmpty(this.sidecarLyricPath(track))) return true;
    return !!this._readIfNonEmpty(this.lyricCachePath(track.id));
  }

  hasCover(track) {
    return !!(track && track.coverFile && fs.existsSync(path.join(this.coversDir, track.coverFile)));
  }

  publicTrack(t) {
    const coverOk = this.hasCover(t);
    const ly = this.lyricInfo(t);
    const lp = this.lyricInfo(t);
    let coverSource = coverOk ? (t.coverSource || 'embedded') : '';
    let lyricSource = lp.source || '';
    if (t.lyricSource === 'embedded' && lp.source && lp.source !== 'sidecar') lyricSource = 'embedded';
    if (t.lyricSource === 'match' && lp.source === ly.source) lyricSource = 'match';
    return {
      uid: t.uid,
      id: t.id,
      platform: 'local',
      local: true,
      title: t.title || t.fileName || '未知歌曲',
      artist: t.artist || '未知歌手',
      album: t.album || '',
      duration: Number(t.duration) || 0,
      filePath: t.filePath,
      fileName: t.fileName || path.basename(t.filePath || ''),
      coverFile: coverOk ? t.coverFile : '',
      coverSource,
      cover: '',
      ext: t.ext || '',
      size: Number(t.size) || 0,
      bitrate: Number(t.bitrate) || 0,
      sampleRate: Number(t.sampleRate) || 0,
      lossless: !!t.lossless,
      dsd: DSD_EXTS.has('.' + String(t.ext || '').toLowerCase()),
      master: MASTER_EXTS.has('.' + String(t.ext || '').toLowerCase()),
      hasLyric: !!(ly.lrc || lp.lrc),
      lyricSource,
      matchSource: t.match && t.match.source ? t.match.source : null,
      addedAt: t.addedAt || 0,
      updatedAt: t.updatedAt || 0,
    };
  }

  list() {
    return {
      folders: this.data.folders.slice(),
      songs: this.data.tracks.map((t) => this.publicTrack(t)),
      scanning: !!this._scanning,
      matching: !!this._matching || this._active > 0 || this._queue.length > 0,
      progress: this.currentProgress(),
      lyricsDir: this.lyricsDir,
    };
  }

  currentProgress() {
    if (this._scanning) return this._progress || { phase: 'walk', done: 0, total: 0, current: '' };
    if (this._matching || this._active > 0 || this._queue.length > 0) {
      return { phase: 'match', done: this._matchDone, total: Math.max(this._matchTotal, this._matchDone), current: this._matchCurrent || '' };
    }
    return null;
  }

  _progress = null;
  _matchCurrent = '';

  /* ---------------- 文件夹管理 ---------------- */

  async addFolders(folders) {
    const incoming = (Array.isArray(folders) ? folders : [folders]).filter((f) => typeof f === 'string' && f.trim());
    let changed = false;
    for (const f of incoming) {
      const d = normDir(f);
      if (!d || !fs.existsSync(d)) continue;
      try { if (!fs.statSync(d).isDirectory()) continue; } catch { continue; }
      if (this.data.folders.some((x) => sameDir(x, d))) continue;
      this.data.folders.push(d);
      changed = true;
    }
    if (changed) this.saveNow();
    if (changed || !this.data.tracks.length) this.scan(); // 后台扫描
    return this.list();
  }

  async removeFolder(dir) {
    const before = this.data.folders.length;
    this.data.folders = this.data.folders.filter((x) => !sameDir(x, dir));
    if (this.data.folders.length !== before) {
      this.saveNow();
      this.scan();
    }
    return this.list();
  }

  rescan() {
    this.scan();
    return this.list();
  }

  removeTrack(uid) {
    const idx = this.data.tracks.findIndex((t) => t.uid === uid);
    if (idx < 0) return this.list();
    const t = this.data.tracks[idx];
    this.data.tracks.splice(idx, 1);
    this._cleanupAssets(t);
    this.saveNow();
    return this.list();
  }

  _cleanupAssets(t) {
    if (!t) return;
    try { if (t.coverFile) fs.rmSync(path.join(this.coversDir, t.coverFile), { force: true }); } catch { /* ignore */ }
    try { fs.rmSync(this.lyricCachePath(t.id), { force: true }); } catch { /* ignore */ }
    try { fs.rmSync(this.tlyricCachePath(t.id), { force: true }); } catch { /* ignore */ }
  }

  /* ---------------- 扫描 ---------------- */

  async _walk(folders, onProgress) {
    const files = [];
    const seen = new Set();
    let visited = 0;
    for (const root of folders) {
      const stack = [{ dir: root, depth: 0 }];
      while (stack.length) {
        const { dir, depth } = stack.pop();
        let entries = [];
        try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
        visited++;
        if (onProgress && visited % 4 === 0) onProgress({ phase: 'walk', done: 0, total: 0, current: dir });
        for (const e of entries) {
          if (!e || !e.name) continue;
          if (e.name.startsWith('.')) continue;
          const full = path.join(dir, e.name);
          if (e.isDirectory()) {
            if (depth >= MAX_DEPTH) continue;
            if (SKIP_DIRS.has(e.name.toLowerCase())) continue;
            stack.push({ dir: full, depth: depth + 1 });
          } else if (e.isFile()) {
            const ext = path.extname(e.name).toLowerCase();
            if (!AUDIO_EXTS.has(ext)) continue;
            const key = full.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            files.push(full);
          }
        }
        // 让出事件循环，避免大目录卡住主进程
        if (visited % 12 === 0) await new Promise((r) => setImmediate(r));
      }
    }
    return files;
  }

  _findFolderCover(dir, cache) {
    if (cache.has(dir)) return cache.get(dir);
    let found = '';
    for (const name of ['cover', 'folder', 'front', 'album', 'AlbumArt']) {
      for (const ext of IMAGE_EXTS) {
        try {
          const p = path.join(dir, name + ext);
          if (fs.existsSync(p) && fs.statSync(p).isFile()) { found = p; break; }
        } catch { /* ignore */ }
      }
      if (found) break;
    }
    cache.set(dir, found);
    return found;
  }

  _sidecarCover(filePath, folderCoverCache) {
    const base = filePath.replace(/\.[^.\\/]+$/, '');
    for (const ext of IMAGE_EXTS) {
      try {
        if (fs.existsSync(base + ext)) {
          const st = fs.statSync(base + ext);
          if (st.isFile() && st.size > 100) return base + ext;
        }
      } catch { /* ignore */ }
    }
    return this._findFolderCover(path.dirname(filePath), folderCoverCache);
  }

  async _writeCover(targetBase, buffer, ext) {
    const target = path.join(this.coversDir, targetBase + ext);
    try {
      const tmp = target + '.tmp';
      await fsp.writeFile(tmp, buffer);
      await fsp.rename(tmp, target);
      return path.basename(target);
    } catch {
      return '';
    }
  }

  async buildTrack(filePath, st, old) {
    const id = hashPath(filePath);
    const uid = `local:${id}`;
    const ext = path.extname(filePath).slice(1).toLowerCase();
    const fileName = path.basename(filePath);
    let common = {};
    let format = {};
    let picture = null;
    let embeddedLyric = '';
    try {
      const mm = await getMM();
      let meta = null;
      try {
        meta = await mm.parseFile(filePath, { duration: true, skipCovers: false });
      } catch {
        try { meta = await mm.parseFile(filePath, { duration: true, skipCovers: true }); } catch { meta = null; }
      }
      if (meta) {
        common = meta.common || {};
        format = meta.format || {};
        const pics = Array.isArray(common.picture) ? common.picture : [];
        let best = 0;
        for (const p of pics) {
          if (!p || !p.data || !p.data.length) continue;
          const len = p.data.length || p.data.byteLength || 0;
          if (!picture || len > best) { picture = p; best = len; }
        }
        const lyrics = Array.isArray(common.lyrics) ? common.lyrics : [];
        for (const l of lyrics) {
          if (l && typeof l.text === 'string' && l.text.trim()) {
            if (!embeddedLyric || /\[\d{1,2}:\d{2}/.test(l.text)) embeddedLyric = l.text.trim();
            if (/\[\d{1,2}:\d{2}/.test(embeddedLyric)) break;
          }
        }
        if (!embeddedLyric && typeof common.lyric === 'string' && common.lyric.trim()) embeddedLyric = common.lyric.trim();
      }
    } catch { /* 标签解析失败仍保留文件 */ }

    const nameInfo = parseFileName(filePath);
    // v5.39：music-metadata 解析不了 DSD 头时，自己读 DSF / DFF 头拿采样率与时长
    if ((!format.duration || !format.sampleRate) && DSD_EXTS.has('.' + ext)) {
      try {
        const d = readDsdHeader(filePath);
        if (d) {
          if (!format.sampleRate && d.sampleRate) format.sampleRate = d.sampleRate;
          if (!format.duration && d.duration) format.duration = d.duration;
          format.lossless = true;
        }
      } catch { /* ignore */ }
    }
    const taggedTitle = cleanText(common.title);
    const artistList = Array.isArray(common.artists) ? common.artists.filter(Boolean) : [];
    const taggedArtist = cleanText(common.artist || artistList.join(' / '));
    const title = taggedTitle || nameInfo.title || fileName;
    const artist = taggedArtist || nameInfo.artist || '';
    // v5.38：歌名/歌手来自文件名（「A - B」先后顺序不确定），匹配时可对调重试
    const fromName = !taggedTitle;
    const album = cleanText(common.album);
    const duration = Math.round(Number(format.duration) || 0);
    const sampleRate = Number(format.sampleRate) || 0;
    let bitrate = format.bitrate ? Math.round(format.bitrate / 1000) : 0;
    if (!bitrate && st.size && duration > 0) bitrate = Math.round((st.size * 8) / duration / 1000);

    const keepMatchCover = !!(old && old.coverSource === 'match' && this.hasCover(old));
    const keepMatchLyric = !!(old && old.lyricSource === 'match' && this._readIfNonEmpty(this.lyricCachePath(old.id)));
    const sameFile = old && old.id === id;

    // 封面：内嵌 > 同目录 sidecar / 文件夹封面 > 之前匹配的封面
    let coverFile = '';
    let coverSource = '';
    if (picture && picture.data && (picture.data.length || picture.data.byteLength)) {
      const buf = Buffer.from(picture.data);
      const cExt = extFromFormat(picture.format);
      coverFile = await this._writeCover(`local-${id}`, buf, cExt);
      if (coverFile) coverSource = 'embedded';
    }
    if (!coverFile) {
      const side = this._sidecarCover(filePath, this._folderCoverCache || (this._folderCoverCache = new Map()));
      if (side) {
        try {
          const buf = await fsp.readFile(side);
          if (buf.length > 100) {
            coverFile = await this._writeCover(`local-${id}`, buf, path.extname(side).toLowerCase().replace('.jpeg', '.jpg'));
            if (coverFile) coverSource = 'sidecar';
          }
        } catch { /* ignore */ }
      }
    }
    if (!coverFile && sameFile && keepMatchCover) {
      // 文件没变但重新解析（比如手动重扫）：保留匹配封面
      coverFile = old.coverFile;
      coverSource = 'match';
    }

    // 歌词：内嵌写入缓存 > 保留之前的匹配歌词；sidecar 在读取时实时检查
    let lyricSource = '';
    if (embeddedLyric) {
      try {
        await fsp.writeFile(this.lyricCachePath(id), embeddedLyric, 'utf8');
        lyricSource = 'embedded';
      } catch { /* ignore */ }
    } else if (sameFile && keepMatchLyric) {
      lyricSource = 'match';
    }

    const matchMeta = sameFile && old && old.match ? old.match : null;
    return {
      uid,
      id,
      platform: 'local',
      local: true,
      title,
      artist,
      album,
      duration,
      filePath,
      fileName,
      fromName,
      ext,
      size: st.size,
      mtimeMs: st.mtimeMs,
      bitrate,
      sampleRate,
      lossless: !!format.lossless || MASTER_EXTS.has('.' + ext) || DSD_EXTS.has('.' + ext),
      coverFile,
      coverSource,
      lyricSource,
      match: matchMeta,
      addedAt: old && old.addedAt ? old.addedAt : Date.now(),
      updatedAt: Date.now(),
    };
  }

  scan() {
    if (this._scanning) {
      this._rescanQueued = true;
      return this._scanPromise || Promise.resolve(this.list());
    }
    this._scanPromise = this._scanInner().finally(() => {
      this._scanning = false;
      this._progress = null;
      this._scanPromise = null;
      if (this._rescanQueued) {
        this._rescanQueued = false;
        this.scan();
      }
    });
    return this._scanPromise;
  }

  async _scanInner() {
    this._scanning = true;
    this._folderCoverCache = new Map();
    const folders = this.data.folders.slice();
    const setProg = (p) => { this._progress = p; this._emit('progress', p); };
    setProg({ phase: 'walk', done: 0, total: 0, current: '正在查找音频文件…' });
    let files = [];
    try {
      files = await this._walk(folders, (p) => setProg(p));
    } catch (err) {
      this._emit('done', { ok: false, phase: 'scan', error: err.message || String(err) });
      return this.list();
    }
    const oldByPath = new Map(this.data.tracks.map((t) => [String(t.filePath).toLowerCase(), t]));
    const seenIds = new Set();
    const next = [];
    let reused = 0;
    let parsed = 0;
    for (let i = 0; i < files.length; i++) {
      const fp = files[i];
      let st = null;
      try { st = await fsp.stat(fp); } catch { continue; }
      const old = oldByPath.get(fp.toLowerCase());
      let track;
      if (old && old.size === st.size && Math.abs(Number(old.mtimeMs) - st.mtimeMs) < 2 && fs.existsSync(old.filePath)) {
        track = old;
        reused++;
      } else {
        try {
          track = await this.buildTrack(fp, st, old);
          parsed++;
        } catch { track = null; }
      }
      if (track && !seenIds.has(track.uid)) {
        seenIds.add(track.uid);
        next.push(track);
      }
      if (i % 2 === 0 || i === files.length - 1) {
        setProg({ phase: 'parse', done: i + 1, total: files.length, current: path.basename(fp) });
        await new Promise((r) => setImmediate(r));
      }
    }
    // 清理已被移除文件的缓存（封面 / 歌词）
    const aliveIds = new Set(next.map((t) => t.id));
    for (const old of this.data.tracks) {
      if (!aliveIds.has(old.id)) {
        if (old.coverFile) { try { fs.rmSync(path.join(this.coversDir, old.coverFile), { force: true }); } catch { /* ignore */ } }
        try { fs.rmSync(this.lyricCachePath(old.id), { force: true }); } catch { /* ignore */ }
        try { fs.rmSync(this.tlyricCachePath(old.id), { force: true }); } catch { /* ignore */ }
      }
    }
    next.sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'zh-Hans-CN') || String(a.fileName || '').localeCompare(String(b.fileName || '')));
    this.data.tracks = next;
    this.saveNow();
    this._emit('done', { ok: true, phase: 'scan', count: next.length, parsed, reused });
    // 扫描完成后自动在后台匹配缺失的封面 / 歌词
    this.queueMissing();
    return this.list();
  }

  /* ---------------- 封面 / 歌词自动匹配 ---------------- */

  _track(uid) {
    return this.data.tracks.find((t) => t.uid === uid || t.id === uid) || null;
  }

  queueMissing(force = false) {
    const uids = [];
    for (const t of this.data.tracks) {
      if (!this._needsMatch(t, force)) continue;
      if (this._queue.includes(t.uid)) continue;
      if (this._inFlight && this._inFlight.has(t.uid)) continue;
      uids.push(t.uid);
    }
    return this.enqueue(uids);
  }

  _needsMatch(t, force) {
    if (!t) return false;
    if (force) return true;
    return !this.hasCover(t) || !this.hasLyric(t);
  }

  enqueue(uids) {
    const list = (Array.isArray(uids) ? uids : []).filter((uid) => this._track(uid));
    if (!list.length) return { queued: 0, total: 0 };
    for (const uid of list) {
      if (!this._queue.includes(uid)) this._queue.push(uid);
    }
    if (!this._matching) {
      this._matching = true;
      this._matchDone = 0;
      this._matchTotal = this._queue.length;
    } else {
      this._matchTotal = Math.max(this._matchTotal, this._matchDone + this._active + this._queue.length);
    }
    if (!this._inFlight) this._inFlight = new Set();
    this._emit('progress', { phase: 'match', done: this._matchDone, total: this._matchTotal, current: '' });
    this._pumpMatch();
    return { queued: list.length, total: this._matchTotal };
  }

  _pumpMatch() {
    while (this._active < MATCH_CONCURRENCY && this._queue.length) {
      const uid = this._queue.shift();
      if (!uid || this._inFlight.has(uid)) continue;
      this._active++;
      this._inFlight.add(uid);
      const t = this._track(uid);
      this._matchCurrent = t ? `${t.title}${t.artist ? ' · ' + t.artist : ''}` : '';
      this._emit('progress', { phase: 'match', done: this._matchDone, total: Math.max(this._matchTotal, this._matchDone + this._active + this._queue.length), current: this._matchCurrent });
      this.matchTrack(uid, { force: false, fromQueue: true })
        .catch(() => null)
        .finally(() => {
          this._active--;
          this._inFlight.delete(uid);
          this._matchDone++;
          const total = Math.max(this._matchTotal, this._matchDone);
          if (this._queue.length === 0 && this._active === 0) {
            this._matching = false;
            this._matchCurrent = '';
            this._emit('progress', { phase: 'match', done: this._matchDone, total, current: '' });
            this._emit('done', { ok: true, phase: 'match', matched: this._matchDone });
          } else {
            this._emit('progress', { phase: 'match', done: this._matchDone, total, current: this._matchCurrent });
            this._pumpMatch();
          }
        });
    }
  }

  async matchTrack(uid, { force = false, fromQueue = false } = {}) {
    const t = this._track(uid);
    if (!t) return null;
    const needCover = force || !this.hasCover(t);
    const needLyric = force || !this.hasLyric(t);
    if (!needCover && !needLyric) return this.publicTrack(t);
    if (force) {
      if (t.coverSource === 'match' && t.coverFile) {
        try { fs.rmSync(path.join(this.coversDir, t.coverFile), { force: true }); } catch { /* ignore */ }
        t.coverFile = '';
        t.coverSource = '';
      }
      if (t.lyricSource === 'match') {
        try { fs.rmSync(this.lyricCachePath(t.id), { force: true }); } catch { /* ignore */ }
        try { fs.rmSync(this.tlyricCachePath(t.id), { force: true }); } catch { /* ignore */ }
        t.lyricSource = '';
      }
    }
    let res = null;
    try {
      res = await lyricMatch.findBestMatch({
        title: t.title || t.fileName,
        artist: t.artist && t.artist !== '未知歌手' ? t.artist : '',
        duration: Number(t.duration) || 0,
        needCover,
        needLyric,
        // 歌名/歌手顺序不确定（文件名或标签把两者写反）时，第一次不够理想就对调重试
        swapFallback: true,
      });
      // 对调后结果更好：把歌名与歌手对调回来（例如「晴天 - 周杰伦」「周杰伦 - 晴天」都能正确显示）
      if (res && res.swapped && t.title && t.artist) {
        const tmp = t.title;
        t.title = t.artist;
        t.artist = tmp;
      }
    } catch (err) {
      res = { ok: false, reason: err.message || '匹配失败' };
    }
    let gotCover = false;
    let gotLyric = false;
    if (res && res.cover && res.cover.buffer) {
      const oldCover = t.coverFile;
      const ext = res.cover.ext === 'png' ? '.png' : res.cover.ext === 'webp' ? '.webp' : '.jpg';
      const cf = await this._writeCover(`match-${t.id}`, res.cover.buffer, ext);
      if (cf) {
        if (oldCover && oldCover !== cf) { try { fs.rmSync(path.join(this.coversDir, oldCover), { force: true }); } catch { /* ignore */ } }
        t.coverFile = cf;
        t.coverSource = 'match';
        gotCover = true;
      }
    }
    if (res && res.lyric && res.lyric.lrc) {
      try {
        await fsp.writeFile(this.lyricCachePath(t.id), String(res.lyric.lrc), 'utf8');
        if (res.lyric.tlyric) await fsp.writeFile(this.tlyricCachePath(t.id), String(res.lyric.tlyric), 'utf8');
        else { try { fs.rmSync(this.tlyricCachePath(t.id), { force: true }); } catch { /* ignore */ } }
        t.lyricSource = 'match';
        gotLyric = true;
      } catch { /* ignore */ }
    }
    t.match = {
      at: Date.now(),
      source: (res && res.source) || null,
      lyricsSource: (res && res.lyricSource) || null,
      cover: !!(res && res.cover),
      lyric: !!(res && res.lyric),
      reason: gotCover || gotLyric ? '' : ((res && res.reason) || ''),
    };
    t.updatedAt = Date.now();
    this.saveSoon();
    const pub = this.publicTrack(t);
    this._emit('update', pub);
    return pub;
  }

  async matchOne(uid, force = false) {
    const before = this._track(uid);
    if (!before) return null;
    const need = force || !this.hasCover(before) || !this.hasLyric(before);
    if (!need) return this.publicTrack(before);
    return this.matchTrack(uid, { force });
  }

  /** 供歌词接口调用：若缺失则即时匹配一次，再返回歌词 */
  async lyricFor(uid, { allowMatch = true } = {}) {
    let t = this._track(uid);
    if (!t) return { lrc: '', tlyric: '', source: '', track: null };
    let info = this.lyricInfo(t);
    if ((!info.lrc || !this.hasCover(t)) && allowMatch) {
      // 若后台队列正在处理同一首，不重复请求，等待队列里的结果
      const running = this._inFlight && this._inFlight.has(t.uid);
      if (running) {
        for (let i = 0; i < 80 && this._inFlight && this._inFlight.has(t.uid); i++) await new Promise((r) => setTimeout(r, 150));
      } else {
        try { await this.matchTrack(t.uid, { force: false }); } catch { /* ignore */ }
      }
      t = this._track(uid);
      if (t) info = this.lyricInfo(t);
    }
    return { lrc: info.lrc || '', tlyric: info.tlyric || '', source: info.source || '', track: t ? this.publicTrack(t) : null };
  }

  findTrack(uid) {
    const t = this._track(uid);
    return t ? this.publicTrack(t) : null;
  }
}

module.exports = { LocalLibrary, AUDIO_EXTS };