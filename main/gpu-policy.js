'use strict';

/**
 * GPU 硬件加速与崩溃自动降级策略（纯函数模块，便于单测）。
 *
 * 原则：
 * 1. 默认始终开启 GPU 硬件加速；超级性能模式绝不关闭 GPU（只做 .perf-mode 去毛玻璃与减动效）。
 * 2. 只有真实检测到 GPU 进程异常退出/崩溃（排除 clean-exit 正常退出）才记录降级保护。
 * 3. 降级保护只在崩溃后较短窗口内（30 分钟）的下次启动生效，避免一次偶发崩溃把用户永久锁死在软件渲染；
 *    本次启动若连续 5 分钟无 GPU 崩溃，提前清除保护标记，让后续启动恢复 GPU 硬件加速。
 */

const GPU_FALLBACK_TTL_MS = 30 * 60 * 1000;
const GPU_CLEAN_CLEAR_MS = 5 * 60 * 1000;

function normalizeFallbackRecord(rec, now = Date.now()) {
  if (!rec || typeof rec !== 'object' || rec.active !== true) return null;
  const at = Number(rec.at);
  if (!Number.isFinite(at) || at <= 0) return null;
  const age = Number(now) - at;
  if (age < 0 || age >= GPU_FALLBACK_TTL_MS) return null;
  return {
    active: true,
    at,
    reason: String(rec.reason || 'gpu-crash').slice(0, 80),
    exitCode: Number(rec.exitCode) || 0,
  };
}

function shouldUseGpuFallbackAtBoot(rawDb, now = Date.now()) {
  return !!normalizeFallbackRecord(rawDb && rawDb.gpuFallback, now);
}

/**
 * 判断 child-process-gone / gpu-process-crashed 是否为需要自动降级的 GPU 异常崩溃。
 */
function isGpuCrash(details, eventName = 'child-process-gone') {
  if (eventName === 'gpu-process-crashed') {
    if (details && details.reason === 'clean-exit') return false;
    return true;
  }
  if (!details || typeof details !== 'object') return false;
  const t = String(details.type || '').toLowerCase();
  const svc = String(details.serviceName || '').toLowerCase();
  const isGpu = t === 'gpu' || t === 'gpu process' || svc === 'gpu process';
  if (!isGpu) return false;
  if (details.reason === 'clean-exit') return false;
  const code = Number(details.exitCode);
  if (Number.isFinite(code) && code === 0 && (details.reason === 'normal' || !details.reason)) return false;
  return true;
}

function buildGpuFallbackRecord(details = {}, reason = '', now = Date.now()) {
  return {
    active: true,
    at: Number(now) || Date.now(),
    reason: String(reason || details.reason || 'gpu-crash').slice(0, 80),
    exitCode: Number(details.exitCode) || 0,
  };
}

module.exports = {
  GPU_FALLBACK_TTL_MS,
  GPU_CLEAN_CLEAR_MS,
  normalizeFallbackRecord,
  shouldUseGpuFallbackAtBoot,
  isGpuCrash,
  buildGpuFallbackRecord,
};
