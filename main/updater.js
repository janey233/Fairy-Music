'use strict';

/**
 * v5.71：一键更新
 *  - 设置 → 关于只保留一个「检查并更新」：联网读取 GitHub 最新 Release 的清单，
 *    自动下载完整安装包、校验 SHA-256，退出当前进程后静默覆盖安装并自动重新启动。
 *  - 不再需要「热补丁」或手动下载安装包；旧版本遗留的 hotpatch 覆盖层会在启动时清理，
 *    保证升级后一定运行安装包内的新版本界面。
 *  - 下载进度通过 onState 回调实时推给渲染层。
 *
 * v5.78 更新加速：
 *  - 下载改为多连接 Range 分块（默认 6 路、4MB 分块）+ 断点续传（.part / .part.json），
 *    每个分块单独超时与重试，失败后再次点击更新可接着下；单连接流也支持断点续传。
 *  - 运行库未变化时优先下载体积小很多的 app.asar 快速更新包，校验后由临时脚本在进程退出后
 *    原子替换 app.asar 并重启（约 35MB，无需解压整包安装器）；运行库有任何变化自动回退完整安装包。
 *  - 完整安装包也保留已完成校验的文件，重复点击更新不重复下载。
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { spawn } = require('node:child_process');

const DEFAULT_REPO = 'janey233/Fairy-Music';
const RANGE_CHUNK_SIZE = 4 * 1024 * 1024;
const RANGE_MAX_CONNECTIONS = 6;
const RANGE_IDLE_TIMEOUT = 45000;
const SINGLE_IDLE_TIMEOUT = 90000;
const FETCH_TIMEOUT = 15000;
const RELEASE_FETCH_TIMEOUT = 9000;
const FALLBACK_FETCH_TIMEOUT = 6000;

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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file)
      .on('data', (d) => h.update(d))
      .on('end', () => resolve(h.digest('hex')))
      .on('error', reject);
  });
}

class Updater {
  constructor({ store, userData, appVersion, onWillRestart, onState, resourcesPath, isPackaged, execPath, pid }) {
    this.store = store;
    this.appVersion = appVersion;
    this.onWillRestart = onWillRestart || (() => {});
    this.onState = onState || (() => {});
    this.hotRoot = path.join(userData, 'hotpatch');
    this.resourcesPath = resourcesPath || process.resourcesPath || '';
    this.isPackaged = isPackaged === undefined ? true : !!isPackaged;
    this._execPath = execPath || process.execPath;
    this._pid = pid || process.pid;
    this.state = { status: 'idle', message: '', latest: null, hasUpdate: false, error: '', progress: 0, mode: '' };
    this.remote = null;
    this.lastEmit = 0;
    this._busy = false;
    this._handedOff = false;
    this._dlStat = { at: 0, bytes: 0, bps: 0 };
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
        `https://github.com/${v}/releases/latest/download/manifest.json`,
        `https://cdn.jsdelivr.net/gh/${v}@main/release/manifest.json`,
        `https://raw.githubusercontent.com/${v}/main/release/manifest.json`,
        `https://raw.githubusercontent.com/${v}/master/release/manifest.json`,
      ];
    }
    if (!/^https?:\/\//i.test(v)) return [];
    return [v];
  }

  /** main 分支兜底源（仅在 GitHub Releases 域不可达时使用） */
  fallbackFeedCandidates(repo) {
    return [
      `https://cdn.jsdelivr.net/gh/${repo}@main/release/manifest.json`,
      `https://raw.githubusercontent.com/${repo}/main/release/manifest.json`,
      `https://raw.githubusercontent.com/${repo}/master/release/manifest.json`,
    ];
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

  async fetchJson(url, accept, timeoutMs) {
    const r = await fetch(url, {
      headers: { 'User-Agent': 'FairyMusic-Updater', Accept: accept || 'application/json, */*' },
      signal: AbortSignal.timeout(timeoutMs || FETCH_TIMEOUT),
    });
    if (!r.ok) throw new Error(`更新清单读取失败（HTTP ${r.status}）`);
    return r.json();
  }

  /** 通过 GitHub API 读取最新 Release（api.github.com 在 github.com 受限的网络里也能访问） */
  async fetchReleaseViaApi(repo) {
    const rel = await this.fetchJson(`https://api.github.com/repos/${repo}/releases/latest`, 'application/vnd.github+json', RELEASE_FETCH_TIMEOUT);
    const assets = Array.isArray(rel.assets) ? rel.assets : [];
    const manifestAsset = assets.find((a) => /^manifest\.json$/i.test(String(a.name || '')));
    let raw = null;
    if (manifestAsset && manifestAsset.url) {
      try { raw = await this.fetchJson(manifestAsset.url, 'application/octet-stream', RELEASE_FETCH_TIMEOUT); } catch { raw = null; }
    }
    const pick = (re) => assets.find((a) => re.test(String(a.name || ''))) || null;
    const setupAsset = pick(/Setup.*x64\.exe$/i) || pick(/Setup.*\.exe$/i) || pick(/\.exe$/i);
    const asarAsset = pick(/\.asar$/i);
    const releaseVersion = String(rel.tag_name || rel.name || '').replace(/^v/i, '');
    const feedUrl = `https://github.com/${repo}/releases/latest/download/manifest.json`;
    let norm;
    if (raw) {
      raw.version = String(raw.version || releaseVersion || '').trim();
      raw.notes = raw.notes || String(rel.body || '').slice(0, 4000);
      raw.publishedAt = raw.publishedAt || String(rel.published_at || '');
      if (!raw.installerUrl && setupAsset) raw.installerUrl = setupAsset.name;
      // 优先使用 GitHub Release 资产 digest（sha256）作为校验依据
      if (setupAsset && setupAsset.digest) raw.installerSha256 = String(setupAsset.digest).replace(/^sha256:/i, '');
      if (!raw.installerSize && setupAsset && setupAsset.size) raw.installerSize = setupAsset.size;
      if (!raw.asarUrl && asarAsset) raw.asarUrl = asarAsset.name;
      if (asarAsset && asarAsset.digest) raw.asarSha256 = String(asarAsset.digest).replace(/^sha256:/i, '');
      if (!raw.asarSize && asarAsset && asarAsset.size) raw.asarSize = asarAsset.size;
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
        installerSize: setupAsset.size || 0,
        asarUrl: asarAsset ? asarAsset.name : '',
        asarSha256: asarAsset && asarAsset.digest ? String(asarAsset.digest).replace(/^sha256:/i, '') : '',
        asarSize: asarAsset ? asarAsset.size || 0 : 0,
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
    if (norm.asarUrl && !/^https?:\/\/api\.github\.com\//i.test(norm.asarUrl)) norm.asarUrl = toApi(norm.asarUrl);
    if (setupAsset && setupAsset.url) norm.installerUrl = setupAsset.url;
    if (asarAsset && asarAsset.url && norm.asarUrl) norm.asarUrl = asarAsset.url;
    if (setupAsset && setupAsset.digest) norm.installerSha256 = String(setupAsset.digest).replace(/^sha256:/i, '').toLowerCase();
    if (asarAsset && asarAsset.digest) norm.asarSha256 = String(asarAsset.digest).replace(/^sha256:/i, '').toLowerCase();
    norm.viaApi = true;
    return norm;
  }

  /** 拉取指定版本 Release 资产的 SHA-256 摘要，用于校验 main 分支兜底清单的版本一致性 */
  async fetchReleaseChecksums(repo, version) {
    for (const tag of [`v${version}`, String(version)]) {
      try {
        const rel = await this.fetchJson(
          `https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`,
          'application/vnd.github+json',
          RELEASE_FETCH_TIMEOUT
        );
        const relVersion = String(rel.tag_name || rel.name || '').replace(/^v/i, '').trim();
        if (cmpVer(relVersion, version) !== 0) continue;
        const assets = Array.isArray(rel.assets) ? rel.assets : [];
        const pick = (re) => assets.find((a) => re.test(String(a.name || ''))) || null;
        const setupAsset = pick(/Setup.*x64\.exe$/i) || pick(/Setup.*\.exe$/i) || pick(/\.exe$/i);
        const asarAsset = pick(/\.asar$/i);
        if (!setupAsset && !asarAsset) continue;
        return { version: relVersion, installer: setupAsset, asar: asarAsset, source: 'api-tag' };
      } catch { /* 尝试下一个标签格式或版本化 Release 资产 */ }
    }
    const url = `https://github.com/${repo}/releases/download/${encodeURIComponent(`v${version}`)}/manifest.json`;
    try {
      const raw = await this.fetchJson(url, null, RELEASE_FETCH_TIMEOUT);
      const m = this.normalizeManifest(raw, url);
      if (cmpVer(m.version, version) !== 0) return null;
      const baseName = (u) => {
        try { return decodeURIComponent(new URL(u).pathname.split('/').pop() || ''); } catch { return ''; }
      };
      const toAsset = (artifactUrl, sha, size) => {
        if (!artifactUrl) return null;
        const s = String(sha || '').trim().toLowerCase();
        if (!/^[0-9a-f]{64}$/.test(s)) return null;
        return { name: baseName(artifactUrl), digest: `sha256:${s}`, size: Number(size) || 0 };
      };
      const installer = toAsset(m.installerUrl, m.installerSha256, m.installerSize);
      const asar = toAsset(m.asarUrl, m.asarSha256, m.asarSize);
      if (!installer && !asar) return null;
      return { version: m.version, installer, asar, source: 'release-manifest' };
    } catch {
      return null;
    }
  }

  /** 校验 main 分支兜底清单：版本不得低于本地，也不得高于 Release 可下载资产；优先采用 GitHub Asset digest */
  validateFallbackWithChecksums(remote, checksums) {
    if (cmpVer(remote.version, checksums.version) > 0) {
      throw new Error(`兜底更新清单版本 v${remote.version} 高于 GitHub Release 可下载资产版本 v${checksums.version}，已阻止更新`);
    }
    if (cmpVer(remote.version, checksums.version) < 0) {
      throw new Error(`兜底更新清单版本 v${remote.version} 与 GitHub Release 资产版本 v${checksums.version} 不一致，已阻止更新`);
    }
    const assetSha = (a) => {
      const m = String((a && a.digest) || '').match(/^sha256:([0-9a-f]{64})$/i);
      return m ? m[1].toLowerCase() : '';
    };
    const baseName = (u) => {
      try { return decodeURIComponent(new URL(u).pathname.split('/').pop() || ''); } catch { return ''; }
    };
    const checkOne = (label, url, manifestSha, manifestSize, asset) => {
      if (!url) return '';
      const mSha = String(manifestSha || '').trim().toLowerCase();
      const aSha = assetSha(asset);
      if (mSha && !/^[0-9a-f]{64}$/.test(mSha)) throw new Error(`兜底清单 ${label} SHA-256 格式错误，已阻止更新`);
      if (!asset || (!mSha && !aSha)) throw new Error(`兜底清单缺少 ${label} 对应的 GitHub Release 资产或 SHA-256，无法确认版本一致性，已阻止更新`);
      if (mSha && aSha && mSha !== aSha) throw new Error(`兜底清单 ${label} SHA-256 与 GitHub Release 资产 digest 不一致，已阻止更新`);
      if (asset.name) {
        const fn = baseName(url);
        if (fn && fn !== asset.name) throw new Error(`兜底清单 ${label} 文件名与 GitHub Release 资产不一致，已阻止更新`);
      }
      if (Number(asset.size) > 0 && Number(manifestSize) > 0 && Number(asset.size) !== Number(manifestSize)) {
        throw new Error(`兜底清单 ${label} 大小与 GitHub Release 资产不一致，已阻止更新`);
      }
      return aSha || mSha;
    };
    const installerSha = checkOne('安装包', remote.installerUrl, remote.installerSha256, remote.installerSize, checksums.installer);
    const asarSha = checkOne('快速更新包', remote.asarUrl, remote.asarSha256, remote.asarSize, checksums.asar);
    if (!installerSha && !asarSha) throw new Error('兜底清单没有可校验的安装包或快速更新包');
    if (installerSha) remote.installerSha256 = installerSha;
    if (asarSha) remote.asarSha256 = asarSha;
    return remote;
  }

  async validateFallbackManifest(remote, repo) {
    if (cmpVer(remote.version, this.appVersion) < 0) {
      throw new Error(`兜底更新清单版本 v${remote.version} 低于当前版本 v${this.appVersion}，已忽略`);
    }
    if (cmpVer(remote.version, this.appVersion) === 0) return remote;
    const checksums = await this.fetchReleaseChecksums(repo, remote.version);
    if (!checksums) {
      throw new Error(`兜底更新清单 v${remote.version} 无法从 GitHub Release 获取对应 SHA-256，已阻止更新以防版本错位`);
    }
    return this.validateFallbackWithChecksums(remote, checksums);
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
    const asar = raw.asar && typeof raw.asar === 'object' ? raw.asar : {};
    const patch = raw.patch && typeof raw.patch === 'object' ? raw.patch : {};
    return {
      version,
      notes: String(raw.notes || raw.changelog || '').slice(0, 4000),
      publishedAt: String(raw.publishedAt || ''),
      installerUrl: abs(raw.installerUrl || (raw.installer && raw.installer.url) || ''),
      installerSha256: String(raw.installerSha256 || (raw.installer && raw.installer.sha256) || '').toLowerCase(),
      installerSize: Number(raw.installerSize || (raw.installer && raw.installer.size) || 0) || 0,
      asarUrl: abs(raw.asarUrl || asar.url || patch.url || ''),
      asarSha256: String(raw.asarSha256 || asar.sha256 || patch.sha256 || '').trim().toLowerCase(),
      asarSize: Number(raw.asarSize || asar.size || patch.size || 0) || 0,
      runtimeHash: String(raw.runtimeHash || asar.runtimeHash || patch.runtimeHash || '').trim().toLowerCase(),
      components: raw.components && typeof raw.components === 'object' ? raw.components : {},
      feedUrl,
    };
  }

  readUpdateBase() {
    try { return JSON.parse(fs.readFileSync(path.join(this.resourcesPath, 'update-base.json'), 'utf8')); } catch { return null; }
  }

  async check(input) {
    const rawFeed = String(input == null ? this.feedValue() : input).trim();
    const isRepo = /^[\w.-]+\/[\w.-]+$/.test(rawFeed);
    const feeds = this.feedCandidates(rawFeed);
    if (!feeds.length) {
      return this.setState({ status: 'nofeed', message: '还没有配置更新源：填写清单地址或 GitHub 仓库（owner/repo）', error: '', latest: null, hasUpdate: false }, true);
    }
    this.setState({ status: 'checking', message: '正在联网检索最新版本…', error: '', hasUpdate: false, progress: 0, mode: '' }, true);
    let lastErr = null;
    const applyRemote = (remote) => {
      this.remote = remote;
      const hasUpdate = cmpVer(remote.version, this.appVersion) > 0;
      const msg = hasUpdate ? `发现新版本 v${remote.version}` : '当前已是最新版本';
      return this.setState({ status: hasUpdate ? 'available' : 'latest', message: msg, error: '', latest: remote, hasUpdate }, true);
    };
    if (isRepo) {
      // 1) GitHub Releases API：可读取 Release 资产 digest（sha256），最可靠
      try {
        const remote = await this.fetchReleaseViaApi(rawFeed);
        remote.source = 'api';
        return applyRemote(remote);
      } catch (err) { lastErr = err; }
      // 2) GitHub Releases 直链 manifest：不带 API 配额，但仍在同一个 Release 域
      const releaseManifestUrl = `https://github.com/${rawFeed}/releases/latest/download/manifest.json`;
      try {
        const raw = await this.fetchJson(releaseManifestUrl, null, RELEASE_FETCH_TIMEOUT);
        const remote = this.normalizeManifest(raw, releaseManifestUrl);
        remote.source = 'release';
        return applyRemote(remote);
      } catch (err) { lastErr = err; }
      // 3) 仅当 GitHub Releases 域均不可达时，才回退到 jsdelivr / raw 的 main 分支清单（短超时）
      for (const url of this.fallbackFeedCandidates(rawFeed)) {
        try {
          const raw = await this.fetchJson(url, null, FALLBACK_FETCH_TIMEOUT);
          const remote = this.normalizeManifest(raw, url);
          remote.source = 'fallback';
          remote.fallbackUrl = url;
          return applyRemote(await this.validateFallbackManifest(remote, rawFeed));
        } catch (err) { lastErr = err; }
      }
    } else {
      for (const url of feeds) {
        try {
          const raw = await this.fetchJson(url);
          return applyRemote(this.normalizeManifest(raw, url));
        } catch (err) {
          lastErr = err;
        }
      }
    }
    const msg = (lastErr && lastErr.message) || '检查更新失败';
    return this.setState({ status: 'error', message: '检查更新失败', error: msg, hasUpdate: false }, true);
  }

  /** 一键更新：自动检查 → 下载（快速更新包 / 完整安装包）→ 校验 → 退出后应用并重启 */
  async autoUpdate(input) {
    if (this._busy) return this.info();
    this._busy = true;
    this._handedOff = false;
    try {
      await this.check(input);
      if (this.state.status === 'latest') return this.setState({ message: '当前已是最新版本' }, true);
      if (this.state.status !== 'available' || !this.remote) return this.info();
      return await this._downloadAndInstallLocked();
    } finally {
      if (!this._handedOff) this._busy = false;
    }
  }

  async downloadAndInstall() {
    if (this._busy) return this.info();
    this._busy = true;
    this._handedOff = false;
    try {
      return await this._downloadAndInstallLocked();
    } finally {
      if (!this._handedOff) this._busy = false;
    }
  }

  /** 已下载文件是否完整可用（存在 + 大小/哈希匹配），避免重复点击时重复下载 */
  async reuseExisting(file, expectedSha, expectedSize) {
    try {
      const st = await fsp.stat(file);
      if (!st.isFile() || !st.size) return false;
      if (expectedSize && st.size !== expectedSize) return false;
      if (expectedSha) {
        const sha = await sha256File(file);
        if (sha !== String(expectedSha).toLowerCase()) return false;
      } else if (st.size < 1024 * 1024) return false;
      return true;
    } catch {
      return false;
    }
  }

  progressCallback(version, label) {
    this._dlStat = { at: Date.now(), bytes: 0, bps: 0 };
    let lastPct = -1;
    return (got, total) => {
      const now = Date.now();
      const dt = now - this._dlStat.at;
      if (dt >= 350) {
        const inst = Math.max(0, ((got - this._dlStat.bytes) / dt) * 1000);
        this._dlStat.bps = this._dlStat.bps ? this._dlStat.bps * 0.6 + inst * 0.4 : inst;
        this._dlStat.at = now;
        this._dlStat.bytes = got;
      }
      const pct = total > 0 ? Math.min(99, Math.floor((got / total) * 100)) : 0;
      if (pct === lastPct && now - this.lastEmit < 400 && dt < 350) return;
      lastPct = pct;
      let msg = `正在下载 v${version} ${label}…`;
      if (this._dlStat.bps > 0) msg = `正在下载 v${version} ${label} · ${(this._dlStat.bps / 1048576).toFixed(1)} MB/s…`;
      this.state = { ...this.state, progress: pct, message: msg };
      this.emit(false);
    };
  }

  /** 判断当前安装是否可以使用仅替换 app.asar 的快速更新 */
  fastPatchTarget(remote) {
    if (!this.isPackaged || !this.resourcesPath) return null;
    if (!remote || !remote.asarUrl || !remote.asarSha256 || !remote.runtimeHash) return null;
    let base = null;
    try { base = JSON.parse(fs.readFileSync(path.join(this.resourcesPath, 'update-base.json'), 'utf8')); } catch { return null; }
    if (!base || String(base.runtimeHash || '').toLowerCase() !== remote.runtimeHash) return null;
    const asarPath = path.join(this.resourcesPath, 'app.asar');
    try {
      if (!fs.statSync(asarPath).isFile()) return null;
      fs.accessSync(path.dirname(asarPath), fs.constants.W_OK);
    } catch {
      return null;
    }
    return { asarPath, oldAsar: `${asarPath}.old` };
  }

  async _downloadAndInstallLocked() {
    const remote = this.remote;
    if (!remote || (!remote.installerUrl && !remote.asarUrl)) {
      return this.setState({ status: 'error', message: '更新失败', error: '最新发布里没有找到安装包', hasUpdate: true }, true);
    }
    const verSafe = String(remote.version || 'latest').replace(/[^\w.\-]/g, '_');
    const dir = path.join(os.tmpdir(), 'FairyMusic-Update');
    await fsp.mkdir(dir, { recursive: true });

    // v5.78：运行库一致时优先走 app.asar 快速更新（体积小、无需启动安装器）
    const patchTarget = this.fastPatchTarget(remote);
    if (patchTarget) {
      try {
        await this._applyAsarPatch(remote, dir, verSafe, patchTarget);
        return this.info();
      } catch (err) {
        if (this._handedOff) throw err;
        this.setState({ message: `快速更新暂不可用（${(err && err.message) || '未知错误'}），改用完整安装包…`, error: '', progress: 0, mode: '' }, true);
      }
    }

    if (!remote.installerUrl) {
      return this.setState({ status: 'error', message: '更新失败', error: '最新发布里没有找到完整安装包', hasUpdate: true }, true);
    }
    // 原生组件（SonaAudio 音频宿主、独立解码库等）变化会改变运行库指纹，快速更新自动失效并改走完整安装包
    const base = this.readUpdateBase();
    const runtimeChanged = !!(base && remote.runtimeHash && String(base.runtimeHash || '').toLowerCase() !== remote.runtimeHash);
    try {
      const exe = path.join(dir, `Fairy-Music-Setup-${verSafe}-x64.exe`);
      const reusable = await this.reuseExisting(exe, remote.installerSha256 || '', remote.installerSize || 0);
      if (!reusable) {
        try { await fsp.rm(exe, { force: true }); } catch { /* ignore */ }
        this.setState({
          status: 'downloading',
          mode: 'full',
          message: runtimeChanged ? `检测到音频组件更新，正在下载 v${remote.version} 完整安装包…` : `正在下载 v${remote.version} 安装包…`,
          error: '',
          progress: 0,
          hasUpdate: true,
        }, true);
        await this.download(remote.installerUrl, exe, remote.installerSha256 || '', this.progressCallback(remote.version, '安装包'), { expectedSize: remote.installerSize || 0 });
      } else {
        this.setState({ status: 'downloading', mode: 'full', message: `已找到已下载的 v${remote.version} 安装包`, error: '', progress: 99, hasUpdate: true }, true);
      }
      try {
        const st = await fsp.stat(exe);
        if (!st.size || st.size < 1024 * 1024) throw new Error('安装包文件异常');
      } catch (e) { throw new Error('安装包下载不完整'); }
      this.setState({ status: 'installing', mode: 'full', message: '下载完成，正在启动安装器…', error: '', progress: 100 }, true);
      await this.launchSilentInstaller(exe);
      this._handedOff = true;
      this.setState({ status: 'installing', mode: 'full', message: '下载完成，正在自动安装并重启…', error: '', progress: 100 }, true);
      setTimeout(() => {
        try { this.onWillRestart(); } catch { /* ignore */ }
        this._busy = false;
      }, 650);
      return this.info();
    } catch (err) {
      return this.setState({ status: 'error', message: '更新失败', error: (err && err.message) || '未知错误', progress: 0 }, true);
    }
  }

  /** 快速更新：下载 app.asar → 校验 → 启动退出后替换脚本 */
  async _applyAsarPatch(remote, dir, verSafe, target) {
    const newAsar = path.join(dir, `Fairy-Music-app-${verSafe}.asar`);
    const reusable = await this.reuseExisting(newAsar, remote.asarSha256, remote.asarSize || 0);
    if (!reusable) {
      try { await fsp.rm(newAsar, { force: true }); } catch { /* ignore */ }
      this.setState({ status: 'downloading', mode: 'patch', message: `正在下载 v${remote.version} 快速更新包…`, error: '', progress: 0, hasUpdate: true }, true);
      await this.download(remote.asarUrl, newAsar, remote.asarSha256, this.progressCallback(remote.version, '快速更新包'), { expectedSize: remote.asarSize || 0 });
    }
    const st = await fsp.stat(newAsar);
    if (!st.size || st.size < 1024 * 1024) throw new Error('快速更新包文件异常');

    const scriptPath = path.join(dir, 'apply-asar-patch.cmd');
    // 脚本全部使用 ASCII 与环境下发的路径，避免中文用户名/安装目录在 cmd 代码页下乱码
    const script = [
      '@echo off',
      'setlocal EnableExtensions',
      'cd /d "%FS_DIR%" >nul 2>&1',
      // 等待旧进程完全退出（不用 tasklist：无控制台的分离 cmd 下 tasklist 管道会挂起）
      '"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -NonInteractive -Command "Wait-Process -Id %FS_PID% -Timeout 30 -ErrorAction SilentlyContinue"',
      'ping -n 2 127.0.0.1 >nul 2>&1',
      'set /a tries=0',
      ':swap',
      'move /Y "%FS_ASAR%" "%FS_OLD%" >nul 2>&1',
      'if not errorlevel 1 goto moved',
      'ping -n 2 127.0.0.1 >nul 2>&1',
      'set /a tries+=1',
      'if %tries% GEQ 20 goto failed',
      'goto swap',
      ':moved',
      'copy /Y "%FS_NEW%" "%FS_ASAR%" >nul 2>&1',
      'if errorlevel 1 goto rollback',
      'start "" "%FS_APP%"',
      'ping -n 3 127.0.0.1 >nul 2>&1',
      'del /F /Q "%FS_OLD%" >nul 2>&1',
      'del /F /Q "%FS_NEW%" >nul 2>&1',
      'exit /b 0',
      ':rollback',
      'move /Y "%FS_OLD%" "%FS_ASAR%" >nul 2>&1',
      ':failed',
      'start "" "%FS_APP%"',
      'exit /b 1',
      '',
    ].join('\r\n');
    await fsp.writeFile(scriptPath, script, 'ascii');

    this.setState({ status: 'installing', mode: 'patch', message: '下载完成，正在应用快速更新并重启…', error: '', progress: 100 }, true);
    await this.launchPatchScript(scriptPath, {
      FS_APP: this._execPath,
      FS_DIR: path.dirname(this._execPath),
      FS_ASAR: target.asarPath,
      FS_NEW: newAsar,
      FS_OLD: target.oldAsar,
      FS_PID: String(this._pid),
    });
    this._handedOff = true;
    this.setState({ status: 'installing', mode: 'patch', message: '正在应用快速更新并重启…', error: '', progress: 100 }, true);
    setTimeout(() => {
      try { this.onWillRestart(); } catch { /* ignore */ }
      this._busy = false;
    }, 650);
  }

  launchPatchScript(scriptPath, extraEnv) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let child;
      try {
        child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'call', scriptPath], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
          env: { ...process.env, ...extraEnv },
        });
      } catch (err) {
        reject(new Error('无法启动快速更新脚本：' + ((err && err.message) || err)));
        return;
      }
      child.once('error', (err) => {
        if (settled) return;
        settled = true;
        reject(new Error('无法启动快速更新脚本：' + ((err && err.message) || err)));
      });
      child.once('spawn', () => {
        if (settled) return;
        settled = true;
        try { child.unref(); } catch { /* ignore */ }
        resolve(true);
      });
    });
  }

  /**
   * v5.71.2：直接启动静默安装器，不再经过 PowerShell 或任何外部脚本 / 助手进程。
   * 安装器会通过 Restart Manager 关闭仍在运行的旧版本、静默覆盖安装，
   * 并在安装结束时按 /AUTOSTART=1 自动拉起新版本（全部由安装器自身完成）。
   */
  launchSilentInstaller(exe) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let child;
      try {
        child = spawn(exe, ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/CLOSEAPPLICATIONS', '/FORCECLOSEAPPLICATIONS', '/SP-', '/AUTOSTART=1'], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        });
      } catch (err) {
        reject(new Error('无法启动安装器：' + ((err && err.message) || err)));
        return;
      }
      child.once('error', (err) => {
        if (settled) return;
        settled = true;
        reject(new Error('无法启动安装器：' + ((err && err.message) || err)));
      });
      child.once('spawn', () => {
        if (settled) return;
        settled = true;
        try { child.unref(); } catch { /* ignore */ }
        resolve(true);
      });
    });
  }

  /** 探测下载源：返回是否支持 Range、总大小；支持 302 与 API 资产地址 */
  async probeSource(url) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 20000);
    try {
      let r;
      try {
        r = await fetch(url, {
          headers: { 'User-Agent': 'FairyMusic-Updater', Accept: 'application/octet-stream', Range: 'bytes=0-0' },
          redirect: 'follow',
          signal: ac.signal,
        });
      } catch (err) {
        throw err;
      }
      if (r.status === 206) {
        const cr = r.headers.get('content-range') || '';
        const m = cr.match(/bytes\s+\d+-\d+\/(\d+)/i);
        const total = m ? Number(m[1]) : Number(r.headers.get('content-length') || 0);
        try { await r.body.cancel(); } catch { /* ignore */ }
        if (!total) throw new Error('服务器没有返回文件大小');
        return { range: true, total, etag: r.headers.get('etag') || '' };
      }
      if (r.status === 200) {
        const total = Number(r.headers.get('content-length') || 0);
        try { await r.body.cancel(); } catch { /* ignore */ }
        return { range: false, total, etag: r.headers.get('etag') || '' };
      }
      let txt = '';
      try { txt = (await r.text()).slice(0, 120); } catch { /* ignore */ }
      throw new Error(`下载失败（HTTP ${r.status}${txt ? '：' + txt : ''}）`);
    } finally {
      clearTimeout(timer);
    }
  }

  async probeSourceNoRange(url) {
    const r = await fetch(url, {
      headers: { 'User-Agent': 'FairyMusic-Updater', Accept: 'application/octet-stream' },
      redirect: 'follow',
      signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) throw new Error(`下载失败（HTTP ${r.status}）`);
    const total = Number(r.headers.get('content-length') || 0);
    try { if (r.body) await r.body.cancel(); } catch { /* ignore */ }
    return { range: false, total, etag: r.headers.get('etag') || '' };
  }

  async download(url, file, expectedSha, onProgress, opts = {}) {
    const wantSha = String(expectedSha || '').trim().toLowerCase();
    const expectedSize = Number(opts.expectedSize) || 0;
    let probe;
    try {
      probe = await this.probeSource(url);
    } catch (err) {
      probe = await this.probeSourceNoRange(url).catch(() => { throw err; });
    }
    const total = probe.total || 0;
    const part = `${file}.part`;
    const metaPath = `${file}.part.json`;
    const key = wantSha || url;
    const useRange = !!(probe.range && total >= RANGE_CHUNK_SIZE * 2);
    let meta = readJson(metaPath);
    const metaOk = !!meta && meta.key === key && Number(meta.total || 0) === total && (meta.mode === 'ranged' ? useRange : true);
    if (!metaOk) {
      try { await fsp.rm(part, { force: true }); } catch { /* ignore */ }
      try { await fsp.rm(metaPath, { force: true }); } catch { /* ignore */ }
      meta = { key, total, mode: useRange ? 'ranged' : 'single', done: [] };
      try { await fsp.writeFile(metaPath, JSON.stringify(meta)); } catch { /* ignore */ }
    }
    let result = null;
    if (useRange && meta.mode === 'ranged') {
      result = await this._downloadRanged(url, part, metaPath, meta, onProgress, total);
      if (result && result.rangeUnsupported) {
        try { await fsp.rm(part, { force: true }); } catch { /* ignore */ }
        meta = { key, total, mode: 'single', done: [] };
        try { await fsp.writeFile(metaPath, JSON.stringify(meta)); } catch { /* ignore */ }
        result = null;
      }
    }
    if (!result) {
      // 单连接（也支持断点续传）；如果已有 part 且探测不支持 Range，则只能从头下
      await this._downloadSingle(url, part, metaPath, meta, onProgress, total, !!probe.range);
    }
    // 校验大小与 SHA-256
    const st = await fsp.stat(part).catch(() => null);
    if (!st || !st.size) throw new Error('安装包下载不完整');
    if (expectedSize && st.size !== expectedSize) {
      try { await fsp.rm(part, { force: true }); await fsp.rm(metaPath, { force: true }); } catch { /* ignore */ }
      throw new Error('安装包大小校验失败，已取消更新');
    }
    let sha = '';
    if (wantSha) {
      sha = await sha256File(part);
      if (sha !== wantSha) {
        try { await fsp.rm(part, { force: true }); await fsp.rm(metaPath, { force: true }); } catch { /* ignore */ }
        throw new Error('安装包校验失败（sha256 不匹配），已取消更新');
      }
    }
    try { await fsp.rm(file, { force: true }); } catch { /* ignore */ }
    await fsp.rename(part, file);
    try { await fsp.rm(metaPath, { force: true }); } catch { /* ignore */ }
    return { sha, size: st.size };
  }

  async _downloadRanged(url, part, metaPath, meta, onProgress, total) {
    const chunkSize = RANGE_CHUNK_SIZE;
    const nChunks = Math.ceil(total / chunkSize);
    const done = new Set((Array.isArray(meta.done) ? meta.done : []).filter((n) => Number.isInteger(n) && n >= 0 && n < nChunks));
    const chunkLen = (i) => Math.min(chunkSize, total - i * chunkSize);
    let completedBytes = 0;
    for (const i of done) completedBytes += chunkLen(i);

    let st = await fsp.stat(part).catch(() => null);
    if (!st || st.size !== total) {
      const fh0 = await fsp.open(part, 'w');
      try { await fh0.truncate(total); } finally { await fh0.close(); }
    }
    const fh = await fsp.open(part, 'r+');
    try {
      let writeChain = Promise.resolve();
      const writeAt = (buf, pos) => {
        const p = writeChain.then(async () => {
          let off = 0;
          while (off < buf.length) {
            const { bytesWritten } = await fh.write(buf, off, buf.length - off, pos + off);
            if (!bytesWritten) throw new Error('写入安装包失败（磁盘可能已满）');
            off += bytesWritten;
          }
        });
        writeChain = p.catch(() => {});
        return p;
      };
      let metaChain = Promise.resolve();
      const saveMeta = () => {
        metaChain = metaChain.then(async () => {
          meta.done = [...done].sort((a, b) => a - b);
          try { await fsp.writeFile(metaPath, JSON.stringify(meta)); } catch { /* ignore */ }
        }).catch(() => {});
        return metaChain;
      };

      const queue = [];
      for (let i = 0; i < nChunks; i++) if (!done.has(i)) queue.push(i);
      let qi = 0;
      let got = completedBytes;
      let failed = null;
      let rangeUnsupported = false;
      let lastProgressAt = 0;
      const active = new Set();
      const failAll = (err) => {
        if (failed) return;
        failed = err;
        for (const c of active) { try { c.abort(); } catch { /* ignore */ } }
      };

      const worker = async () => {
        while (!failed) {
          const idx = queue[qi++];
          if (idx === undefined) return;
          const start = idx * chunkSize;
          const end = Math.min(total - 1, start + chunkSize - 1);
          let pos = start;
          let attempt = 0;
          while (pos <= end && !failed) {
            attempt++;
            const ac = new AbortController();
            active.add(ac);
            let idle = setTimeout(() => ac.abort(new Error('下载超时')), RANGE_IDLE_TIMEOUT);
            try {
              const r = await fetch(url, {
                headers: {
                  'User-Agent': 'FairyMusic-Updater',
                  Accept: 'application/octet-stream',
                  Range: `bytes=${pos}-${end}`,
                },
                redirect: 'follow',
                signal: ac.signal,
              });
              if (r.status === 200) {
                try { await r.body.cancel(); } catch { /* ignore */ }
                rangeUnsupported = true;
                failAll(new Error('服务器不支持分块下载'));
                return;
              }
              if (r.status !== 206) {
                let txt = '';
                try { txt = (await r.text()).slice(0, 100); } catch { /* ignore */ }
                throw new Error(`分块下载失败（HTTP ${r.status}${txt ? ' ' + txt : ''}）`);
              }
              const cr = r.headers.get('content-range') || '';
              const m = cr.match(/bytes\s+(\d+)-(\d+)\/(\d+)/i);
              if (m && Number(m[1]) !== pos) throw new Error('分块响应范围不一致');
              for await (const chunk of r.body) {
                clearTimeout(idle);
                idle = setTimeout(() => ac.abort(new Error('下载超时')), RANGE_IDLE_TIMEOUT);
                if (failed) return;
                const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                if (!buf.length) continue;
                if (pos + buf.length > end + 1) throw new Error('分块数据超出范围');
                await writeAt(buf, pos);
                pos += buf.length;
                got += buf.length;
                const now = Date.now();
                if (onProgress && (now - lastProgressAt > 120 || pos > end)) {
                  lastProgressAt = now;
                  onProgress(got, total);
                }
              }
              clearTimeout(idle);
              if (pos <= end) throw new Error('分块连接提前中断');
            } catch (err) {
              clearTimeout(idle);
              active.delete(ac);
              if (rangeUnsupported || failed) return;
              if (attempt >= 6) {
                failAll(err);
                return;
              }
              await sleep(Math.min(4000, 500 * Math.pow(2, attempt - 1)));
            } finally {
              active.delete(ac);
              clearTimeout(idle);
            }
          }
          done.add(idx);
          await saveMeta();
          if (onProgress) onProgress(got, total);
        }
      };

      const workerCount = Math.min(RANGE_MAX_CONNECTIONS, Math.max(1, queue.length));
      await Promise.all(Array.from({ length: workerCount }, () => worker()));
      await writeChain;
      await metaChain;
      if (failed && rangeUnsupported) return { rangeUnsupported: true };
      if (failed) throw failed;
      if (done.size !== nChunks) throw new Error('安装包下载不完整');
      meta.done = [...done].sort((a, b) => a - b);
      return { rangeUnsupported: false };
    } finally {
      try { await fh.close(); } catch { /* ignore */ }
    }
  }

  async _downloadSingle(url, part, metaPath, meta, onProgress, total, rangeAllowed) {
    let existing = 0;
    try { existing = (await fsp.stat(part)).size; } catch { existing = 0; }
    if (total && existing > total) {
      try { await fsp.rm(part, { force: true }); } catch { /* ignore */ }
      existing = 0;
    }
    if (total && existing === total) return;

    const headers = { 'User-Agent': 'FairyMusic-Updater', Accept: 'application/octet-stream' };
    if (existing > 0 && rangeAllowed) headers.Range = `bytes=${existing}-`;
    else existing = 0;

    const ac = new AbortController();
    let idle = setTimeout(() => ac.abort(new Error('下载超时')), SINGLE_IDLE_TIMEOUT);
    let r;
    try {
      r = await fetch(url, { headers, redirect: 'follow', signal: ac.signal });
      if (existing > 0 && r.status === 416) {
        try { await r.body.cancel(); } catch { /* ignore */ }
        clearTimeout(idle);
        const st = await fsp.stat(part).catch(() => null);
        if (st && total && st.size === total) return;
        try { await fsp.rm(part, { force: true }); } catch { /* ignore */ }
        return this._downloadSingle(url, part, metaPath, meta, onProgress, 0, false);
      }
      if (!r.ok || !r.body) {
        let txt = '';
        try { txt = (await r.text()).slice(0, 100); } catch { /* ignore */ }
        throw new Error(`下载失败（HTTP ${r.status}${txt ? ' ' + txt : ''}）`);
      }
      let append = existing > 0 && r.status === 206;
      if (existing > 0 && r.status === 200) {
        append = false;
        existing = 0;
      }
      const cl = Number(r.headers.get('content-length') || 0);
      if (!total && cl) total = append ? existing + cl : cl;
      let got = existing;
      const progressStream = async function* (source) {
        for await (const chunk of source) {
          clearTimeout(idle);
          idle = setTimeout(() => ac.abort(new Error('下载超时')), SINGLE_IDLE_TIMEOUT);
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          got += buf.length;
          if (onProgress) onProgress(got, total);
          yield buf;
        }
      };
      await pipeline(
        Readable.fromWeb(r.body),
        progressStream,
        fs.createWriteStream(part, { flags: append ? 'a' : 'w' })
      );
      clearTimeout(idle);
    } catch (err) {
      clearTimeout(idle);
      throw err;
    }
  }
}

module.exports = { Updater, cmpVer };