/**
 * 启动后的每日更新提醒：
 *  - 每天最多联网检查一次，成功后记录本地日期；
 *  - 发现新版本时每天最多 toast 提醒一次（点击「去更新」直达设置-关于）；
 *  - 检查失败不记录日期，下次启动可重试；未完成新手引导时延后。
 */
import { localDayKey, planUpdateReminder } from '../../../shared/daily-once.js';

export function createDailyUpdateReminder(ctx) {
  const { api, getSettings, persist, toast, onInfo, openSettings } = ctx || {};
  let running = false;
  let timer = 0;

  function schedule(delayMs = 4500) {
    if (timer) return timer;
    const run = (delay) => {
      timer = setTimeout(() => {
        timer = 0;
        const settings = (typeof getSettings === 'function' ? getSettings() : null) || {};
        if (!settings.onbV2Done) { run(15000); return; }
        check().catch(() => {});
      }, Math.max(0, Number(delay) || 0));
    };
    run(delayMs);
    return timer;
  }

  async function check(now = new Date()) {
    if (running) return { action: 'busy' };
    if (!api || !api.update || typeof api.update.check !== 'function') return { action: 'none' };
    const settings = (typeof getSettings === 'function' ? getSettings() : null) || {};
    if (!settings.onbV2Done) return { action: 'deferred' };
    const today = localDayKey(now);
    if (!today || settings.updateReminderCheckedDate === today) return { action: 'skip' };
    running = true;
    try {
      const r = await api.update.check();
      if (!r || !r.ok) return { action: 'error' };
      const info = r.update || {};
      if (typeof onInfo === 'function') {
        try { onInfo(info); } catch { /* ignore */ }
      }
      const plan = planUpdateReminder(info, (typeof getSettings === 'function' ? getSettings() : null) || settings, now);
      if (plan.action === 'markChecked') {
        const patch = { updateReminderCheckedDate: plan.today };
        const cur = (typeof getSettings === 'function' ? getSettings() : null) || settings;
        Object.assign(cur, patch);
        try { await Promise.resolve(persist ? persist(patch) : null); } catch { /* ignore */ }
        return { action: 'markChecked', version: plan.version };
      }
      if (plan.action === 'show') {
        const patch = { updateReminderCheckedDate: plan.today, updateReminderShownDate: plan.today };
        const cur = (typeof getSettings === 'function' ? getSettings() : null) || settings;
        Object.assign(cur, patch);
        try { await Promise.resolve(persist ? persist(patch) : null); } catch { /* ignore */ }
        if (typeof toast === 'function') {
          toast(`发现新版本 v${plan.version}`, 'info', {
            text: '去更新',
            fn: () => { try { if (typeof openSettings === 'function') openSettings(); } catch { /* ignore */ } },
          }, 6500);
        }
        return { action: 'show', version: plan.version };
      }
      return { action: plan.action };
    } finally {
      running = false;
    }
  }

  return { schedule, check };
}
