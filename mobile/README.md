# Fairy Music 移动原生版（全新底层）

这是按技术方案书从零重做的 Android / 平板原生工程，**与此前删除的旧 `android/`、`src/android/` WebView 包装版无关**。手机版首版 `versionName = 1.0.0`（`versionCode = 1`），包名 `music.fairy`。

## 1. 技术栈与架构分层

- 语言与构建：Kotlin 2.0.21 + AGP 8.6.1 + KSP（Room 编译）+ minSdk 26 / targetSdk 35 / compileSdk 35。
- UI：Jetpack Compose（BOM 2024.09.03）+ Material3 + Coil 图片加载。
- 播放：Media3 ExoPlayer 1.4.1 + `MediaSessionService` 后台服务（音频焦点抢占处理、耳机拔出自动暂停、通知栏媒体控制卡片、`WakeMode` 防休眠）。
- 本地持久化：Room 2.6.1（`tracks` 曲目缓存表 + `bookmarks` 收藏/历史/歌单复合主键表）+ Android Keystore 硬件密钥加密偏好（Cookie/密钥不落明文）。
- 网络与实时：
  - OkHttp 4.12.0 原生实现 MQTT 3.1.1 over WebSocket（`Sec-WebSocket-Protocol: mqtt`），4 个公共 Broker 并行连接订阅，单 Broker 故障不影响投递。
  - 断网重连：全抖动指数退避（`Backoff.fullJitterDelay`）+ 系统 `ConnectivityManager.NetworkCallback` 网络恢复/切网立即唤醒（`wakeAll`）。
  - ntfy.sh 443 HTTPS SSE 备用总线：主题哈希 `fnv1aHex32` 与桌面完全一致；大于 3200 字符自动 1600 字符分片（最多 48 片，20 秒超时重组）；连续失败 3 次熔断 5 分钟。
  - WebRTC：原生 `PeerConnectionFactory`（`io.github.webrtc-sdk:android:125.6422.07`）+ `DataChannel`（label `"tg"`，UTF-8 JSON）+ 远端 `AudioTrack` 接收播放。
  - TURN 中继：直连 `https://speed.cloudflare.com/turn-creds` 获取临时凭据并展开 UDP/TCP/TLS 独立条目，每 4 分钟自动刷新 `RTCConfiguration`，保证跨运营商与禁 UDP 校园网环境可用。
- 音源：网易云、QQ 音乐、酷狗、汽水四家 Provider（其中汽水与酷狗未登录易返回 VIP 付费/试听片段）；`resolveStream` 遇到试听（含 `freeTrialInfo`、`time` 或汽水 `size/bitrate` 推算时长明显不足 65%）或链接失效会自动触发跨源兜底：跨平台搜索候选并用与电脑端 `shared/track-match.js` 同源的置信度评分器 `TrackMatch`（阈值 78 分，自动剔除翻唱/Live/DJ/钢琴版）挑选最佳同曲，首选汽水完整流与 B站 DASH 纯音频（自动携带 B站 Referer 请求头），原曲标题、歌手与原平台中日歌词保持不变，失败 URL 自动加入黑名单重试下一候选。

## 2. 目录结构

```
mobile/
  app/src/main/kotlin/music/fairy/
    FairyApplication.kt         # 初始化通知渠道与 WebRTC PeerConnectionFactory
    MainActivity.kt             # 入口、深链 fairymusic:// 处理、通知权限申请
    FairyContainer.kt           # 应用级容器：持有 PlayerManager / TogetherManager（跨页面切换不断连）
    domain/                     # 纯 Kotlin 无 Android 依赖（可直接跑 JVM 单测）
      Models.kt                 # Track（toJson 与桌面字段一致：duration 单位秒）
      PlayQueue.kt              # 队列、插到下一首去重、顺序/循环/单曲/随机
      LyricClock.kt             # LRC 多标签解析、翻译容差匹配、二分当前行
      Backoff.kt                # 全抖动退避
      RoomReducer.kt            # 房间状态机（epoch/rev/queueRev 门控、q 队列、chat-msg/chat-history）
      TrackMatch.kt             # 与电脑端 shared/track-match.js 同源的同曲置信度评分器（跨源择优）
    transport/
      MqttPacketCodec.kt        # MQTT 3.1.1 二进制编解码与流式半包/粘包解析
      RoomCrypto.kt             # AES-256-GCM（AAD=topic、base64url 无 padding、内外 mid 一致）与 SHA-256 密码哈希
      MqttMesh.kt               # 4 Broker 冗余池 + ntfy SSE 备用 + mid 去重 + 切网唤醒
    credentials/SecureStore.kt  # Keystore AES-GCM 加密存储
    db/FairyDatabase.kt         # Room 数据库与 DAO
    providers/MusicProvider.kt  # 网易/QQ/酷狗搜索、播放链、歌词与跨源换源
    player/
      PlaybackService.kt        # Media3 后台服务（通知、媒体会话、音频焦点）
      PlayerManager.kt          # 队列、随时插歌、倍速（0.5–3.0x）、倒计时/播完本首/播完歌单定时、歌词偏移、Room 收藏歌单
    together/
      WebRtcGuestClient.kt      # 原生 WebRTC 客人：Opus 低延迟 SDP、ICE 早到队列、原地 ICE restart、DataChannel 原地重建、新旧 PC 无损交接、媒体音量路由
      TogetherManager.kt        # 房间生命周期、WiFi/Wake 锁、插歌到房主下一首（断线暂存重连补发）、歌词同步
    ui/
      Theme.kt                  # 4 套主题 token（与 contracts/theme-tokens.json 一致）、封面主色提取与淡然水彩底色
      FairyIcons.kt             # 纯矢量自绘图标
      Controls.kt               # 模糊到清晰歌词列表、曲目卡、控件上方弹窗+灰化遮罩
      Screens.kt                # 音乐搜索、一起听、我的歌单/收藏、设置
      NowPlaying.kt             # 播放页（封面/歌词/列表 + 倍速定时弹窗）
      FairyApp.kt (根目录)      # 响应式自适应骨架
  app/src/test/kotlin/music/fairy/ # JVM 单测（读取 ../../contracts/together-vectors.json 做字节级向量比对）
```

## 3. 手机 / 平板自适应断点

基于 Compose 可用宽度断点（旋转、分屏、小窗自动实时重排）：

- **Compact `< 600dp`（手机竖屏）**：底部 4 项 `NavigationBar` + 简约迷你播放条（底部留白避让导航条）；点击播放条打开全屏单栏播放页（封面/歌词/列表三态切换）。搜索结果 1 列。
- **Medium `600dp – 839dp`（大手机横屏 / 平板竖屏）**：左侧 `NavigationRail`（80dp）+ 双列内容网格 + 底部桌面式完整播放条；播放页为居中大弹窗卡片（封面信息左栏 + 歌词右栏），四周半透明遮罩。
- **Expanded `>= 840dp`（平板横屏 / 折叠屏展开）**：左侧加宽导航栏（116dp 带标题）+ 三列内容网格 + 完整桌面式播放条（封面、标题、长进度拖拽条、上下曲、倍速、队列一体排版）；播放页最大宽 980dp 左右双栏大弹窗，右侧多行模糊歌词持续展示。

## 4. 与电脑版 6.9.96 一起听互通协议

手机版作为客人（guest）可直接加入电脑端开启的一起听房间：

1. **普通房间**：MQTT topic `fairymusic/listen/v2/<6位大写房间码>`，明文字段 `{v:1, room, from:'g:GXXXXXXXX', to:'h', kind, mid}`。
2. **加密房间**：邀请链接 `fairymusic://together?room=XXXXXX&k=<48位密钥>` 或文本中的 `?k=` 参数解析密钥；topic 为 `fairymusic/listen/v3/` + `sha256("fm-topic-v3:"+room+":"+secret).take(28)`，信封 AES-256-GCM（key=`SHA256(secret UTF8)`，12 字节 IV，AAD=topic，tag 16 字节附后，base64url 无填充），外层与明文内部 `mid` 相同并做 180 秒去重。
3. **WebRTC 握手**：MQTT 发送 `kind:'offer'`（带合并 `candidates` 数组，每 2.6 秒合并重发至收到 `answer`），处理房主 `answer` / `ice` / `bye` / `busy` / `room-locked`。
4. **DataChannel**：label `"tg"` 发送 `{t:'hello', from:{id,name,uid,deviceId}, passHash}`（每 2.4s 补发最多 5 次直到 `welcome`），每 2.4s `{t:'ping', cid}` 心跳。消费 `welcome`（含 `epoch`、`state`、`queue`）、`state`、`queue`（`q` 字段）、`chat-msg`、`chat-history`。
5. **稳定性机制**（与电脑版 6.9.96 对齐）：
   - 已连接后 ICE `disconnected` 超过 8 秒触发**原地 ICE restart**（不拆会话、不停声音）；30 秒未恢复再换绑 DataChannel 或新 PC。
   - DataChannel 关闭时优先在**现有 PeerConnection 上原地创建新 DataChannel**（`tg-r-...`），12 秒未开再升级处理。
   - 换 PC 重连时采用**无损交接**：新通道 open 后延迟 1.5 秒再关闭旧 PC。
   - 房间期间持有 `PARTIAL_WAKE_LOCK` 与 `WIFI_MODE_FULL_LOW_LATENCY` 锁，熄屏听歌与保活数小时不中断。
6. **随时插歌到房主下一首**：一起听页「搜歌插歌」标签内可直接搜索自己的歌，点击「插下一首」立即向房主发送 `{t:'queue-add', id, song, next:true, pos}`；若正处于网络抖动，会自动暂存并在 `welcome` 后按序补发（对应电脑版 `tgFlushOfflineNext`）。本机播放器也支持在播放他人歌单时 `insertNext` 去重插队。

## 5. 本地构建与签名

环境要求：JDK 17、Android SDK Platform 35 与 Build-Tools 35.0.0、Gradle 8.10.2。

```powershell
$env:JAVA_HOME = '<JDK17 路径>'
$env:ANDROID_HOME = '<Android SDK 路径>'
# 在 mobile/local.properties 中写入 sdk.dir=<转义后的 SDK 路径>
gradle :app:testDebugUnitTest :app:assembleRelease
# 使用 apksigner 签名（密钥文件不进 git）：
apksigner sign --ks <keystore 路径> --ks-key-alias fairymusic --ks-pass pass:... --key-pass pass:... app-release-unsigned.apk
apksigner verify --verbose <签名后的 apk>
```

## 6. 首版能力边界说明（诚实范围）

- **加入电脑端房间（作为听众）**：完整支持接收房主 WebRTC 实时音频、同步播放/进度/歌词（模糊到清晰展示，点击可请求 seek）、聊天、向房主点歌插到下一首。
- **手机端本机音乐播放**：独立完整可用（搜索三家音源、自动跨源、收藏、歌单、历史、倍速、三种定时、后台通知控制）。
- **手机端「自己当房主开房间」**：首版未包含 Android `MediaProjection` 系统内录授权与采集链路，也未在 UI 开放「手机开房当房主」入口，避免其他端连上后听不到手机内录声音；如需手机开房实时内录共享，可在下一版加 `MediaProjection` + `AudioPlaybackCapture`（Android 10+）并复用同一套房间协议作为房主端。
- **局域网模式滑块**：UI 保留「云端跨网 / 局域网」滑块外观，首版手机端云端完整可用，局域网项给出明确文字提示（不伪装已完成局域网发现）。电脑端云端/局域网与开关均已具备。
