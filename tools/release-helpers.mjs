/**
 * 打包 / 热补丁脚本共用的纯函数辅助（不执行打包，可直接被 node:test 导入）。
 */
import fs from 'node:fs';
import path from 'node:path';

/** 按文档出现顺序提取 <link rel="stylesheet" href="..."> 的本地/远程 href，去重保序 */
export function collectStylesheetLinks(html) {
  const out = [];
  const seen = new Set();
  const tagRe = /<link\b[^>]*>/gi;
  let m;
  while ((m = tagRe.exec(String(html || '')))) {
    const tag = m[0];
    const relM = tag.match(/\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const rel = (relM ? (relM[1] || relM[2] || relM[3] || '') : '').toLowerCase().split(/\s+/);
    if (!rel.includes('stylesheet')) continue;
    const hrefM = tag.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const href = hrefM ? (hrefM[1] || hrefM[2] || hrefM[3] || '').trim() : '';
    if (!href || seen.has(href)) continue;
    seen.add(href);
    out.push(href);
  }
  return out;
}

function isSafeRelativeAsset(rel) {
  if (!rel || /^(https?:)?\/\//i.test(rel) || /^data:/i.test(rel)) return false;
  if (rel.startsWith('/') || rel.startsWith('\\') || /^[a-zA-Z]:/.test(rel)) return false;
  const norm = rel.replace(/\\/g, '/');
  if (norm.split('/').some((seg) => seg === '..')) return false;
  return true;
}

/**
 * 从 renderer/*.html 实际引用的 stylesheet 与根目录脚本推导热补丁白名单。
 * 避免手写 v538~v554 等补丁清单与实际加载文件漂移、漏掉后加的 CSS 或把已删除文件写进 zip。
 * 同时覆盖 build-web.mjs 生成的 dist-web/ 目录（合并压缩后的 bundle.css / app.js）。
 */
export function collectHotpatchInclude(rendererDir) {
  if (!rendererDir || !fs.existsSync(rendererDir)) return [];
  const out = new Set(['js', 'assets']);
  if (fs.existsSync(path.join(rendererDir, 'dist-web'))) out.add('dist-web');
  const htmlFiles = fs.readdirSync(rendererDir)
    .filter((f) => f.toLowerCase().endsWith('.html') && fs.statSync(path.join(rendererDir, f)).isFile())
    .sort((a, b) => (a === 'index.html' ? -1 : b === 'index.html' ? 1 : a.localeCompare(b)));
  for (const htmlName of htmlFiles) {
    out.add(htmlName);
    const html = fs.readFileSync(path.join(rendererDir, htmlName), 'utf8');
    for (const href of collectStylesheetLinks(html)) {
      const clean = href.split('?')[0].split('#')[0];
      if (isSafeRelativeAsset(clean) && fs.existsSync(path.join(rendererDir, clean))) out.add(clean.replace(/\\/g, '/'));
    }
    const scriptRe = /<script\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>/gi;
    let m;
    while ((m = scriptRe.exec(html))) {
      const src = String(m[1] || m[2] || m[3] || '').split('?')[0].split('#')[0].replace(/\\/g, '/');
      if (!src.startsWith('js/') && isSafeRelativeAsset(src) && fs.existsSync(path.join(rendererDir, src))) out.add(src);
    }
  }
  return Array.from(out);
}

/** 打包脚本是否默认强杀正在运行的 Fairy Music / SonaAudio（--no-kill 或 SONA_PACK_NO_KILL=1 关闭） */
export function shouldTerminateRunningForPack({ argv = process.argv, env = process.env } = {}) {
  if (Array.isArray(argv) && (argv.includes('--no-kill') || argv.includes('--no-kill=true'))) return false;
  if (env && (env.SONA_PACK_NO_KILL === '1' || String(env.SONA_PACK_NO_KILL).toLowerCase() === 'true')) return false;
  return true;
}
