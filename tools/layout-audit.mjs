#!/usr/bin/env node
/* Layout audit runner for Fairy Music desktop UI.
 *
 * Usage:
 *   node tools/layout-audit.mjs                 # baseline -> layout-audit/baseline/
 *   node tools/layout-audit.mjs --tag after-font
 *   node tools/layout-audit.mjs --compare baseline after-font
 *   node tools/layout-audit.mjs --themes glass,flat --quick
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(__filename), '..');
const require = createRequire(import.meta.url);
const ELECTRON = require(path.join(ROOT, 'node_modules', 'electron'));
const AUDIT_ROOT = path.join(ROOT, 'layout-audit');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();
const mdEsc = (s) => String(s == null ? '' : s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const pad2 = (n) => String(n).padStart(2, '0');
const fmtSigned = (n) => (n > 0 ? `+${n}` : String(n));

function parseArgs(argv) {
  const out = { tag: 'baseline', compare: null, themes: null, quick: false, maxMs: null, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--compare') { out.compare = [argv[++i], argv[++i]].filter(Boolean); }
    else if (a.startsWith('--compare=')) out.compare = a.slice('--compare='.length).split(/[, ]+/).filter(Boolean);
    else if (a === '--tag') out.tag = argv[++i] || 'baseline';
    else if (a.startsWith('--tag=')) out.tag = a.slice('--tag='.length);
    else if (a === '--themes') out.themes = String(argv[++i] || '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (a.startsWith('--themes=')) out.themes = a.slice('--themes='.length).split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--quick') out.quick = true;
    else if (a === '--max-ms') out.maxMs = Number(argv[++i]) || null;
    else if (!a.startsWith('-')) { /* ignore stray positional */ }
  }
  return out;
}

function printHelp() {
  console.log(`Fairy Music 排版体检工具

用法：
  node tools/layout-audit.mjs [--tag <name>] [--themes glass,flat,hifi,paper] [--quick]
  node tools/layout-audit.mjs --compare <before> <after>

说明：
  --tag      输出到 layout-audit/<tag>/；默认 baseline，并额外复制摘要到 layout-audit/baseline-summary.md
  --compare  读取两份 report.json，输出指标增减对比表（不启动 Electron）
  --themes   仅抽查指定内置主题，逗号分隔
  --quick    只跑 home + lyrics 两个页面（调试脚本用，正式基线不要带）

输出：
  layout-audit/<tag>/*.png            每个场景的截图
  layout-audit/<tag>/json/*.json      每个场景的体检 JSON
  layout-audit/<tag>/report.json      聚合报告（供 --compare 使用）
  layout-audit/<tag>/summary.md       人类可读的问题台账
  layout-audit/baseline-summary.md    tag=baseline 时的顶层摘要
  npm run audit:layout                 等价于 node tools/layout-audit.mjs`);
}

/* ---------------------------------------------------------------------- seed */
function genSilentWav(seconds = 1, sampleRate = 8000) {
  const samples = seconds * sampleRate;
  const dataSize = samples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + dataSize, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24); buf.writeUInt32LE(sampleRate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(dataSize, 40);
  return buf;
}

export function seedUserData(userData) {
  fs.mkdirSync(userData, { recursive: true });
  const audioDir = path.join(userData, 'audit-audio');
  const lyricsDir = path.join(userData, 'local-lyrics');
  fs.mkdirSync(audioDir, { recursive: true });
  fs.mkdirSync(lyricsDir, { recursive: true });
  const wavPath = path.join(audioDir, 'silence.wav');
  // 900s silent WAV: long enough that the real player never hits `ended` and auto-advances
  // during the multi-minute audit (metadata duration is ~3-4 min, audio is silent).
  fs.writeFileSync(wavPath, genSilentWav(900, 8000));
  // A dummy cover lets local-library.lyricFor() skip online cover/lyric matching and return
  // the isolated local LRC immediately (otherwise the lyric page stays on "歌词加载中…").
  const coversDir = path.join(userData, 'covers');
  fs.mkdirSync(coversDir, { recursive: true });
  const coverFile = 'seed-cover.png';
  fs.writeFileSync(path.join(coversDir, coverFile), Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'
  ));

  const titles = [
    ['夜曲', '周杰伦', '十一月的萧邦'],
    ['晴天', '周杰伦', '叶惠美'],
    ['夜的第七章（超长标题截断测试：福尔摩斯先生与深夜乐队的最后一封信）', '周杰伦 / 费玉清', '依然范特西'],
    ['Fairy Tale', '测试歌手组合', 'Layout Audit'],
  ];
  const lrcBody = (title) => {
    const lines = [];
    for (let i = 0; i < 28; i++) {
      const sec = i * 4;
      const mm = pad2(Math.floor(sec / 60));
      const ss = pad2(sec % 60);
      const body = i === 3
        ? '这一行歌词故意写得非常非常长，用来检查歌词页在窄窗口和五种主题下的行宽、折行和与右侧封面的间距是否仍然自然'
        : `${title} · 第 ${i + 1} 行歌词 · 夜色落在窗台，音乐慢慢地流`;
      lines.push(`[${mm}:${ss}.00]${body}`);
    }
    return lines.join('\n');
  };
  const tracks = titles.map(([title, artist, album], i) => {
    const id = String(2001 + i);
    fs.writeFileSync(path.join(lyricsDir, `${id}.lrc`), lrcBody(title), 'utf8');
    const fileName = `${title.slice(0, 12)} - ${artist.split(' / ')[0]}.wav`;
    return {
      uid: `local:${id}`,
      id,
      title,
      artist,
      album,
      fileName,
      filePath: wavPath,
      coverFile,
      coverSource: 'embedded',
      ext: 'wav',
      size: fs.statSync(wavPath).size,
      bitrate: 128,
      sampleRate: 8000,
      bitDepth: 16,
      channels: 1,
      codec: 'PCM',
      container: 'WAV',
      lossless: true,
      duration: 212 + i * 13,
      lyricSource: 'cache',
      addedAt: Date.now() - i * 1000,
      updatedAt: Date.now() - i * 1000,
      metaVersion: 999,
    };
  });
  const publicLocal = tracks.map((t) => ({
    uid: t.uid, id: t.id, platform: 'local',
    title: t.title, artist: t.artist, album: t.album, duration: t.duration,
    ext: 'wav', lossless: true, hasLyric: true, lyricSource: 'cache',
  }));

  const platforms = ['netease', 'qq', 'kugou', 'bilibili', 'qishui'];
  const netSongs = Array.from({ length: 10 }, (_, i) => {
    const p = platforms[i % platforms.length];
    const longTitle = i === 2 ? '这一生关于你的风景（超长歌名排版测试：当搜索结果标题过长时截断与间距是否自然）' : `夜曲 ${i + 1} · ${p}`;
    return {
      id: `${p}-${1000 + i}`, uid: `${p}:${p}-${1000 + i}`, platform: p,
      title: longTitle,
      artist: i % 3 === 0 ? '周杰伦' : (i % 3 === 1 ? 'Fairy 测试歌手' : '一个名字比较长的测试歌手组合'),
      album: i % 2 ? '十一月的萧邦' : 'Test Album',
      duration: 180 + i * 21, vip: i % 4 === 0, local: false, cover: '',
    };
  });

  const localPlaylists = [{
    id: 'lp_demo',
    name: '深夜排版测试歌单',
    desc: '仅用于排版体检的隔离歌单，不涉及真实资料库',
    songs: [...publicLocal, ...netSongs.slice(0, 7)],
    createdAt: Date.now() - 86400000,
    updatedAt: Date.now(),
  }];

  const db = {
    settings: {
      theme: 'dark',
      themeStyle: 'glass',
      onboardingDone: true,
      profileId: 'layout-audit-profile',
      profileName: '排版体检',
      downloadDir: path.join(userData, 'downloads'),
      smartResource: false,
      superPerf: false,
      exclusive: false,
      desktopLyric: false,
      desktopWidget: false,
      trayHintShown: true,
      backgroundLowMemory: false,
      closeToTray: true,
      motion: 'reduced',
      crossfadeSec: 0,
      loudnessNormalization: false,
      navHidden: [],
    },
    favorites: [...publicLocal, ...netSongs],
    localPlaylists,
    recent: [publicLocal[0], netSongs[0], publicLocal[1], netSongs[2]],
    history: [],
  };
  fs.writeFileSync(path.join(userData, 'sona-db.json'), JSON.stringify(db, null, 2), 'utf8');
  fs.writeFileSync(path.join(userData, 'local-library.json'), JSON.stringify({ version: 1, folders: [], tracks }, null, 2), 'utf8');
}

/* ---------------------------------------------------------------------- runner */
async function runAudit(opts) {
  const tag = opts.tag || 'baseline';
  const outDir = path.join(AUDIT_ROOT, tag);
  fs.mkdirSync(AUDIT_ROOT, { recursive: true });
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'fairy-layout-audit-'));
  seedUserData(userData);

  const entry = path.join(ROOT, 'tools', 'layout-audit-electron.cjs');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.SONA_USER_DATA = userData;
  env.LAYOUT_AUDIT_OUT = outDir;
  env.LAYOUT_AUDIT_OPTS = JSON.stringify({
    tag, themes: opts.themes || undefined, quick: !!opts.quick,
    maxMs: opts.maxMs || (opts.quick ? 180000 : 480000),
  });

  console.log(`[audit] tag=${tag} out=${outDir}`);
  console.log(`[audit] isolated userData=${userData}`);
  const logLines = [];
  const child = spawn(ELECTRON, [entry], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let stdoutBuf = '';
  const onChunk = (stream, chunk) => {
    stdoutBuf += chunk.toString();
    const lines = stdoutBuf.split(/\r?\n/);
    stdoutBuf = lines.pop() || '';
    for (const line of lines) {
      const s = String(line).trimEnd();
      logLines.push(s);
      if (/^\[layout-audit\]/.test(s) && /(done:|seed\/|theme=|failed|fatal|timeout)/.test(s)) console.log(s);
      else if (stream === 'stderr' && s.trim()) console.log(s);
    }
  };
  child.stdout.on('data', (c) => onChunk('stdout', c));
  child.stderr.on('data', (c) => onChunk('stderr', c));
  const timeoutMs = opts.maxMs || (opts.quick ? 180000 : 480000);
  let timedOut = false;
  const exitCode = await new Promise((resolve) => {
    const t = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      resolve(-9);
    }, timeoutMs);
    child.on('exit', (code) => { clearTimeout(t); resolve(code == null ? -1 : code); });
    child.on('error', (err) => { clearTimeout(t); console.error('[audit] spawn error:', err.message); resolve(-2); });
  });
  fs.writeFileSync(path.join(outDir, 'electron.log'), logLines.join('\n') + '\n', 'utf8');
  if (timedOut) console.error(`[audit] timeout after ${timeoutMs}ms`);

  // release isolation dir (audio host should already be gone after app.exit)
  for (let i = 0; i < 5; i++) {
    try { fs.rmSync(userData, { recursive: true, force: true, maxRetries: 3, retryDelay: 250 }); break; } catch { await sleep(300); }
  }

  const reportPath = path.join(outDir, 'report.json');
  if (!fs.existsSync(reportPath)) {
    console.error(`[audit] 未生成 report.json（electron exit=${exitCode}）。请查看 ${path.join(outDir, 'electron.log')}`);
    process.exit(1);
  }
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  const summary = buildSummary(report, outDir, tag);
  fs.writeFileSync(path.join(outDir, 'summary.md'), summary, 'utf8');
  if (tag === 'baseline') fs.writeFileSync(path.join(AUDIT_ROOT, 'baseline-summary.md'), summary, 'utf8');

  const t = report.total;
  console.log(`[audit] exit=${exitCode} scenarios=${report.scenarioCount} actionFailed=${t.actionFailed}`);
  console.log(`[audit] 半像素字号=${t.halfPixelFont} 中文<11px=${t.smallChineseFont} 溢出=${t.overflowX + t.overflowY + t.boundaryOverflow} 控件高度不一致=${t.controlMismatch} 重叠=${t.overlap} 截断=${t.truncation}`);
  console.log(`[audit] 截图目录：${outDir}`);
  console.log(`[audit] 摘要：${tag === 'baseline' ? path.join(AUDIT_ROOT, 'baseline-summary.md') : path.join(outDir, 'summary.md')}`);
}

/* ---------------------------------------------------------------------- CSS locator */
let cssIndex = null;
function loadCssIndex() {
  if (cssIndex) return cssIndex;
  const files = [];
  const add = (rel) => {
    const fp = path.join(ROOT, rel);
    if (!fs.existsSync(fp)) return;
    files.push({ rel, lines: fs.readFileSync(fp, 'utf8').split(/\r?\n/) });
  };
  const order = [
    'renderer/layout.css', 'renderer/settings.css', 'renderer/player-bar.css', 'renderer/lyrics.css',
    'renderer/modals.css', 'renderer/components.css', 'renderer/glass.css', 'renderer/skins.css',
    'renderer/styles.css', 'renderer/themes/poweramp.css', 'renderer/themes/hifi.css', 'renderer/themes/paper.css',
    'renderer/widget.css', 'renderer/tray-panel.css', 'renderer/tray-classic.css', 'renderer/desktop-lyrics.css',
  ];
  order.forEach(add);
  cssIndex = files;
  return cssIndex;
}
function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function resolveCss(selector, propHint = '') {
  if (!selector) return '—';
  const index = loadCssIndex();
  const seg = String(selector).split('>').pop().trim();
  const id = (seg.match(/#([A-Za-z0-9_-]+)/) || [])[1];
  const generic = new Set(['btn', 'row', 'item', 'panel', 'card', 'wrap', 'main', 'title', 'text', 'label', 'desc', 'list', 'section', 'inner', 'icon', 'ic', 'right', 'left', 'top', 'bottom', 'sub', 'meta', 'name', 'box', 'head', 'body', 'foot', 'nav', 'line', 'col', 'grid', 'view']);
  const classes = [...seg.matchAll(/\.([A-Za-z0-9_-]+)/g)].map((m) => m[1]).filter((c) => !/^(active|open|is-|has-|show)/.test(c));
  const candidates = [];
  if (id) candidates.push({ kind: 'id', v: id });
  for (const c of classes.slice().reverse()) if (!generic.has(c)) candidates.push({ kind: 'class', v: c });
  if (id) candidates.push({ kind: 'id', v: id });
  for (const c of classes) candidates.push({ kind: 'class', v: c });
  const hintRe = propHint ? new RegExp('(^|[;{\\s])' + escapeRe(propHint) + '\\s*:') : null;
  let best = null; let bestScore = -1e9;
  for (const cand of candidates) {
    const pat = new RegExp((cand.kind === 'id' ? '#' : '\\.') + escapeRe(cand.v) + '(?![A-Za-z0-9_-])');
    for (const f of index) {
      for (let i = 0; i < f.lines.length; i++) {
        const line = f.lines[i];
        const tr = line.trim();
        if (!tr || tr.startsWith('/*') || tr.startsWith('*') || tr.startsWith('//')) continue;
        if (!pat.test(line)) continue;
        let score = 0;
        if (cand.kind === 'id') score += 4;
        if (line.includes('{')) score += 2;
        if (hintRe) {
          const block = f.lines.slice(i, i + 8).join('\n');
          if (hintRe.test(block)) score += 20;
        }
        // prefer earlier declarations only as a tiebreak
        score -= i * 0.0005;
        if (score > bestScore) {
          bestScore = score;
          best = `${f.rel}:${i + 1} \`${tr.slice(0, 72)}\``;
        }
      }
    }
  }
  return best || '—';
}

/* ---------------------------------------------------------------------- summary */
function buildSummary(report, outDir, tag) {
  const lines = [];
  const P = (s = '') => lines.push(s);
  const scenarios = report.scenarios || [];
  const t = report.total || {};
  const themes = report.themes || [];
  const themeNames = { glass: '液态玻璃', flat: 'Poweramp 扁平', hifi: '墨黑声场 Hi-Fi', paper: '奶油纸感杂志' };
  const themeLabel = (id) => `${themeNames[id] || id} (${id})`;
  const sizeCount = {};

  P(`# Fairy Music 排版体检台账（${tag}）`);
  P('');
  P(`- 生成时间：${report.generatedAt || nowIso()}`);
  P(`- 应用版本：${report.packageVersion || '—'}`);
  P(`- 场景数：${scenarios.length}（核心页面 ${report.corePages?.length || 0} × 主题 × 尺寸；另含全部设置页签、代表性弹窗与队列、独立小组件/托盘面板）`);
  P(`- 实际内置主题（${themes.length} 套）：${themes.map((x) => themeLabel(x.id)).join('、')}`);
  if (themes.length < 5) {
    P(`- 说明：需求中提到的「暗夜黑胶」已在当前代码中正式移除（studio-themes.js 明确标注「v6.7.1 移除暗夜黑胶」，旧存档会回退到玻璃主题），当前可切换的内置主题就是 ${themes.length} 套，因此未伪造第 5 套重复截图。`);
  }
  P(`- 视口覆盖：${(report.sizes || []).map((s) => `${s.w}×${s.h}`).join('、')}；设置页签与弹窗抽样见报告文件名。`);
  P(`- 隔离说明：Electron 使用临时 userData（静音 WAV + 本地 LRC + mock 收藏/歌单/搜索），未读写正式版资料库。`);
  P(`- 产物目录：\`layout-audit/${tag}/\`（截图 + \`json/\` 单场景指标 + \`report.json\` 聚合数据）。`);
  P('');

  /* totals table */
  P('## 总览');
  P('');
  P(`| 指标 | 数值 |`);
  P(`| --- | ---: |`);
  P(`| 场景数 | ${t.scenarios ?? scenarios.length} |`);
  P(`| 动作失败场景 | ${t.actionFailed ?? 0} |`);
  P(`| 可见元素（累计） | ${t.visibleElements ?? 0} |`);
  P(`| 直接含文字元素（累计） | ${t.directTextElements ?? 0} |`);
  P(`| **半像素字号出现次数** | **${t.halfPixelFont ?? 0}** |`);
  P(`| 中文文字 <11px 次数 | ${t.smallChineseFont ?? 0} |`);
  P(`| 横向溢出（无滚动容器） | ${t.overflowX ?? 0} |`);
  P(`| 纵向溢出（无滚动容器） | ${t.overflowY ?? 0} |`);
  P(`| 超出弹窗/面板边界 | ${t.boundaryOverflow ?? 0} |`);
  P(`| 同行控件高度/中心不一致 | ${t.controlMismatch ?? 0} |`);
  P(`| 疑似非预期重叠 | ${t.overlap ?? 0} |`);
  P(`| nowrap 文字截断（非 ellipsis） | ${t.truncation ?? 0} |`);
  P(`| 已排除的跑马灯/歌词轨道溢出（供复核） | ${t.marqueeExcluded ?? 0} |`);
  P('');

  /* per-theme table */
  const byTheme = new Map();
  for (const s of scenarios) {
    const k = s.theme || s.audit.meta.theme;
    if (!byTheme.has(k)) byTheme.set(k, { scenarios: 0, half: 0, small: 0, ov: 0, bd: 0, ctl: 0, overlap: 0, trunc: 0, failed: 0 });
    const b = byTheme.get(k); const c = s.audit.counts;
    b.scenarios++; if (!s.actionOk) b.failed++;
    b.half += c.halfPixelFont; b.small += c.smallChineseFont;
    b.ov += c.overflowX + c.overflowY; b.bd += c.boundaryOverflow;
    b.ctl += c.controlMismatch; b.overlap += c.overlap; b.trunc += c.truncation;
  }
  P('### 分主题汇总');
  P('');
  P('| 主题 | 场景 | 半像素 | 中文<11 | 横/纵溢出 | 边界溢出 | 控件不一致 | 重叠 | 截断 |');
  P('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const [k, b] of [...byTheme.entries()].sort((a, b) => themes.findIndex((x) => x.id === a[0]) - themes.findIndex((x) => x.id === b[0]))) {
    P(`| ${mdEsc(themeLabel(k))} | ${b.scenarios} | ${b.half} | ${b.small} | ${b.ov} | ${b.bd} | ${b.ctl} | ${b.overlap} | ${b.trunc} |`);
  }
  P('');

  /* font histogram */
  P('## a) 全局字号直方图');
  P('');
  const fontMap = new Map();
  const halfMap = new Map();
  const smallCnMap = new Map();
  let halfTotal = 0;
  for (const s of scenarios) {
    for (const h of s.audit.histogram || []) fontMap.set(h.size, (fontMap.get(h.size) || 0) + h.count);
    halfTotal += s.audit.counts.halfPixelFont || 0;
    for (const x of s.audit.halfPixelSamples || []) {
      const k = `${x.fontSize}|${x.selector}|${x.text}`;
      halfMap.set(k, { ...x, count: (halfMap.get(k)?.count || 0) + 1 });
    }
    for (const x of s.audit.smallChinese || []) {
      const k = `${x.fontSize}|${x.selector}|${x.text}`;
      smallCnMap.set(k, { ...x, count: (smallCnMap.get(k)?.count || 0) + 1 });
    }
  }
  const isHalfPx = (px) => Math.abs((px - Math.floor(px)) - 0.5) < 0.06;
  const halfSizes = [...fontMap.entries()].filter(([px]) => isHalfPx(px)).sort((a, b) => a[0] - b[0]);
  const otherFrac = [...fontMap.entries()].filter(([px]) => Math.abs(px - Math.round(px)) > 0.1 && !isHalfPx(px));
  P(`遍历所有可见且直接包含文字节点的元素后，**带 .5 的半像素字号共出现 ${halfTotal} 处**；命中的半像素档位：${halfSizes.length ? halfSizes.map(([px, n]) => `${px}px（${n} 次）`).join('、') : '无'}。`);
  if (otherFrac.length) {
    P('');
    P(`另有 ${otherFrac.reduce((a, [, n]) => a + n, 0)} 处非 .5 的小数字号（${otherFrac.map(([px, n]) => `${px}px×${n}`).join('、')}，来自 rem/vw 计算），已列入直方图但不计入「半像素」统计。`);
  }
  P('');
  P('| 字号 (px) | 出现次数 | 备注 |');
  P('| ---: | ---: | --- |');
  for (const [px, n] of [...fontMap.entries()].sort((a, b) => a[0] - b[0])) {
    P(`| ${px} | ${n} | ${isHalfPx(px) ? '⚠ 半像素' : (px < 11 ? '小于 11px' : '')} |`);
  }
  P('');
  if (halfMap.size) {
    P('**半像素字号元素样例（去重，按出现次数排序）**');
    P('');
    P('| 字号 | selector | 文本前 14 字 | 出现场景次数 | CSS 定位 |');
    P('| --- | --- | --- | ---: | --- |');
    for (const x of [...halfMap.values()].sort((a, b) => b.count - a.count).slice(0, 20)) {
      P(`| ${mdEsc(x.fontSize)} | \`${mdEsc(x.selector)}\` | ${mdEsc(x.text)} | ${x.count} | ${mdEsc(resolveCss(x.selector, 'font-size'))} |`);
    }
    P('');
  }
  if (smallCnMap.size) {
    P(`**中文文字字号 < 11px 清单（共 ${t.smallChineseFont ?? 0} 次，去重 ${smallCnMap.size} 项，列出前 30）**`);
    P('');
    P('| 字号 | selector | 文本前 12 字 | 次数 | CSS 定位 |');
    P('| --- | --- | --- | ---: | --- |');
    for (const x of [...smallCnMap.values()].sort((a, b) => b.count - a.count).slice(0, 30)) {
      P(`| ${mdEsc(x.fontSize)} | \`${mdEsc(x.selector)}\` | ${mdEsc(x.text)} | ${x.count} | ${mdEsc(resolveCss(x.selector, 'font-size'))} |`);
    }
    P('');
  }

  /* control mismatch top 30 */
  P('## b) 同行控件高度不一致 Top 30');
  P('');
  const ctlMap = new Map();
  const sigOf = (c) => {
    if (!c) return '?';
    if (c.id) return `#${c.id}`;
    const first = String(c.cls || '').split(/\s+/).filter((x) => x && !/^(active|open|is-|has-)/.test(x)).slice(0, 2).join('.');
    return `${c.tag || 'el'}${first ? '.' + first : ''}${c.role ? `[role=${c.role}]` : ''}${c.type ? `[type=${c.type}]` : ''}`;
  };
  const sigContainer = (r) => {
    const cls = String(r.containerCls || '').split(/\s+/).filter((x) => x && !/^(active|open|is-|has-)/.test(x)).slice(0, 2);
    if (cls.length) return '.' + cls.join('.');
    return String(r.container || '?').split('>').pop().trim();
  };
  for (const s of scenarios) {
    for (const m of s.audit.controlMismatch || []) {
      const cs = sigContainer(m); const ls = sigOf(m.left); const rs = sigOf(m.right);
      const key = `${cs}|${ls}|${rs}|${m.reason}`;
      if (!ctlMap.has(key)) ctlMap.set(key, {
        container: cs, left: ls, right: rs, reason: m.reason, count: 0, scenarios: new Set(), themes: new Set(),
        heightPairs: new Map(), maxHD: 0, maxCD: 0,
      });
      const it = ctlMap.get(key);
      it.count++; it.scenarios.add(s.name); it.themes.add(s.theme || s.audit.meta.theme);
      it.maxHD = Math.max(it.maxHD, m.heightDiff || 0); it.maxCD = Math.max(it.maxCD, m.centerDiff || 0);
      const hp = `${m.left.height}px / ${m.right.height}px`;
      it.heightPairs.set(hp, (it.heightPairs.get(hp) || 0) + 1);
    }
  }
  const ctlSorted = [...ctlMap.values()].sort((a, b) => b.count - a.count || b.maxHD - a.maxHD);
  if (!ctlSorted.length) {
    P('未检出高度差 >1.5px 或中心偏移 >2px 的同行控件组合。');
  } else {
    P('| # | 容器 | 左控件 | 右控件 | 高频高度（左/右） | 最大高度差 | 最大中心差 | 出现次数 | 场景数 |');
    P('| ---: | --- | --- | --- | --- | ---: | ---: | ---: | ---: |');
    ctlSorted.slice(0, 30).forEach((it, i) => {
      const commonPair = [...it.heightPairs.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '—';
      P(`| ${i + 1} | \`${mdEsc(it.container)}\` | \`${mdEsc(it.left)}\` | \`${mdEsc(it.right)}\` | ${mdEsc(commonPair)} | ${it.maxHD}px | ${it.maxCD}px | ${it.count} | ${it.scenarios.size} |`);
    });
    P('');
    P('> 容器与控件均按「去状态类」的 CSS 签名聚合；频次 = 在全部场景中出现该错位的总次数。');
    P('> 说明：本表是机械的同排高度/中心差扫描，包含刻意的主次按钮尺寸差（如 `#pbPlay`/`#pbCoverBtn`/`#npPlay` 这类主操作按钮大于相邻图标按钮），复核时应优先关注非主按钮类的对齐差异。CSS 定义参考：');
    const refs = ctlSorted.slice(0, 12).map((it) => `${it.container} → ${resolveCss(it.container)}`);
    P('> ');
    for (const r of refs) P(`> - ${mdEsc(r)}`);
  }
  P('');

  /* issues */
  P('## c) 溢出 / 截断 / 非预期重叠问题清单');
  P('');
  const issueMap = new Map();
  const ensureIssue = (key, init) => {
    if (!issueMap.has(key)) issueMap.set(key, { count: 0, scenarios: new Set(), themes: new Set(), samples: [], ...init });
    return issueMap.get(key);
  };
  const pushSample = (arr, txt, max = 3) => { if (txt && arr.length < max && !arr.includes(txt)) arr.push(txt); };
  for (const s of scenarios) {
    const theme = s.theme || s.audit.meta.theme;
    for (const r of s.audit.boundaryOverflow || []) {
      const maxOut = Math.max(r.out?.left || 0, r.out?.right || 0, r.out?.top || 0, r.out?.bottom || 0);
      const it = ensureIssue(`边界溢出|${r.boundary}|${r.selector}`, { type: '边界溢出', severity: 1000, selector: r.selector, detail: r.boundary, maxMetric: 0, cssHint: r.selector });
      it.count++; it.scenarios.add(s.name); it.themes.add(theme);
      it.maxMetric = Math.max(it.maxMetric, maxOut);
      pushSample(it.samples, r.text); it.themeSample = theme;
    }
    for (const [arr, type, base] of [[s.audit.overflowX || [], '横向溢出', 400], [s.audit.overflowY || [], '纵向溢出', 380]]) {
      for (const r of arr) {
        const it = ensureIssue(`${type}|${r.selector}`, { type, severity: base, selector: r.selector, detail: '', maxMetric: 0, cssHint: r.selector });
        it.count++; it.scenarios.add(s.name); it.themes.add(theme);
        it.maxMetric = Math.max(it.maxMetric, r.delta || 0);
        pushSample(it.samples, r.text); it.themeSample = theme;
      }
    }
    for (const r of s.audit.truncations || []) {
      const it = ensureIssue(`文字截断|${r.selector}`, { type: '文字截断', severity: 200, selector: r.selector, detail: `nowrap 且 text-overflow≠ellipsis`, maxMetric: 0, cssHint: r.selector });
      it.count++; it.scenarios.add(s.name); it.themes.add(theme);
      it.maxMetric = Math.max(it.maxMetric, r.delta || 0);
      pushSample(it.samples, r.text); it.themeSample = theme;
    }
    for (const r of s.audit.overlaps || []) {
      const key = `疑似重叠|${r.button.selector}|${r.text.selector}`;
      const it = ensureIssue(key, { type: '疑似重叠', severity: 700, selector: r.button.selector, detail: `与文本 \`${r.text.selector}\` 相交`, maxMetric: 0, cssHint: r.button.selector });
      it.count++; it.scenarios.add(s.name); it.themes.add(theme);
      const ratio = Math.max(r.ratioButton || 0, r.ratioText || 0);
      it.maxMetric = Math.max(it.maxMetric, Math.round(ratio * 100));
      pushSample(it.samples, `${r.button.text || '按钮'} × ${r.text.text || '文本'}`, 3);
      it.themeSample = theme;
    }
  }
  const issues = [...issueMap.values()].map((it) => {
    let score = it.severity;
    if (it.type === '边界溢出') score += (it.maxMetric || 0) * 2;
    else if (it.type === '疑似重叠') score += it.maxMetric || 0;
    else if (it.type === '文字截断') score += Math.min(it.maxMetric || 0, 40) * 2;
    else score += Math.min(it.maxMetric || 0, 90) * 3;
    const level = score >= 900 ? '高' : (score >= 500 ? '中' : '低');
    return { ...it, score, level, scenarios: [...it.scenarios], themes: [...it.themes] };
  }).sort((a, b) => b.score - a.score);

  const levelCount = { 高: 0, 中: 0, 低: 0 };
  issues.forEach((it) => { levelCount[it.level] += it.count; });
  P(`聚合去重后共 ${issues.length} 类问题（累计出现 ${issues.reduce((n, it) => n + it.count, 0)} 次；严重程度高 ${levelCount.高} 次 / 中 ${levelCount.中} 次 / 低 ${levelCount.低} 次）。`);
  P('');
  if (!issues.length) {
    P('未检出溢出、截断或重叠问题。');
  } else {
    P('| 等级 | 类型 | 次数 | selector / 元素 | 文本样例 | 超出/差值 | CSS 定义（Grep 解析） |');
    P('| --- | --- | ---: | --- | --- | ---: | --- |');
    issues.slice(0, 80).forEach((it) => {
      const unit = it.type === '疑似重叠' ? `相交 ${it.maxMetric}%` : (it.type === '边界溢出' ? `出界 ${it.maxMetric}px` : `+${it.maxMetric}px`);
      P(`| ${it.level} | ${it.type} | ${it.count} | \`${mdEsc(it.selector)}\`${it.type === '边界溢出' ? `<br>边界：\`${mdEsc(it.detail)}\`` : (it.detail ? `<br>${mdEsc(it.detail)}` : '')} | ${mdEsc(it.samples.join(' / ') || '—')} | ${unit} | ${mdEsc(resolveCss(it.cssHint))} |`);
    });
    if (issues.length > 80) P(`\n> 仅展示前 80 类（按严重度排序）；全部明细见 \`layout-audit/${tag}/report.json\` 及各场景 \`json/*.json\`。`);
  }
  P('');

  const marqueeScenarios = scenarios.filter((s) => (s.audit.marqueeExcluded || []).length);
  if (marqueeScenarios.length) {
    P('### 已排除但需人工复核的跑马灯 / 歌词轨道溢出');
    P('');
    P('| 场景 | selector | 文本 | 宽度差 |');
    P('| --- | --- | --- | ---: |');
    let n = 0;
    for (const s of marqueeScenarios) {
      for (const r of s.audit.marqueeExcluded || []) {
        if (n++ >= 20) break;
        P(`| ${mdEsc(s.name)} | \`${mdEsc(r.selector)}\` | ${mdEsc(r.text)} | +${Math.max((r.scrollWidth || 0) - (r.clientWidth || 0), (r.scrollHeight || 0) - (r.clientHeight || 0))}px |`);
      }
      if (n >= 20) break;
    }
    P('');
  }

  /* hover probe */
  P('### 歌词页底部播放控件 hover 探针');
  P('');
  const probes = scenarios.filter((s) => s.hoverProbe);
  if (!probes.length) {
    P('未采集到 hover 探针数据。');
  } else {
    P('| 主题 | 尺寸 | 页面 | npPrev | npPlay | npNext | 中心命中元素 | 判定 |');
    P('| --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const s of probes) {
      const hp = s.hoverProbe;
      const ctrls = hp.controls || {};
      const fmt = (c) => c && c.exists ? `${c.opacity} / ${c.visibility} / ${c.w}×${c.h}` : '缺失';
      const bad = ['npPrev', 'npPlay', 'npNext'].some((id) => {
        const c = ctrls[id];
        return !c || !c.exists || Number(c.opacity) < 0.08 || c.visibility !== 'visible' || c.w < 2 || c.h < 2;
      });
      const label = s.action === 'lyrics-focus' ? 'np-focus 收起态' : '普通态';
      const focusHidden = s.action === 'lyrics-focus' && ['npPrev', 'npPlay', 'npNext'].every((id) => {
        const c = ctrls[id];
        return !c || !c.exists || c.w < 2 || c.h < 2;
      });
      const verdict = bad ? (focusHidden ? '收起态隐藏（符合设计）' : '⚠ 控件未可见/尺寸为 0') : '正常可见（可命中）';
      P(`| ${mdEsc(themeLabel(s.theme))} | ${s.size.w}×${s.size.h} | ${label} | ${mdEsc(fmt(ctrls.npPrev))} | ${mdEsc(fmt(ctrls.npPlay))} | ${mdEsc(fmt(ctrls.npNext))} | ${mdEsc(hp.hitAtCenter || '—')} | ${verdict} |`);
    }
    P('');
    P('> 单元格格式：opacity / visibility / 宽×高（px）；探针通过 `webContents.sendInputEvent` 把鼠标移动到 `.np-controls` 中心后读取 computedStyle，并记录该点 `elementFromPoint`。');
  }
  P('');

  /* standalone widget/tray */
  P('### 独立窗口：桌面悬浮小组件与托盘面板');
  P('');
  const standalones = report.standalone || [];
  if (!standalones.length) P('未采集到独立窗口数据。');
  for (const st of standalones) {
    if (st.error) { P(`- **${st.name}**：打开失败（${mdEsc(st.error)}）`); continue; }
    const a = st.audit;
    P(`**${st.name === 'widget' ? '桌面悬浮小组件 widget.html' : (st.name === 'tray-panel' ? '托盘面板 tray-panel.html' : st.name)}**（视口 ${a.meta.viewport.w}×${a.meta.viewport.h}）`);
    P('');
    P(`- computed fontSize 分布：${a.histogram.map((h) => `${h.size}px×${h.count}`).join('、') || '—'}`);
    P(`- 控件高度：${(a.controls || []).map((c) => `${c.id ? '#' + c.id : c.selector} ${c.height}px(font ${c.fontSize})`).join('；') || '无'}`);
    P('');
  }

  /* screenshots list 12-15 */
  P('## d) 推荐查看的截图');
  P('');
  const scored = scenarios.map((s) => {
    const c = s.audit.counts;
    const score = (c.boundaryOverflow * 6) + (c.overlap * 5) + ((c.overflowX + c.overflowY) * 2) + c.controlMismatch + c.truncation * 2 + c.halfPixelFont * 0.1;
    const pageKey = s.action === 'settings' ? `settings:${s.tab}` : (s.action === 'dialog' ? `dialog:${s.dialog}` : s.page);
    return { s, score, pageKey };
  }).sort((a, b) => b.score - a.score);
  const picked = [];
  const seen = new Set();
  const addPick = (s) => { if (s && !seen.has(s.name)) { seen.add(s.name); picked.push(s); } };
  // one best per theme first
  for (const th of themes) {
    const best = scored.find((x) => (x.s.theme || x.s.audit.meta.theme) === th.id);
    if (best) addPick(best.s);
  }
  // then top-scoring unique page kinds until 13
  for (const x of scored) {
    if (picked.length >= 13) break;
    if (!picked.some((p) => p.page === x.s.page && p.theme === x.s.theme)) addPick(x.s);
  }
  for (const x of scored) { if (picked.length >= 13) break; addPick(x.s); }
  // include standalone screenshots
  for (const st of standalones) {
    if (picked.length >= 15) break;
    if (!st.error) picked.push({ name: st.name, _standalone: true, audit: st.audit, screenshot: st.screenshot });
  }
  picked.slice(0, 15).forEach((s, i) => {
    const a = s.audit;
    const c = a.counts;
    const desc = s._standalone ? '独立窗口' : `${themeNames[s.theme] || s.theme} · ${s.size?.w || a.meta.viewport.w}×${s.size?.h || a.meta.viewport.h} · ${s.action === 'settings' ? '设置/' + s.tab : (s.action === 'dialog' ? '弹窗/' + s.dialog : s.page)}`;
    P(`${i + 1}. \`layout-audit/${tag}/${s.screenshot || (s.name + '.png')}\` — ${desc}；问题概况：半像素 ${c.halfPixelFont} / 溢出 ${c.overflowX + c.overflowY + c.boundaryOverflow} / 控件不一致 ${c.controlMismatch} / 重叠 ${c.overlap} / 截断 ${c.truncation}`);
  });
  P('');
  P('> 全部场景 PNG 都在 `layout-audit/' + tag + '/`，单场景指标在 `layout-audit/' + tag + '/json/`。');
  P('');
  return lines.join('\n');
}

/* ---------------------------------------------------------------------- compare */
function compareTags(before, after) {
  const load = (tag) => {
    const p = path.join(AUDIT_ROOT, tag, 'report.json');
    if (!fs.existsSync(p)) throw new Error(`找不到 layout-audit/${tag}/report.json，请先运行 --tag ${tag}`);
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  };
  const a = load(before); const b = load(after);
  const ta = a.total || {}; const tb = b.total || {};
  const rows = [
    ['场景数', 'scenarios', false],
    ['可见元素累计', 'visibleElements', false],
    ['半像素字号出现次数', 'halfPixelFont', false],
    ['中文 <11px 出现次数', 'smallChineseFont', false],
    ['横向溢出', 'overflowX', false],
    ['纵向溢出', 'overflowY', false],
    ['超出弹窗/面板边界', 'boundaryOverflow', false],
    ['同行控件不一致', 'controlMismatch', false],
    ['疑似非预期重叠', 'overlap', false],
    ['nowrap 文字截断', 'truncation', false],
    ['跑马灯轨道（已排除）', 'marqueeExcluded', false],
  ];
  const lines = [];
  lines.push(`# 排版指标对比：${before} → ${after}`);
  lines.push('');
  lines.push(`- before：\`layout-audit/${before}/report.json\`（${a.generatedAt || '—'}）`);
  lines.push(`- after：\`layout-audit/${after}/report.json\`（${b.generatedAt || '—'}）`);
  lines.push('');
  lines.push('| 指标 | ' + before + ' | ' + after + ' | 变化 |');
  lines.push('| --- | ---: | ---: | ---: |');
  for (const [label, key] of rows) {
    const va = Number(ta[key] || 0); const vb = Number(tb[key] || 0);
    lines.push(`| ${label} | ${va} | ${vb} | ${fmtSigned(vb - va)} |`);
  }
  const ovA = Number(ta.overflowX || 0) + Number(ta.overflowY || 0) + Number(ta.boundaryOverflow || 0);
  const ovB = Number(tb.overflowX || 0) + Number(tb.overflowY || 0) + Number(tb.boundaryOverflow || 0);
  const halfA = Number(ta.halfPixelFont || 0); const halfB = Number(tb.halfPixelFont || 0);
  lines.push('');
  lines.push(`- 溢出合计（横向 + 纵向 + 出界）：${ovA} → ${ovB}，${ovB - ovA >= 0 ? '新增' : '减少'} **${Math.abs(ovB - ovA)}** 处`);
  lines.push(`- 疑似重叠：${Number(ta.overlap || 0)} → ${Number(tb.overlap || 0)}，${Number(tb.overlap || 0) - Number(ta.overlap || 0) >= 0 ? '新增' : '消灭'} **${Math.abs(Number(tb.overlap || 0) - Number(ta.overlap || 0))}** 处`);
  lines.push(`- 半像素字号：${halfA} → ${halfB}，${halfB - halfA <= 0 ? '消灭' : '新增'} **${Math.abs(halfB - halfA)}** 处`);
  lines.push(`- 同行控件不一致：${Number(ta.controlMismatch || 0)} → ${Number(tb.controlMismatch || 0)}，${fmtSigned(Number(tb.controlMismatch || 0) - Number(ta.controlMismatch || 0))}`);
  lines.push(`- 文字截断：${Number(ta.truncation || 0)} → ${Number(tb.truncation || 0)}，${fmtSigned(Number(tb.truncation || 0) - Number(ta.truncation || 0))}`);
  lines.push('');
  const out = lines.join('\n');
  const outPath = path.join(AUDIT_ROOT, `compare-${before}-vs-${after}.md`);
  fs.mkdirSync(AUDIT_ROOT, { recursive: true });
  fs.writeFileSync(outPath, out, 'utf8');
  console.log(out);
  console.log(`对比表已保存：${outPath}`);
}

/* ---------------------------------------------------------------------- main */
if (import.meta.main) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }
  if (opts.compare) {
    if (opts.compare.length < 2) {
      console.error('用法：node tools/layout-audit.mjs --compare <before> <after>');
      process.exit(2);
    }
    try { compareTags(opts.compare[0], opts.compare[1]); } catch (err) { console.error(err.message); process.exit(1); }
    process.exit(0);
  }
  runAudit(opts).catch((err) => { console.error('[audit] failed:', err && err.stack || err); process.exit(1); });
}