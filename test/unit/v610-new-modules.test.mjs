import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { buildChorusWavePathMulti } from '../../shared/chorus-wave.js';
import { filterHomeFeedDisliked } from '../../src/desktop/modules/v610-controls.js';

const require = createRequire(import.meta.url);
const plugins = require('../../main/plugins.js');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('v6.10 多语言包：7 个 locales JSON 结构合法且 zh-CN 键值一致', () => {
  const dir = path.join(root, 'locales');
  const codes = ['zh-CN', 'zh-TW', 'en-US', 'ja-JP', 'ko-KR', 'es-ES', 'fr-FR'];
  for (const code of codes) {
    const p = path.join(dir, `${code}.json`);
    assert.ok(fs.existsSync(p), `${code}.json 存在`);
    const data = JSON.parse(fs.readFileSync(p, 'utf8'));
    assert.equal(data.meta.lang, code);
    assert.ok(data.dict && typeof data.dict === 'object' && Object.keys(data.dict).length >= 100, `${code} 词条充足`);
    if (code === 'zh-CN') {
      for (const [k, v] of Object.entries(data.dict)) assert.equal(k, v, '简中包键值与原文一致');
    }
  }
});

test('v6.10 插件策略：8 个内置插件全部非兼容模式且权限合法', () => {
  const dir = path.join(root, 'plugins');
  const dirs = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  assert.equal(dirs.length, 8);
  assert.ok(dirs.includes('fairy-karaoke') && dirs.includes('fairy-turntable') && dirs.includes('fairy-progress-dots'));
  for (const name of dirs) {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, name, 'plugin.json'), 'utf8'));
    const norm = plugins.normalizeManifest(raw, name);
    assert.equal(norm.compatMode, false, name + ' 非兼容模式');
    assert.deepEqual(norm.permissions, plugins.normalizePermissions(raw.permissions), name + ' 权限命中白名单');
    assert.ok(typeof raw.defaultEnabled === 'boolean', name + ' defaultEnabled 为布尔值');
    if (name === 'fairy-karaoke' || name === 'fairy-turntable' || name === 'fairy-mv-video') assert.equal(raw.defaultEnabled, true, name + ' 本次默认启用');
  }
});

test('v6.10 多高潮段连续波浪：非高潮区间严格保持原坐标，高潮段有起伏且路径首尾相接', () => {
  const pts = Array.from({ length: 121 }, (_, i) => [i * 10, 10 + Math.sin(i / 8) * 0.5]);
  const d = buildChorusWavePathMulti(pts, [[0.2, 0.4], [0.65, 0.85]], { amplitude: 4 });
  const segs = d.split(' ');
  assert.equal(segs.length, 121 * 3, '路径以 M/L 命令分隔，每点 3 个 token');
  // 首个高潮区间外（t < 0.2 对应前 20 个点）位移为 0
  for (let i = 0; i < 20; i++) {
    const x = Number(segs[i * 3 + 1]);
    const y = Number(segs[i * 3 + 2]);
    assert.ok(Math.abs(x - pts[i][0]) < 0.01 && Math.abs(y - pts[i][1]) < 0.01, `非高潮点 ${i} 位移为 0`);
  }
  assert.notEqual(d, buildChorusWavePathMulti(pts, [], {}), '开启高潮区间后与纯直线不同');
});

test('v6.10.6 高潮波浪从线条中间单侧鼓起且两端圆滑收拢', () => {
  const pts = Array.from({ length: 201 }, (_, i) => [i * 5, 10]);
  const d = buildChorusWavePathMulti(pts, [[0.3, 0.6]], { amplitude: 4, cyclesPerSpan: 24 });
  const segs = d.split(' ');
  const ys = [];
  for (let i = 0; i < 201; i++) ys.push(Number(segs[i * 3 + 2]));
  // 非高潮区与区间两端贴回原线
  assert.ok(Math.abs(ys[10] - 10) < 0.01 && Math.abs(ys[190] - 10) < 0.01, '非高潮区保持原坐标');
  // 高潮段内只向单侧（线条法线一侧）鼓起，不穿越直线、不产生反向鼓包
  const seg = ys.slice(61, 120);
  assert.ok(seg.every((y) => y >= 9.99), '高潮段只单侧鼓起，不穿越直线');
  assert.ok(seg.some((y) => y - 10 > 1.8), '高潮段有明显鼓起');
  // 峰值靠近区间中点，并且从边到中单调鼓起（圆滑上升后平滑回落）
  const at = (r) => ys[Math.round(r * 200)] - 10;
  assert.ok(at(0.45) > at(0.32) && at(0.35) > at(0.305), '从左端到中点逐渐鼓起');
  assert.ok(at(0.45) > at(0.58) && at(0.55) > at(0.595), '从中点到右端逐渐回落');
  assert.ok(at(0.305) < 0.8 && at(0.595) < 0.8, '两端平滑收拢接近直线');
});

test('v6.10.7 播放条进度点样式插件：至少 6 种内置样式 + 自定义 PNG，且不残留在主设置里', () => {
  const css = fs.readFileSync(path.join(root, 'plugins', 'fairy-progress-dots', 'style.css'), 'utf8');
  const id = fs.readFileSync(path.join(root, 'plugins', 'fairy-progress-dots', 'index.js'), 'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'plugins', 'fairy-progress-dots', 'plugin.json'), 'utf8'));
  const styles = [...css.matchAll(/html\[data-pb-dot="([a-z]+)"(?![a-z-])(?![^\n]*\[data-pb-dot")/g)].map((m) => m[1]);
  const uniq = [...new Set(styles)];
  assert.ok(uniq.includes('round') && uniq.includes('ring') && uniq.includes('beam') && uniq.includes('star') && uniq.includes('pixel') && uniq.includes('vinyl'), '插件提供圆点/光环/光柱/星芒/像素/黑胶共 7 种图形样式');
  assert.ok(uniq.length + (css.includes('data-pb-dot="custom"') ? 1 : 0) >= 6, '插件至少提供 6 种不同进度点样式');
  assert.ok(id.includes('api.panel') && id.includes('data-pb-dot'), '插件自带样式面板并接管 data-pb-dot');
  assert.ok(manifest.permissions.includes('appearance') && manifest.permissions.includes('panel') && manifest.permissions.includes('storage'));
  const html = fs.readFileSync(path.join(root, 'src', 'desktop', 'index.html'), 'utf8');
  assert.ok(!html.includes('setPbDotStyle') && !html.includes('setPbDotFile'), '主设置中不再保留旧的进度点设置行');
});

test('v6.10.8 播放条不裁剪进度点，唱片机运行中可切换显示', () => {
  const pb = fs.readFileSync(path.join(root, 'renderer', 'player-bar.css'), 'utf8');
  assert.ok(!/\{ overflow: hidden; grid-row: 2;/.test(pb), '播放条不再 overflow:hidden 裁剪进度点顶部');
  assert.ok(pb.includes('#playerbar { overflow: visible; }'), '播放条显式允许进度点向上溢出显示');
  const tt = fs.readFileSync(path.join(root, 'plugins', 'fairy-turntable', 'index.js'), 'utf8');
  assert.ok(tt.includes('function syncStage()'), '唱片机每帧同步挂载状态，不依赖在沙箱中失效的 MutationObserver');
});

test('v6.10.9 唱片机唱针方向、暂停自动回臂与材质', () => {
  const tt = fs.readFileSync(path.join(root, 'plugins', 'fairy-turntable', 'index.js'), 'utf8');
  assert.ok(tt.includes('function onPauseState()') && tt.includes('armToRest(true)'), '暂停时抬针并摆回臂托');
  assert.ok(tt.includes('function onResumeState()') && tt.includes('setArmAngle(grooveDeg(), false)'), '继续播放时摆回当前纹槽再落针');
  // 唱针杆与针尖绘制在头壳的 -Y 一侧（远离支点）
  const cart = tt.slice(tt.indexOf('tt-cartridge-lift'));
  assert.ok(cart.includes('M -1.4 -17.5 L 1.4 -17.5 L 0.7 -23') || cart.includes('L 0.7 -23'), '针尖朝外（-Y，远离支点）');
  const j = JSON.parse(fs.readFileSync(path.join(root, 'plugins', 'fairy-turntable', 'plugin.json'), 'utf8'));
  assert.ok(parseInt(j.version.split('.')[1], 10) >= 2, '唱片机插件已到 1.2.x 材质增强版');
});

test('v6.10.10 唱片机退出歌词界面不可点、黑胶改哑光实体材质', () => {
  const tt = fs.readFileSync(path.join(root, 'plugins', 'fairy-turntable', 'index.js'), 'utf8');
  assert.ok(tt.includes('function isNpOpen()'), '提供歌词界面打开状态判断');
  assert.ok(tt.includes('var modeOn = isModeActive();') && tt.includes('var active = modeOn && isNpOpen();'), 'syncStage 仅在歌词界面打开时显示唱片机');
  assert.ok(tt.includes("!isModeActive() || !isNpOpen() || !host.classList.contains('is-visible')"), '点击唱片机播放前检查歌词界面已打开且唱片机可见');
  assert.ok(!tt.includes("g('sheen')") && !tt.includes('固定高光反射'), '黑胶唱片已去掉光泽反光层');
  assert.ok(tt.includes('密纹槽') && tt.includes('曲间静音带') && tt.includes('导出槽'), '黑胶改为哑光压片实体材质');
  const css = fs.readFileSync(path.join(root, 'plugins', 'fairy-turntable', 'style.css'), 'utf8');
  assert.ok(css.includes('#nowplaying.open #npArt.tt-mounted > .tt-stage.is-visible'), '仅歌词界面打开时显示并允许点击唱片机');
  assert.ok(css.includes('#nowplaying:not(.open) #npArt .tt-stage'), '退出歌词界面后隐藏并禁用指针事件');
  const j = JSON.parse(fs.readFileSync(path.join(root, 'plugins', 'fairy-turntable', 'plugin.json'), 'utf8'));
  assert.ok(parseInt(j.version.split('.')[2], 10) >= 1, '唱片机插件版本已到 1.2.1');
});

test('v6.10.7 唱片机封面：封面格式白名单保留 turntable，插件版本已升级', () => {
  const store = fs.readFileSync(path.join(root, 'main', 'store.js'), 'utf8');
  assert.ok(/includes\(out\.coverShape\)/.test(store) && store.includes("'turntable'"), '归一化设置不再把 turntable 重置为 square');
  const tt = JSON.parse(fs.readFileSync(path.join(root, 'plugins', 'fairy-turntable', 'plugin.json'), 'utf8'));
  assert.ok(parseInt(tt.version.split('.')[1], 10) >= 1, '唱片机插件已更新到 1.x 新版');
  const ttjs = fs.readFileSync(path.join(root, 'plugins', 'fairy-turntable', 'index.js'), 'utf8');
  assert.ok(ttjs.includes('ttSpin') && ttjs.includes('ttArmPivot') && ttjs.includes('ttCoverImg'), '新版 SVG 含转盘、唱臂、封面标签节点');
});

test('v6.10 不喜欢过滤：同时支持按歌曲与按歌手过滤且不修改原 feed', () => {
  const ui = {
    filterDisliked(list) {
      return list.filter((s) => s.id !== 's_bad' && s.artist !== 'bad_singer');
    },
  };
  const feed = {
    radar: { songs: [{ id: 's1', artist: 'a' }, { id: 's_bad', artist: 'b' }] },
    daily: [{ songs: [{ id: 's2', artist: 'bad_singer' }, { id: 's3', artist: 'c' }] }],
  };
  const out = filterHomeFeedDisliked(feed, ui);
  assert.equal(out.radar.songs.length, 1);
  assert.equal(out.radar.songs[0].id, 's1');
  assert.equal(out.daily[0].songs.length, 1);
  assert.equal(out.daily[0].songs[0].id, 's3');
  assert.equal(feed.radar.songs.length, 2, '不修改原始 feed');
});


test('v6.10.11 独占播放唤醒播放条进度循环', () => {
  const src = fs.readFileSync(path.join(root, 'src', 'desktop', 'app.js'), 'utf8');
  const playUiStart = src.indexOf('function updatePlayUI()');
  const playUiEnd = src.indexOf('function syncQueueCurrentMarker()', playUiStart);
  const playUi = src.slice(playUiStart, playUiEnd);
  assert.ok(playUi.includes('wakePbArcLoop()'), 'updatePlayUI 在播放时统一唤醒播放条进度 rAF 循环（独占模式不触发 audio play 事件）');
  const posStart = src.indexOf("if (ev.event === 'pos') {");
  const posEnd = src.indexOf("if (ev.event === 'ended')", posStart);
  const posBlock = src.slice(posStart, posEnd);
  assert.ok(posBlock.includes('wakePbArcLoop()'), '独占 pos 事件推进时确保播放条进度循环在运行');
  assert.ok(posBlock.includes('state.currentTime = Number(ev.position) || 0'), '独占 pos 事件更新 currentTime');
});


test('v6.10.12 一起听音频图修复与登录/一起听入口调整', () => {
  const eng = fs.readFileSync(path.join(root, 'renderer', 'js', 'engine.js'), 'utf8');
  assert.ok(!eng.includes('sideNeg.disconnect(merge)'), '不得对未连接的 sideNeg.disconnect(merge) 抛 InvalidAccessError');
  assert.ok(eng.includes('karaokeSideBus.connect(sideNeg)') && eng.includes('sideNeg.connect(merge, 0, 1)'), 'M/S 右声道差分接线正确');
  assert.ok(eng.includes('sR.connect(side)') && !eng.includes('side.connect(sideNeg)'), 'Side=(L-R)/2 汇合与宽度控制接线正确');
  assert.ok(eng.includes('ensureStreamDest()'), '捕获流可惰性补齐 streamDest');
  assert.ok(!eng.includes('if (Engine.failed) return false;'), 'Engine 不因单次异常永久锁死');
  const html = fs.readFileSync(path.join(root, 'src', 'desktop', 'index.html'), 'utf8');
  assert.ok(html.includes('id="sideTogether" data-route="account"'), '登录与账号按钮带 data-route 由统一导航同步高亮');
  assert.ok(html.includes('id="sideAcctIc"'), '登录与账号显示平台头像堆叠容器');
  assert.ok(html.indexOf('id="pbDevice"') < html.indexOf('id="pbTogetherBtn"'), '一起听按钮放在播放栏设备管理旁边');
  assert.ok(!html.includes('id="acctOpenTogether"'), '登录与账号页不再放一起听入口');
  const app = fs.readFileSync(path.join(root, 'src', 'desktop', 'app.js'), 'utf8');
  assert.ok(app.includes('function syncAccountNavAvatars()') && app.includes('side-acct-avas'), '多平台头像堆叠渲染');
  assert.ok(app.includes('if (b.id === \'sideTogether\') b.classList.remove(\'is-on\')'), '路由切换清理登录账号残留 is-on');
  assert.ok(app.includes('let tgSharedSilent = null;'), '一起听备用静音轨复用，不泄漏 AudioContext');
  assert.ok(app.includes("$('#pbTogetherBtn')?.addEventListener('click'"), '播放栏一起听按钮绑定打开弹窗');
});
