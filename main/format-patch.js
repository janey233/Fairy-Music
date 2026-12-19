'use strict';

/**
 * v5.32：下载格式补丁（音质 × 格式 兼容矩阵）
 *
 * 每个平台、每个音质档位在播放/下载地址接口里实际能拿到的音频封装；
 * 第一个元素是该档位的默认（原生）格式，其余为同档位可选的备选封装。
 * 依据各平台真实返回：
 *   - 网易云：标准 / 较高 / 极高为 MP3；无损及以上为 FLAC（臻音 / 沉浸声视曲目可能为 MP3 或 FLAC）
 *   - QQ 音乐：standard 有 C400(m4a) / M500(mp3)，higher 有 O600(ogg) / M500(mp3)，high 为 M800(mp3)，
 *     lossless(F000) / hires(Q000) 为 FLAC
 *   - 酷狗：standard / high 为 MP3，lossless 为 FLAC
 *   - 哔哩哔哩：b64 / b132 / b192 / dolby 为 M4A（AAC / E-AC-3），hires 为 FLAC
 *
 * 下载弹窗里「音质 × 格式」不在对应列表中的组合会置灰，不能提交下载；
 * 主进程 resolveStream 也会再校验一次（isCompatible），不匹配直接拒绝。
 */
const FORMAT_LABEL = {
  mp3: 'MP3',
  flac: 'FLAC',
  m4a: 'M4A',
  ogg: 'OGG',
  ape: 'APE',
  wav: 'WAV',
  mp4: 'MP4',
  webm: 'WEBM',
};
const LOSSY = new Set(['mp3', 'm4a', 'ogg', 'webm', 'mp4']);
const LOSSLESS = new Set(['flac', 'ape', 'wav']);

const PATCH = {
  netease: {
    standard: ['mp3'],
    higher: ['mp3'],
    exhigh: ['mp3'],
    lossless: ['flac'],
    hires: ['flac'],
    jyeffect: ['flac', 'mp3'],
    sky: ['flac', 'mp3'],
    jymaster: ['flac'],
  },
  qq: {
    standard: ['m4a', 'mp3'],
    higher: ['ogg', 'mp3'],
    high: ['mp3'],
    lossless: ['flac'],
    hires: ['flac'],
  },
  kugou: {
    standard: ['mp3'],
    high: ['mp3'],
    lossless: ['flac'],
  },
  bilibili: {
    b64: ['m4a'],
    b132: ['m4a'],
    b192: ['m4a'],
    dolby: ['m4a'],
    hires: ['flac'],
  },
  /* v5.40：新增平台 */
  qishui: {
    standard: ['m4a'],
    higher: ['m4a'],
    exhigh: ['m4a'],
    lossless: ['flac'],
    hires: ['flac'],
  },
  youtube: {
    standard: ['m4a', 'webm'],
    higher: ['m4a', 'webm'],
  },
  spotify: {
    preview: ['mp3'],
  },
  apple: {
    preview: ['m4a'],
  },
};

/** 所有平台出现过的格式（下载弹窗按此固定顺序渲染格式选项，避免选项位置跳动） */
const ALL_FORMATS = ['flac', 'm4a', 'mp3', 'ogg', 'webm', 'ape', 'wav'];

function normExt(ext) {
  const e = String(ext || '').trim().toLowerCase();
  return e === 'mp4' ? 'm4a' : e;
}

function formatLabel(ext) {
  const e = String(ext || '').trim().toLowerCase();
  return FORMAT_LABEL[e] || e.toUpperCase();
}

function isLosslessFormat(ext) {
  return LOSSLESS.has(normExt(ext));
}

/** 某平台某档位可用的格式列表（第一个为默认格式） */
function formatsFor(platform, tier) {
  const row = (PATCH[platform] || {})[tier];
  if (!Array.isArray(row) || !row.length) return [];
  return row.slice();
}

/** 该平台出现过的所有格式（按 ALL_FORMATS 顺序） */
function formatsOfPlatform(platform) {
  const set = new Set();
  for (const arr of Object.values(PATCH[platform] || {})) for (const f of arr) set.add(f);
  return ALL_FORMATS.filter((f) => set.has(f));
}

/** 音质 × 格式 是否匹配 */
function isCompatible(platform, tier, format) {
  const arr = (PATCH[platform] || {})[tier];
  if (!Array.isArray(arr) || !arr.length) return true; // 未知档位不拦截
  const f = String(format || '').trim().toLowerCase();
  if (!f) return true;
  return arr.includes(f) || (f === 'mp4' && arr.includes('m4a'));
}

module.exports = {
  PATCH,
  ALL_FORMATS,
  FORMAT_LABEL,
  LOSSY,
  LOSSLESS,
  normExt,
  formatLabel,
  isLosslessFormat,
  formatsFor,
  formatsOfPlatform,
  isCompatible,
};