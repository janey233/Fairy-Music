# 第三方开源组件声明（Third-Party Notices）

Fairy Music 本体以 [MIT License](LICENSE) 开源。项目包含或引用了以下第三方开源组件，相关权利归各自作者所有，使用时须遵守其对应许可证：

| 组件 | 用途 | 许可证 | 仓库内许可文本或位置 |
| --- | --- | --- | --- |
| Electron / Chromium | Windows 桌面运行时 | MIT / BSD | 安装包内 `licenses/` |
| NAudio | Windows WASAPI 音频采集与独占输出 | MIT | NuGet 包许可 |
| kuromoji | 日文歌词分词与读音注释（worker_threads） | Apache-2.0 | `node_modules/kuromoji` |
| pinyin-pro | 中文拼音 / 罗马音辅助 | MIT | `node_modules/pinyin-pro` |
| music-metadata | 本地音乐元数据解析 | MIT | `node_modules/music-metadata` |
| esbuild | 构建期 JS / CSS 打包（开发依赖） | MIT | `node_modules/esbuild` |
| QR Code Generator (`renderer/js/vendor/qrcode.js`) | 扫码登录二维码生成 | MIT（Copyright (c) 2009 Kazuhiko Arase） | 文件头注释 |
| PeerJS (`renderer/js/vendor/peerjs.min.js`) | WebRTC 信令与一起听传输 | MIT | 文件头注释 |
| NVorbis / ALACNet | Windows 无损音频解码 | MIT | `tools/audio-host/nuget/nvorbis/LICENSE`、`tools/audio-host/nuget/alacnet/LICENSE` |
| Monkey's Audio SDK (mac) | APE 解码 | BSD-3-Clause | `tools/audio-host/native/mac-LICENSE.txt`、`android/app/src/main/cpp/third_party/mac/License.txt` |
| libwavpack | WavPack 解码 | BSD-3-Clause | `tools/audio-host/native/wavpack-LICENSE.txt`、`android/app/src/main/cpp/third_party/wavpack/COPYING` |
| Apple ALACDecoder | ALAC 解码 | Apache-2.0 | `android/app/src/main/cpp/third_party/alac/APPLE_LICENSE.txt` |
| Inno Setup | Windows 安装包脚本编译 | Inno Setup License（免费开源工具） | 外部构建工具 |
| ecomfe/echarts-liquidfill | 封面水瓶水波 wavelength/phase/amplitude 参数化建模思路参考（自研 Hermite 拟合实现，未复制源码） | BSD-3-Clause（Copyright (c) 2020, Baidu Inc.） | 本文末附许可全文 |
| fibril-motion (`pradeepxkapoor/fibril-motion`) | 封面水瓶播放活跃/暂停沉降材质状态过渡思路参考（未引入其画布引擎） | MIT（Copyright (c) 2026 Fibril contributors） | 本文末附许可全文 |

说明：
- `android/app/src/main/cpp/third_party/` 与 `renderer/js/vendor/` 下的第三方代码按各自许可证分发，已在 `.gitattributes` 中标记 `linguist-vendored`。
- `renderer/dist-web/` 与 `android/app/src/main/assets/www/` 为构建产物，已在 `.gitattributes` 中标记 `linguist-generated`。
- 音乐平台的音源与封面版权归对应平台与版权方所有，本开源许可证仅适用于 Fairy Music 自身代码。

---

## BSD 3-Clause License（ecomfe/echarts-liquidfill）

Copyright (c) 2020, Baidu Inc. All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.
3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

## MIT License（pradeepxkapoor/fibril-motion）

Copyright (c) 2026 Fibril contributors

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
