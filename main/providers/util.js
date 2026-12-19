'use strict';

class ProviderError extends Error {
  /**
   * @param {'VIP'|'FAIL'|'NOT_FOUND'} code
   * @param {string} message 面向用户的中文提示
   */
  constructor(code, message) {
    super(message);
    this.name = 'ProviderError';
    this.code = code;
  }
}

/** HTML 实体解码（B 站标题、QQ 歌词等会带实体） */
function decodeEntities(input = '') {
  return String(input)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

/** 去掉 HTML 标签并解码实体 */
function stripTags(input = '') {
  return decodeEntities(String(input).replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
}

/** 统一封面地址：补全协议、http 升级 https、按需带尺寸参数 */
function normalizeCover(url = '', sizeParam = '') {
  if (!url) return '';
  let u = String(url).trim();
  if (u.startsWith('//')) u = 'https:' + u;
  if (u.startsWith('http://')) u = 'https://' + u.slice(7);
  if (sizeParam && !u.includes('?')) u += sizeParam;
  // v5.38.1：酷狗封面地址带 {size} 占位符，不替换会拿到 18KB 的默认占位图
  if (/\{size\}/i.test(u)) u = u.replace(/\{size\}/gi, '400');
  return u;
}

module.exports = { ProviderError, decodeEntities, stripTags, normalizeCover };