import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const require = createRequire(import.meta.url);

test('路线A：kuromoji 词典解包参数不能与裸 --asar 并列（否则 yargs 数组化丢失 unpack）', () => {
  const packSrc = fs.readFileSync(path.join(ROOT, 'tools/pack-release.mjs'), 'utf8');
  assert.ok(packSrc.includes("'--asar.unpack=**/node_modules/{kuromoji,doublearray,async,zlibjs}/**'"), 'pack-release 必须声明 kuromoji dict 的 asar.unpack');
  assert.ok(!/^\s*'--asar',\s*$/m.test(packSrc), 'pack-release args 数组不得再单独写裸 --asar 字符串');
});

test('路线A：kuromoji 在主进程仅通过 worker_threads 调度且闲置 terminate，不调用主进程强制 GC', () => {
  const src = fs.readFileSync(path.join(ROOT, 'main/annotate.js'), 'utf8');
  assert.ok(src.includes('worker_threads'), '必须使用 worker_threads');
  assert.ok(src.includes('eval: true'), 'Worker 入口应使用内联代码 eval 模式避开 asar 脚本路径问题');
  assert.ok(src.includes('.terminate()'), '闲置后必须 terminate 销毁 Worker');
  assert.ok(!src.includes('forceMainGc') && !src.includes('setFlagsFromString'), '不得再对主进程执行强制 GC');
  const ann = require(path.join(ROOT, 'main/annotate.js'));
  assert.equal(typeof ann.annotateLines, 'function');
  assert.equal(typeof ann._workerState().alive, 'boolean');
});

test('路线A：中文注音与关闭模式在本地 annotateLines 输出结构保持一致', async () => {
  const ann = require(path.join(ROOT, 'main/annotate.js'));
  const off = await ann.annotateLines(['晴天的夜'], 'off');
  assert.deepEqual(off, [null]);
  const zh = await ann.annotateLines(['晴天'], 'zh');
  assert.ok(Array.isArray(zh) && zh[0] && Array.isArray(zh[0].segs), '中文行返回 { segs }');
  assert.ok(zh[0].segs.length === 2 && zh[0].segs.every((x) => typeof x.s === 'string'), '逐字分段长度一致');
  assert.equal(ann.hadTokenizer(), false, '中文注音不触发 kuromoji 标记');
});

test('路线A：paintDistance 不写 DOM dataset.d，只对截断档位变化写 --d', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/js/lyrics.js'), 'utf8');
  const i = src.indexOf('paintDistance()');
  assert.ok(i > 0);
  const body = src.slice(i, src.indexOf('setActive(', i));
  assert.ok(!body.includes('dataset.d'), 'paintDistance 内不得再写 dataset.d 触发属性无效化');
  assert.ok(body.includes('el._sgCd') && body.includes('String(cd)'), '使用内存缓存比较截断后的 --d');
});

test('路线A：glass.js 默认纯 Token 模糊不挂 SVG 位移滤镜；lyrics.css 预模糊图层零 blur 且无 background-image 过渡', () => {
  const glass = fs.readFileSync(path.join(ROOT, 'renderer/js/glass.js'), 'utf8');
  assert.ok(glass.includes('if (!G.svgLensEnabled)'), '默认分支走纯 Token 模糊');
  assert.ok(glass.includes("const value = 'blur(' + geom.blur + 'px) saturate(' + geom.sat + '%)'"), '使用 Token 读取的 blur/sat 值');
  const css = fs.readFileSync(path.join(ROOT, 'renderer/lyrics.css'), 'utf8');
  assert.ok(css.includes('.np-bg.is-preblurred, .np-backdrop .np-bg.is-preblurred { filter: brightness(0.62) saturate(1.15); }'), '预模糊背景规则存在且不含 blur()');
  assert.ok(!css.includes('transition: background-image'), '移除昂贵的 background-image 过渡');
});
