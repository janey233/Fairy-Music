/* ======================================================================
 * v5.72 首帧主题引导
 * 在主界面样式表解析前同步读取主进程保存的主题设置（由 preload 暴露 __fairyBootTheme），
 * 先把明暗、主题风格与关键配色写到 <html> 上，保证窗口第一帧就是用户上次使用的主题，
 * 不再先闪出默认深色界面再切换。
 * ====================================================================== */
(function () {
  'use strict';
  try {
    var b = window.__fairyBootTheme;
    var root = document.documentElement;
    if (!b || !root) return;
    var light = b.theme === 'light';
    root.setAttribute('data-theme', light ? 'light' : 'dark');
    root.setAttribute('data-theme-pref', b.pref || (light ? 'light' : 'dark'));
    root.setAttribute('data-scheme', light ? 'light' : 'dark');
    root.setAttribute('data-boot-theme', light ? 'light' : 'dark');
    if (b.perfMode) {
      root.classList.add('perf-mode');
      root.setAttribute('data-perf', 'super');
    }
    if (b.style === 'flat') {
      root.setAttribute('data-fairy-theme', 'flat');
      root.setAttribute('data-fairy-theme-kind', 'poweramp');
      root.setAttribute('data-fairy-theme-tone', light ? 'light' : 'dark');
      if (b.flatSkin) root.setAttribute('data-flat-skin', b.flatSkin);
    }
    if (b.vars && typeof b.vars === 'object') {
      Object.keys(b.vars).forEach(function (k) {
        try { root.style.setProperty(k, b.vars[k]); } catch (e) { /* ignore */ }
      });
    }
    /* 兜底底色：即使样式表尚未加载完 / 字体还在加载，窗口也不会露出默认深色 */
    root.style.backgroundColor = /^#[0-9a-fA-F]{6}$/.test(String(b.bg || '')) ? b.bg : (light ? '#eceef4' : '#0b0b0e');
  } catch (e) { /* ignore */ }
})();