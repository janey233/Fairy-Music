import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Updater } = require('../../main/updater.js');

const REPO = 'janey233/Fairy-Music';
const RELEASE_MANIFEST = `https://github.com/${REPO}/releases/latest/download/manifest.json`;
const JSDELIVR = `https://cdn.jsdelivr.net/gh/${REPO}@main/release/manifest.json`;
const RAW_MAIN = `https://raw.githubusercontent.com/${REPO}/main/release/manifest.json`;
const RAW_MASTER = `https://raw.githubusercontent.com/${REPO}/master/release/manifest.json`;
const API_LATEST = `https://api.github.com/repos/${REPO}/releases/latest`;
const API_TAG = (v) => `https://api.github.com/repos/${REPO}/releases/tags/${encodeURIComponent(v)}`;

const SHA_INSTALLER = 'a'.repeat(64);
const SHA_ASAR = 'b'.repeat(64);
const API_SHA_INSTALLER = 'c'.repeat(64);
const API_SHA_ASAR = 'd'.repeat(64);

function makeManifest(version, { installerSha = SHA_INSTALLER, asarSha = SHA_ASAR } = {}) {
  return {
    version,
    notes: 'test',
    installerUrl: `Fairy-Music-Setup-${version}-x64.exe`,
    installerSha256: installerSha,
    installerSize: 1111111,
    asarUrl: `Fairy-Music-app-${version}.asar`,
    asarSha256: asarSha,
    asarSize: 2222222,
    runtimeHash: 'runtime-1',
  };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

function makeUpdater(appVersion = '6.7.0') {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'fairy-updater-test-'));
  const updater = new Updater({
    store: { get: () => ({}) },
    userData,
    appVersion,
    onState: () => {},
    resourcesPath: userData,
    isPackaged: false,
  });
  return { updater, userData };
}

function withFetch(mock, fn) {
  const prev = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    assert.ok(opts && opts.signal, '每次 fetch 必须携带超时 signal');
    return mock(String(url), opts);
  };
  return Promise.resolve().then(fn).finally(() => { globalThis.fetch = prev; });
}

test('feedCandidates：GitHub Releases 直链排第一，jsdelivr/raw 仅作兜底', () => {
  const { updater, userData } = makeUpdater();
  try {
    assert.deepEqual(updater.feedCandidates(REPO), [RELEASE_MANIFEST, JSDELIVR, RAW_MAIN, RAW_MASTER]);
    assert.deepEqual(updater.fallbackFeedCandidates(REPO), [JSDELIVR, RAW_MAIN, RAW_MASTER]);
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
  }
});

test('check：优先 GitHub Releases API，并优先使用 GitHub Asset 的 digest（sha256）', async () => {
  const { updater, userData } = makeUpdater('6.7.0');
  const calls = [];
  const assetManifestUrl = 'https://api.github.com/repos/janey233/Fairy-Music/releases/assets/100';
  try {
    await withFetch(async (url) => {
      calls.push(url);
      if (url === API_LATEST) {
        return jsonResponse({
          tag_name: 'v6.8.0',
          body: 'release notes',
          assets: [
            { name: 'manifest.json', url: assetManifestUrl, digest: `sha256:${'0'.repeat(64)}` },
            { name: 'Fairy-Music-Setup-6.8.0-x64.exe', url: 'https://api.github.com/assets/200', digest: `sha256:${API_SHA_INSTALLER}`, size: 1111111 },
            { name: 'Fairy-Music-app-6.8.0.asar', url: 'https://api.github.com/assets/300', digest: `sha256:${API_SHA_ASAR}`, size: 2222222 },
          ],
        });
      }
      if (url === assetManifestUrl) {
        // 清单里的旧 sha 与 GitHub Asset digest 不一致时，必须以 Asset digest 为准
        return jsonResponse({ ...makeManifest('6.8.0', { installerSha: SHA_INSTALLER, asarSha: SHA_ASAR }), version: '6.8.0' });
      }
      throw new Error(`不应请求：${url}`);
    }, async () => {
      const res = await updater.check(REPO);
      assert.equal(res.state.status, 'available');
      assert.equal(res.state.hasUpdate, true);
      assert.equal(res.remote.source, 'api');
      assert.equal(res.remote.version, '6.8.0');
      assert.equal(res.remote.installerSha256, API_SHA_INSTALLER);
      assert.equal(res.remote.asarSha256, API_SHA_ASAR);
      assert.equal(calls[0], API_LATEST);
      assert.equal(calls.length, 2);
    });
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
  }
});

test('check：API 失败时先试 GitHub Releases 直链 manifest，不提前请求 jsdelivr/raw', async () => {
  const { updater, userData } = makeUpdater('6.7.0');
  const calls = [];
  try {
    await withFetch(async (url) => {
      calls.push(url);
      if (url === API_LATEST) throw new Error('api rate limited');
      if (url === RELEASE_MANIFEST) return jsonResponse(makeManifest('6.8.0'));
      throw new Error(`不应请求：${url}`);
    }, async () => {
      const res = await updater.check(REPO);
      assert.equal(res.state.status, 'available');
      assert.equal(res.remote.source, 'release');
      assert.equal(res.remote.version, '6.8.0');
      assert.deepEqual(calls, [API_LATEST, RELEASE_MANIFEST]);
    });
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
  }
});

test('check：GitHub Release 域不可达才回退 jsdelivr，并用 Release 资产 digest 复核兜底清单', async () => {
  const { updater, userData } = makeUpdater('6.7.0');
  const calls = [];
  try {
    await withFetch(async (url) => {
      calls.push(url);
      if (url === API_LATEST || url === RELEASE_MANIFEST) throw new Error('GitHub Release 域不可达');
      if (url === JSDELIVR) return jsonResponse(makeManifest('6.8.0'));
      if (url === API_TAG('v6.8.0')) {
        return jsonResponse({
          tag_name: 'v6.8.0',
          assets: [
            { name: 'Fairy-Music-Setup-6.8.0-x64.exe', url: 'https://api.github.com/assets/200', digest: `sha256:${SHA_INSTALLER}`, size: 1111111 },
            { name: 'Fairy-Music-app-6.8.0.asar', url: 'https://api.github.com/assets/300', digest: `sha256:${SHA_ASAR}`, size: 2222222 },
          ],
        });
      }
      throw new Error(`不应请求：${url}`);
    }, async () => {
      const res = await updater.check(REPO);
      assert.equal(res.state.status, 'available');
      assert.equal(res.remote.source, 'fallback');
      assert.equal(res.remote.fallbackUrl, JSDELIVR);
      assert.equal(res.remote.version, '6.8.0');
      assert.equal(res.remote.installerSha256, SHA_INSTALLER);
      assert.deepEqual(calls, [API_LATEST, RELEASE_MANIFEST, JSDELIVR, API_TAG('v6.8.0')]);
    });
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
  }
});

test('check：兜底清单版本低于本地版本时拒绝使用', async () => {
  const { updater, userData } = makeUpdater('6.7.0');
  const calls = [];
  try {
    await withFetch(async (url) => {
      calls.push(url);
      if (url === API_LATEST || url === RELEASE_MANIFEST) throw new Error('unreachable');
      if (url === JSDELIVR || url === RAW_MAIN || url === RAW_MASTER) return jsonResponse(makeManifest('6.6.1'));
      throw new Error(`不应请求：${url}`);
    }, async () => {
      const res = await updater.check(REPO);
      assert.equal(res.state.status, 'error');
      assert.equal(res.state.hasUpdate, false);
      assert.equal(res.remote, null);
      assert.match(res.state.error, /低于当前版本/);
      assert.ok(!calls.some((u) => u.includes('/releases/tags/')));
    });
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
  }
});

test('check：兜底清单版本高于 Release 可下载资产/无法取得 SHA-256 时阻止更新', async () => {
  const { updater, userData } = makeUpdater('6.7.0');
  const calls = [];
  try {
    await withFetch(async (url) => {
      calls.push(url);
      if (url === API_LATEST || url === RELEASE_MANIFEST) throw new Error('unreachable');
      if (url === JSDELIVR || url === RAW_MAIN || url === RAW_MASTER) return jsonResponse(makeManifest('6.9.0'));
      if (url === API_TAG('v6.9.0') || url === API_TAG('6.9.0')) return jsonResponse({ message: 'Not Found' }, 404);
      if (url.includes('/releases/download/v6.9.0/manifest.json')) return jsonResponse({ message: 'Not Found' }, 404);
      throw new Error(`不应请求：${url}`);
    }, async () => {
      const res = await updater.check(REPO);
      assert.equal(res.state.status, 'error');
      assert.equal(res.state.hasUpdate, false);
      assert.equal(res.remote, null);
      assert.match(res.state.error, /无法从 GitHub Release 获取对应 SHA-256/);
      assert.ok(!calls.some((u) => /download|installer/i.test(u) && !u.includes('manifest.json')));
    });
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
  }
});

test('validateFallbackWithChecksums：清单 sha 与 Release digest 不一致、版本超前均拒绝', () => {
  const { updater, userData } = makeUpdater('6.7.0');
  try {
    const remote = updater.normalizeManifest(makeManifest('6.8.0'), JSDELIVR);
    const checksums = {
      version: '6.8.0',
      source: 'api-tag',
      installer: { name: 'Fairy-Music-Setup-6.8.0-x64.exe', digest: `sha256:${API_SHA_INSTALLER}`, size: 1111111 },
      asar: { name: 'Fairy-Music-app-6.8.0.asar', digest: `sha256:${API_SHA_ASAR}`, size: 2222222 },
    };
    assert.throws(() => updater.validateFallbackWithChecksums({ ...remote }, checksums), /digest 不一致/);
    assert.throws(
      () => updater.validateFallbackWithChecksums({ ...remote }, { ...checksums, version: '6.7.0' }),
      /高于 GitHub Release 可下载资产版本/
    );
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
  }
});

test('check：兜底清单版本与本地相同则直接判定已是最新，不触发额外校验请求', async () => {
  const { updater, userData } = makeUpdater('6.7.0');
  const calls = [];
  try {
    await withFetch(async (url) => {
      calls.push(url);
      if (url === API_LATEST || url === RELEASE_MANIFEST) throw new Error('unreachable');
      if (url === JSDELIVR) return jsonResponse(makeManifest('6.7.0'));
      throw new Error(`不应请求：${url}`);
    }, async () => {
      const res = await updater.check(REPO);
      assert.equal(res.state.status, 'latest');
      assert.equal(res.state.hasUpdate, false);
      assert.equal(res.remote.source, 'fallback');
      assert.deepEqual(calls, [API_LATEST, RELEASE_MANIFEST, JSDELIVR]);
    });
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
  }
});