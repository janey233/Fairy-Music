#!/usr/bin/env node
/* ======================================================================
 * 多主题截图冒烟脚本（隔离实例，不碰正式版配置与正在运行的 Fairy Music）
 *
 * 用法：
 *   node tools/capture-themes.mjs                 # 截全部正式内置主题
 *   node tools/capture-themes.mjs --themes=glass,flat
 *   npm run shots:themes
 *
 * 行为：
 *   - 用 node_modules 里的 Electron 二进制启动源码工程临时实例，userData 使用独立临时目录
 *   - 自动读取 renderer/js/themes.js 已注册的内置主题（以运行时 FairyThemes.list() 为准）
 *   - 每个主题依次截：首页、歌词/播放页、设置页，输出到 <工程>/theme-shots/
 *   - 检查每张 PNG 文件非空白（解码 IDAT 采样不同颜色数量），最后自动关闭临时实例并清理 userData
 * ====================================================================== */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'theme-shots');
const args = process.argv.slice(2);
const themeArg = (args.find((a) => a.startsWith('--themes=')) || '').split('=')[1] || '';
const wanted = themeArg ? themeArg.split(',').map((s) => s.trim()).filter(Boolean) : null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function electronBinary() {
  const base = path.join(ROOT, 'node_modules', 'electron', 'dist');
  if (process.platform === 'win32') return path.join(base, 'electron.exe');
  if (process.platform === 'darwin') return path.join(base, 'Electron.app', 'Contents', 'MacOS', 'Electron');
  return path.join(base, 'electron');
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

async function waitForTarget(port, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = '';
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await r.json();
      const page = list.find((t) => t.type === 'page' && /index\.html/i.test(t.url || ''));
      if (page && page.webSocketDebuggerUrl) return page;
    } catch (err) { lastErr = String(err && err.message || err); }
    await sleep(350);
  }
  throw new Error('等待 Electron 调试端点超时：' + lastErr);
}

class Cdp {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.id = 0;
    this.pending = new Map();
  }
  async open() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', (e) => reject(new Error('CDP WebSocket 连接失败')), { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8')); } catch { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      this.pending.set(id, { resolve, reject });
      try { this.ws.send(JSON.stringify({ id, method, params })); } catch (err) { this.pending.delete(id); reject(err); }
    });
  }
  async eval(expression, awaitPromise = true) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true, userGesture: true });
    if (r && r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error('页面脚本执行异常：' + (d.exception && d.exception.description || d.text || 'unknown'));
    }
    return r && r.result ? r.result.value : undefined;
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

/** 解码 PNG IDAT 并采样像素，确认不是单色空白图（支持 8bit RGB/RGBA 非隔行） */
function pngBlankCheck(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 256) return { ok: false, reason: '文件过小' };
  if (buf.readUInt32BE(0) !== 0x89504e47) return { ok: false, reason: '不是有效 PNG' };
  let pos = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  const idats = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') idats.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (!width || !height) return { ok: false, reason: '缺少 IHDR' };
  if (bitDepth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6)) {
    return { ok: buf.length > 8000, width, height, reason: `跳过像素解码（bit=${bitDepth} color=${colorType} interlace=${interlace}），按体积判定` };
  }
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  let raw;
  try { raw = zlib.inflateSync(Buffer.concat(idats)); } catch (err) { return { ok: false, reason: 'IDAT 解压失败：' + err.message }; }
  if (raw.length < (stride + 1) * height) return { ok: false, reason: '像素数据不完整' };
  const prev = Buffer.alloc(stride);
  const cur = Buffer.alloc(stride);
  const colors = new Set();
  let lastRowData = null;
  for (let y = 0; y < height; y++) {
    const base = y * (stride + 1);
    const filter = raw[base];
    for (let i = 0; i < stride; i++) {
      const x = raw[base + 1 + i];
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let v;
      if (filter === 0) v = x;
      else if (filter === 1) v = x + a;
      else if (filter === 2) v = x + b;
      else if (filter === 3) v = x + ((a + b) >> 1);
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        const pr = (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
        v = x + pr;
      } else v = x;
      cur[i] = v & 0xff;
    }
    if (y % 17 === 0) {
      for (let px = 0; px < width; px += 19) {
        const i = px * bpp;
        colors.add((cur[i] << 16) | (cur[i + 1] << 8) | cur[i + 2]);
        if (colors.size >= 12) break;
      }
      lastRowData = Buffer.from(cur);
    }
    if (colors.size >= 12) break;
    prev.set(cur);
  }
  // 若提前 break，只检查已采样部分
  return { ok: colors.size >= 8, width, height, colors: colors.size, reason: colors.size >= 8 ? '' : `颜色种类过少（${colors.size}）` };
}

async function shot(cdp, file) {
  const r = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false });
  const buf = Buffer.from(r.data, 'base64');
  const chk = pngBlankCheck(buf);
  if (!chk.ok) throw new Error(`截图疑似空白：${path.basename(file)}（${chk.reason}，${buf.length} bytes）`);
  fs.writeFileSync(file, buf);
  return { bytes: buf.length, ...chk };
}

async function clickSel(cdp, sel) {
  return cdp.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);
}

async function main() {
  const exe = electronBinary();
  if (!fs.existsSync(exe)) throw new Error('找不到 Electron 可执行文件：' + exe + '（请先 npm install）');
  if (!fs.existsSync(path.join(ROOT, 'renderer', 'dist-web', 'app.js'))) {
    throw new Error('缺少 renderer/dist-web/app.js，请先执行 npm run build:web');
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  for (const f of fs.readdirSync(OUT_DIR)) {
    if (/^theme-.*\.png$/i.test(f)) { try { fs.rmSync(path.join(OUT_DIR, f), { force: true }); } catch { /* ignore */ } }
  }

  const tmpBase = process.env.FAIRY_SHOTS_TMP || os.tmpdir();
  fs.mkdirSync(tmpBase, { recursive: true });
  const userData = fs.mkdtempSync(path.join(tmpBase, 'fairy-shots-'));
  // 预置跳过引导、关闭智能资源调度（避免临时截图时后台调度干扰渲染），不写入正式用户数据
  try {
    fs.writeFileSync(path.join(userData, 'sona-db.json'), JSON.stringify({
      settings: { onboardingDone: true, smartResource: false, theme: 'dark', themeStyle: 'glass', lastRoute: 'home' },
    }), 'utf8');
  } catch { /* ignore */ }

  const port = await freePort();
  const child = spawn(exe, ['.', `--remote-debugging-port=${port}`], {
    cwd: ROOT,
    env: { ...process.env, SONA_USER_DATA: userData, ELECTRON_ENABLE_LOGGING: '' },
    windowsHide: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let childLog = '';
  child.stdout.on('data', (d) => { childLog += d.toString(); });
  child.stderr.on('data', (d) => { childLog += d.toString(); });

  let cdp = null;
  try {
    const target = await waitForTarget(port);
    cdp = new Cdp(target.webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

    // 等应用完成首屏初始化
    for (let i = 0; i < 60; i++) {
      const ready = await cdp.eval(`!!(document.querySelector('.nav-item[data-route="home"]') && window.FairyThemes && typeof window.FairyThemes.list === 'function' && window.FairyThemes.list().length)`);
      if (ready) break;
      await sleep(400);
    }
    await sleep(1400);
    // 清理可能残留的引导遮罩 / 首次启动称呼弹窗 / 弹层
    await cdp.eval(`(() => {
      const ob = document.getElementById('onboarding'); if (ob && ob.parentNode) ob.parentNode.removeChild(ob);
      const pl = document.getElementById('profileLayer'); if (pl && pl.parentNode) pl.parentNode.removeChild(pl);
      document.querySelectorAll('.pf-layer').forEach((el) => { if (el && el.parentNode) el.parentNode.removeChild(el); });
      document.body.classList.remove('np-open');
      return true;
    })()`);

    const themes = await cdp.eval(`(() => {
      const list = window.FairyThemes.list() || [];
      return list.filter((t) => t && t.builtin && t.id).map((t) => ({ id: t.id, name: t.name || t.id }));
    })()`);
    if (!Array.isArray(themes) || !themes.length) throw new Error('运行时没有读取到任何内置主题');
    const picked = wanted ? themes.filter((t) => wanted.includes(t.id)) : themes;
    if (!picked.length) throw new Error('--themes 指定的主题不存在，可选：' + themes.map((t) => t.id).join(', '));
    console.log('检测到内置主题：' + themes.map((t) => `${t.id}（${t.name}）`).join('、'));

    const results = [];
    for (const t of picked) {
      const okSet = await cdp.eval(`window.FairyThemes.setActive(${JSON.stringify(t.id)}, { persist: false })`);
      if (!okSet) throw new Error('切换主题失败：' + t.id);
      await sleep(750);

      // 回到首页并关闭可能打开的歌词全屏
      await cdp.eval(`(() => {
        const np = document.getElementById('nowplaying');
        if (np && np.classList.contains('open')) { const c = document.getElementById('npCollapse'); if (c) c.click(); }
        return true;
      })()`);
      await sleep(450);
      await clickSel(cdp, '.nav-item[data-route="home"]');
      await sleep(750);
      const homeFile = path.join(OUT_DIR, `theme-${t.id}-home.png`);
      const home = await shot(cdp, homeFile);
      console.log(`  ${t.id} 首页   -> ${path.basename(homeFile)} ${home.width}x${home.height} ${home.bytes}B colors=${home.colors}`);

      // 歌词 / 播放页：点击播放栏封面打开
      await clickSel(cdp, '#pbCoverBtn');
      let opened = false;
      for (let i = 0; i < 20; i++) {
        if (await cdp.eval(`!!document.querySelector('#nowplaying.open')`)) { opened = true; break; }
        await sleep(200);
      }
      await sleep(900);
      const lyricsFile = path.join(OUT_DIR, `theme-${t.id}-lyrics.png`);
      const lyrics = await shot(cdp, lyricsFile);
      console.log(`  ${t.id} 歌词页 -> ${path.basename(lyricsFile)} ${lyrics.width}x${lyrics.height} ${lyrics.bytes}B colors=${lyrics.colors}${opened ? '' : '（未检测到 open 状态）'}`);
      await clickSel(cdp, '#npCollapse');
      await sleep(500);

      // 设置页 → 外观
      await clickSel(cdp, '.nav-item[data-route="settings"]');
      await sleep(550);
      await clickSel(cdp, '.st-nav-item[data-st="appearance"]');
      await sleep(600);
      const settingsFile = path.join(OUT_DIR, `theme-${t.id}-settings.png`);
      const settings = await shot(cdp, settingsFile);
      console.log(`  ${t.id} 设置页 -> ${path.basename(settingsFile)} ${settings.width}x${settings.height} ${settings.bytes}B colors=${settings.colors}`);
      results.push({ theme: t.id, name: t.name, home, lyrics, settings, lyricsOpened: opened });
    }

    // 还原首页 + 默认玻璃主题
    await clickSel(cdp, '.nav-item[data-route="home"]');
    await cdp.eval(`window.FairyThemes.setActive('glass', { persist: false })`).catch(() => {});
    const summary = {
      at: new Date().toISOString(),
      themes: themes.map((t) => t.id),
      captured: results.map((r) => r.theme),
      outDir: OUT_DIR,
      results,
    };
    fs.writeFileSync(path.join(OUT_DIR, 'capture-summary.json'), JSON.stringify(summary, null, 2), 'utf8');
    console.log(`\n截图完成：${results.length} 套主题 × 3 页 = ${results.length * 3} 张，目录：${OUT_DIR}`);
  } catch (err) {
    console.error('截图失败：' + (err && err.stack || err));
    if (childLog.trim()) console.error('--- Electron 输出（截断） ---\n' + childLog.slice(-4000));
    process.exitCode = 1;
  } finally {
    try { if (cdp) cdp.close(); } catch { /* ignore */ }
    try { child.kill(); } catch { /* ignore */ }
    if (process.platform === 'win32' && child.pid) {
      try { spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* ignore */ }
    }
    await sleep(900);
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

main();