'use strict';
/* ======================================================================
 * Fairy Music 诊断日志（主进程）
 *  - 轻量滚动日志：<userData>/logs/fairy.log，单文件 2MB，最多保留 3 个轮转备份
 *  - 全量脱敏：Cookie / MUSIC_U / Authorization / token / password 等字段值，
 *    以及个人绝对路径中的用户名（如 C:\Users\y -> <USER>）
 *  - 极简 ZIP 打包器（仅用 Node 内置 zlib.deflateRawSync 与手写 CRC32）
 *  - 仅依赖 node:fs / node:path / node:os / node:zlib，无第三方依赖
 * ====================================================================== */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const zlib = require('node:zlib');

const MAX_LOG_BYTES = 2 * 1024 * 1024;
const MAX_BACKUPS = 3;
const LOG_FILE = 'fairy.log';
const MAX_ARGS_CHARS = 12000;

const SECRET_KEY_SRC = 'cookie|set-cookie|music_u|music_a|authorization|proxy-authorization|token|access_token|refresh_token|id_token|password|passwd|pwd|secret|client_secret|credential|credentials|sessionid|session_id|sid_tt|csrf|csrf_token|api_key|apikey|enckey|encseckey|signature';
const SECRET_PAIR_RE = new RegExp(
  '(^|[^A-Za-z0-9_])(["\']?)(' + SECRET_KEY_SRC + ')\\2(\\s*[:=]\\s*)("[^"]*"|\'[^\']*\'|[^\\s,;&}\\]]+)',
  'gi'
);
const SECRET_HEADER_RE = /\b(Cookie|Set-Cookie|Authorization|Proxy-Authorization)\s*:\s*[^\r\n]+/gi;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 强脱敏：抹掉敏感字段值、Bearer token、Cookie 头，以及个人绝对路径中的用户名。
 * 所有写入磁盘前的内容都必须经过本函数。
 */
function redactText(input, opts) {
  if (input == null) return '';
  let s = String(input);
  const home = opts && opts.homedir ? String(opts.homedir) : (() => { try { return os.homedir(); } catch { return ''; } })();

  // 1) 先处理完整敏感头（Cookie / Authorization 等整行抹掉）
  s = s.replace(SECRET_HEADER_RE, '$1: <REDACTED>');
  s = s.replace(BEARER_RE, 'Bearer <REDACTED>');

  // 2) key=value / "key": "value" 形式的敏感字段值
  s = s.replace(SECRET_PAIR_RE, (m, pre, q, key, sep) => `${pre}${q}${key}${q}${sep}"<REDACTED>"`);

  // 3) 显式当前用户主目录（Windows 反斜杠 / 正斜杠，POSIX）
  if (home && home.length > 2) {
    const variants = Array.from(new Set([
      home,
      home.replace(/\\/g, '/'),
      home.replace(/\//g, '\\'),
    ])).sort((a, b) => b.length - a.length);
    for (const v of variants) {
      try { s = s.replace(new RegExp(escapeRegExp(v), 'gi'), '<USER>'); } catch { /* ignore */ }
    }
  }

  // 4) 通用个人路径用户名：C:\Users\y / C:/Users/y / Documents and Settings / /home/alice / /Users/alice
  s = s.replace(/[A-Za-z]:[\\/](?:Users|Documents and Settings)[\\/][^\\/\s"'<>]+/gi, '<USER>');
  s = s.replace(/\/(?:home|Users)\/[^/\s"'<>]+/g, '<USER>');

  // 5) URL 中编码过的用户目录（防止 encodeURI 之后漏网）
  s = s.replace(/[A-Za-z]%3A%5C(?:Users|Documents(?:%20| )and(?:%20| )Settings)%5C[^%\\/\s"'<>]+/gi, '<USER>');

  return s;
}

function isSecretKey(key) {
  return new RegExp('^(?:' + SECRET_KEY_SRC + ')$', 'i').test(String(key || ''));
}

/** 递归脱敏任意对象（带深度与循环保护），用于日志参数与诊断摘要 */
function redactValue(value, opts, depth, seen) {
  const d = depth || 0;
  const s = seen || new WeakSet();
  if (value == null) return value;
  if (typeof value === 'string') return redactText(value, opts);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return String(value);
  if (typeof value === 'function') return '[Function]';
  if (value instanceof Error) {
    return {
      name: value.name || 'Error',
      message: redactText(value.message || '', opts),
      code: value.code ? redactText(value.code, opts) : undefined,
      stack: redactText(value.stack || '', opts).slice(0, 6000),
    };
  }
  if (d >= 6) return '[MaxDepth]';
  if (Buffer.isBuffer(value)) return `[Buffer ${value.length}B]`;
  if (s.has(value)) return '[Circular]';
  s.add(value);
  try {
    if (Array.isArray(value)) {
      return value.slice(0, 80).map((v) => redactValue(v, opts, d + 1, s));
    }
    if (value instanceof Map) {
      const out = {};
      let n = 0;
      for (const [k, v] of value) {
        if (n++ >= 80) break;
        out[String(k)] = isSecretKey(k) ? '<REDACTED>' : redactValue(v, opts, d + 1, s);
      }
      return out;
    }
    if (value instanceof Set) return Array.from(value).slice(0, 80).map((v) => redactValue(v, opts, d + 1, s));
    const out = {};
    for (const k of Object.keys(value)) {
      if (isSecretKey(k)) out[k] = '<REDACTED>';
      else out[k] = redactValue(value[k], opts, d + 1, s);
    }
    return out;
  } finally {
    s.delete(value);
  }
}

function safeStringify(v, opts) {
  try {
    const seen = new WeakSet();
    const str = JSON.stringify(v, (k, val) => {
      if (typeof val === 'object' && val !== null) {
        if (seen.has(val)) return '[Circular]';
        seen.add(val);
      }
      return val;
    });
    return redactText(str == null ? String(v) : str, opts);
  } catch {
    return redactText(String(v), opts);
  }
}

class DiagLog {
  constructor(dir, opts) {
    const o = opts || {};
    this.dir = dir;
    this.fileName = o.fileName || LOG_FILE;
    this.maxBytes = Math.max(64 * 1024, Number(o.maxBytes) || MAX_LOG_BYTES);
    this.backups = o.backups == null ? MAX_BACKUPS : Math.max(0, Number(o.backups) || 0);
    this.homedir = o.homedir || '';
    this._installed = false;
    this._onUncaught = null;
    this._onRejection = null;
    this.ensureDir();
  }

  ensureDir() {
    try { fs.mkdirSync(this.dir, { recursive: true }); } catch { /* ignore */ }
  }

  logPath() { return path.join(this.dir, this.fileName); }
  backupPath(n) { return this.logPath() + '.' + n; }

  _size() {
    try { return fs.statSync(this.logPath()).size; } catch { return 0; }
  }

  _rotate() {
    try {
      for (let i = this.backups; i >= 1; i--) {
        const src = i === 1 ? this.logPath() : this.backupPath(i - 1);
        const dst = this.backupPath(i);
        if (fs.existsSync(src)) {
          try { fs.rmSync(dst, { force: true }); } catch { /* ignore */ }
          fs.renameSync(src, dst);
        }
      }
    } catch { /* ignore */ }
    // 若仍有超限旧文件，直接丢失最旧的，保证最多 backups 个备份
    try {
      const re = new RegExp('^' + escapeRegExp(this.fileName) + '\\.(\\d+)$');
      const extra = fs.readdirSync(this.dir)
        .map((f) => { const m = f.match(re); return m ? { f, n: Number(m[1]) } : null; })
        .filter(Boolean)
        .sort((a, b) => b.n - a.n);
      extra.forEach((x) => { if (x.n > this.backups) { try { fs.rmSync(path.join(this.dir, x.f), { force: true }); } catch { /* ignore */ } } });
    } catch { /* ignore */ }
  }

  _append(line) {
    try {
      this.ensureDir();
      const text = redactText(line, { homedir: this.homedir });
      const buf = Buffer.from(text + '\n', 'utf8');
      if (this._size() + buf.length > this.maxBytes) this._rotate();
      fs.appendFileSync(this.logPath(), buf);
    } catch { /* 日志失败绝不影响主流程 */ }
  }

  log(level, event, data) {
    const ts = new Date().toISOString();
    let tail = '';
    if (data !== undefined) {
      if (typeof data === 'string') tail = ' ' + redactText(data, { homedir: this.homedir });
      else tail = ' ' + safeStringify(redactValue(data, { homedir: this.homedir }), { homedir: this.homedir });
    }
    const cleanEvent = redactText(String(event || ''), { homedir: this.homedir });
    let line = `[${ts}] [${String(level || 'INFO').toUpperCase()}] ${cleanEvent}${tail}`;
    if (line.length > MAX_ARGS_CHARS) line = line.slice(0, MAX_ARGS_CHARS) + '…[truncated]';
    this._append(line);
  }

  info(event, data) { this.log('INFO', event, data); }
  warn(event, data) { this.log('WARN', event, data); }
  error(event, data) { this.log('ERROR', event, data); }

  /** 最近日志文件：当前文件 + 轮转备份（按从新到旧），内容再次脱敏 */
  readRecentLogs(maxTotalBytes) {
    const limit = Math.max(128 * 1024, Number(maxTotalBytes) || 6 * 1024 * 1024);
    const names = [];
    for (let i = this.backups; i >= 1; i--) names.push(`${this.fileName}.${i}`);
    names.push(this.fileName);
    const files = [];
    let total = 0;
    for (const name of names) {
      const fp = path.join(this.dir, name);
      let raw = '';
      try {
        const st = fs.statSync(fp);
        if (!st.isFile()) continue;
        raw = fs.readFileSync(fp, 'utf8');
      } catch { continue; }
      const redacted = redactText(raw, { homedir: this.homedir });
      const buf = Buffer.from(redacted, 'utf8');
      if (total + buf.length > limit) {
        const remain = Math.max(0, limit - total);
        if (remain <= 0) break;
        const slice = Buffer.from(redacted).subarray(0, remain);
        files.push({ name: `logs/${name}`, data: slice });
        total += slice.length;
        break;
      }
      files.push({ name: `logs/${name}`, data: buf });
      total += buf.length;
    }
    return files;
  }

  /**
   * 捕获主进程 uncaughtException / unhandledRejection 并写堆栈摘要。
   * 不改变原有进程存活策略：若安装前没有其它监听器（Node/Electron 默认会退出或弹错），
   * 记录后移除自身监听器并重新抛出，保持原有行为。
   */
  installProcessHandlers() {
    if (this._installed) return;
    this._installed = true;
    const hadUncaught = process.listenerCount('uncaughtException') > 0;
    const hadRejection = process.listenerCount('unhandledRejection') > 0;

    this._onUncaught = (err) => {
      this.error('process.uncaughtException', err instanceof Error ? err : { message: String(err) });
      if (!hadUncaught) {
        try { process.removeListener('uncaughtException', this._onUncaught); } catch { /* ignore */ }
        setImmediate(() => { throw err; });
      }
    };
    this._onRejection = (reason) => {
      this.error('process.unhandledRejection', reason instanceof Error ? reason : { message: String(reason) });
      if (!hadRejection) {
        setImmediate(() => {
          throw (reason instanceof Error ? reason : new Error('[unhandledRejection] ' + String(reason)));
        });
      }
    };
    process.on('uncaughtException', this._onUncaught);
    process.on('unhandledRejection', this._onRejection);
  }

  uninstallProcessHandlers() {
    if (!this._installed) return;
    this._installed = false;
    try { process.removeListener('uncaughtException', this._onUncaught); } catch { /* ignore */ }
    try { process.removeListener('unhandledRejection', this._onRejection); } catch { /* ignore */ }
  }
}

/* ---------------- 极简 ZIP 打包器（deflateRawSync） ---------------- */
let CRC_TABLE = null;
function crc32(buf) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const d = date instanceof Date ? date : new Date();
  let y = d.getFullYear();
  if (y < 1980) y = 1980;
  const time = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((d.getSeconds() >> 1) & 0x1f);
  const day = (((y - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f);
  return { time, day };
}

/**
 * entries: [{ name: string, data: Buffer | string }]
 * 返回 ZIP Buffer。文件名使用 UTF-8（flag bit 11）；每个文件优先 deflate，压缩后未变小时 store。
 */
function buildZip(entries, date) {
  const dt = dosDateTime(date);
  const locals = [];
  const centrals = [];
  let offset = 0;
  let count = 0;
  for (const entry of entries || []) {
    const name = String((entry && entry.name) || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!name) continue;
    count++;
    const nameBuf = Buffer.from(name, 'utf8');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data == null ? '' : entry.data), 'utf8');
    const deflated = zlib.deflateRawSync(data, { level: 9 });
    const useDeflate = deflated.length < data.length;
    const body = useDeflate ? deflated : data;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(data);
    const flags = 0x0800; // UTF-8 文件名

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dt.time, 10);
    local.writeUInt16LE(dt.day, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(dt.time, 12);
    central.writeUInt16LE(dt.day, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);

    offset += local.length + nameBuf.length + body.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(count, 8);
  eocd.writeUInt16LE(count, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

function formatBytes(n) {
  n = Number(n) || 0;
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(2) + ' MB';
}

function defaultExportName(date) {
  const d = date instanceof Date ? date : new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `fairy-diag-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}.zip`;
}

/**
 * 生成诊断摘要文本。info 字段由主进程收集，全部经过脱敏。
 */
function buildSummaryText(info, opts) {
  const i = info || {};
  const lines = [
    'Fairy Music 诊断报告',
    '生成时间: ' + new Date().toISOString(),
    '应用版本: ' + (i.appVersion || ''),
    '运行环境: ' + (i.platform || process.platform) + ' ' + (i.arch || process.arch) + (i.isPackaged === false ? ' (开发模式)' : ''),
    '系统版本: ' + (i.osVersion || `${os.type()} ${os.release()}`),
    'CPU: ' + (i.cpuModel || ((os.cpus()[0] && os.cpus()[0].model) || '未知')) + ' (' + (i.cpuCores || os.cpus().length) + ' 线程)',
    '内存: 总计 ' + formatBytes(i.totalMem || os.totalmem()) + ' / 可用 ' + formatBytes(i.freeMem || os.freemem()),
    'Electron: ' + (i.electron || process.versions.electron || '') + ' / Chrome: ' + (i.chrome || process.versions.chrome || '') + ' / Node: ' + (i.node || process.versions.node || '') + ' / V8: ' + (i.v8 || process.versions.v8 || ''),
    '运行库指纹: ' + (i.runtimeFingerprint || '未知（开发模式或未发布清单）'),
    'GPU 策略: ' + (i.gpuFallback ? '已降级 / 软件渲染' : '硬件加速') + (i.gpuReason ? '（' + i.gpuReason + '）' : ''),
    '音频输出模式: ' + (i.audioOutputMode || '未知（未播放或尚未初始化）'),
    '已启用插件数: ' + (i.enabledPlugins == null ? '未知' : i.enabledPlugins),
    '主题: ' + (i.theme || '未知') + (i.themeColor ? ' / 主题色 ' + i.themeColor : ''),
    '',
    '说明: 本压缩包由 Fairy Music「设置 → 关于 → 导出诊断包」生成，包含最近滚动日志与系统概要。',
    '所有内容在写入前与打包前均经过脱敏：Cookie、MUSIC_U、Authorization、token、password 等敏感字段值已替换为 <REDACTED>，',
    '个人绝对路径中的用户名已替换为 <USER>。请勿在反馈中手动填写账号密码。',
  ];
  return redactText(lines.join('\n'), opts);
}

/**
 * 写出诊断 zip：logs + summary.txt + README.txt。
 * 返回 { path, bytes, entries }。
 */
function writeDiagnosticZip(outPath, log, summaryInfo, opts) {
  const o = opts || {};
  const date = o.date instanceof Date ? o.date : new Date();
  const redactOpts = { homedir: (log && log.homedir) || o.homedir || '' };
  const entries = [];
  const summary = buildSummaryText(summaryInfo, redactOpts);
  entries.push({ name: 'summary.txt', data: Buffer.from(summary + '\n', 'utf8') });
  const logFiles = log && typeof log.readRecentLogs === 'function' ? log.readRecentLogs(o.maxLogBytes || 6 * 1024 * 1024) : [];
  for (const f of logFiles) entries.push({ name: f.name, data: Buffer.from(redactText(f.data.toString('utf8'), redactOpts), 'utf8') });
  entries.push({
    name: 'README.txt',
    data: Buffer.from(
      'Fairy Music 诊断包\n\n' +
      'summary.txt 为系统、版本、GPU 策略与音频输出模式概要；logs/ 为最近的应用日志。\n' +
      '所有内容在打包前均已脱敏，不含 Cookie、MUSIC_U、Authorization、token、password 等敏感值，也不含带用户名的绝对路径。\n' +
      '提交 Issue 时请附上本压缩包，并说明问题发生时间与复现步骤。\n',
      'utf8'
    ),
  });
  const zip = buildZip(entries, date);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, zip);
  return { path: outPath, bytes: zip.length, entries: entries.map((e) => e.name) };
}

/** main.js 启动早期调用：创建日志、安装异常捕获并记录启动基础信息（保持 main.js 精简） */
function initMainDiagnostics(ctx, app) {
  try {
    ctx.diag = new DiagLog(path.join(app.getPath('userData'), 'logs'));
    ctx.diag.installProcessHandlers();
    ctx.diag.info('app.start', {
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      platform: process.platform,
      arch: process.arch,
    });
  } catch {
    ctx.diag = null;
  }
  return ctx.diag;
}

function logBootDone(ctx, app) {
  try {
    if (!ctx.diag) return;
    ctx.diag.info('boot.done', {
      version: app.getVersion(),
      bootMs: Date.now() - ctx.BOOT_START_MS,
      gpuFallback: !!(ctx.gpuFallbackActive || ctx.bootGpuFallback),
      gpuReason: ctx.bootGpuFallbackRec && ctx.bootGpuFallbackRec.reason ? ctx.bootGpuFallbackRec.reason : '',
      plugins: ctx.plugins && typeof ctx.plugins.list === 'function' ? ctx.plugins.list().filter((p) => p && p.enabled).length : 0,
    });
  } catch { /* ignore */ }
}

function noteUpdateState(ctx, info) {
  try {
    const st = info && info.state ? info.state : null;
    if (!st || !ctx.diag) return;
    const key = st.status + '|' + (st.error || '');
    if (ctx.lastUpdateLogStatus === key) return;
    ctx.lastUpdateLogStatus = key;
    ctx.diag.info('update.state', { status: st.status, error: st.error || '', latest: info.remote && info.remote.version, hasUpdate: !!st.hasUpdate });
  } catch { /* ignore */ }
}

module.exports = {
  DiagLog, initMainDiagnostics, logBootDone, noteUpdateState,
  redactText, redactValue, safeStringify, crc32, buildZip, buildSummaryText,
  writeDiagnosticZip, defaultExportName, formatBytes,
  MAX_LOG_BYTES, MAX_BACKUPS, LOG_FILE,
};