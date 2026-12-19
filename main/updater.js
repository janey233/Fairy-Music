'use strict';

/**
 * v5.36：热补丁 / 在线更新
 *  - 渲染层（HTML / CSS / JS / 图标）以「覆盖层」方式优先从 userData/hotpatch/current 读取，
 *    由本地 StreamServer 的 /app/ 路由提供；覆盖层没有的文件回落到安装包自带的 renderer。
 *  - 更新清单（manifest.json）由发布脚本 tools/make-hotpatch.mjs 生成，可放到 GitHub Releases 资产、
 *    raw.githubusercontent.com 或任意 https 地址；设置里填 owner/repo（优先 Release 资产）或清单 URL 即可。
 *  - 应用补丁 = 下载 zip → 校验 sha256 → 用系统自带 tar 解压 → 替换 current 目录 → 重启生效。
 *  - 主进程代码（main/*.js）不在热补丁范围内，需要走完整安装包更新。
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

function runTar(args) {
  return new Promise((resolve, reject) => {
    const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
    const p = spawn(tar, args, { windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => { err += String(d || ''); });
    p.on('error', (e) => reject(new Error(`无法调用解压程序：${e.message}`)));
    p.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`解压失败（tar exit ${code}）${err ? '：' + err.trim().slice(0, 160) : ''}`));
    });
  });
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

async function exists(p) {
  try { await fsp.access(p); return true; } catch { return false; }
}

class Updater {
  constructor({ store, userData, appVersion, onWillRestart }) {
    this.store = store;
    this.appVersion = appVersion;
    this.onWillRestart = onWillRestart || (() => {});
    this.hotRoot = path.join(userData, 'hotpatch');
    this.currentDir = path.join(this.hotRoot, 'current');
    this.metaFile = path.join(this.hotRoot, 'current.json');
    this.stagingDir = path.join(this.hotRoot, 'staging');
    this.state = { status: 'idle', message: '', latest: null, hasUpdate: false, error: '' };
    this.remote = null;
  }

  /** 覆盖层目录：没有装过热补丁时返回空字符串 */
  overlayDir() {
    try {
      if (fs.existsSync(path.join(this.currentDir, 'index.html'))) return this.currentDir;
    } catch { /* ignore */ }
    return '';
  }

  patchInfo() {
    const meta = readJson(this.metaFile);
    if (!meta || !this.overlayDir()) return null;
    return meta;
  }

  feedValue() {
    const s = this.store.get('settings') || {};
    const v = String(s.updateFeed || '').trim();
    return v || DEFAULT_REPO;
  }

  resolveFeed(input) {
    let v = String(input == null ? this.feedValue() : input).trim();
    if (!v) return '';
    if (/^[\w.-]+\/[\w.-]+$/.test(v)) {
      // GitHub 仓库简写 owner/repo：优先走最新 Release 的资产地址（raw.githubusercontent.com 在部分网络不可达）
      return `https://github.com/${v}/releases/latest/download/manifest.json`;
    }
    return v;
  }

  feedCandidates(input) {
    const v = String(input == null ? this.feedValue() : input).trim();
    if (!v) return [];
    if (/^[\w.-]+\/[\w.-]+$/.test(v)) {
      return [
        `https://github.com/${v}/releases/latest/download/manifest.json`,
        `https://raw.githubusercontent.com/${v}/main/release/manifest.json`,
        `https://raw.githubusercontent.com/${v}/master/release/manifest.json`,
      ];
    }
    if (!/^https?:\/\//i.test(v)) return [];
    return [v];
  }

  info() {
    return {
      version: this.appVersion,
      feed: this.feedValue(),
      patch: this.patchInfo(),
      remote: this.remote,
      state: { ...this.state },
    };
  }

  setState(patch) {
    this.state = { ...this.state, ...patch };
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
      try {
        raw = await this.fetchJson(manifestAsset.url, 'application/octet-stream');
      } catch { raw = null; }
    }
    const pick = (re) => assets.find((a) => re.test(String(a.name || ''))) || null;
    if (!raw) {
      const hpAsset = pick(/hotpatch.*\.zip$/i);
      const setupAsset = pick(/Setup.*x64\.exe$/i);
      raw = {
        version: String(rel.tag_name || rel.name || '').replace(/^v/i, ''),
        notes: String(rel.body || '').slice(0, 4000),
        publishedAt: String(rel.published_at || ''),
        minVersion: '',
        hotpatchUrl: hpAsset ? hpAsset.name : '',
        installerUrl: setupAsset ? setupAsset.name : '',
      };
    }
    const feedUrl = `https://github.com/${repo}/releases/latest/download/manifest.json`;
    const norm = this.normalizeManifest(raw, feedUrl);
    // 资产地址改为 api.github.com 的 asset 接口，下载时带 Accept: application/octet-stream
    const toApi = (url) => {
      if (!url) return '';
      let name = '';
      try { name = decodeURIComponent(new URL(url).pathname.split('/').pop() || ''); } catch { name = ''; }
      const a = assets.find((x) => String(x.name || '') === name);
      return a && a.url ? a.url : url;
    };
    if (!/^https?:\/\/api\.github\.com\//i.test(norm.hotpatchUrl)) norm.hotpatchUrl = toApi(norm.hotpatchUrl);
    if (norm.installerUrl && !/^https?:\/\/api\.github\.com\//i.test(norm.installerUrl)) norm.installerUrl = toApi(norm.installerUrl);
    norm.viaApi = true;
    return norm;
  }

  normalizeManifest(raw, feedUrl) {
    if (!raw || typeof raw !== 'object') throw new Error('更新清单格式不正确');
    const version = String(raw.version || '').trim();
    if (!/^\d+(\.\d+){0,3}/.test(version)) throw new Error('更新清单缺少版本号');
    const base = new URL(feedUrl);
    const abs = (u) => {
      const s = String(u || '').trim();
      if (!s) return '';
      try { return new URL(s, base).toString(); } catch { return s; }
    };
    const hp = raw.hotpatch && typeof raw.hotpatch === 'object' ? raw.hotpatch : raw;
    return {
      version,
      notes: String(raw.notes || raw.changelog || '').slice(0, 4000),
      publishedAt: String(raw.publishedAt || ''),
      minVersion: String(raw.minVersion || ''),
      hotpatchUrl: abs(hp.url || hp.hotpatchUrl || ''),
      sha256: String(hp.sha256 || '').toLowerCase(),
      size: Number(hp.size) || 0,
      installerUrl: abs(raw.installerUrl || (raw.installer && raw.installer.url) || ''),
      installerSha256: String(raw.installerSha256 || (raw.installer && raw.installer.sha256) || '').toLowerCase(),
      feedUrl,
    };
  }

  async check(input) {
    const feeds = this.feedCandidates(input);
    if (!feeds.length) {
      return this.setState({ status: 'nofeed', message: '还没有配置更新源：填写清单地址或 GitHub 仓库（owner/repo）', error: '', latest: null, hasUpdate: false });
    }
    this.setState({ status: 'checking', message: '正在检查更新…', error: '', hasUpdate: false });
    let lastErr = null;
    const shorthand = String(input == null ? this.feedValue() : input).trim();
    const useRemote = (remote) => {
      this.remote = remote;
      const hasUpdate = cmpVer(remote.version, this.appVersion) > 0;
      const patch = this.patchInfo();
      const patchNewer = patch && cmpVer(remote.version, patch.version) <= 0;
      const msg = hasUpdate
        ? (remote.hotpatchUrl ? `发现新版本 v${remote.version}（可热更新，无需重新安装）` : `发现新版本 v${remote.version}`)
        : '当前已是最新版本';
      return this.setState({ status: hasUpdate ? 'available' : 'latest', message: msg, error: '', latest: remote, hasUpdate: hasUpdate && !patchNewer });
    };
    if (/^[\w.-]+\/[\w.-]+$/.test(shorthand)) {
      try { return useRemote(await this.fetchReleaseViaApi(shorthand)); } catch (err) { lastErr = err; }
    }
    for (const url of feeds) {
      try {
        const raw = await this.fetchJson(url);
        const remote = this.normalizeManifest(raw, url);
        this.remote = remote;
        const hasUpdate = cmpVer(remote.version, this.appVersion) > 0;
        const patch = this.patchInfo();
        const patchNewer = patch && cmpVer(remote.version, patch.version) <= 0;
        const msg = hasUpdate
          ? (remote.hotpatchUrl ? `发现新版本 v${remote.version}（可热更新，无需重新安装）` : `发现新版本 v${remote.version}`)
          : '当前已是最新版本';
        return this.setState({ status: hasUpdate ? 'available' : 'latest', message: msg, error: '', latest: remote, hasUpdate: hasUpdate && !patchNewer });
      } catch (err) {
        lastErr = err;
      }
    }
    const msg = (lastErr && lastErr.message) || '检查更新失败';
    return this.setState({ status: 'error', message: '检查更新失败', error: msg, hasUpdate: false });
  }

  /** 下载完整安装包并静默覆盖安装（热补丁不适用 / 版本跨度太大时） */
  async downloadAndInstall() {
    const remote = this.remote;
    if (!remote || !remote.installerUrl) {
      return this.setState({ status: 'error', message: '需要完整安装包，但更新清单里没有安装包地址', error: 'no-installer' });
    }
    try {
      const dir = path.join(os.tmpdir(), 'FairyMusic-Update');
      await fsp.mkdir(dir, { recursive: true });
      const exe = path.join(dir, `Fairy-Music-Setup-${remote.version}-x64.exe`);
      this.setState({ status: 'downloading', message: `正在下载完整安装包 v${remote.version}…`, error: '', progress: 0 });
      await this.download(remote.installerUrl, exe, remote.installerSha256 || '', (got, total) => {
        if (total > 0) this.state = { ...this.state, progress: Math.min(100, Math.round((got / total) * 100)) };
      });
      this.setState({ status: 'installing', message: '下载完成，正在自动覆盖安装…', error: '', progress: 100 });
      const args = ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/CLOSEAPPLICATIONS', '/SP-'];
      const child = spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: true });
      child.unref();
      setTimeout(() => { try { this.onWillRestart(); } catch { /* ignore */ } }, 900);
      return this.info();
    } catch (err) {
      return this.setState({ status: 'error', message: '完整安装包更新失败', error: (err && err.message) || '未知错误' });
    }
  }

  /** 一键更新：自动检查 → 优先热补丁并应用，不适用时下载完整安装包静默覆盖安装 */
  async autoUpdate(input) {
    this.setState({ status: 'checking', message: '正在联网检索最新版本…', error: '', hasUpdate: false, progress: 0 });
    await this.check(input);
    if (this.state.status === 'latest') {
      return this.setState({ message: '当前已是最新版本' });
    }
    if (this.state.status !== 'available' || !this.remote) return this.info();
    const remote = this.remote;
    const minOk = !remote.minVersion || cmpVer(this.appVersion, remote.minVersion) >= 0;
    if (remote.hotpatchUrl && minOk) {
      const info = await this.applyHotpatch();
      return info;
    }
    return this.downloadAndInstall();
  }

  async download(url, file, expectedSha, onProgress) {
    const r = await fetch(url, {
      headers: { 'User-Agent': 'FairyMusic-Updater', Accept: 'application/octet-stream, */*' },
      signal: AbortSignal.timeout(300000),
    });
    if (!r.ok || !r.body) throw new Error(`下载失败（HTTP ${r.status}）`);
    const total = Number(r.headers.get('content-length') || 0);
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(file);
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
    } finally {
      await new Promise((res) => out.end(res));
    }
    const sha = hash.digest('hex');
    if (expectedSha && sha !== expectedSha) {
      try { await fsp.rm(file, { force: true }); } catch { /* ignore */ }
      throw new Error('补丁校验失败（sha256 不匹配），已取消更新');
    }
    return { sha, size: got };
  }

  async applyHotpatch() {
    const remote = this.remote;
    if (!remote || !remote.hotpatchUrl) {
      return this.setState({ status: 'error', error: '更新清单里没有可用的热补丁', message: '没有可用的热补丁' });
    }
    if (remote.minVersion && cmpVer(this.appVersion, remote.minVersion) < 0) {
      return this.setState({ status: 'error', error: `当前版本过旧，热补丁要求至少 v${remote.minVersion}，请下载完整安装包`, message: '需要完整安装包' });
    }
    this.setState({ status: 'downloading', message: '正在下载热补丁…', error: '', progress: 0 });
    try {
      const stage = this.stagingDir;
      await fsp.rm(stage, { recursive: true, force: true });
      await fsp.mkdir(stage, { recursive: true });
      const zipPath = path.join(stage, 'patch.zip');
      const dl = await this.download(remote.hotpatchUrl, zipPath, remote.sha256, (got, total) => {
        if (total > 0) this.state = { ...this.state, progress: Math.min(100, Math.round((got / total) * 100)) };
      });
      this.setState({ status: 'extracting', message: '正在校验并解压补丁…' });
      const extractDir = path.join(stage, 'files');
      await fsp.mkdir(extractDir, { recursive: true });
      try {
        await runTar(['-xf', zipPath, '-C', extractDir]);
      } catch (err) {
        // zip 里没有 renderer/ 目录包裹或只有 index.html 时，直接解压到目标；失败则提示
        throw err;
      }
      let root = extractDir;
      // 兼容两种打包结构：包内直接是 index.html，或包内是 renderer/index.html
      if (!(await exists(path.join(root, 'index.html')))) {
        if (await exists(path.join(root, 'renderer', 'index.html'))) root = path.join(root, 'renderer');
        else {
          const entries = await fsp.readdir(root, { withFileTypes: true }).catch(() => []);
          const dirs = entries.filter((e) => e.isDirectory());
          if (dirs.length === 1) {
            const d = path.join(root, dirs[0].name);
            if (await exists(path.join(d, 'index.html'))) root = d;
            else if (await exists(path.join(d, 'renderer', 'index.html'))) root = path.join(d, 'renderer');
          }
        }
      }
      if (!(await exists(path.join(root, 'index.html')))) throw new Error('补丁内容不完整：缺少 index.html');
      const backup = path.join(this.hotRoot, 'previous');
      await fsp.rm(backup, { recursive: true, force: true });
      if (await exists(this.currentDir)) await fsp.rename(this.currentDir, backup);
      try {
        await fsp.rename(root, this.currentDir);
      } catch {
        await fsp.cp(root, this.currentDir, { recursive: true });
      }
      const meta = {
        version: remote.version,
        appliedAt: Date.now(),
        sha256: dl.sha,
        size: dl.size,
        notes: remote.notes,
        baseVersion: this.appVersion,
        source: remote.feedUrl,
      };
      await fsp.writeFile(this.metaFile, JSON.stringify(meta, null, 2), 'utf8');
      await fsp.rm(stage, { recursive: true, force: true });
      this.remote = remote;
      return this.setState({ status: 'applied', message: `热补丁 v${remote.version} 已应用，重启后生效`, error: '', progress: 100, latest: remote, hasUpdate: false });
    } catch (err) {
      return this.setState({ status: 'error', message: '热补丁应用失败', error: (err && err.message) || '未知错误' });
    }
  }

  /** 卸载已应用的热补丁（回滚到安装包自带版本） */
  async rollback() {
    await fsp.rm(this.currentDir, { recursive: true, force: true });
    await fsp.rm(this.metaFile, { force: true });
    const backup = path.join(this.hotRoot, 'previous');
    // previous 是上一个补丁，不是出厂版本：一并清掉确保回落到安装包
    await fsp.rm(backup, { recursive: true, force: true });
    return this.setState({ status: 'idle', message: '已移除热补丁，重启后恢复为安装包版本', error: '' });
  }
}

module.exports = { Updater, cmpVer };