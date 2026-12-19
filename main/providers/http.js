'use strict';

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

/**
 * 发起 HTTP 请求并返回文本
 */
async function request(url, { method = 'GET', headers = {}, body, timeout = 15000, redirect = 'follow' } = {}) {
  const res = await fetch(url, {
    method,
    headers: { 'User-Agent': DEFAULT_UA, ...headers },
    body,
    redirect,
    signal: AbortSignal.timeout(timeout),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, url: res.url };
}

/**
 * 发起请求并返回原始字节（用于加密接口等二进制响应）
 */
async function requestBuffer(url, { method = 'GET', headers = {}, body, timeout = 15000, redirect = 'follow' } = {}) {
  const res = await fetch(url, {
    method,
    headers: { 'User-Agent': DEFAULT_UA, ...headers },
    body,
    redirect,
    signal: AbortSignal.timeout(timeout),
  });
  const buf = Buffer.from(await res.arrayBuffer());
  return { status: res.status, headers: res.headers, buffer: buf, url: res.url };
}

/**
 * 发起请求并解析 JSON（失败时抛出带中文说明的 HttpError）
 */
async function json(url, opts = {}) {
  const r = await request(url, opts);
  let data = null;
  try {
    data = JSON.parse(r.text);
  } catch {
    throw new HttpError(r.status, `接口返回异常（${url.split('?')[0].replace(/^https?:\/\//, '')}）`);
  }
  if (r.status >= 400) throw new HttpError(r.status, `请求失败（HTTP ${r.status}）`);
  return data;
}

module.exports = { DEFAULT_UA, HttpError, request, requestBuffer, json };