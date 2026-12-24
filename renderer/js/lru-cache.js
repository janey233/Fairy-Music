/* 有界 LRU 缓存（支持字节预算与条数上限，主进程与渲染进程共用，UMD） */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FairyLRU = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function defaultSizeOf(v) {
    if (!v) return 0;
    if (v.buf && typeof v.buf.length === 'number') return v.buf.length;
    if (typeof v.byteLength === 'number') return v.byteLength;
    if (typeof v.length === 'number' && typeof v !== 'string') return v.length;
    return 0;
  }

  function createByteLru(opts = {}) {
    const maxEntries = Math.max(1, Math.floor(Number(opts.maxEntries) || 256));
    const maxBytes = Number.isFinite(Number(opts.maxBytes)) && Number(opts.maxBytes) > 0
      ? Math.floor(Number(opts.maxBytes))
      : Infinity;
    const sizeOf = typeof opts.sizeOf === 'function' ? opts.sizeOf : defaultSizeOf;
    const map = new Map();
    let bytes = 0;

    function touch(key, entry) {
      map.delete(key);
      map.set(key, entry);
    }

    function evictIfNeeded() {
      while (map.size > maxEntries || (bytes > maxBytes && map.size > 1)) {
        const oldestKey = map.keys().next().value;
        const oldest = map.get(oldestKey);
        map.delete(oldestKey);
        bytes -= oldest.bytes || 0;
      }
      // 仅剩一项且自身超预算时不常驻超限项
      if (bytes > maxBytes && map.size === 1) {
        const onlyKey = map.keys().next().value;
        const only = map.get(onlyKey);
        if (only && (only.bytes || 0) > maxBytes) {
          map.delete(onlyKey);
          bytes = 0;
        }
      }
    }

    return {
      get(key) {
        const hit = map.get(key);
        if (!hit) return undefined;
        touch(key, hit);
        return hit.value;
      },
      peek(key) {
        const hit = map.get(key);
        return hit ? hit.value : undefined;
      },
      has(key) {
        return map.has(key);
      },
      set(key, value) {
        const old = map.get(key);
        if (old) {
          map.delete(key);
          bytes -= old.bytes || 0;
        }
        const b = Math.max(0, Number(sizeOf(value)) || 0);
        if (b > maxBytes) return false; // 单项超过总预算：直接不缓存
        map.set(key, { value, bytes: b });
        bytes += b;
        evictIfNeeded();
        return map.has(key);
      },
      delete(key) {
        const old = map.get(key);
        if (!old) return false;
        map.delete(key);
        bytes -= old.bytes || 0;
        return true;
      },
      clear() {
        map.clear();
        bytes = 0;
      },
      trim(newMaxBytes, newMaxEntries) {
        const limitB = Number.isFinite(newMaxBytes) && newMaxBytes >= 0 ? newMaxBytes : maxBytes;
        const limitN = Number.isFinite(newMaxEntries) && newMaxEntries > 0 ? newMaxEntries : maxEntries;
        while (map.size > limitN || bytes > limitB) {
          const oldestKey = map.keys().next().value;
          const oldest = map.get(oldestKey);
          map.delete(oldestKey);
          bytes -= oldest.bytes || 0;
          if (!map.size) break;
        }
      },
      keys() {
        return Array.from(map.keys());
      },
      get size() {
        return map.size;
      },
      get bytes() {
        return bytes;
      },
    };
  }

  return { createByteLru };
});
