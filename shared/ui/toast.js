/**
 * 通用 Toast 组件（两端各自原有的 DOM 结构、类名、悬停暂停与自动消失时长逐字保留）
 * 通过控制器工厂注入宿主节点查询器与渲染辅助函数，实现纯逻辑/行为共用而视觉 DOM 完全不变。
 */

/**
 * 桌面堆叠式 Toast 控制器（原桌面 app.js toast 函数完整行为）
 * - 最多保留 maxVisible（默认 3）条，超出移除最早一条
 * - 结构：<div class="toast ${type}"><span class="toast-ic">...</span><span class="toast-text">...</span>[<button class="toast-action">]</div>
 * - dismiss 添加 .out 并在 exitMs（240ms）后移除节点；mouseenter 清定时器，mouseleave 1500ms 后再 dismiss
 */
export function createStackToastController({ getLayer, iconHtml, escapeHtml, doc, maxVisible = 3, exitMs = 240, hoverExitMs = 1500 }) {
  return {
    show(text, type = 'info', action = null, duration = 2800) {
      const layer = getLayer();
      if (!layer) return;
      while (layer.children.length >= maxVisible) layer.firstElementChild.remove();
      const el = doc.createElement('div');
      el.className = `toast ${type}`;
      const icName = type === 'ok' ? 'check' : type === 'err' ? 'info' : 'info';
      el.innerHTML = `<span class="toast-ic">${iconHtml(icName)}</span><span class="toast-text">${escapeHtml(text)}</span>`;
      let timer = null;
      const dismiss = () => {
        if (!el.isConnected) return;
        clearTimeout(timer);
        el.classList.add('out');
        setTimeout(() => el.remove(), exitMs);
      };
      if (action && action.text && action.fn) {
        const btn = doc.createElement('button');
        btn.className = 'toast-action';
        btn.textContent = action.text;
        btn.addEventListener('click', () => {
          dismiss();
          try { action.fn(); } catch (e) { console.error(e); }
        });
        el.appendChild(btn);
      }
      layer.appendChild(el);
      timer = setTimeout(dismiss, duration);
      el.addEventListener('mouseenter', () => clearTimeout(timer));
      el.addEventListener('mouseleave', () => { timer = setTimeout(dismiss, hoverExitMs); });
    },
  };
}

/**
 * 安卓单例式 Toast 控制器（原安卓 app.js toast 函数完整行为，toastTimer 收敛进控制器内部）
 * - 复用固定 #toast 节点，写入 textContent、加 .show，重置定时器 ms（默认 1900ms）后移除 .show
 */
export function createSingleToastController({ getEl }) {
  let toastTimer = null;
  return {
    show(msg, ms = 1900) {
      const el = getEl();
      if (!el) return;
      el.textContent = msg;
      el.classList.add('show');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => el.classList.remove('show'), ms);
    },
  };
}
