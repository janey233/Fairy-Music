#!/usr/bin/env node
/**
 * Fairy Music — 生成渲染层热补丁 zip 与更新清单 manifest.json
 *
 * 用法：
 *   node tools/make-hotpatch.mjs
 *   node tools/make-hotpatch.mjs --base-url "https://github.com/<owner>/<repo>/releases/download/v5.36.0"
 *   node tools/make-hotpatch.mjs --notes "修复了 xxx" --min-version 5.36.0
 *
 * 产物（默认输出到 release/）：
 *   Fairy-Music-hotpatch-<version>.zip   —— 只含渲染层文件（index.html / *.css / js / assets）
 *   manifest.json                        —— 应用内「设置 → 关于 → 热补丁与在线更新」读取的清单
 *
 * 热补丁只覆盖渲染层；main/*.js 等主进程改动必须走完整安装包（manifest 里的 installerUrl）。
 * 详见 docs/HOTPATCH_AND_RELEASE.md。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RENDERER = path.join(ROOT, 'renderer');

function arg(name, def = '') {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1] !== undefined) return process.argv[i + 1];
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : def;
}
const hasFlag = (name) => process.argv.includes(`--${name}`);

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const version = arg('version', pkg.version);
const outDir = path.resolve(ROOT, arg('out', 'release'));
const baseUrl = arg('base-url', '').replace(/\/+$/, '');
const minVersion = arg('min-version', '5.36.0');
const publishedAt = arg('published-at', new Date().toISOString());

// 备注：--notes 优先，其次 release/notes/<version>.md，最后用包描述
let notes = arg('notes', '');
if (!notes) {
  const nf = path.join(ROOT, 'release', 'notes', `${version}.md`);
  if (fs.existsSync(nf)) notes = fs.readFileSync(nf, 'utf8').trim();
  else notes = `${pkg.productName || pkg.name} v${version}`;
}

/** 热补丁包含的渲染层文件（白名单，避免把测试/临时文件打进去） */
const INCLUDE = [
  'index.html',
  'desktop-lyrics.html',
  'tray-panel.html',
  'styles.css',
  'glass.css',
  'v538.css',
  'v539.css',
  'v541.css',
  'v542.css',
  'v543.css',
  'v545.css',
  'v548.css',
  'v549.css',
  'v550.css',
  'v551.css',
  'v552.css',
  'v553.css',
  'v554.css',
  'desktop-lyrics.css',
  'tray-panel.css',
  'tray-panel.js',
  'js',
  'assets',
];

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

/** Windows 自带 bsdtar 支持 -a 按扩展名生成 zip；其它平台尝试 zip 命令 */
function makeZip(stageDir, zipPath) {
  let r;
  if (process.platform === 'win32') {
    const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    r = spawnSync(tar, ['-a', '-c', '-f', zipPath, '-C', stageDir, '.'], { encoding: 'utf8' });
  } else {
    r = spawnSync('zip', ['-r', '-q', zipPath, '.'], { cwd: stageDir, encoding: 'utf8' });
  }
  if (r.status !== 0) {
    throw new Error(`压缩失败（${r.status}）：${(r.stderr || r.error?.message || '').toString().slice(0, 300)}`);
  }
}

const installerOnly = hasFlag('installer-only');

async function main() {
  await fsp.mkdir(outDir, { recursive: true });

  // 完整安装包（同目录 dist/installer 下按版本号找）
  let installerName = '';
  let installerSha = '';
  let installerSize = 0;
  const setupDir = path.join(ROOT, 'dist', 'installer');
  const candidates = [
    arg('installer', ''),
    path.join(setupDir, `Fairy-Music-Setup-${version}-x64.exe`),
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) {
      installerName = path.basename(c);
      installerSha = await sha256File(c);
      installerSize = (await fsp.stat(c)).size;
      break;
    }
  }

  const abs = (name) => (baseUrl ? `${baseUrl}/${name}` : name);

  // v5.78：发布资源精简为「安装包 + manifest.json + 可选 app.asar 快速更新包」；保留 --installer-only 供默认发版使用
  if (installerOnly) {
    if (!installerName) throw new Error(`未找到安装包 dist/installer/Fairy-Music-Setup-${version}-x64.exe`);
    let asarName = '';
    let asarSha = '';
    let asarSize = 0;
    const asarPath = path.join(setupDir, `Fairy-Music-app-${version}.asar`);
    if (fs.existsSync(asarPath)) {
      asarName = path.basename(asarPath);
      asarSha = await sha256File(asarPath);
      asarSize = (await fsp.stat(asarPath)).size;
    }
    let runtimeHash = '';
    let components = null;
    try {
      const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'dist', 'Fairy Music-win32-x64', 'resources', 'update-base.json'), 'utf8'));
      runtimeHash = String(base.runtimeHash || '').toLowerCase();
      if (base.components && typeof base.components === 'object') components = base.components;
    } catch { /* 旧构建没有指纹时仍可走完整安装包 */ }
    const manifest = {
      version,
      notes,
      publishedAt,
      installerUrl: abs(installerName),
      installerSha256: installerSha,
      installerSize,
      ...(asarName && runtimeHash ? {
        asarUrl: abs(asarName),
        asarSha256: asarSha,
        asarSize,
        runtimeHash,
        ...(components ? { components } : {}),
      } : {}),
    };
    const manifestPath = path.join(outDir, 'manifest.json');
    await fsp.writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    console.log(`✔ 安装包：${installerName}  (${(installerSize / 1048576).toFixed(2)} MB, sha256 ${installerSha.slice(0, 12)}…)`);
    if (asarName && runtimeHash) {
      console.log(`✔ 快速包：${asarName}  (${(asarSize / 1048576).toFixed(2)} MB, sha256 ${asarSha.slice(0, 12)}…)`);
    } else {
      console.log('ℹ 未找到 app.asar 快速更新包或运行库指纹，本次仅提供完整安装包更新');
    }
    console.log(`✔ 清单  ：${path.relative(ROOT, manifestPath)}（安装包 + 快速更新）`);
    if (!hasFlag('quiet')) console.log(JSON.stringify(manifest, null, 2));
    return;
  }

  const stage = path.join(outDir, '.stage-hotpatch');
  await fsp.rm(stage, { recursive: true, force: true });
  await fsp.mkdir(stage, { recursive: true });

  let copied = 0;
  for (const rel of INCLUDE) {
    const src = path.join(RENDERER, rel);
    if (!fs.existsSync(src)) continue;
    await fsp.cp(src, path.join(stage, rel), {
      recursive: true,
      filter: (s) => !/(^|[\\/])(\.DS_Store|Thumbs\.db|node_modules|__pycache__)$/.test(s),
    });
    copied++;
  }
  if (!fs.existsSync(path.join(stage, 'index.html'))) {
    throw new Error('renderer/index.html 不存在，无法生成热补丁');
  }

  const zipName = `Fairy-Music-hotpatch-${version}.zip`;
  const zipPath = path.join(outDir, zipName);
  await fsp.rm(zipPath, { force: true });
  makeZip(stage, zipPath);
  await fsp.rm(stage, { recursive: true, force: true });

  const [sha256, stat] = await Promise.all([sha256File(zipPath), fsp.stat(zipPath)]);

  const manifest = {
    version,
    notes,
    publishedAt,
    minVersion,
    hotpatchUrl: abs(zipName),
    sha256,
    size: stat.size,
    ...(installerName
      ? { installerUrl: abs(installerName), installerSha256: installerSha, installerSize }
      : {}),
  };
  const manifestPath = path.join(outDir, 'manifest.json');
  await fsp.writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  console.log(`✔ 热补丁：${path.relative(ROOT, zipPath)}  (${(stat.size / 1024).toFixed(1)} KB, ${copied} 项)`);
  console.log(`  sha256 : ${sha256}`);
  if (installerName) console.log(`✔ 安装包：${installerName}  (${(installerSize / 1048576).toFixed(2)} MB, sha256 ${installerSha.slice(0, 12)}…)`);
  console.log(`✔ 清单  ：${path.relative(ROOT, manifestPath)}`);
  if (!hasFlag('quiet')) console.log(JSON.stringify(manifest, null, 2));
}

main().catch((err) => {
  console.error('生成热补丁失败：', err && err.message ? err.message : err);
  process.exit(1);
});