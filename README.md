# Fairy Music

一款以「玻璃风格」为视觉核心的跨平台聚合音乐播放器：Windows 桌面端（Electron）与 Android 手机端。把网易云音乐、QQ 音乐、酷狗音乐、哔哩哔哩、汽水音乐等平台的音乐、歌单与搜索结果聚合到一个播放器中，同时支持本地音乐、沉浸歌词、一起听、听歌统计与插件扩展。

> 仅供个人学习、技术研究与体验；音乐版权归各平台与版权方所有，账号凭证只保存在本机。

![首页](docs/screenshots/home.jpg)
![沉浸歌词与频谱](docs/screenshots/lyrics-spectrum.jpg)

## v5.74 更新

- **全新的系统引导**：9 步分栏式场景引导，覆盖首页与播放栏、平台与「我的歌」、三态心形收藏、沉浸歌词与频谱、动态 MV、本地与母带、悬浮组件与插件、一起听、主题与设置；支持鼠标点击、方向键与 Esc，可在「设置 → 关于 → 查看引导」随时重看。
- **独立界面的安装器**：不再是传统向导窗口，而是专门的深色玻璃安装界面——左侧品牌主视觉，右侧欢迎概览、自定义安装选项、实时进度与完成页；保留选盘（显示各盘剩余 / 总容量）、自定义目录与浏览、桌面快捷方式、安装后启动，并继续兼容一键更新的静默覆盖安装。
- **歌词页更纯净**：移除旧版两团漂移模糊光斑，背景只保留虚化封面与静态色调。
- **插件默认关闭**：所有内置插件首次启动默认关闭，统一在「设置 → 插件」按需开启。
- **设置页精简**：移除冗余介绍、分组说明与导航副标题，保留必要选项并用更短的文案说明；修复歌词频谱开关滑块开启后未正确显示的问题。

| 全新系统引导 · 玻璃风格 | 全新系统引导 · 扁平风 |
| --- | --- |
| ![系统引导](docs/screenshots/onboarding.png) | ![系统引导扁平风](docs/screenshots/onboarding-flat.png) |

| 独立安装器 · 欢迎 | 选择硬盘与安装目录 |
| --- | --- |
| ![安装器欢迎页](docs/screenshots/installer-welcome.png) | ![安装器选项页](docs/screenshots/installer-options.png) |

| 安装进度 | 安装完成 |
| --- | --- |
| ![安装器进度](docs/screenshots/installer-progress.png) | ![安装器完成页](docs/screenshots/installer-done.png) |

## 主要功能

### 音乐与歌单

- **多平台聚合**：网易云音乐、QQ 音乐、酷狗音乐、哔哩哔哩、汽水音乐、YouTube Music、Spotify 等；支持歌曲、歌手、专辑、歌单搜索与联想，歌手热门与最新排序，平台评论与登录态同步。
- **快速搜索**：全局搜索按平台并行请求、流式渲染，先到先显示；主进程带结果缓存、失败短缓存与同关键词去重。
- **平台与「我的歌」**：平台账号歌单以封面感知去重并横向堆叠展示；「我的歌」内置软件收藏歌单并支持新建、重命名、删除自建歌单，多列卡片布局，支持列表 / 网格视图、筛选是否显示平台音乐歌单、多选加入 / 移出与一键播放。
- **专辑搜索与排序**：歌词页专辑名、歌曲信息中的专辑行可直达专辑搜索；平台与「我的歌」的专辑支持关键词筛选与「歌曲最多 / 专辑名 A–Z / 专辑名 Z–A / 歌手 A–Z」排序。
- **本地音乐**：扫描 FLAC / APE / WV / AIFF / DSD 等格式，自动匹配封面与歌词，解析并回填完整元数据；文件名与标签会清理杂点、序号并纠正歌手顺序。
- **下载管理**：按平台音质与格式下载，区分「已完成 / 正在下载」并用滑块切换；无下载任务时不显示数量角标。
- **听歌统计**：按实际播放推进时间累计，展示累计时长、播放次数、完播率、听歌天数与连续天数、趋势、平台偏好、24 小时时段、常听歌曲与歌手。

### 播放与音质

- **播放页**：封面取色背景、单行 / 多段歌词、逐字过渡、翻译、拼音与日文罗马音；支持五种收起排版（经典 / 封面在左 / 中轴 / 角落沉浸 / 舞台）与五种封面形态（方形 / 圆形 / 黑胶唱片 / 全屏封面 / 动态 MV）。
- **动态 MV 封面**：播放时在封面内静音循环当前歌曲匹配到的 MV，暂停、离开播放页或最小化自动暂停；找不到时降级为动态封面。
- **拟物黑胶**：细密声槽、金属唱臂与唱针；播放时旋转落针、暂停时停在当前角度并抬臂归位。
- **音质与输出**：按平台切换音质；独占直通（WASAPI / ASIO / USB 声卡）与共享输出，支持 4.0 / 5.1 / 7.1 多声道与上混。
- **音效系统**：可拖动 / 滚轮 / 键盘调节的拟物调音台，包含 8 个金属旋钮、十段均衡器、曲风预设、独立前级与防削波限幅。
- **歌词频谱**：内置能力，无背景无边框铺满窗口底部的沉浸式声浪，读取真实音频分析器；支持「底部沉浸 / 封面内 / 播放条」三种形态，可调透明度与高度；在收起歌词界面中也会自动排在封面下方或窗口底部安全区，不遮歌词、无泛光方框，并跟随当前主题与自制配色。

### 个性与扩展

- **主题外观**：深色 / 浅色双模式、玻璃风格主题、多套官方主题色与自定义主副色，可保存主题与歌词配色色卡；扁平风主题内置四套皮肤，并兼容导入皮肤文件（APK / ZIP / JSON / XML），皮肤自带明暗基调时明暗控件自动置灰。
- **全局字体**：读取本机字体并支持搜索，界面、弹窗与歌词页同步生效；桌面歌词可单独指定字体。
- **一起听（纸杯电话）**：6 位房间码跨网络传输音频，支持房主 VIP 歌曲共享、双向播控与进度同步；列出历史好友并自动检测在线状态，可一键邀请。
- **桌面集成**：托盘迷你播放器、桌面歌词、SMTC / 壁纸引擎联动；桌面悬浮小组件支持「卡片 / 沉浸」两种形式、方形自适应排版、最小尺寸只显示歌名与时间、自由缩放、拖动摇摆与落位弹性动画，并带三态爱心与关闭键。
- **插件**：内置时钟、封面光晕、歌词呼吸、黑胶唱片、看 MV 等轻量插件，默认全部关闭；「看 MV · 哔哩哔哩」聚合四平台 MV / 现场结果，支持 720P 播放与原站打开，并支持自制插件上传。
- **资源调度与超级性能模式**：按 CPU 与内存采样自动调节并发与线程预算，内存偏高时释放缓存并回收工作集；超级性能模式关闭模糊、阴影、动画与预取，重启后关闭硬件加速并限制 V8 堆内存。

| 平台歌单 | 「我的歌」歌单索引 | 听歌统计 |
| --- | --- | --- |
| ![平台歌单](docs/screenshots/mymusic.jpg) | ![我的歌](docs/screenshots/favorites.jpg) | ![听歌统计](docs/screenshots/stats.jpg) |

| 扁平风首页 | 拟物黑胶播放 | 一起听 · 房主 |
| --- | --- | --- |
| ![扁平风首页](docs/screenshots/flat-home.jpg) | ![拟物黑胶](docs/screenshots/vinyl-player.jpg) | ![一起听](docs/screenshots/together-host.jpg) |

| 动态 MV 封面 | 看 MV 插件搜索 | 看 MV 插件播放 |
| --- | --- | --- |
| ![动态 MV 封面](docs/screenshots/mv-cover.jpg) | ![看 MV 搜索](docs/screenshots/mv-plugin-search.jpg) | ![看 MV 播放](docs/screenshots/mv-plugin-play.jpg) |

| 歌词频谱 · 扁平风 | 封面内频谱 | 吸附播放条 | 沉浸式悬浮组件 |
| --- | --- | --- | --- |
| ![频谱扁平风](docs/screenshots/lyrics-spectrum-flat.jpg) | ![频谱封面内](docs/screenshots/lyrics-spectrum-focus.jpg) | ![频谱播放条](docs/screenshots/spectrum-bar.jpg) | ![沉浸组件](docs/screenshots/widget-immersive.jpg) |

| 专辑搜索 | 收起界面波浪播放条 | 资源调度 |
| --- | --- | --- |
| ![专辑搜索](docs/screenshots/album-search.jpg) | ![波浪播放条](docs/screenshots/wave-rail.jpg) | ![资源调度](docs/screenshots/resource-scheduler.jpg) |

## 下载与安装

- **Windows 10 / 11 x64**：从 [Releases](https://github.com/janey233/Fairy-Music/releases) 下载 `Fairy-Music-Setup-<版本>-x64.exe`。无需管理员权限，安装器内可选择任意本地硬盘或自定义文件夹、桌面快捷方式与安装后立即启动；升级安装会保留歌单、主题、插件与本地资料。应用内「设置 → 关于 → 检查并更新」支持一键下载并静默覆盖安装。
- **Android 8.0+**：在 Release 中下载 `FairyMusic-Android-<版本>.apk`。使用 WebView 界面与原生播放服务，包含玻璃风格 / 扁平风、主题色、黑胶与唱针、首页推荐、歌曲与专辑搜索、我的歌、本地音乐、歌词与翻译、底部频谱、后台通知与锁屏控制、系统均衡器、睡眠定时，支持歌曲下载到手机并离线播放、下载管理（已完成 / 正在下载滑块切换）、全部已有的播放页功能，并支持输入电脑端房间码加入一起听（PeerJS 直连 + MQTT 备用信令双线路，跨网络更稳定）。

## 本地开发

需要 Node.js 22 与 Windows（打包安装器需要 Inno Setup 6 与 .NET Framework 4.x）。

```powershell
npm ci
npm start                 # 开发运行
npm run pack              # 仅打包 win32-x64 到 dist/
npm run installer         # 打包并生成独立安装器到 dist/installer/
```

安卓端构建：

```powershell
pwsh -File .\android\build-apk.ps1 -VersionName 1.4.0 -VersionCode 5 -JdkBin <JDK的bin目录>
```

详见 [android/README.md](android/README.md)。

## 目录结构

```
main/            Electron 主进程（窗口、托盘、IPC、平台账号、本地服务、更新器）
renderer/        渲染层（index.html、样式、js/*、桌面歌词、托盘面板、系统引导）
plugins/         内置插件
android/         安卓手机端工程（WebView 界面 + 原生 Java 播放服务）
installer/       独立安装器界面源码（C# WinForms）与 Inno 静默负载脚本
tools/           打包、清单生成、发布脚本、音频宿主
release/         更新说明 notes/ 与 manifest.json
docs/            文档与截图
```

## 技术栈

- Electron 45 + 原生 HTML / CSS / JavaScript（无前端框架）
- 本地静态服务 + 预加载桥接
- 实时音频：Web Audio API + PeerJS（WebRTC）
- 读音注释：`pinyin-pro`、`kuromoji`
- 本地音乐：`music-metadata`
- 独占音频宿主：`tools/audio-host`（NAudio / WASAPI）
- 安装器：C# WinForms 独立界面 + Inno Setup 6 静默负载
- 发布：GitHub Actions 与 GitHub Releases