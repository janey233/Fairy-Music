/**
 * 统一平台适配层（desktop ↔ Android WebView）
 *
 * 约定：
 *  - 业务代码只 import { platform } 或调用 createPlatformAdapter(...) 实例，不再直接读取
 *    window.sona / window.fairy / window.FairyNative / window.__nfResolve；
 *  - 桌面端底层桥：preload 通过 contextBridge 暴露的 window.sona（兼容 window.fairy 别名）；
 *  - 安卓端底层桥：window.FairyNative.sync(method, json) 与 window.FairyNative.call(method, json, cbId)，
 *    原生异步回调通过 window.__nfResolve(cbId, ok, payloadJson) 派发到 pending Promise 队列；
 *  - createPlatformAdapter 工厂支持注入 mock window，便于在 Node 单元测试中同时覆盖桌面与安卓两条分支。
 */
import { setSharedSlice } from './app-store.js';

/** Android MainActivity @JavascriptInterface 实际支持的方法集合（与 Java 分发 switch 一一对应） */
export const ANDROID_NATIVE_METHODS = Object.freeze([
  'audioFx',
  'download',
  'http',
  'localCover',
  'neteaseLogin',
  'openUrl',
  'platformAuth',
  'platformLogin',
  'player',
  'requestAudioPermission',
  'requestNotifications',
  'requestPinWidget',
  'scanLocal',
  'setUi',
  'shareText',
  'toast',
  'togetherCapture',
  'turnCreds',
  'vibrate',
  'volumeSet',
]);

/**
 * 创建安卓 JSBridge 原生接口对象（方法体逐字等价迁移自原 Android NF 封装，仅 window 替换为注入的 winRef）
 */
export function createAndroidNativeBridge(winRef) {
  return {
    seq: 1,
    pending: new Map(),
    init() {
      winRef.__nfResolve = (cb, ok, payload) => {
        const p = this.pending.get(cb);
        if (!p) return;
        this.pending.delete(cb);
        if (p.timer) clearTimeout(p.timer);
        let val = payload;
        try { val = payload ? JSON.parse(payload) : null; } catch (e) { val = payload; }
        if (ok) p.resolve(val);
        else p.reject(new Error(typeof val === 'string' && val ? val : '操作失败'));
      };
    },
    call(method, args, timeoutMs) {
      if (!winRef.FairyNative) return Promise.reject(new Error('当前环境不支持原生能力'));
      return new Promise((resolve, reject) => {
        const cb = String(this.seq++);
        const timer = setTimeout(() => {
          if (this.pending.has(cb)) {
            this.pending.delete(cb);
            reject(new Error('请求超时'));
          }
        }, Number(timeoutMs) > 0 ? Number(timeoutMs) : 30000);
        this.pending.set(cb, { resolve, reject, timer });
        try {
          winRef.FairyNative.call(method, JSON.stringify(args || {}), cb);
        } catch (e) {
          clearTimeout(timer);
          this.pending.delete(cb);
          reject(e);
        }
      });
    },
    sync(method) {
      try {
        return winRef.FairyNative ? JSON.parse(winRef.FairyNative.sync(method, '{}')) : null;
      } catch (e) { return null; }
    },
  };
}

/**
 * 按路径在桌面桥对象上安全调用方法（例如 callApi('db.favToggle', song)）
 */
export function invokePathApi(bridge, methodPath, args = []) {
  if (!bridge || typeof methodPath !== 'string' || !methodPath) return undefined;
  const parts = methodPath.split('.');
  let owner = bridge;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!owner || typeof owner !== 'object') return undefined;
    owner = owner[parts[i]];
  }
  const fn = owner && owner[parts[parts.length - 1]];
  if (typeof fn !== 'function') return undefined;
  return fn.apply(owner, args);
}

/**
 * 创建平台适配器实例
 * @param {{ win?: any }} options 可注入 window（或测试替身）
 */
export function createPlatformAdapter({ win } = {}) {
  const winRef = win || (typeof globalThis !== 'undefined' ? globalThis.window : undefined);
  const hasNativeBridge = () => !!(winRef && winRef.FairyNative);
  const canCallNative = () => !!(winRef && winRef.FairyNative && typeof winRef.FairyNative.call === 'function');
  const getDesktopBridge = () => (winRef && (winRef.sona || winRef.fairy)) || null;

  const isAndroidEnv = hasNativeBridge();
  const isDesktopEnv = !isAndroidEnv && !!getDesktopBridge();
  const kind = isAndroidEnv ? 'android' : (isDesktopEnv ? 'desktop' : 'unknown');

  const nativeBridge = createAndroidNativeBridge(winRef || {});

  const adapter = {
    kind,
    isAndroid: isAndroidEnv,
    isDesktop: isDesktopEnv,
    ANDROID_NATIVE_METHODS,
    nativeBridge,
    hasNativeBridge,
    canCallNative,
    getDesktopBridge,
    getBridge: getDesktopBridge,

    /** 桌面桥是否有某命名空间（如 'local' / 'audio'） */
    hasDesktopNamespace(ns) {
      const b = getDesktopBridge();
      return !!(b && b[ns]);
    },

    /** 按路径调用桌面 preload 方法 */
    callApi(methodPath, ...args) {
      return invokePathApi(getDesktopBridge(), methodPath, args);
    },

    /** 调用原生同步方法（仅安卓桥存在时有效，返回解析后的 JSON 或 null） */
    nativeSync(method) {
      return nativeBridge.sync(method);
    },

    /** 调用原生异步方法（仅安卓桥存在时有效） */
    nativeCall(method, args, timeoutMs) {
      return nativeBridge.call(method, args, timeoutMs);
    },

    /** 原生异步 HTTP（安卓 Java 宿主代理网络请求） */
    httpRequest(opts = {}) {
      if (hasNativeBridge()) return nativeBridge.call('http', opts);
      return Promise.reject(new Error('当前平台不支持原生 http 桥'));
    },

    /** 打开外部链接 */
    openExternal(url) {
      if (hasNativeBridge()) return nativeBridge.call('openUrl', { url });
      const b = getDesktopBridge();
      if (b && typeof b.openExternal === 'function') return b.openExternal(url);
      return Promise.reject(new Error('当前环境不支持打开外部链接'));
    },

    /** 系统分享文本（安卓原生分享面板） */
    shareText(title, text) {
      if (hasNativeBridge()) return nativeBridge.call('shareText', { title, text }, 9000);
      return Promise.reject(new Error('当前平台不支持原生分享'));
    },

    /** 触感震动（安卓） */
    vibrate(ms = 8) {
      if (hasNativeBridge()) return nativeBridge.call('vibrate', { ms });
      return Promise.resolve(false);
    },

    /** 检查原生方法名是否属于 Java 宿主已支持集合 */
    supportsNativeMethod(method) {
      return ANDROID_NATIVE_METHODS.includes(String(method));
    },

    /** 统一能力查询 */
    hasCapability(name) {
      switch (name) {
        case 'exclusiveAudio':
        case 'wasapiExclusive':
        case 'desktopLyric':
        case 'trayMiniPlayer':
        case 'taskbarPreview':
        case 'windowControls':
        case 'plugins':
          return isDesktopEnv;
        case 'javaBridge':
        case 'nativeLocalScan':
        case 'nativeAudioFx':
        case 'nativePlatformAuth':
        case 'nativeShare':
          return hasNativeBridge();
        default:
          return false;
      }
    },

    /** 将平台标识写入单一 appStore 的 platform 切片（幂等） */
    syncToAppStore() {
      return setSharedSlice('platform', {
        kind: adapter.kind,
        isDesktop: adapter.isDesktop,
        isAndroid: adapter.isAndroid,
        hasNativeBridge: hasNativeBridge(),
      });
    },
  };

  return adapter;
}

/** 两端入口默认共享的平台适配器单例 */
export const platform = createPlatformAdapter();
