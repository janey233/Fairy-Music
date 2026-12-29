import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const deskSrc = fs.readFileSync(path.join(ROOT, 'src/desktop/app.js'), 'utf8');
const andSrc = fs.readFileSync(path.join(ROOT, 'src/android/app.js'), 'utf8');
const sigSrc = fs.readFileSync(path.join(ROOT, 'renderer/js/tg-signal.js'), 'utf8');

test('v6.9.92 一起听回归：tgGuestDrop 不存在 TDZ 变量提前引用，且正确触发重连', () => {
  const m = deskSrc.match(/function tgGuestDrop\(reason\) \{[\s\S]*?\n  \}/);
  assert.ok(m, 'tgGuestDrop 必须存在');
  const body = m[0];
  const declIdx = body.indexOf('const T = state.together;');
  const firstUseIdx = body.indexOf('T.guestFailCount');
  assert.ok(declIdx > 0, '必须声明 const T = state.together');
  assert.ok(firstUseIdx > declIdx, 'T.guestFailCount 必须在 const T 声明之后访问（防 TDZ ReferenceError）');
  assert.ok(body.includes('tgRetryLater('), 'tgGuestDrop 必须继续调用 tgRetryLater');
  // 原样执行真实 tgGuestDrop 函数体（不改源码字符串），注入 mock 依赖；若存在 TDZ 会真实抛 ReferenceError
  const inner = body.slice(body.indexOf('{') + 1, body.lastIndexOf('}'));
  const fakeT = { role: 'guest', gen: 1, kicked: false, intentionalClose: false, reconnecting: false, guestFailCount: 0, joinTimer: 5, pingTimer: 6 };
  let retriedMsg = '';
  const stateObj = { together: fakeT };
  const fn = new Function('state', 'reason', 'tgCloseGuestLink', 'tgPauseGuestAudio', 'tgRetryLater', 'clearTimeout', 'clearInterval', inner);
  fn(stateObj, 'test-drop', () => {}, () => {}, (m) => { retriedMsg = String(m || ''); }, () => {}, () => {});
  assert.equal(fakeT.guestFailCount, 1, 'guestFailCount 应递增 1');
  assert.equal(fakeT.reconnecting, true, 'reconnecting 应为 true');
  assert.ok(retriedMsg.length > 0, '必须触发 tgRetryLater 重试调度');
});

test('v6.9.92 一起听回归：双端 MQTT 快速故障切换与 PeerJS 20s 预算', () => {
  assert.ok(!deskSrc.includes('信令握手较慢，MQTT 与 HTTPS 双通道持续尝试中…'), '桌面不得再停留在 MQTT 持续尝试文案死等 45 秒');
  assert.ok(deskSrc.includes('}, 20000);') && deskSrc.includes('fail(\'15 秒内未收到房主应答，正在切换 PeerJS 直连线路…\');'), '桌面必须有 15 秒无应答切换与 20 秒 PeerJS 预算');
  assert.ok(!andSrc.includes('信令握手较慢，MQTT 与 HTTPS 双通道持续尝试中…'), '安卓不得再死等 MQTT');
  assert.ok(andSrc.includes('15 秒内未收到房主应答，正在切换 PeerJS 直连线路…'), '安卓必须有 15 秒无应答切换');
});

test('v6.9.92 一起听回归：邀请链路完整传递 roomKey（含 MQTT publishTo 手工字段）', () => {
  assert.ok(deskSrc.includes("key: payload.key || ''"), 'MQTT 邀请包必须带 key');
  assert.ok(deskSrc.includes("key: String(rawKey || '').slice(0, 128)"), '邀请状态必须存 key');
  assert.ok(deskSrc.includes('togetherGuestJoin(inv.room, { roomKey: inv.key || \'\' })'), '点击邀请加入必须带 roomKey');
  assert.ok(deskSrc.includes("t: 'invite', from: publicProfile(), room, key:"), '发送邀请必须携带 roomKey');
});

test('v6.9.92 一起听回归：ntfy 无历史回放、带超时和全局熔断', () => {
  assert.ok(!sigSrc.includes('/sse?since=2m'), 'ntfy SSE 不得使用 ?since=2m 回放旧报文');
  assert.ok(sigSrc.includes('ntfyCircuitUntil'), '必须有 ntfy 全局熔断');
  assert.ok(sigSrc.includes('AbortSignal.timeout'), 'ntfy POST 必须有请求超时');
  assert.ok(!sigSrc.includes('createPeerMesh'), '新信令脚本严禁包含旧版 PeerJS Hub Mesh');
});
