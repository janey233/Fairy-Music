'use strict';

/**
 * 网易云音乐 weapi 加密（AES-128-CBC 双层 + RSA 无填充）
 * 与公开的 Web 端登录 / 接口加密方式一致，仅用于本地客户端访问用户自己的账号数据。
 */
const crypto = require('node:crypto');
const { DEFAULT_UA } = require('./http');

const IV = Buffer.from('0102030405060708');
const PRESET_KEY = '0CoJUm6Qyw8W8jud';
const BASE62 = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const MODULUS = BigInt(
  '0x00e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b725152b3ab17a876aea8a5aa76d2e417629ec4ee341f56135fccf695280104e0312ecbda92557c93870114af6c9d05c4f7f0c3685b7a46bee255932575cce10b424d813cfe4875d3e82047b97ddef52741d546b8e289dc6935b3ece0462db0a22b8e7'
);
const EXPONENT = 0x10001n;

function aesEncrypt(text, key) {
  const cipher = crypto.createCipheriv('aes-128-cbc', Buffer.from(key), IV);
  return Buffer.concat([cipher.update(Buffer.from(text)), cipher.final()]).toString('base64');
}

function modPow(base, exp, mod) {
  let result = 1n;
  let b = base % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return result;
}

function randomSecret() {
  let out = '';
  const bytes = crypto.randomBytes(16);
  for (let i = 0; i < 16; i++) out += BASE62[bytes[i] % 62];
  return out;
}

function weapiBody(data) {
  const text = JSON.stringify(data || {});
  const secret = randomSecret();
  const params = aesEncrypt(aesEncrypt(text, PRESET_KEY), secret);
  let num = 0n;
  for (const byte of Buffer.from(secret).reverse()) num = (num << 8n) | BigInt(byte);
  const encSecKey = modPow(num, EXPONENT, MODULUS).toString(16).padStart(256, '0');
  return new URLSearchParams({ params, encSecKey }).toString();
}

/**
 * POST 到 https://music.163.com/weapi<path>
 * @param {string} path 例如 '/login/qrcode/unikey'（不含 /weapi 前缀）
 */
async function weapi(path, data = {}, cookie = '', extra = {}) {
  const body = weapiBody({ ...data, csrf_token: extra.csrf || '' });
  const res = await fetch('https://music.163.com/weapi' + path, {
    method: 'POST',
    headers: {
      'User-Agent': DEFAULT_UA,
      Referer: 'https://music.163.com/',
      Origin: 'https://music.163.com',
      'Content-Type': 'application/x-www-form-urlencoded',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body,
    signal: AbortSignal.timeout(extra.timeout || 15000),
  });
  const text = await res.text();
  // 记录最近一次响应的 Set-Cookie：扫码登录 803 有时只在响应头里下发 MUSIC_U，而不放在 JSON 的 cookie 字段
  try {
    weapi.lastSetCookie = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  } catch {
    weapi.lastSetCookie = [];
  }
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error('网易云接口返回异常');
  }
  if (json && json.code && ![200, 800, 801, 802, 803].includes(json.code) && json.code !== 200) {
    // 保留业务错误码，由调用方按 code 处理（如 301 未登录、-460 风控）
  }
  return json;
}

/* ---------------- eapi（AES-128-ECB，用于智能播放等新接口） ---------------- */
const EAPI_KEY = Buffer.from('e82ckenh8dichen8');

function eapiEncrypt(apiUrl, data) {
  const text = JSON.stringify(data || {});
  const digest = crypto.createHash('md5').update(`nobody${apiUrl}use${text}md5forencrypt`).digest('hex');
  const raw = `${apiUrl}-36cd479b6b5-${text}-36cd479b6b5-${digest}`;
  const cipher = crypto.createCipheriv('aes-128-ecb', EAPI_KEY, null);
  return Buffer.concat([cipher.update(raw, 'utf8'), cipher.final()]).toString('hex').toUpperCase();
}

/**
 * POST 到 https://music.163.com/eapi<path>
 * @param {string} path 例如 '/playmode/intelligence/list'（不含 /eapi 前缀）
 */
async function eapi(path, data = {}, cookie = '', extra = {}) {
  const params = eapiEncrypt('/api' + path, data);
  const res = await fetch('https://music.163.com/eapi' + path, {
    method: 'POST',
    headers: {
      'User-Agent': DEFAULT_UA,
      Referer: 'https://music.163.com/',
      Origin: 'https://music.163.com',
      'Content-Type': 'application/x-www-form-urlencoded',
      Cookie: `${cookie ? cookie + '; ' : ''}os=pc`,
    },
    body: new URLSearchParams({ params }).toString(),
    signal: AbortSignal.timeout(extra.timeout || 15000),
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('网易云接口返回异常');
  }
}

module.exports = { weapi, weapiBody, eapi };