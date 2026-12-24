/**
 * 通用右键 / 弹出菜单纯逻辑（从桌面 app.js openMenu 逐字等价抽取）
 * 纯函数部分（坐标收敛、菜单项 class/HTML 字符串拼装）不触碰 DOM，可独立单元测试。
 */

/**
 * 计算弹出菜单位置（靠近底部且上方放得下时向上展开，否则夹在视口内）
 * @returns {{ left: number, top: number, up: boolean }}
 */
export function computeMenuPlacement(x, y, mw, mh, viewportWidth, viewportHeight, margin = 8) {
  const left = Math.max(margin, Math.min(x, viewportWidth - mw - margin));
  // v5.21：靠近窗口底部时自动向上展开，不再被视口裁掉
  let top;
  let up = false;
  if (y + mh + margin > viewportHeight && y - mh >= margin) {
    top = y - mh;
    up = true;
  } else {
    top = Math.max(margin, Math.min(y, viewportHeight - mh - margin));
  }
  return { left, top, up };
}

/** 菜单项 className（原 openMenu L1349 表达式） */
export function menuItemClassName(it) {
  return 'menu-item' + (it.danger ? ' danger' : '') + (it.checked ? ' checked' : '');
}

/** 菜单项图标名（原 openMenu L1350 表达式） */
export function menuItemIconName(it) {
  return it.checked ? 'check' : it.icon || 'info';
}

/** 菜单项内部 HTML（原 openMenu L1351 模板字符串逐字等价，iconHtml 与 esc 由调用方注入） */
export function menuItemInnerHtml(it, iconHtml, esc) {
  return `${iconHtml(menuItemIconName(it))}<span class="menu-label">${esc(it.label)}</span>${it.meta ? `<span class="menu-meta">${esc(it.meta)}</span>` : ''}`;
}
