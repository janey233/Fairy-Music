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

test('目录与同源结构：renderer/js/app.js 巨石已退役，桌面入口消费 shared/ 与 platform.js', () => {
  assert.ok(!fs.existsSync(path.join(ROOT, 'renderer/js/app.js')), 'renderer/js/app.js 巨石文件应已移除');
  assert.equal(DESKTOP_ENTRY_REL, 'src/desktop/app.js');

  const dEntry = path.join(ROOT, 'src/desktop/app.js');
  assert.ok(!fs.existsSync(path.join(ROOT, 'src/android')) && !fs.existsSync(path.join(ROOT, 'android')), '手机端目录已移除');
  assert.ok(fs.existsSync(dEntry));
  const dSrc = fs.readFileSync(dEntry, 'utf8');

  // 两端入口均以 ESM import 消费 shared/ 模块与 platform 适配层
  assert.ok(/from\s+['"]\.\.\/\.\.\/shared\/platform\.js['"]/.test(dSrc), '桌面入口必须 import shared/platform.js');

  // 业务入口不再直接访问原生桥对象（统一收敛到 platform.js）
  assert.ok(!dSrc.includes('window.sona') && !dSrc.includes('window.fairy'), '桌面业务入口不得直接访问 window.sona/window.fairy');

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

test('同源构建：桌面产物真实内联 platform.js 与 shared/ 代码，pack 自动触发构建', async () => {
  const res = await buildWeb({ root: ROOT, write: false, minify: true });
  const dJs = res.outputs.desktop.content.js;
  assert.ok(dJs.includes('当前环境不支持原生能力'), '桌面 bundle 必须内联 platform.js 桥封装');
  assert.ok(/\.sona\b/.test(dJs) || dJs.includes('["sona"]'), '桌面 bundle 应通过适配层读取 .sona 桥对象');
  assert.ok(!fs.existsSync(path.join(ROOT, 'android/build-apk.ps1')), '安卓打包脚本已删除');

  const mismatches = await checkWebBuildFresh({ root: ROOT, target: 'all' });
  assert.deepEqual(mismatches, [], '运行 node tools/build-web.mjs 同步构建产物后再提交');

  const packSrc = fs.readFileSync(path.join(ROOT, 'tools/pack-release.mjs'), 'utf8');
  assert.ok(packSrc.includes("from './build-web.mjs'") && packSrc.includes('await buildWeb('), 'pack-release.mjs 必须在打包前执行 buildWeb');
  assert.ok(packSrc.includes('computeRuntimeHash') && packSrc.includes('IGNORE'));
  assert.ok(packSrc.includes("'^/src($|/)'") && packSrc.includes("'^/shared($|/)'"));

  // GitHub Actions 检查包含 shared / src 目录语法检查、--check 与单元测试
  const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/release.yml'), 'utf8');
  assert.ok(workflow.includes('build-web.mjs --check') && workflow.includes('test:unit'), 'CI 必须校验 Web 构建同步并运行单元测试');
});
