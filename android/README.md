# Fairy Music · Android

以桌面端 Fairy Music v5.76 为模板的手机端：Android WebView 承载手机端界面，原生 Java 宿主负责网络请求、本地音乐扫描、MediaPlayer 播放、歌曲下载、MediaSession 与后台通知，不依赖 Gradle、AndroidX、Kotlin 或 ExoPlayer。

安装包：`dist/android/FairyMusic-Android-v1.4.0.apk`（约 0.75 MB，minSdk 26 / Android 8.0+，targetSdk 35），随 GitHub Release 提供下载。

## 功能

- **界面与主题**：玻璃风格 / 扁平风 × 深色 / 浅色 / 跟随系统；6 套主题色（绯红、琥珀、薄荷、天蓝、紫罗兰、玫红）；封面形态支持黑胶唱片（拟物旋转 + 唱针）、圆角封面、圆形封面；歌词字号与中文翻译开关；底部导航（首页 / 搜索 / 我的）与迷你播放栏。
- **首页**：基于网易云公开曲库的每日推荐（热歌榜 3778678，30 首）、心动电波随机播放、精选榜单（新歌榜、飙升榜）、最近播放；榜单带本地缓存与离线兜底。
- **搜索**：单曲 / 专辑切换；单曲搜索（cloudsearch 接口，30 条）、专辑搜索（24 张，支持综合 / 最新 / 曲目多排序）与专辑详情（歌曲列表、封面、发行年份与唱片公司）；搜索历史、热门搜索词、骨架屏、空态 / 错误重试；5 分钟内存结果缓存。
- **播放**：在线歌曲通过网易云播放地址接口解析（支持标准 / 较高 / 极高 320k，1.9 秒超时后自动回退外链地址）；本地音乐通过 MediaStore 扫描并播放；队列、上一首 / 下一首、顺序 / 列表循环 / 单曲循环 / 随机播放、进度拖动、音量调节、播放失败自动跳过。
- **播放页更多**：音效均衡器（系统级 5 段均衡器，7 套预设 + 自定义，超低音 / 虚拟环绕 / 响度增强滑杆，输入参数保存在本机）；睡眠定时（15 / 30 / 45 / 60 / 90 分钟或播完当前歌曲自动暂停，由后台播放服务计时）；一起听；下载当前歌曲 / 播放已下载歌曲；歌曲信息查看与复制。
- **下载管理（v1.4）**：在「我的 → 更多」、设置或播放页更多中下载当前歌曲（支持标准 / 较高 / 极高 320k 音质），下载到手机应用专属目录并可离线播放；下载管理内分为「已完成」和「正在下载」两个分类，用滑块切换；支持进度与速度显示、取消、失败重试、删除单曲，启动时自动清理未完成的临时文件。原生下载线程支持手动跟随重定向（含 http→https）并保留 UA / Referer。
- **一起听（v1.4 听众端）**：在「我的」、设置或播放页更多里打开，输入电脑端 6 位房间码加入房间；通过 PeerJS WebRTC 同步房主的歌曲、进度、歌词与实时音频；当主信令 PeerJS 不可用时自动切换 MQTT 备用信令（EMQX / HiveMQ / Eclipse 公共 Broker，仅用于交换 SDP / ICE，媒体与播控仍走 WebRTC），跨网络更稳定；支持在手机播放页暂停、切歌、拖动进度（指令发回房主执行），连接意外中断会自动重连恢复，房间码错误、房主已有听众等情况有明确提示，退出后恢复本机播放。
- **歌词**：LRC 解析与翻译合并、当前行高亮与自动滚动、点击歌词跳转、底部 28 根频谱动画。
- **我的歌**：听歌统计（累计播放、听歌分钟、我喜欢、本地音乐）、我喜欢的音乐、最近播放、自建歌单（新建、重命名、删除、移除歌曲、播放全部）、本地音乐扫描。
- **后台播放**：`PlaybackService` 前台服务 + MediaStyle 通知 + MediaSession（锁屏 / 通知栏 / 耳机按键上一首、暂停、下一首）；通知栏显示网易云封面与实时进度；处理音频焦点与耳机拔出。
- **系统集成**：状态栏 / 导航栏留白适配、返回键逐级处理（弹窗 → 弹层 → 播放页 → 搜索清空 → 回首页 → 退到后台）、深浅色同步状态栏图标、震动反馈。

## 尚未移植

当前版本仅接入网易云公开曲库与本地音乐。桌面端的 QQ 音乐 / 酷狗 / 汽水 / YouTube Music / Spotify 账号登录、插件系统、桌面歌词、桌面悬浮组件、超级性能模式等未包含在 Android 端中。一起听目前仅支持手机作为听众加入电脑端房间，手机端做房主尚未实现。

## 目录结构

```
android/
├─ app/src/main/
│  ├─ AndroidManifest.xml
│  ├─ java/com/fairy/music/
│  │  ├─ FairyApp.java          # Application 入口
│  │  ├─ MainActivity.java      # 全屏 WebView、资源拦截、原生桥
│  │  └─ PlaybackService.java   # MediaPlayer + MediaSession + 前台通知
│  ├─ res/                      # 主题、颜色、字符串、通知与启动图标
│  └─ assets/www/               # index.html / styles.css / app.js / peerjs.min.js / tg-signal.js / app-icon.png
├─ keystore/fairy-music.keystore
└─ build-apk.ps1                # 手动构建链（aapt2 / javac / d8 / zipalign / apksigner）
```

## 架构

- WebView 通过 `shouldInterceptRequest` 将 `https://fairy.local/...` 映射到 `assets/www/...`，为页面提供稳定安全上下文与 localStorage。
- 前端通过 `window.FairyNative` 调用原生桥：
  - 同步：`sync('playerState' | 'volume' | 'hasAudioPermission' | 'device' | 'downloads')`
  - 异步：`call(method, args)`，支持 `http`、`turnCreds`（Cloudflare 临时 TURN 中继凭据）、`scanLocal`、`localCover`、`requestAudioPermission`、`requestNotifications`、`player`（含 `sleep` 定时指令）、`audioFx`（系统均衡器读取与保存）、`volumeSet`、`download`（start / cancel / remove / clearDone）、`setUi`、`toast`、`vibrate`、`openUrl`
- 音效使用系统 `Equalizer` / `BassBoost` / `Virtualizer` / `LoudnessEnhancer`，参数保存在 `fairy_fx` SharedPreferences；初始化在后台线程完成，音频焦点恢复后重新绑定。
- 网络请求统一走原生 `HttpURLConnection`（4 线程池），避免 WebView CORS / Referer 差异；封面等图片由 WebView 直接加载。
- 本地音乐使用 MediaStore 查询（`IS_MUSIC != 0` 且时长 ≥ 15 秒，最多 2500 首），封面优先读取专辑封面，失败时读取音频内嵌封面并压缩为 JPEG。
- 播放状态由前端每 450ms 轮询原生 `getStateJson()`，原生自动切歌、错误序号与通知栏控制会同步回界面。

## 构建

需要 Windows、PowerShell 7、JDK（含 javac / jar / keytool），以及 Android build-tools 与 `android-35` 平台包。

脚本默认工具路径：

- SDK：`C:\Users\y\.tools\android-manual`
- build-tools：`...\bt\android-15`
- 平台：`...\plat\android-35\android.jar`

```powershell
pwsh -File .\android\build-apk.ps1 -VersionName 1.4.0 -VersionCode 5 -JdkBin C:\Users\y\.tools\jdk17\extract\jdk-17.0.21.1+2\bin
```

可选参数：`-SdkDir`、`-BuildToolsDir`、`-AndroidJar`、`-JdkBin`、`-KeyStore`、`-KeyAlias`、`-KeyStorePass`。

构建流程：aapt2 compile → aapt2 link → javac（`--release 8`）→ jar → d8 → 写入 `classes.dex` 与 `assets/www/*`（ZIP 条目强制使用正斜杠）→ zipalign → 首次自动生成 keystore → apksigner v1/v2 签名 → 校验并输出到 `dist/android/FairyMusic-Android-<版本>.apk`。

> 注意：在 Windows 上直接把 `assets` 交给 `aapt2 link -A` 可能生成带反斜杠的 ZIP 条目，导致 WebView 请求 `https://fairy.local/index.html` 返回 404。构建脚本已改为手动写入 `assets/www/...` 并校验条目路径，请勿删除该步骤。

首次构建生成的签名密钥：`android/keystore/fairy-music.keystore`（alias `fairymusic`，默认口令 `fairy-music-android`）。发布前请自行替换为私有密钥并妥善保管；更换密钥后覆盖安装会因签名不一致失败。

## 安装与权限

- 将 `dist/android/FairyMusic-Android-v1.4.0.apk` 传到手机安装，或在模拟器中执行 `adb install -r <apk>`。首次安装需要允许「安装未知来源应用」。
- 本地音乐：首次点击「本地音乐」时申请 `READ_MEDIA_AUDIO`（Android 13+）或 `READ_EXTERNAL_STORAGE`（Android 8–12）。
- 通知：Android 13+ 首次播放时申请 `POST_NOTIFICATIONS`，用于显示后台播放控制通知。
- 网络：`INTERNET`、`ACCESS_NETWORK_STATE`；前台服务：`FOREGROUND_SERVICE`、`FOREGROUND_SERVICE_MEDIA_PLAYBACK`。

## 验证

- **界面 / 交互自动化**：使用 Electron 390×844 视口 + mock 原生桥（真实网络请求）运行 `android_test/main.js`，覆盖 59 项检查：首页加载与对齐、黑胶 / 圆角 / 圆形封面、播放 / 收藏 / 歌单 / 加入歌单、歌词与翻译、JS 与自动切歌、错误恢复、单曲与专辑搜索 / 排序 / 专辑详情、本地扫描与播放、玻璃 / 扁平 × 深浅色、主题色 / 歌词字号 / 翻译开关、播放页更多、音效均衡器（预设 / 总开关 / 推子拖动 / 低频滑杆 / 归零）、睡眠定时（设置 / 倒计时 / 关闭）、音量同步、队列、返回键、模式切换、滑动切页、刷新持久化。当前 59/59 通过。
- **下载管理**：`android_test/download_test.js` 使用 mock 原生桥验证空闲入口文案、空状态、开始下载、进行中进度、滑块切换、原生完成回调、已完成列表、离线播放（`file://`）、更多弹层状态、失败重试与删除；当前 13/13 通过。
- **一起听端到端联调**：`android_test/together_test.js` 用真实 PeerJS 模拟电脑端房主，验证安卓听众端输入房间码加入、握手与音频流建立、进度推进、暂停 / 恢复、拖动进度（秒转换）、切歌指令、禁止本地播放 / 改模式、房主断开后端到端自动重连、退出、错误房间码、重连与退出恢复；当前 20/20 通过。
- **一起听备用线路联调**：`android_test/mqtt_test.js` 强制禁用 PeerJS 主线路，使用真实公共 MQTT Broker + WebRTC 模拟电脑端房主，验证自动切换备用线路、音频流、进度推进、播控指令、中途断开自动重连与退出；当前 10/10 通过。
- **模拟器实机验证**：v1.0 已在 MuMu 模拟器（Android 12，1080×1920，WebView 110）上完成安装、启动、状态栏留白、首页真实榜单与封面加载、点击每日推荐播放、MediaSession 元数据与播放状态验证；v1.1 新增的系统音效与睡眠定时依赖真实 Android 音频服务，已在原生层编译并通过桥接 mock 验证，建议在真机上继续确认音效开关、通知栏封面、锁屏控制与后台长时间播放。