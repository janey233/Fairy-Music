#!/usr/bin/env node
/**
 * Fairy Music 发布打包脚本
 * 用法：
 *   node tools/pack-release.mjs              # 只打瘦身后的免安装目录 dist/Fairy Music-win32-x64
 *   node tools/pack-release.mjs --installer  # 同时调用 Inno Setup 编译安装包到 dist/installer
 *   node tools/pack-release.mjs --clean      # 先清空 dist 再打
 *   node tools/pack-release.mjs --no-kill    # 不结束正在运行的 Fairy Music / SonaAudio（本地验证用）
 *   SONA_PACK_OUT=<dir>                       # 指定输出目录，避免清空本地 dist 产物
 *
 * 瘦身点：
 *   - 不把测试夹具、预览图、tools（它们以 extra-resource 的 bin 形式单独进入 resources/bin）打进 app.asar
 *   - 剔除 kuromoji/test（22MB 测试词典）、kuromoji/build（未被 package.json main 引用）、doublearray/test
 *   - 剔除 Electron 自带语言包，仅保留 electronLanguages = zh-CN / en-US（省 ~46MB）；同时剔除 layout-audit、theme-shots、pack_*.log 等非运行文件
 *   - 清掉运行期可能残留的 debug.log
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { shouldTerminateRunningForPack } from './release-helpers.mjs';
import { buildWeb } from './build-web.mjs';

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(__filename), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = pkg.version;
const APP_NAME = pkg.productName || 'Fairy Music';
const OUT_DIR = process.env.SONA_PACK_OUT ? path.resolve(process.env.SONA_PACK_OUT) : path.join(ROOT, 'dist');
const OUT_NAME = `${APP_NAME}-win32-x64`;
const OUT_APP = path.join(OUT_DIR, OUT_NAME);

const argv = process.argv.slice(2);
const wantInstaller = argv.includes('--installer');
const wantClean = argv.includes('--clean');

// electronLanguages：仅保留 zh-CN / en-US 两个 Electron 语言包
const ELECTRON_LANGUAGES = Object.freeze(['zh-CN', 'en-US']);
const KEEP_LOCALES = new Set(ELECTRON_LANGUAGES.map((l) => `${l}.pak`));

function log(...a) {
  console.log('[pack]', ...a);
}

function dirSize(dir) {
  let total = 0;
  const walk = (d) => {
    let entries = [];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else {
        try {
          total += fs.statSync(p).size;
        } catch { /* ignore */ }
      }
    }
  };
  walk(dir);
  return total;
}

function fmt(n) {
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function fileSha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** v5.78：计算运行库指纹（不含 app.asar / update-base.json），用于判断能否走 app.asar 快速更新
 *  v6.2.2：FairyTaskbar.exe 由 .NET Framework csc 在每次打包时现场编译，MVID 随机导致字节每次不同；
 *  改为排除其二进制、改用源码 FairyTaskbar.cs 的哈希计入指纹，让同一份运行库在不同构建机得到稳定指纹；
 *  v6.2.3：源码哈希前统一换行符为 LF，避免 Windows 构建机 core.autocrlf 检出 CRLF 时再次漂移 */
async function computeRuntimeHash(root) {
  const files = [];
  const taskbarExeRel = 'resources/audio/FairyTaskbar.exe';
  const taskbarSrc = path.join(ROOT, 'tools', 'taskbar-host', 'FairyTaskbar.cs');
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.isFile()) {
        const rel = path.relative(root, p).split(path.sep).join('/');
        // 主程序 exe 会被不同构建机/系统语言下的 rcedit 写出不同字节，但内容与兼容性等价；
        // Electron 运行库版本由 version 文件覆盖，所以排除 exe 以免跨构建机的快速更新指纹漂移
        if (rel === 'resources/app.asar' || rel === 'resources/update-base.json' || /^[^/]+\.exe$/i.test(rel)) continue;
        if (rel === taskbarExeRel) continue;
        files.push({ p, rel, size: fs.statSync(p).size });
      }
    }
  };
  walk(root);
  if (fs.existsSync(taskbarSrc)) {
    // 按 LF 归一化后再计入，避免 Windows 构建机 core.autocrlf 把源码检出成 CRLF 时指纹漂移
    const raw = fs.readFileSync(taskbarSrc);
    const norm = Buffer.from(raw.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
    files.push({ p: taskbarSrc, rel: 'virtual/taskbar-host/FairyTaskbar.cs', size: norm.length, buf: norm });
  }
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  const h = crypto.createHash('sha256');
  for (const f of files) {
    h.update(`${f.rel}\0${f.size}\0`);
    if (f.buf) {
      h.update(f.buf);
    } else {
      await new Promise((resolve, reject) => {
        fs.createReadStream(f.p).on('data', (d) => h.update(d)).on('end', resolve).on('error', reject);
      });
    }
  }
  return h.digest('hex');
}

/** 在本机 electron 缓存里找已下载的 electron zip 目录，找不到就返回空（让 packager 自行下载） */
function findElectronZipDir() {
  if (process.env.ELECTRON_ZIP_DIR && fs.existsSync(process.env.ELECTRON_ZIP_DIR)) return process.env.ELECTRON_ZIP_DIR;
  const base = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'electron', 'Cache') : '';
  if (!base || !fs.existsSync(base)) return '';
  for (const name of fs.readdirSync(base)) {
    const d = path.join(base, name);
    try {
      if (!fs.statSync(d).isDirectory()) continue;
      const zip = fs.readdirSync(d).find((f) => /^electron-v.*-win32-x64\.zip$/.test(f));
      if (zip) return d;
    } catch { /* ignore */ }
  }
  return '';
}

function run(cmd, args, opts = {}) {
  log('run:', cmd, args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' '));
  const r = spawnSync(cmd, args, { stdio: 'inherit', cwd: ROOT, ...opts });
  if (r.status !== 0) {
    console.error(`[pack] 命令失败（exit ${r.status}）`);
    process.exit(r.status || 1);
  }
}

/* ------------------------------------------------------------------ */
/* 0. 准备：停掉可能正在占用 dist 的进程、清理旧目录                      */
/* ------------------------------------------------------------------ */
if (shouldTerminateRunningForPack({ argv, env: process.env })) {
  if (process.platform === 'win32') {
    for (const name of ['Fairy Music', 'SonaAudio']) {
      spawnSync('taskkill', ['/IM', `${name}.exe`, '/F', '/T'], { stdio: 'ignore' });
    }
  }
} else {
  log('已跳过结束运行中的进程（--no-kill / SONA_PACK_NO_KILL=1）');
}
if (wantClean && fs.existsSync(OUT_DIR)) fs.rmSync(OUT_DIR, { recursive: true, force: true });
if (fs.existsSync(OUT_APP)) fs.rmSync(OUT_APP, { recursive: true, force: true });

/* ------------------------------------------------------------------ */
/* 1. electron-packager 打包                                           */
/* ------------------------------------------------------------------ */
const packagerBin = path.join(ROOT, 'node_modules', '@electron', 'packager', 'bin', 'electron-packager.mjs');
if (!fs.existsSync(packagerBin)) {
  console.error('[pack] 找不到 @electron/packager，请先 npm install');
  process.exit(1);
}

// 需要从 app.asar 里排除的内容（正则相对项目根）
const IGNORE = [
  '^/(dist|release|test|tests|tools|docs|预览图|build|installer)($|/)',
  '^/(layout-audit|theme-shots)($|/)',
  '^/pack_.*\\.log$',
  '^/\\.gitattributes$',
  '^/\\.git($|/)', '^/\\.github($|/)',
  '^/(package-lock\\.json|\\.gitignore)$',
  '^/\\.cache($|/)',
  '^/src($|/)',
  '^/shared($|/)',
  '^/(mobile|services|contracts)($|/)',
  '^/native($|/)',
  '^/node_modules/kuromoji/test($|/)',
  '^/node_modules/kuromoji/build($|/)',
  '^/node_modules/doublearray/test($|/)',
  // zlibjs 只被 kuromoji 的浏览器端 loader 引用；Node 端走内置 zlib，开发版/测试文件全部不需要
  '^/node_modules/zlibjs/bin/.*\\.dev(\\.min)?\\.js$',
  '^/node_modules/zlibjs/(test|src|Gruntfile\\.js|package-lock\\.json)($|/)',
  '^/node_modules/kuromoji/.*\\.map$',
  '^/node_modules/.*/\\.github($|/)',
  // v5.58：youtubei.js 在 Node 端只走 exports 指向的 dist/src，bundle/ 是给浏览器 / CF Worker 的独立打包产物，可整体剔除
  '^/node_modules/youtubei\\.js/bundle($|/)',
  // meriyah 的 UMD 构建未被 Node 端引用；peerjs-js-binarypack 的 bun.lockb 不是运行期文件
  '^/node_modules/meriyah/dist/meriyah\\.umd\\.js$',
  '^/node_modules/peerjs-js-binarypack/bun\\.lockb$',
  // 其它包里附带的无用压缩包 / 文档目录
  '^/node_modules/.*/\\.(vscode|idea)(\\/|$)',
  '^/node_modules/.*\\.(zip|tgz)$',
  '\\.(md|markdown|ts|map)$',
];

// v7：不再下载 / 打包 FFmpeg。本地母带解码改由系统 Media Foundation 与独立轻量开源库（DSF/DFF 内置、
// WavPack、Monkey's Audio、AlacNet、NVorbis）完成，相关二进制随 tools/audio-host/bin 一起进入 resources/audio。

// v5.82：编译任务栏悬停辅助程序 FairyTaskbar.exe（UIA 定位任务栏按钮 + 隐藏系统缩略图预览）
// 与 ffmpeg 一样放进 extra-resource 的 bin 目录，安装后位于 resources/audio/FairyTaskbar.exe
try {
  const tWinDir = process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows';
  const tCscCandidates = [
    process.env.CSC,
    path.join(tWinDir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    path.join(tWinDir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  ].filter(Boolean);
  const tCsc = tCscCandidates.find((p) => fs.existsSync(p));
  const tSrc = path.join(ROOT, 'tools', 'taskbar-host', 'FairyTaskbar.cs');
  if (tCsc && fs.existsSync(tSrc)) {
    const wpfDir = path.join(path.dirname(tCsc), 'WPF');
    const tOut = path.join(ROOT, 'tools', 'audio-host', 'bin', 'FairyTaskbar.exe');
    fs.mkdirSync(path.dirname(tOut), { recursive: true });
    run(tCsc, [
      '/nologo', '/target:exe', '/platform:x64', '/optimize+',
      `/out:${tOut}`,
      '/r:System.dll', '/r:System.Core.dll',
      `/r:${path.join(wpfDir, 'UIAutomationClient.dll')}`,
      `/r:${path.join(wpfDir, 'UIAutomationTypes.dll')}`,
      `/r:${path.join(wpfDir, 'WindowsBase.dll')}`,
      tSrc,
    ]);
    log('任务栏悬停辅助程序:', tOut, fmt(fs.statSync(tOut).size));
  } else {
    log('提示：未找到 csc.exe 或 FairyTaskbar.cs，跳过任务栏辅助程序编译');
  }
} catch (e) { log('编译任务栏辅助程序失败:', e.message || e); }

// 打包前自动执行桌面端前端构建（esbuild 打包压缩 JS + 10 层 CSS 合并压缩），保证 app.asar 内产物与源码同步
// 不改动上方 IGNORE 与下方 computeRuntimeHash（runtimeHash 只哈希 app.asar 之外的运行库文件）
log('自动构建桌面端前端产物（tools/build-web.mjs --target desktop）…');
await buildWeb({ root: ROOT, target: 'desktop', write: true, minify: true });
log('桌面端前端产物已同步');

const tmpDir = path.join(os.tmpdir(), 'fairy-pack-tmp');
fs.mkdirSync(tmpDir, { recursive: true });

const args = [
  packagerBin,
  '.',
  APP_NAME,
  '--platform=win32',
  '--arch=x64',
  `--out=${OUT_DIR}`,
  '--overwrite',
  '--icon=assets/icon.ico',
  // kuromoji 整包与其纯 JS 依赖（async/doublearray/zlibjs）解包到 app.asar.unpacked，让独立 Worker 线程里的原生 fs 能直接读取，无需 Electron asar fs 补丁
  '--asar.unpack=**/node_modules/{kuromoji,doublearray,async,zlibjs}/**',
  '--prune=true',
  '--extra-resource=tools/audio-host/bin',
  '--win32metadata.CompanyName=Fairy Music',
  '--win32metadata.FileDescription=Fairy Music',
  '--win32metadata.ProductName=Fairy Music',
  `--win32metadata.InternalName=FairyMusic`,
  `--app-copyright=Copyright (c) ${new Date().getFullYear()} Fairy Music`,
  `--app-version=${VERSION}`,
  `--build-version=${VERSION}`,
];
const zipDir = findElectronZipDir();
if (zipDir) args.push(`--electron-zip-dir=${zipDir}`);
for (const ig of IGNORE) args.push(`--ignore=${ig}`);

// 用独立临时目录，避免依赖用户环境变量
const env = { ...process.env, TEMP: tmpDir, TMP: tmpDir };
run(process.execPath, args, { env });

/* ------------------------------------------------------------------ */
/* 2. 裁剪：语言包、调试日志                                            */
/* ------------------------------------------------------------------ */
log('裁剪前目录大小:', fmt(dirSize(OUT_APP)));

const localesDir = path.join(OUT_APP, 'locales');
let removedLocales = 0;
let keptLocales = 0;
if (fs.existsSync(localesDir)) {
  for (const f of fs.readdirSync(localesDir)) {
    if (KEEP_LOCALES.has(f)) {
      keptLocales++;
      continue;
    }
    fs.rmSync(path.join(localesDir, f), { force: true, recursive: true });
    removedLocales++;
  }
  log(`语言包：保留 ${keptLocales} 个，移除 ${removedLocales} 个`);
}

for (const junk of ['debug.log', 'chrome_debug.log', 'en-US-1.pak']) {
  const p = path.join(OUT_APP, junk);
  if (fs.existsSync(p)) {
    fs.rmSync(p, { force: true, recursive: true });
    log('清理残留:', junk);
  }
}

/* v5.68：整理安装后的运行时目录，让 resources 下的结构更直观 */
try {
  const oldBin = path.join(OUT_APP, 'resources', 'bin');
  const newAudio = path.join(OUT_APP, 'resources', 'audio');
  if (fs.existsSync(oldBin) && !fs.existsSync(newAudio)) {
    fs.renameSync(oldBin, newAudio);
    log('运行时目录：resources/bin → resources/audio');
  }
} catch (e) { log('整理 resources/audio 失败:', e.message || e); }

// v7：校验随包原生音频组件（不再包含独立 FFmpeg）
const audioDir = path.join(OUT_APP, 'resources', 'audio');
const requiredAudioFiles = [
  'SonaAudio.exe', 'NAudio.Core.dll', 'NAudio.Wasapi.dll', 'ALACDecoder.dll', 'NVorbis.dll',
  'System.Memory.dll', 'System.Buffers.dll', 'System.Numerics.Vectors.dll', 'System.Runtime.CompilerServices.Unsafe.dll',
  'wavpackdll.dll', 'MACDll64.dll',
];
for (const f of requiredAudioFiles) {
  if (!fs.existsSync(path.join(audioDir, f))) {
    console.error(`[pack] 打包结果缺少原生音频组件：resources/audio/${f}`);
    process.exit(1);
  }
}
if (fs.existsSync(path.join(audioDir, 'ffmpeg.exe'))) {
  console.error('[pack] 打包结果仍包含独立 ffmpeg.exe，请先清理 tools/audio-host/bin');
  process.exit(1);
}
log(`原生音频引擎：${requiredAudioFiles.length} 个组件已就绪（无独立 FFmpeg）`);

try {
  const licDir = path.join(OUT_APP, 'licenses');
  const moveLic = [
    ['LICENSE', 'Electron-LICENSE.txt'],
    ['LICENSES.chromium.html', 'Chromium-LICENSES.html'],
  ];
  let moved = false;
  for (const [src, dst] of moveLic) {
    const from = path.join(OUT_APP, src);
    if (!fs.existsSync(from)) continue;
    if (!moved) { fs.mkdirSync(licDir, { recursive: true }); moved = true; }
    fs.renameSync(from, path.join(licDir, dst));
  }
  if (moved) log('许可证文件已收进 runtime/licenses');
  // v7：随包独立解码库许可证
  const extraLics = [
    [path.join(ROOT, 'tools', 'audio-host', 'native', 'wavpack-LICENSE.txt'), 'wavpack-LICENSE.txt'],
    [path.join(ROOT, 'tools', 'audio-host', 'native', 'mac-LICENSE.txt'), 'monkeys-audio-LICENSE.txt'],
    [path.join(ROOT, 'tools', 'audio-host', 'nuget', 'alacnet', 'LICENSE'), 'alacnet-LICENSE.txt'],
    [path.join(ROOT, 'tools', 'audio-host', 'nuget', 'nvorbis', 'LICENSE'), 'nvorbis-LICENSE.txt'],
  ];
  for (const [src, dst] of extraLics) {
    if (!fs.existsSync(src)) continue;
    if (!fs.existsSync(licDir)) fs.mkdirSync(licDir, { recursive: true });
    fs.copyFileSync(src, path.join(licDir, dst));
  }
} catch (e) { log('整理 licenses 目录失败:', e.message || e); }

// v5.78：写入运行库指纹，供后续版本判定是否可以只替换 app.asar 完成秒级更新
// v6.2.1：同时记录原生组件版本，FFmpeg 等组件变化会改变 runtimeHash，旧版本会自动改走完整安装包
const runtimeHash = await computeRuntimeHash(OUT_APP);
const updateBasePath = path.join(OUT_APP, 'resources', 'update-base.json');
const updateBase = {
  version: VERSION,
  runtimeHash,
  components: {
    audioEngine: {
      version: '7.0',
      ffmpeg: false,
      decoders: ['Windows Media Foundation', 'DSF/DFF DSD', 'WavPack 5.9.0', "Monkey's Audio 13.73", 'AlacNet', 'NVorbis'],
    },
  },
};
fs.writeFileSync(updateBasePath, JSON.stringify(updateBase, null, 2) + '\n', 'utf8');
log(`运行库指纹: ${runtimeHash.slice(0, 16)}… → resources/update-base.json`);

const total = dirSize(OUT_APP);
log(`裁剪后目录大小: ${fmt(total)}  →  ${OUT_APP}`);
const exe = path.join(OUT_APP, `${APP_NAME}.exe`);
if (!fs.existsSync(exe)) {
  console.error('[pack] 未找到主程序 exe:', exe);
  process.exit(1);
}

/* ------------------------------------------------------------------ */
/* 3. 安装包（可选）                                                    */
/* ------------------------------------------------------------------ */
if (wantInstaller) {
  const candidates = [
    process.env.ISCC,
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Inno Setup 6', 'ISCC.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Inno Setup 6', 'ISCC.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Inno Setup 6', 'ISCC.exe'),
  ].filter(Boolean);
  const iscc = candidates.find((p) => fs.existsSync(p));
  if (!iscc) {
    console.error('[pack] 未找到 Inno Setup 编译器 ISCC.exe，请安装 Inno Setup 6 或设置环境变量 ISCC');
    process.exit(2);
  }
  const winDir = process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows';
  const cscCandidates = [
    process.env.CSC,
    path.join(winDir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    path.join(winDir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  ].filter(Boolean);
  const csc = cscCandidates.find((p) => fs.existsSync(p));
  if (!csc) {
    console.error('[pack] 未找到 .NET Framework 4.x 的 csc.exe，无法编译独立安装器界面');
    process.exit(2);
  }
  const iss = path.join(ROOT, 'installer', 'FairyMusic.iss');
  const uiCs = path.join(ROOT, 'installer', 'ui', 'InstallerForm.cs');
  const installerDir = path.join(OUT_DIR, 'installer');
  const payloadDir = path.join(installerDir, 'payload');
  const buildDir = path.join(installerDir, '_build');
  fs.rmSync(payloadDir, { recursive: true, force: true });
  fs.rmSync(buildDir, { recursive: true, force: true });
  fs.mkdirSync(buildDir, { recursive: true });
  // v5.78：发布 app.asar 快速更新包（与安装包一起作为 Release 资产，供后续小版本秒级更新）
  for (const f of fs.readdirSync(installerDir)) {
    if (/^Fairy-Music-app-.*\.asar$/i.test(f)) fs.rmSync(path.join(installerDir, f), { force: true });
  }
  const appAsar = path.join(OUT_APP, 'resources', 'app.asar');
  const asarAsset = path.join(installerDir, `Fairy-Music-app-${VERSION}.asar`);
  fs.copyFileSync(appAsar, asarAsset);
  log('快速更新包:', asarAsset, fmt(fs.statSync(asarAsset).size));

  // 1) Inno 编译静默安装负载（真正落盘、快捷方式与卸载项）
  run(iscc, [`/DAppVersion=${VERSION}`, `/DProjectRoot=${ROOT}`, iss]);
  const payload = path.join(payloadDir, `Fairy-Music-Payload-${VERSION}-x64.exe`);
  if (!fs.existsSync(payload)) {
    console.error('[pack] 静默安装负载未生成，请检查 ISCC 输出');
    process.exit(3);
  }
  log('静默负载:', payload, fmt(fs.statSync(payload).size));

  // 2) 统计安装后体积，生成 BuildInfo 供独立安装器显示真实进度
  const srcDir = path.join(OUT_DIR, 'Fairy Music-win32-x64');
  let installedBytes = 0;
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.isFile()) installedBytes += fs.statSync(p).size;
    }
  };
  if (fs.existsSync(srcDir)) walk(srcDir);
  const buildInfo = path.join(buildDir, 'BuildInfo.g.cs');
  fs.writeFileSync(buildInfo, `namespace FairyMusicSetup { internal static class BuildInfo { public const string AppVersion = "${VERSION}"; public const long InstalledBytes = ${Math.max(1, installedBytes)}L; } }\r\n`, 'utf8');

  // 3) 编译独立安装器界面（自定义 WinForms 窗口 + 内嵌静默负载）
  const setup = path.join(installerDir, `Fairy-Music-Setup-${VERSION}-x64.exe`);
  fs.rmSync(setup, { force: true });
  run(csc, [
    '/nologo', '/target:winexe', '/platform:x64', '/optimize+',
    `/out:${setup}`,
    '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', '/r:System.Core.dll',
    `/win32icon:${path.join(ROOT, 'assets', 'icon.ico')}`,
    `/resource:${path.join(ROOT, 'installer', 'brand', 'wizard-large.png')},wizard-large.png`,
    `/resource:${path.join(ROOT, 'assets', 'icon.ico')},app.ico`,
    `/resource:${payload},payload.exe`,
    buildInfo, uiCs,
  ]);
  fs.rmSync(payloadDir, { recursive: true, force: true });
  fs.rmSync(buildDir, { recursive: true, force: true });
  if (fs.existsSync(setup)) {
    log('独立安装器:', setup, fmt(fs.statSync(setup).size));
  } else {
    console.error('[pack] 安装包未生成，请检查编译输出');
    process.exit(3);
  }
}
log('完成');