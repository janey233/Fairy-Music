# Fairy Music

Apple Music / iOS 液态玻璃风格的跨平台聚合音乐桌面客户端（Windows，Electron）。把网易云音乐、QQ 音乐、酷狗音乐、哔哩哔哩四个平台放进一个播放器里：登录自己的账号，听自己的歌单、每日推荐与私人雷达，支持平台最高音质、下载、评论、心动模式与独占输出。

> 仅供个人学习与体验，音乐版权归各平台及版权方所有；账号凭证只保存在本机。

![首页](docs/screenshots/home.jpg)
![关于](docs/screenshots/about.jpg)

## 功能

- **平台账号**：网易云 / QQ 音乐 / 酷狗 / 哔哩哔哩扫码或网页登录，平台入口只在已登录时出现在侧栏；平台歌单支持列表 / 网格、歌手 / 专辑分类。
- **播放与音质**：按平台自动列出可用音质档位（最高到母带 / Hi-Res / DSD 级标识），独占输出（ASIO / WASAPI 独占 / USB 声卡直通），音质与下载格式弹窗（音质与格式不匹配置灰）。
- **音效**：十段均衡器 + 低音增强、高音增强、立体声扩展、空间混响、左右平衡、防削波限幅等进阶调节。
- **沉浸歌词页**：封面取色、流动光泽背景、单行 / 多段歌词、当前句放大、逐字过渡、中文拼音与日文罗马音注音、翻译、字号档位、收起态（左歌词右封面 + 波浪进度线）、歌曲信息、评论、平台爱心与本地星标同步。
- **桌面歌词**：置顶悬浮、逐字染色、自定义颜色 / 字体 / 透明度 / 行数（一段或三段）、锁定穿透与一键解锁。
- **发现与搜索**：全新首页（继续播放、私人雷达、雷达歌单、每日推荐、为你推荐）、全局搜索（歌曲 / 歌手 / 歌单 / 专辑）、歌手搜索、猜你喜欢、多选批量操作。
- **资料库**：我喜欢、已下载、下载管理、历史听歌（可按来源歌单筛选）、歌单缓存、多平台歌单自动刷新。
- **主题**：深色 / 浅色双模式，液态玻璃（无色折射）主题，官方三套主题色（红 / 青绿 / 天蓝）+ 自定义主副色。
- **系统集成**：托盘后台与迷你播放器、关闭到托盘、后台低内存、Windows 工作集回收、SMTC / 壁纸引擎音频联动。
- **扩展与更新**：插件模块（默认关闭，可自制上传）、热补丁在线更新（仅渲染层）、GitHub Releases 完整安装包。

## 技术栈

- Electron 45 + 原生 HTML / CSS / JavaScript（无前端框架）
- 本地静态服务（`/app/` 优先读热补丁覆盖层，回落到安装包自带 `renderer/`）
- 读音注释：`pinyin-pro`、`kuromoji`（闲置自动释放）
- 独占音频宿主：`tools/audio-host`（NAudio / WASAPI）
- 打包：`@electron/packager` + Inno Setup 6
- 发布：GitHub Actions（自动生成安装包、热补丁与 `manifest.json` 并发布 Release）

## 目录结构

```
main/            Electron 主进程（窗口、托盘、IPC、平台账号、本地服务、热补丁）
renderer/        渲染层（index.html、styles.css、glass.css、js/*、桌面歌词、托盘面板）
plugins/         内置插件
installer/       Inno Setup 脚本与品牌图
tools/           打包、热补丁生成、一键发布脚本、音频宿主
release/         更新说明 notes/ 与 manifest.json
docs/            文档与截图
```

## 本地开发

需要 Node.js 22 与 Windows。

```powershell
npm ci
npm start          # 开发运行
npm run installer  # 打包并生成 dist/installer/Fairy-Music-Setup-<ver>-x64.exe
npm run hotpatch   # 生成渲染层热补丁与 release/manifest.json
```

## 发版与自动更新

1. 修改 `package.json` 的 `version`，并在 `release/notes/<version>.md` 写好更新说明。
2. 执行 `npm run publish`（或 `npm run publish -- "提交说明"`）：自动 `git add/commit` 并推送 `main`；tag `v<version>` 由 Actions 自动创建。
3. GitHub Actions 检测到 `main` 上的新版本号（或收到 `v*` tag）后，会自动打包安装包 + 热补丁、生成 `manifest.json` 并发布到 Releases。

推送普通改动到 `main` 但没升版本号时，Actions 只跑语法检查，不会重复发版。

更多细节见 [docs/HOTPATCH_AND_RELEASE.md](docs/HOTPATCH_AND_RELEASE.md)。

## 免责声明

本项目仅用于个人学习、技术研究与体验，不提供任何音乐内容，不破解任何平台 VIP 权限；所有音乐、歌词、封面版权归各平台及版权方所有。请遵守所在地区法律法规与各平台用户协议，不要用于商业分发。