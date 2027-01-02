/**
 * 「每日一次」功能纯逻辑：
 *  - localDayKey：统一使用本地自然日 YYYY-MM-DD，避免 UTC 跨天错位；
 *  - planUpdateReminder：启动时更新检查的每日提醒判定（只检查/提醒一次，失败不落盘以便下次重试）；
 *  - selectDailyCandidate：心动歌手每日固定轮换选择（同一天固定，跨天优先避开昨天那位）。
 */

export function localDayKey(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  if (!d || Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function planUpdateReminder(info, settings, now = new Date()) {
  const today = localDayKey(now);
  const s = settings && typeof settings === 'object' ? settings : {};
  const st = info && info.state && typeof info.state === 'object' ? info.state : {};
  const latestRaw = (st.latest && st.latest.version) || (info && info.remote && info.remote.version) || '';
  const version = String(latestRaw || '').trim();
  const hasUpdate = !!(st.hasUpdate && version);
  if (!today) return { action: 'none', today: '', version, hasUpdate };
  if (s.updateReminderCheckedDate === today) return { action: 'skip', today, version, hasUpdate };
  if (!st.status || st.status === 'checking') return { action: 'none', today, version, hasUpdate };
  if (st.status === 'error') return { action: 'none', today, version, hasUpdate };
  if (st.status === 'available') {
    if (!hasUpdate) return { action: 'markChecked', today, version, hasUpdate: false };
    if (s.updateReminderShownDate === today) return { action: 'markChecked', today, version, hasUpdate: true };
    return { action: 'show', today, version, hasUpdate: true };
  }
  if (st.status === 'latest' || st.status === 'nofeed') return { action: 'markChecked', today, version, hasUpdate: false };
  return { action: 'none', today, version, hasUpdate };
}

export function hashDayKey(text) {
  let h = 2166136261;
  const str = String(text || '');
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * 每日心动歌手选择：
 *  - 传入候选列表需已按排名（喜欢优先 + 权重）排好；
 *  - 有喜欢歌手时只在喜欢列表里轮换，否则在权重最高的前 poolSize 位里按日加权轮换；
 *  - 跨天如提供了 avoidKey 且候选多于一位，优先避开避免连续两天相同。
 */
export function selectDailyCandidate(candidates, dayKey, { salt = '', poolSize = 5, avoidKey = '' } = {}) {
  const list = Array.isArray(candidates) ? candidates.filter((c) => c && (c.key || c.name)) : [];
  if (!list.length) return null;
  const liked = list.filter((c) => c.liked);
  let pool = liked.length ? liked : list.slice(0, Math.max(1, poolSize));
  const avoid = String(avoidKey || '').trim().toLowerCase();
  if (avoid && pool.length > 1) {
    const without = pool.filter((c) => String(c.key || c.name || '').trim().toLowerCase() !== avoid);
    if (without.length) pool = without;
  }
  const weightOf = (c) => Math.max(1, Number(c.score) || 1);
  const total = pool.reduce((sum, c) => sum + weightOf(c), 0);
  let slot = hashDayKey(`${dayKey || ''}|${salt}`) % total;
  for (const c of pool) {
    slot -= weightOf(c);
    if (slot < 0) return c;
  }
  return pool[0];
}
