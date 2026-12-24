/**
 * 两端共用歌词解析与格式化纯逻辑
 * 两端各自原有的时间单位与匹配容差严格保留、不强行合并算法：
 *  - parseLrcTimestampLines / parseLyricText：桌面 window.Lyrics 的 LRC 解析规则（秒为单位的浮点 t，<0.06s / <0.5s 翻译容差）
 *  - computeLyricLineDur / computeLyricProgressValue：桌面 app.js 的逐字点亮时长与进度纯逻辑（秒）
 *  - parseLrcTimeMap / parseMobileLyricPayload：安卓 app.js 的歌词解析规则（毫秒为单位的整数 t，10ms 量化与 ±30/60/100ms 容差）
 */

/** 桌面原 lyrics.js parseOne 函数体（返回按 t 秒升序的 [{ t, text }]） */
export function parseLrcTimestampLines(raw) {
  const out = [];
  if (!raw) return out;
  const lines = String(raw).split(/\r?\n/);
  for (const line of lines) {
    const times = [];
    const re = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
    let m;
    let lastIndex = 0;
    while ((m = re.exec(line))) {
      const frac = m[3] ? parseInt(m[3].padEnd(3, '0').slice(0, 3), 10) / 1000 : 0;
      times.push(parseInt(m[1], 10) * 60 + parseInt(m[2], 10) + frac);
      lastIndex = re.lastIndex;
    }
    if (!times.length) continue;
    const text = line.slice(lastIndex).trim();
    if (!text) continue;
    for (const t of times) out.push({ t, text });
  }
  out.sort((a, b) => a.t - b.t);
  return out;
}

/** 合并原文与翻译歌词，返回 [{ t, text, trans? }]（桌面原 lyrics.js parse 函数体） */
export function parseLyricText(lrcRaw, tlyricRaw) {
  const main = parseLrcTimestampLines(lrcRaw);
  const trans = parseLrcTimestampLines(tlyricRaw);
  if (main.length && trans.length) {
    for (const line of main) {
      let hit = trans.find((x) => Math.abs(x.t - line.t) < 0.06);
      if (!hit) hit = trans.find((x) => Math.abs(x.t - line.t) < 0.5);
      if (hit && hit.text && hit.text !== line.text) line.trans = hit.text;
    }
  }
  return main;
}

/** 当前行从开始到下一行的时长（秒）（桌面原 lyricLineDur 纯逻辑，state 字段显式参数化） */
export function computeLyricLineDur(lines, index, duration) {
  if (!lines.length || index < 0 || !lines[index]) return 0;
  const start = lines[index].t;
  let dur = lines[index + 1] ? lines[index + 1].t - start : 0;
  if (!(dur > 0.05)) {
    dur = duration > start ? Math.min(Math.max(duration - start, 1.5), 10) : 4;
  } else if (duration > 0 && dur > 14) {
    dur = 14; // 间奏很长时，让整行缓慢点亮而不是瞬间完成
  }
  return dur;
}

/** 当前行逐字点亮进度 [0, 1]（桌面原 lyricProgressValue 纯逻辑，currentPos() 显式参数化为 pos） */
export function computeLyricProgressValue(lines, index, duration, pos) {
  if (!lines.length || index < 0 || !lines[index]) return 0;
  const start = lines[index].t;
  const dur = computeLyricLineDur(lines, index, duration);
  return Math.max(0, Math.min(1, (pos - start) / dur));
}

/** 播放页歌词显示行数模式（桌面原 lyricViewLines 纯逻辑） */
export function resolveLyricViewMode(value, modes = ['one', 'three', 'multi']) {
  return modes.includes(value) ? value : 'one';
}

/** 桌面歌词行数模式（桌面原 desktopLyricLines 纯逻辑） */
export function resolveDesktopLyricLines(mode) {
  return mode === 'one' ? 'one' : 'three';
}

/** 歌词缩放范围收敛（桌面原 clampLyricScale 纯逻辑，常量参数化） */
export function clampLyricScaleValue(v, min, max, fallback) {
  const n = Math.round(Number(v) * 100) / 100;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

/** 安卓原 parseLrcMap 函数体（毫秒键，按 10ms 取整量化，Map<timeMs, text>） */
export function parseLrcTimeMap(txt) {
  const map = new Map();
  if (!txt) return map;
  txt.split(/\r?\n/).forEach((line) => {
    const tags = Array.from(line.matchAll(/\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g));
    if (!tags.length) return;
    const text = line.replace(/\[[^\]]*\]/g, '').trim();
    if (!text) return;
    tags.forEach((m) => {
      const min = parseInt(m[1], 10);
      const sec = parseInt(m[2], 10);
      let frac = m[3] || '0';
      if (frac.length === 1) frac += '00';
      else if (frac.length === 2) frac += '0';
      else frac = frac.slice(0, 3);
      const ms = min * 60000 + sec * 1000 + (parseInt(frac, 10) || 0);
      map.set(Math.round(ms / 10) * 10, text);
    });
  });
  return map;
}

/** 安卓原 parseLyrics 函数体（输入 { lrc: { lyric }, tlyric: { lyric } }，输出 [{ t(ms), text, tr }]） */
export function parseMobileLyricPayload(data) {
  const lrc = (data && data.lrc && data.lrc.lyric) || '';
  const tlrc = (data && data.tlyric && data.tlyric.lyric) || '';
  const base = parseLrcTimeMap(lrc);
  if (!base.size) return [];
  const trans = parseLrcTimeMap(tlrc);
  const keys = Array.from(base.keys()).sort((a, b) => a - b);
  return keys.map((t) => {
    let tr = trans.get(Math.round(t / 10) * 10) || '';
    if (!tr) {
      for (const dt of [-30, 30, -60, 60, -100, 100]) {
        const v = trans.get(Math.round((t + dt) / 10) * 10);
        if (v) { tr = v; break; }
      }
    }
    return { t, text: base.get(t), tr };
  });
}
