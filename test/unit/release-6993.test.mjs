import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const bili = require(path.join(ROOT, 'main/providers/bilibili.js'));

function loadSpeedSleep() {
  const esbuild = require('esbuild');
  const out = esbuild.buildSync({
    entryPoints: [path.join(ROOT, 'src/desktop/modules/speed-sleep.js')],
    bundle: true,
    format: 'cjs',
    write: false,
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
  return mod.exports;
}

function loadVisual() {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/js/visual.js'), 'utf8');
  const sandbox = {
    window: {},
    document: { getElementById: () => null, documentElement: null },
    performance: { now: () => 1000 },
    setTimeout,
    Image: function () { return {}; },
  };
  vm.runInNewContext(src, sandbox, { filename: 'visual.js' });
  return sandbox.window.Visual;
}

const hueDist = (a, b) => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

function solidPixels(r, g, b, n = 48 * 48) {
  const arr = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    arr[i * 4] = r; arr[i * 4 + 1] = g; arr[i * 4 + 2] = b; arr[i * 4 + 3] = 255;
  }
  return arr;
}

test('v6.9.93 B站字幕：保留连续重复词不删行，且只去同一时间点完全重复', () => {
  const body = [
    { from: 1.0, to: 2.0, content: '啊' },
    { from: 2.0, to: 3.0, content: '啊' },
    { from: 2.0, to: 3.0, content: '啊' },
    { from: 3.5, to: 4.2, content: 'la' },
    { from: 4.1, to: 4.9, content: 'la' },
  ];
  const lrc = bili.subtitleToLrc(body);
  const lines = lrc.split('\n');
  assert.equal(lines.length, 4, '连续重复「啊」「la」必须保留，同时间重复只去一次');
  assert.ok(lines[0].includes('啊') && lines[1].includes('啊'));
  assert.equal(Math.round(bili.parseLrcLastTime(lrc) * 10) / 10, 4.1);
});

test('v6.9.93 B站字幕：按歌曲语言选原声字幕并把中文轨作为译文，不再 ai-zh 顶掉外语原词', () => {
  const subs = [
    { lan: 'ai-zh', subtitle_url: 'u-zh-ai' },
    { lan: 'zh-CN', subtitle_url: 'u-zh-man' },
    { lan: 'ja', subtitle_url: 'u-ja' },
    { lan: 'en-US', subtitle_url: 'u-en' },
  ];
  assert.equal(bili.detectBiliLyricLang({ title: 'Lemon', artist: '米津玄師' }, ['日语歌曲']), 'ja');
  assert.equal(bili.detectBiliLyricLang({ title: '中文歌' }, ['日语翻唱']), 'ja');
  assert.equal(bili.detectBiliLyricLang({ title: 'Lemon Tree English Cover' }, []), 'en');

  const ja = bili.pickBiliSubtitle(subs, 'ja');
  assert.equal(ja.primary.lan, 'ja');
  assert.ok(ja.trans && bili.isZhSubtitleLan(ja.trans.lan));
  assert.equal(ja.onlyZhFallback, false);

  const en = bili.pickBiliSubtitle(subs, 'en');
  assert.equal(en.primary.lan, 'en-US');
  assert.ok(en.trans && bili.isZhSubtitleLan(en.trans.lan));

  const onlyZh = bili.pickBiliSubtitle([{ lan: 'ai-zh', subtitle_url: 'z' }], 'ja');
  assert.equal(onlyZh.onlyZhFallback, true, '日语歌只有中文字幕时必须标记 onlyZhFallback 交给外部原词匹配');
  const zh = bili.pickBiliSubtitle(subs, 'zh');
  assert.ok(bili.isZhSubtitleLan(zh.primary.lan));
});

test('v6.9.93 倍速/定时纯函数归一化与格式化（v6.9.95 扩为 0.5–3x）', () => {
  const { normalizePlaybackSpeed, formatSleepRemaining } = loadSpeedSleep();
  assert.equal(normalizePlaybackSpeed(1.25), 1.25);
  assert.equal(normalizePlaybackSpeed(0.75), 0.75);
  assert.equal(normalizePlaybackSpeed('bad'), 1);
  assert.equal(normalizePlaybackSpeed(99), 3);
  assert.equal(normalizePlaybackSpeed(0.2), 0.5);
  assert.equal(formatSleepRemaining(65 * 1000), '1:05');
  assert.equal(formatSleepRemaining(60000), '1:00');
});

test('v6.9.93 封面 24 桶圆周取色：蓝封面给蓝紫系不推红绿，桶内色相不偏移到桶中心', () => {
  const Visual = loadVisual();
  assert.equal(typeof Visual._samplePixels, 'function');
  // 纯蓝色封面 (H≈216)：c1 必须接近 216，且整体不能变成红(≈0)或绿(≈120)
  const bluePal = Visual._samplePixels(solidPixels(32, 98, 224));
  assert.ok(hueDist(bluePal.c1.h, 214) < 6, `蓝色封面 c1.h 实测 ${bluePal.c1.h} 应接近 214`);
  assert.ok(hueDist(bluePal.c2.h, 0) > 40 && hueDist(bluePal.c2.h, 120) > 35, '单色蓝封面的辅色不应跳到红/绿');

  // 色相 14°（红色偏橙）旧 12 桶会硬塞到桶中心 15°/7.5°；圆周均值应贴近真实 14°
  const h14 = solidPixels(235, 105, 52);
  const pal14 = Visual._samplePixels(h14);
  assert.ok(hueDist(pal14.c1.h, 14) < 5, `c1.h 实测 ${pal14.c1.h} 应贴近真实主色相而非桶中心`);

  // 左半青蓝右半金黄双色封面：辅色取真实第二色群色相（金黄 ≈ 45° 附近，不被 +14 强行扭走）
  const b1 = new Uint8ClampedArray(48 * 48 * 4);
  for (let i = 0; i < 48 * 48; i++) {
    const right = (i % 48) >= 28;
    b1[i * 4] = right ? 235 : 30;
    b1[i * 4 + 1] = right ? 178 : 120;
    b1[i * 4 + 2] = right ? 38 : 210;
    b1[i * 4 + 3] = 255;
  }
  const two = Visual._samplePixels(b1);
  const hues = [two.c1.h, two.c2.h];
  const hasCyanBlue = hues.some((h) => hueDist(h, 197) < 18);
  const hasGold = hues.some((h) => hueDist(h, 43) < 12);
  assert.ok(hasCyanBlue && hasGold, `双色封面应保留青蓝(${two.c1.h.toFixed(1)})与金黄两色`);
});

test('v6.9.93 源码静态回归：长稳、防闪、B站开关、唱针/环形/淡化与流防误掐关键保护在位', () => {
  const app = fs.readFileSync(path.join(ROOT, 'src/desktop/app.js'), 'utf8');
  const ms = app.match(/const markSettled = \(\) => \{[\s\S]*?\n    \};/);
  const msCode = ms ? ms[0].replace(/\/\/[^\n]*/g, '') : '';
  assert.ok(ms && !msCode.includes('peer.destroy()') && !msCode.includes('T.peer = null'), 'markSettled 严禁销毁 peer 或清空 T.peer');
  assert.ok(app.includes('powerSaveBlocker') || fs.readFileSync(path.join(ROOT, 'main/ipc-account.js'), 'utf8').includes('prevent-app-suspension'), '一起听防休眠锁');
  assert.ok(app.includes('tg-first-enter') && app.includes('offlineNextQueue'), '房间码防闪类与离线下一首队列');
  assert.ok(app.includes("biliLyricEnabled !== false") || app.includes('biliLyricEnabled === false'), '前端 B站歌词开关状态');

  const css = fs.readFileSync(path.join(ROOT, 'renderer/lyrics.css'), 'utf8');
  assert.match(css, /\.np-tonearm \{[^}]*z-index: 30;/, '唱针层级须高于水面 z-index:9');
  assert.match(css, /\.np-fb-ring-fill \{ stroke: hsl\(var\(--np-c1, 345 78% 52%\)\); \}/, '圆环描边色变量拼接合法');
  assert.ok(!css.includes('hsl(var(--np-c1, 210)'), '禁止 hsl(var(--np-c1, 210) ...) 双重 HSL 拼接');
  assert.ok(css.includes('np-fb-idle:not(:hover) .np-fb-shell') && !css.includes('np-fb-idle:not(:hover):not(:focus-within)'), '收起栏闲置化为细线且不被鼠标残留焦点锁死');

  const mods = fs.readFileSync(path.join(ROOT, 'renderer/modals.css'), 'utf8');
  assert.ok(mods.includes('#togetherLayer.tg-first-enter #tgBody > .tg-block'), '房间码入场动画限定首次进入类');

  const stream = fs.readFileSync(path.join(ROOT, 'main/stream-server.js'), 'utf8');
  assert.ok(stream.includes('if (pre.consumed || pre.serving)'), '预缓冲清理严禁误杀正在播放连接');

  const store = fs.readFileSync(path.join(ROOT, 'main/store.js'), 'utf8');
  assert.ok(store.includes('biliLyricEnabled: true') && store.includes('playbackSpeed: 1'));
});
