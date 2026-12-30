# Fairy Music

[![Release](https://img.shields.io/github/v/release/janey233/Fairy-Music?label=release)](https://github.com/janey233/Fairy-Music/releases/latest)
[![License](https://img.shields.io/github/license/janey233/Fairy-Music)](LICENSE)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Android-blue)

Fairy Music 是一款以「玻璃风格」为视觉核心的跨平台聚合音乐播放器：Windows 桌面端基于 Electron，Android 手机端基于原生 Java + WebView。把网易云音乐、QQ 音乐、酷狗音乐、哔哩哔哩、汽水音乐等平台的音乐、歌单与搜索结果聚合到一个播放器中，同时支持本地音乐与母带原生解码、沉浸歌词、频谱、一起听、听歌统计、设备监听与耳机调音、跨端音乐库同步和插件扩展。

**一句话定位：** 把多平台聚合搜索、本地母带原生解码、WASAPI 独占 / DoP / DSD 直通、OPRA 万级耳机调音库与 4 套视觉主题，装进一个可直接日常使用的开源播放器。

**下载：** [**Releases 最新版直达（Windows 安装包 + Android APK 同一页面发布）**](https://github.com/janey233/Fairy-Music/releases/latest)

当前版本：**桌面端 v6.9.95 · 安卓端 v2.18.95**。电脑端与安卓安装包合并发布在同一个 [GitHub Release](https://github.com/janey233/Fairy-Music/releases)，项目代码以 [MIT License](LICENSE) 开源（第三方组件声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)）。

> 仅供个人学习、技术研究与体验；音乐版权归各平台与版权方所有，账号凭证只保存在本机。

![Fairy Music 首页](docs/screenshots/v652-home.png)

## 与同类开源播放器的差异

| 对比点 | Fairy Music | 同类开源播放器常见情况 |
| --- | --- | --- |
| 在线音乐来源 | 聚合网易云、QQ、酷狗、哔哩哔哩、汽水等平台搜索 / 歌单，带失败自动换源 | 多依赖单一平台或仅本地曲库 |
| Windows 音频输出 | 原生 WASAPI 独占、DoP / 原生 DSD 直通、多声道与共享输出可按需切换 | 常以系统共享输出或较简单的独占封装为主 |
| 本地母带解码 | 原生引擎 + 独立解码库直接播放 DSF / DFF / APE / WavPack / ALAC / AIFF，不依赖 FFmpeg 转码 | 多数依赖 FFmpeg 转码或仅支持常见格式 |
| 耳机调音 | 内置 Peace 参数均衡与 OPRA 开源方案库，可按型号 / 品牌检索万级调音方案 | 多为固定预设均衡器或少量的自定义 EQ |
| 外观主题 | 4 套按需加载的正式主题（液态玻璃、扁平风、墨黑声场 Hi-Fi、奶油纸感）+ 自定义主题色 | 通常 1～2 套浅色 / 深色界面 |
| 跨端能力 | 桌面端 + 安卓端同源发布，支持网盘同步文件夹、跨设备备份导入与一起听 P2P 房间 | 跨端同步与一起听较少同时提供 |

## 最近更新（v6.9.95）

- 一起听采用公共信令与 PeerJS 双通道快速竞速并补发握手帧，提升首次连接成功率与稳定性，同时修复浅色主题局部过曝和底部绑定面板闪烁。
- 舞台与角落沉浸歌词支持多段滚动并由模糊到清晰渐显，收起歌词播控闲置后化为细长线、移入缓慢浮现，播放键适配各主题与封面配色。
- 倍速与定时改为控件上方的灰化背景浮层，倍速 0.5x–3x、定时 5–240 分钟，并支持播完此歌或歌单后暂停。
- 主界面底色随封面呈现淡水彩晕染，播放栏顶部加入可拖拽的圆弧进度条并新增更多按钮（定时、倍速、评论、歌曲信息）。
- 优化最小化恢复时的界面闪烁并保持单实例运行。

### 上一版本：v6.9.94

### 上一版本：v6.9.93

- 一起听长稳不掉线：控制通道断开原地恢复、PeerJS 实例不再被误销毁、系统防休眠电源锁、房主 60 秒心跳宽限与持续低频守护重连。
- 一起听随时「下一首」插队：不受共享队列编辑权限限制，断线期间排队歌曲在重连后自动补发；房主不再因重连重复暂停或重复提示加入。
- 房间码防闪：入场动画只在首次打开弹窗时播放，同房间码卡片节点原位保留，展开二维码不被刷新冲掉。
- 歌词页新增歌曲倍速（0.75x～2x 不变调）与定时暂停（15～60 分钟）控件，与评论、一起听同处「更多」菜单互动区。
- 播放条视觉修复：水瓶水波不再遮挡唱针、围绕式环形进度正常显示、收起栏闲置平滑淡化并匹配液态玻璃材质。
- B站歌词可开关、语种自适应、不卡顿：设置新增 B站歌词总开关；日/英歌优先原声字幕配中文译文；修复预缓冲 TTL 误掐在播流与断流自动续传。
- 封面取色升级：24 桶圆周均值色相消除桶中心偏差与红绿局限，封面色同步驱动四向环境光与玻璃极光。

### 上一版本：v6.9.92

- 修复一起听掉线重连状态机在 tgGuestDrop 中提前引用 const T 抛 ReferenceError 导致永不重试的问题。

- 修复一起听掉线重连状态机在 `tgGuestDrop` 中提前引用 `const T` 抛 `ReferenceError` 导致永不重试的问题。
- 将安卓打包内残留的 v5.91 旧版 `tg-signal.js` 统一到桌面新版连接池信令，杜绝旧版 PeerJS Hub 洪泛与多端 Broker 重复连接。
- 在线邀请链路补齐 `roomKey` 加密密钥传递，好友点“邀请”加入直接进入加密频道。
- 公共 MQTT 受阻约 9 秒或无应答 15 秒自动切换 PeerJS，PeerJS 单次预算放宽至 20 秒；ntfy 不可达自动熔断并去掉历史回放。
- 对照 GitHub 开源实现 NeriPlayer-LTW 的房间密钥/成员重连边界核对协议，新增多环境（断 MQTT、断 PeerJS、纯 TURN 中继、强制掉线）模拟回归测试。

### 上一版本：v6.9.91

- 底层模块化解构：桌面主入口拆出歌曲信息与分享（`src/desktop/modules/song-info-share.js`）、听歌统计（`listen-stats.js`）与拟物调音台（`fx-deck-panel.js`）三个独立 ESM 模块，主入口减少约一千行耦合代码。
- 一起听传输内核下沉：新增双端共用纯逻辑内核 `shared/together-transport.js`，统一 ICE/STUN/TURN 展开、低延迟 Opus SDP、远端候选去重队列与重连退避计算，消除双端逻辑漂移。
- 内存与状态健壮性：为安卓候选去重表与早到队列补齐 500/160 上限保护；清理主进程重复二次初始化块，避免启动早期把 GPU 回退/超级性能标记误写回默认值。
- 工程治理与测试：网页登录配置独立为 `main/web-login-config.js`，`main.js` 收敛至 555 行；新增 10 项单元测试与双实例/中继实机回归验证。

## 界面预览

| 玻璃主题 · 首页 | 扁平风 Poweramp · 首页 |
| --- | --- |
| ![玻璃首页](docs/screenshots/v652-home.png) | ![扁平首页](docs/screenshots/flat-home.jpg) |

| 玻璃主题 · 沉浸歌词 | 墨黑声场 · Hi-Fi |
| --- | --- |
| ![沉浸歌词](docs/screenshots/v652-lyrics.png) | ![墨黑声场](docs/screenshots/v660-hifi.png) |

| 奶油纸感 · 杂志编辑风 | 一起听 · 共享播放队列 |
| --- | --- |
| ![奶油纸感](docs/screenshots/v660-paper.png) | ![共享播放队列](docs/screenshots/v62-together-queue.jpg) |

## 主要功能

### 音乐与曲库

- **多平台聚合**：网易云音乐、QQ 音乐、酷狗音乐、哔哩哔哩、汽水音乐等；支持歌曲、歌手、专辑、歌单搜索与联想，歌手热门与最新排序，平台评论与登录态同步。
- **快速搜索**：全局搜索按平台并行请求、流式渲染，先到先显示；主进程带结果缓存、失败短缓存与同关键词去重。
- **平台与「我的歌」**：平台账号歌单以封面感知去重并横向堆叠展示；「我的歌」内置软件收藏歌单并支持新建、重命名、删除自建歌单，多列卡片布局，支持列表 / 网格视图、筛选是否显示平台音乐歌单、多选加入 / 移出与一键播放。
- **本地音乐与母带原生解码**：扫描 FLAC / ALAC / APE / WV / AIFF / DSF / DFF 等格式，自动匹配封面与歌词并回填元数据；本地播放由原生音频引擎直接解码（平台原生解码优先，DSD / APE / WavPack / ALAC 由独立轻量解码库兜底），母带格式无需转码即可播放，并支持 WASAPI 独占、DoP / 原生 DSD 直通与整数抽取 PCM 回落。
- **下载管理**：按平台音质与格式下载，区分「已完成 / 正在下载」并用滑块切换。
- **跨端音乐库与备份**：收藏、自建歌单、最近播放与历史支持通过网盘同步文件夹跨电脑合并，也可导出 / 导入 JSON 备份。
- **听歌统计**：按实际播放推进时间累计，展示累计时长、播放次数、完播率、听歌天数与连续天数、趋势、平台偏好、24 小时时段、常听歌曲与歌手。

### 播放与音质

- **统一播放内核**：播放会话、播放队列与界面状态统一管理，起播耗时与错误可追踪，异常时自动恢复并记录状态；随机播放的上一首按真实历史回溯。
- **响度均衡与无缝切歌**：可选智能响度均衡按 ReplayGain / 实时采样统一响度；支持 2～12 秒双 Deck 等功率 Crossfade，以及优先于 Crossfade 的无缝专辑模式（Gapless）。
- **播放页**：封面取色背景、单行 / 多段歌词、逐行入场与当前行柔光呼吸、翻译、拼音与日文罗马音；支持多种封面形态（方形 / 圆形 / 黑胶唱片 / 全屏封面 / 动态 MV）与歌词页控件收纳。
- **音质与输出**：按平台切换音质；独占直通（WASAPI / ASIO / USB 声卡）与共享输出，支持 4.0 / 5.1 / 7.1 多声道与上混；输出设备以紧凑胶囊显示在主界面与歌词页。
- **设备监听与 Peace / OPRA 调音**：自动识别当前播放设备；支持 Peace 参数均衡方案，并接入 OPRA 开源耳机方案库，可按耳机型号或中文品牌搜索 12000 多个调音方案后一键应用。
- **音效系统**：拟物调音台包含 8 个金属旋钮、十段均衡器、曲风预设、独立前级与防削波限幅。
- **歌词频谱**：读取真实音频分析器，支持「底部沉浸 / 封面内 / 播放条」三种形态，可调透明度与高度并跟随主题。
- **动态 MV 封面与看 MV**：封面内静音循环匹配到的 MV，也可通过「看 MV · 哔哩哔哩」插件聚合四平台 MV / 现场结果播放。

### 一起听

- **跨网络房间**：6 位房间码连接，PeerJS P2P 直连优先，MQTT 备用信令与 TURN 兜底；实时显示线路质量、延迟与当前连接方式。
- **共享播放队列**：房主与房客都能把任意歌曲加入共享队列，并可互相拖动调整播放顺序；支持听众点歌投票与房间点歌榜。
- **房间聊天**：房间内实时文字聊天，加入时自动同步最近记录。
- **双端房主**：电脑端与安卓端都可以创建房间并共享音频，安卓端通过系统 `AudioPlaybackCapture` 采集正在播放的声音；也支持房客播放自己的音乐（由房主开关控制）。

### 个性与扩展

- **主题外观**：深色 / 浅色双模式、玻璃风格主题、多套主题色与自定义主副色；扁平风主题内置多套皮肤并兼容导入皮肤文件。
- **全局字体**：读取本机字体并支持搜索，界面、弹窗、歌词页同步生效；桌面歌词可单独指定字体。
- **桌面集成**：任务栏悬停方形控制组件、托盘右键迷你播放器、桌面歌词、SMTC / 壁纸引擎联动、桌面悬浮小组件；任务栏系统缩略图预览会被拦截并由迷你控制组件替代。
- **启动与资源调度**：启动耗时采样、慢启动自动降级、页面空闲预热与下一首流预缓冲；按 CPU 与内存采样自动调节并发与线程预算，支持关闭动画与硬件加速的超级性能模式。
- **插件**：内置时钟、封面光晕、歌词呼吸、黑胶唱片、看 MV 等轻量插件，默认全部关闭；插件按权限白名单运行并自动追踪清理资源，支持自制插件上传与兼容模式。
- **诊断反馈**：设置 → 关于 → 导出诊断包可生成脱敏 zip（最近日志、版本、系统与音频输出模式），方便在 Issue 中反馈问题。

### 安卓端

安卓端使用 WebView 界面与原生 Java 播放服务，不依赖 Gradle / AndroidX / ExoPlayer。包含玻璃风格与扁平风、主题色、桌面端同款拟物黑胶与金属唱臂、悬浮胶囊导航、首页推荐、我的歌、本地音乐扫描、歌词与放大的翻译字幕、底部频谱、后台通知与锁屏控制、系统均衡器、睡眠定时、下载管理、分平台音质设置、桌面小组件、网易云 / QQ 音乐 / 酷狗音乐账号绑定与网易云 App 扫码登录、评论、看 MV、听歌统计、横屏模式，以及手机端一起听房主与听众功能；v2.13.0 新增「正在使用设备」监听卡片。更多说明见 [android/README.md](android/README.md)。

## 下载与安装

- **Windows 10 / 11 x64**：从 [Releases](https://github.com/janey233/Fairy-Music/releases/latest) 下载 `Fairy-Music-Setup-<版本>-x64.exe`。无需管理员权限，安装器内可选择安装磁盘、自定义文件夹、桌面快捷方式与安装后立即启动；升级安装会保留歌单、主题、插件与本地资料。应用内「设置 → 关于 → 检查并更新」支持一键下载并静默覆盖安装。
- **Windows SmartScreen 提示**：开源版本没有购买商业代码签名证书，首次运行安装器时 Windows 可能弹出「Windows 已保护你的电脑」蓝色提示。请点击提示中的「更多信息」，再点击「仍要运行」即可继续安装；安装包来自本仓库 GitHub Releases，源码与构建脚本均公开可查。
- **Android 8.0+**：在同一 Release 中下载 `FairyMusic-Android-v2.18.94.apk`。
- **更新历史**：完整版本说明见 [Releases](https://github.com/janey233/Fairy-Music/releases) 与 [CHANGELOG.md](CHANGELOG.md)，构建产物对应的更新说明保存在 `release/notes/`。

## 本地开发

需要 Node.js 22 与 Windows（打包安装器需要 Inno Setup 6 与 .NET Framework 4.x）。

```powershell
npm ci
npm start                 # 开发运行
npm run build:web         # 构建桌面 / 安卓同源前端产物
npm run test:unit         # 运行单元测试
npm run shots:themes      # 隔离实例截取各主题首页 / 歌词页 / 设置页到 theme-shots/
npm run pack              # 仅打包 win32-x64 到 dist/
npm run installer         # 打包并生成独立安装器到 dist/installer/
```

安卓端构建：

```powershell
$env:JAVA_HOME = "<JDK17 目录>"
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"
pwsh -File .\android\build-apk.ps1 -VersionName 2.18.94 -VersionCode 41 -JdkBin "$env:JAVA_HOME\bin"
```

详见 [android/README.md](android/README.md)。

### 源码运行常见问题

- **Node 版本**：请使用 Node.js 22 LTS；`node -v` 低于 22 可能在安装依赖或构建时失败。
- **依赖安装超时**：`package-lock.json` 默认指向国内 npmmirror 源。若所在网络访问 npmmirror 较慢，可先执行 `npm config set registry https://registry.npmjs.org/`，或临时删除 `node_modules` 后重新 `npm ci`。
- **Electron 下载失败**：Electron 二进制默认从 GitHub 下载，国内网络可先设置镜像再安装：
  ```powershell
  $env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
  npm ci
  ```
- **运行前先构建前端**：仓库已提交构建产物，直接 `npm start` 也会自动执行 `prestart` 构建；若修改了 `src/`、`shared/` 或样式文件后页面没变化，请手动执行 `npm run build:web`。
- **Linux / 无桌面环境**：`npm start` 需要图形显示服务；无显示器的服务器请使用 `xvfb-run -a npm start`，并确认已安装 Electron 所需的 GTK / NSS / ALSA 等系统库。也可以用 `npm run test:unit` 和 `node tools/build-web.mjs --check` 在无界面环境验证源码。
- **一起听连不上**：确认双方时间同步、系统防火墙允许 Fairy Music 访问网络；弱网或对称 NAT 环境会自动使用 Cloudflare TURN 中继，若中继不可用请更换网络后重试。

## 目录结构

```
main/            Electron 主进程（窗口、托盘、IPC、平台账号、本地服务、更新器、同步、诊断日志与音频引擎）
renderer/        渲染层（index.html、样式、js/*、桌面歌词、托盘面板、系统引导）
shared/          桌面端与安卓端共享的纯逻辑模块（同曲评分、响度计算等）
plugins/         内置插件（plugin.json 声明 permissions）
android/         安卓手机端工程（WebView 界面 + 原生 Java 播放服务）
installer/       独立安装器界面源码与 Inno 静默负载脚本
tools/           打包、清单生成、发布脚本、音频宿主、任务栏辅助程序与主题截图脚本
release/         更新说明 notes/ 与 manifest.json
docs/            文档与截图
```

## 技术栈

- Electron 45 + 原生 HTML / CSS / JavaScript（无前端框架）
- 本地静态服务 + 预加载桥接
- 实时音频：Web Audio API + PeerJS（WebRTC） + MQTT 备用信令
- 读音注释：`pinyin-pro`、`kuromoji`
- 本地音乐：`music-metadata`
- 独立解码库：Monkey's Audio SDK（BSD-3-Clause）、libwavpack（BSD-3-Clause）、Apple ALACDecoder（Apache-2.0）、NVorbis（MIT），DSF / DFF 使用自研 DSD 解复用与 4 阶 CIC 整数抽取
- 独占音频宿主：`tools/audio-host`（NAudio / WASAPI 独占与共享、Media Foundation、DoP / 原生 DSD 输出规划）
- 安装器：C# WinForms 独立界面 + Inno Setup 6 静默负载
- 发布：GitHub Actions 与 GitHub Releases

## 开源许可

本仓库代码基于 [MIT License](LICENSE) 开源，欢迎学习与二次开发。第三方开源组件与许可文本见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

