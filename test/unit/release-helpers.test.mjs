import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  collectStylesheetLinks,
  collectHotpatchInclude,
  shouldTerminateRunningForPack,
} from '../../tools/release-helpers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('stylesheet 提取：支持属性顺序变化、单双引号，忽略非 stylesheet link', () => {
  const html = `
    <link rel="stylesheet" href="styles.css">
    <link href='glass.css' rel='stylesheet preload'>
    <link rel="icon" href="favicon.ico">
    <link rel="stylesheet" href="styles.css">
    <link rel="stylesheet" href="https://example.com/a.css">
  `;
  assert.deepEqual(collectStylesheetLinks(html), ['styles.css', 'glass.css', 'https://example.com/a.css']);
});

test('热补丁白名单自动跟随 HTML 实际引用，不硬编码旧 v*.css，不越界包含目录外文件', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fairy-hp-test-'));
  try {
    fs.mkdirSync(path.join(dir, 'js'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
    for (const f of ['styles.css', 'glass.css', 'theme-boot.js', 'widget.css', 'a.js', '../secret.css']) {
      if (f.includes('..')) continue;
      fs.writeFileSync(path.join(dir, f), '/* ok */');
    }
    fs.writeFileSync(path.join(dir, 'index.html'), `
      <link rel="stylesheet" href="styles.css">
      <link rel="stylesheet" href="glass.css">
      <link rel="stylesheet" href="missing.css">
      <link rel="stylesheet" href="../secret.css">
      <script src="theme-boot.js"></script>
      <script src="js/app.js"></script>
      <script src="https://cdn.example.com/x.js"></script>
    `);
    fs.writeFileSync(path.join(dir, 'widget.html'), '<link rel="stylesheet" href="widget.css"><script src="a.js"></script>');
    const include = collectHotpatchInclude(dir);
    assert.ok(include.includes('index.html'));
    assert.ok(include.includes('widget.html'));
    assert.ok(include.includes('styles.css'));
    assert.ok(include.includes('glass.css'));
    assert.ok(include.includes('widget.css'));
    assert.ok(include.includes('theme-boot.js'));
    assert.ok(include.includes('a.js'));
    assert.ok(include.includes('js'));
    assert.ok(include.includes('assets'));
    assert.ok(!include.includes('missing.css'));
    assert.ok(!include.some((x) => x.includes('secret') || x.includes('..')));
    assert.ok(!include.some((x) => x.includes('cdn.example.com')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('当前仓库热补丁清单与实际 HTML 引用的 CSS 完全匹配，且存在于磁盘', () => {
  const rendererDir = path.join(ROOT, 'renderer');
  const include = collectHotpatchInclude(rendererDir);
  for (const htmlFile of fs.readdirSync(rendererDir).filter((f) => f.endsWith('.html'))) {
    const html = fs.readFileSync(path.join(rendererDir, htmlFile), 'utf8');
    for (const href of collectStylesheetLinks(html)) {
      if (/^https?:/.test(href)) continue;
      const clean = href.split('?')[0];
      assert.ok(include.includes(clean), `${htmlFile} 引用的 ${clean} 必须在热补丁白名单内`);
      assert.ok(fs.existsSync(path.join(rendererDir, clean)), `磁盘必须存在 ${clean}`);
    }
  }
});

test('打包强杀开关：默认保持原行为，--no-kill 或 SONA_PACK_NO_KILL=1 时不杀进程', () => {
  assert.equal(shouldTerminateRunningForPack({ argv: ['node', 'pack-release.mjs', '--clean'], env: {} }), true);
  assert.equal(shouldTerminateRunningForPack({ argv: ['node', 'pack-release.mjs', '--no-kill'], env: {} }), false);
  assert.equal(shouldTerminateRunningForPack({ argv: ['node'], env: { SONA_PACK_NO_KILL: '1' } }), false);
  assert.equal(shouldTerminateRunningForPack({ argv: ['node'], env: { SONA_PACK_NO_KILL: 'true' } }), false);
});
