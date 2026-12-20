# Fairy Music

Apple Music / iOS 液态玻璃风格的聚合音乐桌面客户端（Windows，Electron）。把网易云音乐、QQ 音乐、酷狗音乐、哔哩哔哩、汽水音乐、YouTube Music、Spotify、Apple Music 放进一个播放器里：登录自己的账号，听自己的歌单、每日推荐、私人雷达与心动电波，支持平台高音质、独占输出、多声道、桌面歌词、本地音乐、一起听与插件扩展。

> 仅供个人学习、技术研究与体验，音乐版权归各平台及版权方所有；账号凭证只保存在本机。

![首页](docs/screenshots/home.jpg)
![沉浸歌词页](docs/screenshots/lyrics.jpg)

| 平台歌单（封面感知去重） | 一起听 · 房主 |
| --- | --- |
| ![平台歌单](docs/screenshots/mymusic.jpg) | ![一起听房主](docs/screenshots/together-host.jpg) |

| 「我的歌」· 多列歌单索引 | 自建歌单详情 | 设置 · 保存主题配色 |
| --- | --- | --- |
| ![我的歌歌单索引](docs/screenshots/favorites.jpg) | ![自建歌单详情](docs/screenshots/favorites-detail.jpg) | ![保存主题配色](docs/screenshots/saved-colors.jpg) |

| 一起听 · 好友端 | 封面查看与下载 | 多设备加密登录 |
| --- | --- | --- |
| ![一起听好友](docs/screenshots/together-guest.jpg) | ![封面查看](docs/screenshots/cover-viewer.jpg) | ![多设备登录](docs/screenshots/pair-devices.jpg) |

| 首次启动 · 个人昵称 | 歌曲信息弹窗 | 评论弹窗 |
| --- | --- | --- |
| ![个人昵称](docs/screenshots/nickname.jpg) | ![歌曲信息](docs/screenshots/songinfo.jpg) | ![评论弹窗](docs/screenshots/comments.jpg) |

| 全局字体 | 本机字体选择器 | 桌面歌词独立字体 |
| --- | --- | --- |
| ![全局字体](docs/screenshots/font.jpg) | ![字体选择器](docs/screenshots/font-popup.jpg) | ![桌面歌词独立字体](docs/screenshots/desktop-font.jpg) |

| 音效调整弹窗 | 设置 · 拟物调音台 | 歌词调节弹窗 |
| --- | --- | --- |
| ![音效调整](docs/screenshots/fx-panel.jpg) | ![设置音效](docs/screenshots/fx-settings.jpg) | ![歌词调节](docs/screenshots/fx-lyric-tab.jpg) |

| 扁平风主题 · 主界面 | 扁平风主题 · 皮肤面板 | 扁平风主题 · 导入皮肤 |
| --- | --- | --- |
| ![扁平风首页](docs/screenshots/flat-home.jpg) | ![扁平风皮肤](docs/screenshots/flat-skins.jpg) | ![扁平风外观](docs/screenshots/flat-appearance.jpg) |

| 托盘迷你播放器 · 液态玻璃 | 托盘迷你播放器 · 扁平风琥珀 | 桌面悬浮小组件 |
| --- | --- | --- |
| ![托盘液态玻璃](docs/screenshots/tray-glass.jpg) | ![托盘扁平风](docs/screenshots/tray-poweramp.jpg) | ![桌面悬浮小组件](docs/screenshots/widget.jpg) |

## 功能

- **八大平台**：网易云音乐、QQ 音乐、酷狗音乐、哔哩哔哩、汽水音乐、YouTube Music、Spotify、Apple Music；支持歌曲 / 歌手 / 歌单搜索与联想、歌手热门与最新排序、平台评论、登录态同步。
- **账号与多设备登录**：官方网页扫码登录、Cookie 关联；已登录设备可在「关联账号 → 多设备登录」生成 6 位一次性设备码，用 PBKDF2 + AES-256-GCM 派生的密钥点对点把凭证加密传给新设备并自动登录，不经过服务器、不显示凭证。
- **首页与发现**：继续播放、私人雷达、心动电波（圆环弧线与弧线波浪）、雷达歌单、每日推荐、为你推荐；平台账号歌单与「我的歌」以横向重叠歌曲封面展示，平台歌单网格保持黑胶唱片式前后堆叠并自动去重；「我的歌」首页改为与平台「我的音乐」一致的多列歌单卡片（网格 / 列表可切换），内置软件收藏「我的歌」歌单并支持新建、重命名、删除本地自建歌单，详情页可播放全部、随机播放、多选加入 / 移出歌曲；平台「我的音乐」只展示该平台账号自己的歌单。
- **一起听（纸杯电话）**：歌词页歌曲信息旁的液态玻璃纸杯电话按钮或左侧栏「一起听」入口；6 位房间码经 PeerJS WebRTC 实时传输房主音频，支持跨平台、房主 VIP 歌曲共享、双向播控与进度同步，好友端同步歌词、托盘与主界面。每个账号首次打开可设置个人昵称，一起听弹窗底部会列出「以前一起听过」的好友并自动检测在线状态，在线好友可一键发送邀请，对方收到提示后直接加入房间。
- **沉浸歌词页**：封面取色背景、单行 / 多段歌词、逐字过渡、翻译、拼音与日文罗马音注音、字号输入与加减档、歌曲信息、评论、三态爱心（黄心软件收藏 / 红心平台喜欢 / 绿心两者，支持批量同步平台状态）；右侧列表与音量栏整合并支持吸附收起；点击封面可查看大图并下载。歌曲界面收起支持五种排版（经典 / 封面在左 / 中轴 / 角落沉浸 / 舞台，在「设置 → 歌词 → 收起界面排版」中切换，收起后界面不再显示悬浮切换条）与四种封面形状（方形 / 圆形 / 黑胶唱片 / 全屏封面）；图标与全软件按钮统一为透明圆形幽灵按钮 + 弹性悬停/按压动效。
- **本地音乐**：扫描文件夹，支持 FLAC / APE / WV / AIFF / DSD 等母带格式，自动匹配封面与歌词；哔哩哔哩音乐支持检索站内歌词与按歌名回退匹配。
- **播放与音质**：按平台列出可用音质等级；下载前选择音质与格式（音质与格式不匹配会置灰禁止下载）；独占直通（WASAPI / ASIO / USB 声卡）与共享输出，支持 4.0 / 5.1 / 7.1 多声道及上混。
- **音效系统**：Poweramp 风格拟物调音台，包含 8 个金属旋钮（低音、超低音、高音、清晰度、声场宽度、空间混响、空气感、左右平衡）、十段均衡器金属推子与曲风预设、独立前级、防削波限幅；歌词调节弹窗顶部滑块可切换「歌词调节 / 音效调整」，设置页音效面板为同款宽版调音台并与弹窗双向同步。旋钮支持拖动、滚轮、方向键、PageUp / PageDown、Home / End 与双击归零。
- **桌面歌词**：置顶悬浮、逐字染色、颜色 / 字体 / 透明度 / 行数（一段或三段）可调、锁定穿透与一键解锁；字体默认跟随全局字体，也可单独指定本机字体，与全局字体互相独立；支持保存多组歌词颜色色卡，在设置里点一下即可恢复。
- **主题外观**：深色 / 浅色双模式、更通透的液态玻璃主题、三套官方主题色（绯红 / 青绿 / 天蓝）+ 自定义主副色，支持把调好的主题配色保存为色卡并一键套用、删除（最多 24 组）；**扁平风主题**为正式内置主题（暖沙唱片 / 琥珀电台 / 深海蓝调 / 墨黑磁带），兼容导入 Poweramp 皮肤文件（APK / ZIP / JSON / XML，可解析 resources.arsc 配色、字体风格、图标线条、间距与背景图），皮肤自带明暗基调时明暗控件自动置灰；歌词页右侧控件无框沉浸式，弹窗与调音台随皮肤明暗自适应；支持更换全局字体（读取本机字体并支持搜索，软件界面、弹窗与歌词页同步生效，桌面歌词可独立选择字体，托盘面板与桌面悬浮小组件同步），歌曲信息、评论、下载、账号、一起听与昵称弹窗统一为同一套玻璃卡片样式。
- **系统集成**：托盘后台迷你播放器（实时跟随主界面主题风格、深浅色、主题色与字体变化）、关闭到托盘、后台低内存、Windows 工作集回收、SMTC / 壁纸引擎联动；**桌面悬浮小组件**已正式内置，可在底部播放栏（音质右侧）一键开启，无需进入后台即可显示；支持播放时间 / 进度、自由缩放并随宽度切换三档形态（最小仅显示歌名与播放时间）、拖动与落位弹性动画，并可在「设置 → 后台与性能」调整不透明度与复位位置。左侧导航默认只显示居中图标，鼠标移入展开文字、移开立即收起（点击后不会被焦点锁住），折叠时不显示时间插件避免挤压错乱，左上角显示一起听昵称。
- **低负载与扩展**：歌单多选与全选直接基于完整歌曲数据，不受列表懒渲染影响；「设置 → 后台与性能」提供超级性能模式（关闭模糊、阴影、动画与预取，重启关闭硬件加速并限制 V8 堆内存）；设置页整体紧凑精简，分组卡片与导航体积更小；插件模块默认关闭，内置多种插件并支持自制上传；应用内一键更新会自动下载完整安装包并静默覆盖安装。

## 技术栈

- Electron 45 + 原生 HTML / CSS / JavaScript（无前端框架）
- 本地静态服务（`/app/` 优先读热补丁覆盖层，回落到安装包自带 `renderer/`）
- 实时音频：Web Audio API + PeerJS 1.5（WebRTC）
- 读音注释：`pinyin-pro`、`kuromoji`（闲置自动释放）
- 本地音乐：`music-metadata` + 平台歌词 / 封面匹配
- 独占音频宿主：`tools/audio-host`（NAudio / WASAPI）
- 打包：`@electron/packager` + Inno Setup 6
- 发布：GitHub Actions（自动生成安装包与 `manifest.json` 并发布 Release）

## 目录结构

```
main/            Electron 主进程（窗口、托盘、IPC、平台账号、本地服务、更新器）
renderer/        渲染层（index.html、styles.css、v5xx.css、js/*、桌面歌词、托盘面板）
plugins/         内置插件
installer/       Inno Setup 脚本与品牌图
tools/           打包、清单生成、发布脚本、音频宿主
release/         更新说明 notes/ 与 manifest.json
docs/            文档与截图
```

## 本地开发

需要 Node.js 22 与 Windows。

```powershell
npm ci
npm start          # 开发运行
npm run installer  # 打包并生成 dist/installer/Fairy-Music-Setup-<ver>-x64.exe
npm run hotpatch   # 可选：生成渲染层热补丁与 release/manifest.json
```

## 发版与自动更新

1. 修改 `package.json` 的 `version`，并在 `release/notes/<version>.md` 写好更新说明。
2. 执行 `npm run publish`（或 `npm run publish -- "提交说明"`）：自动 `git add/commit` 并推送 `main`；tag `v<version>` 由 Actions 自动创建。
3. GitHub Actions 检测到新版本号后，自动打包安装包、生成只含安装包信息的 `manifest.json` 并发布 Release（资产仅 `Fairy-Music-Setup-<ver>-x64.exe` 与 `manifest.json`）。
4. 应用内「设置 → 关于 → 热补丁与在线更新」一键更新：自动检查最新版本，下载安装包后静默覆盖安装到原目录并重启。

推送普通改动到 `main` 但没升版本号时，Actions 只跑语法检查，不会重复发版。

更多细节见 [docs/HOTPATCH_AND_RELEASE.md](docs/HOTPATCH_AND_RELEASE.md)。

## 免责声明

本项目仅用于个人学习、技术研究与体验，不提供任何音乐内容，不破解任何平台 VIP 权限；全部音乐、歌词、封面版权归各平台及版权方所有。请遵守所在地区法律法规与各平台用户协议，不要用于商业分发。