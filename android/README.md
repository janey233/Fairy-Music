# Fairy Music · Android

以桌面端 Fairy Music v5.76 为模板的手机 / 平板端：Android WebView 承载界面，原生 Java 宿主负责网络请求、本地音乐扫描、MediaPlayer 播放、歌曲下载、MediaSession 与后台通知，不依赖 Gradle、AndroidX、Kotlin 或 ExoPlayer。

安装包：`dist/android/FairyMusic-Android-v1.9.0.apk`（约 0.78 MB，minSdk 26 / Android 8.0+，targetSdk 35，versionCode 10）。

## 功能

- **界面与主题**：玻璃风格 / 扁平风 × 深色 / 浅色 / 跟随系统；6 套主题色（绯红、琥珀、薄荷、天蓝、紫罗兰、玫红）；封面形态支持黑胶唱片、圆角封面、圆形封面；歌词字号与中文翻译开关；封面光晕、歌词呼吸、歌词页频谱可独立开关。
- **v1.7 排版与拟物唱片**：参考 NeriPlayer 改为悬浮胶囊玻璃底栏（选中项为滑动胶囊底色）、悬浮迷你播放器胶囊、播放页大封面 + 左对齐标题 / 歌手、底部胶囊操作栏与缓慢漂移的流体色块背景；黑胶唱片与唱臂升级为桌面端 v5.62 同款：细密声槽、片芯压环、缎面反光、5.6s 匀速旋转、金属渐变 SVG 唱臂（暂停停在 -18° 支架，播放落到 +10° 并带 5.6s 循迹微摆、支架与投影淡入淡出），减弱动态时自动停用旋转与摆动。
- **v1.8 默认无封面与平板模式**：
  - 无封面占位图与桌面端 `renderer/js/util.js` 完全一致（200×200 渐变底 + 双音符，音符几何居中）；列表行、播放条、播放页与封面加载失败兜底统一使用同一套 `setCoverImg` 逻辑，黑胶旋转时不再出现偏移。
  - 宽屏（CSS 断点 ≥ 760px）自动切换平板布局：左侧导航栏（≥ 1100px 展开 192px，窄屏收起为 72px 图标栏，含首页 / 搜索 / 我的 / 深浅色 / 设置）、底部桌面式播放条（封面 / 歌名歌手 / 播放模式 / 上一首 / 播放 / 下一首 / 队列 / 可拖动进度 / 收藏 / 音量 / 更多）、每日推荐与歌单多列网格、搜索框居中加宽、操作菜单双列卡片。
  - 平板弹层改为居中圆角面板，禁用手机端下拉拖动；播放页改为双栏布局（左侧拟物黑胶 + 标题 / 进度 / 控制，右侧大号左对齐高亮歌词），打开播放页时隐藏侧栏与底部播放条。
  - 平板支持横竖屏旋转与分屏（`resizeableActivity=true`，大屏设备不锁定方向）；手机仍保持竖屏与原有底部导航 / 迷你胶囊交互。平板禁用舞台滑动手势，避免与双栏布局冲突。
- **v1.9 播放记忆与平板完善**：
  - 播放记忆 / 继续收听：自动记住队列、当前曲目、播放位置、时长与播放模式（最多 150 首，30 天有效），切到后台或退出时写入；重新打开应用不自动外放，首页显示「继续收听」卡片（封面、歌名歌手、上次进度与进度条），点一下或点迷你播放器即可从上次位置续播；已下载歌曲恢复后仍可离线播放。主动停止播放或清空队列会清除记忆。
  - 平板侧栏新增「正在播放」入口：窄平板显示封面缩略与播放状态圆点，宽平板显示封面、文字与播放律动指示条，点击直接打开双栏播放页；无歌曲时轻提示先选一首歌。
  - 宽平板（≥ 1100px）设置面板改为双栏排布，减少滚动距离；手机与窄平板保持单栏。
- **首页**：基于网易云公开曲库的每日推荐（热歌榜 3778678，30 首）、心动电波随机播放、精选榜单（新歌榜、飙升榜）、最近播放；榜单带本地缓存与离线兜底。
- **多平台搜索（v1.5）**：搜索页可切换「网易云 / QQ 音乐 / 酷狗音乐」三个公开曲库，结果带平台标签。
  - 网易云：单曲与专辑搜索（综合 / 最新 / 曲目多排序）、专辑详情。
  - QQ 音乐：优先走完整搜索接口，接口限流或返回 500 时自动回退到「搜索联想 + 单曲详情」通道，补齐封面、时长、media_mid 与付费标识。
  - 酷狗音乐：公开搜索接口，自动选择合适的哈希与封面尺寸，去掉 `{size}` 占位符。
  - 搜索历史、热门搜索词、骨架屏、空态 / 错误重试与 5 分钟内存结果缓存保留。
- **多平台播放与歌词（v1.5）**：
  - 网易云沿用 enhance 播放地址解析 + 外链兜底；QQ 音乐通过 vkey 接口按音质解析免费歌曲；酷狗按音质选择高品 / 标准哈希解析免费歌曲。VIP / 付费歌曲会明确提示「需要会员或登录」，不会静默失败。
  - 原生播放服务同样支持网易云 / QQ / 酷狗地址解析，切歌、通知栏切歌、自动下一首无需前端二次介入。
  - 歌词支持网易云、QQ 音乐、酷狗音乐（酷狗两段式 base64 LRC），合并翻译、逐行高亮、自动滚动、点击跳转与底部 28 根频谱动画。
- **动效与交互（v1.6）**：原生启动页渐变背景、图标回弹与文字入场，资源就绪后淡出；底部导航增加滑块指示条，切换标签时图标回弹、页面按前后方向轻微入场；首页卡片、搜索结果与专辑、统计卡片、视频列表、更多菜单与设置分组错峰上浮；听歌统计柱状图与平台偏好条依次生长；迷你播放条弹性入场，播放时封面微光与进度流光；全屏播放切歌时封面 / 文案轻换场，播放键呼吸光环，收藏心形外扩；播放页滑动切页 / 上滑收起会实时跟手，松手回弹或切换，弹层支持在标题区下滑关闭。系统开启「减弱动效」时自动停用这些非必要动画。
- **播放与手机专属体验**：
  - 播放页舞台手势：左右滑动切换封面 / 歌词（拖动过程实时跟手，松手未过阈值自动回弹），在封面页上滑收起播放页，双击非歌词区域播放 / 暂停（带轻微震动）。
  - 仅 Wi‑Fi 下载：移动网络下阻止开始新的下载任务并给出提示；移动网络播放时轻提示一次流量消耗（均可在设置关闭）。
  - 一起听记住上次房间：空闲面板显示「上次房间」快捷按钮，一键重新加入。
- **看 MV / B 站视频（v1.5）**：播放页「更多」或「我的 → 看 MV / B站视频」进入，默认自动搜索当前歌曲的 MV；支持自定义关键词搜索 B 站公开视频、封面 / UP 主 / 播放量展示、应用内嵌播放器（`player.bilibili.com`）、返回列表与在系统浏览器打开。搜索接口遇到 412 风控会自动切换 WBI 接口与 UA / Cookie 组合重试。
- **听歌统计（v1.5）**：「我的 → 听歌统计」展示累计播放、累计时长、听歌天数、连续天数、24 小时听歌分布、平台偏好（按次数与时长）与常听歌曲 Top 8；数据只保存在本机。
- **播放页更多**：音效均衡器（系统级 5 段均衡器，7 套预设 + 自定义，超低音 / 虚拟环绕 / 响度增强滑杆）；睡眠定时（15 / 30 / 45 / 60 / 90 分钟或播完当前歌曲自动暂停）；一起听；下载当前歌曲 / 播放已下载歌曲；看 MV / B站视频；歌曲信息查看与复制。
- **下载管理**：支持多平台免费歌曲下载（标准 / 较高 / 极高 320k），下载到手机应用专属目录并可离线播放；下载管理内分为「已完成」和「正在下载」两个分类，用滑块切换；支持进度与速度显示、取消、失败重试、删除单曲，启动时自动清理未完成的临时文件。
- **一起听（听众端）**：在「我的」、设置或播放页更多里打开，输入电脑端 6 位房间码加入房间；通过 PeerJS WebRTC 同步房主的歌曲、进度、歌词与实时音频；主信令不可用时自动切换 MQTT 备用信令（仅交换 SDP / ICE，媒体与播控仍走 WebRTC）；支持在手机播放页暂停、切歌、拖动进度（指令发回房主），断线自动重连。
- **我的歌**：我喜欢的音乐、最近播放、自建歌单（新建、重命名、删除、移除歌曲、播放全部）、本地音乐扫描。
- **后台播放**：`PlaybackService` 前台服务 + MediaStyle 通知 + MediaSession（锁屏 / 通知栏 / 耳机按键上一首、暂停、下一首）；通知栏显示封面与实时进度；处理音频焦点与耳机拔出。
- **系统集成**：状态栏 / 导航栏留白适配、返回键逐级处理（弹窗 → 弹层 → 播放页 → 搜索清空 → 回首页 → 退到后台）、深浅色同步状态栏图标、震动反馈。

## 尚未移植与已知限制

- 汽水音乐需要外部签名服务和账号 token，暂未匿名接入；YouTube Music / Spotify 等账号平台也未接入。
- 各平台个人账号登录、个人歌单同步、VIP / 付费歌曲播放未包含；当前仅支持公开曲库搜索与免费歌曲匿名播放。
- 桌面专属能力不在手机端照搬：WASAPI / ASIO / 多声道输出、桌面歌词、桌面悬浮组件、系统托盘、全局快捷键、文件关联、超级性能模式。
- 一起听目前仅支持手机作为听众加入电脑端房间，手机端做房主尚未实现；B 站内嵌播放器在部分 WebView 机型上可能受内核限制，可点「在浏览器打开」。

## 目录结构

```
android/
├─ app/src/main/
│  ├─ AndroidManifest.xml
│  ├─ java/com/fairy/music/
│  │  ├─ FairyApp.java          # Application 入口
│  │  ├─ MainActivity.java      # 全屏 WebView、资源拦截、原生桥
│  │  └─ PlaybackService.java   # MediaPlayer + MediaSession + 前台通知 + 多平台地址解析
│  ├─ res/                      # 主题、颜色、字符串、通知与启动图标
│  └─ assets/www/               # index.html / styles.css / app.js / peerjs.min.js / tg-signal.js / app-icon.png
├─ keystore/fairy-music.keystore
└─ build-apk.ps1                # 手动构建链（aapt2 / javac / d8 / zipalign / apksigner），默认 1.9.0 / 10
```

## 架构

- WebView 通过 `shouldInterceptRequest` 将 `https://fairy.local/...` 映射到 `assets/www/...`，为页面提供稳定安全上下文与 localStorage。
- 前端通过 `window.FairyNative` 调用原生桥：
  - 同步：`sync('playerState' | 'volume' | 'hasAudioPermission' | 'device' | 'downloads' | 'networkInfo')`（`networkInfo` 返回 `connected/wifi/cellular/ethernet/vpn/metered/type`；`device` 返回 `version: 1.9.0`、`widthDp`、`heightDp`、`tablet` 等字段）
  - 异步：`call(method, args)`，支持 `http`、`turnCreds`、`scanLocal`、`localCover`、`requestAudioPermission`、`requestNotifications`、`player`（含 `sleep` 定时指令）、`audioFx`、`volumeSet`、`download`（start / cancel / remove / clearDone）、`setUi`、`toast`、`vibrate`、`openUrl`
- 音效使用系统 `Equalizer` / `BassBoost` / `Virtualizer` / `LoudnessEnhancer`，参数保存在 `fairy_fx` SharedPreferences；初始化在后台线程完成，音频焦点恢复后重新绑定。
- 网络请求统一走原生 `HttpURLConnection`（4 线程池），避免 WebView CORS / Referer 差异；封面等图片由 WebView 直接加载。
- 本地音乐使用 MediaStore 查询（`IS_MUSIC != 0` 且时长 ≥ 15 秒，最多 2500 首），封面优先读取专辑封面，失败时读取音频内嵌封面并压缩为 JPEG。
- 播放状态由前端每 450ms 轮询原生 `getStateJson()`，原生自动切歌、错误序号与通知栏控制会同步回界面。
- 在线队列会把 `source / mid / mediaMid / hash / hqHash` 传给原生 `PlaybackService`，当前曲目的地址由前端预解析，其余曲目在原生切歌时后台解析。

## 构建

需要 Windows、PowerShell 7、JDK 17（含 javac / jar / keytool），以及 Android build-tools 与 `android-35` 平台包。

脚本默认工具路径：

- SDK：`C:\Users\y\.tools\android-manual`
- build-tools：`...\bt\android-15`
- 平台：`...\plat\android-35\android.jar`

```powershell
$env:JAVA_HOME = "C:\Users\y\.tools\jdk17\extract\jdk-17.0.21.1+2"
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"
pwsh -File .\android\build-apk.ps1 -VersionName 1.9.0 -VersionCode 10 -JdkBin "$env:JAVA_HOME\bin"
```

不传版本参数时脚本默认构建 `1.9.0 / VersionCode 10`。`d8` 依赖 `JAVA_HOME` 来定位 JDK 工具，构建前请同时设置环境变量。

可选参数：`-SdkDir`、`-BuildToolsDir`、`-AndroidJar`、`-JdkBin`、`-KeyStore`、`-KeyAlias`、`-KeyStorePass`。

构建流程：aapt2 compile → aapt2 link → javac（`--release 8`）→ jar → d8 → 写入 `classes.dex` 与 `assets/www/*`（ZIP 条目强制使用正斜杠）→ zipalign → 首次自动生成 keystore → apksigner v1/v2 签名 → 校验并输出到 `dist/android/FairyMusic-Android-v<版本>.apk`。

> 注意：在 Windows 上直接把 `assets` 交给 `aapt2 link -A` 可能生成带反斜杠的 ZIP 条目，导致 WebView 请求 `https://fairy.local/index.html` 返回 404。构建脚本已改为手动写入 `assets/www/...` 并校验条目路径，请勿删除该步骤。

首次构建生成的签名密钥：`android/keystore/fairy-music.keystore`（alias `fairymusic`，默认口令 `fairy-music-android`）。发布前请自行替换为私有密钥并妥善保管；更换密钥后覆盖安装会因签名不一致失败。

## 安装与权限

- 将 `dist/android/FairyMusic-Android-v1.9.0.apk` 传到手机或平板覆盖安装（与 v1.4.0–v1.8.0 使用同一签名，可直接升级），或在模拟器中执行 `adb install -r <apk>`。首次安装需要允许「安装未知来源应用」。
- 本地音乐：首次点击「本地音乐」时申请 `READ_MEDIA_AUDIO`（Android 13+）或 `READ_EXTERNAL_STORAGE`（Android 8–12）。
- 通知：Android 13+ 首次播放时申请 `POST_NOTIFICATIONS`，用于显示后台播放控制通知。
- 网络：`INTERNET`、`ACCESS_NETWORK_STATE`（用于仅 Wi‑Fi 下载与移动网络提示）；前台服务：`FOREGROUND_SERVICE`、`FOREGROUND_SERVICE_MEDIA_PLAYBACK`。

## 验证

使用 Electron 390×844 视口 + mock 原生桥（真实网络请求）运行 `android_test` 下的回归套件：

- **主界面 / 交互**：`main.js` 59/59 通过，覆盖首页、播放、收藏、歌单、歌词与翻译、自动切歌、错误恢复、搜索 / 专辑、本地扫描与播放、主题 / 主题色 / 字号、播放页更多（6 行）、音效均衡器、睡眠定时、音量同步、队列、返回键、模式切换、滑动切页与刷新持久化。
- **v1.5 专项**：`v15_test.js` 20/20 通过，覆盖多平台默认值与平台切换、QQ 搜索（含回退通道）、QQ 免费歌曲解析与歌词、酷狗搜索、免费歌曲解析与歌词、听歌统计弹层、B 站视频搜索（多线路重试）、内嵌播放器 / 返回列表、视觉开关、仅 Wi‑Fi 下载拦截、移动网络播放提示、一起听上次房间、舞台左右滑 / 双击 / 上滑手势与无 JS 错误。
- **v1.6 动效专项**：`v16_test.js` 12/12 通过，覆盖版本与动效结构、底部导航滑块与页面方向切换、搜索结果错峰入场、播放层光环 / 流光 / 微光、切歌换场动画、统计卡片与柱状图生长、设置分组入场、弹层拖动回弹与下滑关闭、播放页拖动跟手 / 切页 / 上滑关闭、减弱动效保护与无 JS 错误。
- **v1.7 唱片与排版专项**：`v17_test.js` 10/10 通过，覆盖悬浮胶囊底栏与迷你播放胶囊、桌面端 v5.62 黑胶声槽 / 片芯压环 / 44% 片芯尺寸 / 5.6s 旋转、五组金属渐变唱臂与 -18°↔+10° 落针回位 / 循迹微摆 / 支架与投影淡入淡出、大封面左对齐信息 / 玻璃胶囊操作栏 / 流体背景、暂停定格与圆角封面切换、扁平主题圆角适配、减弱动效保护与无 JS 错误。
- **v1.8 无封面与平板专项**：`v18_test.js` 14/14 通过（offscreen 渲染，避免被前台全屏应用遮挡），覆盖版本号与桌面端同款占位图（路径 / 圆 / 渐变逐项比对）、1180×820 平板首页侧栏与 6 列推荐、侧栏导航与深浅色切换、居中设置弹层、本地列表居中弹层与列表行 fallback 标记、播放条曲目 / 占位封面、播放控制 / 模式 / 收藏同步 / 音量 / 进度拖动、双栏播放页几何与标题位置、播放页与播放条收藏双向同步、800×1280 竖屏平板、运行中旋转至 1280×800、切回 390×844 手机布局恢复（侧栏 / 播放条隐藏、手机底栏与迷你胶囊恢复）、原生 Manifest 方向与 `device` 1.8.0 字段、无 JS 错误。
- **v1.9 播放记忆与平板专项**：`v19_test.js` 13/13 通过（offscreen 渲染），覆盖版本 1.9.0 与侧栏「正在播放」入口、无曲目点击提示、播放并拖动进度后后台快照写入、点击「正在播放」打开播放页、重载后暂停恢复队列 / 位置 / 模式且显示继续收听卡片、点击卡片从保存位置续播、宽平板设置双栏几何、停止清空后不再恢复、手机 390×844 恢复第二首与卡片尺寸适配、手机续播、手机设置单栏与切回平板双栏、原生 Manifest 方向与 `device` 1.9.0 字段、无 JS 错误。
- **回归基线**：v1.9 改动后重跑 `main.js` 59/59、`v15_test.js` 20/20、`v16_test.js` 12/12、`v17_test.js` 10/10、`v18_test.js` 14/14 全部通过。
- **下载管理**：`download_test.js` 13/13 通过。
- **一起听**：`together_test.js` 20/20 通过（真实 PeerJS 房主端到端）；`mqtt_test.js` 10/10 通过（强制禁用 PeerJS，验证公共 MQTT 备用信令）。
- **打包验证**：v1.9.0 APK（817319 字节，约 0.78 MB）已通过 `aapt2` 版本信息检查（versionCode 10 / versionName 1.9.0、`screenOrientation=unspecified`、`resizeableActivity=true`）、APK 内 `www/index.html` / `www/app.js` / `www/styles.css` 哈希一致性校验与 `apksigner verify`（v2 / v3 签名），SHA-256 `0D25130F0ED4DFFD7297CFA922EE84723B4FA41F4372E4FAB404EDBF4A36AFC2`。原生启动页动画、B 站内嵌播放器、系统均衡器、通知栏封面与后台长时间播放建议在真机上继续确认。