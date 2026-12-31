// 契约生成器：从 main/preload.js 提取 window.sona API 清单，输出一起听信令/数据通道 Schema 与跨端测试向量。
// 用法：node tools/gen-contracts.mjs [--check]
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..');

function skipTrivia(src, i) {
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end < 0 ? n : end + 2;
      continue;
    }
    break;
  }
  return i;
}

// 找到配对闭合括号索引
function matchClose(src, openIdx) {
  const pairs = { '{': '}', '[': ']', '(': ')' };
  const open = src[openIdx];
  const close = pairs[open];
  let depth = 0;
  const stack = [close];
  let i = openIdx + 1;
  while (i < src.length) {
    const c = src[i];
    if (c === "'" || c === '"' || c === '`') {
      const q = c;
      i++;
      while (i < src.length) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === q) { i++; break; }
        if (q === '`' && src[i] === '$' && src[i + 1] === '{') {
          // 跳过模板字符串内嵌表达式（简易配对）
          let d = 1;
          i += 2;
          while (i < src.length && d > 0) {
            if (src[i] === '{') d++;
            else if (src[i] === '}') d--;
            else if (src[i] === '\\') { i += 1; }
            i++;
          }
          continue;
        }
        i++;
      }
      continue;
    }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? src.length : e + 2; continue; }
    if (c === open) { stack.push(close); }
    else if (c === '{' || c === '[' || c === '(') { stack.push(pairs[c]); }
    else if (c === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) return i;
    }
    i++;
  }
  throw new Error('Unmatched brace at ' + openIdx);
}

function extractChannel(valueSrc) {
  const m = valueSrc.match(/invoke\(\s*['"]([^'"]+)['"]/) || valueSrc.match(/send(?:Sync)?\(\s*['"]([^'"]+)['"]/) || valueSrc.match(/ipcRenderer\.on\(\s*['"]([^'"]+)['"]/);
  if (m) {
    if (/\.on\(\s*['"]/.test(valueSrc) && !/invoke\(/.test(valueSrc)) return { kind: 'event', channel: m[1] };
    if (/sendSync/.test(valueSrc)) return { kind: 'sendSync', channel: m[1] };
    if (/\bsend\(/.test(valueSrc) && !/invoke\(/.test(valueSrc)) return { kind: 'send', channel: m[1] };
    return { kind: 'invoke', channel: m[1] };
  }
  return { kind: 'fn', channel: null };
}

function parseObjEntries(src, openIdx, prefix = '') {
  const end = matchClose(src, openIdx);
  const out = [];
  let i = openIdx + 1;
  while (i < end) {
    i = skipTrivia(src, i);
    if (i >= end) break;
    if (src[i] === ',') { i++; continue; }
    if (src[i] === '.') { while (i < end && src[i] !== ',' && src[i] !== '\n') i++; continue; }
    let key = '';
    if (src[i] === "'" || src[i] === '"') {
      const q = src[i];
      i++;
      while (i < end && src[i] !== q) { if (src[i] === '\\') i++; key += src[i]; i++; }
      i++;
    } else {
      const m = /^[A-Za-z_$][\w$]*/.exec(src.slice(i));
      if (!m) { i++; continue; }
      key = m[0];
      i += m[0].length;
    }
    i = skipTrivia(src, i);
    if (src[i] === ':') i++;
    else if (src[i] === '(') {
      const fnClose = matchClose(src, i);
      i = skipTrivia(src, fnClose + 1);
      if (src[i] === '{') { const bodyEnd = matchClose(src, i); out.push({ name: key, path: prefix + key, kind: 'fn', channel: null }); i = bodyEnd + 1; continue; }
    }
    i = skipTrivia(src, i);
    const valStart = i;
    let depth = 0;
    while (i < end) {
      const c = src[i];
      if (c === "'" || c === '"' || c === '`') {
        const q = c;
        i++;
        while (i < end) {
          if (src[i] === '\\') { i += 2; continue; }
          if (src[i] === q) { i++; break; }
          i++;
        }
        continue;
      }
      if (c === '/' && src[i + 1] === '/') { while (i < end && src[i] !== '\n') i++; continue; }
      if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? end : e + 2; continue; }
      if (c === '{' || c === '[' || c === '(') depth++;
      else if (c === '}' || c === ']' || c === ')') depth--;
      if (depth === 0 && (c === ',' || i >= end)) break;
      i++;
    }
    const valSrc = src.slice(valStart, i).trim();
    const fullPath = prefix + key;
    if (valSrc.startsWith('{')) {
      out.push({ name: fullPath, shortName: key, path: fullPath, kind: 'group', channel: null });
      out.push(...parseObjEntries(src, valStart, fullPath + '.'));
    } else {
      const info = extractChannel(valSrc);
      out.push({ name: fullPath, shortName: key, path: fullPath, ...info });
    }
  }
  return out;
}

export function extractSonaApis() {
  const preload = fs.readFileSync(path.join(ROOT, 'main', 'preload.js'), 'utf8');
  const marker = "exposeInMainWorld('sona'";
  const mIdx = preload.indexOf(marker);
  if (mIdx < 0) throw new Error("preload.js missing exposeInMainWorld('sona'");
  const openIdx = preload.indexOf('{', mIdx);
  return parseObjEntries(preload, openIdx);
}

function b64url(buf) { return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }

function buildMqttVectors() {
  const code = fs.readFileSync(path.join(ROOT, 'renderer', 'js', 'tg-signal.js'), 'utf8');
  const sandbox = { window: {}, TextEncoder, TextDecoder, crypto: globalThis.crypto, setTimeout, clearTimeout, setInterval, clearInterval, console };
  vm.runInNewContext(code, sandbox, { filename: 'tg-signal.js' });
  const t = sandbox.window.TgSignal.__test;
  const clientId = 'fairy-android-vector';
  const topic = 'fairymusic/listen/v2/ABC123';
  const payloadObj = { v: 1, room: 'ABC123', from: 'g:GABCD2345', to: 'h', kind: 'ping-test' };
  const json = JSON.stringify(payloadObj);
  const cp = t.connectPacket(clientId);
  const sp = t.subscribePacket(7, topic);
  const pp = t.publishPacket(topic, json);
  const concat = Uint8Array.from([...cp, ...sp.slice(0, 4), ...sp.slice(4), ...pp]);
  const parsed = t.parsePackets(concat);
  if (parsed.packets.length !== 3 || parsed.rest.length !== 0) throw new Error('MQTT self-test failed');
  const partial = t.parsePackets(Uint8Array.from(pp.slice(0, pp.length - 2)));
  if (partial.packets.length !== 0 || partial.rest.length !== pp.length - 2) throw new Error('MQTT partial parse failed');
  const hex = (u) => Array.from(u, (b) => b.toString(16).padStart(2, '0')).join('');
  return {
    clientId,
    topic,
    publishJson: json,
    connectHex: hex(cp),
    subscribePid7Hex: hex(sp),
    publishHex: hex(pp),
    pubTopic: topic,
    parseRoundTripCount: parsed.packets.length,
  };
}

function buildTogetherVectors() {
  const room = 'ABC123';
  const secret = '0123456789abcdef0123456789abcdef0123456789abcdef'; // randomHex(24) = 48 hex chars
  const topic = 'fairymusic/listen/v3/' + crypto.createHash('sha256').update('fm-topic-v3:' + room + ':' + secret, 'utf8').digest('hex').slice(0, 28);
  const plainObj = { v: 1, room, from: 'g:GABCD2345', to: 'h', kind: 'offer', sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n', candidates: [{ candidate: 'candidate:1 1 UDP 2130706431 192.168.1.10 50000 typ host' }] };
  const fixedIv = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  const aesKey = crypto.createHash('sha256').update(secret, 'utf8').digest();
  const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, fixedIv);
  cipher.setAAD(Buffer.from(topic, 'utf8'));
  const ct = Buffer.concat([cipher.update(JSON.stringify(plainObj), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const combined = Buffer.concat([ct, tag]);
  const env = { v: 1, enc: 1, mid: 'vec-0001', iv: b64url(fixedIv), ct: b64url(combined) };
  const passHash = crypto.createHash('sha256').update('fm-room-pass-v1:ABC123:secret123', 'utf8').digest('hex');
  return {
    room,
    secret,
    topic,
    legacyTopic: 'fairymusic/listen/v2/' + room,
    plainObj,
    fixedIvHex: fixedIv.toString('hex'),
    envelope: env,
    passHash,
  };
}

function buildThemeTokens() {
  return {
    themes: {
      glassDark: {
        label: '玻璃深色', dark: true,
        bg: '#101319', bgElevated: '#191E28', surfaceGlass: '#3DFFFFFF', border: '#1FFFFFFF',
        text: '#F3F5FA', textSecondary: '#A6AEC0', accent: '#8AB4FF', accentSoft: '#268AB4FF',
        lyricActive: '#FFFFFF', lyricInactive: '#B8C1D4', lyricDistant: '#6F7990', lyricBlurDp: 6, lyricMaxBlurDp: 12,
      },
      glassLight: {
        label: '玻璃浅色', dark: false,
        bg: '#F4F6FB', bgElevated: '#FFFFFF', surfaceGlass: '#B3FFFFFF', border: '#14000000',
        text: '#1B2030', textSecondary: '#5A6378', accent: '#3568D4', accentSoft: '#223568D4',
        lyricActive: '#162036', lyricInactive: '#4D586E', lyricDistant: '#939CB0', lyricBlurDp: 5, lyricMaxBlurDp: 10,
      },
      inkDark: {
        label: '墨黑', dark: true,
        bg: '#0B0C0F', bgElevated: '#15171C', surfaceGlass: '#EB15171C', border: '#26FFFFFF',
        text: '#F5F5F7', textSecondary: '#9E9EA8', accent: '#E8C07D', accentSoft: '#26E8C07D',
        lyricActive: '#FFF4D6', lyricInactive: '#B0AA9C', lyricDistant: '#6D685E', lyricBlurDp: 7, lyricMaxBlurDp: 14,
      },
      sakura: {
        label: '樱花', dark: false,
        bg: '#FBF2F5', bgElevated: '#FFFFFF', surfaceGlass: '#B8FFFFFF', border: '#1A9E4B63',
        text: '#2C1B22', textSecondary: '#6E5260', accent: '#D14D7B', accentSoft: '#24D14D7B',
        lyricActive: '#3A1524', lyricInactive: '#7A5262', lyricDistant: '#B496A2', lyricBlurDp: 5, lyricMaxBlurDp: 11,
      },
    },
  };
}

export function generateContracts({ write = true } = {}) {
  const entries = extractSonaApis();
  const leaves = entries.filter((e) => e.kind !== 'group');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const manifest = {
    schemaVersion: 1,
    desktopVersion: pkg.version,
    generatedFrom: 'main/preload.js (exposeInMainWorld sona)',
    topLevelCount: entries.filter((e) => !e.path.includes('.')).length,
    groupCount: entries.filter((e) => e.kind === 'group').length,
    leafCount: leaves.length,
    apis: entries.map((e) => ({ path: e.path, kind: e.kind, channel: e.channel })),
  };
  const togetherSchema = {
    '$schema': 'https://json-schema.org/draft/2020-12/schema',
    '$id': 'https://fairy.music/contracts/together-v1.schema.json',
    title: 'Fairy Music 一起听跨端协议（Legacy MQTT v1/v2 + v3 AES-GCM 信封 + DataChannel JSON）',
    oneOf: [
      {
        title: 'MQTT 明文信令信封（v1 over topic fairymusic/listen/v2/<CODE>）',
        type: 'object',
        required: ['v', 'room', 'from', 'to', 'kind'],
        properties: {
          v: { const: 1 },
          room: { type: 'string', pattern: '^[A-Z0-9]{6}$' },
          from: { type: 'string', pattern: '^(h|g:[A-Z0-9]{6,14})$' },
          to: { type: 'string', pattern: '^(h|g:[A-Z0-9]{6,14})$' },
          kind: { enum: ['offer', 'answer', 'ice', 'bye', 'busy', 'room-locked'] },
          sdp: { type: 'string' },
          candidate: { type: 'object' },
          candidates: { type: 'array', items: { type: 'object' } },
          mid: { type: 'string' },
        },
      },
      {
        title: 'MQTT 加密信令信封（v3 AES-256-GCM，key=SHA256(secret)，AAD=topic）',
        type: 'object',
        required: ['v', 'enc', 'iv', 'ct'],
        properties: {
          v: { const: 1 }, enc: { const: 1 }, mid: { type: 'string' },
          iv: { type: 'string', description: 'base64url 12 字节随机 IV' },
          ct: { type: 'string', description: 'base64url 密文+16字节GCM认证标签' },
        },
      },
      {
        title: 'DataChannel 控制/状态消息（JSON UTF-8，channel label = tg，ordered=true）',
        type: 'object',
        required: ['t'],
        properties: {
          t: { enum: ['hello', 'welcome', 'state', 'queue', 'cmd', 'cmd-ack', 'denied', 'queue-add', 'queue-move', 'chat', 'ping', 'pong', 'bye', 'kick', 'vote', 'net-tier'] },
          epoch: { type: 'number' },
          rev: { type: 'number' },
          ts: { type: 'number' },
        },
      },
    ],
  };
  const errors = {
    schemaVersion: 1,
    codes: [
      { code: 'INVALID_ROOM_CODE', retryable: false, backoffMs: 0, message: '房间码需为 6 位字母或数字' },
      { code: 'SIGNAL_BROKER_DOWN', retryable: true, backoffMs: 1000, message: '信令服务器暂时不可达，正在切换线路' },
      { code: 'NETWORK_TIMEOUT', retryable: true, backoffMs: 1500, message: '网络请求超时，正在重试' },
      { code: 'PROVIDER_UNAVAILABLE', retryable: true, backoffMs: 2000, message: '音源暂时不可用' },
      { code: 'STREAM_403_FORBIDDEN', retryable: true, backoffMs: 500, message: '播放链接受限，正在自动换源' },
      { code: 'VIP_OR_PAYWALL', retryable: false, backoffMs: 0, message: '该歌曲需要会员或付费，正在尝试其他音源' },
      { code: 'LYRIC_NOT_FOUND', retryable: false, backoffMs: 0, message: '暂无歌词' },
      { code: 'ROOM_NOT_FOUND', retryable: true, backoffMs: 3000, message: '未找到房主，可能房主已离开或尚未上线' },
      { code: 'ROOM_FULL', retryable: false, backoffMs: 0, message: '房间人数已满' },
      { code: 'ROOM_LOCKED', retryable: false, backoffMs: 0, message: '房间已上锁，无法加入' },
      { code: 'ROOM_PASS_WRONG', retryable: false, backoffMs: 0, message: '房间密码不正确' },
      { code: 'DECRYPT_FAILED', retryable: false, backoffMs: 0, message: '房间密钥不匹配，请通过邀请链接重新加入' },
      { code: 'RATE_LIMITED', retryable: true, backoffMs: 3000, message: '操作过于频繁，请稍后再试' },
      { code: 'WEBRTC_ICE_FAILED', retryable: true, backoffMs: 2000, message: '网络穿透失败，正在尝试中继线路' },
      { code: 'DATACHANNEL_CLOSED', retryable: true, backoffMs: 1200, message: '控制通道中断，正在原地重建' },
      { code: 'EPOCH_STALE_IGNORED', retryable: false, backoffMs: 0, message: '已忽略过期房间状态' },
    ],
  };
  const themeTokens = buildThemeTokens();
  const togetherVectors = buildTogetherVectors();
  const mqttVectors = buildMqttVectors();
  const files = {
    'sona-manifest.json': manifest,
    'together-v1.schema.json': togetherSchema,
    'together-vectors.json': { together: togetherVectors, mqtt: mqttVectors },
    'errors.json': errors,
    'theme-tokens.json': themeTokens,
  };
  const outDir = path.join(ROOT, 'contracts');
  if (write) fs.mkdirSync(outDir, { recursive: true });
  const changed = [];
  for (const [name, obj] of Object.entries(files)) {
    const text = JSON.stringify(obj, null, 2) + '\n';
    const fp = path.join(outDir, name);
    const old = fs.existsSync(fp) ? fs.readFileSync(fp, 'utf8') : '';
    const norm = (s) => s.replace(/\r\n/g, '\n');
    if (norm(old) !== norm(text)) changed.push(name);
    if (write) fs.writeFileSync(fp, text, 'utf8');
  }
  return { manifest, files, changed };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const check = process.argv.includes('--check');
  const res = generateContracts({ write: !check });
  if (check && res.changed.length) { console.error('契约文件不同步：' + res.changed.join(', ')); process.exit(1); }
  console.log(`contracts OK: sona leaf=${res.manifest.leafCount} groups=${res.manifest.groupCount} top=${res.manifest.topLevelCount}`);
}