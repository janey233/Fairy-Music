/**
 * 搜索聚合与结果去重纯逻辑（桌面与安卓共用模块）
 */

/**
 * 将数组中 uid 唯一且非空的歌曲追加到 target（维护传入的 seen 集合）
 * 循环体逐字等价桌面 app.js 中的去重循环，供去重列表与多选合并列表共用。
 */
export function pushUniqueSongsByUid(target, seen, arr) {
  for (const s of arr || []) {
    if (s && s.uid && !seen.has(s.uid)) { seen.add(s.uid); target.push(s); }
  }
  return target;
}

/** 按 uid 去重并保留首次出现顺序（桌面 msSourceSongs 原 uniq 逻辑） */
export function dedupeSongsByUid(list) {
  return pushUniqueSongsByUid([], new Set(), list);
}

/** 安卓 dedupeTracks 的纯过滤核心（保留原函数中 filter 的谓词语义；registry 登记由调用方 wrapper 完成） */
export function filterUniqueTracksByUid(list) {
  const seen = new Set();
  return (list || []).filter((t) => t && t.uid && !seen.has(t.uid) && seen.add(t.uid));
}

/** 桌面分页加载更多时的增量去重（逐字等价 loadMoreResults 中 have + fresh 计算，忽略已有 uid） */
export function filterFreshSearchItems(list, currentResults) {
  const have = new Set((currentResults || []).map((s) => s.uid));
  return list.filter((s) => !have.has(s.uid));
}

/** 跨平台聚合单平台结果结算项构造（桌面 runSearch 中 settle 参数构造纯逻辑） */
export function buildAggregateSettleEntry(r) {
  if (r && r.ok) return { ok: true, list: r.list || [] };
  return { ok: false, list: [], error: (r && r.error && r.error.message) || '该平台暂时无法连接' };
}

/** 搜索请求失败原因消息归一（桌面原 r.error.message 提取表达式） */
export function searchResponseErrorMessage(r, fallback) {
  return (r && r.error && r.error.message) || fallback;
}

/** 捕获异常的兜底消息（桌面原 err.message || fallback 表达式） */
export function errorMessageOr(err, fallback) {
  return (err && err.message) || fallback;
}

/** 按当前页返回条数判断是否可能还有下一页（桌面原 result.length >= PAGE_SIZE[scope]） */
export function searchHasMoreByCount(listLength, pageSize) {
  return listLength >= pageSize;
}

/** 安卓原 searchTypeSupported：当前平台是否支持指定搜索分类 */
export function isMobileSearchTypeSupported(platformId, type) {
  if (type === 'song' || type === 'artist') return true;
  if (type === 'album') return platformId === 'netease';
  if (type === 'playlist') return platformId === 'netease' || platformId === 'kugou';
  return false;
}

/** 安卓原 searchTypeTip：不支持该搜索分类时的提示文案 */
export function mobileSearchTypeUnsupportedTip(platformId, type) {
  if (type === 'album') return '专辑搜索目前仅支持网易云';
  if (type === 'playlist' && platformId === 'qq') return 'QQ 音乐暂不支持公开歌单搜索，可切换网易云或酷狗';
  return '当前平台暂不支持该分类';
}
