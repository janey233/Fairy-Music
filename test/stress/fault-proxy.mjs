// 纯 Node TCP 故障注入代理：转发上游 TCP 连接，按配置注入延迟、抖动、报文丢弃、带宽限速与强制断连。
// 传输为换行分隔 UTF-8 JSON（与 MQTT/TCP 长连接消息边界同构），供弱网压测使用。
import net from 'node:net';

export class FaultProxy {
  constructor(opts = {}) {
    this.targetPort = opts.targetPort;
    this.baseDelayMs = opts.baseDelayMs || 40;
    this.jitterMs = opts.jitterMs || 30;
    this.dropRate = opts.dropRate || 0.03;
    this.disconnectEveryMs = opts.disconnectEveryMs || 0; // 0 表示不主动断连
    this.maxBytesPerSec = opts.maxBytesPerSec || 0; // 0 不限速（令牌桶）
    this.stats = { connections: 0, msgsForwarded: 0, msgsDropped: 0, delayed: 0, disconnectsInjected: 0, throttled: 0 };
    this.sockets = new Set();
    this.closed = false;
  }

  listen() {
    return new Promise((resolve, reject) => {
      this.server = net.createServer((client) => {
        if (this.closed) { client.destroy(); return; }
        this.stats.connections++;
        const upstream = net.connect(this.targetPort, '127.0.0.1');
        this.sockets.add(client); this.sockets.add(upstream);
        const timers = new Set();
        let bucket = this.maxBytesPerSec;
        const refill = setInterval(() => { bucket = Math.min(this.maxBytesPerSec || Infinity, bucket + this.maxBytesPerSec); }, 1000);
        timers.add(refill);
        const forward = (from, to, direction) => {
          let buf = '';
          from.setEncoding('utf8');
          from.on('data', (chunk) => {
            buf += chunk;
            let nl;
            while ((nl = buf.indexOf('\n')) >= 0) {
              const line = buf.slice(0, nl + 1);
              buf = buf.slice(nl + 1);
              if (this.closed || to.destroyed) return;
              if (Math.random() < this.dropRate) { this.stats.msgsDropped++; continue; }
              if (this.maxBytesPerSec > 0 && bucket < line.length) { this.stats.throttled++; bucket = Math.max(0, bucket); }
              else bucket -= line.length;
              const d = Math.max(0, this.baseDelayMs + (Math.random() * 2 - 1) * this.jitterMs);
              this.stats.delayed++;
              const t = setTimeout(() => {
                timers.delete(t);
                try { if (!to.destroyed) { to.write(line); this.stats.msgsForwarded++; } } catch { /* ignore */ }
              }, d);
              timers.add(t);
            }
          });
        };
        forward(client, upstream, 'c2u');
        forward(upstream, client, 'u2c');
        const onErr = () => { try { client.destroy(); } catch {} try { upstream.destroy(); } catch {} };
        client.on('error', onErr); upstream.on('error', onErr);
        client.on('close', () => { timers.forEach(clearTimeout); clearInterval(refill); try { upstream.destroy(); } catch {} this.sockets.delete(client); this.sockets.delete(upstream); });
        upstream.on('close', () => { try { client.destroy(); } catch {} this.sockets.delete(client); this.sockets.delete(upstream); });
        if (this.disconnectEveryMs > 0) {
          const dt = setTimeout(() => {
            this.stats.disconnectsInjected++;
            client.destroy(); upstream.destroy();
          }, this.disconnectEveryMs);
          timers.add(dt);
        }
      });
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => resolve(this.server.address().port));
    });
  }

  close() {
    this.closed = true;
    for (const s of this.sockets) { try { s.destroy(); } catch {} }
    return new Promise((r) => { if (this.server) this.server.close(() => r()); else r(); });
  }
}