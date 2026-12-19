'use strict';

const netease = require('./netease');
const qq = require('./qq');
const kugou = require('./kugou');
const bilibili = require('./bilibili');

const providers = { netease, qq, kugou, bilibili };

const platformList = Object.values(providers).map((p) => p.meta);

module.exports = { providers, platformList };