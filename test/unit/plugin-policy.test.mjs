import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const plugins = require('../../main/plugins.js');

test('插件权限白名单归一化并过滤未知项', () => {
  assert.deepEqual(plugins.normalizePermissions(['appearance', 'lyrics', 'appearance', 'root', 'DELETE_FILES']), ['appearance', 'lyrics']);
  assert.deepEqual(plugins.normalizePermissions('appearance,playback   storage;unknown'), ['appearance', 'playback', 'storage']);
  assert.deepEqual(plugins.normalizePermissions(null), []);
  assert.deepEqual(plugins.normalizePermissions(''), []);
  assert.equal(plugins.PLUGIN_PERMISSIONS.appearance.length > 0, true);
  assert.equal('filesystem' in plugins.PLUGIN_PERMISSIONS, false);
  assert.equal('account' in plugins.PLUGIN_PERMISSIONS, false);
});

test('normalizeManifest：旧插件未声明 permissions 标记兼容模式，声明后退出兼容模式', () => {
  const legacy = plugins.normalizeManifest({ id: 'old-plugin', name: '旧插件', category: 'appearance' }, 'old-plugin');
  assert.equal(legacy.compatMode, true);
  assert.deepEqual(legacy.permissions, []);

  const explicit = plugins.normalizeManifest({ id: 'new-plugin', name: '新插件', category: 'lyrics', permissions: ['appearance', 'lyrics'] }, 'new-plugin');
  assert.equal(explicit.compatMode, false);
  assert.deepEqual(explicit.permissions, ['appearance', 'lyrics']);

  const empty = plugins.normalizeManifest({ id: 'empty', name: '空权限', permissions: [] }, 'empty');
  assert.equal(empty.compatMode, false, '显式声明空权限也不算兼容模式');
  assert.deepEqual(empty.permissions, []);
});

test('工程内 5 个内置插件清单均声明了合法的 permissions 且非兼容模式', () => {
  const dir = path.join(root, 'plugins');
  const dirs = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  assert.equal(dirs.length, 5);
  for (const name of dirs) {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, name, 'plugin.json'), 'utf8'));
    assert.ok(Array.isArray(raw.permissions), name + ' 应显式声明 permissions 数组');
    assert.ok(raw.permissions.length > 0, name + ' 的 permissions 不应为空');
    const normalized = plugins.normalizeManifest(raw, name);
    assert.equal(normalized.compatMode, false, name + ' 不应处于兼容模式');
    assert.deepEqual(normalized.permissions, plugins.normalizePermissions(raw.permissions), name + ' 的权限应全部命中白名单');
  }
  const pack = plugins.TEMPLATE_MANIFEST;
  assert.ok(Array.isArray(pack.permissions) && pack.permissions.length > 0, '插件模板应带 permissions 示例');
  assert.ok(plugins.TEMPLATE_README.includes('permissions'), '插件模板文档应说明 permissions');
});