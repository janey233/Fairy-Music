import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as TogetherCore from '../../shared/together-core.js';
import { openLanBus, switchHtml } from '../../src/desktop/modules/together-lan.js';

const require = createRequire(import.meta.url);
const { createLanSignalServer, discoverLanRoom } = require('../../main/together-lan.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('局域网 WS 广播服务支持双客户端消息、大帧跨包与 HTTP 房间信息探测', async (t) => {
  const srv = await createLanSignalServer({ roomCode: 'LAN123', udpPort: 0, reuseAddr: false });
  const a = new WebSocket('ws://127.0.0.1:' + srv.wsPort);
  const b = new WebSocket('ws://127.0.0.1:' + srv.wsPort);
  t.after(async () => { try { a.close(); b.close(); } catch { /* ignore */ } await srv.close(); });

  await Promise.all([
    new Promise((res, rej) => { a.onopen = res; a.onerror = rej; }),
    new Promise((res, rej) => { b.onopen = res; b.onerror = rej; }),
  ]);
  const inboxB = [];
  b.onmessage = (ev) => inboxB.push(String(ev.data));
  await sleep(120);

  a.send('hello-lan');
  const bigText = '歌词同步测试'.repeat(12000); // 超过 64KB，覆盖 16 位/64 位长度头与 TCP 分包重组
  a.send(bigText);
  for (let i = 0; i < 50 && inboxB.length < 2; i++) await sleep(50);
  assert.equal(inboxB[0], 'hello-lan');
  assert.equal(inboxB[1], bigText, '超过 64KB 的中文多字节大包必须完整无损坏送达');

  const probe = await (await fetch('http://127.0.0.1:' + srv.wsPort + '/__tg_lan_info?room=LAN123')).json();
  assert.equal(probe.room, 'LAN123');
  assert.equal(Number(probe.wsPort), Number(srv.wsPort));
});

test('局域网 UDP 查询应答能按房间码发现房主并过滤错误房间码', async (t) => {
  const udpPort = 31000 + Math.floor(Math.random() * 15000);
  const srv = await createLanSignalServer({ roomCode: 'A1B2C3', udpPort, reuseAddr: false });
  t.after(async () => { await srv.close(); });
  await sleep(150);

  const found = await discoverLanRoom('a1b2c3', { udpPort, timeoutMs: 4000 });
  assert.equal(found.ok, true, '同房间码必须能被发现');
  assert.ok(String(found.wsUrl).endsWith(':' + srv.wsPort), '返回的 WS 地址必须指向房主端口');
  const probeWs = new WebSocket(found.wsUrl);
  try {
    await new Promise((res, rej) => { probeWs.onopen = res; probeWs.onerror = () => rej(new Error('discovered wsUrl unreachable')); });
  } finally { try { probeWs.close(); } catch { /* ignore */ } }

  const miss = await discoverLanRoom('ZZZZ99', { udpPort, timeoutMs: 1700 });
  assert.equal(miss.ok, false, '不存在的房间码不能误连');
});

test('局域网总线适配器支持明文与异步加密信封收发并隔离不同 topic', async (t) => {
  const srv = await createLanSignalServer({ roomCode: 'ENC123', udpPort: 0, reuseAddr: false });
  t.after(async () => { await srv.close(); });
  const url = 'ws://127.0.0.1:' + srv.wsPort;
  const plainTopic = 'room:enc123';
  const secTopic = 'sec:enc123';
  const secret = '0123456789abcdef0123456789abcdef';

  const plainA = [];
  const plainB = [];
  const secA = [];
  const secB = [];
  const busP1 = openLanBus({ url, topic: plainTopic, TogetherCore }, { onReady: () => {}, onMessage: (m) => plainA.push(m) });
  const busP2 = openLanBus({ url, topic: plainTopic, TogetherCore }, { onReady: () => {}, onMessage: (m) => plainB.push(m) });
  const busS1 = openLanBus({ url, topic: secTopic, cryptoKey: secret, allowPlain: false, TogetherCore }, { onReady: () => {}, onMessage: (m) => secA.push(m) });
  const busS2 = openLanBus({ url, topic: secTopic, cryptoKey: secret, allowPlain: false, TogetherCore }, { onReady: () => {}, onMessage: (m) => secB.push(m) });
  t.after(() => { busP1.close(); busP2.close(); busS1.close(); busS2.close(); });

  for (let i = 0; i < 60 && !(busP1.ready && busP2.ready && busS1.ready && busS2.ready); i++) await sleep(50);
  assert.ok(busP1.ready && busS1.ready, '四个局域网总线客户端都应连接成功');

  busP1.publish({ kind: 'ping-plain' });
  busS1.publish({ kind: 'ping-sec', seq: 7 });
  for (let i = 0; i < 40 && (secB.length < 1 || plainB.length < 1); i++) await sleep(50);

  assert.equal(plainB.length, 1);
  assert.equal(plainB[0].kind, 'ping-plain');
  assert.equal(plainA.length, 0, '局域网总线不回声给发送方');
  assert.equal(secA.length, 0, '加密总线也不回声给发送方');
  assert.equal(secB.length, 1, '加密消息只有同密钥同 topic 的客户端能解密收到');
  assert.equal(secB[0].seq, 7);
  assert.equal(plainB.length, 1, '加密 topic 的消息不应泄漏到明文总线');
});

test('云端/局域网滑块 HTML 状态与禁用规则正确', () => {
  const cloud = switchHtml('cloud', false, true, null);
  assert.ok(cloud.includes('is-lan') === false && cloud.includes('data-tg-net-mode="lan"'));
  const lanLocked = switchHtml('lan', true, true, { ips: ['192.168.1.8'] });
  assert.ok(lanLocked.includes('tg-mode-switch is-lan is-locked') && lanLocked.includes('192.168.1.8'));
  const noLan = switchHtml('cloud', false, false, null);
  assert.ok(noLan.includes('当前环境暂不支持局域网'));
});
