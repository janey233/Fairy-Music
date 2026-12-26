#!/usr/bin/env node
/* 收起布局多形态播放栏：隔离 Electron 实机验收启动器
 * 复用 layout-audit 的静音 WAV/LRC 种子数据，使用临时 userData 启动真实主进程，不读写正式版资料库。
 * 用法：node tools/focus-bar-smoke.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { seedUserData } from './layout-audit.mjs';

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(__filename), '..');
const require = createRequire(import.meta.url);
const ELECTRON = require(path.join(ROOT, 'node_modules', 'electron'));

async function main() {
  const outDir = path.join(ROOT, 'layout-audit', 'focus-bar');
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'fairy-focus-bar-'));
  seedUserData(userData);

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.SONA_USER_DATA = userData;
  env.FOCUS_BAR_OUT = outDir;

  const entry = path.join(ROOT, 'tools', 'focus-bar-smoke-electron.cjs');
  console.log(`[focus-bar-smoke] out=${outDir}`);
  console.log(`[focus-bar-smoke] isolated userData=${userData}`);

  const code = await new Promise((resolve) => {
    const child = spawn(ELECTRON, [entry], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const onData = (chunk) => process.stdout.write(chunk);
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      resolve(-9);
    }, 210000);
    child.on('exit', (c) => { clearTimeout(timer); resolve(c); });
    child.on('error', (err) => { clearTimeout(timer); console.error(err); resolve(-2); });
  });

  try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* ignore */ }
  const reportPath = path.join(outDir, 'focus-bar-report.json');
  if (fs.existsSync(reportPath)) {
    const rep = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
    console.log(`[focus-bar-smoke] pass=${rep.passed} fail=${rep.failures.length} screenshots=${rep.screenshots.length}`);
    if (rep.failures.length) {
      console.error('[focus-bar-smoke] failures:', rep.failures);
      process.exit(1);
    }
    process.exit(0);
  }
  console.error(`[focus-bar-smoke] 未生成报告，Electron exit=${code}`);
  process.exit(code || 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
