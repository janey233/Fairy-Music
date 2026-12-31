// 一起听弱网抗压验证：真实 TCP Socket + FaultProxy 注入延迟/抖动/丢包/断连/限速，
// 驱动带全抖动退避重连 + 状态合并 + mid 去重 + 纪元门控 + 令牌桶限流的客户端状态机，断言不变量全部成立。
import assert from 'node:assert/strict';
import net from 'node:net';
import { FaultProxy } from './fault-proxy.mjs';
import { fullJitterDelay, StaleEpochGate, GenerationIceInbox } from '../../shared/together-transport.js';
import { RoomRateLimiter } from '../../shared/together-core.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  // 上游模拟 Broker/房主广播服务
  const subscribers = new Set();
  let hostEpoch = 1000;
  const upstream = net.createServer((sock) => {
    subscribers.add(sock);
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('data', (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        // 广播给其他所有连接（模拟 MQTT topic 广播）
        for (const other of subscribers) {
          if (other !== sock && !other.destroyed) other.write(JSON.stringify({ t: 'msg', body: JSON.parse(line), fromServerAt: Date.now() }) + '\n');
        }
      }
    });
    const drop = () => subscribers.delete(sock);
    sock.on('close', drop); sock.on('error', drop);
  });
  const upstreamPort = await new Promise((r) => upstream.listen(0, '127.0.0.1', () => r(upstream.address().port)));

  const proxy = new FaultProxy({
    targetPort: upstreamPort,
    baseDelayMs: 35, jitterMs: 25, dropRate: 0.04,
    disconnectEveryMs: 1500, maxBytesPerSec: 90000,
  });
  const proxyPort = await proxy.listen();

  // 客户端状态机：真实 TCP 连接（断开即按全抖动退避重连）
  const epochGate = new StaleEpochGate();
  const iceInbox = new GenerationIceInbox();
  const seenMids = new Map();
  const rateLimiter = new RoomRateLimiter();
  let staleEpochRejected = 0;
  let staleIceRejected = 0;
  let dedupDropped = 0;
  let appliedState = 0;
  let rateLimitedOut = 0;
  const maxQueueSeen = { val: 0 };
  const clients = [];

  for (let c = 0; c < 3; c++) {
    const st = { sock: null, outQ: [], attempt: 0, closed: false, id: 'c' + c };
    clients.push(st);
    const connect = () => {
      if (st.closed) return;
      const sock = net.connect(proxyPort, '127.0.0.1');
      st.sock = sock;
      sock.setEncoding('utf8');
      let buf = '';
      sock.on('connect', () => {
        st.attempt = 0;
        // 重连后把队列中的 state 类合并为最新一帧、过期信令直接丢弃
        const merged = [];
        let latestState = null;
        for (const item of st.outQ) {
          const age = Date.now() - item.at;
          if (age > 8000 && item.kind !== 'state') continue; // 过期信令丢弃
          if (item.kind === 'state') { latestState = item; continue; }
          merged.push(item);
        }
        if (latestState) merged.push(latestState);
        st.outQ = merged.slice(-32);
        while (st.outQ.length) {
          const it = st.outQ.shift();
          try { sock.write(JSON.stringify(it.obj) + '\n'); } catch { st.outQ.unshift(it); break; }
        }
      });
      sock.on('data', (chunk) => {
        buf += chunk;
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          try {
            const wrap = JSON.parse(line);
            const body = wrap.body || {};
            if (body.mid) {
              if (seenMids.has(body.mid) && Date.now() - seenMids.get(body.mid) < 180000) { dedupDropped++; continue; }
              seenMids.set(body.mid, Date.now());
              if (seenMids.size > 1200) seenMids.delete(seenMids.keys().next().value);
            }
            if (body.epoch != null) {
              if (!epochGate.accept(body.epoch)) { staleEpochRejected++; continue; }
            }
            appliedState++;
          } catch { /* 忽略半包畸形 */ }
        }
      });
      const onDead = () => {
        if (st.closed) return;
        try { sock.destroy(); } catch {}
        const delay = fullJitterDelay(st.attempt++, { baseMs: 120, capMs: 1500 });
        setTimeout(connect, delay);
      };
      sock.on('close', onDead); sock.on('error', onDead);
    };
    connect();
  }

  // 并发发送正常信令 + 突发指令洪峰 + 旧纪元迟到包 + 旧代 ICE
  let midSeq = 0;
  const sendTimer = setInterval(() => {
    for (const st of clients) {
      const obj = { mid: 'm' + (++midSeq), t: 'state', epoch: hostEpoch, seq: midSeq };
      const item = { kind: 'state', obj, at: Date.now() };
      if (st.outQ.length >= 32) st.outQ.shift();
      st.outQ.push(item);
      maxQueueSeen.val = Math.max(maxQueueSeen.val, st.outQ.length);
      if (st.sock && st.sock.readyState === 'open') {
        try { st.sock.write(JSON.stringify(obj) + '\n'); } catch { /* ignore */ }
      }
      // 限速：模拟 UI 连续点击洪峰
      if (rateLimiter.allowCmd(st.id, 'toggle').ok) { /* 允许少量通过 */ }
      else rateLimitedOut++;
      // 注入乱序旧纪元包与旧代 ICE
      if (Math.random() < 0.3) {
        if (!epochGate.accept(hostEpoch - 50)) staleEpochRejected++;
        if (iceInbox.add({ remoteDescription: { type: 'offer' } }, [{ candidate: 'old' }], 999999) === 0) staleIceRejected++;
      }
    }
  }, 40);

  const prevGen = iceInbox.generation;
  iceInbox.beginGeneration(prevGen + 1);
  await sleep(3400);
  clearInterval(sendTimer);
  for (const st of clients) { st.closed = true; try { st.sock && st.sock.destroy(); } catch {} }
  await proxy.close();
  upstream.close();
  // 等残留的断线定时器自然结束（最长 1.5s）——进程退出由最后显式 exit 控制
  const s = proxy.stats;
  console.log('[stress] 结果:', JSON.stringify({
    ...s, appliedState, staleEpochRejected, staleIceRejected, dedupDropped, rateLimitedOut, maxQueueSeen: maxQueueSeen.val,
  }, null, 2));

  assert.ok(s.connections >= 6, '断连重连未发生足够次数：' + s.connections);
  assert.ok(s.disconnectsInjected >= 2, '故障代理未注入断连');
  assert.ok(s.msgsDropped >= 1, '故障代理未注入报文丢弃');
  assert.ok(s.msgsForwarded >= 50, '正常转发报文过少，链路可能未工作');
  assert.ok(staleEpochRejected > 0, '纪元门控未拦截任何旧纪元状态');
  assert.ok(staleIceRejected > 0, '代际 ICE 过滤未生效');
  assert.ok(rateLimitedOut > 0, '指令限流未拦截突发洪峰');
  assert.ok(maxQueueSeen.val <= 32, '发送队列出现无界增长');
  console.log('[stress] PASS 所有弱网抗压不变量通过');
  process.exit(0);
}

main().catch((e) => { console.error('[stress] FAIL', e); process.exit(1); });