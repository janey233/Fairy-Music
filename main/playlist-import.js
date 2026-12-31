"use strict";
/**
 * 多平台歌单链接 / 分享文案解析（纯函数，桌面渲染层与 Node 单测共用）
 * 支持网易云、QQ音乐、酷狗、哔哩哔哩；支持分享文本中夹杂的链接。
 */

function extractUrls(text) {
  const s = String(text || '');
  const urls = s.match(/https?:\/\/[^\s"'<>（）()【】\[\]，,。]+/gi) || [];
  return urls.map((u) => u.replace(/[.!！?？;；:：]+$/g, ''));
}

function queryParam(u, key) {
  // 同时兼容普通 query 与 hash 内嵌 query（网易云 #/playlist?id=xxx）
  const q = (u.query && u.query.get(key)) || null;
  if (q) return q;
  try {
    const raw = new URL(u.href);
    if (raw.hash.includes('?')) {
      const hq = new URLSearchParams(raw.hash.split('?')[1]);
      if (hq.get(key)) return hq.get(key);
    }
    if (raw.searchParams.get(key)) return raw.searchParams.get(key);
  } catch { /* ignore */ }
  return null;
}

function isShortPlaylistUrl(url) {
  return /https?:\/\/(163cn\.tv|c\.y\.qq\.com|m\.kugou\.com|b23\.tv)\b/i.test(String(url || ''));
}

function parsePlaylistLink(text, fallbackPlatform = '') {
  const urls = extractUrls(text);
  for (const uStr of urls) {
    let u;
    try { u = new URL(uStr); } catch { continue; }
    const host = u.hostname.toLowerCase();
    const full = u.pathname + u.search + u.hash;

    // 短链需先跟随重定向展开
    if (isShortPlaylistUrl(uStr) && !/playlist|id=|ml\d+|single/.test(full)) {
      return { ok: true, needsExpand: true, expandUrl: uStr };
    }

    if (host.includes('music.163.com') || host === '163cn.tv') {
      let m = full.match(/playlist[/?=]+(\d{3,})/i);
      if (!m) m = full.match(/[?&#]id=(\d{3,})/i);
      if (!m && queryParam(u, 'id')) m = [null, queryParam(u, 'id')];
      if (m && /playlist/i.test(full) || (m && /music\.163\.com/.test(host) && /[?&#]id=/.test(full) && !/song|album|artist|mv/i.test(full))) {
        return { ok: true, platform: 'netease', id: String(m[1]), canonicalUrl: `https://music.163.com/playlist?id=${m[1]}` };
      }
    }

    if (host.endsWith('qq.com')) {
      let m = full.match(/playlist\/(\d{4,})/i);
      if (!m) m = full.match(/[?&#]id=(\d{4,})/i);
      if (m && !/album|singer|mv|songDetail|play_song/i.test(full)) {
        return { ok: true, platform: 'qq', id: String(m[1]), canonicalUrl: `https://y.qq.com/n/ryqq/playlist/${m[1]}` };
      }
    }

    if (host.includes('kugou.com')) {
      let m = full.match(/special\/single\/(\d+)\.html/i) || full.match(/slist\/(\d+)/i) || full.match(/playlist\/(\d+)/i) || full.match(/[?&#](?:id|globalSpecialId)=(\d+)/i);
      if (m) return { ok: true, platform: 'kugou', id: String(m[1]), canonicalUrl: `https://www.kugou.com/yy/special/single/${m[1]}.html` };
    }

    if (host.includes('bilibili.com') || host === 'b23.tv') {
      let m = full.match(/ml(\d{4,})/i) || full.match(/[?&#]fid=(\d{3,})/i);
      if (m) return { ok: true, platform: 'bilibili', id: 'ml' + String(m[1]).replace(/^ml/i, ''), canonicalUrl: `https://www.bilibili.com/medialist/play/${m[1].startsWith('ml') || m[1].startsWith('ML') ? m[1] : 'ml' + m[1]}` };
    }
  }

  // 纯数字 ID + 用户选择的平台兜底
  const plain = String(text || '').trim().match(/^(?:id\s*[:=]\s*)?(\d{4,})$/i);
  if (plain && ['netease', 'qq', 'kugou'].includes(fallbackPlatform)) {
    return { ok: true, platform: fallbackPlatform, id: plain[1], canonicalUrl: '' };
  }
  return { ok: false, error: '未识别到支持的歌单链接，请粘贴网易云 / QQ音乐 / 酷狗 / B站 的歌单链接' };
}

module.exports = { parsePlaylistLink, isShortPlaylistUrl };
