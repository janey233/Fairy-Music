/* 多语言词典切换（6.10.0）
 * - 简体中文 zh-CN 为原生界面文本（内置，零下载）。
 * - 繁体中文 / English / 日本語 / 한국어 / Español / Français 由用户主动下载语言包。
 * - 只精确替换词典命中的 UI 文本节点；WeakMap 保留原文以便无损切回简体中文。
 * - 不触碰歌词、曲名、用户歌单名等内容文本；MutationObserver 节流到 1s 内最多一次。
 */
export const I18N_LANGS = [
  { code: 'zh-CN', label: '简体中文', sub: '内置语言包', builtin: true },
  { code: 'zh-TW', label: '繁體中文', sub: '繁體 · 需下载语言包', builtin: false },
  { code: 'en-US', label: 'English', sub: 'English · Download pack', builtin: false },
  { code: 'ja-JP', label: '日本語', sub: 'にほんご · 言語パック', builtin: false },
  { code: 'ko-KR', label: '한국어', sub: '한국어 · 언어 팩', builtin: false },
  { code: 'es-ES', label: 'Español', sub: 'Español · Paquete de idioma', builtin: false },
  { code: 'fr-FR', label: 'Français', sub: 'Français · Pack de langue', builtin: false },
];

const SCOPED_CONTAINERS = [
  '#sidebar', '#topbar', '.page-head', '.set-group', '.segmented',
  '.tg-dialog', '.empty-state', '.modal-head', '.fav-head-actions',
];

const origNodes = new WeakMap(); // Text node -> original string
const origAttrs = new WeakMap(); // Element -> { title?, placeholder?, ariaLabel? }

export function createI18n({ api, onLangChange, toast }) {
  let currentLang = 'zh-CN';
  let dict = Object.create(null);
  let applying = false;
  let obs = null;
  let timer = 0;
  let lastRunAt = 0;
  const downloadedCache = new Map();

  function translateText(str) {
    if (!str || currentLang === 'zh-CN' || !dict) return str;
    const key = String(str).trim();
    if (!key || key.length > 90 || key.includes('\n')) return str;
    if (Object.prototype.hasOwnProperty.call(dict, key)) {
      const prefix = str.match(/^\s*/)[0];
      const suffix = str.match(/\s*$/)[0];
      return prefix + dict[key] + suffix;
    }
    return str;
  }

  function walkTextNodes(root, restore) {
    const seen = new Set();
    for (const sel of SCOPED_CONTAINERS) {
      const els = root.querySelectorAll ? root.querySelectorAll(sel) : [];
      for (const el of els) {
        if (seen.has(el)) continue;
        seen.add(el);
        for (const child of el.childNodes) {
          if (child.nodeType === Node.TEXT_NODE) {
            const raw = child.nodeValue || '';
            if (restore) {
              const orig = origNodes.get(child);
              if (orig !== undefined && raw !== orig) child.nodeValue = orig;
            } else {
              if (!origNodes.has(child) && raw.trim()) origNodes.set(child, raw);
              const orig = origNodes.get(child);
              const next = translateText(orig !== undefined ? orig : raw);
              if (next !== raw) child.nodeValue = next;
            }
          }
        }
        // 常见按钮图标旁的 <span> 文本与属性提示
        if (el.children && el.children.length) {
          for (const sub of el.querySelectorAll('span, b, button, a, h1, h2, .set-title')) {
            if (sub.classList.contains('lyric-line') || sub.classList.contains('lrc-text') || sub.classList.contains('src-pill')) continue;
            if (sub.closest('.lyric-line, .lrc-text, .song-title, .tr-main, .np-title')) continue;
            for (const child of sub.childNodes) {
              if (child.nodeType !== Node.TEXT_NODE) continue;
              const raw = child.nodeValue || '';
              if (restore) {
                const orig = origNodes.get(child);
                if (orig !== undefined && raw !== orig) child.nodeValue = orig;
              } else {
                if (!origNodes.has(child) && raw.trim()) origNodes.set(child, raw);
                const orig = origNodes.get(child);
                const next = translateText(orig !== undefined ? orig : raw);
                if (next !== raw) child.nodeValue = next;
              }
            }
          }
        }
        for (const attr of ['title', 'placeholder', 'aria-label']) {
          const val = el.getAttribute(attr);
          if (restore) {
            const saved = origAttrs.get(el);
            if (saved && saved[attr] !== undefined && val !== saved[attr]) el.setAttribute(attr, saved[attr]);
          } else if (val) {
            let saved = origAttrs.get(el);
            if (!saved) { saved = {}; origAttrs.set(el, saved); }
            if (saved[attr] === undefined) saved[attr] = val;
            const next = translateText(saved[attr]);
            if (next !== val) el.setAttribute(attr, next);
          }
        }
      }
    }
  }

  function scheduleApply(delay = 350) {
    if (currentLang === 'zh-CN') return;
    if (timer) return;
    timer = setTimeout(() => {
      timer = 0;
      const now = Date.now();
      if (now - lastRunAt < 800) { scheduleApply(850); return; }
      lastRunAt = now;
      applyDom(false);
    }, delay);
  }

  function applyDom(restore) {
    if (applying) return;
    applying = true;
    try {
      walkTextNodes(document, restore || currentLang === 'zh-CN');
      document.documentElement.lang = currentLang;
    } finally {
      applying = false;
    }
  }

  function ensureObserver() {
    if (obs) return;
    try {
      obs = new MutationObserver((muts) => {
        if (applying || currentLang === 'zh-CN') return;
        for (let i = 0; i < muts.length; i++) {
          if (muts[i].addedNodes && muts[i].addedNodes.length) { scheduleApply(600); return; }
        }
      });
      obs.observe(document.body, { childList: true, subtree: true });
    } catch { /* ignore */ }
  }

  async function apply(lang, opts = {}) {
    const target = I18N_LANGS.some((l) => l.code === lang) ? lang : 'zh-CN';
    if (target === 'zh-CN') {
      currentLang = 'zh-CN';
      dict = Object.create(null);
      applyDom(true);
      try { onLangChange && onLangChange('zh-CN'); } catch { /* ignore */ }
      return { ok: true, lang: 'zh-CN' };
    }
    let nextDict = downloadedCache.get(target);
    if (!nextDict) {
      try {
        const r = await api.v610.i18nLoad(target);
        if (r && r.ok && r.pack && r.pack.dict && Object.keys(r.pack.dict).length) {
          nextDict = r.pack.dict;
          downloadedCache.set(target, nextDict);
        }
      } catch { /* ignore */ }
    }
    if (!nextDict && opts.allowDownload !== false) {
      try {
        const r = await api.v610.i18nFetch(target);
        if (r && r.ok && r.dict) {
          nextDict = r.dict;
          downloadedCache.set(target, nextDict);
        }
      } catch { /* ignore */ }
    }
    if (!nextDict) {
      if (opts.toast !== false && toast) toast('该语言包尚未下载，请先在「语言」中点击下载', 'info', null, 2600);
      return { ok: false, error: 'pack not downloaded' };
    }
    dict = nextDict;
    currentLang = target;
    ensureObserver();
    applyDom(false);
    try { onLangChange && onLangChange(currentLang); } catch { /* ignore */ }
    return { ok: true, lang: currentLang };
  }

  async function download(lang) {
    const r = await api.v610.i18nFetch(lang);
    if (r && r.ok && r.dict) downloadedCache.set(lang, r.dict);
    return r || { ok: false };
  }

  return {
    apply,
    download,
    translateText,
    scheduleApply,
    current: () => currentLang,
  };
}
