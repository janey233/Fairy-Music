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

说明：
- `android/app/src/main/cpp/third_party/` 与 `renderer/js/vendor/` 下的第三方代码按各自许可证分发，已在 `.gitattributes` 中标记 `linguist-vendored`。
- `renderer/dist-web/` 与 `android/app/src/main/assets/www/` 为构建产物，已在 `.gitattributes` 中标记 `linguist-generated`。
- 音乐平台的音源与封面版权归对应平台与版权方所有，本开源许可证仅适用于 Fairy Music 自身代码。
