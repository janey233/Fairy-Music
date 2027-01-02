/* 一起听「自建穿透」设置入口：读写 settings.tgCustomIceUrl / User / Cred，仅允许 stun:/turns: 地址。 */
export function normalizeCustomIceInput(urlsRaw, userRaw, credRaw) {
  const list = [];
  const seen = new Set();
  for (const part of String(urlsRaw == null ? '' : urlsRaw).split(/[\n,;]+/)) {
    const u = part.trim();
    if (!u) continue;
    if (!/^(?:stuns?|turns?):\S+$/i.test(u)) return { ok: false, reason: '地址需以 stun: / turns: 开头，每行一个' };
    if (seen.has(u)) continue;
    seen.add(u);
    list.push(u);
    if (list.length > 8) return { ok: false, reason: '最多填写 8 个 STUN / TURN 地址' };
  }
  if (!list.length) return { ok: true, urls: '', username: '', credential: '', hasTurn: false, empty: true };
  const username = String(userRaw == null ? '' : userRaw).trim().slice(0, 200);
  const credential = String(credRaw == null ? '' : credRaw).trim().slice(0, 200);
  const hasTurn = list.some((u) => /^turns?:/i.test(u));
  if (hasTurn && (!username || !credential)) return { ok: false, reason: 'TURN / TURNS 地址需要同时填写用户名和密码' };
  return { ok: true, urls: list.join('\n'), username, credential, hasTurn, empty: false };
}

export function createTogetherIceUi(deps) {
  const d = deps || {};
  const getValues = () => {
    try {
      const v = typeof d.getValues === 'function' ? d.getValues() : null;
      return v && typeof v === 'object' ? v : {};
    } catch { return {}; }
  };
  const tip = (msg) => { try { if (typeof d.toast === 'function') d.toast(msg); } catch { /* ignore */ } };

  function render() {
    const v = getValues();
    const urls = document.getElementById('setTgIceUrl');
    const user = document.getElementById('setTgIceUser');
    const cred = document.getElementById('setTgIceCred');
    const stateEl = document.getElementById('setTgIceState');
    if (urls && document.activeElement !== urls) urls.value = v.urls || '';
    if (user && document.activeElement !== user) user.value = v.username || '';
    if (cred && document.activeElement !== cred) cred.value = v.credential || '';
    const parsed = normalizeCustomIceInput(v.urls || '', v.username || '', v.credential || '');
    if (stateEl) {
      if (!String(v.urls || '').trim()) stateEl.textContent = '未配置';
      else if (!parsed.ok) stateEl.textContent = '配置不完整';
      else stateEl.textContent = parsed.hasTurn ? '自建 STUN / TURN · 已启用' : '自建 STUN · 已启用';
    }
  }

  function save(raw) {
    const parsed = normalizeCustomIceInput(raw && raw.urls, raw && raw.username, raw && raw.credential);
    if (!parsed.ok) { tip(parsed.reason); return Promise.resolve(false); }
    let out;
    try {
      out = typeof d.setValues === 'function'
        ? d.setValues({ tgCustomIceUrl: parsed.urls, tgCustomIceUser: parsed.username, tgCustomIceCred: parsed.credential })
        : null;
    } catch { out = null; }
    return Promise.resolve(out).catch(() => {}).then(() => {
      render();
      if (parsed.empty) tip('已关闭自建穿透，改用默认中继');
      else if (parsed.hasTurn) tip('已保存自建 STUN / TURN，新连接优先使用');
      else tip('已保存自建 STUN，新连接优先使用');
      return true;
    });
  }

  function bind() {
    const urls = document.getElementById('setTgIceUrl');
    const user = document.getElementById('setTgIceUser');
    const cred = document.getElementById('setTgIceCred');
    const saveBtn = document.getElementById('setTgIceSave');
    const clearBtn = document.getElementById('setTgIceClear');
    const readInputs = () => ({
      urls: urls ? urls.value : '',
      username: user ? user.value : '',
      credential: cred ? cred.value : '',
    });
    if (saveBtn) saveBtn.addEventListener('click', () => { void save(readInputs()); });
    if (clearBtn) clearBtn.addEventListener('click', () => {
      if (urls) urls.value = '';
      if (user) user.value = '';
      if (cred) cred.value = '';
      void save({ urls: '', username: '', credential: '' });
    });
    for (const el of [urls, user, cred]) {
      if (!el) continue;
      el.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && el.tagName !== 'TEXTAREA') { ev.preventDefault(); void save(readInputs()); } });
    }
    render();
  }

  return { render, bind, save };
}
