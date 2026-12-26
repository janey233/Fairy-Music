#!/usr/bin/env node
/* 收起布局多形态播放栏 + v6.9.8 设备控件 / 播放会话记忆 / 桌面歌词：隔离 Electron 实机验收启动器
 * 复用 layout-audit 的静音 WAV/LRC 种子数据，使用临时 userData 启动真实主进程，不读写正式版资料库。
 * 三个阶段连续启动同一 userData 模拟真实「重启软件」：
 *   run1：UI/播放栏/设备控件/水瓶交互全量测试 + 播放进度落盘 + 桌面歌词保持默认关闭 -> 正常退出
 *   run2：验证跨重启恢复歌曲与精确进度且暂停、桌面歌词默认未打开 -> 打开桌面歌词后 120ms 立即退出
 *   run3：验证桌面歌词因「上次开着」自动恢复 + 会话再次恢复 -> 关闭桌面歌词验证即时落盘后退出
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

function runElectronPhase(phase, userData, outDir) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.SONA_USER_DATA = userData;
  env.FOCUS_BAR_OUT = outDir;
  env.SMOKE_PHASE = phase;
  const entry = path.join(ROOT, 'tools', 'focus-bar-smoke-electron.cjs');
  return new Promise((resolve) => {
    const child = spawn(ELECTRON, ['--autoplay-policy=no-user-gesture-required', entry], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    child.stdout.on('data', (chunk) => process.stdout.write(chunk));
    child.stderr.on('data', (chunk) => process.stderr.write(chunk));
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      resolve(-9);
    }, 160000);
    child.on('exit', (c) => { clearTimeout(timer); resolve(c); });
    child.on('error', (err) => { clearTimeout(timer); console.error(err); resolve(-2); });
  });
}

async function main() {
  const outDir = path.join(ROOT, 'layout-audit', 'v6.9.8');
  fs.mkdirSync(outDir, { recursive: true });

  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'fairy-v698-smoke-'));
  seedUserData(userData);
  console.log(`[smoke] out=${outDir}`);
  console.log(`[smoke] isolated userData=${userData}`);

  const merged = { phases: {}, checks: [], failures: [], screenshots: [] };
  try {
    for (const phase of ['run1', 'run2', 'run3']) {
      console.log(`\n========== 阶段 ${phase} ==========`);
      const code = await runElectronPhase(phase, userData, outDir);
      const pPath = path.join(outDir, `focus-bar-report-${phase}.json`);
      if (!fs.existsSync(pPath)) {
        merged.failures.push(`${phase} 未生成报告（exit=${code}）`);
        break;
      }
      const rep = JSON.parse(fs.readFileSync(pPath, 'utf8'));
      merged.phases[phase] = { passed: rep.checks.filter((c) => c.ok).length, fail: rep.failures.length, exit: code };
      merged.checks.push(...rep.checks.map((c) => ({ ...c, phase })));
      for (const f of rep.failures) merged.failures.push(`[${phase}] ${f}`);
      for (const s of rep.screenshots) merged.screenshots.push(s);
      console.log(`[smoke] ${phase} pass=${rep.checks.filter((c) => c.ok).length} fail=${rep.failures.length} exit=${code}`);
      if (rep.failures.length) break;
    }
  } finally {
    fs.writeFileSync(path.join(outDir, 'focus-bar-report.json'), JSON.stringify(merged, null, 2), 'utf8');
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  console.log(`\n[smoke] TOTAL pass=${merged.checks.filter((c) => c.ok).length} fail=${merged.failures.length} screenshots=${merged.screenshots.length}`);
  if (merged.failures.length) {
    console.error('[smoke] failures:', merged.failures);
    process.exit(1);
  }
  process.exit(0);
}

main().catch((err) => { console.error(err); process.exit(1); });
