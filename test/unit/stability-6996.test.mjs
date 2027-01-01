import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { generateContracts, ROOT } from '../../tools/gen-contracts.mjs';
import {
  fullJitterDelay, scoreBrokerHealth, GenerationIceInbox, StaleEpochGate,
  tuneAdaptiveOpusSdp, tuneOpusLowLatencySdp,
} from '../../shared/together-transport.js';
import * as TogetherCore from '../../shared/together-core.js';

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('v6.9.96 契约：sona-manifest 由 preload.js 实时生成且与磁盘一致', () => {
  const res = generateContracts({ write: false });
  assert.equal(res.changed.length, 0, 'contracts 目录未同步：请运行 node tools/gen-contracts.mjs');
  assert.ok(res.manifest.leafCount >= 170, 'sona 方法数过少：' + res.manifest.leafCount);
  assert.equal(res.manifest.desktopVersion, '6.10.19');
  const paths = new Set(res.manifest.apis.map((a) => a.path));
  assert.equal(paths.size, res.manifest.apis.length, '契约 API 路径存在重复');
});

test('v6.9.96 契约：跨平台 AES-GCM 向量与房间密钥哈希可用 Node 加密端互验', async () => {
  const vec = JSON.parse(read('contracts/together-vectors.json')).together;
  assert.equal(TogetherCore.secureRoomTopic(vec.room, vec.secret), vec.topic);
  assert.equal(TogetherCore.hashRoomPassword(vec.room, 'secret123'), vec.passHash);
  const dec = await TogetherCore.decryptJsonEnvelope(vec.secret, vec.envelope, vec.topic);
  assert.deepEqual(dec, vec.plainObj);
  // 错误 AAD 或错误密钥必须解密失败
  assert.equal(await TogetherCore.decryptJsonEnvelope(vec.secret, vec.envelope, vec.legacyTopic), null);
  assert.equal(await TogetherCore.decryptJsonEnvelope('wrong-key', vec.envelope, vec.topic), null);
  const env2 = crypto.createHash('sha256').update(vec.secret, 'utf8').digest('hex');
  assert.equal(env2.length, 64);
});

test('v6.9.96 契约：MQTT 测试向量字节与桌面 tg-signal 编码完全一致', async () => {
  const vm = await import('node:vm');
  const code = read('renderer/js/tg-signal.js');
  const sandbox = { window: {}, TextEncoder, TextDecoder, crypto: globalThis.crypto, setTimeout, clearTimeout, setInterval, clearInterval, console };
  vm.runInNewContext(code, sandbox);
  const t = sandbox.window.TgSignal.__test;
  const m = JSON.parse(read('contracts/together-vectors.json')).mqtt;
  const hex = (u) => Array.from(u, (b) => b.toString(16).padStart(2, '0')).join('');
  assert.equal(hex(t.connectPacket(m.clientId)), m.connectHex);
  assert.equal(hex(t.subscribePacket(7, m.topic)), m.subscribePid7Hex);
  assert.equal(hex(t.publishPacket(m.topic, m.publishJson)), m.publishHex);
});

test('v6.9.96 契约：错误码与主题 token 合法且文本对比度达标', () => {
  const errs = JSON.parse(read('contracts/errors.json')).codes;
  assert.ok(errs.length >= 14);
  for (const e of errs) { assert.ok(typeof e.retryable === 'boolean' && e.backoffMs >= 0); }
  const themes = JSON.parse(read('contracts/theme-tokens.json')).themes;
  const lum = (hex) => {
    const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  };
  for (const [k, t] of Object.entries(themes)) {
    const l1 = lum(t.text), l2 = lum(t.bg);
    const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    assert.ok(ratio >= 4.5, `${k} 正文对比度不足: ${ratio.toFixed(2)}`);
  }
});

test('v6.9.96 信令韧性：全抖动退避有界且随指数上限增长', () => {
  for (let a = 0; a < 8; a++) {
    const cap = Math.min(30000, 1000 * 2 ** a);
    for (const r of [0, 0.25, 0.5, 0.999]) {
      const d = fullJitterDelay(a, { baseMs: 1000, capMs: 30000, rand: () => r });
      assert.ok(d >= 0 && d <= cap && d <= 30000);
    }
  }
  assert.equal(fullJitterDelay(20, { baseMs: 1000, capMs: 20000, rand: () => 1 }), 20000);
});

test('v6.9.96 信令韧性：Broker 健康评分惩罚失败且低 RTT 更高分', () => {
  let good = 80, bad = 80;
  for (let i = 0; i < 5; i++) {
    good = scoreBrokerHealth(good, { ok: true, rttMs: 30 });
    bad = scoreBrokerHealth(bad, { ok: false, penalty: 18 });
  }
  assert.ok(good > 75 && bad < good - 40, `good=${good} bad=${bad}`);
  assert.ok(scoreBrokerHealth(5, { ok: false, penalty: 50 }) >= 5);
});

test('v6.9.96 信令韧性：ICE 代际队列拒绝旧代候选，纪元门控拦截旧状态', async () => {
  const inbox = new GenerationIceInbox();
  inbox.beginGeneration(1);
  const pc1 = { remoteDescription: { type: 'offer' }, signalingState: 'have-remote-offer', added: [], async addIceCandidate(c) { this.added.push(c.candidate); } };
  assert.equal(inbox.add(pc1, [{ candidate: 'cand-gen1' }], 1), 1);
  inbox.beginGeneration(2);
  assert.equal(inbox.add(pc1, [{ candidate: 'stale-gen1-cand' }], 1), 0, '旧代 ICE 不得入队');
  assert.equal(inbox.add(pc1, [{ candidate: 'new-gen2-cand' }], 2), 1);
  const n = await inbox.flush(pc1, 2);
  assert.equal(n, 1);
  assert.deepEqual(pc1.added, ['new-gen2-cand']);

  const gate = new StaleEpochGate();
  assert.equal(gate.accept(100), true);
  assert.equal(gate.accept(99), false);
  assert.equal(gate.accept(105), true);
  assert.equal(gate.accept(undefined), true); // 兼容旧房主无 epoch
});

test('v6.9.96 弱网自适应 Opus：good 不变，mid/weak 降码率与 ptime 并保留 FEC', () => {
  const sample = 'm=audio 9 UDP/TLS/RTP/SAVPF 111 63\r\na=rtpmap:111 opus/48000/2\r\na=fmtp:111 minptime=10;useinbandfec=1;maxaveragebitrate=32000\r\na=ptime:10\r\n';
  assert.equal(tuneAdaptiveOpusSdp(sample, 'good'), tuneOpusLowLatencySdp(sample));
  const mid = tuneAdaptiveOpusSdp(sample, 'mid');
  assert.match(mid, /maxaveragebitrate=96000/);
  assert.match(mid, /minptime=20/);
  assert.match(mid, /a=ptime:20/);
  assert.match(mid, /useinbandfec=1/);
  const weak = tuneAdaptiveOpusSdp(sample, 'weak');
  assert.match(weak, /maxaveragebitrate=48000/);
});

test('v6.9.96 限流：令牌桶限制突发且允许匀速指令', () => {
  let now = 100000;
  const rl = new TogetherCore.RoomRateLimiter(() => now);
  let burstOk = 0;
  for (let i = 0; i < 30; i++) if (rl.allowCmd('g1', 'toggle').ok) burstOk++;
  assert.ok(burstOk >= 1 && burstOk <= 3, '同一毫秒突发洪峰应被最小间隔挡住，实际放行 ' + burstOk);
  let spacedOk = 0;
  for (let i = 0; i < 5; i++) { now += 500; if (rl.allowCmd('g1', 'toggle').ok) spacedOk++; }
  assert.equal(spacedOk, 5, '间隔 500ms 的正常指令不应被误伤');
});

test('v6.9.96 桌面集成检查：CSP 白名单、掉线保活、纪元字段、自适应抖动均已落地', () => {
  const html = read('src/desktop/index.html');
  for (const u of ['wss://test.mosquitto.org:8081', 'https://ntfy.sh', 'wss://mqtt.eclipseprojects.io']) {
    assert.ok(html.includes(u), 'CSP 缺少 ' + u);
  }
  const app = read('src/desktop/app.js');
  for (const s of ['T.keepAliveMedia = true', 'handoffFromPc', 'T.hostEpoch', 'jitterBufferTarget = _jitterMs', 'tuneAdaptiveOpusSdp']) {
    assert.ok(app.includes(s), 'app.js 缺少 ' + s);
  }
  const sig = read('renderer/js/tg-signal.js');
  assert.ok(sig.includes('fullJitterDelay') || sig.includes('0.5 + Math.random() * 0.5') || sig.includes('Math.random()') && sig.includes('wakePool'));
});

test('v6.9.96 任务栏预览治理源码约束：禁止全屏长期 cloak、四向走廊、心跳与独立开关', () => {
  const cs = read('tools/taskbar-host/FairyTaskbar.cs');
  const hideNow = cs.match(/static void HideWindowNow\(IntPtr h, bool xaml\)\s*\{[\s\S]*?\n        \}/);
  assert.ok(hideNow, '未找到 HideWindowNow');
  assert.ok(!hideNow[0].includes('SetCloak(h, true)'), 'HideWindowNow 不得做长期 cloak');
  assert.ok(cs.includes('InOurPreviewCorridor') && cs.includes('shellGen') && cs.includes('lastStdinTick'));
  const tm = read('main/tray-manager.js');
  assert.ok(tm.includes('setFocusable(passive ? false : true)'));
  assert.ok(tm.includes('8192') && tm.includes('[1000, 2000, 4000, 8000, 30000]'));
  // 直接执行 tray-manager.js 中真实的 inAnchorCorridor 做四方向断言
    const startFn = tm.indexOf('ctx.inAnchorCorridor = function');
  assert.ok(startFn >= 0);
  let endFn = tm.indexOf('\n  ctx.', startFn + 30);
  const m = [tm.slice(startFn, endFn).trim()];
  assert.ok(m);
  const fn = new Function('ctx', m[0] + '\n return ctx.inAnchorCorridor;');
  const ctx = {};
  fn(ctx);
  const f = ctx.inAnchorCorridor;
  // 下方任务栏：锚点 (500,1052,44,44)，面板在上方 (420,940,260,110)
  const anchor = { x: 500, y: 1052, width: 44, height: 44 };
  const panel = { x: 420, y: 940, width: 260, height: 110 };
  assert.equal(f({ x: 521, y: 1045 }, anchor, panel), true, '锚点与面板之间的走廊点应连通');
  assert.equal(f({ x: 621, y: 1020 }, anchor, panel), true, '走廊水平边缘内');
  assert.equal(f({ x: 900, y: 1030 }, anchor, panel), false, '远离锚点的其他图标位置不应连通');
  // 左侧竖向任务栏：锚点 (0,300,48,48)，面板在右侧 (50,240,280,160)
  const la = { x: 0, y: 300, width: 48, height: 48 };
  const lp = { x: 50, y: 240, width: 280, height: 160 };
  assert.equal(f({ x: 45, y: 320 }, la, lp), true, '左侧任务栏横向走廊应连通');
  assert.equal(f({ x: 120, y: 180 }, la, lp), false, '相邻图标上方预览不应命中走廊');
});

test('v6.10.19 WinRust 外部悬停接管协议与任务栏探测优化约束', () => {
  const tm = read('main/tray-manager.js');
  assert.ok(tm.includes('topbar-hover-skip.txt'), '需写入 WinRust 悬停接管规则文件');
  assert.ok(tm.includes("ctx.syncWinRustHoverSkip = function"), '需提供同步函数');
  assert.ok(tm.includes("syncWinRustHoverSkip(built.suppress)"), 'helper 启动时应同步规则');
  assert.ok(tm.includes('ctx.syncWinRustHoverSkip(false)'), '停止/异常退出时应移除规则');
  assert.ok(tm.includes('ctx.stopTaskbarHelper();\n    ctx.startTaskbarHelper();'), '切换屏蔽开关时应重启助手以干净应用 suppress 状态');
  const cs = read('tools/taskbar-host/FairyTaskbar.cs');
  assert.ok(cs.includes('winRustFallback ? 160 : 45'), 'WinRust 模式应放宽兜底扫描周期');
  assert.ok(cs.includes('if (winRustFallback) return;'), 'WinRust 模式应跳过 WindowFromPoint 探测');
  assert.ok(cs.includes('if (!winRustFallback)'), 'WinRust 模式应跳过 explorer 预览扫描');
  assert.ok(cs.includes('wrPidChecked') && cs.includes('\\"wr\\":'), '应缓存 topbar 进程判定并上报模式');
});