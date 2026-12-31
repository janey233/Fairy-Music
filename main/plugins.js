'use strict';

/**
 * v5.32：Fairy Music 插件模块（主进程侧）
 *
 * 目录结构：
 *   <userData>/plugins/<id>/plugin.json    插件清单（id / name / version / author / description / category / entry / style / defaultEnabled）
 *   <userData>/plugins/<id>/<entry>        渲染层脚本（通过 define({ onEnable(api), onDisable(api) }) 注册）
 *   <userData>/plugins/<id>/<style>        可选样式文件（启用时注入 <style>，停用时移除）
 *
 * 内置插件放在应用目录 plugins/ 下，首次启动时复制到用户插件目录，和用户自己安装的插件一样可开关。
 * 安装方式：zip 压缩包（内置极简解压，支持 store / deflate）、本地文件夹、或从「示例插件模板」改一份再安装。
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const zlib = require('node:zlib');

const CATEGORIES = {
  appearance: '外观',
  theme: '主题',
  lyrics: '歌词',
  player: '播放',
  tool: '工具',
  other: '其他',
};

/** 插件可选能力白名单（基础 DOM/定时器始终可用且由宿主追踪清理，敏感桥不向插件开放） */
const PLUGIN_PERMISSIONS = Object.freeze({
  appearance: '外观增强：注入样式、挂载点、读取当前曲目与主题变量',
  lyrics: '歌词：读取当前歌词行与订阅歌词事件',
  playback: '播放控制：播放、暂停、上一首、下一首',
  storage: '插件独立存储：只读写本插件自己的数据',
  panel: '设置页自定义面板',
  theme: '主题：注册 / 注销自定义主题',
  media: '媒体：搜索 / 解析 MV 与哔哩哔哩视频',
  external: '外部链接：在系统浏览器打开 http(s) 链接',
});

function normalizePermissions(raw) {
  const list = Array.isArray(raw)
    ? raw
    : (typeof raw === 'string' ? raw.split(/[\s,，;；]+/) : []);
  const out = [];
  for (const item of list) {
    const key = String(item || '').trim().toLowerCase();
    if (PLUGIN_PERMISSIONS[key] && !out.includes(key)) out.push(key);
  }
  return out;
}

function safeId(s) {
  return String(s || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

function safeRel(rel) {
  const r = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!r || r.includes('..')) return '';
  return r;
}

function safeJoin(root, rel) {
  const base = path.resolve(root);
  const p = path.resolve(base, rel);
  if (p !== base && !p.startsWith(base + path.sep)) throw new Error('非法的插件路径');
  return p;
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function normalizeManifest(m, folderName) {
  if (!m || typeof m !== 'object') return null;
  const id = safeId(m.id || folderName);
  if (!id) return null;
  const cat = String(m.category || 'other');
  const hasPermissions = Object.prototype.hasOwnProperty.call(m, 'permissions');
  return {
    id,
    name: String(m.name || id).slice(0, 48),
    version: String(m.version || '1.0.0').slice(0, 24),
    author: String(m.author || '匿名作者').slice(0, 48),
    description: String(m.description || '').slice(0, 300),
    category: CATEGORIES[cat] ? cat : 'other',
    entry: safeRel(m.entry || 'index.js') || 'index.js',
    style: safeRel(m.style || ''),
    icon: String(m.icon || 'sparkle').slice(0, 24),
    defaultEnabled: m.defaultEnabled !== false,
    homepage: String(m.homepage || '').slice(0, 200),
    permissions: normalizePermissions(m.permissions),
    compatMode: !hasPermissions,
  };
}

/** 极简 zip 解压：只支持 store(0) / deflate(8) 且不带加密、非 zip64 的标准压缩包 */
function extractZip(buf, outDir) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error('不是有效的 zip 文件');
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 zip 文件');
  const total = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  let files = 0;
  for (let n = 0; n < total; n++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) break;
    const flags = buf.readUInt16LE(off + 8);
    const method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const lho = buf.readUInt32LE(off + 42);
    const name = buf.slice(off + 46, off + 46 + nameLen).toString('utf8').replace(/\\/g, '/');
    off += 46 + nameLen + extraLen + commentLen;
    if (!name || name.startsWith('__MACOSX/') || name.endsWith('/')) continue;
    if (name.includes('..') || name.startsWith('/')) continue;
    if (flags & 0x1) throw new Error('暂不支持带密码的 zip 压缩包');
    if (lho + 30 > buf.length) continue;
    const lNameLen = buf.readUInt16LE(lho + 26);
    const lExtraLen = buf.readUInt16LE(lho + 28);
    const dataStart = lho + 30 + lNameLen + lExtraLen;
    const comp = buf.slice(dataStart, dataStart + csize);
    let data;
    try {
      if (method === 0) data = comp;
      else if (method === 8) data = zlib.inflateRawSync(comp);
      else continue;
    } catch { continue; }
    const dest = safeJoin(outDir, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, data);
    files++;
  }
  if (!files) throw new Error('压缩包里没有可安装的文件');
  return files;
}

/** 在解压目录里找插件根（plugin.json 可能在根目录，也可能在唯一一层子目录里） */
function findPluginRoot(dir) {
  if (fs.existsSync(path.join(dir, 'plugin.json'))) return dir;
  let subs = [];
  try {
    subs = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== '__MACOSX').map((d) => path.join(dir, d.name));
  } catch { /* ignore */ }
  for (const d of subs) if (fs.existsSync(path.join(d, 'plugin.json'))) return d;
  return null;
}

const TEMPLATE_MANIFEST = {
  id: 'my-first-plugin',
  name: '我的第一个插件',
  version: '1.0.0',
  author: '你的名字',
  description: '在设置 → 插件里启用后，会在右下角弹出一条欢迎提示，并把主界面的圆角改成更大的弧度。',
  category: 'appearance',
  entry: 'index.js',
  style: 'style.css',
  icon: 'sparkle',
  defaultEnabled: false,
  permissions: ['appearance', 'storage'],
};

const TEMPLATE_JS = `/* Fairy Music 插件示例
 * define({ onEnable(api), onDisable(api) }) 注册插件生命周期。
 * 宿主会自动追踪并兜底清理本插件的定时器、DOM 事件监听、注入样式与挂载节点，
 * 即使 onDisable 漏写清理也不会残留。
 *
 * api 可用能力（按 plugin.json 的 permissions 声明开放）：
 *   api.toast(text, type)                         轻提示（type: 'info' | 'ok' | 'err'）
 *   api.on(event, cb) -> off                      监听 'track'/'state'/'route'/'lyric'（lyric 需 lyrics 权限）
 *   api.player.get()                              { song, playing, time, duration, route }
 *   api.player.play()/pause()/toggle()/next()/prev()（需 playback 权限）
 *   api.css(text) / api.mount(html, className)    注入本插件样式 / 挂载节点（需 appearance 权限）
 *   api.mountPoint('sidebar'|'nowplaying'|'body') 获取宿主允许的挂载点（需 appearance 权限）
 *   api.themeVars()                               读取当前主题 CSS 变量（需 appearance 权限）
 *   api.storage.get(key, def) / set(key, value)   插件独立存储（需 storage 权限）
 *   api.theme.register(def) / onChange(fn)        注册主题 / 订阅换肤（需 theme 权限）
 *   api.panel({ title, render })                  设置页自定义面板（需 panel 权限）
 *   api.media.mvSearch()/mvResolve()              MV / B 站检索（需 media 权限）
 *   api.external.open(url)                        浏览器打开链接（需 external 权限）
 *   api.version                                   应用版本号
 * 定时器：setTimeout / setInterval / requestAnimationFrame 可直接使用，宿主会按插件登记并在停用时清理。
 */
define({
  onEnable(api) {
    api.css('/* 由 index.js 与 style.css 共同控制 */');
    api.toast('「' + '我的第一个插件' + '」已启用', 'ok');
    var off = api.on('track', function (info) {
      if (info && info.song) document.title = (document.title || 'Fairy Music');
    });
    this._off = off;
  },
  onDisable(api) {
    if (this._off) this._off();
    api.toast('插件已停用', 'info');
  },
});
`;

const TEMPLATE_CSS = `/* Fairy Music 插件示例样式：启用时自动注入，停用时自动移除 */
.pl-card, .browse-tile, .song-row { transition: border-radius .35s ease; }
body.fairy-plugin-demo .pl-card { border-radius: 26px; }
`;

const TEMPLATE_README = `Fairy Music 插件模板
==================

1. 修改 plugin.json 里的 id / name / author / description（id 只能用小写字母、数字、- 和 _）。
2. 按插件实际用到的能力填写 plugin.json 的 permissions 数组（逗号分隔），可用值：
   appearance（外观样式/挂载/读曲目与主题变量）、lyrics（歌词读取）、playback（播放/暂停/上一首/下一首）、
   storage（插件独立存储）、panel（设置页面板）、theme（自定义主题）、media（MV 检索）、external（打开外部链接）。
   未声明 permissions 的旧插件会以「兼容模式」加载并给出温和提示，建议尽快补齐。
3. 在 index.js 里写 define({ onEnable(api) {...}, onDisable(api) {...} })。
   宿主会自动追踪并清理定时器、事件监听、注入的样式和挂载节点；但仍建议在 onDisable 里主动清理自己创建的资源。
4. 在 style.css 里写需要追加的样式（可留空，删除 plugin.json 里的 style 字段即可）。
5. 把整个文件夹压缩成 zip（也可不压缩），在「设置 → 插件 → 安装 zip 插件 / 从文件夹安装」里选择它。
`;

class PluginManager {
  constructor({ store, userData, builtinDir }) {
    this.store = store;
    this.baseDir = path.join(userData, 'plugins');
    this.builtinDir = builtinDir;
    this.builtinIds = new Set();
    try { fs.mkdirSync(this.baseDir, { recursive: true }); } catch { /* ignore */ }
  }

  enabledMap() {
    const s = this.store.get('settings') || {};
    return s.pluginsEnabled && typeof s.pluginsEnabled === 'object' && !Array.isArray(s.pluginsEnabled) ? s.pluginsEnabled : {};
  }

  isEnabled(id, manifest) {
    const m = this.enabledMap();
    if (Object.prototype.hasOwnProperty.call(m, id)) return !!m[id];
    // v5.36：插件默认关闭（首次安装后保持关闭，需在 设置 → 插件 手动开启）
    return false;
  }

  /** 首次启动 / 升级时把应用自带的示例 / 内置插件复制到用户插件目录 */
  syncBuiltin() {
    /* v5.58：桌面悬浮小组件、Poweramp 皮肤已正式并入应用，清理旧插件目录并迁移数据 */
    const RETIRED = ['fairy-theme-flat', 'fairy-desktop-widget', 'fairy-theme-poweramp', 'fairy-lyrics-spectrum'];
    const s = this.store.get('settings') || {};
    const pluginData = this.store.get('pluginData') || {};
    let dirty = false;
    let pdDirty = false;
    // 1) 旧主题插件导入的皮肤 → settings.flatSkins（保留原 id，导入卡继续可用）
    const oldTheme = pluginData['fairy-theme-poweramp'];
    if (oldTheme && Array.isArray(oldTheme.skins) && oldTheme.skins.length) {
      const cur = Array.isArray(s.flatSkins) ? s.flatSkins.slice() : [];
      const seen = new Set(cur.map((x) => x && x.id));
      for (const sk of oldTheme.skins) {
        if (!sk || typeof sk !== 'object' || !sk.id || seen.has(sk.id)) continue;
        if (!/^pa-[a-zA-Z0-9_-]{2,40}$/.test(String(sk.id))) continue;
        cur.push(sk);
        seen.add(sk.id);
      }
      if (cur.length) { s.flatSkins = cur.slice(0, 40); dirty = true; }
    }
    // 2) 旧悬浮小组件插件里的不透明度 → settings.widgetOpacity
    const oldWidget = pluginData['fairy-desktop-widget'];
    if (oldWidget && oldWidget.opacity != null) {
      const op = Number(oldWidget.opacity);
      // store 归一化后 widgetOpacity 默认就是 1，不能再用 == null 判断；插件数据只存在到本次迁移，直接覆盖默认值即可
      if (Number.isFinite(op) && op >= 55 && op <= 100 && (s.widgetOpacity == null || Number(s.widgetOpacity) === 1)) {
        s.widgetOpacity = op / 100;
        dirty = true;
      }
    }
    // 2.5) 旧悬浮小组件插件若处于开启状态，迁移为正式开关
    if (s.pluginsEnabled && s.pluginsEnabled['fairy-desktop-widget'] === true && s.desktopWidget !== true) {
      s.desktopWidget = true;
      dirty = true;
    }
    // 3) 旧 themeStyle（pa-preset-* / pa-xxx）→ 正式扁平风主题：themeStyle='flat' + flatSkin
    const legacyStyle = String(s.themeStyle || '');
    if (legacyStyle.startsWith('pa-')) {
      const presetMap = {
        'pa-preset-sand': 'sand',
        'pa-preset-amber': 'amber',
        'pa-preset-ocean': 'ocean',
        'pa-preset-mono': 'mono',
      };
      let skin = presetMap[legacyStyle] || '';
      if (!skin) {
        const imported = Array.isArray(s.flatSkins) ? s.flatSkins : [];
        skin = imported.some((x) => x && x.id === legacyStyle) ? legacyStyle : 'sand';
      }
      s.flatSkin = skin;
      s.themeStyle = 'flat';
      dirty = true;
    } else if (s.themeStyle === 'flat' && !s.flatSkin) {
      s.flatSkin = 'sand';
      dirty = true;
    } else if (s.themeStyle === 'vinyl') {
      // v6.7.1：暗夜黑胶主题已移除，旧存档回退到液态玻璃
      s.themeStyle = 'glass';
      dirty = true;
    }
    // 2.6) v5.73：歌词频谱插件转正 —— 旧插件配置迁入正式设置（仅迁一次，随后旧插件目录与数据会被清理）
    const oldSpec = pluginData['fairy-lyrics-spectrum'];
    if (oldSpec && typeof oldSpec === 'object') {
      const mode = String(oldSpec.mode || '');
      if (['bottom', 'cover', 'bar'].includes(mode)) { s.lyricsSpecMode = mode; dirty = true; }
      const op = Number(oldSpec.opacity);
      if (Number.isFinite(op) && op >= 0.15 && op <= 1) { s.lyricsSpecOpacity = op; dirty = true; }
      const ht = Number(oldSpec.height);
      if (Number.isFinite(ht) && ht >= 0.5 && ht <= 1.8) { s.lyricsSpecHeight = ht; dirty = true; }
      if (typeof oldSpec.focus === 'boolean') { s.lyricsSpecFocus = oldSpec.focus; dirty = true; }
      s.lyricsSpec = true;
    }
    // v5.74：插件首次启动默认全部关闭，不再自动开启任何内置插件；用户在设置里手动开启后才会生效
    for (const rid of RETIRED) {
      try { fs.rmSync(path.join(this.baseDir, rid), { recursive: true, force: true }); } catch { /* ignore */ }
      if (s.pluginsEnabled && Object.prototype.hasOwnProperty.call(s.pluginsEnabled, rid)) {
        delete s.pluginsEnabled[rid];
        dirty = true;
      }
      if (pluginData && Object.prototype.hasOwnProperty.call(pluginData, rid)) {
        delete pluginData[rid];
        pdDirty = true;
      }
    }
    if (dirty) this.store.set('settings', s);
    if (pdDirty) this.store.set('pluginData', pluginData);
    if (!this.builtinDir || !fs.existsSync(this.builtinDir)) return;
    let dirs = [];
    try { dirs = fs.readdirSync(this.builtinDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return; }
    for (const name of dirs) {
      const src = path.join(this.builtinDir, name);
      const m = normalizeManifest(readJson(path.join(src, 'plugin.json')), name);
      if (!m) continue;
      this.builtinIds.add(m.id);
      const dst = path.join(this.baseDir, m.id);
      const curRaw = readJson(path.join(dst, 'plugin.json'));
      // 版本号与内置文件内容均一致才跳过，避免代码已修复但版本号未变导致用户目录残留旧缓存插件
      if (curRaw && String(curRaw.version || '') === m.version && fs.existsSync(path.join(dst, m.entry))) {
        try {
          let same = true;
          for (const fn of fs.readdirSync(src)) {
            const st = fs.statSync(path.join(src, fn));
            if (!st.isFile()) continue;
            const dp = path.join(dst, fn);
            if (!fs.existsSync(dp) || fs.readFileSync(dp).compare(fs.readFileSync(path.join(src, fn))) !== 0) { same = false; break; }
          }
          if (same) continue;
        } catch { /* 读取异常则继续覆盖同步 */ }
      }
      try {
        fs.rmSync(dst, { recursive: true, force: true });
        fs.cpSync(src, dst, { recursive: true });
      } catch (err) {
        console.error('[plugins] sync builtin failed:', err.message);
      }
    }
  }

  scan() {
    const out = [];
    let dirs = [];
    try {
      dirs = fs.readdirSync(this.baseDir, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name);
    } catch { return out; }
    for (const name of dirs) {
      const dir = path.join(this.baseDir, name);
      const raw = readJson(path.join(dir, 'plugin.json'));
      const m = normalizeManifest(raw, name);
      if (!m) continue;
      // 目录名与清单 id 不一致时以清单 id 为准，避免重复条目
      if (m.id !== name) continue;
      out.push({ ...m, builtin: this.builtinIds.has(m.id), size: (() => { try { const st = fs.statSync(path.join(dir, m.entry)); return st.size; } catch { return 0; } })() });
    }
    out.sort((a, b) => (Number(b.builtin) - Number(a.builtin)) || a.name.localeCompare(b.name, 'zh'));
    return out;
  }

  listPublic() {
    return this.scan().map((p) => ({ ...p, enabled: this.isEnabled(p.id, p) }));
  }

  /** 读取插件元信息 + 脚本 + 样式代码，供渲染层加载 */
  read(id) {
    const pid = safeId(id);
    if (!pid) throw new Error('无效的插件 ID');
    const dir = safeJoin(this.baseDir, pid);
    const raw = readJson(path.join(dir, 'plugin.json'));
    const m = normalizeManifest(raw, pid);
    if (!m || m.id !== pid) throw new Error('插件不存在或清单已损坏');
    let code = '';
    let style = '';
    try { code = fs.readFileSync(safeJoin(dir, m.entry), 'utf8'); } catch { throw new Error('找不到插件入口脚本 ' + m.entry); }
    if (m.style) { try { style = fs.readFileSync(safeJoin(dir, m.style), 'utf8'); } catch { style = ''; } }
    return { plugin: { ...m, builtin: this.builtinIds.has(m.id), enabled: this.isEnabled(m.id, m) }, code: String(code).slice(0, 200000), style: String(style).slice(0, 200000) };
  }

  setEnabled(id, on) {
    const pid = safeId(id);
    const s = this.store.get('settings');
    const map = { ...(s.pluginsEnabled || {}) };
    map[pid] = !!on;
    s.pluginsEnabled = map;
    this.store.set('settings', s);
    return this.listPublic();
  }

  _installInto(rootDir) {
    const raw = readJson(path.join(rootDir, 'plugin.json'));
    const m = normalizeManifest(raw, path.basename(rootDir));
    if (!m) throw new Error('插件清单 plugin.json 缺失或格式不正确');
    if (!fs.existsSync(safeJoin(rootDir, m.entry))) throw new Error(`插件入口脚本 ${m.entry} 不存在`);
    const dst = path.join(this.baseDir, m.id);
    fs.rmSync(dst, { recursive: true, force: true });
    fs.cpSync(rootDir, dst, { recursive: true });
    this.builtinIds.delete(m.id);
    return m;
  }

  async installZipFile(filePath) {
    const buf = await fsp.readFile(filePath);
    const tmpRoot = path.join(this.baseDir, '.tmp-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
    fs.mkdirSync(tmpRoot, { recursive: true });
    try {
      extractZip(buf, tmpRoot);
      const root = findPluginRoot(tmpRoot);
      if (!root) throw new Error('压缩包里没有找到 plugin.json');
      const m = this._installInto(root);
      return { ...m, builtin: false, enabled: this.isEnabled(m.id, m) };
    } finally {
      try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }

  async installFolder(folderPath) {
    const src = path.resolve(String(folderPath || ''));
    if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) throw new Error('选择的不是有效文件夹');
    const root = findPluginRoot(src) || src;
    const m = this._installInto(root);
    return { ...m, builtin: false, enabled: this.isEnabled(m.id, m) };
  }

  remove(id) {
    const pid = safeId(id);
    if (!pid) throw new Error('无效的插件 ID');
    fs.rmSync(safeJoin(this.baseDir, pid), { recursive: true, force: true });
    const s = this.store.get('settings');
    const map = { ...(s.pluginsEnabled || {}) };
    delete map[pid];
    s.pluginsEnabled = map;
    this.store.set('settings', s);
    return this.listPublic();
  }

  getData(id) {
    const all = this.store.get('pluginData') || {};
    const d = all[safeId(id)];
    return d && typeof d === 'object' ? d : {};
  }

  setData(id, data) {
    const pid = safeId(id);
    if (!pid) return {};
    const all = { ...(this.store.get('pluginData') || {}) };
    all[pid] = data && typeof data === 'object' ? data : {};
    this.store.set('pluginData', all);
    return all[pid];
  }

  /** 导出示例插件模板到下载目录，方便用户改完后自己安装 */
  async exportTemplate(downloadDir) {
    const base = path.join(downloadDir || this.baseDir, 'FairyMusic-插件模板');
    const dir = path.join(base, 'my-first-plugin');
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(path.join(dir, 'plugin.json'), JSON.stringify(TEMPLATE_MANIFEST, null, 2), 'utf8');
    await fsp.writeFile(path.join(dir, 'index.js'), TEMPLATE_JS, 'utf8');
    await fsp.writeFile(path.join(dir, 'style.css'), TEMPLATE_CSS, 'utf8');
    await fsp.writeFile(path.join(base, 'README.txt'), TEMPLATE_README, 'utf8');
    return dir;
  }
}

module.exports = { PluginManager, CATEGORIES, extractZip, normalizeManifest, normalizePermissions, PLUGIN_PERMISSIONS, TEMPLATE_MANIFEST, TEMPLATE_JS, TEMPLATE_README };