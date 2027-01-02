/* v6.10.21：切歌时的封面与配色切换过渡（仅改 transform / opacity，走 WAAPI 合成层）
   - 按封面样式区分动作：唱片 / 唱片机做「换碟」旋转落下，圆形做轻旋，全屏做淡入推近，方形做卡片翻新
   - 监听 #npCover 的 src 变化，不修改 app.js 主流程，也不触发整页样式重算 */
(function () {
  'use strict';

  function reducedMotion() {
    try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
  }

  function shapeKey() {
    const de = document.documentElement;
    const mode = de.dataset.coverMode || '';
    if (mode === 'turntable') return 'turntable';
    if (mode === 'mv') return 'mv';
    return de.dataset.coverShape || 'square';
  }

  function framesFor(shape) {
    if (shape === 'vinyl' || shape === 'turntable') {
      return [
        { opacity: 0.35, transform: 'translateY(-10px) scale(0.82) rotate(-24deg)' },
        { opacity: 0.9, transform: 'translateY(1px) scale(1.03) rotate(2deg)', offset: 0.72 },
        { opacity: 1, transform: 'translateY(0) scale(1) rotate(0deg)' },
      ];
    }
    if (shape === 'bg' || shape === 'mv') {
      return [
        { opacity: 0, transform: 'scale(1.06)' },
        { opacity: 1, transform: 'scale(1)' },
      ];
    }
    if (shape === 'circle') {
      return [
        { opacity: 0.25, transform: 'scale(0.88) rotate(-16deg)' },
        { opacity: 1, transform: 'scale(1) rotate(0deg)' },
      ];
    }
    return [
      { opacity: 0.25, transform: 'translateY(8px) scale(0.94)' },
      { opacity: 1, transform: 'translateY(0) scale(1)' },
    ];
  }

  function playCoverSwap() {
    if (reducedMotion()) return;
    const art = document.getElementById('npArt');
    if (!art) return;
    try { if (art.__swapAnim) art.__swapAnim.cancel(); } catch { /* ignore */ }
    const shape = shapeKey();
    try {
      const anim = art.animate(framesFor(shape), {
        duration: shape === 'vinyl' || shape === 'turntable' ? 280 : 230,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        fill: 'none',
      });
      art.__swapAnim = anim;
      anim.onfinish = () => { if (art.__swapAnim === anim) art.__swapAnim = null; };
      anim.oncancel = () => { if (art.__swapAnim === anim) art.__swapAnim = null; };
    } catch { /* ignore */ }
    // 播放条小封面做一次轻量淡入，避免硬切闪烁
    const pb = document.getElementById('pbCover');
    if (pb) {
      try {
        if (pb.__swapAnim) pb.__swapAnim.cancel();
        pb.__swapAnim = pb.animate(
          [{ opacity: 0.35, transform: 'scale(0.92)' }, { opacity: 1, transform: 'scale(1)' }],
          { duration: 180, easing: 'ease-out', fill: 'none' }
        );
      } catch { /* ignore */ }
    }
  }

  function init() {
    const cover = document.getElementById('npCover');
    if (!cover) return;
    let last = cover.getAttribute('src') || '';
    const obs = new MutationObserver(() => {
      const next = cover.getAttribute('src') || '';
      if (!next || next === last) return;
      last = next;
      // 等当前渲染帧把新封面写入后再触发，避免和主线程布局同帧竞争
      requestAnimationFrame(playCoverSwap);
    });
    obs.observe(cover, { attributes: true, attributeFilter: ['src'] });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
