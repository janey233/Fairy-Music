/**
 * 日出日落与主题自动明暗计算（纯函数，ESM，桌面与单测共用）
 * 算法：NOAA 太阳位置方程（赤纬 + 均时差 + 时角），本地时区偏移按 Date.getTimezoneOffset 精确处理。
 */
const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;

function clampNum(v, lo, hi, fb) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fb;
  return Math.max(lo, Math.min(hi, n));
}

function pad2(n) {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0');
}

export function formatMinutes(minutes) {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
}

export function parseHHMM(text, fallbackMinutes) {
  const m = String(text || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return fallbackMinutes;
  const h = Number(m[1]);
  const mm = Number(m[2]);
  if (h > 23 || mm > 59) return fallbackMinutes;
  return h * 60 + mm;
}

/** 返回指定本地日期在经纬度下的日出日落分钟数（0–1440，本地午夜起算；极昼/极夜返回 clamped 标志） */
export function sunTimesForDate(date, lat = 23.13, longitude = 113.26) {
  const d = date instanceof Date ? date : new Date(date);
  const latD = clampNum(lat, -89.8, 89.8, 23.13);
  const lonD = clampNum(longitude, -180, 180, 113.26);
  const y = d.getFullYear();
  const m = d.getMonth();
  const day = d.getDate();
  const tzOffsetMin = -d.getTimezoneOffset();
  const noonMs = Date.UTC(y, m, day, 12, 0, 0);
  const jDay = noonMs / 86400000 + 2440587.5;
  const T = (jDay - 2451545) / 36525;

  const L0 = ((280.46646 + T * (36000.76983 + 0.0003032 * T)) % 360 + 360) % 360;
  const M = (357.52911 + T * (35999.05029 - 0.0001537 * T)) * RAD;
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const C = Math.sin(M) * (1.914602 - T * (0.004817 + 0.000014 * T)) +
    Math.sin(2 * M) * (0.019993 - 0.000101 * T) + Math.sin(3 * M) * 0.000289;
  const trueLong = L0 + C;
  const omega = 125.04 - 1934.136 * T;
  const appLong = trueLong - 0.00569 - 0.00478 * Math.sin(omega * RAD);
  const eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const eps = eps0 + 0.00256 * Math.cos(omega * RAD);
  const decl = Math.asin(Math.sin(eps * RAD) * Math.sin(appLong * RAD));
  const yVar = Math.tan((eps * RAD) / 2) ** 2;
  const eqTime = 4 * DEG * (
    yVar * Math.sin(2 * L0 * RAD) -
    2 * e * Math.sin(M) +
    4 * e * yVar * Math.sin(M) * Math.cos(2 * L0 * RAD) -
    0.5 * yVar * yVar * Math.sin(4 * L0 * RAD) -
    1.25 * e * e * Math.sin(2 * M)
  );

  const solarNoon = 720 - 4 * lonD - eqTime + tzOffsetMin;
  const cosH = (Math.cos(90.833 * RAD) / (Math.cos(latD * RAD) * Math.cos(decl))) - Math.tan(latD * RAD) * Math.tan(decl);
  if (cosH > 1 || cosH < -1) {
    const polarDay = cosH < -1;
    return { polar: true, sunriseMin: polarDay ? 0 : 0, sunsetMin: polarDay ? 1440 : 0, sunriseLabel: polarDay ? '极昼' : '极夜', sunsetLabel: polarDay ? '全天明亮' : '极夜长暗', solarNoonMin: solarNoon };
  }
  const hourAngle = Math.acos(cosH) * DEG;
  const sunriseMin = solarNoon - 4 * hourAngle;
  const sunsetMin = solarNoon + 4 * hourAngle;
  return { polar: false, sunriseMin, sunsetMin, sunriseLabel: formatMinutes(sunriseMin), sunsetLabel: formatMinutes(sunsetMin), solarNoonMin: solarNoon };
}

/**
 * 判断当前是否应为浅色主题。
 * opts: { mode: 'sun'|'clock', lat, lon, lightAt: 'HH:mm', darkAt: 'HH:mm' }
 */
export function themeLightDecision(date, opts = {}) {
  const d = date instanceof Date ? date : new Date(date);
  const nowMin = d.getHours() * 60 + d.getMinutes();
  const mode = opts.mode === 'clock' ? 'clock' : 'sun';
  if (mode === 'clock') {
    const l = parseHHMM(opts.lightAt, 7 * 60);
    const dk = parseHHMM(opts.darkAt, 19 * 60);
    const isLight = l === dk ? true : l < dk ? (nowMin >= l && nowMin < dk) : (nowMin >= l || nowMin < dk);
    return { isLight, mode: 'clock', sunriseLabel: formatMinutes(l), sunsetLabel: formatMinutes(dk), sourceLabel: `自定义 ${formatMinutes(l)}–${formatMinutes(dk)}` };
  }
  const st = sunTimesForDate(d, opts.lat, opts.lon);
  if (st.polar) return { isLight: st.sunsetMin > st.sunriseMin, mode: 'sun', sunriseLabel: st.sunriseLabel, sunsetLabel: st.sunsetLabel, sourceLabel: st.sunriseLabel };
  const isLight = nowMin >= st.sunriseMin && nowMin < st.sunsetMin;
  return { isLight, mode: 'sun', sunriseLabel: st.sunriseLabel, sunsetLabel: st.sunsetLabel, sourceLabel: `日出 ${st.sunriseLabel} · 日落 ${st.sunsetLabel}` };
}

export const CITY_PRESETS = Object.freeze([
  { name: '肇庆', lat: 23.05, lon: 112.47 },
  { name: '广州', lat: 23.13, lon: 113.26 },
  { name: '深圳', lat: 22.54, lon: 114.06 },
  { name: '北京', lat: 39.90, lon: 116.40 },
  { name: '上海', lat: 31.23, lon: 121.47 },
  { name: '杭州', lat: 30.27, lon: 120.15 },
  { name: '成都', lat: 30.57, lon: 104.07 },
  { name: '武汉', lat: 30.59, lon: 114.31 },
  { name: '西安', lat: 34.34, lon: 108.94 },
  { name: '重庆', lat: 29.56, lon: 106.55 },
  { name: '哈尔滨', lat: 45.80, lon: 126.53 },
  { name: '拉萨', lat: 29.65, lon: 91.14 },
]);
