import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const diag = require('../../main/diag-log.js');

function readZipEntries(buf) {
  const out = new Map();
  let off = 0;
  while (off + 30 <= buf.length && buf.readUInt32LE(off) === 0x04034b50) {
    const flags = buf.readUInt16LE(off + 6);
    const method = buf.readUInt16LE(off + 8);
    const crc = buf.readUInt32LE(off + 14);
    const csize = buf.readUInt32LE(off + 18);
    const usize = buf.readUInt32LE(off + 22);
    const nlen = buf.readUInt16LE(off + 26);
    const elen = buf.readUInt16LE(off + 28);
    const name = buf.subarray(off + 30, off + 30 + nlen).toString('utf8');
    const start = off + 30 + nlen + elen;
    const body = buf.subarray(start, start + csize);
    const data = method === 8 ? zlib.inflateRawSync(body) : Buffer.from(body);
    assert.equal(data.length, usize, '解压长度应与 ZIP 目录一致: ' + name);
    assert.equal(diag.crc32(data), crc, 'CRC32 应一致: ' + name);
    assert.equal(flags & 0x0800, 0x0800, '文件名应标记 UTF-8');
    out.set(name, data.toString('utf8'));
    off = start + csize;
  }
  assert.equal(buf.readUInt32LE(off), 0x02014b50, '本地条目后应紧接中央目录');
  return out;
}

test('诊断日志脱敏：Cookie / MUSIC_U / Authorization / token / password 与个人路径', () => {
  const raw = [
    'Cookie: MUSIC_U=super_secret_cookie; a=b',
    'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig',
    '{"MUSIC_U":"value_music_u","token":"tok_123456","password":"pa55word","nested":{"access_token":"at_abcdef"}}',
    'query?MUSIC_U=url_secret&token=url_tok&ok=1',
    String.raw`C:\Users\y\AppData\Roaming\Fairy Music\logs\fairy.log`,
    '/home/alice/music.db',
    'C%3A%5CUsers%5Cy%5Cfile',
    'not-sensitive: live, alive, delivery, passwordless',
  ].join('\n');
  const out = diag.redactText(raw, { homedir: '' });
  for (const secret of ['super_secret_cookie', 'eyJhbGciOiJIUzI1NiJ9', 'value_music_u', 'tok_123456', 'pa55word', 'at_abcdef', 'url_secret', 'url_tok', 'alice', 'Users\\y', 'Users%5Cy']) {
    assert.ok(!out.includes(secret), '不应残留敏感内容: ' + secret);
  }
  assert.ok(out.includes('<REDACTED>'));
  assert.ok(out.includes('<USER>'));
  assert.ok(out.includes('not-sensitive: live, alive, delivery, passwordless'), '普通文本不应被误伤');
});

test('redactValue 递归脱敏对象敏感键与 Error 堆栈', () => {
  const val = diag.redactValue({
    cookie: 'c=1',
    MUSIC_U: 'm=2',
    password: 'p',
    nested: { token: 't', safe: 'C:\\Users\\y\\music' },
    err: Object.assign(new Error('failed token=abc12345'), { stack: 'Error: x at C:\\Users\\y\\app.js:1' }),
  });
  assert.equal(val.cookie, '<REDACTED>');
  assert.equal(val.MUSIC_U, '<REDACTED>');
  assert.equal(val.password, '<REDACTED>');
  assert.equal(val.nested.token, '<REDACTED>');
  assert.ok(!val.nested.safe.includes('Users\\y'));
  assert.ok(!val.err.message.includes('abc12345'));
  assert.ok(!val.err.stack.includes('Users\\y'));
});

test('滚动日志：单文件超限轮转，最多保留 3 个备份', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fairy-diag-roll-'));
  try {
    const log = new diag.DiagLog(dir, { maxBytes: 64 * 1024, backups: 3 });
    for (let i = 0; i < 14; i++) log.info('roll.test', { i, text: 'x'.repeat(12000) });
    const files = fs.readdirSync(dir).filter((f) => f.startsWith('fairy.log'));
    assert.ok(files.includes('fairy.log'));
    assert.ok(files.includes('fairy.log.1'));
    assert.ok(!files.includes('fairy.log.4'), '最多保留 3 个备份');
    assert.ok(files.length <= 4);
    for (const f of files) assert.ok(fs.statSync(path.join(dir, f)).size <= 64 * 1024 + 25);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildZip 可被标准结构解析的 ZIP（UTF-8 中文名、store/deflate 均可解压）', () => {
  const entries = [
    { name: 'summary.txt', data: '摘要：Fairy Music 诊断\n' },
    { name: 'logs/中文日志.log', data: 'hello 世界\n' },
    { name: 'raw.bin', data: Buffer.from([0, 1, 2, 3]) },
  ];
  const zip = diag.buildZip(entries, new Date('2026-12-25T10:00:00Z'));
  assert.equal(zip.subarray(0, 4).toString('hex'), '504b0304');
  const decoded = readZipEntries(zip);
  assert.equal(decoded.get('summary.txt'), '摘要：Fairy Music 诊断\n');
  assert.equal(decoded.get('logs/中文日志.log'), 'hello 世界\n');
  assert.equal(decoded.get('raw.bin').length, 4);
});

test('writeDiagnosticZip 导出内容包含日志与概要且已脱敏', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fairy-diag-zip-'));
  try {
    const log = new diag.DiagLog(path.join(dir, 'logs'), { backups: 2 });
    log.info('playback.start', { token: 'top_secret_token', cookie: 'MUSIC_U=top_secret_cookie', path: 'C:\\Users\\y\\Music\\a.mp3' });
    log.warn('renderer.error', 'Authorization: Bearer top_secret_bearer at /home/bob/app.js');
    const outPath = path.join(dir, diag.defaultExportName(new Date('2026-12-25T00:00:00Z')));
    assert.match(path.basename(outPath), /^fairy-diag-20261225\.zip$/);
    const res = diag.writeDiagnosticZip(outPath, log, {
      appVersion: '6.8.0',
      platform: 'win32',
      arch: 'x64',
      osVersion: 'Windows 11',
      cpuModel: 'Test CPU',
      cpuCores: 8,
      audioOutputMode: 'WASAPI 独占 / 原生直通',
      enabledPlugins: 1,
      theme: 'glass',
      gpuFallback: false,
      runtimeFingerprint: 'abc123',
      secretLeak: 'token=should_not_leak',
    }, { date: new Date('2026-12-25T00:00:00Z'), homedir: '' });
    assert.ok(res.bytes > 100);
    const decoded = readZipEntries(fs.readFileSync(outPath));
    assert.ok(decoded.has('summary.txt'));
    assert.ok(decoded.has('README.txt'));
    const names = [...decoded.keys()];
    assert.ok(names.some((n) => n.startsWith('logs/fairy.log')));
    const all = [...decoded.values()].join('\n');
    for (const secret of ['top_secret_token', 'top_secret_cookie', 'top_secret_bearer', 'should_not_leak', 'Users\\y', '/home/bob']) {
      assert.ok(!all.includes(secret), '导出 zip 不应包含敏感内容: ' + secret);
    }
    assert.ok(decoded.get('summary.txt').includes('WASAPI 独占 / 原生直通'));
    assert.ok(decoded.get('summary.txt').includes('6.8.0'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});