// 独占音频助手联调脚本（临时）：node test/audio-host-probe.mjs [deviceHint]
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..');
const { StreamServer } = require(path.join(root, 'main', 'stream-server.js'));
const { providers } = require(path.join(root, 'main', 'providers', 'index.js'));

const exe = path.join(root, 'tools', 'audio-host', 'bin', 'SonaAudio.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hint = process.argv[2] || '';

const devRaw = execFileSync(exe, ['list'], { encoding: 'utf8' }).trim();
const devices = JSON.parse(devRaw).list;
console.log('devices:', devices.map((d) => `${d.default ? '*' : ' '} ${d.name} [${d.sampleRate}/${d.bits}bit/${d.channels}ch]`).join('\n         '));
const dev = (hint ? devices.find((d) => d.name.includes(hint)) : null) || devices.find((d) => d.default) || devices[0];
console.log('using device:', dev.name, dev.id);

const srv = new StreamServer();
await srv.start();
const songs = await providers.netease.search('起风了', { limit: 5 });
let picked = null;
let stream = null;
for (const s of songs) {
  try {
    const r = await providers.netease.resolveUrl(s);
    picked = { song: s, r };
    break;
  } catch { /* try next */ }
}
if (!picked) { console.log('no playable netease song'); process.exit(1); }
console.log('song:', picked.song.title, '-', picked.song.artist, '| quality:', picked.r.quality, picked.r.ext);
const localUrl = srv.registerStream({ url: picked.r.url, headers: picked.r.headers });

const child = spawn(exe, ['play', '--device', dev.id, '--url', localUrl, '--volume', '0.6'], { stdio: ['pipe', 'pipe', 'pipe'] });
const log = [];
let buf = '';
child.stdout.setEncoding('utf8');
child.stdout.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    log.push(line);
    try {
      const j = JSON.parse(line);
      if (j.event !== 'pos') console.log(`[${Date.now() % 100000}] <<`, line);
    } catch { console.log('RAW', line); }
  }
});
child.stderr.setEncoding('utf8');
child.stderr.on('data', (d) => console.log('[stderr]', d.trim()));
child.on('exit', (code) => console.log('helper exited', code));

const send = (c) => { console.log('>>', c); child.stdin.write(c + '\n'); };
await sleep(3500);
send('pause');
await sleep(1200);
send('play');
await sleep(1500);
send('seek 45');
await sleep(2000);
send('stop');
await sleep(800);
try { child.kill(); } catch { }
srv.server.close();
const posEvents = log.filter((l) => l.includes('"pos"')).map((l) => JSON.parse(l).position);
console.log('summary: total events', log.length, '| pos samples', posEvents.slice(0, 6).join(','), '...', posEvents.slice(-4).join(','));
console.log('states:', log.filter((l) => l.includes('"state"') || l.includes('"ended"') || l.includes('"stopped"') || l.includes('"error"') || l.includes('"warn"')).join(' | '));
process.exit(0);