#!/usr/bin/env node
/**
 * 同步随包 FFmpeg 转码组件（Windows x64）
 *
 * 版本、下载地址、体积与 SHA-256 全部固定在同目录的 ffmpeg.lock.json 中：
 *   node tools/fetch-ffmpeg.mjs                 # 缺失/不匹配时从锁定源下载并校验
 *   node tools/fetch-ffmpeg.mjs --check         # 只校验现有文件，不下载
 *   node tools/fetch-ffmpeg.mjs --offline       # 只允许使用本地缓存
 *   node tools/fetch-ffmpeg.mjs --force         # 忽略现有文件，强制重新展开
 *   node tools/fetch-ffmpeg.mjs --archive x.zip # 使用已下载的锁定压缩包
 *
 * 打包脚本 pack-release.mjs 与 GitHub Actions 发布流程都会调用本脚本，
 * 因此任何一次发布使用的 ffmpeg.exe 都可以由 lock 文件复现与校验。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOCK_PATH = path.join(ROOT, 'tools', 'ffmpeg.lock.json');
const BIN_DIR = path.join(ROOT, 'tools', 'audio-host', 'bin');
const EXE_PATH = path.join(BIN_DIR, 'ffmpeg.exe');
const LICENSE_PATH = path.join(BIN_DIR, 'ffmpeg-LICENSE.txt');
const BUILD_PATH = path.join(BIN_DIR, 'ffmpeg-build.json');
const CACHE_DIR = path.join(ROOT, 'tools', '.cache', 'ffmpeg');

const argv = process.argv.slice(2);
const quiet = argv.includes('--quiet');
const checkOnly = argv.includes('--check');
const offline = argv.includes('--offline');
const force = argv.includes('--force');
const archiveArgIndex = argv.indexOf('--archive');
const archiveArg = archiveArgIndex >= 0 ? String(argv[archiveArgIndex + 1] || '') : '';
const localArchive = archiveArg || String(process.env.FFMPEG_ARCHIVE || '');

function log(...args) {
  if (!quiet) console.log('[ffmpeg]', ...args);
}

function toHex(hash) {
  return String(hash || '').toLowerCase();
}

async function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file)
      .on('data', (d) => h.update(d))
      .on('end', () => resolve(h.digest('hex')))
      .on('error', reject);
  });
}

async function matchesFile(file, expectedSize, expectedSha) {
  try {
    const st = await fsp.stat(file);
    if (!st.isFile() || (expectedSize && st.size !== expectedSize)) return false;
    const sha = await sha256File(file);
    return toHex(sha) === toHex(expectedSha);
  } catch {
    return false;
  }
}

function runTar(args) {
  const tar = process.platform === 'win32'
    ? path.join(process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows', 'System32', 'tar.exe')
    : 'tar';
  const r = spawnSync(tar, args, { encoding: 'utf8', windowsHide: true });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || `tar exit ${r.status}`).toString().trim().slice(0, 400));
}

async function downloadArchive(lock, dest) {
  const expectedSize = Number(lock.archiveSize) || 0;
  const expectedSha = toHex(lock.archiveSha256);
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const part = `${dest}.part`;
  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      try { await fsp.rm(part, { force: true }); } catch { /* ignore */ }
      log(`下载锁定版本 ${lock.version}（第 ${attempt} 次）…`);
      const controller = new AbortController();
      let idleTimer = setTimeout(() => controller.abort(new Error('下载超时')), 60000);
      const res = await fetch(lock.source, {
        redirect: 'follow',
        signal: controller.signal,
        headers: { 'User-Agent': 'FairyMusic-FFmpeg-Sync' },
      });
      if (!res.ok || !res.body) throw new Error(`下载失败（HTTP ${res.status}）`);
      const total = Number(res.headers.get('content-length') || 0) || expectedSize;
      let got = 0;
      let lastLog = 0;
      const source = Readable.fromWeb(res.body);
      const progress = async function* (stream) {
        for await (const chunk of stream) {
          clearTimeout(idleTimer);
          idleTimer = setTimeout(() => controller.abort(new Error('下载超时')), 60000);
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          got += buf.length;
          if (!quiet && total > 0) {
            const pct = Math.floor((got / total) * 100);
            if (pct >= lastLog + 10 || pct === 100) {
              lastLog = pct - (pct % 10);
              log(`下载中 ${pct}% (${(got / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MB)`);
            }
          }
          yield buf;
        }
      };
      try {
        await pipeline(source, progress, fs.createWriteStream(part));
      } finally {
        clearTimeout(idleTimer);
      }
      const st = await fsp.stat(part);
      if (expectedSize && st.size !== expectedSize) throw new Error(`压缩包大小不匹配（${st.size} ≠ ${expectedSize}）`);
      const sha = await sha256File(part);
      if (sha !== expectedSha) throw new Error(`压缩包 SHA-256 不匹配（${sha.slice(0, 12)}…）`);
      try { await fsp.rm(dest, { force: true }); } catch { /* ignore */ }
      await fsp.rename(part, dest);
      log(`压缩包校验通过：${lock.archiveSha256.slice(0, 12)}…（${(st.size / 1048576).toFixed(1)} MB）`);
      return dest;
    } catch (err) {
      lastErr = err;
      try { await fsp.rm(part, { force: true }); } catch { /* ignore */ }
      if (attempt < 3) await new Promise((r) => setTimeout(r, 1200 * attempt));
    }
  }
  throw new Error(`下载 FFmpeg 压缩包失败：${(lastErr && lastErr.message) || lastErr}`);
}

async function ensureArchive(lock) {
  const cached = path.join(CACHE_DIR, `${toHex(lock.archiveSha256)}.zip`);
  if (await matchesFile(cached, lock.archiveSize, lock.archiveSha256)) return cached;

  if (localArchive) {
    const src = path.resolve(localArchive);
    if (!fs.existsSync(src)) throw new Error(`指定的压缩包不存在：${src}`);
    if (!(await matchesFile(src, lock.archiveSize, lock.archiveSha256))) {
      throw new Error(`指定的压缩包与 ffmpeg.lock.json 不匹配：${src}`);
    }
    await fsp.mkdir(path.dirname(cached), { recursive: true });
    await fsp.copyFile(src, `${cached}.part`);
    try { await fsp.rm(cached, { force: true }); } catch { /* ignore */ }
    await fsp.rename(`${cached}.part`, cached);
    return cached;
  }
  if (offline) {
    throw new Error('本地没有匹配的 FFmpeg 压缩包缓存，且当前为 --offline 模式');
  }
  return downloadArchive(lock, cached);
}

async function installFile(src, dest) {
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.tmp-${process.pid}`;
  await fsp.copyFile(src, tmp);
  try {
    await fsp.rm(dest, { force: true });
    await fsp.rename(tmp, dest);
  } catch (err) {
    try { await fsp.rm(tmp, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

async function main() {
  const lock = JSON.parse(await fsp.readFile(LOCK_PATH, 'utf8'));
  const exeOk = await matchesFile(EXE_PATH, lock.exeSize, lock.exeSha256);
  const licOk = await matchesFile(LICENSE_PATH, lock.licenseSize, lock.licenseSha256);
  let buildOk = false;
  try {
    const b = JSON.parse(await fsp.readFile(BUILD_PATH, 'utf8'));
    buildOk = String(b.version || '') === String(lock.version) && toHex(b.sha256) === toHex(lock.exeSha256);
  } catch { /* 重新生成 */ }

  if (exeOk && licOk && buildOk && !force) {
    log(`已就绪：${lock.version}（sha256 ${toHex(lock.exeSha256).slice(0, 12)}…）`);
    return;
  }
  if (checkOnly) {
    const miss = [];
    if (!exeOk) miss.push('ffmpeg.exe');
    if (!licOk) miss.push('ffmpeg-LICENSE.txt');
    if (!buildOk) miss.push('ffmpeg-build.json');
    throw new Error(`ffmpeg 组件校验失败：${miss.join(', ')} 缺失或哈希不匹配（请先运行 node tools/fetch-ffmpeg.mjs）`);
  }

  log(`安装 FFmpeg ${lock.version}（${lock.license}）…`);
  const archive = await ensureArchive(lock);
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'fairy-ffmpeg-'));
  try {
    const exeMember = String(lock.exeMember || '').replace(/\\/g, '/');
    const licMember = String(lock.licenseMember || '').replace(/\\/g, '/');
    try {
      runTar(['-xf', archive, '-C', tmp, exeMember, licMember]);
    } catch (firstErr) {
      try {
        runTar(['-xf', archive, '-C', tmp]);
      } catch {
        throw firstErr;
      }
    }
    const exeSrc = path.join(tmp, ...exeMember.split('/'));
    const licSrc = path.join(tmp, ...licMember.split('/'));
    if (!fs.existsSync(exeSrc)) throw new Error(`压缩包内未找到 ${exeMember}`);
    if (!fs.existsSync(licSrc)) throw new Error(`压缩包内未找到 ${licMember}`);
    if (!(await matchesFile(exeSrc, lock.exeSize, lock.exeSha256))) {
      throw new Error('展开后的 ffmpeg.exe 与 lock 文件记录的 SHA-256 不匹配');
    }
    if (!(await matchesFile(licSrc, lock.licenseSize, lock.licenseSha256))) {
      throw new Error('展开后的 LICENSE.txt 与 lock 文件记录的 SHA-256 不匹配');
    }
    await installFile(exeSrc, EXE_PATH);
    await installFile(licSrc, LICENSE_PATH);
    const build = {
      name: lock.name,
      version: lock.version,
      branch: lock.branch,
      license: lock.license,
      source: lock.source,
      sourceTag: lock.sourceTag,
      size: lock.exeSize,
      sha256: lock.exeSha256,
    };
    await fsp.writeFile(BUILD_PATH, JSON.stringify(build, null, 2) + '\n', 'utf8');
    log(`已安装：${lock.version}（sha256 ${toHex(lock.exeSha256).slice(0, 12)}…）→ ${path.relative(ROOT, EXE_PATH)}`);
  } finally {
    try { await fsp.rm(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

main().catch((err) => {
  console.error('[ffmpeg]', (err && err.message) || err);
  process.exit(1);
});