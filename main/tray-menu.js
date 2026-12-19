'use strict';

/**
 * v5.25：系统托盘右键菜单的纯数据构建器。
 * 不依赖 Electron，便于单元测试；main.js 拿到模板后交给 Menu.buildFromTemplate。
 * 每个平台都有独立子菜单：账号状态、进入我的音乐、每日推荐 / 心动电波、关联 / 切换账号、后台保持开关。
 */

const PLATFORM_TRAY = [
  { id: 'netease', name: '网易云音乐', daily: '每日推荐', radio: '心动电波', radioSupported: true },
  { id: 'qq', name: 'QQ音乐', daily: '每日推荐', radio: '', radioSupported: false },
  { id: 'kugou', name: '酷狗音乐', daily: '每日推荐', radio: '猜你喜欢（心动电波）', radioSupported: true },
  { id: 'bilibili', name: '哔哩哔哩', daily: '每日推荐', radio: '相关推荐（心动电波）', radioSupported: true },
];

const PLATFORM_BY_ID = {};
for (const p of PLATFORM_TRAY) PLATFORM_BY_ID[p.id] = p;

function clip(value, max) {
  const s = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  return s.slice(0, Math.max(1, max - 1)) + '…';
}

/** 归一每个平台的后台保持开关：缺省保持开启 */
function platformKeepMap(raw) {
  const out = {};
  const src = raw && typeof raw === 'object' ? raw : {};
  for (const p of PLATFORM_TRAY) out[p.id] = src[p.id] !== false;
  return out;
}

/**
 * @param {object} ctx
 * @param {object} ctx.playback { hasSong,title,artist,platform,isPlaying,loading,favorited }
 * @param {object} ctx.accounts accounts.status() 的结果
 * @param {object} ctx.settings 当前 settings
 * @param {boolean} ctx.visible 主窗口当前是否可见且未最小化
 * @param {(type:string)=>void} ctx.onControl
 * @param {(payload:object)=>void} ctx.onNav
 * @param {()=>void} ctx.onShow
 * @param {()=>void} ctx.onHide
 * @param {(platform:string, enabled:boolean)=>void} ctx.onTogglePlatformBg
 * @param {()=>void} ctx.onQuit
 */
function buildTrayTemplate(ctx) {
  const c = ctx || {};
  const pb = c.playback || {};
  const accts = c.accounts || {};
  const settings = c.settings || {};
  const keep = platformKeepMap(settings.platformBackground);
  const control = typeof c.onControl === 'function' ? c.onControl : () => {};
  const nav = typeof c.onNav === 'function' ? c.onNav : () => {};
  const show = typeof c.onShow === 'function' ? c.onShow : () => {};
  const hide = typeof c.onHide === 'function' ? c.onHide : () => {};
  const toggleBg = typeof c.onTogglePlatformBg === 'function' ? c.onTogglePlatformBg : () => {};
  const quit = typeof c.onQuit === 'function' ? c.onQuit : () => {};

  const items = [];

  /* 1. 当前播放信息 */
  let now = '未在播放';
  if (pb.hasSong) {
    const stateText = pb.isPlaying ? '正在播放' : pb.loading ? '正在加载' : '已暂停';
    const pInfo = PLATFORM_BY_ID[pb.platform];
    const who = pb.artist ? ` — ${pb.artist}` : '';
    const from = pInfo ? ` · ${pInfo.name}` : '';
    now = `${stateText}：${pb.title || '未知歌曲'}${who}${from}`;
  }
  items.push({ label: clip(now, 52), enabled: false });

  const canToggle = !!(pb.hasSong && !pb.loading);
  items.push({
    label: pb.isPlaying ? '暂停' : pb.loading ? '正在加载…' : '播放',
    enabled: canToggle,
    click: () => control('play-pause'),
  });
  items.push({ label: '上一首', enabled: !!pb.hasSong, click: () => control('prev') });
  items.push({ label: '下一首', enabled: !!pb.hasSong, click: () => control('next') });
  items.push({
    label: '喜欢当前歌曲',
    type: 'checkbox',
    checked: !!pb.favorited,
    enabled: !!pb.hasSong,
    click: () => control('fav-current'),
  });
  items.push({
    label: '桌面歌词',
    type: 'checkbox',
    checked: !!settings.desktopLyric,
    click: () => control('toggle-desktop-lyric'),
  });

  items.push({ type: 'separator' });
  if (c.visible) {
    items.push({ label: '隐藏到后台', click: () => hide() });
  } else {
    items.push({ label: '显示主界面', click: () => show() });
  }
  items.push({ type: 'separator' });

  /* 2. 每个平台的独立后台与入口 */
  for (const p of PLATFORM_TRAY) {
    const a = accts[p.id] || {};
    const logged = !!a.loggedIn;
    const sub = [];
    if (logged) {
      const vip = a.svip ? (a.vipLabel || 'SVIP') : a.vip ? (a.vipLabel || 'VIP') : '';
      sub.push({
        label: clip(`已关联：${a.nickname || '账号'}${vip ? ` · ${vip}` : ''}`, 40),
        enabled: false,
      });
    } else {
      sub.push({ label: '未关联账号', enabled: false });
    }
    sub.push({ type: 'separator' });
    if (logged) {
      sub.push({
        label: '进入我的音乐',
        click: () => nav({ type: 'open-mymusic', platform: p.id }),
      });
      sub.push({
        label: p.daily,
        click: () => nav({ type: 'open-pick', platform: p.id, kind: 'daily' }),
      });
      if (p.radioSupported) {
        sub.push({
          label: p.radio,
          click: () => nav({ type: 'open-pick', platform: p.id, kind: 'radio' }),
        });
      }
    } else {
      sub.push({
        label: '关联账号…',
        click: () => nav({ type: 'open-account', platform: p.id }),
      });
    }
    sub.push({ type: 'separator' });
    sub.push({
      label: '后台保持此平台',
      type: 'checkbox',
      checked: keep[p.id],
      click: (item) => toggleBg(p.id, !!(item && item.checked)),
    });
    if (logged) {
      sub.push({
        label: '切换 / 退出账号…',
        click: () => nav({ type: 'open-account', platform: p.id }),
      });
    }
    const title = logged ? `${p.name} · ${a.nickname || '已关联'}` : p.name;
    items.push({ label: clip(title, 28), submenu: sub });
  }

  items.push({ type: 'separator' });
  items.push({ label: '设置…', click: () => nav({ type: 'open-settings' }) });
  items.push({ type: 'separator' });
  items.push({ label: '退出 Fairy Music', click: () => quit() });

  return items;
}

module.exports = { PLATFORM_TRAY, PLATFORM_BY_ID, buildTrayTemplate, platformKeepMap };