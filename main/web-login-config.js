'use strict';
/**
 * 第三方平台官方网页登录窗口配置（Cookie 读取范围、登录态就绪判定与 Cookie 提取规则）。
 * 从 main.js 拆出的纯配置模块，便于审计与维护。
 */
module.exports = {
  netease: {
    title: "网易云音乐 · 官方网页登录",
    url: "https://music.163.com/",
    cookieUrl: "https://music.163.com/",
    partition: "netease-web-login",
    preload: "netease-web-preload.js",
    allow: /^https?:\/\/([a-z0-9-]+\.)*(163\.com|163yun\.com|126\.net|netease\.com)(\/|$)/i,
    ready: (cookies) => cookies.some((c) => c.name === 'MUSIC_U' && c.value),
    pick: (cookies) => {
      const keep = ['MUSIC_U', 'MUSIC_A', 'MUSIC_R_U', '__csrf', '__remember_me', 'NMTID', 'WEVNSM', 'os', 'mode', 'info', 'JSESSIONID-WYYY'];
      const picked = {};
      for (const c of cookies) if (c.value && keep.includes(c.name)) picked[c.name] = c.value;
      return Object.entries(picked).map(([k, v]) => `${k}=${v}`).join('; ');
    },
    failHint: "登录成功但读取账号信息失败，请重试"
  },
  qishui: {
    title: "汽水音乐 · 官方网页登录",
    url: "https://music.douyin.com/",
    cookieUrl: "https://music.douyin.com/",
    partition: "qishui-web-login",
    preload: null,
    allow: /^https?:\/\/([a-z0-9-]+\.)*(douyin\.com|qishui\.com|bytedance\.com|snssdk\.com|douyinpic\.com|byteimg\.com|volces\.com|zijieapi\.com)(\/|$)/i,
    ready: (cookies) => cookies.some((c) => /^(sessionid|sessionid_ss|sid_tt|sid_guard)$/i.test(c.name) && c.value),
    pick: () => '',
    failHint: "已检测到抖音登录态，但汽水音乐接口没有接受该会话；请关闭窗口改用「粘贴 Cookie」并粘贴 qishui.com 的完整 Cookie"
  }
};
