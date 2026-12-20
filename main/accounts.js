'use strict';

/**
 * 平台账号中心：扫码 / Cookie 关联、个人信息、个人歌单读取。
 * 凭证明文保存在本机用户数据目录（sona-db.json），仅用于访问对应平台的官方接口。
 */
const crypto = require('node:crypto');
const { weapi } = require('./providers/netease-crypto');
const { request, requestBuffer, json, DEFAULT_UA } = require('./providers/http');
const neteaseP = require('./providers/netease');
const qqP = require('./providers/qq');
const kugouP = require('./providers/kugou');
const biliP = require('./providers/bilibili');
/* v5.40：新增平台 */
const qishuiP = require('./providers/qishui');
const youtubeP = require('./providers/youtube');
const spotifyP = require('./providers/spotify');
const appleP = require('./providers/apple');
const ALL_PLATFORMS = ['netease', 'qq', 'kugou', 'bilibili', 'qishui', 'youtube', 'spotify', 'apple'];
// 支持「每日推荐」的平台（汽水音乐走听歌偏好推荐流；YouTube/Spotify/Apple 仅搜索与试听）
const DAILY_PLATFORMS = ['netease', 'qq', 'kugou', 'bilibili', 'qishui'];
const { mapSong: mapNetease } = neteaseP;
const { mapSong: mapQQ, parseCookie: parseQQCookie, hash33 } = qqP;
const { parseCookie: parseKugouCookie } = kugouP;

const BILI_HEADERS = { Referer: 'https://www.bilibili.com/', Origin: 'https://www.bilibili.com' };

function parseSetCookies(list = []) {
  const map = {};
  for (const line of list) {
    const first = String(line).split(';')[0];
    const i = first.indexOf('=');
    if (i > 0) map[first.slice(0, i).trim()] = first.slice(i + 1).trim();
  }
  return map;
}

function cookieHeaderFromMap(map) {
  return Object.entries(map)
    .filter(([, v]) => v !== '')
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function maskUid(uid) {
  const s = String(uid || '');
  if (s.length <= 4) return s;
  return `${s.slice(0, 2)}***${s.slice(-2)}`;
}

/** 本地日期 YYYY-MM-DD（每日推荐按自然日缓存，过零点自动换新） */
function localDay(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function fmtKugouDate(s) {
  const m = String(s || '').match(/^(\d{4})(\d{2})(\d{2})$/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : localDay();
}

/* ---------------- 平台「喜欢 / 收藏」通用助手 ---------------- */
const md5hex = (s) => crypto.createHash('md5').update(String(s)).digest('hex');

/** 酷狗云歌单服务加密：RSA(PKCS1 v1.5) 会话串 + AES-128-CBC 请求/响应体 */
const KG_CLOUD_PUB = `-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDIAG7QOELSYoIJvTFJhMpe1s/gbjDJX51HBNnEl5HXqTW6lQ7LC8jr9fWZTwusknp+sVGzwd40MwP6U5yDE27M/X1+UR4tvOGOqp94TJtQ1EPnWGWXngpeIW5GxoQGao1rmYWAu6oi1z9XkChrsUdC6DJE5E221wf/4WLFxwAtRQIDAQAB
-----END PUBLIC KEY-----`;

function b64urlDecode(s) {
  const pad = s.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(pad + '='.repeat((4 - (pad.length % 4)) % 4), 'base64');
}

/** 把平台接口返回的 id 列表（数组 / 逗号字符串）整理成 Set */
function idSetFrom(v) {
  const out = new Set();
  if (!v) return out;
  if (Array.isArray(v)) {
    for (const x of v) {
      const s = typeof x === 'object' ? (x.id || x.mid || x.hash || '') : x;
      if (s !== '' && s != null) out.add(String(s));
    }
    return out;
  }
  for (const p of String(v).split(',')) {
    const s = p.trim();
    if (s) out.add(s);
  }
  return out;
}

function platformOf(song) {
  if (!song) return '';
  if (song.platform) return String(song.platform);
  const uid = String(song.uid || '');
  const i = uid.indexOf(':');
  return i > 0 ? uid.slice(0, i) : '';
}

function songPlatformId(song) {
  if (!song) return '';
  const raw = String(song.id || '').trim();
  if (raw) return raw;
  const uid = String(song.uid || '');
  const i = uid.indexOf(':');
  return i > 0 ? uid.slice(i + 1) : '';
}

/* ---------------- v5.33：首页 / 猜你喜欢 用到的确定性洗牌（同一天结果稳定，跨天自动换） ---------------- */
function dayRand(seedStr) {
  let h = 2166136261;
  const str = String(seedStr || '');
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return function rand() {
    h += 0x6d2b79f5;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function seededShuffle(arr, seedStr) {
  const list = (arr || []).slice();
  const rnd = dayRand(seedStr);
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const t = list[i];
    list[i] = list[j];
    list[j] = t;
  }
  return list;
}

class Accounts {
  /**
   * @param {import('./store').Store} store
   * @param {(statuses: object) => void} onChange
   */
  constructor(store, onChange, opts = {}) {
    this.store = store;
    this.onChange = onChange || (() => {});
    this.governor = opts.governor || null;
    this.qr = new Map();
    this._recCache = new Map();
    this._likeCache = new Map();
    // v5.26：歌单歌曲内存缓存（按平台 + 账号 + 歌单 + 分页），加速再次进入歌单
    this._plCache = new Map();
    this._plInflight = new Map();
    // v5.50：歌单卡片后层歌曲封面预览（只缓存封面 URL，轻量）
    this._plPreviewCache = new Map();
    this._plPreviewInflight = new Map();
    // v5.51：封面缩略图签名缓存（8×8 缩略图，用于识别同系列 / 几乎相同的封面）
    this._coverSigCache = new Map();
    this._refreshNeteaseProfileSoon();
  }

  /** 启动后在后台刷新一次网易云账号资料：确认黑胶 VIP / SVIP 等级（旧版本保存的数据里等级与 svip 字段可能不准） */
  _refreshNeteaseProfileSoon() {
    const ne = this._all().netease;
    if (!ne || !ne.loggedIn || !ne.cookie) return;
    const cookie = ne.cookie;
    setTimeout(async () => {
      try {
        const info = await this._neProfile(cookie);
        if (!info) return;
        const cur = this._all().netease;
        if (!cur || !cur.loggedIn || cur.cookie !== cookie) return;
        const changed = ['uid', 'nickname', 'avatar', 'vip', 'svip', 'vipLabel'].some((k) => (cur[k] || '') !== (info[k] || ''));
        if (!changed) return;
        this._set('netease', { ...cur, ...info, updatedAt: cur.updatedAt || Date.now() });
      } catch { /* 刷新失败保留原资料 */ }
    }, 1200);
  }

  _all() {
    const a = this.store.get('accounts');
    return a && typeof a === 'object' ? a : {};
  }

  _set(platform, data) {
    this._clearPlCache(platform);
    const all = { ...this._all(), [platform]: data };
    this.store.set('accounts', all);
    this.store.saveNow();
    this.onChange(this.status());
  }

  _remove(platform) {
    this._clearPlCache(platform);
    const all = { ...this._all() };
    delete all[platform];
    for (const k of Array.from(this._likeCache.keys())) {
      if (k.startsWith(platform + ':')) this._likeCache.delete(k);
    }
    this.store.set('accounts', all);
    this.store.saveNow();
    this.onChange(this.status());
  }

  /** v5.61：资源偏忙时释放非必要的封面签名 / 预览 / 歌单缓存（当前打开的歌单由渲染层另外持有，不受影响） */
  trimMemoryCaches(level = 1) {
    try { this._plPreviewCache.clear(); this._plPreviewInflight.clear(); } catch { /* ignore */ }
    try { this._coverSigCache.clear(); } catch { /* ignore */ }
    if (level >= 3) {
      try { this._plCache.clear(); this._plInflight.clear(); } catch { /* ignore */ }
    } else {
      // 只清理较旧的歌单歌曲缓存，最近打开的歌单仍然秒回
      try {
        const keys = Array.from(this._plCache.keys());
        if (keys.length > 12) {
          for (const k of keys.slice(0, keys.length - 12)) this._plCache.delete(k);
        }
      } catch { /* ignore */ }
    }
  }

  /** 清掉某平台的歌单歌曲缓存（账号切换 / 退出 / 重新登录时） */
  _clearPlCache(platform) {
    const prefix = platform ? platform + ':' : '';
    for (const k of Array.from(this._plCache.keys())) {
      if (!prefix || k.startsWith(prefix)) this._plCache.delete(k);
    }
    for (const k of Array.from(this._plInflight.keys())) {
      if (!prefix || k.startsWith(prefix)) this._plInflight.delete(k);
    }
  }

  /** 后台低内存：按各平台「后台保持」开关释放主进程歌单缓存 */
  trimPlaylistCache(keepMap) {
    if (!keepMap || typeof keepMap !== 'object') {
      this._plCache.clear();
      return;
    }
    for (const k of Array.from(this._plCache.keys())) {
      const p = k.split(':')[0];
      if (keepMap[p] === false) this._plCache.delete(k);
    }
  }

  /** 当前账号的 Cookie（未登录返回空字符串），供 provider 播放 / 下载使用 */
  getCookie(platform) {
    const a = this._all()[platform];
    if (!a || !a.loggedIn) return '';
    return a.cookie || '';
  }

  /** 对外脱敏状态（不含 Cookie） */
  status() {
    const all = this._all();
    const out = {};
    for (const p of ALL_PLATFORMS) {
      const a = all[p];
      out[p] = a && a.loggedIn
        ? {
            platform: p,
            loggedIn: true,
            nickname: a.nickname || '',
            avatar: a.avatar || '',
            uid: a.uid || '',
            vip: !!a.vip,
            svip: !!a.svip,
            vipLabel: a.vipLabel || '',
            verified: a.verified !== false,
            updatedAt: a.updatedAt || 0,
          }
        : { platform: p, loggedIn: false };
    }
    return out;
  }

  /* ================================================================ 二维码 */
  async qrStart(platform) {
    if (platform === 'netease') return this._neQrStart();
    if (platform === 'bilibili') return this._biliQrStart();
    throw new Error('该平台不支持扫码登录');
  }

  async qrPoll(platform, key) {
    if (platform === 'netease') return this._neQrPoll(key);
    if (platform === 'bilibili') return this._biliQrPoll(key);
    throw new Error('该平台不支持扫码登录');
  }

  /* ------------------------------------------------------------ 网易云 */
  async _neQrStart() {
    const j = await weapi('/login/qrcode/unikey', { type: 1 }, '');
    if (!j || j.code !== 200 || !j.unikey) throw new Error('网易云二维码生成失败，请稍后重试');
    const key = j.unikey;
    this.qr.set('ne:' + key, { platform: 'netease', at: Date.now() });
    return { key, url: `https://music.163.com/login?codekey=${key}` };
  }

  /** 从响应头 Set-Cookie 里挑出登录相关字段拼成 Cookie 串（803 只在响应头下发凭证时使用） */
  _neCookieFromSetCookie(list) {
    const map = {};
    for (const line of list || []) {
      const first = String(line).split(';')[0];
      const i = first.indexOf('=');
      if (i > 0) map[first.slice(0, i).trim()] = first.slice(i + 1).trim();
    }
    const keep = ['MUSIC_U', 'MUSIC_A', 'MUSIC_R_U', '__csrf', '__remember_me', 'NMTID', 'WEVNSM', 'os', 'mode', 'info', 'JSESSIONID-WYYY'];
    const picked = {};
    for (const k of keep) if (map[k]) picked[k] = map[k];
    return cookieHeaderFromMap(picked);
  }

  async _neQrPoll(key) {
    const j = await weapi('/login/qrcode/client/login', { key, type: 1 }, '');
    const code = j && j.code;
    if (code === 800) {
      this.qr.delete('ne:' + key);
      return { status: 'expired', message: '二维码已过期' };
    }
    if (code === 801) return { status: 'waiting', message: '请打开网易云音乐 App 扫码' };
    if (code === 802) {
      this.qr.set('ne:' + key, { platform: 'netease', at: Date.now(), scanned: true });
      const who = j.nickname ? `（${j.nickname}）` : '';
      return { status: 'scanned', message: `已扫码${who}，请在手机上确认登录` };
    }
    if (code === 803) {
      this.qr.delete('ne:' + key);
      let cookie = String(j.cookie || '').trim();
      if (!/MUSIC_U=/i.test(cookie)) cookie = this._neCookieFromSetCookie(weapi.lastSetCookie || []);
      if (!/MUSIC_U=/i.test(cookie)) {
        return { status: 'blocked', message: '网易云没有下发登录凭证，请改用「官方网页登录」自动关联' };
      }
      const info = await this._neProfile(cookie);
      if (!info) return { status: 'error', message: '登录成功但读取账号信息失败，请重试' };
      this._set('netease', { loggedIn: true, cookie, ...info, updatedAt: Date.now() });
      return { status: 'confirmed', message: '网易云音乐已关联', account: this.status().netease };
    }
    // 8821：网易云对第三方客户端直接扫码的风控拦截（手机确认后不下发凭证）。不再空转轮询，直接告诉界面被拦截。
    this.qr.delete('ne:' + key);
    if (code === 8821 || (j && j.redirectUrl)) {
      return { status: 'blocked', code: 8821, message: '网易云已拦截第三方扫码登录（风控 8821），请点下方「官方网页登录」自动关联' };
    }
    return { status: 'blocked', code: code || 0, message: `扫码登录失败（${(j && j.message) || '错误码 ' + code}），请改用「官方网页登录」` };
  }

  async _neProfile(cookie) {
    try {
      const j = await weapi('/w/nuser/account/get', {}, cookie);
      const profile = j && j.profile;
      const account = j && j.account;
      if (!profile) return null;
      const vipType = Number(account?.vipType || 0);
      let vip = vipType > 0;
      let svip = false;
      let vipLabel = vip ? '黑胶 VIP' : '';
      // account.vipType 只区分是否会员，分不清黑胶 VIP 与黑胶 SVIP；用会员中心接口按有效期精确判断
      try {
        const v = await weapi('/music-vip-membership/front/vip/info', {}, cookie);
        const vi = (v && v.data) || {};
        const now = Date.now();
        const active = (x) => !!(x && Number(x.vipCode || 0) > 0 && Number(x.expireTime || 0) > now);
        // redplus(vipCode 300) 是黑胶 SVIP，associator(vipCode 100) 是黑胶 VIP，musicPackage 是音乐包 / 畅听会员
        if (active(vi.redplus) && Number(vi.redplus.vipCode) === 300) {
          svip = true;
          vip = true;
          vipLabel = '黑胶 SVIP';
        } else if (active(vi.associator) && Number(vi.associator.vipCode) === 100) {
          vip = true;
          vipLabel = '黑胶 VIP';
        } else if (active(vi.musicPackage)) {
          vip = true;
          vipLabel = '畅听会员';
        } else if (vip) {
          vipLabel = '黑胶 VIP';
        }
      } catch { /* 保留账号接口判定 */ }
      return {
        uid: String(profile.userId || ''),
        nickname: profile.nickname || '网易云用户',
        avatar: profile.avatarUrl || '',
        vip,
        svip,
        vipLabel,
      };
    } catch {
      return null;
    }
  }

  async _neCookieLogin(cookie) {
    const c = String(cookie || '').trim();
    if (!/MUSIC_U=/i.test(c)) throw new Error('未在凭证中找到 MUSIC_U，请确认复制的是 music.163.com 的完整 Cookie');
    const info = await this._neProfile(c);
    if (!info) throw new Error('Cookie 已失效或无效，请重新从浏览器复制');
    this._set('netease', { loggedIn: true, cookie: c, ...info, updatedAt: Date.now() });
    return this.status().netease;
  }

  /* ------------------------------------------------------------ 哔哩哔哩 */
  async _biliQrStart() {
    const r = await request('https://passport.bilibili.com/x/passport-login/web/qrcode/generate', { headers: BILI_HEADERS });
    const j = JSON.parse(r.text);
    const d = j && j.data;
    if (!j || j.code !== 0 || !d || !d.qrcode_key) throw new Error('哔哩哔哩二维码生成失败，请稍后重试');
    this.qr.set('bi:' + d.qrcode_key, { platform: 'bilibili', at: Date.now() });
    return { key: d.qrcode_key, url: d.url };
  }

  async _biliQrPoll(key) {
    const r = await request(
      `https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=${encodeURIComponent(key)}`,
      { headers: BILI_HEADERS }
    );
    const j = JSON.parse(r.text);
    const d = (j && j.data) || {};
    const code = d.code;
    if (code === 86038) {
      this.qr.delete('bi:' + key);
      return { status: 'expired', message: '二维码已失效' };
    }
    if (code === 86101) return { status: 'waiting', message: '请打开哔哩哔哩 App 扫码' };
    if (code === 86090) return { status: 'scanned', message: '已扫码，请在手机上确认登录' };
    if (code === 0) {
      const setCookies = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [];
      const jar = parseSetCookies(setCookies);
      // 只保留登录所需字段
      const keep = ['SESSDATA', 'bili_jct', 'DedeUserID', 'DedeUserID__ckMd5', 'sid', 'buvid3', 'buvid4', 'b_nut'];
      const picked = {};
      for (const k of keep) if (jar[k]) picked[k] = jar[k];
      if (!picked.SESSDATA) {
        // 兼容：某些情况下 Cookie 出现在 data.url 的查询参数里
        try {
          const u = new URL(d.url || '');
          const sd = u.searchParams.get('SESSDATA');
          if (sd) picked.SESSDATA = decodeURIComponent(sd);
          for (const k of ['bili_jct', 'DedeUserID', 'DedeUserID__ckMd5', 'sid']) {
            const v = u.searchParams.get(k);
            if (v) picked[k] = v;
          }
        } catch { /* ignore */ }
      }
      if (!picked.SESSDATA) return { status: 'error', message: '登录成功但未拿到凭据，请重试' };
      const cookie = cookieHeaderFromMap(picked);
      const info = await this._biliProfile(cookie);
      if (!info) return { status: 'error', message: '登录成功但读取账号信息失败，请重试' };
      this._set('bilibili', { loggedIn: true, cookie, ...info, updatedAt: Date.now() });
      return { status: 'confirmed', message: '哔哩哔哩已关联', account: this.status().bilibili };
    }
    return { status: 'waiting', message: d.message || '等待扫码' };
  }

  async _biliProfile(cookie) {
    try {
      const j = await json('https://api.bilibili.com/x/web-interface/nav', { headers: { ...BILI_HEADERS, Cookie: cookie } });
      const d = j && j.data;
      if (!d || !d.isLogin) return null;
      return {
        uid: String(d.mid || ''),
        nickname: d.uname || '哔哩哔哩用户',
        avatar: d.face || '',
        vip: Number(d.vipStatus) === 1,
        vipLabel: Number(d.vipStatus) === 1 ? (Number(d.vipType) === 2 ? '年度大会员' : '大会员') : '',
      };
    } catch {
      return null;
    }
  }

  async _biliCookieLogin(cookie) {
    let c = String(cookie || '').trim();
    if (!/SESSDATA=/i.test(c)) throw new Error('未在凭证中找到 SESSDATA，请确认复制的是 bilibili.com 的完整 Cookie');
    const info = await this._biliProfile(c);
    if (!info) throw new Error('Cookie 已失效或无效，请重新从浏览器复制');
    this._set('bilibili', { loggedIn: true, cookie: c, ...info, updatedAt: Date.now() });
    return this.status().bilibili;
  }

  /* ------------------------------------------------------------ QQ 音乐 */
  async _qqProfile(cred) {
    // 昵称接口不稳定，取不到时用脱敏后的 QQ 号
    let nickname = cred.uin ? `QQ ${maskUid(cred.uin)}` : 'QQ音乐用户';
    let avatar = '';
    let vip = false;
    let vipLabel = '';
    try {
      const j = await json(
        `https://c.y.qq.com/rsc/fcgi-bin/fcg_get_profile_homepage.fcg?format=json&cid=205360838&ct=20&userid=${encodeURIComponent(cred.uin)}&reqfrom=1&reqtype=0`,
        { headers: { Referer: 'https://y.qq.com/' } }
      );
      const d = j?.data?.data || j?.data || {};
      if (d.nickname) nickname = d.nickname;
      if (d.headpic) avatar = d.headpic;
      const vipInfo = d.vip || j?.data?.vip || d.vipInfo;
      if (vipInfo && (vipInfo.iconurl || vipInfo.vipLogo || Number(vipInfo.VipType || vipInfo.vipType) > 0)) {
        vip = true;
        vipLabel = '绿钻会员';
      }
    } catch { /* ignore */ }
    return { uid: cred.uin, nickname, avatar, vip, vipLabel, verified: true };
  }

  async _qqCookieLogin(cookie) {
    const cred = parseQQCookie(cookie);
    if (!cred.uin) throw new Error('未在凭证中找到 uin（QQ 号），请确认复制的是 y.qq.com 的完整 Cookie');
    if (!cred.authst && !cred.skey && !cred.key) {
      throw new Error('凭证中缺少 qm_keystones / skey，请登录 y.qq.com 后在控制台复制完整 document.cookie');
    }
    const c = cred.raw;
    const info = await this._qqProfile(cred);
    this._set('qq', { loggedIn: true, cookie: c, ...info, updatedAt: Date.now() });
    return this.status().qq;
  }

  /* ------------------------------------------------------------ 酷狗音乐 */
  async _kugouCookieLogin(cookie) {
    const c = String(cookie || '').trim();
    const cred = parseKugouCookie(c);
    if (!/t=/.test(c) && !cred.token) throw new Error('未在凭证中找到 t（token），请确认复制的是 kugou.com 的完整 Cookie');
    let nickname = cred.userid ? `酷狗 ${maskUid(cred.userid)}` : '酷狗音乐用户';
    let avatar = '';
    let verified = false;
    if (cred.userid) {
      // 资料接口不稳定，取到就用，取不到仍保存凭证用于播放 / 下载鉴权
      try {
        const j = await json(
          `https://m.kugou.com/app/i/getUserInfo.php?cmd=userInfo&userid=${encodeURIComponent(cred.userid)}&token=${encodeURIComponent(cred.token || '')}`,
          { headers: { Referer: 'https://m.kugou.com/', Cookie: c } }
        );
        if (j && (j.nickname || j.data?.nickname || j.user_name)) {
          nickname = j.nickname || j.data?.nickname || j.user_name;
          avatar = j.pic || j.data?.pic || '';
          verified = true;
        }
      } catch { /* ignore */ }
    }
    this._set('kugou', { loggedIn: true, cookie: c, uid: cred.userid || '', nickname, avatar, vip: false, vipLabel: '', verified, updatedAt: Date.now() });
    return this.status().kugou;
  }

  /* ------------------------------------------------------------ v5.40：汽水音乐 / YouTube Music / Spotify / Apple Music */
  async _qishuiProfile(cookie) {
    try {
      const p = await qishuiP.me(cookie);
      if (p && p.uid) return p;
    } catch (e) {
      if (e && (e.code === 'NOT_LOGGED_IN' || /登录已过期/.test(String(e.message || '')))) return null;
      throw e;
    }
    return null;
  }

  async _qishuiCookieLogin(cookie) {
    const c = String(cookie || '')
      .replace(/^\s*cookie\s*[:=]\s*/i, '')
      .replace(/[\r\n]+/g, ' ')
      .trim();
    if (!/(?:^|;\s*)(sessionid|sessionid_ss|sid_tt|sid_guard)=/i.test(c)) {
      throw new Error('未在凭证中找到 sessionid，请先登录汽水音乐网页版，再复制 qishui.com 的完整 Cookie');
    }
    const info = await this._qishuiProfile(c);
    if (!info) throw new Error('Cookie 已失效或无效，请重新从浏览器复制');
    this._set('qishui', { loggedIn: true, cookie: c, ...info, updatedAt: Date.now() });
    return this.status().qishui;
  }

  async _youtubeCookieLogin(cookie) {
    const c = youtubeP.normalizeCookie(cookie);
    if (!youtubeP.cookieLooksValid(c)) {
      throw new Error('未在凭证中找到 SAPISID / SID 等已登录 Cookie，请登录 music.youtube.com 后复制完整的 document.cookie');
    }
    const info = await youtubeP.me(c);
    this._set('youtube', { loggedIn: true, cookie: c, ...info, updatedAt: Date.now() });
    return this.status().youtube;
  }

  async _spotifyCookieLogin(cookie) {
    const c = String(cookie || '').trim();
    const cred = spotifyP.parseCreds(c);
    if (!cred.token && (!cred.clientId || !cred.clientSecret)) {
      throw new Error('请填写 client_id=...; client_secret=...（应用凭证）或 access_token=...（用户令牌）');
    }
    const info = await spotifyP.me(c);
    this._set('spotify', { loggedIn: true, cookie: c, ...info, updatedAt: Date.now() });
    return this.status().spotify;
  }

  async _appleCookieLogin() {
    const info = await appleP.me('');
    this._set('apple', { loggedIn: true, cookie: '', ...info, updatedAt: Date.now() });
    return this.status().apple;
  }

  /* ================================================================ Cookie 登录 */
  async cookieLogin(platform, cookie) {
    if (platform === 'netease') return this._neCookieLogin(cookie);
    if (platform === 'bilibili') return this._biliCookieLogin(cookie);
    if (platform === 'qq') return this._qqCookieLogin(cookie);
    if (platform === 'kugou') return this._kugouCookieLogin(cookie);
    if (platform === 'qishui') return this._qishuiCookieLogin(cookie);
    if (platform === 'youtube') return this._youtubeCookieLogin(cookie);
    if (platform === 'spotify') return this._spotifyCookieLogin(cookie);
    if (platform === 'apple') return this._appleCookieLogin(cookie);
    throw new Error('不支持的平台');
  }

  /** v5.51：多设备登录——导出当前平台的本机凭证（只在渲染层加密后经 P2P 发给已配对的新设备，不显示、不上传服务器） */
  exportCredential(platform) {
    if (!ALL_PLATFORMS.includes(platform)) throw new Error('不支持的平台');
    if (platform === 'apple') throw new Error('Apple Music 为免凭证模式，直接在新设备启用即可');
    const a = this._all()[platform];
    if (!a || !a.loggedIn || !a.cookie) throw new Error('请先登录该平台账号');
    return { platform, cookie: a.cookie };
  }

  logout(platform) {
    this._remove(platform);
    return { ok: true, accounts: this.status() };
  }

  /* ================================================================ 个人歌单 */
  async playlists(platform) {
    if (platform === 'netease') return this._nePlaylists();
    if (platform === 'bilibili') return this._biliPlaylists();
    if (platform === 'qq') return this._qqPlaylists();
    if (platform === 'kugou') return this._kugouPlaylists();
    if (platform === 'qishui') return this._qishuiPlaylists();
    if (platform === 'youtube') return this._youtubePlaylists();
    if (platform === 'spotify') return this._spotifyPlaylists();
    if (platform === 'apple') return this._applePlaylists();
    throw new Error('不支持的平台');
  }

  /**
   * v5.26：歌单歌曲读取增加内存缓存与并发合并。
   * 同一平台账号下的歌单 10 分钟内再次打开直接命中缓存；超过 10 分钟先返回旧数据并在后台静默刷新；
   * 同时把进行中的同一请求合并，避免「我的音乐」聚合与歌单详情重复请求。
   */
  _plCacheKey(platform, id, opts) {
    const uid = this._uid(platform);
    const page = platform === 'bilibili' || platform === 'netease' || platform === 'kugou' ? Math.max(1, parseInt((opts && opts.page), 10) || 1) : 1;
    // 网易云默认每页 100；歌手 / 专辑聚合会显式要 500，单独占一个缓存位
    const ps = platform === 'netease' ? Math.min(500, Math.max(1, parseInt((opts && opts.pageSize), 10) || 100)) : 100;
    return `${platform}:${uid}:${String(id)}:${page}${ps !== 100 ? `:${ps}` : ''}`;
  }

  _plCachePut(key, data) {
    if (!data || !Array.isArray(data.songs) || !data.songs.length) return;
    this._plCache.delete(key);
    this._plCache.set(key, { ts: Date.now(), data });
    const MAX = 28;
    while (this._plCache.size > MAX) {
      const oldest = this._plCache.keys().next().value;
      this._plCache.delete(oldest);
    }
  }

  _plFetch(platform, id, opts, key) {
    if (!opts.force) {
      const inflight = this._plInflight.get(key);
      if (inflight) return inflight;
    }
    const run = (async () => {
      let data;
      if (platform === 'netease') data = await this._nePlaylistSongs(id, opts);
      else if (platform === 'bilibili') data = await this._biliPlaylistSongs(id, opts);
      else if (platform === 'qq') data = await this._qqPlaylistSongs(id, opts);
      else if (platform === 'kugou') data = await this._kugouPlaylistSongs(id, opts);
      else if (platform === 'qishui') data = await this._qishuiPlaylistSongs(id, opts);
      else if (platform === 'youtube') data = await this._youtubePlaylistSongs(id, opts);
      else if (platform === 'spotify') data = await this._spotifyPlaylistSongs(id, opts);
      else if (platform === 'apple') data = await this._applePlaylistSongs(id, opts);
      else throw new Error('不支持的平台');
      this._plCachePut(key, data);
      return data;
    })();
    if (!opts.force) this._plInflight.set(key, run);
    return run.finally(() => {
      if (this._plInflight.get(key) === run) this._plInflight.delete(key);
    });
  }

  async playlistSongs(platform, id, opts = {}) {
    const key = this._plCacheKey(platform, id, opts);
    const hit = this._plCache.get(key);
    if (hit && !opts.force) {
      const FRESH = 10 * 60 * 1000;
      if (Date.now() - hit.ts < FRESH) return hit.data;
      // 过期：先返回旧数据保证秒开，同时后台刷新缓存供下次使用
      this._plFetch(platform, id, opts, key).catch(() => {});
      return hit.data;
    }
    return this._plFetch(platform, id, opts, key);
  }

  /** 预热：只把歌单歌曲写入主进程缓存，不把大块歌曲列表经 IPC 传回渲染层 */
  async prefetchPlaylistSongs(platform, id) {
    try {
      await this.playlistSongs(platform, id, { force: true });
      return true;
    } catch {
      return false;
    }
  }

  /* v5.50：歌单卡片预览——只取歌单最前面几首歌的封面（不含完整歌曲列表，尽量轻量）
     v5.51：按归一化 URL 去重，并最多取 fetchLimit 张候选交给感知去重挑选 */
  _previewCoverKey(url) {
    if (!url || typeof url !== 'string') return '';
    let s = url.trim().toLowerCase();
    try { s = new URL(s, 'https://local.invalid').pathname || ''; } catch { /* keep raw */ }
    s = s.split(/[?#]/)[0];
    s = s.replace(/t002r\d+x\d+m000/g, 't002rm000').replace(/r\d+x\d+m000/g, 'rm000');
    if (s.includes('/bfs/')) s = s.replace(/@[^/]*$/, '');
    return s;
  }

  _previewCoversFromSongs(songs, limit, scanLimit = 0) {
    const out = [];
    const seen = new Set();
    let scanned = 0;
    for (const s of songs || []) {
      if (scanLimit && scanned++ >= scanLimit) break;
      const c = s && s.cover;
      if (!c || typeof c !== 'string' || /placeholder/i.test(c)) continue;
      const k = this._previewCoverKey(c) || c;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(c);
      if (out.length >= limit) break;
    }
    return out;
  }

  /** 把封面缩略为 120px 左右的小图并采样 8×8 调色板；用于判断两张封面是否“看起来是同一张/同系列” */
  _thumbUrlForCover(url) {
    const s = String(url || '');
    if (/music\.126\.net\//i.test(s)) {
      if (/[?&]param=/i.test(s)) return s.replace(/([?&]param=)[^&]*/i, (_m, p1) => `${p1}120y120`);
      return s + (s.includes('?') ? '&' : '?') + 'param=120y120';
    }
    if (/y\.qq\.com\/music\/photo_new|qq\.com\/music\/photo/i.test(s)) return s.replace(/R\d+x\d+/i, 'R90x90');
    return s;
  }

  async _coverSig(url) {
    if (!url) return null;
    const key = this._previewCoverKey(url) || url;
    const hit = this._coverSigCache.get(key);
    if (hit && Date.now() - hit.ts < 30 * 60 * 1000) return hit.sig;
    let sig = null;
    try {
      let nativeImage = null;
      try { nativeImage = require('electron').nativeImage; } catch { nativeImage = null; }
      if (nativeImage) {
        const headers = { 'User-Agent': DEFAULT_UA, Accept: 'image/*,*/*;q=0.8' };
        if (/music\.126\.net|163\.com/i.test(url)) headers.Referer = 'https://music.163.com/';
        else if (/qq\.com/i.test(url)) headers.Referer = 'https://y.qq.com/';
        else if (/bilibili|hdslb/i.test(url)) headers.Referer = 'https://www.bilibili.com/';
        else if (/kugou/i.test(url)) headers.Referer = 'https://www.kugou.com/';
        const res = await fetch(this._thumbUrlForCover(url), { headers, signal: AbortSignal.timeout(3200), redirect: 'follow' });
        if (res.ok) {
          const buf = Buffer.from(await res.arrayBuffer());
          const img = nativeImage.createFromBuffer(buf);
          if (!img.isEmpty()) {
            const small = img.resize({ width: 8, height: 8, quality: 'good' });
            const size = small.getSize();
            if (size.width === 8 && size.height === 8) {
              const bmp = small.toBitmap(); // BGRA, 8×8
              const rgb = new Array(64 * 3);
              const gray = new Array(64);
              let gsum = 0;
              for (let i = 0; i < 64; i++) {
                const b = bmp[i * 4], g = bmp[i * 4 + 1], r = bmp[i * 4 + 2];
                rgb[i * 3] = r; rgb[i * 3 + 1] = g; rgb[i * 3 + 2] = b;
                const y = r * 0.299 + g * 0.587 + b * 0.114;
                gray[i] = y; gsum += y;
              }
              const mean = gsum / 64;
              sig = { rgb, gray: gray.map((v) => v - mean) };
            }
          }
        }
      }
    } catch { sig = null; }
    this._coverSigCache.set(key, { ts: Date.now(), sig });
    if (this._coverSigCache.size > 500) this._coverSigCache.delete(this._coverSigCache.keys().next().value);
    return sig;
  }

  _coverSigSimilar(a, b) {
    if (!a || !b) return false;
    let cm = 0, lm = 0;
    for (let i = 0; i < 192; i++) cm += Math.abs(a.rgb[i] - b.rgb[i]);
    cm /= 192;
    for (let i = 0; i < 64; i++) lm += Math.abs(a.gray[i] - b.gray[i]);
    lm /= 64;
    // 色调与版式都很接近（如两张同系列 Soundtracks 封面）就视为重复，跳过
    return cm < 36 && lm < 46;
  }

  /** 从候选封面前后挑选最多 want 张：既按 URL 去重，也跳过与歌单封面 / 已选封面视觉上几乎相同的图 */
  async _pickPreviewCovers(candidates, plCover, want) {
    const list = [];
    const seen = new Set();
    for (const c of candidates || []) {
      if (!c || typeof c !== 'string') continue;
      const k = this._previewCoverKey(c) || c;
      if (seen.has(k)) continue;
      seen.add(k);
      list.push(c);
      if (list.length >= 16) break;
    }
    if (!list.length) return [];
    const plKey = this._previewCoverKey(plCover);
    const targets = [plCover || '', ...list];
    // v5.61：封面签名抓取并发跟随资源调度器（CPU/内存偏忙时自动降到 1）
    const sigs = new Array(targets.length).fill(null);
    const netLimit = Math.max(1, this.governor ? this.governor.limit('network') || 1 : 3);
    let cursor = 0;
    const worker = async () => {
      while (cursor < targets.length) {
        const i = cursor++;
        try { sigs[i] = await this._coverSig(targets[i]); } catch { sigs[i] = null; }
      }
    };
    await Promise.all(Array.from({ length: Math.min(netLimit, targets.length || 1) }, worker));
    const plSig = sigs[0] || null;
    const out = [];
    const pickedSigs = [];
    for (let i = 0; i < list.length && out.length < want; i++) {
      const c = list[i];
      const k = this._previewCoverKey(c);
      const cs = sigs[i + 1];
      const sameAsPl = plKey && k === plKey;
      if (!sameAsPl && plSig && cs && this._coverSigSimilar(cs, plSig)) continue;
      if (cs && pickedSigs.some((ps) => this._coverSigSimilar(cs, ps))) continue;
      out.push(c);
      if (cs) pickedSigs.push(cs);
    }
    // 极端情况下（全部封面都被判定相似）退回 URL 去重结果，至少保证有封面可显示
    if (!out.length) return list.slice(0, want);
    return out;
  }

  async _nePlaylistPreviewSongs(id, limit) {
    const a = this._all().netease;
    if (!a || !a.loggedIn) throw new Error('请先关联网易云音乐账号');
    const n = Math.max(1, limit);
    const j = await weapi('/v6/playlist/detail', { id: String(id), n, s: 8 }, a.cookie);
    if (j && j.code && j.code !== 200) throw new Error('读取歌单内容失败');
    const pl = (j && j.playlist) || {};
    const tracks = Array.isArray(pl.tracks) ? pl.tracks.filter(Boolean) : [];
    if (tracks.length) return tracks.map(mapNetease);
    const ids = (pl.trackIds || []).slice(0, Math.max(n, 20)).map((t) => t && t.id).filter(Boolean);
    if (!ids.length) return [];
    const extra = await weapi('/v3/song/detail', { c: JSON.stringify(ids.map((x) => ({ id: x }))) }, a.cookie);
    return (extra.songs || []).map(mapNetease);
  }

  async playlistPreview(platform, id, limit = 2, plCover = '') {
    const n = Math.min(6, Math.max(1, parseInt(limit, 10) || 2));
    const uid = this._uid(platform);
    const coverKey = crypto.createHash('sha1').update(String(plCover || '')).digest('hex').slice(0, 10);
    const key = `pv2:${platform}:${uid}:${String(id)}:${n}:${coverKey}`;
    const hit = this._plPreviewCache.get(key);
    if (hit && Date.now() - hit.ts < 10 * 60 * 1000) return { covers: hit.covers };
    const inflight = this._plPreviewInflight.get(key);
    if (inflight) return inflight;

    const run = (async () => {
      let candidates = [];
      // 已有完整歌单缓存（刚打开过 / 后台预热过）直接复用，不再发网络请求
      const pfx = `${platform}:${uid}:${String(id)}:`;
      const fetchN = Math.min(18, Math.max(n * 3, 10));
      for (const [k, v] of this._plCache) {
        if (!k.startsWith(pfx)) continue;
        if (Date.now() - v.ts > 10 * 60 * 1000) continue;
        candidates = this._previewCoversFromSongs((v.data && v.data.songs) || [], fetchN, 80);
        if (candidates.length) break;
      }
      if (!candidates.length) {
        try {
          let songs = [];
          if (platform === 'netease') songs = await this._nePlaylistPreviewSongs(id, fetchN);
          else if (platform === 'bilibili') songs = ((await this._biliPlaylistSongs(id, { page: 1 })) || {}).songs || [];
          else if (platform === 'qq') songs = ((await this._qqPlaylistSongs(id, { limit: fetchN })) || {}).songs || [];
          else if (platform === 'kugou') songs = ((await this._kugouPlaylistSongs(id, { page: 1, pageSize: fetchN })) || {}).songs || [];
          else if (platform === 'qishui') songs = ((await this._qishuiPlaylistSongs(id, { page: 1, pageSize: fetchN })) || {}).songs || [];
          else if (platform === 'youtube') songs = ((await this._youtubePlaylistSongs(id, { page: 1, pageSize: fetchN })) || {}).songs || [];
          else if (platform === 'spotify') songs = ((await this._spotifyPlaylistSongs(id, { page: 1, pageSize: fetchN })) || {}).songs || [];
          else if (platform === 'apple') songs = ((await this._applePlaylistSongs(id)) || {}).songs || [];
          candidates = this._previewCoversFromSongs(songs, fetchN, 80);
        } catch {
          candidates = [];
        }
      }
      let covers = [];
      try { covers = await this._pickPreviewCovers(candidates, plCover, n); } catch { covers = candidates.slice(0, n); }
      this._plPreviewCache.set(key, { ts: Date.now(), covers });
      while (this._plPreviewCache.size > 120) this._plPreviewCache.delete(this._plPreviewCache.keys().next().value);
      return { covers };
    })();
    this._plPreviewInflight.set(key, run);
    try {
      return await run;
    } finally {
      if (this._plPreviewInflight.get(key) === run) this._plPreviewInflight.delete(key);
    }
  }

  /* ================================================================ 每日推荐 / 心动电波 */
  _uid(platform) {
    const a = this._all()[platform];
    return (a && a.uid) || '';
  }

  /**
   * 每日推荐：各平台自己的每日推荐歌曲（网易云 30 首 / QQ 今日私享 / 酷狗每日推荐 / B 站首页推荐）
   * 同一天同一账号命中内存缓存，跨过零点自动换新
   */
  async dailyRecommend(platform, opts = {}) {
    if (!DAILY_PLATFORMS.includes(platform)) throw new Error('该平台暂不支持每日推荐');
    const key = `daily:${platform}:${this._uid(platform)}:${localDay()}`;
    if (!opts.force) {
      const hit = this._recCache.get(key);
      if (hit && Date.now() - hit.ts < 12 * 3600 * 1000) return hit.data;
    }
    let data;
    if (platform === 'netease') data = await this._neDaily();
    else if (platform === 'kugou') data = await this._kugouDaily();
    else if (platform === 'bilibili') data = await this._biliDaily();
    else if (platform === 'qishui') data = await this._qishuiDaily();
    else data = await this._qqDaily();
    if (data && data.songs && data.songs.length) this._recCache.set(key, { ts: Date.now(), data });
    return data;
  }

  async _qishuiDaily() {
    const a = this._all().qishui;
    if (!a || !a.loggedIn) throw new Error('请先关联汽水音乐账号');
    const r = await qishuiP.dailyRecommend(a.cookie);
    const songs = (r && r.songs) || [];
    if (!songs.length) throw new Error('没有读到汽水音乐的每日推荐，请稍后再试');
    return {
      platform: 'qishui',
      kind: 'daily',
      title: '每日推荐',
      subtitle: '汽水音乐 · 根据你的听歌偏好每日更新',
      date: localDay(),
      cover: songs[0].cover || '',
      songs,
      total: songs.length,
      seed: null,
    };
  }

  async _neDaily() {
    const a = this._all().netease;
    if (!a || !a.loggedIn) throw new Error('请先关联网易云音乐账号');
    const r = await neteaseP.dailyRecommend(a.cookie);
    const songs = (r && r.songs) || [];
    if (!songs.length) throw new Error('今天的网易云每日推荐还没有生成，请稍后再试');
    return {
      platform: 'netease',
      kind: 'daily',
      title: '每日推荐',
      subtitle: '根据你的音乐口味量身定制 · 每天 6:00 更新',
      date: localDay(),
      cover: songs[0].cover || '',
      songs,
      total: songs.length,
      seed: null,
    };
  }

  async _kugouDaily() {
    const a = this._all().kugou;
    if (!a || !a.loggedIn) throw new Error('请先关联酷狗音乐账号');
    const r = await kugouP.dailyRecommend(a.cookie);
    const songs = (r && r.songs) || [];
    if (!songs.length) throw new Error('没有读到酷狗的每日推荐，请稍后再试');
    return {
      platform: 'kugou',
      kind: 'daily',
      title: '每日推荐',
      subtitle: r.subtitle || '酷狗音乐每日推荐',
      date: fmtKugouDate(r.date),
      cover: r.cover || songs[0].cover || '',
      songs,
      total: songs.length,
      seed: null,
    };
  }

  async _biliDaily() {
    const a = this._all().bilibili;
    if (!a || !a.loggedIn) throw new Error('请先关联哔哩哔哩账号');
    const r = await biliP.dailyRecommend(a.cookie);
    const songs = (r && r.songs) || [];
    if (!songs.length) throw new Error('没有读到哔哩哔哩的每日推荐，请稍后再试');
    return {
      platform: 'bilibili',
      kind: 'daily',
      title: '每日推荐',
      subtitle: '根据你在哔哩哔哩的观看喜好推荐 · 每天更新',
      date: localDay(),
      cover: songs[0].cover || '',
      songs,
      total: songs.length,
      seed: null,
    };
  }

  async _qqDaily() {
    const a = this._all().qq;
    if (!a || !a.loggedIn) throw new Error('请先关联 QQ 音乐账号');
    const r = await qqP.dailyRecommend(a.cookie);
    const list = await this._qqPlaylistSongs(r.id, { limit: 100 });
    const songs = (list && list.songs) || [];
    if (!songs.length) throw new Error('今天的 QQ 音乐「今日私享」还是空的，请稍后再试');
    return {
      platform: 'qq',
      kind: 'daily',
      title: '每日推荐',
      subtitle: '「今日私享」· QQ 音乐每天为你准备的歌',
      date: localDay(),
      cover: (list.playlist && list.playlist.cover) || songs[0].cover || '',
      songs,
      total: songs.length,
      seed: null,
    };
  }

  /* ================================================================ v5.33：首页聚合 / 猜你喜欢 */
  _feedSig() {
    return ALL_PLATFORMS.map((p) => this._uid(p) || '-').join('|');
  }

  /**
   * 首页数据：每日推荐（各已登录平台）+ 私人雷达 + 雷达歌单（网易云推荐歌单）+ 为你推荐（混合歌单）
   * @param {{ force?: boolean }} opts
   */
  async homeFeed(opts = {}) {
    const force = !!opts.force;
    const key = `homefeed:${this._feedSig()}:${localDay()}`;
    if (!force) {
      const hit = this._recCache.get(key);
      if (hit && Date.now() - hit.ts < 3 * 60 * 1000) return hit.data;
    }
    const all = this._all();
    // 已登录的平台都展示在首页「已同步平台」里；每日推荐只取支持该能力的平台
    const allLogged = ALL_PLATFORMS.filter((p) => all[p] && all[p].loggedIn);
    const logged = allLogged.filter((p) => DAILY_PLATFORMS.includes(p));
    const date = localDay();
    const out = { ok: true, date, logged: allLogged, daily: [], radar: null, radarPlaylists: [], forYou: [] };
    if (!allLogged.length) {
      this._recCache.set(key, { ts: Date.now(), data: out });
      return out;
    }
    if (!logged.length) {
      out.radar = null;
      this._recCache.set(key, { ts: Date.now(), data: out });
      return out;
    }
    // 1) 每日推荐 + 网易云推荐歌单 / 私人雷达 并行
    const dailyTask = Promise.all(
      logged.map(async (p) => {
        try {
          return { platform: p, ok: true, data: await this.dailyRecommend(p, {}) };
        } catch (e) {
          return { platform: p, ok: false, error: (e && e.message) || '读取失败' };
        }
      })
    );
    const radarTask = (async () => {
      if (!logged.includes('netease')) return null;
      try {
        const a = all.netease;
        const rp = await neteaseP.recommendPlaylists(a.cookie);
        const list = (rp && rp.playlists) || [];
        const radarPl = list.find((x) => /私人雷达/.test(x.name || ''));
        const others = list.filter((x) => x !== radarPl).slice(0, 12);
        let radar = null;
        if (radarPl && radarPl.id) {
          try {
            const det = await this.playlistSongs('netease', radarPl.id, {});
            const songs = ((det && det.songs) || []).slice(0, 80);
            if (songs.length) {
              radar = {
                platform: 'netease',
                id: String(radarPl.id),
                kind: 'radar',
                title: radarPl.name || '私人雷达',
                subtitle: radarPl.description || '根据你的听歌记录为你打造 · 每日更新',
                cover: radarPl.cover || (songs[0] && songs[0].cover) || '',
                date,
                songs,
                total: songs.length,
              };
            }
          } catch { /* 私人雷达歌单读取失败时走下面的混合兜底 */ }
        }
        return { others, radar };
      } catch {
        return null;
      }
    })();
    const [dailyRes, radarRes] = await Promise.all([dailyTask, radarTask]);
    out.daily = dailyRes.map((r) =>
      r.ok
        ? {
            platform: r.platform,
            title: r.data.title || '每日推荐',
            subtitle: r.data.subtitle || '',
            date: r.data.date || date,
            cover: r.data.cover || '',
            total: r.data.total || (r.data.songs || []).length,
            songs: r.data.songs || [],
          }
        : { platform: r.platform, error: r.error, songs: [] }
    );
    if (radarRes) {
      out.radarPlaylists = radarRes.others || [];
      out.radar = radarRes.radar || null;
    }
    // 2) 私人雷达兜底：把各平台每日推荐 + 收藏 + 最近收听混合成一条每日私人电台
    if (!out.radar) {
      const okDaily = out.daily.filter((d) => d.songs && d.songs.length);
      const pool = [];
      okDaily.forEach((d) => {
        d.songs.forEach((s) => {
          if (!s || !s.uid) return;
          pool.push(s.extra && s.extra.reason ? s : { ...s, extra: { ...(s.extra || {}), reason: '私人雷达 · 每日推荐' } });
        });
      });
      const favs = (this.store.get('favorites') || []).filter((s) => s && s.uid && !s.local);
      favs.slice(0, 12).forEach((s) => pool.push({ ...s, extra: { ...(s.extra || {}), reason: '私人雷达 · 来自你的收藏' } }));
      const recent = (this.store.get('recent') || []).filter((s) => s && s.uid && !s.local && s.platform !== 'local');
      recent.slice(0, 8).forEach((s) => pool.push({ ...s, extra: { ...(s.extra || {}), reason: '私人雷达 · 最近常听' } }));
      const seen = new Set();
      const mixed = [];
      for (const s of seededShuffle(pool, `radar:${date}:${this._feedSig()}`)) {
        if (!s || !s.uid || seen.has(s.uid)) continue;
        seen.add(s.uid);
        mixed.push(s);
        if (mixed.length >= 40) break;
      }
      if (mixed.length) {
        const first = okDaily[0] || {};
        out.radar = {
          platform: first.platform || 'netease',
          id: 'radar-mix',
          kind: 'radar',
          title: '私人雷达',
          subtitle: '混合每日推荐、收藏与最近收听生成的每日私人电台',
          cover: (mixed[0] && mixed[0].cover) || first.cover || '',
          date,
          songs: mixed,
          total: mixed.length,
        };
      }
    }
    // 3) 为你推荐：每天换一批，按平台每日推荐 + 雷达 + 收藏 + 最近常听混合
    {
      const pool = [];
      const push = (arr, tag) => {
        for (const s of arr || []) {
          if (!s || !s.uid || s.local) continue;
          const hasReason = s.extra && s.extra.reason;
          pool.push(tag && !hasReason ? { ...s, extra: { ...(s.extra || {}), reason: tag } } : s);
        }
      };
      const rotate = Math.floor(Date.now() / 86400000);
      out.daily.forEach((d, pi) => {
        const arr = d.songs || [];
        if (!arr.length) return;
        const off = (rotate + pi * 7) % arr.length;
        const picked = [];
        for (let i = 0; i < Math.min(6, arr.length); i++) picked.push(arr[(off + i) % arr.length]);
        push(picked, '');
      });
      if (out.radar && out.radar.songs) push(out.radar.songs.slice(0, 10), '');
      const favs = (this.store.get('favorites') || []).filter((s) => s && s.uid && !s.local);
      push(seededShuffle(favs, `fav:${date}`).slice(0, 8), '来自你的收藏');
      const recent = (this.store.get('recent') || []).filter((s) => s && s.uid && !s.local && s.platform !== 'local');
      push(seededShuffle(recent, `rec:${date}`).slice(0, 6), '最近常听');
      const seen = new Set();
      const list = [];
      for (const s of seededShuffle(pool, `foryou:${date}:${this._feedSig()}`)) {
        if (!s || !s.uid || seen.has(s.uid)) continue;
        seen.add(s.uid);
        list.push(s);
        if (list.length >= 20) break;
      }
      out.forYou = list;
    }
    this._recCache.set(key, { ts: Date.now(), data: out });
    return out;
  }

  /**
   * 搜索页「我可能喜欢的歌曲和歌手」：个性化歌曲 + 从歌曲里提炼的歌手（带真实平台 id / 头像）
   */
  async maybeLike(opts = {}) {
    const force = !!opts.force;
    const key = `maybe:${this._feedSig()}:${localDay()}`;
    if (!force) {
      const hit = this._recCache.get(key);
      if (hit && Date.now() - hit.ts < 10 * 60 * 1000) return hit.data;
    }
    const all = this._all();
    const logged = DAILY_PLATFORMS.filter((p) => all[p] && all[p].loggedIn);
    const date = localDay();
    const out = { ok: true, date, songs: [], artists: [], source: logged.length ? 'platform' : 'local' };
    const pool = [];
    // 已登录平台每日推荐优先（最多两个平台，避免拖慢搜索页）
    const picks = logged.slice(0, 2);
    const dailies = await Promise.all(
      picks.map(async (p) => {
        try {
          return await this.dailyRecommend(p, {});
        } catch {
          return null;
        }
      })
    );
    const rotate = Math.floor(Date.now() / 86400000);
    dailies.forEach((d, i) => {
      const arr = (d && d.songs) || [];
      if (!arr.length) return;
      const off = (rotate + i * 5) % arr.length;
      for (let k = 0; k < Math.min(7, arr.length); k++) pool.push(arr[(off + k) % arr.length]);
    });
    // 收藏 / 最近常听
    const favs = (this.store.get('favorites') || []).filter((s) => s && s.uid && s.title && !s.local);
    seededShuffle(favs, `ml-fav:${date}`).slice(0, 6).forEach((s) => pool.push(s));
    const recent = (this.store.get('recent') || []).filter((s) => s && s.uid && s.title && !s.local && s.platform !== 'local');
    seededShuffle(recent, `ml-rec:${date}`).slice(0, 5).forEach((s) => pool.push(s));
    // 每日推荐全失败时，用可用平台的心动电波兜底
    if (!pool.length && logged.length) {
      const p = logged.find((x) => x !== 'qq');
      if (p) {
        try {
          const r = await this.radio(p, {});
          ((r && r.songs) || []).slice(0, 10).forEach((s) => pool.push(s));
        } catch { /* ignore */ }
      }
    }
    const seen = new Set();
    const songs = [];
    for (const s of seededShuffle(pool, `ml:${date}:${this._feedSig()}`)) {
      if (!s || !s.uid || s.local || seen.has(s.uid)) continue;
      seen.add(s.uid);
      songs.push(s);
      if (songs.length >= 12) break;
    }
    out.songs = songs;
    // 可能喜欢的歌手：从候选歌曲里提取歌手名 → 用对应平台的歌手搜索补全 id / 头像
    const nameCount = new Map();
    for (const s of songs) {
      const names = String(s.artist || '')
        .split(/\s*[\/、,，&]\s*|\s+feat\.?\s+/i)
        .map((x) => x.trim())
        .filter((x) => x && x !== '未知歌手' && x !== '群星' && x.length <= 24);
      for (const nm of names) {
        const e = nameCount.get(nm) || { name: nm, count: 0, platform: s.platform || 'netease' };
        e.count++;
        nameCount.set(nm, e);
      }
    }
    const tops = Array.from(nameCount.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 6);
    const providers = {
      netease: neteaseP,
      qq: qqP,
      kugou: kugouP,
      bilibili: biliP,
      qishui: qishuiP,
      youtube: youtubeP,
      spotify: spotifyP,
      apple: appleP,
    };
    const artists = await Promise.all(
      tops.map(async (it) => {
        const ck = `artist:${it.platform}:${it.name}`;
        const hit = this._recCache.get(ck);
        if (hit && Date.now() - hit.ts < 24 * 3600 * 1000) return hit.data;
        const prov = providers[it.platform];
        let art = null;
        if (prov && typeof prov.searchArtists === 'function') {
          try {
            const r = await prov.searchArtists(it.name, { limit: 3, page: 1 });
            const list = Array.isArray(r) ? r : (r && r.list) || [];
            art = list.find((a) => a && a.name === it.name) || list[0] || null;
          } catch { /* ignore */ }
        }
        if (!art) art = { platform: it.platform, id: '', name: it.name, cover: '', alias: '', desc: '', songCount: 0, albumCount: 0 };
        const data = { ...art, platform: art.platform || it.platform };
        if (data.id) this._recCache.set(ck, { ts: Date.now(), data });
        return data;
      })
    );
    out.artists = artists.filter((a) => a && a.name);
    this._recCache.set(key, { ts: Date.now(), data: out });
    return out;
  }

  /** 心动电波：以当前歌曲 / 红心歌单为种子，持续获取平台的相似推荐流 */
  async radio(platform, opts = {}) {
    if (platform === 'netease') return this._neRadio(opts);
    if (platform === 'kugou') return this._kugouRadio(opts);
    if (platform === 'bilibili') return this._biliRadio(opts);
    throw new Error(`${platform === 'qq' ? 'QQ 音乐' : '该平台'}暂不支持心动电波`);
  }

  async _neRadio(opts = {}) {
    const a = this._all().netease;
    if (!a || !a.loggedIn) throw new Error('请先关联网易云音乐账号');
    const pls = await weapi('/user/playlist', { uid: a.uid, limit: 1000, offset: 0, includeVideo: true }, a.cookie);
    const list = (pls && pls.playlist) || [];
    if (pls && pls.code && pls.code !== 200 && !list.length) throw new Error('读取网易云歌单失败，请重新关联账号');
    const heart =
      list.find((p) => p && p.specialType === 5) ||
      list.find((p) => p && p.id && /喜欢/.test(p.name || '')) ||
      list.find((p) => p && p.id);
    if (!heart) throw new Error('网易云账号里还没有可用歌单，无法生成心动电波');

    let seedId = String(opts.seedId || '').replace(/^netease:/, '');
    let seedMeta =
      opts.seed && opts.seed.platform === 'netease' && opts.seed.id
        ? {
            id: String(opts.seed.id),
            title: opts.seed.title || '',
            artist: opts.seed.artist || '',
            cover: opts.seed.cover || '',
          }
        : null;

    if (!/^\d+$/.test(seedId)) {
      seedId = '';
      const exclude = new Set((opts.exclude || []).map((x) => String(x).replace(/^netease:/, '')));
      let t = null;
      // 从红心歌单里随机挑一首当作电波源（避开上一批已用过的种子）
      const det = await weapi('/v6/playlist/detail', { id: String(heart.id), n: 100000, s: 8 }, a.cookie).catch(() => null);
      const tracks = ((det && det.playlist && det.playlist.tracks) || []).filter(Boolean);
      const pool = tracks.filter((x) => x.id && !exclude.has(String(x.id)));
      const pickPool = pool.length ? pool : tracks;
      if (pickPool.length) t = pickPool[Math.floor(Math.random() * pickPool.length)];
      if (!t && det && det.playlist && Array.isArray(det.playlist.trackIds)) {
        const ids = det.playlist.trackIds
          .map((x) => x && x.id)
          .filter((x) => x && !exclude.has(String(x)))
          .slice(0, 80);
        if (ids.length) {
          const pickId = ids[Math.floor(Math.random() * ids.length)];
          const extra = await weapi('/v3/song/detail', { c: JSON.stringify([{ id: pickId }]) }, a.cookie).catch(() => null);
          t = (extra && extra.songs && extra.songs[0]) || null;
        }
      }
      if (t) {
        seedId = String(t.id);
        const m = mapNetease(t);
        seedMeta = { id: m.id, title: m.title, artist: m.artist, cover: m.cover };
      }
    }
    if (!seedId) throw new Error('没有找到可以用来生成心动电波的歌曲');

    const r = await neteaseP.intelligence(a.cookie, { seedId, playlistId: String(heart.id), count: 100 });
    const songs = ((r && r.songs) || []).filter((m) => String(m.id) !== String(seedId));
    if (!songs.length) throw new Error('心动电波暂时没有可推荐的歌曲，请稍后再试');
    return {
      platform: 'netease',
      kind: 'radio',
      title: '心动电波',
      subtitle: `以你的「${heart.name || '我喜欢的音乐'}」${seedMeta && seedMeta.title ? `和《${seedMeta.title}》` : ''}为电波源，持续接收合拍的歌`,
      date: localDay(),
      cover: (seedMeta && seedMeta.cover) || songs[0].cover || '',
      songs,
      total: songs.length,
      seed: seedMeta || { id: seedId, title: '', artist: '', cover: '' },
      source: heart.name || '我喜欢的音乐',
    };
  }

  async _kugouRadio(opts = {}) {
    const a = this._all().kugou;
    if (!a || !a.loggedIn) throw new Error('请先关联酷狗音乐账号');
    let seed = null;
    let seedMeta = null;
    const sid = String(opts.seedId || '').replace(/^kugou:/, '');
    if (/^[A-Fa-f0-9]{32}$/.test(sid)) {
      seed = { hash: sid.toUpperCase(), songid: (opts.seed && opts.seed.extra && opts.seed.extra.mixSongId) || (opts.seed && opts.seed.songid) || '' };
      if (opts.seed && opts.seed.platform === 'kugou') {
        seedMeta = { id: sid.toUpperCase(), title: opts.seed.title || '', artist: opts.seed.artist || '', cover: opts.seed.cover || '' };
      }
    }
    const r = await kugouP.personalFm(a.cookie, seed, 3);
    const songs = ((r && r.songs) || []).filter((m) => !seed || m.id !== seed.hash);
    if (!songs.length) throw new Error('酷狗猜你喜欢暂时没有可推荐的歌曲，请稍后再试');
    return {
      platform: 'kugou',
      kind: 'radio',
      title: '心动电波',
      subtitle: seedMeta ? '从当前歌曲出发 · 酷狗猜你喜欢持续推荐相似的歌' : '酷狗猜你喜欢 · 根据你的口味持续推荐',
      date: localDay(),
      cover: (seedMeta && seedMeta.cover) || songs[0].cover || '',
      songs,
      total: songs.length,
      seed: seedMeta || null,
      source: '猜你喜欢',
    };
  }

  async _biliRadio(opts = {}) {
    const a = this._all().bilibili;
    if (!a || !a.loggedIn) throw new Error('请先关联哔哩哔哩账号');
    const bvidRe = /^BV[0-9A-Za-z]{10}$/;
    let seed = null;
    if (opts.seed && opts.seed.platform === 'bilibili' && bvidRe.test(String(opts.seed.id || ''))) {
      seed = { id: String(opts.seed.id), title: opts.seed.title || '', artist: opts.seed.artist || '', cover: opts.seed.cover || '' };
    } else if (bvidRe.test(String(opts.seedId || ''))) {
      seed = { id: String(opts.seedId), title: '', artist: '', cover: '' };
    }
    if (!seed) {
      // 从今日推荐里挑一个还没当做过种子的视频
      let pool = [];
      try {
        const d = await this._biliDaily();
        pool = (d && d.songs) || [];
      } catch { pool = []; }
      const exclude = new Set((opts.exclude || []).map(String));
      const cand = pool.filter((s) => !exclude.has(String(s.id)));
      const src = cand.length ? cand : pool;
      const t = src[Math.floor(Math.random() * src.length)];
      if (t) seed = { id: t.id, title: t.title, artist: t.artist, cover: t.cover };
    }
    if (!seed) throw new Error('没有找到可以用来生成心动电波的视频');
    const r = await biliP.related(a.cookie, seed.id);
    const songs = ((r && r.songs) || []).filter((m) => m.id !== seed.id);
    if (!songs.length) throw new Error('这条视频暂时没有相关的推荐，换一个试试');
    return {
      platform: 'bilibili',
      kind: 'radio',
      title: '心动电波',
      subtitle: `以《${seed.title || '当前视频'}》为起点，沿着相关推荐一路听下去`,
      date: localDay(),
      cover: seed.cover || songs[0].cover || '',
      songs,
      total: songs.length,
      seed,
      source: '相关推荐',
    };
  }

  /* ================================================================ 平台「喜欢」同步 */
  _requireLogin(platform) {
    const a = this._all()[platform];
    if (!a || !a.loggedIn) {
      const names = { netease: '网易云音乐', qq: 'QQ 音乐', kugou: '酷狗音乐', bilibili: '哔哩哔哩', qishui: '汽水音乐', youtube: 'YouTube Music', spotify: 'Spotify', apple: 'Apple Music' };
      const err = new Error(`请先关联${names[platform] || ''}账号`);
      err.code = 'NOT_LOGGED_IN';
      throw err;
    }
    return a;
  }

  _likeCached(platform, uid, ttl = 60000) {
    const hit = this._likeCache.get(`${platform}:${uid}`);
    if (hit && Date.now() - hit.ts < ttl) return hit;
    return null;
  }

  _setLikedInCache(platform, uid, id, liked) {
    const hit = this._likeCache.get(`${platform}:${uid}`);
    if (!hit) return;
    if (hit.set) {
      if (liked) hit.set.add(id);
      else hit.set.delete(id);
    }
    if (hit.map) hit.map.set(id, !!liked);
  }

  async likeStatus(platform, song) {
    const id = songPlatformId(song);
    const a = this._all()[platform];
    if (!a || !a.loggedIn) return { platform, id, liked: false, loggedIn: false };
    try {
      if (platform === 'netease') {
        const liked = await this._neLikedOne(a, id);
        return { platform, id, liked, loggedIn: true };
      }
      if (platform === 'qq') {
        const set = await this._qqLikedSet(a);
        return { platform, id, liked: set.has(String(id)), loggedIn: true };
      }
      if (platform === 'kugou') {
        const info = await this._kugouHeartInfo(a);
        return { platform, id, liked: info.hashes.has(String(id).toUpperCase()), loggedIn: true };
      }
      if (platform === 'bilibili') {
        const liked = await this._biliLiked(id, a);
        return { platform, id, liked: !!liked, loggedIn: true, unknown: liked === null };
      }
      if (platform === 'qishui') {
        const set = await this._qishuiLikedSet(a);
        return { platform, id, liked: set.has(String(id)), loggedIn: true };
      }
      // v5.40：YouTube Music / Spotify / Apple Music 暂不支持把「喜欢」同步回平台
      if (platform === 'youtube' || platform === 'spotify' || platform === 'apple') {
        return { platform, id, liked: false, loggedIn: true, unsupported: true };
      }
      throw new Error('不支持的平台');
    } catch (e) {
      return { platform, id, liked: false, loggedIn: true, error: (e && e.message) || '读取喜欢状态失败' };
    }
  }

  /** v5.59：批量读取喜欢状态（「我的歌」/ 列表三态心形一次同步，网易云按 id 批量校验） */
  async likeStatusBatch(platform, songs) {
    const list = Array.isArray(songs) ? songs.filter(Boolean) : [];
    const items = list.map((s) => ({ id: songPlatformId(s), liked: false }));
    const a = this._all()[platform];
    if (!a || !a.loggedIn) return { platform, items, loggedIn: false };
    try {
      const ids = Array.from(new Set(items.map((x) => String(x.id || '')).filter(Boolean)));
      const liked = new Set();
      const unknown = new Set();
      if (platform === 'netease') {
        for (let i = 0; i < ids.length; i += 400) {
          const chunk = ids.slice(i, i + 400);
          const trackIds = JSON.stringify(chunk.map((x) => Number(x) || x));
          const j = await weapi('/song/like/check', { trackIds }, this._nePcCookie(a));
          if (!j || j.code !== 200 || !Array.isArray(j.ids)) {
            if (j && (j.code === 301 || j.code === 302)) throw new Error('网易云登录已过期，请重新关联账号');
            throw new Error((j && (j.message || j.msg)) || '读取网易云红心状态失败');
          }
          for (const x of j.ids) liked.add(String(x));
        }
      } else if (platform === 'qq') {
        const set = await this._qqLikedSet(a);
        for (const id of ids) if (set.has(String(id))) liked.add(id);
      } else if (platform === 'kugou') {
        const info = await this._kugouHeartInfo(a);
        for (const id of ids) if (info.hashes.has(String(id).toUpperCase())) liked.add(id);
      } else if (platform === 'qishui') {
        const set = await this._qishuiLikedSet(a);
        for (const id of ids) if (set.has(String(id))) liked.add(id);
      } else if (platform === 'bilibili') {
        let ptr = 0;
        const worker = async () => {
          while (ptr < ids.length) {
            const id = ids[ptr++];
            let v = null;
            try { v = await this._biliLiked(id, a); } catch { v = null; }
            if (v === true) liked.add(id);
            else if (v === null) unknown.add(id);
          }
        };
        await Promise.all(Array.from({ length: Math.min(Math.max(1, this.governor ? this.governor.limit('network') || 1 : 4), ids.length || 1) }, worker));
      } else if (platform === 'youtube' || platform === 'spotify' || platform === 'apple') {
        return { platform, items, loggedIn: true, unsupported: true };
      } else {
        throw new Error('不支持的平台');
      }
      return {
        platform,
        items: items.map((x) => ({ id: x.id, liked: liked.has(String(x.id)), unknown: unknown.has(String(x.id)) })),
        loggedIn: true,
      };
    } catch (e) {
      return { platform, items, loggedIn: true, error: (e && e.message) || '读取喜欢状态失败' };
    }
  }

  async toggleLike(platform, song, like) {
    const id = songPlatformId(song);
    if (!id) throw new Error('这首歌没有可同步的平台编号');
    const a = this._requireLogin(platform);
    const on = !!like;
    if (platform === 'netease') await this._neSetLike(a, id, on);
    else if (platform === 'qq') await this._qqSetLike(a, id, on);
    else if (platform === 'kugou') await this._kugouSetLike(a, song, id, on);
    else if (platform === 'bilibili') await this._biliSetLike(a, id, on);
    else if (platform === 'qishui') {
      await qishuiP.setLike(a.cookie, id, on);
      this._setLikedInCache('qishui', a.uid || 'qishui', String(id), on);
    } else if (platform === 'youtube' || platform === 'spotify' || platform === 'apple') {
      throw new Error('该平台暂不支持同步「我喜歡」，可以短按收藏到软件内「我收藏」');
    } else throw new Error('不支持的平台');
    return { platform, id, liked: on };
  }

  /** 汽水音乐：我喜欢的歌曲集合（60 秒内存缓存，点赞后立即更新缓存） */
  async _qishuiLikedSet(a) {
    const uid = (a && (a.uid || 'qishui')) || 'qishui';
    const hit = this._likeCached('qishui', uid, 60000);
    if (hit && hit.set) return hit.set;
    const set = await qishuiP.likedSet(a.cookie);
    this._likeCache.set(`qishui:${uid}`, { ts: Date.now(), set });
    return set;
  }

  /* ------------------------------------------------------------ 网易云：红心 */
  /** 取流与写操作需要 PC 客户端标识，否则容易被风控拦截 */
  _nePcCookie(a) {
    let c = String(a.cookie || '');
    if (!/(?:^|;\s*)os=/i.test(c)) c += '; os=pc';
    if (!/(?:^|;\s*)appver=/i.test(c)) c += '; appver=8.9.70';
    return c;
  }

  /** 单曲红心状态：/song/like/check 直接返回已红心的歌曲 id 列表，比拉整张「喜欢」歌单快得多 */
  async _neLikedOne(a, id) {
    const trackIds = JSON.stringify([Number(id) || String(id)]);
    const j = await weapi('/song/like/check', { trackIds }, this._nePcCookie(a));
    if (!j || j.code !== 200 || !Array.isArray(j.ids)) {
      if (j && (j.code === 301 || j.code === 302)) throw new Error('网易云登录已过期，请重新关联账号');
      throw new Error((j && (j.message || j.msg)) || '读取网易云红心状态失败');
    }
    return j.ids.map(String).includes(String(id));
  }

  async _neSetLike(a, id, like) {
    // 参数全部放在加密 body 里（time=3 对齐官方网页端），不要拼在 URL 上，否则会被网易云风控拦截
    const j = await weapi('/radio/like', { alg: 'itembased', trackId: String(id), like: !!like, time: '3' }, this._nePcCookie(a));
    if (!j || j.code !== 200) {
      if (j && (j.code === 301 || j.code === 302)) throw new Error('网易云登录已过期，请重新关联账号');
      throw new Error((j && (j.message || j.msg)) || '网易云红心操作失败，请稍后再试');
    }
    this._setLikedInCache('netease', a.uid, String(id), like);
  }

  /* ------------------------------------------------------------ QQ 音乐：我喜欢 */
  _qqFavHeaders(a) {
    return {
      Referer: 'https://y.qq.com/n/yqq/playlist',
      Origin: 'https://y.qq.com',
      Cookie: a.cookie,
    };
  }

  _qqGtk(a) {
    const cred = parseQQCookie(a.cookie);
    return cred.skey ? hash33(cred.skey) : 5381;
  }

  /** 读取「我喜欢」(dirid=201) 的 mid ↔ songid 映射；接口异常时返回空（调用方回退到歌单读取） */
  async _qqHeartPairs(a) {
    const cred = parseQQCookie(a.cookie);
    const gtk = this._qqGtk(a);
    const mids = [];
    const idByMid = new Map();
    try {
      const u = `https://c.y.qq.com/splcloud/fcgi-bin/fcg_musiclist_getmyfav.fcg?dirid=201&dirinfo=1&g_tk=${gtk}&format=json&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0`;
      const j = await json(u, { headers: this._qqFavHeaders(a) });
      if (j && Number(j.code) === 1000) return { mids, idByMid };
      // 参考开源实现：map / mapmid 一般在响应顶层；这里兼容 data 包裹的返回格式
      const root = (j && j.data && (j.data.mapmid || j.data.map)) ? j.data : (j || {});
      const midList = Array.isArray(root.mapmid) ? root.mapmid : String(root.mapmid || '').split(',');
      const idList = Array.isArray(root.map) ? root.map : String(root.map || '').split(',');
      for (let i = 0; i < midList.length; i++) {
        const mid = String(midList[i] || '').trim();
        if (!mid) continue;
        mids.push(mid);
        if (idList[i] != null && String(idList[i]).trim() !== '') idByMid.set(mid, String(idList[i]).trim());
      }
    } catch { /* 回退到歌单读取 */ }
    return { mids, idByMid };
  }

  async _qqLikedSet(a) {
    const hit = this._likeCached('qq', a.uid);
    if (hit && hit.set) return hit.set;
    const set = new Set();
    const pairs = await this._qqHeartPairs(a);
    for (const m of pairs.mids) set.add(m);
    if (!set.size) {
      try {
        const pls = await this._qqPlaylists();
        const heart = pls.find((p) => /^我喜欢/.test(p.name || '') || /喜欢/.test(p.name || ''));
        if (heart) {
          const list = await this._qqPlaylistSongs(heart.id, { limit: 1000 });
          for (const s of (list && list.songs) || []) if (s.id) set.add(String(s.id));
        }
      } catch { /* ignore */ }
    }
    this._likeCache.set(`qq:${a.uid}`, { ts: Date.now(), set });
    return set;
  }

  async _qqSetLike(a, mid, like) {
    const cred = parseQQCookie(a.cookie);
    if (!cred.uin) throw new Error('QQ 音乐凭证缺少 uin，请重新关联账号');
    const gtk = this._qqGtk(a);
    const base = {
      g_tk: gtk,
      format: 'json',
      inCharset: 'utf8',
      outCharset: 'utf-8',
      notice: 0,
      platform: 'yqq.json',
      needNewCode: 0,
    };
    if (like) {
      // 对齐开源实现 QQMusicApi /add：GET 添加单曲到「我喜欢」(dirid=201, typelist=13)
      const q = new URLSearchParams({
        ...base,
        uin: cred.uin,
        dirid: '201',
        midlist: String(mid),
        typelist: '13',
        addtype: '',
        formsender: '4',
        r2: '0',
        r3: '1',
        utf8: '1',
      });
      const j = await json(`https://c.y.qq.com/splcloud/fcgi-bin/fcg_music_add2songdir.fcg?${q.toString()}`, {
        headers: this._qqFavHeaders(a),
      });
      if (!j || (Number(j.code) !== 0 && Number(j.code) !== 200)) {
        if (j && Number(j.code) === 1000) throw new Error('QQ 音乐登录已过期，请重新关联账号');
        throw new Error((j && (j.message || j.msg || j.errMsg)) || 'QQ 音乐添加喜欢失败（Cookie 可能已过期）');
      }
    } else {
      const pairs = await this._qqHeartPairs(a);
      let songid = pairs.idByMid.get(String(mid));
      if (!songid) {
        // 映射里没有该 mid 时，用「我喜欢」歌单原始详情补查 songid
        try {
          const pls = await this._qqPlaylists();
          const heart = (pls || []).find((p) => /^我喜欢/.test(p.name || '') || /喜欢/.test(p.name || ''));
          if (heart) {
            const rj = await json(
              `https://c.y.qq.com/qzone-music/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?type=1&json=1&utf8=1&onlysong=0&disstid=${encodeURIComponent(heart.id)}&format=json&g_tk=${gtk}&loginUin=${encodeURIComponent(cred.uin)}&hostUin=0&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0`,
              { headers: this._qqFavHeaders(a) }
            );
            const rawList = (rj && rj.cdlist && rj.cdlist[0] && rj.cdlist[0].songlist) || [];
            const hit = rawList.find((s) => s && String(s.mid) === String(mid));
            if (hit && hit.songid) songid = String(hit.songid);
          }
        } catch { /* ignore */ }
      }
      if (!songid) throw new Error('QQ 音乐「我喜欢」里没有找到这首歌，可能尚未收藏或凭证已过期');
      const q = new URLSearchParams({
        ...base,
        platform: 'yqq.post',
        loginUin: cred.uin,
        hostUin: '0',
        uin: cred.uin,
        dirid: '201',
        ids: String(songid),
        source: '103',
        types: '3',
        formsender: '4',
        flag: '2',
        utf8: '1',
        from: '3',
      });
      const j = await json(`https://c.y.qq.com/qzone/fcg-bin/fcg_music_delbatchsong.fcg?${q.toString()}`, {
        headers: this._qqFavHeaders(a),
      });
      if (!j || (Number(j.code) !== 0 && Number(j.code) !== 200)) {
        if (j && Number(j.code) === 1000) throw new Error('QQ 音乐登录已过期，请重新关联账号');
        throw new Error((j && (j.message || j.msg || j.errMsg)) || 'QQ 音乐取消喜欢失败（Cookie 可能已过期）');
      }
    }
    this._setLikedInCache('qq', a.uid, String(mid), like);
  }

  /* ------------------------------------------------------------ 酷狗音乐：我喜欢（listid=1） */
  async _kgCloud(path, data, a, extraParams = null) {
    const cred = parseKugouCookie(a.cookie);
    if (!cred.userid || !cred.token) throw new Error('酷狗凭证缺少 userid 或 token，请重新关联账号');
    const userid = cred.userid;
    const token = cred.token;
    const alphabet = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const rnd = crypto.randomBytes(6);
    let aes = '';
    for (let i = 0; i < 6; i++) aes += alphabet[rnd[i] % alphabet.length];
    const md5 = md5hex(aes);
    const aesKey = md5.slice(0, 16);
    const aesIv = md5.slice(16, 32);
    const clienttime = Math.floor(Date.now() / 1000);
    const mid = md5hex(String(Date.now()) + Math.random());
    const key = md5hex(`1005OIlwieks28dk2k092lksi2UIkp20489${clienttime}`);
    let p = '';
    try {
      p = crypto
        .publicEncrypt({ key: KG_CLOUD_PUB, padding: crypto.constants.RSA_PKCS1_PADDING }, Buffer.from(JSON.stringify({ aes, uid: Number(userid) || userid, token })))
        .toString('hex')
        .toUpperCase();
    } catch {
      throw new Error('酷狗喜欢同步初始化失败');
    }
    const cipher = crypto.createCipheriv('aes-128-cbc', Buffer.from(aesKey, 'utf8'), Buffer.from(aesIv, 'utf8'));
    const body = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
    const qs = new URLSearchParams({
      appid: '1005',
      clientver: '20489',
      mid,
      clienttime: String(clienttime),
      key,
      dfid: '-',
      p,
      ...(extraParams || {}),
    }).toString();
    const r = await requestBuffer(`https://gateway.kugou.com${path}?${qs}`, {
      method: 'POST',
      headers: {
        'x-router': 'cloudlist.service.kugou.com',
        dfid: '-',
        clienttime: String(clienttime),
        mid,
        'kg-rc': '1',
        'kg-thash': '5d816a0',
        'kg-rec': '1',
        'kg-rf': 'B9EDA08A64250DEFFBCADDEE00F8F25F',
        'Content-Type': 'application/json;charset=utf-8',
        'User-Agent': 'Android15-1070-11083-46-0-DiscoveryDRADProtocol-wifi',
      },
      body,
      timeout: 15000,
    });
    let text = '';
    try {
      const d = crypto.createDecipheriv('aes-128-cbc', Buffer.from(aesKey, 'utf8'), Buffer.from(aesIv, 'utf8'));
      text = Buffer.concat([d.update(r.buffer), d.final()]).toString('utf8');
    } catch { text = ''; }
    if (!text) text = r.buffer.toString('utf8');
    let j = null;
    try { j = JSON.parse(text); } catch { throw new Error('酷狗云歌单接口返回异常'); }
    if (!j || j.status === 0 || (j.error_code && j.error_code !== 0) || (j.errcode && j.errcode !== 0)) {
      throw new Error((j && (j.error || j.errmsg || j.message || j.msg)) || '酷狗操作失败（登录可能已过期）');
    }
    return j;
  }

  async _kugouHeartInfo(a, force = false) {
    const key = `kugou:${a.uid}`;
    const hit = this._likeCached('kugou', a.uid, force ? 0 : 45000);
    if (hit && hit.info) return hit.info;
    const info = { hashes: new Set(), fileids: new Map() };
    const j = await json(`https://m.kugou.com/plist/list/1?json=true&page=1&pagesize=500`, {
      headers: { Referer: 'https://m.kugou.com/', Cookie: a.cookie },
    });
    const m = j && (j.info || {});
    const list = (m.list && (m.list.info || m.list)) || [];
    for (const x of list) {
      if (!x) continue;
      const hash = String(x.hash || x.FileHash || '').toUpperCase();
      if (!hash) continue;
      info.hashes.add(hash);
      const fid = x.fileid ?? x.fileId ?? x.FileId ?? x.file_id ?? x.audio_id ?? x.id;
      if (fid != null && fid !== '') info.fileids.set(hash, String(fid));
    }
    this._likeCache.set(key, { ts: Date.now(), info });
    return info;
  }

  async _kugouSetLike(a, song, id, like) {
    const cred = parseKugouCookie(a.cookie);
    const userid = cred.userid;
    const token = cred.token;
    const hash = String(id).toUpperCase();
    if (like) {
      const name = [song.artist, song.title].filter(Boolean).join(' - ') || hash;
      const dataMap = {
        userid,
        token,
        listid: 1,
        list_ver: 0,
        type: 0,
        slow_upload: 1,
        scene: 'false;null',
        data: [
          {
            number: 1,
            name,
            hash,
            size: 0,
            sort: 0,
            timelen: 0,
            bitrate: 0,
            album_id: Number((song.extra && song.extra.albumId) || 0),
            mixsongid: Number((song.extra && song.extra.mixSongId) || 0),
          },
        ],
      };
      const now = Math.floor(Date.now() / 1000);
      await this._kgCloud('/cloudlist.service/v6/add_song', dataMap, a, {
        last_time: String(now),
        last_area: 'gztx',
        userid: String(userid),
        token: String(token),
      });
    } else {
      let fid = '';
      try {
        const info = await this._kugouHeartInfo(a, true);
        fid = info.fileids.get(hash) || '';
      } catch { /* ignore */ }
      if (!fid) throw new Error('酷狗「我喜欢」里没有找到这首歌，可能尚未收藏或登录已过期');
      await this._kgCloud('/v4/delete_songs', { listid: 1, userid, data: [{ fileid: Number(fid) }], type: 0, token, list_ver: 0 }, a);
    }
    this._likeCache.delete(`kugou:${a.uid}`);
  }

  /* ------------------------------------------------------------ 哔哩哔哩：点赞 */
  _biliCsrf(a) {
    for (const part of String(a.cookie || '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0 && part.slice(0, i).trim() === 'bili_jct') return part.slice(i + 1).trim();
    }
    return '';
  }

  async _biliLiked(bvid, a, force = false) {
    const key = `bilibili:${a.uid}`;
    const hit = this._likeCached('bilibili', a.uid, force ? 0 : 90000);
    if (hit && hit.map && hit.map.has(String(bvid))) return hit.map.get(String(bvid));
    let liked = null;
    try {
      const j = await json(`https://api.bilibili.com/x/web-interface/archive/has/like?bvid=${encodeURIComponent(bvid)}`, {
        headers: { ...BILI_HEADERS, Cookie: a.cookie },
      });
      if (j && j.code === 0) liked = Number(j.data) === 1;
    } catch { liked = null; }
    if (!hit || !hit.map) this._likeCache.set(key, { ts: Date.now(), map: new Map() });
    else hit.ts = Date.now();
    if (liked !== null) this._likeCache.get(key).map.set(String(bvid), liked);
    return liked;
  }

  async _biliSetLike(a, bvid, like) {
    const csrf = this._biliCsrf(a);
    if (!csrf) throw new Error('哔哩哔哩凭证缺少 bili_jct，请重新扫码关联');
    const j = await json('https://api.bilibili.com/x/web-interface/archive/like', {
      method: 'POST',
      headers: { ...BILI_HEADERS, Cookie: a.cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ bvid, like: like ? '1' : '2', csrf }).toString(),
    });
    if (!j || (j.code !== 0 && !(like && j.code === 65006))) {
      if (j && j.code === -101) throw new Error('哔哩哔哩登录已过期，请重新扫码关联');
      throw new Error((j && j.message) || '哔哩哔哩点赞操作失败');
    }
    const hit = this._likeCache.get(`bilibili:${a.uid}`);
    if (!hit || !hit.map) this._likeCache.set(`bilibili:${a.uid}`, { ts: Date.now(), map: new Map([[String(bvid), !!like]]) });
    else hit.map.set(String(bvid), !!like);
  }

  /* ------------------------------------------------------------ 网易云 */
  async _nePlaylists() {
    const a = this._all().netease;
    if (!a || !a.loggedIn) throw new Error('请先关联网易云音乐账号');
    const j = await weapi('/user/playlist', { uid: a.uid, limit: 1000, offset: 0, includeVideo: true }, a.cookie);
    const list = (j && j.playlist) || [];
    if (j && j.code && j.code !== 200 && !list.length) throw new Error('读取网易云歌单失败，请重新关联账号');
    const myId = String(a.uid);
    return list
      .filter((pl) => pl && pl.id)
      .map((pl) => ({
        platform: 'netease',
        kind: 'playlist',
        id: String(pl.id),
        name: pl.name || '未命名歌单',
        cover: pl.coverImgUrl || '',
        count: Number(pl.trackCount) || 0,
        creator: (pl.creator && pl.creator.nickname) || '',
        mine: String(pl.userId || (pl.creator && pl.creator.userId) || '') === myId,
        special: pl.specialType === 5,
      }));
  }

  async _nePlaylistSongs(id, { page = 1, pageSize = 100 } = {}) {
    const a = this._all().netease;
    if (!a || !a.loggedIn) throw new Error('请先关联网易云音乐账号');
    const j = await weapi('/v6/playlist/detail', { id: String(id), n: 100000, s: 8 }, a.cookie);
    if (j && j.code && j.code !== 200) throw new Error('读取歌单内容失败（可能需要重新关联账号）');
    const pl = (j && j.playlist) || {};
    const tracks = pl.tracks || [];
    // v5.31：按 trackIds 顺序分页（默认每页 100 首），大歌单滚到底再续拉下一页；聚合分类时可传 pageSize: 500 一次多取
    const PAGE_SIZE = Math.min(500, Math.max(1, parseInt(pageSize, 10) || 100));
    const pg = Math.max(1, parseInt(page, 10) || 1);
    const ids = Array.isArray(pl.trackIds) && pl.trackIds.length
      ? pl.trackIds.map((t) => t.id).filter(Boolean)
      : tracks.map((t) => t.id).filter(Boolean);
    const total = ids.length || tracks.length;
    const start = (pg - 1) * PAGE_SIZE;
    const pageIds = ids.slice(start, start + PAGE_SIZE);
    const byId = new Map(tracks.filter(Boolean).map((t) => [String(t.id), t]));
    let pageSongs;
    if (pageIds.length) {
      const missing = pageIds.filter((x) => !byId.has(String(x)));
      if (missing.length) {
        // 部分歌单 detail 只返回前若干首，用 song/detail 只补当前页缺的
        try {
          const extra = await weapi('/v3/song/detail', { c: JSON.stringify(missing.map((x) => ({ id: x }))) }, a.cookie);
          for (const s of (extra.songs || [])) byId.set(String(s.id), s);
        } catch { /* ignore */ }
      }
      pageSongs = pageIds.map((x) => byId.get(String(x))).filter(Boolean).map(mapNetease);
    } else if (!ids.length) {
      pageSongs = tracks.slice(start, start + PAGE_SIZE).map(mapNetease);
    } else {
      pageSongs = [];
    }
    return {
      platform: 'netease',
      playlist: {
        id: String(id),
        name: pl.name || '歌单',
        cover: pl.coverImgUrl || '',
        count: pl.trackCount || total,
        creator: (pl.creator && pl.creator.nickname) || '',
        desc: pl.description || '',
      },
      songs: pageSongs,
      total,
      page: pg,
      more: start + PAGE_SIZE < total,
    };
  }

  /* ------------------------------------------------------------ 哔哩哔哩 */
  async _biliPlaylists() {
    const a = this._all().bilibili;
    if (!a || !a.loggedIn) throw new Error('请先关联哔哩哔哩账号');
    const hdr = { ...BILI_HEADERS, Cookie: a.cookie };
    const out = [];
    try {
      const j = await json(`https://api.bilibili.com/x/v3/fav/folder/created/list-all?up_mid=${encodeURIComponent(a.uid)}`, { headers: hdr });
      for (const f of (j?.data?.list || [])) {
        out.push({
          platform: 'bilibili',
          kind: 'fav',
          id: String(f.id),
          name: f.title || '收藏夹',
          cover: f.cover || '',
          count: Number(f.media_count) || 0,
          creator: a.nickname || '',
          mine: true,
          special: false,
        });
      }
    } catch { /* ignore */ }
    try {
      const j = await json(`https://api.bilibili.com/x/v3/fav/folder/collected/list?up_mid=${encodeURIComponent(a.uid)}&pn=1&ps=50&platform=web`, { headers: hdr });
      for (const f of (j?.data?.list || [])) {
        out.push({
          platform: 'bilibili',
          kind: 'fav',
          id: String(f.id),
          name: f.title || '收藏夹',
          cover: f.cover || '',
          count: Number(f.media_count) || 0,
          creator: (f.upper && f.upper.name) || '',
          mine: false,
          special: false,
        });
      }
    } catch { /* ignore */ }
    if (!out.length) {
      // 可能是接口风控或无收藏夹
      const j = await json(`https://api.bilibili.com/x/v3/fav/folder/created/list-all?up_mid=${encodeURIComponent(a.uid)}`, { headers: hdr });
      if (j && j.code !== 0) throw new Error(j.message || '读取哔哩哔哩收藏夹失败');
    }
    return out;
  }

  async _biliPlaylistSongs(id, { page = 1 } = {}) {
    const a = this._all().bilibili;
    if (!a || !a.loggedIn) throw new Error('请先关联哔哩哔哩账号');
    const hdr = { ...BILI_HEADERS, Cookie: a.cookie };
    const j = await json(
      `https://api.bilibili.com/x/v3/fav/resource/list?media_id=${encodeURIComponent(id)}&pn=${page}&ps=40&platform=web&order=mtime&type=0&tid=0`,
      { headers: hdr }
    );
    if (!j || j.code !== 0) throw new Error((j && j.message) || '读取收藏夹内容失败');
    const info = j.data.info || {};
    const medias = (j.data.medias || []).filter((m) => m && m.bvid && Number(m.type) === 2);
    const songs = medias.map((m) => {
      let cover = m.cover || '';
      if (cover.startsWith('//')) cover = 'https:' + cover;
      return {
        uid: `bilibili:${m.bvid}`,
        platform: 'bilibili',
        id: m.bvid,
        title: m.title || '未知视频',
        artist: (m.upper && m.upper.name) || '未知 UP 主',
        album: info.title || '哔哩哔哩收藏夹',
        cover,
        duration: Number(m.duration) || 0,
        vip: false,
        extra: { aid: m.id, cid: Number(m.cid) || null },
        // v5.31：收藏时间（unix 秒），供歌单「最近添加 / 最早添加」排序
        addedAt: Number(m.fav_time) || Number(m.ctime) || Number(m.pubtime) || 0,
        url: `https://www.bilibili.com/video/${m.bvid}`,
      };
    });
    let firstCover = info.cover || '';
    if (firstCover.startsWith('//')) firstCover = 'https:' + firstCover;
    if (!firstCover && songs[0]) firstCover = songs[0].cover;
    return {
      platform: 'bilibili',
      playlist: {
        id: String(id),
        name: info.title || '收藏夹',
        cover: firstCover,
        count: Number(info.media_count) || songs.length,
        creator: a.nickname || '',
        desc: info.intro || '',
      },
      songs,
      total: Number(info.media_count) || songs.length,
      page,
      more: !!j.data.has_more,
    };
  }

  /* ------------------------------------------------------------ QQ 音乐 */
  async _qqPlaylists() {
    const a = this._all().qq;
    if (!a || !a.loggedIn) throw new Error('请先关联 QQ 音乐账号');
    const cred = parseQQCookie(a.cookie);
    const j = await json(
      `https://c.y.qq.com/rsc/fcgi-bin/fcg_user_created_diss?hostuin=${encodeURIComponent(cred.uin)}&format=json&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0&sin=0&size=200`,
      { headers: { Referer: 'https://y.qq.com/', Cookie: a.cookie } }
    );
    const list = j?.data?.disslist || [];
    if (j && j.code && j.code !== 0 && !list.length) throw new Error(j.message || '读取 QQ 音乐歌单失败，请重新关联账号');
    return list
      .filter((d) => d && String(d.dissid || d.tid) && String(d.dissid || d.tid) !== '0')
      .map((d) => {
        let cover = d.diss_cover || d.logo || '';
        if (cover && cover.startsWith('http://')) cover = cover.replace('http://', 'https://');
        return {
          platform: 'qq',
          kind: 'playlist',
          id: String(d.dissid || d.tid),
          name: d.dissname || d.diss_name || '未命名歌单',
          cover,
          count: Number(d.song_cnt) || 0,
          creator: a.nickname || '',
          mine: true,
          special: false,
        };
      });
  }

  async _qqPlaylistSongs(id, { limit = 10000 } = {}) {
    const a = this._all().qq;
    if (!a || !a.loggedIn) throw new Error('请先关联 QQ 音乐账号');
    const cred = parseQQCookie(a.cookie);
    const gtk = hash33(cred.skey || '');
    const j = await json(
      `https://c.y.qq.com/qzone-music/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?type=1&json=1&utf8=1&onlysong=0&disstid=${encodeURIComponent(id)}&format=json&g_tk=${gtk}&loginUin=${encodeURIComponent(cred.uin)}&hostUin=0&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0`,
      { headers: { Referer: 'https://y.qq.com/', Cookie: a.cookie } }
    );
    const cd = (j && j.cdlist && j.cdlist[0]) || null;
    if (!cd) throw new Error('读取 QQ 音乐歌单内容失败（Cookie 可能已过期或歌单为私密）');
    const rawList = cd.songlist || [];
    const songs = rawList.filter((s) => s && s.mid).map(mapQQ);
    return {
      platform: 'qq',
      playlist: {
        id: String(id),
        name: cd.dissname || '歌单',
        cover: cd.logo || '',
        count: Number(cd.songnum) || songs.length,
        creator: cd.nickname || a.nickname || '',
        desc: cd.desc || '',
      },
      songs: songs.slice(0, limit),
      total: songs.length,
      more: songs.length > limit,
    };
  }

  /* ------------------------------------------------------------ 酷狗音乐 */
  async _kugouPlaylists() {
    const a = this._all().kugou;
    if (!a || !a.loggedIn) throw new Error('请先关联酷狗音乐账号');
    if (!a.uid) return [];
    // 酷狗公开资料页接口：/plist/list/<userid>?json=true
    try {
      const j = await json(`https://m.kugou.com/plist/list/${encodeURIComponent(a.uid)}?json=true&page=1&pagesize=50`, {
        headers: { Referer: 'https://m.kugou.com/', Cookie: a.cookie },
      });
      const list = (j?.info?.list?.info) || (j?.info?.list) || (j?.info?.list?.list?.info) || [];
      const out = list
        .filter((d) => d && d.specialid)
        .map((d) => ({
          platform: 'kugou',
          kind: 'playlist',
          id: String(d.specialid),
          name: d.specialname || '未命名歌单',
          cover: d.imgurl || '',
          count: Number(d.songcount) || Number(d.play_count) || 0,
          creator: a.nickname || '',
          mine: true,
          special: Number(d.specialid) === 1,
        }));
      // v5.39：酷狗「我喜欢的音乐」固定为 listid=1，可能不在用户歌单列表里，单独补到最前面
      if (!out.some((x) => x.id === '1')) {
        try {
          const hj = await json('https://m.kugou.com/plist/list/1?json=true&page=1&pagesize=1', {
            headers: { Referer: 'https://m.kugou.com/', Cookie: a.cookie },
          });
          const hi = hj?.info || {};
          if (hi && (hi.specialid === 1 || hi.specialid === '1' || hi.list)) {
            out.unshift({
              platform: 'kugou',
              kind: 'playlist',
              id: '1',
              name: hi.specialname || '我喜欢的音乐',
              cover: hi.imgurl || '',
              count: Number(hi.songcount) || 0,
              creator: hi.nickname || a.nickname || '',
              mine: true,
              special: true,
            });
          }
        } catch { /* ignore */ }
      }
      return out;
    } catch {
      return [];
    }
  }

  async _kugouPlaylistSongs(id, { page = 1, pageSize = 500 } = {}) {
    const a = this._all().kugou;
    if (!a || !a.loggedIn) throw new Error('请先关联酷狗音乐账号');
    const pg = Math.max(1, parseInt(page, 10) || 1);
    const ps = Math.min(1000, Math.max(1, parseInt(pageSize, 10) || 500));
    const j = await json(
      `https://m.kugou.com/plist/list/${encodeURIComponent(id)}?json=true&page=${pg}&pagesize=${ps}`,
      { headers: { Referer: 'https://m.kugou.com/', Cookie: a.cookie } }
    );
    const info = j?.info || {};
    const list = (info?.list?.info) || (info?.list) || [];
    const songs = list
      .filter((x) => x && (x.hash || x.FileHash))
      .map((x) => ({
        uid: `kugou:${x.hash || x.FileHash}`,
        platform: 'kugou',
        id: x.hash || x.FileHash,
        title: x.filename || x.songname || '未知歌曲',
        artist: String(x.singername || '').replace(/、/g, ' / ') || '未知歌手',
        album: x.album_name || x.albumname || '',
        cover: x.imgurl ? String(x.imgurl).replace('{size}', '400') : '',
        duration: Number(x.timelen) ? Math.round(Number(x.timelen) / 1000) : 0,
        vip: false,
        extra: { albumId: x.album_id || x.albumid || '' },
        url: `https://www.kugou.com/song/#hash=${x.hash || x.FileHash}`,
      }));
    return {
      platform: 'kugou',
      playlist: {
        id: String(id),
        name: info.specialname || '酷狗歌单',
        cover: info.imgurl || '',
        count: Number(info.songcount) || songs.length,
        creator: info.nickname || a.nickname || '',
        desc: info.intro || '',
      },
      songs,
      total: Math.max(Number(info.songcount) || 0, (pg - 1) * ps + songs.length),
      page: pg,
      more: songs.length >= ps && pg * ps < Math.max(Number(info.songcount) || 0, pg * ps + 1),
    };
  }

  /* ------------------------------------------------------------ v5.40：汽水音乐 / YouTube Music / Spotify / Apple Music 歌单 */
  async _qishuiPlaylists() {
    const a = this._all().qishui;
    if (!a || !a.loggedIn) throw new Error('请先关联汽水音乐账号');
    return qishuiP.userPlaylists(a.cookie);
  }

  async _qishuiPlaylistSongs(id, { page = 1, pageSize = 500 } = {}) {
    const a = this._all().qishui;
    if (!a || !a.loggedIn) throw new Error('请先关联汽水音乐账号');
    const r = await qishuiP.userPlaylistSongs(a.cookie, id, { page, pageSize });
    const info = r.playlist || {};
    const songs = r.songs || [];
    return {
      platform: 'qishui',
      playlist: {
        id: String(id),
        name: info.name || '汽水音乐歌单',
        cover: info.cover || (songs[0] && songs[0].cover) || '',
        count: Number(info.songCount) || r.total || songs.length,
        creator: info.creator || a.nickname || '',
        desc: info.description || '',
      },
      songs,
      total: Number(r.total) || songs.length,
      page: 1,
      more: false,
    };
  }

  async _youtubePlaylists() {
    const a = this._all().youtube;
    if (!a || !a.loggedIn) throw new Error('请先关联 YouTube Music 账号');
    return youtubeP.userPlaylists(a.cookie);
  }

  async _youtubePlaylistSongs(id, { page = 1, pageSize = 500 } = {}) {
    const a = this._all().youtube;
    if (!a || !a.loggedIn) throw new Error('请先关联 YouTube Music 账号');
    const r = await youtubeP.userPlaylistSongs(a.cookie, id, { page, pageSize });
    const info = r.playlist || {};
    const songs = r.songs || [];
    return {
      platform: 'youtube',
      playlist: {
        id: String(id).replace(/^VL/, ''),
        name: info.name || 'YouTube Music 歌单',
        cover: info.cover || (songs[0] && songs[0].cover) || '',
        count: Number(info.songCount) || r.total || songs.length,
        creator: info.creator || a.nickname || '',
        desc: info.description || '',
      },
      songs,
      total: Number(r.total) || songs.length,
      page: 1,
      more: false,
    };
  }

  async _spotifyPlaylists() {
    const a = this._all().spotify;
    if (!a || !a.loggedIn) throw new Error('请先关联 Spotify 凭证');
    return spotifyP.userPlaylists(a.cookie);
  }

  async _spotifyPlaylistSongs(id, { page = 1, pageSize = 500 } = {}) {
    const a = this._all().spotify;
    if (!a || !a.loggedIn) throw new Error('请先关联 Spotify 凭证');
    const r = await spotifyP.userPlaylistSongs(a.cookie, id, { page, pageSize });
    const info = r.playlist || {};
    const songs = r.songs || [];
    return {
      platform: 'spotify',
      playlist: {
        id: String(id),
        name: info.name || 'Spotify 歌单',
        cover: info.cover || (songs[0] && songs[0].cover) || '',
        count: Number(info.songCount) || r.total || songs.length,
        creator: info.creator || a.nickname || '',
        desc: info.description || '',
      },
      songs,
      total: Number(r.total) || songs.length,
      page: 1,
      more: false,
    };
  }

  /** Apple Music 公开接口不提供歌单；侧栏「我的音乐」会显示空状态提示 */
  async _applePlaylists() {
    return [];
  }

  async _applePlaylistSongs() {
    return {
      platform: 'apple',
      playlist: { id: '', name: 'Apple Music', cover: '', count: 0, creator: '', desc: '' },
      songs: [],
      total: 0,
      page: 1,
      more: false,
    };
  }
}

module.exports = { Accounts, maskUid };