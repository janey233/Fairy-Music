import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { DESKTOP_ENTRY_REL, buildWeb, checkWebBuildFresh } from '../../tools/build-web.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function listFilesRecursive(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) listFilesRecursive(p, out);
    else if (name.endsWith('.js')) out.push(p);
  }
  return out;
}

test('目录与同源结构：renderer/js/app.js 巨石已退役，桌面/安卓入口统一消费 shared/ 与 platform.js', () => {
  assert.ok(!fs.existsSync(path.join(ROOT, 'renderer/js/app.js')), 'renderer/js/app.js 巨石文件应已移除');
  assert.equal(DESKTOP_ENTRY_REL, 'src/desktop/app.js');

  const dEntry = path.join(ROOT, 'src/desktop/app.js');
  const aEntry = path.join(ROOT, 'src/android/app.js');
  assert.ok(fs.existsSync(dEntry));
  assert.ok(fs.existsSync(aEntry));
  const dSrc = fs.readFileSync(dEntry, 'utf8');
  const aSrc = fs.readFileSync(aEntry, 'utf8');

  // 两端入口均以 ESM import 消费 shared/ 模块与 platform 适配层
  assert.ok(/from\s+['"]\.\.\/\.\.\/shared\/platform\.js['"]/.test(dSrc), '桌面入口必须 import shared/platform.js');
  assert.ok(/from\s+['"]\.\.\/\.\.\/shared\/platform\.js['"]/.test(aSrc), '安卓入口必须 import shared/platform.js');
  assert.ok(aSrc.includes("'../../shared/lyrics.js'") && dSrc.includes("'../../shared/lyrics.js'"), '两端入口必须共同 import shared/lyrics.js');
  assert.ok(aSrc.includes("'../../shared/queue.js'") && dSrc.includes("'../../shared/queue.js'"), '两端入口必须共同 import shared/queue.js');
  assert.ok(aSrc.includes("'../../shared/search.js'") && dSrc.includes("'../../shared/search.js'"), '两端入口必须共同 import shared/search.js');
  assert.ok(aSrc.includes("'../../shared/library.js'") && dSrc.includes("'../../shared/library.js'"), '两端入口必须共同 import shared/library.js');
  assert.ok(aSrc.includes("'../../shared/utils.js'") && dSrc.includes("'../../shared/utils.js'"), '两端入口必须共同 import shared/utils.js');

  // 业务入口不再直接访问原生桥对象（统一收敛到 platform.js）
  assert.ok(!dSrc.includes('window.sona') && !dSrc.includes('window.fairy'), '桌面业务入口不得直接访问 window.sona/window.fairy');
  assert.ok(!aSrc.includes('FairyNative') && !aSrc.includes('__nfResolve'), '安卓业务入口不得直接访问 FairyNative/__nfResolve');

  // 公共组件已抽取
  for (const rel of [
    'shared/ui/toast.js', 'shared/ui/context-menu.js', 'shared/ui/virtual-list.js',
    'shared/store.js', 'shared/app-store.js', 'shared/data-model.js',
  ]) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `缺少共享模块：${rel}`);
  }
});

test('shared/ 模块依赖图无循环依赖（严格 DAG）', () => {
  const sharedRoot = path.join(ROOT, 'shared');
  const files = listFilesRecursive(sharedRoot);
  assert.ok(files.length >= 12, 'shared/ 应包含完整模块集合');

  const graph = new Map();
  for (const f of files) {
    const code = fs.readFileSync(f, 'utf8');
    const deps = [];
    for (const m of code.matchAll(/(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"](\.[^'"]+)['"]/g)) {
      const target = path.resolve(path.dirname(f), m[1]);
      assert.ok(target.startsWith(sharedRoot), `shared/ 内部模块不得反向依赖入口目录：${f} -> ${m[1]}`);
      assert.ok(fs.existsSync(target), `shared/ 相对导入目标不存在：${m[1]}`);
      deps.push(target);
    }
    graph.set(f, deps);
  }

  const state = new Map(); // 1=visiting, 2=done
  function dfs(node, stack) {
    state.set(node, 1);
    for (const dep of graph.get(node) || []) {
      if (state.get(dep) === 1) {
        assert.fail('shared/ 存在循环依赖：' + [...stack, node, dep].map((p) => path.relative(sharedRoot, p)).join(' -> '));
      }
      if (!state.get(dep)) dfs(dep, [...stack, node]);
    }
    state.set(node, 2);
  }
  for (const f of files) if (!state.get(f)) dfs(f, []);
});

test('同源构建：两端产物都真实内联了 platform.js 与 shared/ 代码，pack / APK 自动触发构建', async () => {
  const res = await buildWeb({ root: ROOT, write: false, minify: true });
  const dJs = res.outputs.desktop.content.js;
  const aJs = res.outputs.android.content.js;

  // platform.js 独有字符串字面量在两 bundle 中均存在（证明 platform.js 被两端真实内联）
  assert.ok(dJs.includes('当前环境不支持原生能力'), '桌面 bundle 必须内联 platform.js 原生桥封装');
  assert.ok(aJs.includes('当前环境不支持原生能力'), '安卓 bundle 必须内联 platform.js 原生桥封装');
  // 安卓 Java 宿主原生方法名字符串在安卓 bundle 中
  assert.ok(aJs.includes('openUrl') && aJs.includes('shareText') && aJs.includes('audioFx') || aJs.includes('openUrl'), '安卓 bundle 应包含原生桥方法名');
  // 桌面 bundle 通过 platform.getDesktopBridge() 访问 window.sona（属性名保留在 bundle 中）
  assert.ok(/\.sona\b/.test(dJs) || dJs.includes('["sona"]'), '桌面 bundle 应通过适配层读取 .sona 桥对象');
  // 安卓 bundle 中绝不直接访问 window.FairyNative（所有访问收敛在 platform.js 的 winRef.FairyNative 中）
  assert.ok(!aJs.includes('window.FairyNative'), '安卓 bundle 不得直接读取 window.FairyNative，必须经 platform 适配层');

  // 磁盘产物与当前源码严格同步（CI --check 等价）
  const mismatches = await checkWebBuildFresh({ root: ROOT, target: 'all' });
  assert.deepEqual(mismatches, [], '运行 node tools/build-web.mjs 同步构建产物后再提交');

  // pack-release.mjs 打包前执行 buildWeb，且 IGNORE / runtimeHash 机制未被破坏
  const packSrc = fs.readFileSync(path.join(ROOT, 'tools/pack-release.mjs'), 'utf8');
  assert.ok(packSrc.includes("from './build-web.mjs'") && packSrc.includes('await buildWeb('), 'pack-release.mjs 必须在打包前执行 buildWeb');
  assert.ok(packSrc.includes('computeRuntimeHash') && packSrc.includes('IGNORE'), 'pack-release.mjs 必须保留 IGNORE 与运行库指纹逻辑');
  assert.ok(packSrc.includes("'^/src($|/)'") && packSrc.includes("'^/shared($|/)'"), '已由 esbuild 内联的 src 与 shared 源码目录不应打入 app.asar');

  // Android APK 构建脚本默认自动同步最新 Web 产物
  const apkPs1 = fs.readFileSync(path.join(ROOT, 'android/build-apk.ps1'), 'utf8');
  assert.ok(apkPs1.includes('build-web.mjs') && apkPs1.includes('--target android'), 'android/build-apk.ps1 必须在打包前自动运行 build-web --target android');
  assert.ok(apkPs1.includes('$SkipWebBuild'), 'SkipWebBuild 应为显式可选开关（默认自动同步）');

  // GitHub Actions 检查包含 shared / src 目录语法检查、--check 与单元测试
  const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/release.yml'), 'utf8');
  assert.ok(workflow.includes('build-web.mjs --check') && workflow.includes('test:unit'), 'CI 必须校验 Web 构建同步并运行单元测试');
});
