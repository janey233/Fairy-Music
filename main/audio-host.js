'use strict';

/**
 * SonaAudio 助手进程管理（WASAPI 独占输出）
 *  - listDevices(): 调用 `SonaAudio.exe list` 获取端点列表，并补充注册表枚举器信息（USB / 蓝牙等）
 *  - start(opts):   启动 `SonaAudio.exe play`，独占播放本地代理流；stdin 发送控制命令，stdout 解析 JSON 事件
 *  - 事件通过 'event' 广播给渲染进程；进度上报通过 'pos' 事件转发
 */

const { spawn, execFile } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');

const ENUM_KEY = '{a45c254e-df1c-4efd-8020-67d146a850e0},24';
const MM_RENDER_KEY = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\MMDevices\\Audio\\Render';

function queryEnumerator(guid) {
  return new Promise((resolve) => {
    if (!guid) return resolve('');
    execFile('reg', ['query', `${MM_RENDER_KEY}\\${guid}\\Properties`, '/v', ENUM_KEY], { windowsHide: true, timeout: 2500 }, (err, stdout) => {
      if (err || !stdout) return resolve('');
      const m = /REG_SZ\s+(\S+)/.exec(stdout);
      resolve(m ? m[1].trim().toUpperCase() : '');
    });
  });
}

function classifyDevice(name, enumerator, helperUsb) {
  const u = (name || '').toUpperCase();
  if (enumerator === 'USB') return 'usb';
  if (enumerator === 'BTHENUM' || enumerator === 'BTHHFENUM') return 'bluetooth';
  if (enumerator === 'HDAUDIO') {
    if (/HDMI|DIGITAL|数字|NVIDIA|AMD/.test(u)) return 'hdmi';
    return 'builtin';
  }
  if (enumerator === 'ROOT' || enumerator === 'SWD') return 'virtual';
  if (helperUsb || /USB|DAC|EXTERNAL|外置/.test(u)) return 'usb';
  return 'other';
}

class AudioHost extends EventEmitter {
  constructor(helperPath) {
    super();
    this.helperPath = helperPath;
    this.child = null;
    this.buf = '';
    this.params = null;
    this.pendingStart = null;
    this.pendingSeek = null;
    this.paused = false;
    this.watchChild = null;
    this.watchTimer = null;
    this.watchCb = null;
    this.watchStopped = true;
  }

  get available() {
    try {
      return !!this.helperPath && fs.existsSync(this.helperPath);
    } catch {
      return false;
    }
  }

  /** 读取输出设备列表（含类型标记） */
  async listDevices() {
    if (!this.available) throw Object.assign(new Error('独占输出组件缺失'), { code: 'NO_HELPER' });
    const raw = await new Promise((resolve, reject) => {
      execFile(this.helperPath, ['list'], { windowsHide: true, timeout: 8000 }, (err, stdout) => {
        if (err) return reject(Object.assign(new Error('无法读取系统音频设备'), { code: 'LIST_FAILED' }));
        resolve(String(stdout || ''));
      });
    });
    let list = [];
    for (const line of raw.split(/\r?\n/)) {
      const t = line.trim();
      if (!t.startsWith('{')) continue;
      try {
        const ev = JSON.parse(t);
        if (ev && ev.event === 'devices' && Array.isArray(ev.list)) list = ev.list;
      } catch { /* ignore */ }
    }
    const out = await Promise.all(
      list.map(async (d) => {
        const m = /\{([0-9a-f-]{36})\}\s*$/i.exec(d.id || '');
        const guid = m ? `{${m[1].toLowerCase()}}` : '';
        const enumerator = await queryEnumerator(guid);
        const kind = classifyDevice(d.name, enumerator, d.usb);
        return { ...d, usb: kind === 'usb', kind, enumerator };
      })
    );
    // USB 声卡优先展示，其次默认设备，其余保持系统顺序
    const weight = (d) => (d.kind === 'usb' ? 0 : d.default ? 1 : 2);
    return out.map((d, i) => ({ d, i })).sort((a, b) => weight(a.d) - weight(b.d) || a.i - b.i).map((x) => x.d);
  }

  /** v6.0：设备监听。启动长驻 SonaAudio watch，输出设备变化时回调（内部每 800ms 轮询一次 COM，不反复起进程） */
  startWatch(cb) {
    if (typeof cb !== 'function') return;
    if (this.watchChild || (this.watchCb && !this.watchStopped)) {
      this.watchCb = cb;
      return;
    }
    if (!this.available) return;
    this.watchCb = cb;
    this.watchStopped = false;
    const spawnWatch = () => {
      if (this.watchStopped || !this.watchCb || !this.available) return;
      let child;
      try {
        child = spawn(this.helperPath, ['watch'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      } catch {
        this.watchTimer = setTimeout(spawnWatch, 4000);
        return;
      }
      this.watchChild = child;
      let buf = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        buf += chunk;
        if (buf.length > 262144) buf = buf.slice(-65536);
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line.startsWith('{')) continue;
          try {
            const ev = JSON.parse(line);
            if (ev && ev.event === 'devices' && Array.isArray(ev.list) && this.watchCb) {
              try { this.watchCb(ev.list); } catch { /* ignore */ }
            }
          } catch { /* ignore */ }
        }
      });
      child.stdin.on('error', () => {});
      child.on('error', () => {});
      child.on('exit', () => {
        if (this.watchChild === child) this.watchChild = null;
        if (!this.watchStopped && this.watchCb) this.watchTimer = setTimeout(spawnWatch, 3000);
      });
    };
    spawnWatch();
  }

  stopWatch() {
    this.watchStopped = true;
    this.watchCb = null;
    if (this.watchTimer) { clearTimeout(this.watchTimer); this.watchTimer = null; }
    const c = this.watchChild;
    this.watchChild = null;
    if (c) {
      try { c.stdin.end(); } catch { /* ignore */ }
      try { c.kill(); } catch { /* ignore */ }
    }
  }

  _write(line) {
    const c = this.child;
    if (!c || !c.stdin || c.stdin.destroyed) return;
    try { c.stdin.write(line + '\n'); } catch { /* ignore */ }
  }

  /**
   * 启动独占播放
   * @param {{deviceId?: string, url: string, volume?: number, start?: number, paused?: boolean, channels?: number, meta?: object, mirrorDeviceId?: string}} opts
   * @returns {Promise<object>} ready 事件对象
   */
  start(opts = {}) {
    this.stop('STOPPED');
    return new Promise((resolve, reject) => {
      if (!this.available) return reject(Object.assign(new Error('独占输出组件缺失'), { code: 'NO_HELPER' }));
      const args = ['play'];
      if (opts.deviceId) args.push('--device', String(opts.deviceId));
      const filePath = opts.filePath ? String(opts.filePath) : '';
      const mode = opts.mode === 'shared' ? 'shared' : 'exclusive';
      if (filePath) {
        args.push('--file', filePath);
        args.push('--mode', mode);
      } else {
        args.push('--url', String(opts.url || ''));
      }
      args.push('--volume', String(Math.max(0, Math.min(1, Number(opts.volume) || 0))));
      args.push('--start', String(Math.max(0, Number(opts.start) || 0)));
      // v5.31：独占播放时由助手进程发布系统媒体会话（壁纸引擎媒体集成），并把 PCM 镜像到虚拟输出设备（壁纸引擎音频可视化）
      let meta = null;
      if (opts.meta && typeof opts.meta === 'object') {
        const m = {
          title: String(opts.meta.title || ''),
          artist: String(opts.meta.artist || ''),
          album: String(opts.meta.album || ''),
          cover: String(opts.meta.cover || ''),
        };
        if (m.title || m.artist) {
          meta = m;
          args.push('--meta', Buffer.from(JSON.stringify(m), 'utf8').toString('base64'));
        }
      }
      const mirrorDeviceId = opts.mirrorDeviceId ? String(opts.mirrorDeviceId) : '';
      if (mirrorDeviceId) args.push('--mirror', mirrorDeviceId);
      // v5.50：声道布局（0/缺省=自动，2=立体声，4=4.0，6=5.1，8=7.1）；重采样/上混模式下 seek 会带同一份 params 重启进程
      const channels = [2, 4, 6, 8].includes(Number(opts.channels)) ? Number(opts.channels) : 0;
      if (channels) args.push('--channels', String(channels));
      this.params = {
        deviceId: opts.deviceId || '',
        url: String(opts.url || ''),
        filePath,
        mode,
        volume: Math.max(0, Math.min(1, Number(opts.volume) || 0)),
        start: Math.max(0, Number(opts.start) || 0),
        meta,
        mirrorDeviceId,
        channels,
      };
      this.paused = !!opts.paused;
      this.buf = '';
      let child;
      try {
        child = spawn(this.helperPath, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (e) {
        return reject(Object.assign(new Error('无法启动独占输出组件：' + e.message), { code: 'HELPER' }));
      }
      this.child = child;
      let settled = false;
      const settle = (fn, val) => {
        if (settled) return;
        settled = true;
        fn(val);
      };
      this.pendingStart = {
        resolve: (info) => settle(resolve, info),
        reject: (err) => settle(reject, err),
      };

      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => this._onData(chunk, child));
      child.stderr.on('data', () => {});
      child.stdin.on('error', () => {});
      child.on('error', (e) => {
        if (this.child === child) this.child = null;
        const err = Object.assign(new Error('无法启动独占输出组件：' + e.message), { code: 'HELPER' });
        if (this.pendingStart) {
          const p = this.pendingStart;
          this.pendingStart = null;
          p.reject(err);
        }
        if (this._last !== child) this.emit('event', { event: 'error', code: 'HELPER', message: e.message });
      });
      child.on('exit', (code) => {
        const isCurrent = this.child === child;
        if (isCurrent) this.child = null;
        if (isCurrent && this.pendingStart) {
          const p = this.pendingStart;
          this.pendingStart = null;
          p.reject(Object.assign(new Error('独占输出进程已退出'), { code: 'EXITED' }));
        }
        if (isCurrent && this.pendingSeek) {
          const ps = this.pendingSeek;
          this.pendingSeek = null;
          ps.resolve(false);
        }
        if (isCurrent) this.emit('event', { event: 'exit', code });
      });
    });
  }

  _onData(chunk, child) {
    if (child !== this.child) return;
    this.buf += chunk;
    let idx;
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, idx).trim();
      this.buf = this.buf.slice(idx + 1);
      if (!line) continue;
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      if (ev && ev.event) this._handleEvent(ev, child);
    }
  }

  _handleEvent(ev, child) {
    if (child !== this.child) return;
    if (ev.event === 'ready') {
      if (this.pendingStart) {
        const p = this.pendingStart;
        this.pendingStart = null;
        p.resolve(ev);
      }
      if (this.pendingSeek) {
        const ps = this.pendingSeek;
        this.pendingSeek = null;
        ps.resolve(true);
      }
      if (this.paused) {
        // 以暂停状态加载：就绪后立刻暂停，等用户点播放
        this._write('pause');
      }
      this.emit('event', ev);
      return;
    }
    if (ev.event === 'error') {
      if (this.pendingStart) {
        const p = this.pendingStart;
        this.pendingStart = null;
        p.reject(Object.assign(new Error(ev.message || '独占输出失败'), { code: ev.code || 'EXCLUSIVE_FAILED', detail: ev.message || '' }));
      }
      if (this.pendingSeek) {
        const ps = this.pendingSeek;
        this.pendingSeek = null;
        ps.resolve(false);
      }
      this.emit('event', ev);
      return;
    }
    // 重采样 / 原地定位失败：以目标位置重启解码进程（自动 seek）
    if (ev.event === 'warn' && (ev.code === 'SEEK_UNSUPPORTED' || ev.code === 'SEEK') && this.pendingSeek) {
      const ps = this.pendingSeek;
      this.pendingSeek = null;
      const keepPaused = this.paused;
      this._restartAt(ps.sec, keepPaused).then(
        () => ps.resolve(true),
        () => ps.resolve(false)
      );
      return;
    }
    if (ev.event === 'pos' || ev.event === 'state') {
      if (ev.event === 'state') this.paused = ev.state === 'paused';
      if (this.pendingSeek) {
        const ps = this.pendingSeek;
        this.pendingSeek = null;
        ps.resolve(true);
      }
    }
    if (ev.event === 'stopped' || ev.event === 'ended') {
      if (this.pendingSeek) {
        const ps = this.pendingSeek;
        this.pendingSeek = null;
        ps.resolve(false);
      }
    }
    this.emit('event', ev);
  }

  async _restartAt(sec, keepPaused) {
    const p = this.params;
    if (!p) throw new Error('没有正在播放的独占流');
    await this.start({ ...p, start: sec, paused: keepPaused });
  }

  pause() {
    this.paused = true;
    this._write('pause');
  }

  resume() {
    this.paused = false;
    this._write('play');
  }

  setVolume(v) {
    v = Math.max(0, Math.min(1, Number(v) || 0));
    if (this.params) this.params.volume = v;
    this._write('volume ' + v.toFixed(4));
  }

  /** 跳转；返回是否成功（重采样模式下会自动重启进程再定位） */
  seek(sec) {
    sec = Math.max(0, Number(sec) || 0);
    if (!this.child) return Promise.resolve(false);
    if (this.pendingSeek) {
      const old = this.pendingSeek;
      this.pendingSeek = null;
      old.resolve(false);
    }
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(ok);
      };
      const timer = setTimeout(() => finish(true), 2500);
      this.pendingSeek = { sec, resolve: finish };
      this._write('seek ' + sec.toFixed(3));
    });
  }

  /** 停止当前播放并（可选）拒绝尚未完成的 start Promise */
  stop(reason = 'STOPPED') {
    const child = this.child;
    this.child = null;
    if (this.pendingSeek) {
      const ps = this.pendingSeek;
      this.pendingSeek = null;
      ps.resolve(false);
    }
    if (this.pendingStart) {
      const p = this.pendingStart;
      this.pendingStart = null;
      p.reject(Object.assign(new Error('已停止'), { code: reason }));
    }
    if (!child) return;
    this._last = child;
    try { child.stdin.write('quit\n'); } catch { /* ignore */ }
    const killTimer = setTimeout(() => {
      try { if (child.exitCode === null) child.kill(); } catch { /* ignore */ }
    }, 500);
    child.once('exit', () => clearTimeout(killTimer));
  }

  dispose() {
    this.stop('DISPOSED');
  }
}

module.exports = { AudioHost };