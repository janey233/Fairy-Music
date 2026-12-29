#!/usr/bin/env node
/**
 * Fairy Music — 桌面端 / 安卓端统一前端构建脚本（基于 esbuild）
 *
 * 职责：
 *  - 桌面端：把桌面入口 JS（后续拆分到 src/desktop/modules 与 shared/）打包为 IIFE 压缩 bundle；
 *    按固定级联顺序合并 10 个语义 CSS 模块并压缩为单个样式表；从 src/desktop/index.html 生成 renderer/index.html。
 *  - 安卓端：以 src/android/ 为入口外壳与移动端专属源码（金刚键 / 手势 / 横屏模式适配保留在这里），
 *    打包 import 自 shared/ 的共享逻辑后压缩输出到 android/app/src/main/assets/www/；
 *    压缩 styles.css；原样同步入口 HTML。不会触碰 assets/www 下未由本脚本管理的文件（peerjs、vendor、图标等）。
 *  - sourcemap：外部 .map 文件统一写入 .cache/sourcemaps/（已在 .gitignore 忽略，不进 app.asar，也不进 APK）。
 *
 * 用法：
 *   node tools/build-web.mjs                         # 构建桌面 + 安卓前端并写入目标目录
 *   node tools/build-web.mjs --target desktop        # 只构建桌面端
 *   node tools/build-web.mjs --target android        # 只构建安卓端
 *   node tools/build-web.mjs --dev                   # 开发模式（不压缩，便于本地断点调试）
 *   node tools/build-web.mjs --check                 # 只校验磁盘产物是否与源码一致，不写入（CI / 测试用）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
export const ROOT = path.resolve(path.dirname(__filename), '..');

/** 桌面 10 个语义样式模块的固定级联顺序（不得调整顺序，skins.css 负责最终皮肤与守卫兜底） */
export const DESKTOP_CSS_ORDER = Object.freeze([
  'motion.css',
  'styles.css',
  'glass.css',
  'layout.css',
  'components.css',
  'player-bar.css',
  'lyrics.css',
  'modals.css',
  'settings.css',
  'skins.css',
]);

/** 桌面 JS 入口：src/desktop/app.js（ESM，import shared/ 纯逻辑与公共 UI 组件，经 esbuild 打包压缩为 IIFE） */
export const DESKTOP_ENTRY_REL = 'src/desktop/app.js';

/** 去掉输出末尾的 sourceMappingURL 注释（map 文件统一归档到 .cache/sourcemaps/，避免运行时请求不存在的 .map） */
function stripSourceMappingUrl(code) {
  return String(code).replace(/\s*(?:\/\/[#@]\s*sourceMappingURL=[^\r\n]+|\/\*[#@]\s*sourceMappingURL=[\s\S]*?\*\/)\s*$/, '') + '\n';
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function writeIfChanged(file, content, changedList) {
  const buf = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
  if (fs.existsSync(file)) {
    const cur = fs.readFileSync(file);
    if (cur.equals(buf)) return false;
  }
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, buf);
  if (changedList) changedList.push(file);
  return true;
}

async function bundleJs(entryAbsPath, { minify, target, sourcefileLabel }) {
  const result = await esbuild.build({
    entryPoints: [entryAbsPath],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target,
    minify,
    sourcemap: true,
    write: false,
    outfile: path.resolve(ROOT, '.cache/esbuild-out', sourcefileLabel.split(' ')[0] + '.js'),
    legalComments: 'none',
    charset: 'utf8',
    logLevel: 'warning',
  });
  const jsFile = result.outputFiles.find((f) => f.path.endsWith('.js'));
  const mapFile = result.outputFiles.find((f) => f.path.endsWith('.js.map'));
  if (!jsFile || !mapFile) throw new Error(`esbuild JS 构建产物不完整（${sourcefileLabel}）`);
  const mapText = typeof mapFile.text === 'string' ? mapFile.text : Buffer.from(mapFile.contents).toString('utf8');
  return { code: stripSourceMappingUrl(jsFile.text), map: mapText };
}

async function minifyCss(cssText, { minify, sourcefile }) {
  const res = await esbuild.transform(cssText, {
    loader: 'css',
    minify,
    sourcemap: true,
    sourcefile,
    legalComments: 'none',
    charset: 'utf8',
  });
  const mapText = res.map ? (typeof res.map === 'string' ? res.map : JSON.stringify(res.map)) : '';
  return { code: stripSourceMappingUrl(res.code), map: mapText };
}

/** 构建桌面端产物（内存计算，不直接写盘，便于测试与 --check） */
export async function buildDesktopWeb({ root = ROOT, minify = true } = {}) {
  const rendererDir = path.join(root, 'renderer');
  const cssParts = DESKTOP_CSS_ORDER.map((name) => {
    const p = path.join(rendererDir, name);
    if (!fs.existsSync(p)) throw new Error(`缺少桌面语义样式模块：renderer/${name}`);
    return `/* === layer: ${name} === */\n` + fs.readFileSync(p, 'utf8');
  });
  const cssOut = await minifyCss(cssParts.join('\n\n'), { minify, sourcefile: 'bundle.css' });
  const powerampPath = path.join(rendererDir, 'themes', 'poweramp.css');
  if (!fs.existsSync(powerampPath)) throw new Error('缺少 Poweramp 独立样式：renderer/themes/poweramp.css');
  const powerampOut = await minifyCss(fs.readFileSync(powerampPath, 'utf8'), { minify, sourcefile: 'poweramp.css' });
  const studioCss = {};
  for (const kind of ['hifi', 'paper']) {
    const sp = path.join(rendererDir, 'themes', `${kind}.css`);
    if (!fs.existsSync(sp)) throw new Error(`缺少内置主题样式：renderer/themes/${kind}.css`);
    const out = await minifyCss(fs.readFileSync(sp, 'utf8'), { minify, sourcefile: `${kind}.css` });
    studioCss[kind] = out.code;
  }
  const jsOut = await bundleJs(path.resolve(root, DESKTOP_ENTRY_REL), {
    minify,
    target: ['chrome130'],
    sourcefileLabel: 'desktop app.js',
  });
  const tplPath = path.join(root, 'src/desktop/index.html');
  const html = fs.readFileSync(tplPath, 'utf8');
  if (html.includes('src="js/app.js"')) throw new Error('src/desktop/index.html 模板仍引用未打包的 js/app.js');
  return {
    html,
    js: jsOut.code,
    css: cssOut.code,
    powerampCss: powerampOut.code,
    studioCss,
    mapJs: jsOut.map,
    mapCss: cssOut.map,
  };
}

/** 构建安卓端产物（保留 src/android 入口外壳与移动端专属交互，共享逻辑通过 ESM import 进入 bundle） */
export async function buildAndroidWeb({ root = ROOT, minify = true } = {}) {
  const srcDir = path.join(root, 'src/android');
  const cssSrc = fs.readFileSync(path.join(srcDir, 'styles.css'), 'utf8');
  const cssOut = await minifyCss(cssSrc, { minify, sourcefile: 'styles.css' });
  const jsOut = await bundleJs(path.join(srcDir, 'app.js'), {
    minify,
    target: ['chrome110', 'es2020'],
    sourcefileLabel: 'android app.js',
  });
  const html = fs.readFileSync(path.join(srcDir, 'index.html'), 'utf8');
  return {
    html,
    js: jsOut.code,
    css: cssOut.code,
    mapJs: jsOut.map,
    mapCss: cssOut.map,
  };
}

/** 构建并（可选）写入磁盘；返回每个目标文件的绝对路径与内容哈希信息 */
export async function buildWeb({ root = ROOT, target = 'all', write = true, minify = true } = {}) {
  const mapsRoot = path.join(root, '.cache/sourcemaps');
  const summary = { target, minify, written: [], outputs: {} };

  const planWrites = (items) => {
    for (const [file, content] of items) {
      if (write) writeIfChanged(file, content, summary.written);
    }
  };

  if (target === 'all' || target === 'desktop') {
    const d = await buildDesktopWeb({ root, minify });
    const outDir = path.join(root, 'renderer/dist-web');
    const mapDir = path.join(mapsRoot, 'desktop');
    summary.outputs.desktop = {
      files: {
        html: path.join(root, 'renderer/index.html'),
        css: path.join(outDir, 'bundle.css'),
        powerampCss: path.join(outDir, 'themes/poweramp.css'),
        hifiCss: path.join(outDir, 'themes/hifi.css'),
        paperCss: path.join(outDir, 'themes/paper.css'),
        js: path.join(outDir, 'app.js'),
        mapCss: path.join(mapDir, 'bundle.css.map'),
        mapJs: path.join(mapDir, 'app.js.map'),
      },
      sizes: { html: Buffer.byteLength(d.html), css: Buffer.byteLength(d.css), js: Buffer.byteLength(d.js) },
      content: d,
    };
    planWrites([
      [summary.outputs.desktop.files.html, d.html],
      [summary.outputs.desktop.files.css, d.css],
      [summary.outputs.desktop.files.powerampCss, d.powerampCss],
      [summary.outputs.desktop.files.hifiCss, d.studioCss.hifi],
      [summary.outputs.desktop.files.paperCss, d.studioCss.paper],
      [summary.outputs.desktop.files.js, d.js],
      [summary.outputs.desktop.files.mapCss, d.mapCss],
      [summary.outputs.desktop.files.mapJs, d.mapJs],
    ]);
  }

  if (target === 'all' || target === 'android') {
    const a = await buildAndroidWeb({ root, minify });
    a.tgSignal = fs.readFileSync(path.join(root, 'renderer/js/tg-signal.js'), 'utf8');
    const wwwDir = path.join(root, 'android/app/src/main/assets/www');
    const mapDir = path.join(mapsRoot, 'android');
    summary.outputs.android = {
      files: {
        html: path.join(wwwDir, 'index.html'),
        css: path.join(wwwDir, 'styles.css'),
        js: path.join(wwwDir, 'app.js'),
        tgSignal: path.join(wwwDir, 'tg-signal.js'),
        mapCss: path.join(mapDir, 'styles.css.map'),
        mapJs: path.join(mapDir, 'app.js.map'),
      },
      sizes: { html: Buffer.byteLength(a.html), css: Buffer.byteLength(a.css), js: Buffer.byteLength(a.js) },
      content: a,
    };
    planWrites([
      [summary.outputs.android.files.html, a.html],
      [summary.outputs.android.files.css, a.css],
      [summary.outputs.android.files.js, a.js],
      [summary.outputs.android.files.tgSignal, a.tgSignal],
      [summary.outputs.android.files.mapCss, a.mapCss],
      [summary.outputs.android.files.mapJs, a.mapJs],
    ]);
  }

  return summary;
}

/** 校验磁盘上的构建产物与当前源码重新构建的结果完全一致（返回不一致的文件清单） */
export async function checkWebBuildFresh({ root = ROOT, target = 'all' } = {}) {
  const res = await buildWeb({ root, target, write: false, minify: true });
  const mismatches = [];
  for (const k of Object.keys(res.outputs)) {
    const entry = res.outputs[k];
    for (const file of [entry.files.html, entry.files.css, entry.files.js, entry.files.tgSignal, entry.files.powerampCss, entry.files.hifiCss, entry.files.paperCss].filter(Boolean)) {
      const contentMap = { [entry.files.html]: entry.content.html, [entry.files.css]: entry.content.css, [entry.files.js]: entry.content.js, [entry.files.tgSignal]: entry.content.tgSignal, [entry.files.powerampCss]: entry.content.powerampCss, [entry.files.hifiCss]: entry.content.studioCss && entry.content.studioCss.hifi, [entry.files.paperCss]: entry.content.studioCss && entry.content.studioCss.paper };
      const expected = contentMap[file];
      const normLf = (s) => String(s).replace(/\r\n/g, '\n');
      if (!fs.existsSync(file)) mismatches.push(path.relative(root, file) + ' (missing)');
      else if (normLf(fs.readFileSync(file, 'utf8')) !== normLf(expected)) mismatches.push(path.relative(root, file));
    }
  }
  return mismatches;
}

async function runCli() {
  const args = process.argv.slice(2);
  const tIdx = args.indexOf('--target');
  const target = tIdx >= 0 ? args[tIdx + 1] : 'all';
  if (!['all', 'desktop', 'android'].includes(target)) {
    console.error(`未知 --target：${target}（可选 all / desktop / android）`);
    process.exit(2);
  }
  if (args.includes('--check')) {
    const bad = await checkWebBuildFresh({ target });
    if (bad.length) {
      console.error('前端构建产物与源码不同步，请先运行 node tools/build-web.mjs：\n  ' + bad.join('\n  '));
      process.exit(1);
    }
    console.log('[build-web] 构建产物与源码完全同步');
    return;
  }
  const minify = !args.includes('--dev') && !args.includes('--no-minify');
  const t0 = Date.now();
  const res = await buildWeb({ target, write: true, minify });
  for (const k of Object.keys(res.outputs)) {
    const o = res.outputs[k];
    const kb = (n) => (n / 1024).toFixed(1) + ' KB';
    console.log(`[build-web] ${k}: JS ${kb(o.sizes.js)} | CSS ${kb(o.sizes.css)} | HTML ${kb(o.sizes.html)}（sourcemap 已生成至 .cache/sourcemaps/${k}/）`);
  }
  console.log(`[build-web] 完成（${Date.now() - t0}ms，更新 ${res.written.length} 个文件，minify=${minify}）`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  runCli().catch((err) => {
    console.error('[build-web] 构建失败：', err && err.stack ? err.stack : err);
    process.exit(1);
  });
}
