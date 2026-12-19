'use strict';

const netease = require('./netease');
const qq = require('./qq');
const kugou = require('./kugou');
const bilibili = require('./bilibili');
/* v5.40：新增四个平台 —— 汽水音乐 / YouTube Music / Spotify（试听） / Apple Music（试听） */
const qishui = require('./qishui');
const youtube = require('./youtube');
const spotify = require('./spotify');
const apple = require('./apple');

const providers = { netease, qq, kugou, bilibili, qishui, youtube, spotify, apple };

const platformList = Object.values(providers).map((p) => p.meta);

module.exports = { providers, platformList };