/**
 * 本地曲库与歌单列表排序 / 过滤纯逻辑（桌面与安卓共用模块）
 */

/** 桌面原 localFolderMatch：文件路径是否位于所选文件夹下（大小写不敏感、分隔符归一） */
export function matchLocalFolder(file, folder) {
  const f = String(folder || '').toLowerCase().replace(/[\\/]+$/, '');
  const s = String(file || '').toLowerCase();
  if (!f) return false;
  return s === f || s.startsWith(f + '\\') || s.startsWith(f + '/');
}

/** 桌面原 localFolderName：取路径最后一段作为显示名 */
export function localFolderBasename(p) {
  const parts = String(p || '').split(/[\\/]+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : String(p || '');
}

/** 桌面原 localFilteredSongs 纯逻辑（传入 state.local 快照与目录匹配函数，不修改原数组） */
export function filterLocalSongs(localState, folderMatch) {
  const L = localState;
  let arr = Array.isArray(L.songs) ? L.songs.slice() : [];
  if (L.folder && L.folder !== 'all') arr = arr.filter((s) => folderMatch(s.filePath, L.folder));
  const kw = String(L.filter || '').trim().toLowerCase();
  if (kw) {
    arr = arr.filter((s) => `${s.title || ''} ${s.artist || ''} ${s.album || ''} ${s.fileName || ''}`.toLowerCase().includes(kw));
  }
  return arr;
}

/** 桌面原 localCountMissing 纯逻辑：缺封面或缺歌词的曲目数 */
export function countMissingLocalMeta(songs) {
  return (songs || []).filter((s) => s && (!s.coverFile || !s.hasLyric)).length;
}

/** 桌面原 historyFilteredSongs 后半段纯逻辑：按上限截取历史条目并映射出歌曲列表 */
export function mapHistorySongsInLimit(filteredEntries, historyLimit) {
  const lim = Math.max(60, Number(historyLimit) || 120);
  return filteredEntries.slice(0, lim).map((e) => e.song);
}

/** 安卓原 filterSortLocalTracks 函数体：关键字过滤 + 标题/歌手/时长排序 */
export function filterSortMobileTracks(list, query, sort) {
  const q = String(query || '').trim().toLowerCase();
  let out = (list || []).filter((t) => !q || [t.title, t.artist, t.album].some((v) => String(v || '').toLowerCase().includes(q)));
  if (sort === 'title') {
    out = out.slice().sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'zh-Hans-CN'));
  } else if (sort === 'artist') {
    out = out.slice().sort((a, b) => String(a.artist || '').localeCompare(String(b.artist || ''), 'zh-Hans-CN') || String(a.title || '').localeCompare(String(b.title || ''), 'zh-Hans-CN'));
  } else if (sort === 'duration') {
    out = out.slice().sort((a, b) => (Number(b.duration) || 0) - (Number(a.duration) || 0));
  }
  return out;
}
