// 独占助手暂停/恢复回归脚本：node test/audio-host-pause-probe.mjs [deviceHint]
// 验证：pause 真正停流（无多余 ended/stopped、暂停期间没有 pos）、play 从原位置续播、暂停中 seek 后恢复、正常播完仍会 ended。
import { spawn, execFileSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..');
const exe = path.join(root, 'tools', 'audio-host', 'bin', 'SonaAudio.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hint = process.argv[2] || '';
const genRate = Number(process.argv[3]) || 44100;
const genBits = Number(process.argv[4]) || 16;
const genCh = Number(process.argv[5]) || 2;

function makeWav(file, seconds, rate = 44100, bits = genBits, freq = 440) {
  const ch = genCh, bps = bits / 8, n = rate * seconds, data = n * ch * bps;
  const buf = Buffer.alloc(44 + data);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + data, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(ch, 22);
  buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * ch * bps, 28); buf.writeUInt16LE(ch * bps, 32); buf.writeUInt16LE(bits, 34);
  buf.write('data', 36); buf.writeUInt32LE(data, 40);
  for (let i = 0; i < n; i++) {
    const v = Math.sin((2 * Math.PI * freq * i) / rate) * 0.25;
    const o = 44 + i * ch * bps;
    if (bits === 16) { const s = Math.round(v * 32767); for (let c = 0; c < ch; c++) buf.writeInt16LE(s, o + c * 2); }
    else { const s = Math.round(v * 8388607); for (let c = 0; c < ch; c++) { const p = o + c * 3; buf.writeUInt8(s & 0xff, p); buf.writeUInt8((s >> 8) & 0xff, p + 1); buf.writeUInt8((s >> 16) & 0xff, p + 2); } }
  }
  fs.writeFileSync(file, buf);
}

const devRaw = execFileSync(exe, ['list'], { encoding: 'utf8' }).trim();
const devices = JSON.parse(devRaw).list;
const dev = (hint ? devices.find((d) => d.name.includes(hint)) : null) || devices.find((d) => d.default) || devices[0];
console.log('device:', dev.name, dev.id);

const wav = path.join(os.tmpdir(), 'sona-pause-probe.wav');
makeWav(wav, 12, genRate, genBits);
console.log('wav:', wav);

const t0 = Date.now();
const events = [];
const child = spawn(exe, ['play', '--device', dev.id, '--url', wav, '--volume', '0.05'], { stdio: ['pipe', 'pipe', 'pipe'] });
let buf = '';
child.stdout.setEncoding('utf8');
child.stdout.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    try {
      const j = JSON.parse(line);
      j._t = Date.now() - t0;
      events.push(j);
      if (j.event !== 'pos') console.log(`[+${j._t}ms] <<`, line);
    } catch { console.log('RAW', line); }
  }
});
child.stderr.setEncoding('utf8');
child.stderr.on('data', (d) => console.log('[stderr]', d.trim()));
let exitCode = null;
child.on('exit', (code) => { exitCode = code; console.log(`[+${Date.now() - t0}ms] helper exited`, code); });

const mark = (label) => events.push({ _mark: label, _t: Date.now() - t0 });
const send = (c) => { mark('send:' + c); console.log(`[+${Date.now() - t0}ms] >>`, c); child.stdin.write(c + '\n'); };

await sleep(3000);
send('pause');
await sleep(2500);
const posAtPause1 = events.filter((e) => e.event === 'pos').length;
send('play');
await sleep(2500);
send('pause');
await sleep(800);
send('seek 8');
await sleep(500);
send('play');
await sleep(1500);
send('pause');
await sleep(600);
send('play');
await sleep(6000);
send('stop');
await sleep(700);
try { child.kill(); } catch { }

// 汇总
const nonPos = events.filter((e) => !e._mark && e.event !== 'pos');
const states = nonPos.filter((e) => ['state', 'ended', 'stopped', 'error', 'warn'].includes(e.event));
console.log('\n== timeline (non-pos) ==');
for (const e of events) {
  if (e._mark) console.log(`  +${e._t}ms  -- ${e._mark}`);
  else if (e.event !== 'pos') console.log(`  +${e._t}ms  ${JSON.stringify(e)}`);
}
console.log('\n== position samples around pauses ==');
let idx = 0;
for (const e of events) {
  if (e._mark) { console.log(`  +${e._t}ms  ---- ${e._mark}`); idx = 0; continue; }
  if (e.event === 'pos' && idx < 5) { console.log(`  +${e._t}ms  pos ${e.position}`); idx++; }
  if (e.event === 'pos' && e._t > 0) idx++;
}
const lastPos = events.filter((e) => e.event === 'pos').slice(-1)[0];
console.log('last pos:', lastPos && lastPos.position, '| events:', events.length, '| states:', states.map((s) => `${s._t}:${s.event}${s.state ? '=' + s.state : ''}${s.code ? '(' + s.code + ')' : ''}`).join(' | '));
console.log('checks:',
  'pausedEmitted=' + states.some((s) => s.event === 'state' && s.state === 'paused'),
  'playingEmitted=' + states.some((s) => s.event === 'state' && s.state === 'playing'),
  'endedSeen=' + states.some((s) => s.event === 'ended'),
  'errors=' + states.filter((s) => s.event === 'error' || s.event === 'warn').length,
  'exit=' + exitCode);
try { fs.unlinkSync(wav); } catch { }
process.exit(0);