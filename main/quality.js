'use strict';

/**
 * 分平台音质档位（v5）
 * 不再用一套统一档位硬套四个平台：每个平台列出它自己能切换的档位（低 → 高），
 * 播放时由平台的 resolveUrl 识别「这首曲目」可切换的最高档位：
 *   - 设置为 'auto' 时自动选最高可用档位；
 *   - 设置为具体档位时按档位向下回退，并如实标注实际拿到的档位。
 */
const PLATFORMS = {
  netease: [
    { id: 'standard', name: '标准', sub: '128kbps MP3 / AAC', badge: '', kind: 'mp3' },
    { id: 'higher', name: '较高', sub: '192kbps MP3', badge: '', kind: 'mp3' },
    { id: 'exhigh', name: '极高', sub: '320kbps MP3', badge: '', kind: 'mp3' },
    { id: 'lossless', name: '无损', sub: 'FLAC 16bit / 44.1kHz', badge: 'VIP', kind: 'lossless' },
    { id: 'hires', name: 'Hi-Res', sub: '24bit / 48–96kHz', badge: 'VIP', kind: 'hires' },
    { id: 'jyeffect', name: '高清臻音', sub: '24bit / 96kHz · 臻音增强', badge: 'VIP', kind: 'hires' },
    { id: 'sky', name: '沉浸声', sub: '沉浸环绕声', badge: 'SVIP', kind: 'master' },
    { id: 'jymaster', name: '超清母带', sub: '24bit / 192kHz', badge: 'SVIP', kind: 'master' },
  ],
  qq: [
    { id: 'standard', name: '标准', sub: 'M4A 128kbps AAC', badge: '', kind: 'mp3' },
    { id: 'higher', name: '较高', sub: 'OGG 192kbps', badge: '', kind: 'mp3' },
    { id: 'high', name: '极高', sub: 'MP3 320kbps', badge: '', kind: 'mp3' },
    { id: 'lossless', name: '无损', sub: 'FLAC 16bit / 44.1kHz', badge: 'VIP', kind: 'lossless' },
    { id: 'hires', name: 'Hi-Res', sub: '24bit / 48–96kHz FLAC', badge: 'SVIP', kind: 'hires' },
  ],
  kugou: [
    { id: 'standard', name: '标准', sub: '128kbps MP3', badge: '', kind: 'mp3' },
    { id: 'high', name: '高品', sub: '320kbps MP3', badge: '', kind: 'mp3' },
    { id: 'lossless', name: '无损', sub: 'FLAC 16bit / 44.1kHz', badge: 'VIP', kind: 'lossless' },
  ],
  bilibili: [
    { id: 'b64', name: '流畅', sub: '64kbps AAC', badge: '', kind: 'mp3' },
    { id: 'b132', name: '标准', sub: '132kbps AAC', badge: '', kind: 'mp3' },
    { id: 'b192', name: '高品', sub: '192kbps AAC', badge: '', kind: 'mp3' },
    { id: 'dolby', name: '杜比全景声', sub: 'E-AC-3 多声道', badge: '大会员', kind: 'hires' },
    { id: 'hires', name: 'Hi-Res 无损', sub: 'FLAC 24bit', badge: '大会员', kind: 'master' },
  ],
  /* v5.40：汽水音乐（Luna PC）网页/公开接口最高 256kbps AAC，无损档位仅客户端会员音源可能提供 */
  qishui: [
    { id: 'standard', name: '标准', sub: 'AAC 64kbps', badge: '', kind: 'mp3' },
    { id: 'higher', name: '较高', sub: 'AAC 128kbps', badge: '', kind: 'mp3' },
    { id: 'exhigh', name: '极高', sub: 'AAC 256kbps', badge: '', kind: 'mp3' },
    { id: 'lossless', name: '无损', sub: 'FLAC 16bit / 44.1kHz', badge: 'VIP', kind: 'lossless' },
    { id: 'hires', name: 'Hi-Res', sub: '24bit 高解析', badge: 'SVIP', kind: 'master' },
  ],
  /* v5.40：YouTube Music（只有有损 AAC/Opus，取决于当前可用格式） */
  youtube: [
    { id: 'standard', name: '标准', sub: 'AAC / Opus 128kbps', badge: '', kind: 'mp3' },
    { id: 'higher', name: '较高', sub: 'AAC / Opus 256kbps', badge: '', kind: 'mp3' },
  ],
  /* v5.40：Spotify Web API 仅能拿到 30 秒试听（128kbps MP3），完整播放受 DRM 限制 */
  spotify: [{ id: 'preview', name: '试听', sub: '30 秒 MP3 预览', badge: '', kind: 'mp3' }],
  /* v5.40：Apple Music 通过公开 iTunes 搜索拿到 30 秒试听 */
  apple: [{ id: 'preview', name: '试听', sub: '30 秒 AAC 预览', badge: '', kind: 'mp3' }],
};

const PLATFORM_IDS = Object.keys(PLATFORMS);

function tiersFor(platform) {
  return PLATFORMS[platform] || PLATFORMS.netease;
}

function findTier(platform, id) {
  return tiersFor(platform).find((t) => t.id === id) || null;
}

function isTier(platform, q) {
  return !!findTier(platform, q);
}

function rankOf(platform, id) {
  return tiersFor(platform).findIndex((t) => t.id === id);
}

function highestTier(platform) {
  const list = tiersFor(platform);
  return list[list.length - 1].id;
}

/**
 * 候选档位（高 → 低）
 * @param {string} platform
 * @param {string} q 请求档位；'auto' / 空 / 非法值 → 该平台全部档位（从最高开始）
 */
function ladder(platform, q) {
  const list = tiersFor(platform);
  const auto = !q || q === 'auto' || !isTier(platform, q);
  const idx = auto ? list.length - 1 : rankOf(platform, q);
  return list.slice(0, idx + 1).reverse().map((t) => t.id);
}

/** 把按从高到低排列的「可用档位」裁剪为最终要尝试的档位（auto → 最高可用；指定 → 不高于指定） */
function effectiveTier(platform, requested, available) {
  const list = tiersFor(platform);
  const avail = new Set((available || []).filter((t) => isTier(platform, t)));
  const req = requested && requested !== 'auto' && isTier(platform, requested) ? requested : null;
  const maxRank = req ? rankOf(platform, req) : list.length - 1;
  let best = null;
  for (let i = maxRank; i >= 0; i--) {
    if (avail.has(list[i].id)) {
      best = list[i].id;
      break;
    }
  }
  return best || list[0].id;
}

function tierInfo(platform, id) {
  return findTier(platform, id) || { id: String(id || ''), name: String(id || ''), sub: '', badge: '', kind: 'mp3' };
}

function tierName(platform, id) {
  return tierInfo(platform, id).name;
}

module.exports = { PLATFORMS, PLATFORM_IDS, tiersFor, findTier, isTier, rankOf, highestTier, ladder, effectiveTier, tierInfo, tierName };