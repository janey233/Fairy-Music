/* ==========================================================================
   Fairy Music — 一起听「临时分片中转」HTTP 客户端
   服务端只保存 AES-GCM 加密后的不透明分片，不接触房间密钥、平台账号或明文音频。
   约定端点（base 为网站根地址）：
     POST   {base}/v1/tg/{room}/sources                        JSON 创建/声明源
     PUT    {base}/v1/tg/{room}/sources/{sid}/chunks/{index}   上传加密分片（幂等）
     POST   {base}/v1/tg/{room}/sources/{sid}/complete         JSON 标记完整
     GET    {base}/v1/tg/{room}/sources/{sid}/head             JSON 查询进度
     GET    {base}/v1/tg/{room}/sources/{sid}/chunks/{index}   下载加密分片
     DELETE {base}/v1/tg/{room}/sources/{sid}                  删除源
   ========================================================================== */

const te = new TextEncoder();
const td = new TextDecoder();
const keyCache = new Map();

export function normalizeRelayBase(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^https?:\/\//i.test(s)) return '';
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return (u.origin + u.pathname).replace(/\/+$/, '');
  } catch { return ''; }
}

async function importKey(secret) {
  const s = String(secret || '');
  if (!s) throw new Error('EMPTY_SECRET');
  if (keyCache.has(s)) return keyCache.get(s);
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (!subtle) throw new Error('WEBCRYPTO_UNAVAILABLE');
  const digest = new Uint8Array(await subtle.digest('SHA-256', te.encode(s)));
  const key = await subtle.importKey('raw', digest, 'AES-GCM', false, ['encrypt', 'decrypt']);
  if (keyCache.size > 16) keyCache.delete(keyCache.keys().next().value);
  keyCache.set(s, key);
  return key;
}

export function createTogetherRelay(deps) {
  const d = deps || {};
  const fetchImpl = (...args) => (typeof d.fetch === 'function' ? d.fetch(...args) : fetch(...args));
  const baseUrl = () => normalizeRelayBase(typeof d.getBaseUrl === 'function' ? d.getBaseUrl() : d.baseUrl);
  const enabled = () => !!baseUrl();
  const TIMEOUT_MS = Math.max(1500, Number(d.timeoutMs) || 10000);
  const fetchT = async (url, opts) => {
    const AC = typeof d.AbortController === 'function' ? d.AbortController : (typeof globalThis.AbortController === 'function' ? globalThis.AbortController : null);
    if (!AC) return fetchImpl(url, opts || {});
    const ac = new AC();
    let timer = 0;
    const abortP = new Promise((_, reject) => {
      timer = setTimeout(() => {
        try { ac.abort(); } catch { /* ignore */ }
        reject(new Error('relay-timeout'));
      }, TIMEOUT_MS);
    });
    try {
      return await Promise.race([fetchImpl(url, Object.assign({}, opts || {}, { signal: ac.signal })), abortP]);
    } finally {
      clearTimeout(timer);
    }
  };

  const sourcePath = (base, room, sid) => {
    const b = normalizeRelayBase(base) || baseUrl();
    return `${b}/v1/tg/${encodeURIComponent(String(room || ''))}/sources/${encodeURIComponent(String(sid || ''))}`;
  };
  const rootPath = (base, room) => {
    const b = normalizeRelayBase(base) || baseUrl();
    return `${b}/v1/tg/${encodeURIComponent(String(room || ''))}/sources`;
  };

  async function sealBytes(bytes, secret) {
    const subtle = globalThis.crypto && globalThis.crypto.subtle;
    if (!subtle) throw new Error('WEBCRYPTO_UNAVAILABLE');
    const key = await importKey(secret);
    const iv = new Uint8Array(12);
    globalThis.crypto.getRandomValues(iv);
    const src = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
    const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, src));
    const out = new Uint8Array(1 + iv.byteLength + ct.byteLength);
    out[0] = 1;
    out.set(iv, 1);
    out.set(ct, 1 + iv.byteLength);
    return out;
  }

  async function openBytes(buf, secret) {
    const subtle = globalThis.crypto && globalThis.crypto.subtle;
    if (!subtle) throw new Error('WEBCRYPTO_UNAVAILABLE');
    const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf || 0);
    if (u8.byteLength < 1 + 12 + 16 || u8[0] !== 1) throw new Error('BAD_ENVELOPE');
    const key = await importKey(secret);
    const iv = u8.subarray(1, 13);
    const ct = u8.subarray(13);
    try {
      const pt = await subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
      return new Uint8Array(pt);
    } catch { throw new Error('BAD_CIPHER'); }
  }

  async function beginHost({ room, sid, meta, base }) {
    const b = normalizeRelayBase(base) || baseUrl();
    if (!b) throw new Error('RELAY_NOT_CONFIGURED');
    const res = await fetchT(rootPath(b, room), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.assign({ sid: String(sid || '') }, meta || {})),
    });
    if (!res || !res.ok) throw new Error('relay-http-' + (res ? res.status : 0));
    return { sid: String(sid || ''), base: b };
  }

  async function putChunk({ room, sid, index, bytes, secret, base }) {
    const body = await sealBytes(bytes, secret);
    const res = await fetchT(sourcePath(base, room, sid) + '/chunks/' + encodeURIComponent(String(index)), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream' },
      body,
    });
    if (!res || !res.ok) throw new Error('relay-http-' + (res ? res.status : 0));
    return true;
  }

  async function completeHost({ room, sid, chunks, base }) {
    const res = await fetchT(sourcePath(base, room, sid) + '/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chunks: Math.max(0, Number(chunks) || 0) }),
    });
    if (!res || !res.ok) throw new Error('relay-http-' + (res ? res.status : 0));
    return true;
  }

  async function head({ room, sid, base }) {
    const res = await fetchT(sourcePath(base, room, sid) + '/head', { cache: 'no-store' });
    if (!res || !res.ok) return null;
    try { return await res.json(); } catch { return null; }
  }

  async function getChunk({ room, sid, index, secret, base }) {
    const res = await fetchT(sourcePath(base, room, sid) + '/chunks/' + encodeURIComponent(String(index)), { cache: 'no-store' });
    if (!res || res.status === 404 || res.status === 204) return null;
    if (!res.ok) throw new Error('relay-http-' + res.status);
    const ab = await res.arrayBuffer();
    if (!ab || !ab.byteLength) return null;
    const out = await openBytes(new Uint8Array(ab), secret);
    return out && out.byteLength ? out : null;
  }

  async function remove({ room, sid, base }) {
    try {
      const res = await fetchT(sourcePath(base, room, sid), { method: 'DELETE' });
      return !!(res && res.ok);
    } catch { return false; }
  }

  return {
    enabled, baseUrl, beginHost, putChunk, completeHost, head, getChunk, remove,
    sealBytes, openBytes, _rootPath: rootPath, _sourcePath: sourcePath,
  };
}
