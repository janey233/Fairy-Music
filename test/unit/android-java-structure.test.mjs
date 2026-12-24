import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const JAVA_DIR = path.join(ROOT, 'android/app/src/main/java/com/fairy/music');

test('安卓 Java 结构：HTTP 请求与平台登录弹窗抽离为独立类，MainActivity 保留薄委托与原生桥接口', () => {
  const mainSrc = fs.readFileSync(path.join(JAVA_DIR, 'MainActivity.java'), 'utf8');
  const httpFile = path.join(JAVA_DIR, 'NativeHttp.java');
  const loginFile = path.join(JAVA_DIR, 'PlatformLoginDialog.java');
  assert.ok(fs.existsSync(httpFile), '缺少 NativeHttp.java');
  assert.ok(fs.existsSync(loginFile), '缺少 PlatformLoginDialog.java');

  const httpSrc = fs.readFileSync(httpFile, 'utf8');
  const loginSrc = fs.readFileSync(loginFile, 'utf8');
  assert.ok(httpSrc.includes('package com.fairy.music;') && loginSrc.includes('package com.fairy.music;'));

  // MainActivity 薄委托与 JSBridge 分发契约不变
  assert.ok(mainSrc.includes('return NativeHttp.call(args, this::defaultCookieForUrl);'), 'httpCall 必须委托给 NativeHttp.call');
  assert.ok(mainSrc.includes('PlatformLoginDialog.open(this, ui, UA, a, cb,'), 'openPlatformLogin 必须委托给 PlatformLoginDialog.open');
  assert.ok(mainSrc.includes('httpCall(a)'), 'MainActivity 内部 httpCall 调用点保持兼容');
  assert.ok(mainSrc.includes('case "http":'), 'case "http" 分发保持存在');
  assert.ok(mainSrc.includes('case "platformLogin":') && mainSrc.includes('case "neteaseLogin":'), '登录分发 case 保持存在');

  // 原生桥接口与音频链路边界未动
  const jsIfCount = (mainSrc.match(/@JavascriptInterface/g) || []).length;
  assert.equal(jsIfCount, 2, 'MainActivity 必须恰好保留 sync / call 两个 @JavascriptInterface');
  assert.ok(!httpSrc.includes('AudioTrack') && !loginSrc.includes('AudioTrack'), '抽取的 HTTP/登录类不得涉及 AudioTrack 音频输出链路');

  // HTTP 行为关键参数保留
  assert.ok(httpSrc.includes('args.optInt("timeout", 15000)'));
  assert.ok(httpSrc.includes('if (timeout < 1000) timeout = 1000;'));
  assert.ok(httpSrc.includes('if (timeout > 60000) timeout = 60000;'));
  assert.ok(httpSrc.includes('!k.equalsIgnoreCase("Host") && !k.equalsIgnoreCase("Content-Length")'));
  assert.ok(httpSrc.includes('total > 6 * 1024 * 1024'));
  assert.ok(httpSrc.includes('cookies.cookieFor(url)'), 'Cookie 惰性补全必须经 CookieProvider');

  // 登录弹窗行为关键参数保留
  assert.ok(loginSrc.includes('ls.setAllowFileAccess(false)'));
  assert.ok(loginSrc.includes('res.put("cancelled", true);'));
  assert.ok(loginSrc.includes('dm.widthPixels * 0.94f') && loginSrc.includes('dm.heightPixels * 0.86f'));
  assert.ok(loginSrc.includes('host.cookieLooksValid(platform, cookie)') && loginSrc.includes('host.collectCookie(platform)'));
});
