'use strict';
/**
 * Fairy Music Rust 原生缩略图引擎桥接（FairyImgCore.exe）
 * 设计红线：
 *  - 默认启用但完全可回退：exe 不存在、自测失败、超时、解码失败或连续失败熔断时，全部返回 null，
 *    调用方（stream-server）继续走原 nativeImage buildThumbItem，界面与行为 100% 不变。
 *  - stdin 管道关闭自动退出 + Node exit 钩子兜底 kill，绝不遗留孤儿进程。
 *  - 闲置 15s 自动退出进程释放内存，下次请求按需冷启动。
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const IDLE_EXIT_MS = 15000;
const REQ_TIMEOUT_MS = 2500;

function resolveExePath(explicit) {
  const candidates = [];
  if (explicit) candidates.push(explicit);
  if (process.env.FAIRY_IMG_CORE_EXE) candidates.push(process.env.FAIRY_IMG_CORE_EXE);
  if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'audio', 'FairyImgCore.exe'));
  candidates.push(path.join(__dirname, '..', 'tools', 'audio-host', 'bin', 'FairyImgCore.exe'));
  return candidates.find((p) => p && fs.existsSync(p)) || null;
}

class NativeImgCore {
  constructor(opts = {}) {
    this.explicitPath = opts.exePath || '';
    this.forceEnabled = opts.enabled === true;
    this.seq = 1;
    this.child = null;
    this.pending = new Map();
    this.buf = '';
    this.idleTimer = null;
    this.cooldownUntil = 0;
    this.consecFails = 0;
    this.disabled = process.env.SONA_DISABLE_RUST_THUMB === '1';
    this.stats = { requests: 0, ok: 0, skipped: 0, failed: 0, spawns: 0, lastError: '' };
  }

  isAvailable() {
    // 实测基准：Skia nativeImage 小图缩放仅 ~4.5ms/张且 0 主线程事件循环延迟，纯 Rust image+Lanczos3+JSON IPC 约慢 3 倍。
    // 因此小封面热路径默认走 Skia nativeImage（最快），Rust 引擎保留为 SONA_ENABLE_RUST_THUMB=1 显式开启（或构造函数 enabled:true）。
    const optIn = this.forceEnabled || process.env.SONA_ENABLE_RUST_THUMB === '1';
    if (!optIn || this.disabled || process.env.SONA_DISABLE_RUST_THUMB === '1' || Date.now() < this.cooldownUntil) return false;
    return !!resolveExePath(this.explicitPath);
  }

  killChild() {
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    const c = this.child;
    this.child = null;
    this.buf = '';
    for (const [, rec] of this.pending) {
      clearTimeout(rec.timer);
      rec.resolve(null);
    }
    this.pending.clear();
    if (c && c.exitCode === null) {
      try { c.kill(); } catch { /* ignore */ }
    }
  }

  dispose() { this.killChild(); }

  ensureChild() {
    if (this.child && this.child.exitCode === null && !this.child.killed) return this.child;
    const exe = resolveExePath(this.explicitPath);
    if (!exe) return null;
    const c = spawn(exe, [], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    this.child = c;
    this.buf = '';
    this.stats.spawns++;
    c.stdout.setEncoding('utf8');
    c.stdout.on('data', (chunk) => {
      if (this.child !== c) return;
      this.buf += chunk;
      let idx;
      while ((idx = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, idx);
        this.buf = this.buf.slice(idx + 1);
        let msg = null;
        try { msg = JSON.parse(line); } catch { continue; }
        const rec = msg && this.pending.get(msg.id);
        if (!rec) continue;
        clearTimeout(rec.timer);
        this.pending.delete(msg.id);
        rec.resolve(msg);
      }
    });
    const onDead = () => {
      if (this.child !== c) return;
      this.killChild();
    };
    c.on('error', onDead);
    c.on('close', onDead);
    process.once('exit', () => { try { c.kill(); } catch { /* ignore */ } });
    return c;
  }

  armIdleTimer() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      // 仅在没有未完成请求时闲置回收
      if (this.pending.size === 0) this.killChild();
      else this.armIdleTimer();
    }, IDLE_EXIT_MS);
    if (this.idleTimer && typeof this.idleTimer.unref === 'function') this.idleTimer.unref();
  }

  resizeJpeg(buf, targetPx) {
    if (!this.isAvailable() || !buf || buf.length < 64 || !targetPx) return Promise.resolve(null);
    const px = Math.round(Number(targetPx));
    if (!Number.isFinite(px) || px < 16 || px >= 512) return Promise.resolve(null);
    const c = this.ensureChild();
    if (!c) return Promise.resolve(null);

    this.stats.requests++;
    const id = this.seq++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        this.stats.failed++;
        this.stats.lastError = 'timeout';
        this.consecFails++;
        if (this.consecFails >= 3) this.cooldownUntil = Date.now() + 120000;
        resolve(null);
        // 超时后管道帧可能错位，直接重建进程保证后续干净
        this.killChild();
      }, REQ_TIMEOUT_MS);
      if (timer && typeof timer.unref === 'function') timer.unref();
      this.pending.set(id, {
        timer,
        resolve: (msg) => {
          if (!msg || !msg.ok) {
            this.stats.failed++;
            this.stats.lastError = 'decode_or_ipc';
            this.consecFails++;
            if (this.consecFails >= 3) this.cooldownUntil = Date.now() + 120000;
            resolve(null);
            return;
          }
          this.consecFails = 0;
          this.armIdleTimer();
          if (msg.skip || !msg.b64) {
            this.stats.skipped++;
            resolve(null);
            return;
          }
          try {
            const out = Buffer.from(msg.b64, 'base64');
            if (out.length > 64 && out[0] === 0xff && out[1] === 0xd8) {
              this.stats.ok++;
              resolve(out);
            } else {
              this.stats.failed++;
              resolve(null);
            }
          } catch {
            this.stats.failed++;
            resolve(null);
          }
        },
      });
      try {
        c.stdin.write(JSON.stringify({ id, px, b64: buf.toString('base64') }) + '\n');
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        this.stats.failed++;
        resolve(null);
      }
    });
  }
}

let shared = null;
function getSharedImgCore() {
  if (!shared) shared = new NativeImgCore();
  return shared;
}
function resetSharedImgCoreForTest() {
  if (shared) shared.dispose();
  shared = null;
}

module.exports = { NativeImgCore, getSharedImgCore, resetSharedImgCoreForTest, resolveExePath };
