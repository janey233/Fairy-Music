import test from 'node:test';
import assert from 'node:assert/strict';

import { createStackToastController, createSingleToastController } from '../../shared/ui/toast.js';
import { computeMenuPlacement, menuItemClassName, menuItemIconName, menuItemInnerHtml } from '../../shared/ui/context-menu.js';
import { computeInitialRenderCount, computeBatchEnd, computeVirtualWindow } from '../../shared/ui/virtual-list.js';

class FakeClassList {
  constructor(el) { this.el = el; this.set = new Set(); }
  add(...cs) { cs.forEach((c) => this.set.add(c)); }
  remove(...cs) { cs.forEach((c) => this.set.delete(c)); }
  contains(c) { return this.set.has(c); }
}

class FakeElement {
  constructor(tag, root = false) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this._root = root;
    this.className = '';
    this.classList = new FakeClassList(this);
    this.innerHTML = '';
    this.textContent = '';
    this.listeners = {};
    this.removed = false;
  }
  get firstElementChild() { return this.children[0] || null; }
  get isConnected() { return this._root || (!this.removed && !!this.parentNode && this.parentNode.isConnected); }
  appendChild(child) {
    if (child.parentNode) child.remove();
    child.parentNode = this;
    child.removed = false;
    this.children.push(child);
    return child;
  }
  remove() {
    this.removed = true;
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }
  addEventListener(type, fn) { (this.listeners[type] || (this.listeners[type] = [])).push(fn); }
  emit(type, ev = {}) { for (const fn of this.listeners[type] || []) fn({ stopPropagation() {}, ...ev }); }
}

function makeFakeDoc() {
  return { createElement: (tag) => new FakeElement(tag) };
}

test('Toast：桌面堆叠控制器最多 3 条、超时 dismiss、240ms 退场移除', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const layer = new FakeElement('div', true);
  const ctrl = createStackToastController({
    getLayer: () => layer,
    iconHtml: (n) => `<svg data-ic="${n}"></svg>`,
    escapeHtml: (s) => String(s).replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    doc: makeFakeDoc(),
  });

  for (let i = 0; i < 5; i++) ctrl.show(`消息<${i}>`, 'ok');
  assert.equal(layer.children.length, 3, '最多同时保留 3 条 Toast');
  const newest = layer.children[2];
  assert.equal(newest.className, 'toast ok');
  assert.ok(newest.innerHTML.includes('&lt;4&gt;'), '文本必须经过转义');
  assert.ok(newest.innerHTML.includes('data-ic="check"'), 'ok 类型图标为 check');
  assert.ok(newest.innerHTML.includes('data-ic="info"') === false);

  ctrl.show('提示', 'err');
  assert.equal(layer.children.length, 3);
  assert.ok(layer.children[2].innerHTML.includes('data-ic="info"'), 'err 类型图标为 info');

  // 存活的 3 条 Toast 在同一虚拟时间点创建，duration=2800 同时到期 -> .out -> 240ms 后全部移除
  t.mock.timers.tick(2799);
  assert.equal(layer.children.some((el) => el.classList.contains('out')), false);
  t.mock.timers.tick(1);
  assert.ok(layer.children.length > 0 && layer.children.every((el) => el.classList.contains('out')));
  t.mock.timers.tick(240);
  assert.equal(layer.children.length, 0);
});

test('Toast：桌面 action 按钮回调、dismiss 幂等、悬停暂停与离开 1500ms 恢复计时', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const origErr = console.error;
  console.error = () => {};
  try {
    const layer = new FakeElement('div', true);
    let clicked = 0;
    const ctrl = createStackToastController({
      getLayer: () => layer,
      iconHtml: () => '',
      escapeHtml: (s) => s,
      doc: makeFakeDoc(),
    });

    ctrl.show('带操作', 'info', { text: '撤销', fn: () => { clicked++; throw new Error('should be caught'); } }, 5000);
    const el = layer.children[0];
    assert.equal(el.children.length, 1);
    const btn = el.children[0];
    assert.equal(btn.className, 'toast-action');
    assert.equal(btn.textContent, '撤销');
    btn.emit('click');
    assert.equal(clicked, 1, '点击后即使回调抛错也必须已执行一次回调');
    assert.ok(el.classList.contains('out'));
    t.mock.timers.tick(240);
    assert.equal(layer.children.length, 0);
    // 再触发原定时器：el.isConnected=false 时 dismiss 直接返回（不报错）
    t.mock.timers.tick(60000);
    assert.equal(layer.children.length, 0);

    // 悬停暂停测试
    ctrl.show('悬停测试', 'info', null, 1000);
    const hoverEl = layer.children[0];
    t.mock.timers.tick(400);
    hoverEl.emit('mouseenter');
    t.mock.timers.tick(5000);
    assert.ok(!hoverEl.classList.contains('out'), '鼠标悬停期间定时器必须清除，不得自动消失');
    hoverEl.emit('mouseleave');
    t.mock.timers.tick(1499);
    assert.ok(!hoverEl.classList.contains('out'));
    t.mock.timers.tick(1);
    assert.ok(hoverEl.classList.contains('out'), 'mouseleave 后 1500ms 开始退场');
  } finally {
    console.error = origErr;
  }
});

test('Toast：安卓单例控制器 textContent 写入与定时器重设', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const el = new FakeElement('div', true);
  let exist = true;
  const ctrl = createSingleToastController({ getEl: () => (exist ? el : null) });
  ctrl.show('第一条');
  assert.equal(el.textContent, '第一条');
  assert.ok(el.classList.contains('show'));
  t.mock.timers.tick(1000);
  ctrl.show('第二条', 500);
  assert.equal(el.textContent, '第二条');
  t.mock.timers.tick(400);
  assert.ok(el.classList.contains('show'), '第二次 show 应重置隐藏定时器');
  t.mock.timers.tick(100);
  assert.ok(!el.classList.contains('show'));

  exist = false;
  ctrl.show('节点不存在不报错');
});

test('context-menu：菜单放置翻转 / 视口收敛与菜单项 HTML 字符串与原逻辑一致', () => {
  // 中间位置正常展开
  assert.deepEqual(computeMenuPlacement(100, 100, 200, 300, 1200, 800), { left: 100, top: 100, up: false });
  // 靠近底部且上方放得下 -> 向上展开
  assert.deepEqual(computeMenuPlacement(100, 700, 200, 300, 1200, 800), { left: 100, top: 400, up: true });
  // 底部与上方都放不下（超高菜单） -> 夹在 [8, winH-mh-8]，up=false
  const tall = computeMenuPlacement(200, 200, 200, 650, 1200, 800);
  assert.equal(tall.up, false);
  assert.equal(tall.top, 142); // max(8, min(200, 800-650-8=142))
  // 右侧越界收敛
  const right = computeMenuPlacement(1180, 50, 200, 100, 1200, 800);
  assert.equal(right.left, 992); // 1200 - 200 - 8 = 992
  // 小视口负数收敛（与原 Math.max(8, ...) 完全一致）
  assert.equal(computeMenuPlacement(0, 0, 600, 100, 400, 800).left, 8);

  assert.equal(menuItemClassName({ danger: true }), 'menu-item danger');
  assert.equal(menuItemClassName({ checked: true, danger: true }), 'menu-item danger checked');
  assert.equal(menuItemClassName({}), 'menu-item');
  assert.equal(menuItemIconName({ checked: true, icon: 'play' }), 'check');
  assert.equal(menuItemIconName({ icon: 'heart' }), 'heart');
  assert.equal(menuItemIconName({}), 'info');

  const icon = (n) => `<i>${n}</i>`;
  const esc = (s) => String(s).replace(/</g, '&lt;');
  assert.equal(menuItemInnerHtml({ icon: 'play', label: '<播放>', meta: '1' }, icon, esc), '<i>play</i><span class="menu-label">&lt;播放></span><span class="menu-meta">1</span>');
  assert.equal(menuItemInnerHtml({ label: '无附加' }, icon, esc), '<i>info</i><span class="menu-label">无附加</span>');
});

test('virtual-list：首屏渲染条数与原 renderSongRowsChunked 公式一致、批次与虚拟窗口边界稳定', () => {
  const rng = (() => { let s = 98765; return () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return s / 4294967296; }; })();
  for (let k = 0; k < 2000; k++) {
    const total = Math.floor(rng() * 1000);
    const prevScroll = rng() < 0.6 ? 0 : Math.floor(rng() * 30000);
    const hasScroller = rng() < 0.85;
    const ch = Math.floor(rng() * 1200);
    const ROW_H = 68;
    // 原公式
    let refFirst = Math.min(total, 36);
    if (prevScroll > 0 && hasScroller) {
      const need = Math.ceil((prevScroll + (ch || 900) + ROW_H * 2) / ROW_H) + 2;
      if (need > refFirst) refFirst = Math.min(total, need);
    }
    assert.equal(computeInitialRenderCount(total, prevScroll, hasScroller, ch, ROW_H, 36), refFirst);
  }

  assert.equal(computeBatchEnd(0, 500, 30), 30);
  assert.equal(computeBatchEnd(495, 500, 30), 500);

  for (let k = 0; k < 2000; k++) {
    const opts = {
      scrollTop: (rng() - 0.1) * 50000,
      viewportHeight: rng() * 1200,
      itemHeight: 1 + rng() * 100,
      count: Math.floor(rng() * 2000) - 10,
      overscan: rng() * 20,
    };
    const w = computeVirtualWindow(opts);
    const count = Math.max(0, opts.count);
    assert.ok(w.start >= 0 && w.end <= count && w.start <= w.end);
    assert.ok(Number.isInteger(w.start) && Number.isInteger(w.end));
    assert.equal(w.totalHeight, count * Math.max(1, opts.itemHeight));
    if (!count) assert.deepEqual(w, { start: 0, end: 0, offsetTop: 0, totalHeight: 0 });
  }
});
