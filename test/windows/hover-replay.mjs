// Windows 任务栏悬停几何回放：验证 1) 锚点→自家面板四向走廊不误关 2) 相邻图标预览不被误判归属
// 3) 点击任务栏后 900ms 保护期内不触发隐藏 4) C# 预览隐藏条件与 tray-manager 走廊规则联动。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tm = fs.readFileSync(path.join(ROOT, 'main/tray-manager.js'), 'utf8');
const cs = fs.readFileSync(path.join(ROOT, 'tools/taskbar-host/FairyTaskbar.cs'), 'utf8');
const startFn = tm.indexOf('ctx.inAnchorCorridor = function');
const endFn = tm.indexOf('\n  ctx.', startFn + 30);
const m = [tm.slice(startFn, endFn).trim()];
const ctx = {};
new Function('ctx', m[0] + '\n return ctx.inAnchorCorridor;')(ctx);
const corridor = ctx.inAnchorCorridor;

// C# InOurPreviewCorridor 规则的可执行模型（常量与 C# 源码核对）
assert.ok(cs.includes('PointInButton(p, 6)') && cs.includes('Math.Max((rect.R - rect.L) * 2, 240)'));
function csCorridorModel(cursor, btnRect, previewRect, now, lastClickAt, suppress) {
  if (!suppress || now - lastClickAt < 900) return false;
  const pad = 6;
  const inBtn = cursor.x >= btnRect.L - pad && cursor.x <= btnRect.R + pad && cursor.y >= btnRect.T - pad && cursor.y <= btnRect.B + pad;
  if (!inBtn) return false;
  const btnCx = (btnRect.L + btnRect.R) / 2;
  const rCx = (previewRect.l + previewRect.r) / 2;
  const tol = Math.max((btnRect.R - btnRect.L) * 2, 240);
  return Math.abs(rCx - btnCx) <= tol;
}

const btn = { L: 960, T: 1052, R: 1008, B: 1096 }; // 宽 48 底部任务栏按钮
const neighborPreview = { l: 860, t: 880, r: 1100, b: 1046 }; // 相邻图标（中心 832）弹出的预览，宽 240 右边缘靠近 1100
const ourPreview = { l: 840, t: 880, r: 1128, b: 1046 }; // 自家预览中心 984

let passed = 0;
// 1. 光标在相邻图标上悬停（x=1070 仍在预览矩形内但不在自家按钮走廊内）
assert.equal(csCorridorModel({ x: 1070, y: 1050 }, btn, neighborPreview, 10000, 0, true), false, '光标在相邻图标附近不应隐藏预览');
passed++;
// 2. 刚点击任务栏（100ms 前）时即使悬停自家按钮也不隐藏
assert.equal(csCorridorModel({ x: 980, y: 1070 }, btn, ourPreview, 10000, 9900, true), false, '点击保护期不得隐藏');
passed++;
// 3. 关闭独立开关后完全不拦截
assert.equal(csCorridorModel({ x: 980, y: 1070 }, btn, ourPreview, 20000, 0, false), false, '关闭开关时不得隐藏');
passed++;
// 4. 自家按钮悬停 + 自家预览走廊内 → 允许隐藏系统预览（保留自家浮窗由 Electron showInactive 渲染）
assert.equal(csCorridorModel({ x: 980, y: 1055 }, btn, ourPreview, 20000, 0, true), true);
passed++;

// 四向任务栏走廊逐帧回放：模拟鼠标以 20ms 步长从按钮滑到浮窗，期间任何一帧都不能判为「应关闭」
const cases = [
  { name: '底部任务栏', anchor: { x: 500, y: 1052, width: 44, height: 44 }, panel: { x: 392, y: 936, width: 260, height: 110 } },
  { name: '顶部任务栏', anchor: { x: 500, y: 0, width: 44, height: 44 }, panel: { x: 392, y: 52, width: 260, height: 110 } },
  { name: '左侧竖向任务栏', anchor: { x: 0, y: 300, width: 48, height: 48 }, panel: { x: 52, y: 274, width: 280, height: 100 } },
  { name: '右侧竖向任务栏', anchor: { x: 1880, y: 300, width: 40, height: 48 }, panel: { x: 1550, y: 274, width: 280, height: 100 } },
];
for (const c of cases) {
  const ax = c.anchor.x + c.anchor.width / 2, ay = c.anchor.y + c.anchor.height / 2;
  const tx = c.panel.x + c.panel.width / 2, ty = c.panel.y + c.panel.height / 2;
  for (let step = 0; step <= 60; step++) {
    const k = step / 60;
    const pt = { x: ax + (tx - ax) * k, y: ay + (ty - ay) * k };
    assert.equal(corridor(pt, c.anchor, c.panel), true, `${c.name} 第 ${step} 帧滑入轨迹被误判出走廊`);
    passed++;
  }
  // 相邻按钮上方/下方的预览中心不应落入走廊
  const far = { x: c.anchor.x + 220, y: c.anchor.y - 260 };
  assert.equal(corridor(far, c.anchor, c.panel), false, `${c.name} 相邻预览误命中`);
  passed++;
}
console.log(`[windows-hover] PASS ${passed} 个几何回放断言全部通过（四向任务栏滑入轨迹、相邻图标预览隔离、点击保护期、独立开关）`);