import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { ResourceGovernor } = require('../../main/resource-governor.js');

import os from 'node:os';
const origFree = os.freemem;
const origTotal = os.totalmem;
// 固定宿主机内存状态，避免测试受当前系统占用率影响（usedRatio=0.5）
os.totalmem = () => 16 * 1024 ** 3;
os.freemem = () => 8 * 1024 ** 3;
test.after(() => { os.freemem = origFree; os.totalmem = origTotal; });

function makeMetrics({ rendererPrivMB = 200, browserPrivMB = 150, workingSetMB = 100 } = {}) {
  const kb = (mb) => mb * 1024;
  return [
    { type: 'Browser', memory: { privateBytes: kb(browserPrivMB), workingSetSize: kb(workingSetMB) }, cpu: { percentCPUUsage: 0 } },
    { type: 'Tab', memory: { privateBytes: kb(rendererPrivMB), workingSetSize: kb(workingSetMB) }, cpu: { percentCPUUsage: 0 } },
    { type: 'GPU', memory: { privateBytes: kb(120), workingSetSize: kb(30) }, cpu: { percentCPUUsage: 0 } },
  ];
}

test('资源调度：内存口径采用私有内存而非工作集', () => {
  let metrics = makeMetrics({ rendererPrivMB: 200, browserPrivMB: 300, workingSetMB: 50 });
  const g = new ResourceGovernor({ getMetrics: () => metrics, enabled: true });
  g._sample();
  const st = g.getStatus();
  // 私有内存合计 200 + 300 + 120 = 620MB；工作集只有 50 + 50 + 30 = 130MB
  assert.ok(st.memoryMB >= 600 && st.memoryMB <= 640, `memoryMB=${st.memoryMB}`);
  assert.ok(st.workingSetMB <= 140, `workingSetMB=${st.workingSetMB}`);
  assert.ok(st.rendererMB >= 190 && st.rendererMB <= 210, `rendererMB=${st.rendererMB}`);
  assert.ok(st.thresholds.rendererWarn > 0);
  assert.ok(st.thresholds.rendererCalm < st.thresholds.rendererWarn);
});

test('资源调度：渲染进程私有内存持续超过 460MB 触发温和释放档（含回差）', () => {
  let rendererMB = 500;
  const g = new ResourceGovernor({ getMetrics: () => makeMetrics({ rendererPrivMB: rendererMB, browserPrivMB: 120, workingSetMB: 60 }), enabled: true });
  const events = [];
  g.on('pressure', (p) => events.push(p));
  g._sample();
  assert.equal(events.length, 0, '首次采样不触发，需持续');
  g._sample();
  assert.equal(events.length, 1, '连续第二次仍高则触发温和压力');
  assert.equal(events[0].soft, true);
  assert.equal(events[0].reason, 'renderer');
  assert.equal(events[0].trim, false);
  // 触发后 40s 节流内不再重复触发
  g._sample();
  assert.equal(events.length, 1);
  // 私有内存回落到 calm 以下后重置连续计数，再升高需重新连续确认
  rendererMB = 200;
  for (let i = 0; i < 6; i++) g._sample();
  g._lastSoftPressureAt = 0; // 模拟已过 40s 节流窗口
  rendererMB = 550;
  const before = events.length;
  let firedAt = -1;
  for (let i = 0; i < 4; i++) {
    g._sample();
    if (events.length > before) { firedAt = i; break; }
  }
  assert.ok(firedAt >= 1, '回落后再次持续偏高应重新触发（需经 EWMA 与连续确认）');
  assert.equal(events.length, before + 1);
});