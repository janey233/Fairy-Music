import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ROOT,
  DESKTOP_CSS_ORDER,
  buildWeb,
  buildDesktopWeb,
  buildAndroidWeb,
  checkWebBuildFresh,
} from '../../tools/build-web.mjs';

const EXPECTED_10 = [
  'motion.css', 'styles.css', 'glass.css', 'layout.css', 'components.css',
  'player-bar.css', 'lyrics.css', 'modals.css', 'settings.css', 'skins.css',
];

test('build-web：桌面与安卓构建返回完整 JS / CSS / HTML 和有效 sourcemap', async () => {
  const d = await buildDesktopWeb({ minify: true });
  const a = await buildAndroidWeb({ minify: true });
  for (const [label, out] of [['desktop', d], ['android', a]]) {
    assert.ok(out.js.length > 10000, `${label} JS 产物过短`);
    assert.ok(out.css.length > 10000, `${label} CSS 产物过短`);
    assert.ok(out.html.includes('<html'), `${label} HTML 非完整文档`);
    assert.ok(!out.js.includes('//# sourceMappingURL='), `${label} JS 不应指向未打包进 APK/asar 的 map 注释`);
    const mJ = JSON.parse(out.mapJs);
    const mC = JSON.parse(out.mapCss);
    assert.equal(mJ.version, 3, `${label} JS sourcemap 版本应为 3`);
    assert.equal(mC.version, 3, `${label} CSS sourcemap 版本应为 3`);
    assert.ok(Array.isArray(mJ.sources) && mJ.sources.length > 0 && mJ.mappings.length > 0, `${label} JS sourcemap 需含 sources 与 mappings`);
    assert.ok(Array.isArray(mC.sources) && mC.sources.length > 0 && mC.mappings.length > 0, `${label} CSS sourcemap 需含 sources 与 mappings`);
  }
});

test('build-web：桌面 CSS 级联顺序严格为约定 10 模块（skins 守卫在所有模块末尾覆盖）', async () => {
  assert.deepEqual(Array.from(DESKTOP_CSS_ORDER), EXPECTED_10);
  const unmin = await buildDesktopWeb({ minify: false });
  // 每个 layer 注释保留在 minify:false 之外不保证，因此用各模块特有的标记选择器位置验证顺序
  const css = unmin.css;
  const idxMotion = css.indexOf('@keyframes');
  const idxSkinGuard = css.indexOf('win-anim-paused');
  assert.ok(idxMotion >= 0, 'motion.css 的 @keyframes 必须在合并产物中');
  assert.ok(idxSkinGuard > idxMotion, 'skins.css 末尾守卫必须出现在前序模块内容之后');
});

test('build-web：当前仓库磁盘构建产物与源码完全同步（防漂移），安卓原生静态资源不被清理', async () => {
  const mismatches = await checkWebBuildFresh({ target: 'all' });
  assert.deepEqual(mismatches, [], `以下产物与源码不同步：${mismatches.join(', ')}`);
  const www = path.join(ROOT, 'android/app/src/main/assets/www');
  for (const f of ['app-icon.png', 'peerjs.min.js', 'tg-signal.js', 'vendor/qrcode.js']) {
    assert.ok(fs.existsSync(path.join(www, f)), `安卓原有静态文件 ${f} 必须保留`);
  }
  const sigA = fs.readFileSync(path.join(www, 'tg-signal.js'), 'utf8').replace(/\r\n/g, '\n');
  const sigB = fs.readFileSync(path.join(ROOT, 'renderer/js/tg-signal.js'), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(sigA, sigB, '安卓 assets/www/tg-signal.js 必须与桌面 renderer/js/tg-signal.js 同源一致，禁止再打包旧版 Hub Mesh 脚本');
  // sourcemap 文件生成在 .cache/sourcemaps 下，不进入 assets/www（避免打进 APK）
  assert.ok(!fs.existsSync(path.join(www, 'app.js.map')), 'assets/www 下不应存放 app.js.map');
});

test('build-web：package.json / pack-release / build-apk.ps1 均已接入自动构建钩子', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const pkgLock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  const issSrc = fs.readFileSync(path.join(ROOT, 'installer/FairyMusic.iss'), 'utf8');
  const issVer = (issSrc.match(/#define AppVersion "([^"]+)"/) || [])[1];
  assert.equal(pkg.version, '6.9.95');
  assert.equal(pkgLock.version, pkg.version, 'package-lock.json 顶层版本须与 package.json 同步');
  assert.equal(pkgLock.packages[''].version, pkg.version, 'package-lock.json packages[""] 版本须与 package.json 同步');
  assert.equal(issVer, pkg.version, 'Inno 安装脚本 AppVersion 须与 package.json 同步');
  assert.ok(pkg.devDependencies.esbuild, 'esbuild 必须在 devDependencies 中');
  assert.ok(pkg.scripts.prestart && pkg.scripts.prestart.includes('build-web.mjs'), 'npm start 前必须自动构建（prestart）');
  assert.equal(pkg.scripts.start, 'electron .', 'start 入口保持 electron . 可直接运行');
  assert.ok(pkg.scripts['test:unit'], '需配置 test:unit 脚本供本地与 CI 调用');

  const packSrc = fs.readFileSync(path.join(ROOT, 'tools/pack-release.mjs'), 'utf8');
  assert.ok(packSrc.includes("buildWeb({ root: ROOT, target: 'desktop'"), 'pack-release.mjs 打包前必须调用 buildWeb');
  // 原有 IGNORE 规则原样保留（尤其是 dist/release/test/tools/.map 排除）
  assert.ok(packSrc.includes("'^/(dist|release|test|tests|tools|docs|预览图|build|installer)($|/)'"), 'pack IGNORE 核心规则不得被破坏');
  assert.ok(packSrc.includes('(md|markdown|ts|map)$'), '.map 排除规则必须保留');
  assert.ok(packSrc.includes("'^/\\\\.cache($|/)'") && packSrc.includes("'^/src($|/)'"), 'app.asar 不应打入 sourcemap 缓存目录与打包用源码目录 src/');
  assert.ok(!packSrc.includes("'^/renderer($|/)'") && !packSrc.includes('dist-web($|/)'), 'app.asar 必须打入 renderer/dist-web 构建产物');

  const apkPs = fs.readFileSync(path.join(ROOT, 'android/build-apk.ps1'), 'utf8');
  assert.ok(apkPs.includes('build-web.mjs') && apkPs.includes('"--target", "android"'), 'build-apk.ps1 打包前必须自动同步安卓 Web 产物');
});

test('构建产物已跟踪的 dist-web 与 renderer/index.html 关系一致', async () => {
  const res = await buildWeb({ write: false });
  assert.ok(res.outputs.desktop.files.css.endsWith(path.join('dist-web', 'bundle.css')));
  assert.ok(res.outputs.desktop.files.js.endsWith(path.join('dist-web', 'app.js')));
  assert.ok(res.outputs.android.files.js.endsWith(path.join('assets', 'www', 'app.js')));
});

