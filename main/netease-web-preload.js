'use strict';

/**
 * 仅用于「网易云音乐官方网页登录」内嵌窗口的 preload 脚本。
 *
 * 作用只有一个：等官方首页把右上角「登录」入口渲染出来后，自动点一下，
 * 把官方自己的登录弹层（手机扫码 / 手机号登录）打开，省得用户还要在官网首页里自己找登录按钮。
 * 在隔离世界运行（sandbox: true, contextIsolation: true），没有 Node 权限，
 * 只读取 DOM 并派发一次点击，不读取、不保存、不外传任何页面数据。
 */
(() => {
  let done = false;
  let tries = 0;

  const loginLayerShown = () => {
    if (document.body && document.body.classList.contains('mrc-modal-parent-overflow-hidden')) return true;
    const els = document.querySelectorAll('#dawn-login-node, .m-login, [class*="login-dialog"], [class*="n-login"]');
    for (const e of els) {
      const r = e.getBoundingClientRect();
      const cs = getComputedStyle(e);
      if (r.width > 60 && r.height > 60 && cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.05) return true;
    }
    return false;
  };

  const tick = () => {
    if (done) return;
    tries += 1;
    if (tries > 80) return; // 约 45 秒后放弃，交给用户手动点右上角「登录」
    try {
      if (!document.body) {
        setTimeout(tick, 500);
        return;
      }
      if (loginLayerShown()) {
        done = true;
        return;
      }
      const cands = ['.m-tophead a[data-action="login"]', '.m-tophead .u-btnlogin', '.m-tophead .login', '.m-tophead a[href*="login"]', 'a.u-btnlogin', '#g-topbar-login'];
      for (const s of cands) {
        const el = document.querySelector(s);
        if (el && el.offsetParent !== null) {
          el.click();
          setTimeout(() => {
            if (loginLayerShown()) done = true;
          }, 350);
          break;
        }
      }
    } catch {
      /* 页面还没就绪，下一轮再试 */
    }
    if (!done) setTimeout(tick, 700);
  };

  setTimeout(tick, 400);
})();