/* Poweramp 扁平主题独立样式按需加载器：
   仅当 <html data-fairy-theme-kind="poweramp"> 激活时向 <head> 挂载 dist-web/themes/poweramp.css，
   切回液态玻璃或其他主题时立即移除该 <link>，确保两套主题零规则互相覆盖。 */
export const POWERAMP_STYLESHEET_ID = 'powerampThemeStylesheet';
export const POWERAMP_STYLESHEET_HREF = 'dist-web/themes/poweramp.css';

export function isPowerampThemeActive(doc) {
  const d = doc || document;
  return !!(d.documentElement && d.documentElement.getAttribute('data-fairy-theme-kind') === 'poweramp');
}

export function syncPowerampStylesheet(doc) {
  const d = doc || document;
  if (!d || !d.head || !d.documentElement) return false;
  const existing = d.getElementById(POWERAMP_STYLESHEET_ID);
  if (isPowerampThemeActive(d)) {
    if (!existing) {
      const link = d.createElement('link');
      link.rel = 'stylesheet';
      link.id = POWERAMP_STYLESHEET_ID;
      link.href = POWERAMP_STYLESHEET_HREF;
      link.setAttribute('data-theme-stylesheet', 'poweramp');
      d.head.appendChild(link);
    } else if (existing.disabled) {
      existing.disabled = false;
    }
    return true;
  }
  if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
  return false;
}

let initialized = false;
export function initPowerampStylesheetLoader(doc, win) {
  const d = doc || (typeof document !== 'undefined' ? document : null);
  const w = win || (typeof window !== 'undefined' ? window : null);
  if (!d || initialized) return syncPowerampStylesheet(d);
  initialized = true;
  syncPowerampStylesheet(d);
  const MO = (w && w.MutationObserver) || (typeof MutationObserver !== 'undefined' ? MutationObserver : null);
  if (MO) {
    const mo = new MO(() => { syncPowerampStylesheet(d); });
    mo.observe(d.documentElement, { attributes: true, attributeFilter: ['data-fairy-theme-kind'] });
  }
  return true;
}

// ESM 入口导入即完成初始化（app.js bundle 在 DOM 解析完成后执行）
if (typeof document !== 'undefined') initPowerampStylesheetLoader(document, typeof window !== 'undefined' ? window : undefined);
