import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('v6.10.30：歌词收起播放栏音量浮层有透明悬停桥接区，不因移向滑块经过间隙而收起', () => {
  const css = read('renderer/lyrics.css');
  const m = css.match(/\.np-fb-vol-pop::after\s*\{([^}]*)\}/);
  assert.ok(m, '缺少 .np-fb-vol-pop::after 悬停桥接规则');
  assert.match(m[1], /top\s*:\s*100%/);
  assert.match(m[1], /height\s*:\s*1[0-9]px/);
  assert.match(m[1], /pointer-events\s*:\s*auto/);
});

test('v6.10.30：歌词页悬浮控件按右侧唤醒区/停靠区的指针位置保活，且监听指针离开与失焦', () => {
  const app = read('src/desktop/app.js');
  assert.match(app, /let npSideIdleTimer = 0; let npSidePtr = null;/);
  assert.match(app, /npSideDockPinned\(\)[\s\S]*?npSidePtr\.x >= Math\.min\(r\.left/);
  assert.match(app, /npEl\.addEventListener\('pointermove', \(e\) => \{[\s\S]*?npSidePtr = \{ x: e\.clientX, y: e\.clientY \};[\s\S]*?wakeNpSideDock\(\);/);
  assert.match(app, /pointerleave', \(\) => \{ npSidePtr = null; \}/);
  assert.match(app, /window\.addEventListener\('blur', \(\) => \{ npSidePtr = null; \}\);/);
  assert.match(app, /'#npCollapse'/);
});
