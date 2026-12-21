'use strict';

/**
 * v5.71：一键更新
 *  - 设置 → 关于只保留一个「检查并更新」：联网读取 GitHub 最新 Release 的清单，
 *    自动下载完整安装包、校验 SHA-256，退出当前进程后静默覆盖安装并自动重新启动。
 *  - 不再需要「热补丁」或手动下载安装包；旧版本遗留的 hotpatch 覆盖层会在启动时清理，
 *    保证升级后一定运行安装包内的新版本界面。
 *  - 下载进度通过 onState 回调实时推给渲染层。
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const DEFAULT_REPO = 'janey233/Fairy-Music';

function cmpVer(a, b) {
  const pa = String(a || '0').split(/[.\-+]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b || '0').split(/[.\-+]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function psQuote(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

class Updater {
  constructor({ store, userData, appVersion, onWillRestart, onState }) {
    this.store = store;
    this.appVersion = appVersion;
    this.onWillRestart = onWillRestart || (() => {});
    this.onState = onState || (() => {});
    this.hotRoot = path.join(userData, 'hotpatch');
    this.state = { status: 'idle', message: '', latest: null, hasUpdate: false, error: '', progress: 0 };
    this.remote = null;
    this.lastEmit = 0;
    this.cleanupLegacyHotpatch();
  }

  /** v5.71：不再支持热补丁覆盖层，清掉历史遗留目录，避免旧界面盖住新安装包 */
  cleanupLegacyHotpatch() {
    try {
      if (fs.existsSync(this.hotRoot)) fs.rmSync(this.hotRoot, { recursive: true, force: true });
    } catch { /* ignore */ }
  }

  overlayDir() {
    return '';
  }

  patchInfo() {
    return null;
  }

  feedValue() {
    const s = this.store.get('settings') || {};
    const v = String(s.updateFeed || '').trim();
    return v || DEFAULT_REPO;
  }

  feedCandidates(input) {
    const v = String(input == null ? this.feedValue() : input).trim();
    if (!v) return [];
    if (/^[\w.-]+\/[\w.-]+$/.test(v)) {
      return [
        `https://cdn.jsdelivr.net/gh/${v}@main/release/manifest.json`,
        `https://raw.githubusercontent.com/${v}/main/release/manifest.json`,
        `https://raw.githubusercontent.com/${v}/master/release/manifest.json`,
        `https://github.com/${v}/releases/latest/download/manifest.json`,
      ];
    }
    if (!/^https?:\/\//i.test(v)) return [];
    return [v];
  }

  info() {
    return {
      version: this.appVersion,
      feed: this.feedValue(),
      remote: this.remote,
      state: { ...this.state },
    };
  }

  emit(force) {
    const now = Date.now();
    if (!force && now - this.lastEmit < 180) return;
    this.lastEmit = now;
    try { this.onState(this.info()); } catch { /* ignore */ }
  }

  setState(patch, forceEmit) {
    this.state = { ...this.state, ...patch };
    this.emit(!!forceEmit);
    return this.info();
  }

  async fetchJson(url, accept) {
    const r = await fetch(url, {
      headers: { 'User-Agent': 'FairyMusic-Updater', Accept: accept || 'application/json, */*' },
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw new Error(`更新清单读取失败（HTTP ${r.status}）`);
    return r.json();
  }

  /** 通过 GitHub API 读取最新 Release（api.github.com 在 github.com 受限的网络里也能访问） */
  async fetchReleaseViaApi(repo) {
    const rel = await this.fetchJson(`https://api.github.com/repos/${repo}/releases/latest`, 'application/vnd.github+json');
    const assets = Array.isArray(rel.assets) ? rel.assets : [];
    const manifestAsset = assets.find((a) => /^manifest\.json$/i.test(String(a.name || '')));
    let raw = null;
    if (manifestAsset && manifestAsset.url) {
      try { raw = await this.fetchJson(manifestAsset.url, 'application/octet-stream'); } catch { raw = null; }
    }
    const pick = (re) => assets.find((a) => re.test(String(a.name || ''))) || null;
    const setupAsset = pick(/Setup.*x64\.exe$/i) || pick(/Setup.*\.exe$/i) || pick(/\.exe$/i);
    const releaseVersion = String(rel.tag_name || rel.name || '').replace(/^v/i, '');
    const feedUrl = `https://github.com/${repo}/releases/latest/download/manifest.json`;
    let norm;
    if (raw) {
      raw.version = String(raw.version || releaseVersion || '').trim();
      raw.notes = raw.notes || String(rel.body || '').slice(0, 4000);
      raw.publishedAt = raw.publishedAt || String(rel.published_at || '');
      if (!raw.installerUrl && setupAsset) raw.installerUrl = setupAsset.name;
      if (!raw.installerSha256 && setupAsset && setupAsset.digest) {
        raw.installerSha256 = String(setupAsset.digest).replace(/^sha256:/i, '');
      }
      norm = this.normalizeManifest(raw, feedUrl);
    } else {
      if (!/^\d+(\.\d+){0,3}/.test(releaseVersion)) throw new Error('发布记录缺少版本号');
      if (!setupAsset) throw new Error('最新发布里没有找到安装包');
      norm = this.normalizeManifest({
        version: releaseVersion,
        notes: String(rel.body || '').slice(0, 4000),
        publishedAt: String(rel.published_at || ''),
        installerUrl: setupAsset.name,
        installerSha256: setupAsset.digest ? String(setupAsset.digest).replace(/^sha256:/i, '') : '',
      }, feedUrl);
    }
    // 资产地址统一改为 api.github.com 的 asset 接口，下载时带 Accept: application/octet-stream（走 API 域名，不依赖 github.com 直连）
    const toApi = (url) => {
      if (!url) return '';
      let name = '';
      try { name = decodeURIComponent(new URL(url, feedUrl).pathname.split('/').pop() || ''); } catch { name = ''; }
      const a = assets.find((x) => String(x.name || '') === name);
      return a && a.url ? a.url : url;
    };
    if (norm.installerUrl && !/^https?:\/\/api\.github\.com\//i.test(norm.installerUrl)) norm.installerUrl = toApi(norm.installerUrl);
    if (setupAsset && setupAsset.url) norm.installerUrl = setupAsset.url;
    if (!norm.installerSha256 && setupAsset && setupAsset.digest) norm.installerSha256 = String(setupAsset.digest).replace(/^sha256:/i, '').toLowerCase();
    norm.viaApi = true;
    return norm;
  }

  normalizeManifest(raw, feedUrl) {
    if (!raw || typeof raw !== 'object') throw new Error('更新清单格式不正确');
    const version = String(raw.version || '').trim();
    if (!/^\d+(\.\d+){0,3}/.test(version)) throw new Error('更新清单缺少版本号');
    const rawBase = new URL(feedUrl);
    // 相对安装包文件名始终按 GitHub Release 下载目录解析（即使清单来自 jsDelivr / raw）
    const ghMatch = String(feedUrl).match(/github\.com\/([^/]+)\/([^/]+)\//i)
      || String(feedUrl).match(/(?:jsdelivr\.net\/gh|raw\.githubusercontent\.com)\/([^/@]+)\/([^/@]+)/i);
    const base = ghMatch ? new URL(`https://github.com/${ghMatch[1]}/${ghMatch[2]}/releases/latest/download/`) : rawBase;
    const abs = (u) => {
      const s = String(u || '').trim();
      if (!s) return '';
      try { return new URL(s, base).toString(); } catch { return s; }
    };
    return {
      version,
      notes: String(raw.notes || raw.changelog || '').slice(0, 4000),
      publishedAt: String(raw.publishedAt || ''),
      installerUrl: abs(raw.installerUrl || (raw.installer && raw.installer.url) || ''),
      installerSha256: String(raw.installerSha256 || (raw.installer && raw.installer.sha256) || '').toLowerCase(),
      feedUrl,
    };
  }

  async check(input) {
    const rawFeed = String(input == null ? this.feedValue() : input).trim();
    const feeds = this.feedCandidates(rawFeed);
    if (!feeds.length) {
      return this.setState({ status: 'nofeed', message: '还没有配置更新源：填写清单地址或 GitHub 仓库（owner/repo）', error: '', latest: null, hasUpdate: false }, true);
    }
    this.setState({ status: 'checking', message: '正在联网检索最新版本…', error: '', hasUpdate: false, progress: 0 }, true);
    let lastErr = null;
    const applyRemote = (remote) => {
      this.remote = remote;
      const hasUpdate = cmpVer(remote.version, this.appVersion) > 0;
      const msg = hasUpdate ? `发现新版本 v${remote.version}` : '当前已是最新版本';
      return this.setState({ status: hasUpdate ? 'available' : 'latest', message: msg, error: '', latest: remote, hasUpdate }, true);
    };
    if (/^[\w.-]+\/[\w.-]+$/.test(rawFeed)) {
      try { return applyRemote(await this.fetchReleaseViaApi(rawFeed)); } catch (err) { lastErr = err; }
    }
    for (const url of feeds) {
      try {
        const raw = await this.fetchJson(url);
        return applyRemote(this.normalizeManifest(raw, url));
      } catch (err) {
        lastErr = err;
      }
    }
    const msg = (lastErr && lastErr.message) || '检查更新失败';
    return this.setState({ status: 'error', message: '检查更新失败', error: msg, hasUpdate: false }, true);
  }

  /** 一键更新：自动检查 → 下载完整安装包 → 校验 → 退出后静默覆盖安装并重启 */
  async autoUpdate(input) {
    await this.check(input);
    if (this.state.status === 'latest') return this.setState({ message: '当前已是最新版本' }, true);
    if (this.state.status !== 'available' || !this.remote) return this.info();
    return this.downloadAndInstall();
  }

  async downloadAndInstall() {
    const remote = this.remote;
    if (!remote || !remote.installerUrl) {
      return this.setState({ status: 'error', message: '更新失败', error: '最新发布里没有找到完整安装包', hasUpdate: true }, true);
    }
    const verSafe = String(remote.version || 'latest').replace(/[^\w.\-]/g, '_');
    try {
      const dir = path.join(os.tmpdir(), 'FairyMusic-Update');
      await fsp.mkdir(dir, { recursive: true });
      const exe = path.join(dir, `Fairy-Music-Setup-${verSafe}-x64.exe`);
      for (const f of [exe, `${exe}.download`]) { try { await fsp.rm(f, { force: true }); } catch { /* ignore */ } }
      this.setState({ status: 'downloading', message: `正在下载 v${remote.version} 安装包…`, error: '', progress: 0, hasUpdate: true }, true);
      let lastPct = -1;
      await this.download(remote.installerUrl, exe, remote.installerSha256 || '', (got, total) => {
        const pct = total > 0 ? Math.min(99, Math.round((got / total) * 100)) : 0;
        if (pct !== lastPct) {
          lastPct = pct;
          this.state = { ...this.state, progress: pct };
          this.emit(false);
        }
      });
      try {
        const st = await fsp.stat(exe);
        if (!st.size || st.size < 1024 * 1024) throw new Error('安装包文件异常');
      } catch (e) { throw new Error('安装包下载不完整'); }
      this.setState({ status: 'installing', message: '下载完成，正在启动安装器…', error: '', progress: 100 }, true);
      await this.launchSilentInstaller(exe);
      this.setState({ status: 'installing', message: '下载完成，正在自动安装并重启…', error: '', progress: 100 }, true);
      setTimeout(() => { try { this.onWillRestart(); } catch { /* ignore */ } }, 650);
      return this.info();
    } catch (err) {
      return this.setState({ status: 'error', message: '更新失败', error: (err && err.message) || '未知错误', progress: 0 }, true);
    }
  }

  /** 解析系统自带 PowerShell 绝对路径（不依赖 PATH；精简环境或非标准 PATH 下也能找到） */
  resolvePowerShell() {
    const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
    const candidates = [
      path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      path.join(root, 'Sysnative', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'pwsh.exe'),
    ];
    for (const p of candidates) { try { if (fs.existsSync(p)) return p; } catch { /* ignore */ } }
    return '';
  }

  /** 释放当前进程后再运行静默安装器，安装完成后自动拉起新版本（独立 PowerShell 脚本，不依赖当前进程存活） */
  launchSilentInstaller(exe) {
    return new Promise((resolve, reject) => {
      const appExe = process.execPath;
      const appDir = path.dirname(appExe);
      const pid = process.pid;
      const logFile = path.join(path.dirname(exe), 'update.log');
      const ps = this.resolvePowerShell();
      if (!ps) { reject(new Error('未找到系统 PowerShell，无法启动安装器')); return; }
      const script = [
        `$ErrorActionPreference = 'SilentlyContinue'`,
        `Wait-Process -Id ${pid} -Timeout 90`,
        `Start-Sleep -Milliseconds 450`,
        `$instArgs = @('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/CLOSEAPPLICATIONS','/FORCECLOSEAPPLICATIONS','/SP-')`,
        `$p = Start-Process -FilePath ${psQuote(exe)} -ArgumentList $instArgs -PassThru -Wait -WindowStyle Hidden`,
        `try { Add-Content -LiteralPath ${psQuote(logFile)} -Value ("installed=" + $p.ExitCode + " at=" + (Get-Date -Format o)) -Encoding UTF8 } catch {}`,
        `Start-Sleep -Milliseconds 600`,
        `if (Test-Path -LiteralPath ${psQuote(appExe)}) { Start-Process -FilePath ${psQuote(appExe)} -WorkingDirectory ${psQuote(appDir)} }`,
        `else { Remove-Item -LiteralPath ${psQuote(exe)} -Force }`,
      ].join('\r\n');
      const encoded = Buffer.from(script, 'utf16le').toString('base64');
      const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
      // 子进程补全系统目录，避免宿主环境 PATH 被裁剪时系统命令不可用
      const envPath = [path.dirname(ps), path.join(root, 'System32'), root, process.env.PATH || ''].join(';');
      let settled = false;
      let child;
      try {
        child = spawn(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
          env: { ...process.env, PATH: envPath, Path: envPath },
        });
      } catch (err) {
        reject(new Error('无法启动更新脚本：' + ((err && err.message) || err)));
        return;
      }
      child.once('error', (err) => {
        if (settled) return;
        settled = true;
        reject(new Error('无法启动更新脚本：' + ((err && err.message) || err)));
      });
      child.once('spawn', () => {
        if (settled) return;
        settled = true;
        try { child.unref(); } catch { /* ignore */ }
        resolve(true);
      });
    });
  }

  async download(url, file, expectedSha, onProgress) {
    let r = null;
    let lastErr = null;
    // GitHub API asset 可能因 302 或限流失败，依次尝试原始地址与 api 资产地址
    const candidates = [url];
    for (const u of candidates) {
      try {
        r = await fetch(u, {
          // 必须精确使用 application/octet-stream：附带 */* 时 GitHub API 会返回 JSON 元数据而不是 302 重定向到安装包
          headers: { 'User-Agent': 'FairyMusic-Updater', Accept: 'application/octet-stream' },
          redirect: 'follow',
          signal: AbortSignal.timeout(600000),
        });
        if (r.ok && r.body) break;
        lastErr = new Error(`下载失败（HTTP ${r.status}）`);
        r = null;
      } catch (err) { lastErr = err; r = null; }
    }
    if (!r || !r.body) throw lastErr || new Error('下载失败');
    const total = Number(r.headers.get('content-length') || 0);
    const hash = crypto.createHash('sha256');
    const tmp = `${file}.download`;
    const out = fs.createWriteStream(tmp);
    let got = 0;
    const reader = r.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        got += value.byteLength;
        hash.update(value);
        if (!out.write(Buffer.from(value.buffer, value.byteOffset, value.byteLength))) {
          await new Promise((res) => out.once('drain', res));
        }
        if (onProgress) onProgress(got, total);
      }
    } catch (err) {
      try { out.destroy(); await fsp.rm(tmp, { force: true }); } catch { /* ignore */ }
      throw err;
    }
    await new Promise((res) => out.end(res));
    const sha = hash.digest('hex');
    if (expectedSha && sha !== expectedSha) {
      try { await fsp.rm(tmp, { force: true }); } catch { /* ignore */ }
      throw new Error('安装包校验失败（sha256 不匹配），已取消更新');
    }
    try { await fsp.rm(file, { force: true }); } catch { /* ignore */ }
    await fsp.rename(tmp, file);
    return { sha, size: got };
  }
}

module.exports = { Updater, cmpVer };