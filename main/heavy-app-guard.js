'use strict';
/**
 * 游戏 / 大型软件重负载自动「自身减负」巡检器（非实时监测，极低频低开销）
 * 策略：
 *  - 每 25 秒巡检一次（setInterval 25s，unref）。平时只用 os.cpus() 计算整机 CPU 增量差值，不启动任何外部进程。
 *  - 连续 2 次整机 CPU >= 65%（或空闲内存 < 12%）才触发一次 PowerShell Get-Process 快照（间隔 1.2s 采样增量，超时 5s 自动 kill）
 *    找出非 Fairy Music / 非系统关键进程之外占用最高的外部程序（如游戏、大型软件）。
 *  - 连续 2 次确认外部负载高 → 触发 active=true（Fairy Music 自身降低装饰动画/频谱帧率/后台预取）。
 *  - 退出采用迟滞防抖动：连续 3 次（间隔 25 秒，即约 75 秒稳定）整机 CPU < 42% 且无高占用外部进程才恢复。
 *  - 绝不改变音频解码/音质设置，只让渲染层降低 Fairy 自身的视觉与后台计算负担。
 */
const os = require('node:os');
const { execFile } = require('node:child_process');
const { EventEmitter } = require('node:events');

function cpuTimesSum() {
  let idle = 0;
  let total = 0;
  for (const c of os.cpus() || []) {
    const t = c.times || {};
    idle += t.idle || 0;
    total += (t.user || 0) + (t.nice || 0) + (t.sys || 0) + (t.idle || 0) + (t.irq || 0);
  }
  return { idle, total };
}

function cpuUsagePct(prev, cur) {
  const dTotal = cur.total - prev.total;
  const dIdle = cur.idle - prev.idle;
  if (dTotal <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((1 - dIdle / dTotal) * 1000) / 10));
}

const SELF_NAMES = new Set(['fairymusic', 'fairy music', 'fairy music.exe', 'electron', 'node', 'fairyaudio']);
const SYS_NAMES = new Set(['idle', 'system', 'system interrupts', 'registry', 'memory compression', 'smss', 'csrss', 'wininit', 'services', 'lsass', 'svchost', 'dwm', 'explorer', 'sihost', 'taskhostw', 'conhost', 'powershell', 'cmd', 'audiodg']);

class HeavyAppGuard extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.enabled = opts.enabled !== false;
    this.intervalMs = opts.intervalMs || 25000;
    this.active = false;
    this.highStreak = 0;
    this.calmStreak = 0;
    this.topProc = '';
    this.lastSysCpu = 0;
    this.lastCheckAt = 0;
    this.timer = null;
    this.probing = false;
    this.prevCpu = cpuTimesSum();
    this.selfPids = new Set(opts.selfPids || [process.pid]);
  }

  snapshot() {
    return {
      enabled: this.enabled,
      active: this.active,
      topProc: this.topProc,
      sysCpu: this.lastSysCpu,
      checkedAt: this.lastCheckAt,
      modeLabel: this.active ? '省电减负中（已降低 Fairy 自身占用）' : '正常模式',
    };
  }

  setEnabled(on) {
    this.enabled = !!on;
    if (!this.enabled && this.active) this._setActive(false, '');
    this.emit('change', this.snapshot());
    return this.snapshot();
  }

  start() {
    if (this.timer) return;
    this.prevCpu = cpuTimesSum();
    this.timer = setInterval(() => { this.tick().catch(() => {}); }, this.intervalMs);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  _setActive(on, procName) {
    if (this.active === on) { if (procName) this.topProc = procName; return; }
    this.active = on;
    this.topProc = procName || (on ? this.topProc : '');
    this.emit('change', this.snapshot());
  }

  /** 低频入口：先查整机 CPU；不高负载时零外部进程调用 */
  async tick() {
    this.lastCheckAt = Date.now();
    if (!this.enabled) return;
    if (this.probing) return;
    const cur = cpuTimesSum();
    const sysPct = cpuUsagePct(this.prevCpu, cur);
    this.prevCpu = cur;
    this.lastSysCpu = sysPct;
    const freeMemRatio = os.freemem() / Math.max(1, os.totalmem());

    const systemBusy = sysPct >= 65 || freeMemRatio < 0.12;
    if (!systemBusy) {
      this.highStreak = 0;
      if (this.active) {
        this.calmStreak++;
        if (this.calmStreak >= 3 || sysPct < 25) this._setActive(false, '');
      } else {
        this.calmStreak = 0;
      }
      return;
    }

    // 系统繁忙才拉一次外部进程快照确认「高占用的是外部游戏/大型软件」
    this.calmStreak = 0;
    this.probing = true;
    try {
      const ext = await this.probeExternalTop();
      if (ext && (ext.cpuPct >= 25 || ext.workingSetMB >= 1800)) {
        this.highStreak++;
        this.calmStreak = 0;
        if (this.highStreak >= 2) this._setActive(true, ext.name);
      } else {
        this.highStreak = Math.max(0, this.highStreak - 1);
        if (this.active) this._setActive(false, '');
      }
    } finally {
      this.probing = false;
    }
  }

  /** 单次 PowerShell 调用内间隔 1.2s 两次采样 CPU 差值，计算真实瞬时占用最高的外部进程 */
  probeExternalTop() {
    return new Promise((resolve) => {
      if (process.platform !== 'win32') return resolve(null);
      const excludeSelf = [...SELF_NAMES, 'idle', 'system', 'svchost', 'dwm', 'explorer', 'powershell'];
      const names = excludeSelf.map((n) => `'${n.replace(/'/g, '')}'`).join(',');
      const script = `$ErrorActionPreference='SilentlyContinue'; $names=@(${names}); $cores=[Environment]::ProcessorCount; $p1=Get-Process | Where-Object { $_.ProcessName -and ($names -notcontains $_.ProcessName.ToLower()) }; $c1=@{}; foreach($p in $p1){$c1[$p.Id]=$p.CPU}; Start-Sleep -Milliseconds 1200; $r=@(); foreach($p in Get-Process){ if($names -contains $p.ProcessName.ToLower()){continue}; if($c1.ContainsKey($p.Id) -and $null -ne $p.CPU -and $null -ne $c1[$p.Id]){ $du=[double]$p.CPU-[double]$c1[$p.Id]; $pct=[math]::Round($du/1.2/$cores*100,1); if($pct -ge 15){ $r += [pscustomobject]@{ name=$p.ProcessName; cpuPct=$pct; workingSetMB=[math]::Round($p.WorkingSet64/1MB,0) } } } }; $r | Sort-Object cpuPct -Descending | Select-Object -First 1 | ConvertTo-Json -Compress`;
      let done = false;
      const child = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 6000, encoding: 'utf8' }, (err, stdout) => {
        if (done) return;
        done = true;
        if (err || !stdout) return resolve(null);
        try {
          const parsed = JSON.parse(stdout.trim());
          if (!parsed || Array.isArray(parsed)) return resolve(null);
          resolve({ name: String(parsed.name || ''), cpuPct: Number(parsed.cpuPct) || 0, workingSetMB: Number(parsed.workingSetMB) || 0 });
        } catch { resolve(null); }
      });
      const hardKill = setTimeout(() => {
        if (!done) { done = true; try { child.kill(); } catch { /* ignore */ } resolve(null); }
      }, 7000);
      if (typeof hardKill.unref === 'function') hardKill.unref();
      child.on('close', () => clearTimeout(hardKill));
    });
  }
}

module.exports = { HeavyAppGuard, cpuUsagePct };
