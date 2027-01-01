import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ROOT,
  DESKTOP_CSS_ORDER,
  buildWeb,
  buildDesktopWeb,
  checkWebBuildFresh,
} from '../../tools/build-web.mjs';

const EXPECTED_10 = [
  'motion.css', 'styles.css', 'glass.css', 'layout.css', 'components.css',
  'player-bar.css', 'lyrics.css', 'modals.css', 'settings.css', 'skins.css',
];

test('build-web：桌面端构建返回完整 JS / CSS / HTML 和有效 sourcemap', async () => {
  const d = await buildDesktopWeb({ minify: true });
  assert.ok(d.js.length > 10000, '桌面 JS 产物过短');
  assert.ok(d.css.length > 10000, '桌面 CSS 产物过短');
  assert.ok(d.html.includes('<html'), '桌面 HTML 非完整文档');
  assert.ok(!d.js.includes('//# sourceMappingURL='), '桌面 JS 不应包含未随包分发的 map 注释');
  const mJ = JSON.parse(d.mapJs);
  const mC = JSON.parse(d.mapCss);
  assert.equal(mJ.version, 3);
  assert.equal(mC.version, 3);
  assert.ok(Array.isArray(mJ.sources) && mJ.sources.length > 0 && mJ.mappings.length > 0);
  assert.ok(Array.isArray(mC.sources) && mC.sources.length > 0 && mC.mappings.length > 0);
});

test('build-web：桌面 CSS 级联顺序严格为约定 10 模块', async () => {
  assert.deepEqual(Array.from(DESKTOP_CSS_ORDER), EXPECTED_10);
  const unmin = await buildDesktopWeb({ minify: false });
  const idxMotion = unmin.css.indexOf('@keyframes');
  const idxSkinGuard = unmin.css.indexOf('win-anim-paused');
  assert.ok(idxMotion >= 0 && idxSkinGuard > idxMotion);
});

test('build-web：桌面磁盘构建产物与源码同步，手机端工程已移除', async () => {
  const mismatches = await checkWebBuildFresh({ target: 'all' });
  assert.deepEqual(mismatches, [], '以下产物与源码不同步：' + mismatches.join(', '));
  assert.ok(!fs.existsSync(path.join(ROOT, 'android')), '手机端 android/ 目录应已移除');
  assert.ok(!fs.existsSync(path.join(ROOT, 'src/android')), '手机端 src/android 目录应已移除');
  assert.ok(fs.existsSync(path.join(ROOT, 'renderer/js/tg-signal.js')), '桌面 tg-signal.js 保留');
});

test('build-web：package.json / pack-release 均已接入桌面自动构建钩子', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const pkgLock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  const issSrc = fs.readFileSync(path.join(ROOT, 'installer/FairyMusic.iss'), 'utf8');
  const issVer = (issSrc.match(/#define AppVersion "([^"]+)"/) || [])[1];
  assert.equal(pkg.version, '6.10.16');
  assert.equal(pkgLock.version, pkg.version);
  assert.equal(pkgLock.packages[''].version, pkg.version);
  assert.equal(issVer, pkg.version);
  assert.ok(pkg.devDependencies.esbuild);
  assert.ok(pkg.scripts.prestart && pkg.scripts.prestart.includes('build-web.mjs'));
  assert.equal(pkg.scripts.start, 'electron .');
  assert.ok(pkg.scripts['test:unit']);

  const packSrc = fs.readFileSync(path.join(ROOT, 'tools/pack-release.mjs'), 'utf8');
  assert.ok(packSrc.includes("buildWeb({ root: ROOT, target: 'desktop'"), 'pack-release.mjs 打包前必须调用桌面 buildWeb');
  assert.ok(packSrc.includes("'^/(dist|release|test|tests|tools|docs|预览图|build|installer)($|/)'"));
  assert.ok(packSrc.includes('(md|markdown|ts|map)$'));
  assert.ok(packSrc.includes('.cache($|/)') && packSrc.includes('^/src($|/)'));
  assert.ok(!packSrc.includes("'^/renderer($|/)'") && !packSrc.includes('dist-web($|/)'));
});

test('构建产物 dist-web 输出路径正确且 buildWeb 默认只产出桌面端', async () => {
  const res = await buildWeb({ write: false });
  assert.deepEqual(Object.keys(res.outputs), ['desktop']);
  assert.ok(res.outputs.desktop.files.css.endsWith(path.join('dist-web', 'bundle.css')));
  assert.ok(res.outputs.desktop.files.js.endsWith(path.join('dist-web', 'app.js')));
  await assert.rejects(() => buildWeb({ target: 'android', write: false }), /桌面版/);
});
