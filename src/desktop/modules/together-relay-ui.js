/* 一起听「音源中转站」设置入口：读写 settings.tgRelayUrl，无配置时中转关闭、不影响直连与实时流。 */
import { normalizeRelayBase } from './together-relay.js';

export function createTogetherRelayUi(deps) {
  const d = deps || {};
  const get = () => (typeof d.getUrl === 'function' ? String(d.getUrl() || '') : '');
  const tip = (msg) => { try { if (typeof d.toast === 'function') d.toast(msg); } catch { /* ignore */ } };

  function render() {
    const input = document.getElementById('setTgRelayUrl');
    const stateEl = document.getElementById('setTgRelayState');
    const saved = get();
    const norm = normalizeRelayBase(saved);
    if (input && document.activeElement !== input) input.value = saved || '';
    if (stateEl) stateEl.textContent = norm ? '已开启' : '未配置';
  }

  function save(raw) {
    const text = String(raw == null ? '' : raw).trim();
    const norm = normalizeRelayBase(text);
    if (text && !norm) { tip('中转站地址无效，请填写 http:// 或 https:// 地址'); return Promise.resolve(false); }
    let out;
    try { out = typeof d.setUrl === 'function' ? d.setUrl(norm) : null; } catch { out = null; }
    return Promise.resolve(out).catch(() => {}).then(() => {
      render();
      tip(norm ? '已保存一起听音源中转站' : '已关闭一起听音源中转');
      return true;
    });
  }

  function bind() {
    const input = document.getElementById('setTgRelayUrl');
    const saveBtn = document.getElementById('setTgRelaySave');
    const clearBtn = document.getElementById('setTgRelayClear');
    if (saveBtn) saveBtn.addEventListener('click', () => { void save(input ? input.value : ''); });
    if (clearBtn) clearBtn.addEventListener('click', () => { if (input) input.value = ''; void save(''); });
    if (input) input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); void save(input.value); } });
    render();
  }

  return { render, bind, save };
}
