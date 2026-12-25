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
// v5.60：本地曲库元数据版本（低于该版本的旧缓存会在下次扫描时重新读取标签；启动时先做低成本迁移）
const TRACK_META_VERSION = 2;
const RE_GENERIC_ARTIST = /^(未知|未知歌手|未知艺人|未知艺术家|未知\s*UP\s*主|网络歌手|群星|various|various artists|unknown|unknown artist|本地音乐)$/i;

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
  const rawBase = path.basename(filePath, path.extname(filePath));
  // v5.60：下划线转空格；去掉常见序号前缀与末尾的数字 ID（如 xxx-63061048）
  let base = cleanText(rawBase.replace(/_+/g, ' '));
  base = base.replace(/^\s*\d{1,3}\s*[.\-_、)\]]\s*/, '').trim();
  base = base.replace(/\s*[-–—－]\s*\d{5,}$/, '').trim();
  base = cleanTitleText(base) || cleanTitleText(rawBase);
  // 1) 带空格的「歌手 - 歌名」/「歌名 | 歌手」等
  let m = base.match(/^(.{1,60}?)\s+[-–—－|｜]\s+(.{1,140})$/);
  if (m && cleanTitleText(m[1]) && cleanTitleText(m[2])) {
    return { artist: cleanTitleText(m[1]), title: cleanTitleText(m[2]) };
  }
  // 2) 无空格分隔（常见于下载文件名，如 Artist-Title 或 Title-Artist）：仅在中段足够长或存在多个分段时拆开，避免误拆 Hi-Res / X-Japan
  const hasUnderline = /_/.test(rawBase);
  const segs = base.split(/\s*[-–—－]\s*/).map(cleanTitleText).filter(Boolean);
  if (segs.length === 2 && segs[0].length >= 3 && segs[1].length >= 3 && (hasUnderline || base.length >= 12)) {
    return { artist: segs[0], title: segs[1] };
  }
  if (segs.length >= 3) {
    // 多段：前段作歌手、剩余段合并为歌名（匹配阶段还能对调重试）
    return { artist: segs[0], title: segs.slice(1).join(' - ') };
  }
  return { artist: '', title: base || cleanTitleText(rawBase) || path.basename(filePath) };
}

function extFromFormat(fmt) {
  const f = String(fmt || '').toLowerCase();
  if (f.includes('png')) return '.png';
  if (f.includes('webp')) return '.webp';
  if (f.includes('gif')) return '.gif';
  return '.jpg';
}

function cleanText(v) {
  return String(v == null ? '' : v)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ')
    .replace(/\uFFFD/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** v5.60：清理歌名——去掉标签里常见的开头杂点 / 序号，避免出现「. Love Yourself」这类脏标题 */
function cleanTitleText(v) {
  let s = cleanText(v);
  s = s.replace(/^[\s.\-_~·•,，、:：|｜/\\]+/, '');
  s = s.replace(/^\d{1,3}\s*[.\-_、)\]]\s*/, '');
  return cleanText(s);
}

function isNoisyTitle(v) {
  const s = cleanText(v);
  if (!s) return true;
  if (/^[\s.\-_~·•,，、:：|｜/\\#]+/.test(s)) return true;
  if (/^[a-z0-9]{8,}$/i.test(s) && !/[aeiou]{2}/i.test(s) && /\d/.test(s)) return true;
  return false;
}

function joinTagList(v, sep = ' / ') {
  if (Array.isArray(v)) return cleanText(v.map((x) => cleanText(x)).filter(Boolean).join(sep));
  return cleanText(v);
}

function firstYear(v) {
  if (v == null) return 0;
  const m = String(v).match(/(19|20)\d{2}/);
  const n = m ? parseInt(m[0], 10) : parseInt(String(v), 10);
  return n >= 1800 && n <= 2100 ? n : 0;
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
      const channels = buf.readUInt32LE(52) || 2;
      const sampleCount = Number(buf.readBigUInt64LE(64));
      if (sampleRate > 0 && sampleCount > 0) return { sampleRate, channels, duration: sampleCount / sampleRate };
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
  constructor({ userData, coversDir, onChange, governor }) {
    this.userData = userData;
    this.coversDir = coversDir;
    this.governor = governor || null;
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
    let migrated = 0;
    for (const t of this.data.tracks) {
      if (t.coverFile && !fs.existsSync(path.join(this.coversDir, t.coverFile))) {
        t.coverFile = '';
        if (t.coverSource === 'match') t.coverSource = '';
      }
      // v5.60：旧缓存低成本修正（脏歌名 / 文件名猜测 / 用已保存的匹配结果补全歌手与专辑）
      if (this._migrateTrack(t)) migrated++;
    }
    if (migrated) this.saveNow();
  }

  /** v5.60：修正单条本地曲目的展示信息；返回是否有改动。
      只依赖已有记录，不读磁盘音频；完整标签字段由下一次扫描（TRACK_META_VERSION 升级）补齐 */
  _migrateTrack(t) {
    if (!t || typeof t !== 'object') return false;
    const before = [t.title, t.artist, t.album, t.duration, t.fromName].join('|');
    if (t.fromName) {
      const ni = parseFileName(t.filePath || t.fileName || '');
      if (ni.title) t.title = ni.title;
      if (ni.artist) t.artist = ni.artist;
    }
    t.title = cleanTitleText(t.title) || cleanTitleText(t.fileName) || '未知歌曲';
    t.artist = cleanText(t.artist);
    if (RE_GENERIC_ARTIST.test(t.artist)) t.artist = '';
    t.album = cleanText(t.album);
    // 用历史匹配结果修正：匹配源来自平台干净元数据（旧记录里 lyricsSource / coverSource 带专辑）
    const mt0 = t.match && typeof t.match === 'object' ? t.match : null;
    const mm = mt0 ? (mt0.meta || mt0.lyricsSource || mt0.coverSource || mt0.source) : null;
    const mScore = Number(mt0 && mt0.meta && mt0.meta.score) || Number(mt0 && mt0.source && mt0.source.score) || 0;
    if (mm && typeof mm === 'object') {
      const mt = cleanTitleText(mm.title);
      const ma = cleanText(mm.artist);
      const mal = cleanText(mm.album);
      const strong = mScore >= 0.72 || (mt0 && mt0.source && !mScore);
      if (strong && mt) {
        if (t.fromName || isNoisyTitle(t.title) || !t.title) {
          t.title = mt || t.title;
          if (ma) t.artist = ma;
          t.fromName = false;
        } else if (!t.artist && ma) {
          t.artist = ma;
        }
      }
      if (!t.artist && ma) t.artist = ma;
      if (!t.album && mal) t.album = mal;
      if ((!t.duration || Number(t.duration) <= 0) && Number(mm.duration) > 0) t.duration = Math.round(Number(mm.duration));
    }
    const after = [t.title, t.artist, t.album, t.duration, t.fromName].join('|');
    if (after !== before) {
      t.updatedAt = Date.now();
      return true;
    }
    return false;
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
    const coverSource = coverOk ? (t.coverSource || 'embedded') : '';
    const lyricSource = ly.source || (ly.lrc ? (t.lyricSource || '') : '');
    const ext = String(t.ext || '').toLowerCase();
    const matchMeta = t.match && typeof t.match === 'object' ? {
      at: Number(t.match.at) || 0,
      cover: !!t.match.cover,
      lyric: !!t.match.lyric,
      reason: cleanText(t.match.reason || ''),
      score: t.match.source && Number(t.match.source.score) || 0,
      platform: cleanText((t.match.source && t.match.source.platform) || (t.match.meta && t.match.meta.platform) || ''),
      id: cleanText((t.match.source && t.match.source.id) || (t.match.meta && t.match.meta.id) || ''),
      title: cleanText((t.match.source && t.match.source.title) || (t.match.meta && t.match.meta.title) || ''),
      artist: cleanText((t.match.source && t.match.source.artist) || (t.match.meta && t.match.meta.artist) || ''),
      album: cleanText((t.match.meta && t.match.meta.album) || ''),
    } : null;
    return {
      uid: t.uid,
      id: t.id,
      platform: 'local',
      local: true,
      title: t.title || t.fileName || '未知歌曲',
      artist: t.artist || '未知歌手',
      album: t.album || '',
      albumArtist: t.albumArtist || '',
      duration: Number(t.duration) || 0,
      filePath: t.filePath,
      fileName: t.fileName || path.basename(t.filePath || ''),
      coverFile: coverOk ? t.coverFile : '',
      coverSource,
      cover: '',
      ext,
      size: Number(t.size) || 0,
      bitrate: Number(t.bitrate) || 0,
      sampleRate: Number(t.sampleRate) || 0,
      bitDepth: Number(t.bitDepth) || 0,
      channels: Number(t.channels) || 0,
      codec: cleanText(t.codec || ''),
      container: cleanText(t.container || ''),
      lossless: !!t.lossless,
      dsd: DSD_EXTS.has('.' + ext),
      master: MASTER_EXTS.has('.' + ext),
      year: Number(t.year) || 0,
      genre: cleanText(t.genre || ''),
      trackNo: Number(t.trackNo) || 0,
      trackOf: Number(t.trackOf) || 0,
      discNo: Number(t.discNo) || 0,
      discOf: Number(t.discOf) || 0,
      composer: cleanText(t.composer || ''),
      lyricist: cleanText(t.lyricist || ''),
      publisher: cleanText(t.publisher || ''),
      hasLyric: !!ly.lrc,
      lyricSource,
      matchSource: t.match && t.match.source ? t.match.source : null,
      matchMeta,
      fromName: !!t.fromName,
      metaVersion: Number(t.metaVersion) || 0,
      replayGainDb: (t.replayGainDb !== null && t.replayGainDb !== undefined && t.replayGainDb !== '' && Number.isFinite(Number(t.replayGainDb))) ? Number(t.replayGainDb) : null,
      loudnessLufs: (t.loudnessLufs !== null && t.loudnessLufs !== undefined && t.loudnessLufs !== '' && Number.isFinite(Number(t.loudnessLufs))) ? Number(t.loudnessLufs) : null,
      loudnessMeasuredAt: Number(t.loudnessMeasuredAt) || 0,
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
    let replayGainDb = 0;
    let hasReplayGain = false;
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
        // v2 第二阶段：优先读取 ReplayGain 标签（track gain，缺失时退回 album gain）
        const rgTrack = Number(common.replaygain_track_gain && common.replaygain_track_gain.dB);
        const rgAlbum = Number(common.replaygain_album_gain && common.replaygain_album_gain.dB);
        const rgRatio = Number(common.replaygain_track_gain_ratio);
        const rg = Number.isFinite(rgTrack) ? rgTrack
          : (Number.isFinite(rgAlbum) ? rgAlbum
            : (Number.isFinite(rgRatio) && rgRatio > 0 ? 20 * Math.log10(rgRatio) : NaN));
        if (Number.isFinite(rg) && Math.abs(rg) <= 40) { replayGainDb = Math.round(rg * 100) / 100; hasReplayGain = true; }
      }
    } catch { /* 标签解析失败仍保留文件 */ }

    const nameInfo = parseFileName(filePath);
    // v5.39：music-metadata 解析不了 DSD 头时，自己读 DSF / DFF 头拿采样率与时长
    if (DSD_EXTS.has('.' + ext) && (!format.duration || !format.sampleRate || !format.numberOfChannels)) {
      try {
        const d = readDsdHeader(filePath);
        if (d) {
          if (!format.sampleRate && d.sampleRate) format.sampleRate = d.sampleRate;
          if (!format.duration && d.duration) format.duration = d.duration;
          if (!format.numberOfChannels && d.channels) format.numberOfChannels = d.channels;
          format.lossless = true;
        }
      } catch { /* ignore */ }
    }
    const taggedTitle = cleanTitleText(common.title);
    const artistList = Array.isArray(common.artists) ? common.artists.filter(Boolean) : [];
    let taggedArtist = cleanText(common.artist || artistList.join(' / ') || common.albumartist);
    if (RE_GENERIC_ARTIST.test(taggedArtist)) taggedArtist = '';
    const normKey = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '');
    const title = taggedTitle || nameInfo.title || cleanTitleText(fileName) || fileName;
    let artist = taggedArtist || nameInfo.artist || '';
    let fromFilename = !taggedArtist && !!nameInfo.artist;
    // 文件名常见两种顺序：「歌手 - 歌名」或「歌名 - 歌手（- 下载站编号）」。
    // 若标签里已有歌名，而文件名解析出的“歌手”恰好就是歌名本身，则说明顺序反了，取另一段作为歌手。
    if (!taggedArtist && nameInfo.artist && nameInfo.title && taggedTitle && normKey(nameInfo.artist) === normKey(taggedTitle) && normKey(nameInfo.title) !== normKey(taggedTitle)) {
      artist = nameInfo.title;
      fromFilename = true;
    }
    if (RE_GENERIC_ARTIST.test(artist)) artist = '';
    // v5.38：歌名/歌手来自文件名（「A - B」先后顺序不确定），匹配时可对调重试
    const fromName = !taggedTitle || fromFilename;
    const album = cleanText(common.album);
    const albumArtist = cleanText(common.albumartist);
    const year = firstYear(common.year) || firstYear(common.date) || firstYear(common.originaldate);
    const genre = joinTagList(common.genre);
    const trackNo = Math.max(0, Number(common.track && common.track.no) || 0);
    const trackOf = Math.max(0, Number(common.track && common.track.of) || 0);
    const rawDiscNo = Math.max(0, Number(common.disk && common.disk.no) || 0);
    const discOf = Math.max(0, Number(common.disk && common.disk.of) || 0);
    const discNo = (rawDiscNo > 1 || discOf > 0) ? rawDiscNo : 0;
    const composer = joinTagList(common.composer);
    const lyricist = joinTagList(common.lyricist || common.lyric);
    const publisher = joinTagList(common.publisher || common.label);
    const channels = Math.max(0, Number(format.numberOfChannels) || 0);
    const bitDepth = Math.max(0, Number(format.bitsPerSample) || (DSD_EXTS.has('.' + ext) ? 1 : 0));
    const codec = cleanText(format.codec || format.encoding || '');
    const container = cleanText(format.container || ext.toUpperCase());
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
    const track = {
      uid,
      id,
      platform: 'local',
      local: true,
      title,
      artist,
      album,
      albumArtist,
      duration,
      filePath,
      fileName,
      fromName,
      ext,
      size: st.size,
      mtimeMs: st.mtimeMs,
      bitrate,
      sampleRate,
      bitDepth,
      channels,
      codec,
      container,
      lossless: !!format.lossless || MASTER_EXTS.has('.' + ext) || DSD_EXTS.has('.' + ext),
      year,
      genre,
      trackNo,
      trackOf,
      discNo,
      discOf,
      composer,
      lyricist,
      publisher,
      coverFile,
      coverSource,
      lyricSource,
      match: matchMeta,
      replayGainDb: hasReplayGain ? replayGainDb : null,
      loudnessLufs: sameFile && old && Number.isFinite(Number(old.loudnessLufs)) ? Number(old.loudnessLufs) : null,
      loudnessMeasuredAt: sameFile && old ? Number(old.loudnessMeasuredAt) || 0 : 0,
      metaVersion: TRACK_META_VERSION,
      addedAt: old && old.addedAt ? old.addedAt : Date.now(),
      updatedAt: Date.now(),
    };
    // 文件没变时沿用的旧匹配结果：如果新解析出的标签仍缺歌手/专辑，用匹配元数据补全
    if (matchMeta && (!track.artist || track.fromName || !track.album)) this._migrateTrack(track);
    return track;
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
    const results = new Array(files.length);
    let reused = 0;
    let parsed = 0;
    let doneCount = 0;
    let cursor = 0;
    // v5.61：扫描读取标签的并发跟随资源调度器（从容时最多 4 路，偏忙时降到 1 路，避免主线程长时间打满）
    const scanLimit = Math.max(1, Math.min(4, this.governor ? this.governor.limit('metadata') || 1 : 2));
    const scanWorker = async () => {
      while (true) {
        const i = cursor++;
        if (i >= files.length) return;
        const fp = files[i];
        let st = null;
        try { st = await fsp.stat(fp); } catch { continue; }
        const old = oldByPath.get(fp.toLowerCase());
        let track = null;
        if (old && old.metaVersion === TRACK_META_VERSION && old.size === st.size && Math.abs(Number(old.mtimeMs) - st.mtimeMs) < 2 && fs.existsSync(old.filePath)) {
          track = old;
          reused++;
        } else {
          try {
            track = await this.buildTrack(fp, st, old);
            parsed++;
          } catch { track = null; }
        }
        results[i] = track || null;
        doneCount++;
        if (doneCount % 2 === 0 || doneCount === files.length) {
          setProg({ phase: 'parse', done: doneCount, total: files.length, current: path.basename(fp) });
          await new Promise((r) => setImmediate(r));
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(scanLimit, files.length || 1) }, scanWorker));
    const next = [];
    for (const track of results) {
      if (track && !seenIds.has(track.uid)) {
        seenIds.add(track.uid);
        next.push(track);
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

  _matchLimit() {
    if (!this.governor) return MATCH_CONCURRENCY;
    const lim = Number(this.governor.limit('match'));
    if (!Number.isFinite(lim)) return MATCH_CONCURRENCY;
    return Math.max(0, Math.min(MATCH_CONCURRENCY, lim));
  }

  /** v5.61：资源等级恢复后由主进程唤醒排队的封面 / 歌词匹配 */
  kickMatch() {
    if (this._matching) this._pumpMatch();
  }

  /** v5.61：内存偏忙时释放文件夹封面查找缓存 */
  trimCaches() {
    try { if (this._folderCoverCache) this._folderCoverCache.clear(); } catch { /* ignore */ }
  }

  _pumpMatch() {
    const matchLimit = this._matchLimit();
    if (matchLimit <= 0) return;
    while (this._active < matchLimit && this._queue.length) {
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
        album: t.album || '',
        duration: Number(t.duration) || 0,
        needCover,
        needLyric,
        // 歌名/歌手顺序不确定（文件名或标签把两者写反）时，第一次不够理想就对调重试
        swapFallback: true,
      });
      // 对调后结果更好，或本地歌名/歌手来自文件名猜测：直接用平台干净元数据校正（避免标题里带文件名分隔符或脏前缀）
      const mm = res && (res.meta || res.source);
      if (mm && mm.title) {
        const score = Number(mm.score != null ? mm.score : (res.source && res.source.score)) || 0;
        const mt = cleanTitleText(mm.title);
        const ma = cleanText(mm.artist);
        const mal = cleanText(mm.album);
        const nameOnly = !!t.fromName || !t.artist;
        if (mt && (nameOnly || res.swapped || (score >= 0.8 && isNoisyTitle(t.title)))) {
          t.title = mt;
          if (ma) t.artist = ma;
          t.fromName = false;
        } else if (res.swapped && t.title && t.artist) {
          const tmp = t.title;
          t.title = t.artist;
          t.artist = tmp;
        }
        if (!t.artist && ma) t.artist = ma;
        if (!t.album && mal && score >= 0.55) t.album = mal;
        if ((!t.duration || Number(t.duration) <= 0) && Number(mm.duration) > 0) t.duration = Math.round(Number(mm.duration));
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
      meta: (res && res.meta) || null,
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

  /** v2 第二阶段：缓存本地曲目后台测算的近似积分响度（LUFS），不阻塞列表与启动 */
  setLoudness(uid, lufs) {
    const t = this._track(uid);
    if (!t) return null;
    const n = Number(lufs);
    if (!Number.isFinite(n) || n > 0 || n < -80) return this.publicTrack(t);
    const prev = Number(t.loudnessLufs);
    if (Number.isFinite(prev) && Math.abs(prev - n) < 0.25 && t.loudnessMeasuredAt) return this.publicTrack(t);
    t.loudnessLufs = Math.round(n * 10) / 10;
    t.loudnessMeasuredAt = Date.now();
    t.updatedAt = Date.now();
    this.saveSoon();
    const pub = this.publicTrack(t);
    this._emit('update', pub);
    return pub;
  }

  findTrack(uid) {
    const t = this._track(uid);
    return t ? this.publicTrack(t) : null;
  }
}

module.exports = { LocalLibrary, AUDIO_EXTS };