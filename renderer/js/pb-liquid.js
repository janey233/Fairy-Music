/* v6.10.20：播放条液面流光（pbLiquidGrad）30fps 定时推进，替代会以屏幕刷新率常驻重绘的 SVG SMIL。
   仅在播放中（#pbPlay[data-key^="pause"]）+ 页面可见 + 窗口聚焦 + 未进入后台暂停时运行；
   暂停/失焦/最小化/托盘立即清理定时器并复位 gradientTransform，外观周期仍为 6.5s 平移 600。 */
(function () {
  'use strict';
  var timer = 0;
  var last = 0;
  var offset = 0;

  function grad() { return document.getElementById('pbLiquidGrad'); }
  function isPlaying() {
    var b = document.getElementById('pbPlay');
    var k = (b && b.dataset && b.dataset.key) || '';
    return k.indexOf('pause') === 0;
  }
  function canRun() {
    var root = document.documentElement;
    if (!root || !isPlaying()) return false;
    if (document.hidden || document.visibilityState === 'hidden') return false;
    if (root.classList.contains('win-anim-paused') || root.classList.contains('win-blur')) return false;
    return document.hasFocus ? document.hasFocus() : true;
  }
  function reset() {
    offset = 0; last = 0;
    var g = grad();
    if (g) { try { g.setAttribute('gradientTransform', 'translate(0 0)'); } catch (e) { /* ignore */ } }
  }
  function step() {
    timer = 0;
    var g = grad();
    if (!g || !canRun()) { reset(); return; }
    var now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    if (!last) last = now;
    var dt = Math.max(0, Math.min(200, now - last));
    last = now;
    offset = (offset + (dt / 6500) * 600) % 600;
    try { g.setAttribute('gradientTransform', 'translate(' + offset.toFixed(2) + ' 0)'); } catch (e) { /* ignore */ }
    timer = setTimeout(step, 33);
  }
  function sync() {
    if (canRun()) {
      if (!timer) { last = 0; step(); }
    } else {
      if (timer) { clearTimeout(timer); timer = 0; }
      reset();
    }
  }
  function bind() {
    var b = document.getElementById('pbPlay');
    if (b && window.MutationObserver && !b.__pbLiquidObs) {
      b.__pbLiquidObs = new MutationObserver(sync);
      b.__pbLiquidObs.observe(b, { attributes: true, attributeFilter: ['data-key'] });
    }
    sync();
  }
  window.addEventListener('focus', sync);
  window.addEventListener('blur', sync);
  document.addEventListener('visibilitychange', sync);
  document.addEventListener('win:throttle', sync);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
})();
