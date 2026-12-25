'use strict';

/**
 * v5.61：智能资源调度器
 *  - 周期采样 Electron 主进程 / 渲染进程 / GPU / Utility 进程的 CPU 与工作集内存
 *  - 用 EWMA 平滑瞬时尖峰 + 降级连续确认，避免调度抖动
 *  - CPU 侧：按等级收紧并发任务配额（元数据解析、封面歌词匹配、网络取封面）与线程池预算
 *  - 内存侧：偏高时通知渲染层释放缓存并触发 GC，持续承压时隔制冷热资源回收工作集
 *  - 不阻塞播放与界面交互；只减后台工作量，不减少音频质量
 */

const os = require('node:os');
const { EventEmitter } = require('node:events');

const LEVEL_NAMES = ['从容', '均衡', '承压', '紧张'];

class ResourceGovernor extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.getMetrics = typeof opts.getMetrics === 'function' ? opts.getMetrics : () => [];
    this.cores = Math.max(1, Number(opts.cores) || (os.availableParallelism ? os.availableParallelism() : os.cpus().length) || 4);
    this.enabled = opts.enabled !== false;
    this.boot = opts.boot || {};
    this.inBackground = false;
    this.timer = null;
    this.sampleMs = 4000;
    this.cpu = 0;
    this.memMB = 0;
    this.workingSetMB = 0;
    this.rendererMB = 0;
    this.cpuLevel = 0;
    this.memLevel = 0;
    this.level = 0;
    this._calmStreak = 0;
    this._primed = false;
    this.lastPressureAt = 0;
    this.lastTrimAt = 0;
    this._rendererHighStreak = 0;
    this._lastSoftPressureAt = 0;
    this.actions = 0;
    this.lastActionAt = 0;
    this.lastStatusAt = 0;

    // 阈值随整机内存大小微调：8GB 及以下机器更早进入节流；16GB 以上保持宽松
    let totalGB = 16;
    try { totalGB = (os.totalmem() || 0) / 1073741824; } catch { /* ignore */ }
    const scale = totalGB <= 8.5 ? 0.84 : totalGB <= 12.5 ? 0.92 : 1;
    this.scale = scale;
    // v6.7.1：内存口径由「工作集」改为「私有内存（Private Bytes / commit）」——工作集可以被系统随时换出，
    // 私有内存才真实反映应用占用的提交内存，也是任务管理器/系统 OOM 关注的核心指标。
    // 私有内存正常区间：冷启动约 520–560MB、多轮搜索/歌单约 650–700MB，阈值需高于正常态避免常规使用被降级
    this.memWarn = Math.round(780 * scale);
    this.memHigh = Math.round(900 * scale);
    this.memCritical = Math.round(1100 * scale);
    // 渲染进程私有内存「中度释放」档：持续 >460MB（正常 150–350MB）才温和清缓存；回差 <400MB 重新武装
    this.rendererWarn = Math.round(460 * scale);
    this.rendererCalm = Math.round(400 * scale);

    this.limits = this._calcLimits(0);
  }

  _defaultLimits() {
    const c = this.cores;
    return {
      // 元数据解析本身是短时 CPU 密集操作，基础并发封顶 2；偏忙时降到 1
      metadata: Math.min(2, Math.max(1, Math.floor(c / 2))),
      match: Math.min(3, Math.max(2, Math.floor(c / 2))),
      network: Math.min(4, Math.max(2, Math.floor(c / 2))),
      prefetch: true,
    };
  }

  _calcLimits(level) {
    if (!this.enabled) return this._defaultLimits();
    let metadata = 1;
    let match = 1;
    let network = 1;
    let prefetch = false;
    if (level <= 0) {
      const base = this._defaultLimits();
      metadata = base.metadata;
      match = base.match;
      network = base.network;
      prefetch = true;
    } else if (level === 1) {
      const c = this.cores;
      metadata = Math.min(2, Math.max(1, Math.floor(c / 2)));
      match = Math.min(2, Math.max(1, Math.floor(c / 2)));
      network = Math.min(2, Math.max(1, Math.floor(c / 2)));
      prefetch = true;
    } else if (level === 2) {
      metadata = 1;
      match = 1;
      network = 1;
      prefetch = false;
    } else {
      metadata = 1;
      match = 0;
      network = 1;
      prefetch = false;
    }
    if (this.inBackground) {
      // 退到后台后只保留最低进度的元数据扫描，匹配与预取全部让路
      metadata = Math.min(metadata, 1);
      match = Math.min(match, 1);
      network = Math.min(network, 1);
      prefetch = false;
    }
    return { metadata, match, network, prefetch };
  }

  setBackground(bg) {
    const next = !!bg;
    if (this.inBackground === next) return this.getStatus();
    this.inBackground = next;
    this.limits = this._calcLimits(this.level);
    this._emitState(true);
    return this.getStatus();
  }

  setEnabled(on) {
    const next = on !== false;
    if (this.enabled === next) return this.getStatus();
    this.enabled = next;
    this.level = 0;
    this.cpuLevel = 0;
    this.memLevel = 0;
    this._calmStreak = 0;
    this.limits = this._calcLimits(0);
    if (next) this.start();
    else this.stop();
    this._emitState(true);
    return this.getStatus();
  }

  start() {
    if (this.timer || !this.enabled) return;
    clearTimeout(this._firstTimer);
    this._firstTimer = setTimeout(() => {
      this._firstTimer = 0;
      if (this.enabled) this._sample();
    }, 1400);
    if (this._firstTimer.unref) this._firstTimer.unref();
    this.timer = setInterval(() => { if (this.enabled) this._sample(); }, this.sampleMs);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    clearTimeout(this._firstTimer);
    this._firstTimer = 0;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  limit(kind) {
    const v = this.limits[kind];
    return Number.isFinite(v) ? v : this._defaultLimits()[kind] || 1;
  }

  allowPrefetch() {
    return !this.enabled || this.limits.prefetch === true;
  }

  getStatus() {
    return {
      enabled: this.enabled,
      level: this.level,
      levelName: LEVEL_NAMES[this.level] || LEVEL_NAMES[0],
      cpu: Math.round(this.cpu * 10) / 10,
      memoryMB: Math.round(this.memMB),
      workingSetMB: Math.round(this.workingSetMB),
      rendererMB: Math.round(this.rendererMB),
      cpuLevel: this.cpuLevel,
      memLevel: this.memLevel,
      cores: this.cores,
      background: this.inBackground,
      limits: { ...this.limits },
      threads: { v8: this.boot.v8Pool || 0, uv: this.boot.uvPool || 0, raster: this.boot.raster || 0 },
      actions: this.actions,
      lastActionAt: this.lastActionAt,
      thresholds: { memWarn: this.memWarn, memHigh: this.memHigh, memCritical: this.memCritical, rendererWarn: this.rendererWarn, rendererCalm: this.rendererCalm },
      updatedAt: Date.now(),
    };
  }

  _emitState(force) {
    const now = Date.now();
    this.lastStatusAt = now;
    // 后台时只在等级 / 配额变化时通知，避免唤醒隐藏窗口
    if (!force && this.inBackground && this._lastBgKey === this._stateKey()) return;
    this._lastBgKey = this._stateKey();
    this.emit('state', this.getStatus());
  }

  _stateKey() {
    return [this.enabled, this.level, this.inBackground, this.limits.metadata, this.limits.match, this.limits.network, this.limits.prefetch ? 1 : 0].join('|');
  }

  _sample() {
    if (!this.enabled) return;
    let list = [];
    try { list = this.getMetrics() || []; } catch { list = []; }
    let privKB = 0;
    let wsKB = 0;
    let rendererPrivKB = 0;
    let cpuSum = 0;
    let count = 0;
    for (const m of list) {
      if (!m) continue;
      count++;
      const mm = m.memory || {};
      const priv = Number(mm.privateBytes || mm.workingSetSize || 0) || 0;
      const ws = Number(mm.workingSetSize || 0) || 0;
      privKB += priv;
      wsKB += ws;
      const isRenderer = m.type === 'Tab' || m.type === 'renderer' || /renderer/i.test(String(m.name || ''));
      if (isRenderer && priv > rendererPrivKB) rendererPrivKB = priv;
      const c = m.cpu || {};
      cpuSum += Number(c.percentCPUUsage || 0) || 0;
    }
    if (!count) {
      try { privKB = wsKB = (process.memoryUsage().rss || 0) / 1024; } catch { privKB = wsKB = 0; }
      try {
        const u = process.getCPUUsage ? process.getCPUUsage() : null;
        cpuSum = Number((u && u.percentCPUUsage) || 0) || 0;
      } catch { cpuSum = 0; }
    }
    const memRaw = Math.max(0, privKB / 1024);
    const wsRaw = Math.max(0, wsKB / 1024);
    const rendererRaw = Math.max(0, rendererPrivKB / 1024);
    const cpuRaw = Math.max(0, Math.min(100, cpuSum));
    if (!this._primed) {
      this._primed = true;
      this.memMB = memRaw;
      this.workingSetMB = wsRaw;
      this.rendererMB = rendererRaw;
      this.cpu = cpuRaw;
    } else {
      this.cpu = this.cpu * 0.45 + cpuRaw * 0.55;
      this.memMB = this.memMB * 0.5 + memRaw * 0.5;
      this.workingSetMB = this.workingSetMB * 0.5 + wsRaw * 0.5;
      this.rendererMB = this.rendererMB * 0.5 + rendererRaw * 0.5;
    }
    const mem = this.memMB;
    const cpu = this.cpu;
    const cpuLevel = cpu >= 48 ? 3 : cpu >= 24 ? 2 : cpu >= 9 ? 1 : 0;
    let memLevel = mem >= this.memCritical ? 3 : mem >= this.memHigh ? 2 : mem >= this.memWarn ? 1 : 0;
    try {
      const usedRatio = 1 - (os.freemem() / Math.max(1, os.totalmem()));
      if (usedRatio >= 0.93) memLevel = 3;
      else if (usedRatio >= 0.86) memLevel = Math.max(memLevel, 2);
      else if (usedRatio >= 0.8) memLevel = Math.max(memLevel, 1);
    } catch { /* ignore */ }
    this.cpuLevel = cpuLevel;
    this.memLevel = memLevel;
    let raw = Math.max(cpuLevel, memLevel);
    if (this.inBackground) raw = Math.max(raw, 1);

    const prevLevel = this.level;
    if (raw > this.level) {
      this.level = raw;
      this._calmStreak = 0;
    } else if (raw < this.level) {
      this._calmStreak++;
      if (this._calmStreak >= 3) {
        this.level = raw;
        this._calmStreak = 0;
      }
    } else {
      this._calmStreak = 0;
    }
    const prevLimits = this.limits;
    this.limits = this._calcLimits(this.level);
    const limitsChanged = prevLimits.metadata !== this.limits.metadata || prevLimits.match !== this.limits.match ||
      prevLimits.network !== this.limits.network || prevLimits.prefetch !== this.limits.prefetch;
    const escalated = this.level !== prevLevel;
    const changed = escalated || limitsChanged;
    this._emitState(changed);

    // v6.7.1：渲染进程私有内存持续偏高时，即使整树尚未到承压档也触发一次温和的真实释放
    if (this.rendererMB >= this.rendererWarn) this._rendererHighStreak++;
    else if (this.rendererMB < this.rendererCalm) this._rendererHighStreak = 0;
    const rendererPressure = this._rendererHighStreak >= 2;
    const now = Date.now();
    if (this.level >= 2) {
      if (escalated || now - this.lastPressureAt >= 25000) {
        this.lastPressureAt = now;
        const trim = this.memLevel >= 2 && now - this.lastTrimAt >= 60000;
        if (trim) {
          this.lastTrimAt = now;
          this.actions++;
          this.lastActionAt = now;
        }
        this._lastSoftPressureAt = now;
        this.emit('pressure', {
          ...this.getStatus(),
          trim,
          soft: false,
          reason: escalated ? 'escalate' : 'sustained',
        });
      }
    } else if (rendererPressure && now - this._lastSoftPressureAt >= 40000) {
      // 回差：渲染器私有内存回落到 rendererCalm 以下才重新武装；温和档不触发 gc、不清网络缓存
      this._lastSoftPressureAt = now;
      this._rendererHighStreak = 0;
      this.actions++;
      this.lastActionAt = now;
      this.emit('pressure', {
        ...this.getStatus(),
        trim: false,
        soft: true,
        reason: 'renderer',
      });
    }
  }
}

module.exports = { ResourceGovernor, LEVEL_NAMES };