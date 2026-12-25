import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createStore } from '../../shared/store.js';
import { appStore, setSharedSlice } from '../../shared/app-store.js';
import {
  platform,
  createPlatformAdapter,
  createAndroidNativeBridge,
  invokePathApi,
  ANDROID_NATIVE_METHODS,
} from '../../shared/platform.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('Store：浅合并更新、Object.is 不变不通知、selector 切片订阅、取消订阅', () => {
  const store = createStore({ a: 1, b: 'x', obj: { k: 1 } });
  const allCalls = [];
  const selCalls = [];
  const unsubAll = store.subscribe((s, prev) => allCalls.push([s, prev]));
  const unsubSel = store.subscribe((s) => s.a, (next, prev) => selCalls.push([next, prev]));

  assert.equal(store.setState({ a: 1 }), false, '值未变化不应触发更新');
  assert.equal(store.setState(null), false);
  assert.equal(store.setState({}), false);
  assert.equal(allCalls.length, 0);
  assert.equal(selCalls.length, 0);

  assert.equal(store.setState({ a: 2 }), true);
  assert.equal(allCalls.length, 1);
  assert.equal(selCalls.length, 1);
  assert.deepEqual(selCalls[0], [2, 1]);
  assert.equal(allCalls[0][0].b, 'x');

  // 修改 b，selector(s => s.a) 未变化，不应触发 selector 订阅者
  store.setState({ b: 'y' });
  assert.equal(allCalls.length, 2);
  assert.equal(selCalls.length, 1);

  // 函数式 updater 合并补丁
  store.setState((prev) => ({ a: prev.a + 10 }));
  assert.equal(store.getState().a, 12);

  unsubAll();
  unsubSel();
  assert.equal(store.listenerCount(), 0);
  store.setState({ a: 99 });
  assert.equal(store.getState().a, 99);
});

test('Store：batch 合并多次更新只通知一次，订阅者抛错不影响其他订阅者', () => {
  const store = createStore({ n: 0 });
  const origErr = console.error;
  console.error = () => {};
  try {
    let count = 0;
    store.subscribe(() => { throw new Error('subscriber boom'); });
    store.subscribe(() => { count++; });
    const result = store.batch(() => {
      store.setState({ n: 1 });
      store.setState({ n: 2 });
      store.setState({ n: 3 });
      return 'batch-ret';
    });
    assert.equal(result, 'batch-ret');
    assert.equal(count, 1, 'batch 内多次 setState 必须合并为一次通知');
    assert.equal(store.getState().n, 3);

    // 嵌套 batch
    store.batch(() => {
      store.batch(() => { store.setState({ n: 4 }); });
      assert.equal(count, 1, '内层 batch 结束不应提前通知');
      store.setState({ n: 5 });
    });
    assert.equal(count, 2);
    assert.equal(store.getState().n, 5);
  } finally {
    console.error = origErr;
  }
});

test('appStore 单例与 setSharedSlice：幂等不触发新引用，差异更新触发订阅', () => {
  const before = appStore.getState().queue;
  assert.equal(setSharedSlice('queue', { length: before.length, index: before.index, shuffle: before.shuffle, repeat: before.repeat }), false);
  assert.equal(appStore.getState().queue, before, '全等补丁不得替换切片引用');

  let calls = 0;
  const unsub = appStore.subscribe((s) => s.queue, () => { calls++; });
  assert.equal(setSharedSlice('queue', { length: before.length + 1 }), true);
  assert.equal(calls, 1);
  assert.equal(appStore.getState().queue.length, before.length + 1);
  assert.equal(appStore.getState().queue.index, before.index, '未改字段保持原值');
  unsub();
});

test('platform.js：桌面分支桥获取、callApi 嵌套路径与 this 绑定、能力开关', () => {
  const dbOwner = {
    seenThis: null,
    favToggle(song) { this.seenThis = dbOwner; return { ok: true, fav: song.id }; },
  };
  const desktopWin = {
    sona: {
      db: dbOwner,
      local: { list: () => Promise.resolve({ ok: true }) },
      openExternal: (url) => Promise.resolve({ opened: url }),
    },
  };
  const p = createPlatformAdapter({ win: desktopWin });
  assert.equal(p.kind, 'desktop');
  assert.equal(p.isDesktop, true);
  assert.equal(p.isAndroid, false);
  assert.equal(p.hasNativeBridge(), false);
  assert.equal(p.getDesktopBridge(), desktopWin.sona);
  assert.equal(p.getDesktopBridge() === p.getBridge(), true);
  assert.equal(p.hasDesktopNamespace('local'), true);
  assert.equal(p.hasDesktopNamespace('notExist'), false);
  assert.equal(p.hasCapability('exclusiveAudio'), true);
  assert.equal(p.hasCapability('desktopLyric'), true);
  assert.equal(p.hasCapability('nativeLocalScan'), false);

  const song = { id: '123' };
  const r = p.callApi('db.favToggle', song);
  assert.deepEqual(r, { ok: true, fav: '123' });
  assert.equal(dbOwner.seenThis, dbOwner, 'callApi 必须保留嵌套方法的 this 指向');
  assert.equal(p.callApi('db.missingFn', 1), undefined);
  assert.equal(invokePathApi(desktopWin.sona, 'nonexistent.deep.fn'), undefined);

  // window.fairy 别名回退
  const fairyWin = { fairy: desktopWin.sona };
  const pFairy = createPlatformAdapter({ win: fairyWin });
  assert.equal(pFairy.kind, 'desktop');
  assert.equal(pFairy.getDesktopBridge(), desktopWin.sona);
});

test('platform.js：安卓 nativeBridge 异步回调、同步方法、错误与超时语义与原 NF 完全一致', async (t) => {
  const calls = [];
  const mockWin = {
    FairyNative: {
      sync: (method, json) => JSON.stringify({ method, args: JSON.parse(json) }),
      call: (method, json, cbId) => { calls.push({ method, json, args: JSON.parse(json), cbId }); },
    },
  };
  const p = createPlatformAdapter({ win: mockWin });
  assert.equal(p.kind, 'android');
  assert.equal(p.isAndroid, true);
  assert.equal(p.isDesktop, false);
  assert.equal(p.hasNativeBridge(), true);
  assert.equal(p.canCallNative(), true);
  assert.equal(p.getDesktopBridge(), null);

  p.nativeBridge.init();
  assert.equal(typeof mockWin.__nfResolve, 'function');

  // 1) 正常 resolve JSON
  const p1 = p.nativeBridge.call('player', { action: 'pause' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'player');
  assert.deepEqual(calls[0].args, { action: 'pause' });
  assert.equal(p.nativeBridge.pending.size, 1);
  mockWin.__nfResolve(calls[0].cbId, true, JSON.stringify({ state: 'paused' }));
  assert.deepEqual(await p1, { state: 'paused' });
  assert.equal(p.nativeBridge.pending.size, 0);

  // 2) 空 payload resolve null、非 JSON payload 原样返回
  const p2 = p.nativeBridge.call('vibrate', { ms: 8 });
  mockWin.__nfResolve(calls[1].cbId, true, '');
  assert.equal(await p2, null);

  // 3) ok=false 字符串错误消息
  const p3 = p.nativeCall('scanLocal', {}, 1000).catch((e) => e.message);
  mockWin.__nfResolve(calls[2].cbId, false, JSON.stringify('扫描失败'));
  assert.equal(await p3, '扫描失败');

  // 4) ok=false 非 JSON 字符串 -> new Error(payload)
  const p4 = p.nativeCall('http', { url: 'https://example.com' }).catch((e) => e.message);
  mockWin.__nfResolve(calls[3].cbId, false, 'Network Error Raw');
  assert.equal(await p4, 'Network Error Raw');

  // 5) sync 解析与异常吞掉返回 null
  assert.deepEqual(p.nativeSync('systemPalette'), { method: 'systemPalette', args: {} });
  const savedSync = mockWin.FairyNative.sync;
  mockWin.FairyNative.sync = () => { throw new Error('sync exploded'); };
  assert.equal(p.nativeBridge.sync('x'), null);
  mockWin.FairyNative.sync = savedSync;

  // 6) 超时定时器清理 pending（使用独立 window 对象，避免覆盖 __nfResolve 影响主 mockWin）
  const timeoutWin = { FairyNative: { call() {}, sync() { return '{}'; } } };
  const pTimeout = createPlatformAdapter({ win: timeoutWin }).nativeBridge;
  pTimeout.init();
  const rejectMsg = [];
  const timeoutPromise = pTimeout.call('fastTimeout', {}, 20).catch((e) => { rejectMsg.push(e.message); return e.message; });
  await timeoutPromise;
  assert.deepEqual(rejectMsg, ['请求超时']);
  assert.equal(pTimeout.pending.size, 0, '超时后必须从 pending 移除');

  // 7) platform 统一原生方法映射真实 Java method 与参数结构
  const openRes = p.openExternal('https://music.163.com/song?id=1');
  mockWin.__nfResolve(calls[calls.length - 1].cbId, true, JSON.stringify({ ok: true }));
  assert.deepEqual(await openRes, { ok: true });
  assert.equal(calls[calls.length - 1].method, 'openUrl');
  assert.deepEqual(JSON.parse(calls[calls.length - 1].json), { url: 'https://music.163.com/song?id=1' });

  const shareRes = p.shareText('标题', '内容');
  assert.equal(calls[calls.length - 1].method, 'shareText');
  assert.deepEqual(JSON.parse(calls[calls.length - 1].json), { title: '标题', text: '内容' });
  mockWin.__nfResolve(calls[calls.length - 1].cbId, true, JSON.stringify({ ok: true }));
  await shareRes;

  const httpRes = p.httpRequest({ url: 'https://api.example.com', method: 'GET' });
  assert.equal(calls[calls.length - 1].method, 'http');
  mockWin.__nfResolve(calls[calls.length - 1].cbId, true, JSON.stringify({ body: 'ok' }));
  assert.deepEqual(await httpRes, { body: 'ok' });
});

test('platform.js：非桥环境与无 window 环境安全降级，不抛同步异常', async () => {
  const bareWin = {};
  const pBare = createPlatformAdapter({ win: bareWin });
  assert.equal(pBare.kind, 'unknown');
  assert.equal(pBare.hasNativeBridge(), false);
  assert.equal(pBare.canCallNative(), false);
  assert.equal(pBare.nativeSync('anything'), null);
  assert.equal(pBare.nativeBridge.pending.size, 0);
  await assert.rejects(pBare.nativeCall('x', {}), /当前环境不支持原生能力/);
  await assert.rejects(pBare.httpRequest({ url: 'x' }), /当前平台不支持原生 http 桥/);
  await assert.rejects(pBare.openExternal('https://x'), /当前环境不支持打开外部链接/);

  // 模块默认导出单例在 Node（无 window）下存在且可用
  assert.ok(platform);
  assert.equal(platform.kind, 'unknown');
  assert.equal(platform.isDesktop, false);
  assert.equal(platform.isAndroid, false);
  assert.equal(typeof platform.nativeBridge.call, 'function');

  // createAndroidNativeBridge 单独工厂测试（FairyNative.call 同步抛异常时清理 timer 与 pending）
  const errWin = {
    FairyNative: {
      call() { throw new Error('bridge sync throw'); },
      sync() { throw new Error('sync throw'); },
    },
  };
  const b = createAndroidNativeBridge(errWin);
  assert.equal(b.sync('bad'), null);
  await assert.rejects(b.call('x', {}), /bridge sync throw/);
  assert.equal(b.pending.size, 0);
});

test('platform.js：ANDROID_NATIVE_METHODS 与 MainActivity.java 分发 case 完全一致（不臆造原生接口）', () => {
  const javaSrc = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/fairy/music/MainActivity.java'), 'utf8');
  const javaMethods = new Set();
  for (const m of javaSrc.matchAll(/case\s+"([A-Za-z0-9_.:-]+)"\s*:/g)) javaMethods.add(m[1]);
  assert.equal(ANDROID_NATIVE_METHODS.length, 20);
  for (const m of ANDROID_NATIVE_METHODS) {
    assert.ok(javaMethods.has(m), `原生方法 "${m}" 必须在 MainActivity.java 的 case 分发中存在`);
  }
  assert.ok(javaSrc.includes('@JavascriptInterface'), 'MainActivity 必须保留 @JavascriptInterface');
});

test('v6.6.1 无缝切歌：normalizeSettings 归一化 crossfadeSec（默认 4，仅允许 0/2/4/6/8/12）', async () => {
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  const { normalizeSettings, DEFAULTS } = require('../../main/store.js');
  assert.equal(DEFAULTS.settings.crossfadeSec, 4);
  assert.equal(normalizeSettings({}, DEFAULTS.settings).crossfadeSec, 4);
  for (const v of [0, 2, 4, 6, 8, 12]) assert.equal(normalizeSettings({ crossfadeSec: v }, DEFAULTS.settings).crossfadeSec, v);
  for (const bad of [-1, 1, 99, 'abc', null, undefined]) assert.equal(normalizeSettings({ crossfadeSec: bad }, DEFAULTS.settings).crossfadeSec, 4);
});

test('v6.6.1 无缝切歌：播放引擎提供双 deck 接入与等功率交叉淡化接口', () => {
  const engine = fs.readFileSync(path.join(ROOT, 'renderer/js/engine.js'), 'utf8');
  assert.ok(engine.includes('ensureDeck(el, live = false)'), 'Engine 必须提供 ensureDeck');
  assert.ok(engine.includes('crossfade(fromEl, toEl, dur)'), 'Engine 必须提供 crossfade');
  assert.ok(engine.includes('setDeckGain(el, v)'), 'Engine 必须提供 setDeckGain');
  assert.ok(engine.includes('Math.sin(p * Math.PI / 2)') && engine.includes('Math.cos(p * Math.PI / 2)'), '交叉淡化必须使用等功率 sin/cos 曲线');
  const app = fs.readFileSync(path.join(ROOT, 'src/desktop/app.js'), 'utf8');
  assert.ok(app.includes('function driveCrossfade') && app.includes('function finalizeCrossfade') && app.includes('function cancelCrossfade'));
  assert.ok(app.includes('setCrossfadeSec') && app.includes('#setCrossfade'), '设置页必须有无缝切歌分段控件与处理函数');
  const html = fs.readFileSync(path.join(ROOT, 'src/desktop/index.html'), 'utf8');
  assert.ok(html.includes('id="setCrossfade"') && html.includes('data-crossfade="12"'));
});
