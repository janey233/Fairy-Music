import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('v6.10.28 三色主题：六套官方配色含点缀色，三色持久化并进入托盘/启动与渐变变量', () => {
  const html = read('src/desktop/index.html');
  const app = read('src/desktop/app.js');
  const store = read('main/store.js');
  const init = read('src/desktop/modules/initial-state.js');
  const styles = read('renderer/styles.css');
  const win = read('main/window-manager.js');
  const tray = read('main/tray-manager.js');
  for (const id of ['red', 'teal', 'sky', 'sunset', 'violet', 'forest']) {
    assert.ok(html.includes(`data-accent-preset="${id}"`), '缺少官方配色 ' + id);
  }
  assert.ok(html.includes('id="setAccentTertiary"'), '设置页缺少点缀色选择器');
  assert.ok(app.includes("accentTertiary = normHex") || app.includes('s.accentTertiary'), '渲染层未读取点缀色');
  assert.ok(app.includes("root.style.setProperty('--accent-3', c.tertiary)"), '未写入 --accent-3');
  assert.ok(store.includes("accentTertiary: '#ffb35c'"), '主进程默认设置缺少点缀色');
  assert.ok(store.includes('item.tertiary = t.toLowerCase()'), '保存配色未保留点缀色');
  assert.ok(init.includes("accentTertiary: '#ffb35c'"), '渲染层初始状态缺少点缀色');
  assert.ok(styles.includes('--accent-grad: linear-gradient(135deg, var(--accent) 0%, var(--accent-2) 50%, var(--accent-3) 100%)'), '缺少三色渐变变量');
  assert.ok(win.includes("vars['--accent-3'] = t") && win.includes("vars['--accent-3-rgb']"), '启动注入缺少三色变量');
  assert.ok(tray.includes('tertiary: hexRe.test') && tray.includes("'--accent-3': tert"), '托盘主题未同步点缀色');
});

test('v6.10.28 歌单推荐：每组 12 条并采用 4/3/2 列整行网格', () => {
  const ui = read('src/desktop/modules/v610-ui.js');
  const skins = read('renderer/skins.css');
  assert.ok(ui.includes('const DISCOVER_BATCH = 12;'));
  assert.equal(/slice\(0, 9\)/.test(ui), false, '不应再按 9 条分组留下空位');
  assert.ok(skins.includes('grid-template-columns: repeat(4, minmax(0, 1fr)) !important'));
  assert.ok(skins.includes('grid-template-columns: repeat(3, minmax(0, 1fr)) !important'));
  assert.ok(skins.includes('grid-template-columns: repeat(2, minmax(0, 1fr)) !important'));
});

test('v6.10.28 一起听弱网限速：按听众连接保存码率上限，不被 ICE/重连调优重置', () => {
  const app = read('src/desktop/app.js');
  assert.ok(app.includes('Number(pc._tgAppliedBitrate) || (_t.netTier'), '调优时未优先沿用该听众已应用的限速');
  assert.ok(app.includes("g.netTier = Number(kbps) <= 48 ? 'weak' : Number(kbps) <= 96 ? 'mid' : 'good'"), '房主未记录听众网络档位');
});
