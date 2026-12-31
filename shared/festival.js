/**
 * 节日识别与祝贺文案（纯函数，使用 Intl 中国农历，不依赖外部接口）
 */
let lunarFmt = null;
try {
  lunarFmt = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { month: 'long', day: 'numeric' });
} catch { lunarFmt = null; }

export function lunarParts(date) {
  if (!lunarFmt) return null;
  const d = date instanceof Date ? date : new Date(date);
  try {
    const parts = lunarFmt.formatToParts(d);
    let month = '';
    let day = 0;
    for (const p of parts) {
      if (p.type === 'month') month = p.value;
      else if (p.type === 'day') day = parseInt(p.value, 10) || 0;
    }
    if (!month || !day) return null;
    return { month: month.replace(/\s/g, ''), day, isLeap: month.indexOf('闰') >= 0 };
  } catch {
    return null;
  }
}

const LUNAR_FESTIVALS = Object.freeze({
  '正月_1': { id: 'spring', name: '春节', greeting: '新春快乐 · 第一首好歌开启新一年', color: '#e0483e' },
  '正月_15': { id: 'lantern', name: '元宵节', greeting: '元宵喜乐 · 灯火与旋律都圆满', color: '#e06a2b' },
  '五月_5': { id: 'dragonboat', name: '端午节', greeting: '端午安康 · 愿你粽有佳音相伴', color: '#2e9e6b' },
  '七月_7': { id: 'qixi', name: '七夕节', greeting: '七夕快乐 · 把心动唱给想念的人听', color: '#d94f8a' },
  '八月_15': { id: 'midautumn', name: '中秋节', greeting: '中秋快乐 · 愿歌声如月光温柔常伴', color: '#c98a2b' },
  '九月_9': { id: 'chongyang', name: '重阳节', greeting: '重阳安康 · 登高望远听风吟', color: '#b8792e' },
  '腊月_8': { id: 'laba', name: '腊八节', greeting: '腊八暖冬 · 热粥与暖歌都在手边', color: '#a85b34' },
});

const SOLAR_FESTIVALS = Object.freeze({
  '1_1': { id: 'newyear', name: '元旦', greeting: '新年快乐 · 新年歌单已经为你点亮', color: '#d94848' },
  '2_14': { id: 'valentine', name: '情人节', greeting: '情人节快乐 · 浪漫旋律为你加满甜度', color: '#d94f8a' },
  '4_1': { id: 'aprilfool', name: '愚人节', greeting: '愚人节快乐 · 今天只听真心好歌', color: '#4a8fe0' },
  '5_1': { id: 'labour', name: '劳动节', greeting: '五一快乐 · 假期配一首松弛的歌吧', color: '#2e9e6b' },
  '5_4': { id: 'youth', name: '青年节', greeting: '五四青年节 · 保持热爱，声生不息', color: '#2e86c1' },
  '6_1': { id: 'children', name: '儿童节', greeting: '六一快乐 · 愿童心与好奇一直都在', color: '#3ca9c9' },
  '9_10': { id: 'teachers', name: '教师节', greeting: '教师节快乐 · 向每一位引路人致敬', color: '#4b8b6b' },
  '10_1': { id: 'national', name: '国庆节', greeting: '国庆快乐 · 山河壮阔，好歌同行', color: '#d63b32' },
  '10_31': { id: 'halloween', name: '万圣夜', greeting: '万圣夜快乐 · 今晚来点神秘节拍', color: '#d4782a' },
  '12_24': { id: 'xmasEve', name: '平安夜', greeting: '平安夜快乐 · 愿你岁岁平安喜乐', color: '#3d8b5c' },
  '12_25': { id: 'xmas', name: '圣诞节', greeting: '圣诞快乐 · 冬日歌单温暖上线', color: '#c9413b' },
});

/** 返回当日节日信息；非节日返回 null */
export function getFestivalInfo(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return null;
  const solar = SOLAR_FESTIVALS[`${d.getMonth() + 1}_${d.getDate()}`];
  const lunar = lunarParts(d);
  // 除夕优先：明日为正月初一
  if (lunar) {
    const tomorrow = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 12, 0, 0);
    const tmLunar = lunarParts(tomorrow);
    if (tmLunar && tmLunar.month === '正月' && tmLunar.day === 1 && !tmLunar.isLeap) {
      return { id: 'chuxi', name: '除夕', lunar: true, greeting: '除夕团圆 · 一年喜乐都融进今晚的歌里', color: '#d9382e' };
    }
  }
  if (solar) return { ...solar, lunar: false };
  if (lunar && !lunar.isLeap) {
    const hit = LUNAR_FESTIVALS[`${lunar.month}_${lunar.day}`];
    if (hit) return { ...hit, lunar: true };
  }
  return null;
}
