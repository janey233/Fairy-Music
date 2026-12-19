#!/usr/bin/env node
/**
 * 一键提交并推送当前版本到 GitHub：
 *   npm run publish              # 自动按版本号生成提交说明
 *   npm run publish -- "说明"    # 自定义提交说明
 *
 * 流程：git add -A → 有改动就 commit → 推送当前分支。
 * tag（vX.Y.Z）与 Release 由 GitHub Actions 在检测到新版本号后自动创建、打包并发布，
 * 这里不再单独推送 tag，避免一次更新触发两轮重复构建。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const version = pkg.version;
const tag = `v${version}`;

// 优先用环境变量 GIT_BIN；Windows 上回落到随本机安装的便携 Git（~/.tools/git）
function resolveGit() {
  if (process.env.GIT_BIN) return process.env.GIT_BIN;
  if (process.platform === 'win32') {
    const portable = path.join(os.homedir(), '.tools', 'git', 'cmd', 'git.exe');
    if (fs.existsSync(portable)) return portable;
  }
  return 'git';
}
const GIT = resolveGit();

function run(args, { capture = false } = {}) {
  const r = spawnSync(GIT, args, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
  });
  if (r.error) throw r.error;
  return r;
}
function out(args) {
  const r = run(args, { capture: true });
  return r.status === 0 ? String(r.stdout || '').trim() : '';
}

const args = process.argv.slice(2).filter((a) => a !== '--');
const notesPath = path.join(ROOT, 'release', 'notes', `${version}.md`);
let notes = '';
if (fs.existsSync(notesPath)) {
  notes = (fs.readFileSync(notesPath, 'utf8').trim().split(/\r?\n/)[0] || '').slice(0, 60);
}
const message = args.join(' ').trim() || `${tag}${notes ? '：' + notes : ''}`;

if (!out(['rev-parse', '--is-inside-work-tree'])) {
  console.error('[publish] 当前目录不是 git 仓库，先执行 git init -b main && git remote add origin <仓库地址>');
  process.exit(1);
}
const branch = out(['rev-parse', '--abbrev-ref', 'HEAD']) || 'main';
if (!out(['remote'])) {
  console.error('[publish] 还没有配置远程仓库：git remote add origin https://github.com/<owner>/<repo>.git');
  process.exit(1);
}

run(['add', '-A']);
if (out(['status', '--porcelain'])) {
  const c = run(['commit', '-m', message]);
  if (c.status !== 0) process.exit(c.status || 1);
} else {
  console.log('[publish] 工作区没有新改动，跳过提交');
}

const push = run(['push', '-u', 'origin', 'HEAD']);
if (push.status !== 0) process.exit(push.status || 1);

console.log(`[publish] 已推送分支 ${branch}（版本 ${tag}）；Actions 会在 tag 不存在时自动打包并发布 Release`);
const remote = out(['remote', 'get-url', 'origin']).replace(/\.git$/, '').replace(/^git@github\.com:/, 'https://github.com/');
console.log(`[publish] 完成：分支 ${branch}，版本 ${tag}`);
if (remote.startsWith('http')) console.log(`[publish] Actions: ${remote}/actions`);