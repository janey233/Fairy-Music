# Fairy Music · Android

以桌面端 Fairy Music 为模板的手机 / 平板端：Android WebView 承载界面，原生 Java 宿主负责网络请求、本地音乐扫描、原生音频引擎播放（MediaCodec + 独立轻量解码库 + AudioTrack）、歌曲下载、一起听音频采集、平台账号凭证存储与官方登录 WebView、MediaSession 与后台通知，不依赖 Gradle、AndroidX、Kotlin 或 ExoPlayer。

安装包：`dist/android/FairyMusic-Android-v2.14.0.apk`（约 3.0 MB，minSdk 26 / Android 8.0+，targetSdk 35，versionCode 25）。

## 功能

- **界面与主题**：玻璃风格 / 扁平风 × 深色 / 浅色 / 跟随系统；6 套预设主题色 + 自定义取色与最近色卡（最多 6 个，自动去重，实时预览）；封面形态支持黑胶唱片、圆角封面、圆形封面、全屏封面、动态 MV 封面 5 种；歌词字号与中文翻译开关；封面光晕、歌词呼吸、歌词页频谱可独立开关。
- **v1.7 排版与拟物唱片**：参考 NeriPlayer 改为悬浮胶囊玻璃底栏（选中项为滑动胶囊底色）、悬浮迷你播放器胶囊、播放页大封面 + 左对齐标题 / 歌手、底部胶囊操作栏与缓慢漂移的流体色块背景；黑胶唱片与唱臂升级为桌面端 v5.62 同款：细密声槽、片芯压环、缎面反光、5.6s 匀速旋转、金属渐变 SVG 唱臂（暂停停在 -18° 支架，播放落到 +10° 并带 5.6s 循迹微摆、支架与投影淡入淡出），减弱动态时自动停用旋转与摆动。
- **v1.8 默认无封面与宽屏布局（v2.8 起统一称「横屏模式」）**：
  - 无封面占位图与桌面端 `renderer/js/util.js` 完全一致（200×200 渐变底 + 双音符，音符几何居中）；列表行、播放条、播放页与封面加载失败兜底统一使用同一套 `setCoverImg` 逻辑，黑胶旋转时不再出现偏移。
  - 宽屏（CSS 断点 ≥ 760px）自动切换平板布局：左侧导航栏（≥ 1100px 展开 192px，窄屏收起为 72px 图标栏，含首页 / 搜索 / 我的 / 深浅色 / 设置）、底部桌面式播放条（封面 / 歌名歌手 / 播放模式 / 上一首 / 播放 / 下一首 / 队列 / 可拖动进度 / 收藏 / 音量 / 更多）、每日推荐与歌单多列网格、搜索框居中加宽、操作菜单双列卡片。
  - 平板弹层改为居中圆角面板，禁用手机端下拉拖动；播放页改为双栏布局（左侧拟物黑胶 + 标题 / 进度 / 控制，右侧大号左对齐高亮歌词），打开播放页时隐藏侧栏与底部播放条。
  - 宽屏横屏布局支持横竖屏旋转与分屏（`resizeableActivity=true`）；v2.8 起手机横屏也会进入该模式，手机竖屏保持原有底部导航 / 迷你胶囊交互。宽屏布局禁用舞台左右翻页手势，避免与双栏布局冲突。
- **v1.9 播放记忆与平板完善**：
  - 播放记忆 / 继续收听：自动记住队列、当前曲目、播放位置、时长与播放模式（最多 150 首，30 天有效），切到后台或退出时写入；重新打开应用不自动外放，首页显示「继续收听」卡片（封面、歌名歌手、上次进度与进度条），点一下或点迷你播放器即可从上次位置续播；已下载歌曲恢复后仍可离线播放。主动停止播放或清空队列会清除记忆。
  - 平板侧栏新增「正在播放」入口：窄平板显示封面缩略与播放状态圆点，宽平板显示封面、文字与播放律动指示条，点击直接打开双栏播放页；无歌曲时轻提示先选一首歌。
  - 宽平板（≥ 1100px）设置面板改为双栏排布，减少滚动距离；手机与窄平板保持单栏。
- **v2.0 桌面功能移植**：
  - 搜索四分类：歌曲 / 歌手 / 专辑 / 歌单。网易云四类全开；QQ 音乐支持歌曲与歌手（专辑 / 歌单置灰提示不支持）；酷狗支持歌曲、歌手与歌单。搜索结果按平台能力自适应，清空搜索同步复位；歌手卡片为圆形头像网格（手机 2 列 / 平板 4 列），公开歌单卡片带歌单徽标与播放量角标。
  - 歌手与歌单详情：歌手详情支持「热门歌曲 / 最新发行」排序切换、播放全部与歌曲列表；公开歌单详情展示封面、创建者、歌曲数与描述，自动分块补齐歌曲（最多 300 首），含加载骨架、错误重试与播放全部。修复网易云歌单 `creator` 对象导致的 `[object Object]` 显示问题。
  - 歌曲评论：支持网易云、QQ 音乐、酷狗音乐，播放页「更多 → 歌曲评论」进入；热门 / 全部双 Tab（无热门自动切到全部）、分页「加载更多」、5 分钟缓存与错误重试。
  - 全屏封面与动态 MV 封面：新增「全屏」封面形态；「MV 封面」自动在 B 站检索当前歌曲的匹配 MV（排除教学 / 翻唱合集等干扰项，缓存 30 分钟），封面区域直接播放视频并显示 MV 徽标，无匹配或加载失败时降级为呼吸动效，播放 / 暂停 / 切换封面或歌词页时同步视频状态。
  - 自定义主题色：在 6 套预设旁新增取色器与最近使用的色卡，选色实时预览、保存后持久化，最近色卡支持点击应用并置顶。
- **v2.1 资料、更新与管理**：
  - 个人资料卡：点击「我的」头像进入资料弹层，可从默认图标与 12 个 emoji 中更换头像、修改昵称；资料仅保存在本机，非法头像值加载时自动回退为默认图标。
  - 关于与更新：「我的 → 关于与更新」改为独立弹层，打开时读取 GitHub 最新 Release 并与当前版本比较；优先解析 APK 文件名中的安卓版本（如 `FairyMusic-Android-v2.3.0.apk`），避免被桌面端 `v5.x` Release 标签误判；有新版本时可打开发布页或直接调起 APK 下载链接，失败时提供重试。
  - 下载管理新增「清空已完成」：仅在「已完成」分类且有记录时显示，二次确认后调用原生 `clearDone` 删除已完成记录与本地文件；修复原生下载 Referer 按歌曲平台（网易云 / QQ / 酷狗）设置，以及取消与落盘并发时残留「已完成」记录的问题。
  - 搜索历史支持单条删除（每个历史词右侧 ×）与一键清空。
- **v2.2 分平台音质与本地歌曲匹配**：
  - 分平台音质设置：设置「音质与下载」内按网易云 / QQ 音乐 / 酷狗音乐三个平台，分别设置「在线播放音质」与「下载音质」（标准 128k / 较高 192k / 极高 320k），右上角实时显示当前平台的在线与下载档位；旧版本单一 `quality` 设置升级时自动迁移为三平台初始音质。
  - 解析链路按平台与用途取音质：网易云 enhance 接口按 `br` 请求；QQ 音乐 320k 走 `M800 → C400 → M500`、192k 走 `C400 → M500`、128k 走 `M500`；酷狗仅 320k 才使用高品哈希；下载使用独立的下载音质并写入下载记录，原生播放队列为每首歌带上 `br`，切歌与自动下一首也按对应音质解析。
  - 本地歌曲自动匹配歌词与封面：播放或恢复本地歌曲时，用「歌名 + 歌手」在网易云检索候选（标题括号后缀不参与比较），未命中自动回退 QQ 音乐；按歌名相似度、歌手与时长综合评分并设置阈值，过滤无关结果避免串歌；匹配成功后自动加载 LRC 歌词并补齐缺失的在线封面，结果持久化到本机（最多 300 条，重载后直接复用）。
  - 本地歌曲「更多」菜单新增「重新匹配歌词与封面」，可手动重新检索并重新加载歌词；本地歌曲不再显示无意义的「下载当前歌曲」项；无匹配或加载失败时给出明确提示并保留重试入口。
- **v2.3 桌面小组件、歌曲操作与本地工具**：
  - 桌面小组件（4×2）：在桌面添加后显示当前歌曲封面（圆角裁切）、歌名、歌手与进度条，提供上一首 / 播放暂停 / 下一首；未播放时显示「Fairy Music · 在手机上继续听歌」，点击组件打开应用；播放服务存活时按钮可直接控制播放，服务未运行时点击打开应用；播放中每约 10 秒刷新进度；设置页新增「添加桌面小组件」入口，调用系统固定组件面板（Android 8.0+）。
  - 任意歌曲操作面板：搜索、歌单、本地音乐、队列等所有歌曲行新增「…」更多按钮，打开歌曲操作面板，可「下一首播放」「加入播放队列」「加入歌单」「喜欢 / 取消喜欢」「重新匹配歌词与封面」（本地歌曲）与「歌曲信息」；来源覆盖在线搜索、公开歌单、自建歌单与播放队列。
  - 播放队列管理：队列弹层每首歌带移除按钮（一起听听众端禁用队列编辑），可移除当前曲目（自动播放队列中下一首）、移除最后一首（停止播放并清空）或清空队列；「下一首播放」插入当前歌曲之后，已存在时移动到对应位置；「加入播放队列」追加到末尾并去重。队列变化通过原生 `setQueue` 同步，当前曲目未变化时只更新队列与索引，不重启 `MediaPlayer`。
  - 本地音乐搜索与排序：本地音乐列表顶部新增搜索框（按歌名 / 歌手 / 专辑过滤，输入时保留焦点）与「默认 / 歌名 / 歌手 / 时长」分段排序（歌名、歌手按中文排序规则，时长降序），实时显示匹配数量；无结果时给出空态提示；重新打开本地列表时自动重置搜索与排序。
  - 歌词时间校准：设置页新增「歌词时间校准」滑块（-2.0s 至 +2.0s，步进 0.1s），正值使歌词延后，拖动时实时预览高亮行，松手保存。
- **v2.4 手机端一起听房主**：
  - 创建房间：一起听空闲面板分为「我是房主 · 创建房间」与「我是听众 · 输入房间码加入」；创建时先申请录音权限，再弹出系统「录制或投射」授权，授权通过后生成 6 位房间码并进入房主面板（房间码一键复制、实时共享状态、当前播放卡片、成员列表、房间设置与房间歌单）；拒绝授权、系统版本低于 Android 10 或采集启动失败时给出明确中文提示并清理。
  - 原生音频采集：`TogetherCaptureService`（`mediaProjection` 前台服务）使用 `AudioPlaybackCaptureConfiguration` + `AudioRecord` 采集本机播放输出（48kHz 16bit，立体声优先、不可用时单声道并上混为立体声），经 `127.0.0.1` 随机端口上的分块 HTTP `/capture.pcm` 推送到 WebView；WebView 用 `AudioContext(48000)` + `ScriptProcessor` 转为 `MediaStream` 交给 WebRTC 发送，超过约 0.55s 的积压会丢弃最旧分片以保持实时；分享期间通知栏常驻「Fairy Music · 一起听」。
  - 双信令：同时启动 PeerJS 直连（房间 ID `fairylisten-v1-<房间码>`）与 MQTT 备用信令房间；PeerJS 不可用或房间码冲突（`unavailable-id`）时自动切换备用线路或换码重试；PeerJS 通话与 MQTT 备用会话统一用 `togetherLowLatencySdp`（`ptime=10` / `maxaveragebitrate=160000`）与 48k 采样发送采集音频。
  - 房主控制：房主可暂停 / 播放 / 切歌 / 在房间歌单点歌；听众可发 `toggle / play / pause / seek / next / prev / playAt` 指令（70ms 节流）；三个房间开关「成员可控制播放」「共享房间歌单」「成员进出自动暂停」，关闭成员控制时回 `denied`，关闭歌单共享时队列消息 `share=false`；队列变化在 1.2s 节流后推送给听众，播放状态每 400ms 广播并在本地播放变化时立即补发。
  - 清理与容错：退出房间、关闭房间或采集流被系统中断时自动关闭 PeerJS、MQTT 会话、所有 WebRTC 连接并停止原生采集服务；采集流中断会提示并回到空闲面板，本地播放不中断。
- **v2.5 平台账号与触控优先（平板修复）**：
  - 平板模式修复：隐藏的播放页子面板不再以 `visibility:visible; pointer-events:auto` 覆盖主界面，平板布局下可正常触摸滚动、点击与滑动切页；播放页关闭后彻底不拦截主界面。
  - 平台账号绑定：首页新增网易云 / QQ 音乐 / 酷狗音乐三个账号入口，「我的 → 平台账号」与「设置 → 平台账号绑定」同步可达；应用内原生 WebView 官方登录页 + Cookie 自动读取（platformLogin 桥），或手动粘贴 Cookie 绑定；凭证存于原生 SharedPreferences（`fairy_platform_accounts`），HTTP / 在线解析 / QQ 解析（UIN）/ 下载 / 播放全链路自动携带 Cookie；网易云支持读取个人资料与「我的网易云歌单」，绑定面板可查看、点击打开歌单、解除绑定。
  - 手机操作逻辑：原生上报导航方式（三键 / 双键 / 手势，Android 10+ 读取 `navigation_mode`）、宽高 / 平板标记与系统栏 / 输入法安全区；触摸后自动切换触控输入模式；支持主视图左右滑切页、左边缘右滑返回、弹层下滑关闭、播放页下滑收起（平板）/ 上滑收起（手机）、双击播放暂停与触感反馈；设置内新增手势与触感开关，并展示当前识别到的导航方式与适配说明。
  - 平板触屏化与窄屏适配：平板侧栏热区增大、主页面提供明确返回入口、弹层 30px 大圆角 + 拖拽把手 + 可触摸滚动；≤359dp 窄屏下首页平台账号胶囊与账号面板压缩排版，平台名与绑定状态不折行。
- **v2.6 竖屏紧凑化与设置导航**：
  - 手机竖屏（≤759dp）重做尺寸体系：顶栏、首页搜索、每日推荐、电台、榜单、最近播放、歌曲行、歌单网格、菜单行、迷你播放条与底部导航整体收紧；320px 极窄屏首页与设置不溢出、不裁切。
  - 设置页顶部新增「外观 / 歌词 / 播放 / 系统」四分类导航，内容整合为四张分区卡片；点击平滑滚动到位，手动滚动自动高亮，重开设置回到顶部；全部旧设置控件 id 保留。
  - 歌词中文翻译字号：手机 12.5px → 18.5px（约 +48%），平板 13.5px → 20px。
- **v2.7 网易云 App 扫码登录与播放提示修复**：
  - 网易云 App 扫码登录：账号面板网易云主入口改为「App 扫码登录」，原生实现网易云 weapi（AES-128-CBC 双层 + RSA）调用 `/login/qrcode/unikey` 生成真实二维码并轮询 `/login/qrcode/client/login`：等待扫码（801）/ 已扫码待确认（802，显示昵称并覆盖蒙层）/ 已确认（803，保存 Cookie 并刷新昵称与个人歌单）/ 已过期（800，可点击刷新）/ 风控（8821，给出说明并可一键改用官方网页登录）。
  - 同一台手机扫码：支持「保存二维码到相册」（Android 10+ 写入 Pictures/Fairy Music，按文件头保存 PNG 或 GIF）、「打开网易云音乐」（优先按包名 `com.netease.cloudmusic` 拉起，未安装回退官方 scheme）、「改用网页登录」；从网易云返回应用后自动继续轮询。
  - 保留官方网页登录（应用内 WebView 读取 Cookie）、Cookie 手动绑定与解除绑定作为兜底。
  - 未登录 / 会员 / 试听歌曲提示：网易云在线播放统一交给原生解析地址（修复 Android `optString("url")` 把 JSON null 读成 `"null"` 字符串以及前端回退失效外链的问题）；会员 / 登录受限歌曲不再静默连跳，直接停在当前曲目并提示「该歌曲需要会员或登录」，弹出「需要登录网易云音乐」引导，点「去绑定账号」直接打开账号面板并进入扫码登录；试听片段（30 / 45 秒，按接口 `freeTrialInfo.end` 显示）播放开始时提示一次「当前为 N 秒试听 · 在账号绑定里登录网易云可听完整版」。
  - 扫码面板布局：手机上下堆叠、横屏左右横排，320px 极窄屏不横向溢出，二维码关闭按钮触控热区 32px。
- **v2.8 横屏模式（手机横屏也可开启）**：
  - 原「平板模式」统一更名为「横屏模式」：设置 → 系统 → 操作与导航新增「屏幕布局」实时显示「横屏模式 / 竖屏模式」与说明；界面提示文案、导航语义、CSS/JS 注释与布局标记（`data-layout="landscape"`）同步更新。
  - 解除手机强制竖屏：原生 `MainActivity` 改为 `SCREEN_ORIENTATION_SENSOR` 跟随重力传感器，即使系统关闭自动旋转，手机横过来也会自动进入横屏模式，竖回来自动恢复竖屏手机布局；`onConfigurationChanged` 在布局稳定前后通知 Web 层重新同步布局与安全区，Web 层同时监听 orientation 媒体查询、`resize`、`orientationchange` 与 `screen.orientation.change`。
  - 横屏模式不再依赖宽度阈值：只要视口为横屏（`orientation: landscape`）即启用左侧导航、底部播放条与双栏播放页；平板竖屏恢复紧凑手机竖屏布局。窄屏手机横屏（<760px）推荐 4 列、搜索 3 列、侧栏更窄，避免横向溢出。
  - 低高度横屏专项适配（≤520dp、≤360dp 两档）：侧栏收紧并在 320dp 高度完整显示设置入口，底部播放条高 58dp，弹层居中在侧栏右侧内容区并避开侧栏，播放页压缩顶部 / 控制区并保留 42vh / 34vh 黑胶唱片、进度条、播放控制与操作栏全部可见；歌词 19px、中文翻译 18px 保持大号。
  - 实测：Electron 渲染测试 27 项全部通过（竖屏手机 390×844、横屏手机 800×360 / 640×360 / 568×320、平板横竖屏）；MuMu 模拟器（Android 12）安装 v2.8.0 真实 APK，验证手机竖屏 → 横屏模式 → 设置弹层 → 双栏播放页 → 旋转回竖屏全链路正常。
- **v2.9 分享歌曲**：
  - 播放页「更多」面板与队列歌曲操作面板新增「分享歌曲」，自动生成包含歌名、歌手与歌曲链接的分享文案；优先调用安卓原生 `shareText` 桥接弹出系统分享面板，原生不可用时回退到 `navigator.share` 或复制文案并提示。
  - 已在 MuMu 模拟器（Android 12）实测竖屏与横屏两种布局：两个入口均成功发出 `android.intent.action.SEND`（`text/plain`）并交给系统 Chooser。
- **v2.10 一起听增强（听众 DJ 与允许听众播放自己的歌）**：
  - 房间新增「允许听众播放自己的歌」开关：听众可暂停房主歌曲并播放本机队列自己的音乐，房主和其他听众同步看到 DJ 歌名与歌单并可点播切歌；听众结束自己的播放或暂停后自动回到房主歌曲。
  - 听众 DJ 状态同步、切歌 / 暂停 / 播放转发与恢复房主播放；备用线路短时保留信令通道，使用低延迟 SDP 与 10ms 帧长。
- **v2.11 一起听弱网稳定性、听众 DJ 歌单共享与 Material You 系统取色**：
  - 弱网操作确认：听众播放 / 暂停 / 拖动 / 点歌改为带唯一 id 的可靠指令，界面先乐观更新，1800ms 未确认自动重发同一指令（最多 5 次 / 8.5 秒）；超时回滚到房主权威状态并提示「操作没有送达房主，正在重新同步」，随后发 sync-req 重新同步；房主按指令 id 去重并回 cmd-ack，关闭成员控制时回带 id 的 denied。
  - 静默看门狗：听众超过 4.5 秒没有收到房主快照时主动发 sync-req；房主对 16 秒无心跳的幽灵听众自动移出并提示连接超时，听众停止 / 结束时用 DJ 代次忽略陈旧 dj-state，并修复广播自激环路与空房间定时器常驻。
  - 听众 DJ 歌单共享：DJ 首帧与歌单变化时把本机队列（最多 200 首，受房间歌单共享开关控制）随 dj-state 发给房主与全房间，房主与听众在「一起听」房间歌单里直接看到「某歌手的歌单」并点播切歌（房主转发 playAt 并校验索引）。
  - Material You 动态取色：Android 12+ 在设置 → 外观 → 主题色首位新增「跟随系统壁纸取色」（M 渐变图标），原生读取系统 accent1 / accent2 的深浅主色并随深浅色模式自动切换，所有强调色同步跟随；Android 12 以下或系统不支持时置灰并提示，点击选择前自动刷新壁纸取色。
- **v2.12 排版审美升级、首页栏目自定义与播放倍速**：
  - 参考网易云音乐与 NeriPlayer 重排手机竖屏：顶栏更轻、日期胶囊、分区标题收起冗长副标题、每日推荐改为 104px 大封面横滑并强化前三名角标、心动电波改为强调色渐变卡、精选榜单与最近播放更紧凑；播放页增加背景强调色光晕与 5px 进度条；弹层与设置字号整体提升。
  - 搜索页热搜改为「排名 + 词」两列榜单（横屏四列）；「我的」页更名为「我的音乐」，新增最近播放 / 本地音乐 / 下载管理 / 心动电波四宫格快捷入口，平台账号收成三列紧凑横条并补齐浅色玻璃主题配色。
  - 首页栏目自定义：首页右上角「栏目」打开弹层，可独立开关平台账号、每日推荐、心动电波、精选榜单、最近播放五个栏目并恢复默认，设置保存在本机。
  - 播放倍速：播放页「更多」新增 0.75x / 1.0x / 1.25x / 1.5x / 2.0x 五档倍速，原生 `PlaybackService` 通过 `PlaybackParams` 变速保持音高；播放页音质 / 倍速标签同步显示，一起听跟随他人 DJ 时锁定倍速并给出提示。
  - 兼容性清理：移除样式中的 `color-mix()`，旧版 Android WebView（低于 Chrome 111）下心动电波渐变、排名角标、平台图标与账号卡片配色不再失效。
- **v2.14 原生音频引擎（移除 FFmpeg）**：
  - 本地音乐播放从 MediaPlayer 切换为统一 `AudioEngine`：优先 `MediaExtractor + MediaCodec` 原生解码，原生不支持的母带格式走 `libfairy_codecs.so` 独立解码库；音频输出走 `AudioTrack`（16bit / API 31+ 24bit packed / 32bit，低延迟模式与 USB 设备偏好路由）。
  - 独立解码库已内置 DSF、DFF（自研解复用 + 4 阶 CIC 整数抽取到 176.4k/88.2k/44.1k PCM）、APE（Monkey's Audio 13.73）、WavPack（5.9.0）、ALAC（Apple ALACDecoder + 极简 MP4/M4A demux），`arm64-v8a` 与 `x86_64` 双 ABI 随 APK 打包。
  - 修复播放中拖动进度偶发触发 `MediaCodec` 解码失败的问题：seek 请求改由解码线程串行执行，并对输入/输出 buffer 增加空值保护。
  - 本地播放不再依赖外部转码进程，FFmpeg 相关文件与脚本已全部移除。
- **v2.13 设备监听**：播放页设备胶囊与设置页「正在使用设备」卡片，2500ms 轮询切换蓝牙 / USB 声卡 / 手机扬声器。
- **首页**：基于网易云公开曲库的每日推荐（热歌榜 3778678，30 首）、心动电波随机播放、精选榜单（新歌榜、飙升榜）、最近播放；榜单带本地缓存与离线兜底。
- **多平台搜索（v1.5，v2.0 扩展）**：搜索页可切换「网易云 / QQ 音乐 / 酷狗音乐」三个公开曲库，结果带平台标签，并可按歌曲 / 歌手 / 专辑 / 歌单分类查看。
  - 网易云：歌曲、歌手、专辑、歌单四类搜索（综合 / 最新 / 曲目多排序）、专辑详情、歌手详情、歌单详情与歌曲评论。
  - QQ 音乐：优先走完整搜索接口，接口限流或返回 500 时自动回退到「搜索联想 + 单曲详情」通道，补齐封面、时长、media_mid 与付费标识；支持歌手搜索与歌手详情、歌曲评论。
  - 酷狗音乐：公开搜索接口，自动选择合适的哈希与封面尺寸，去掉 `{size}` 占位符；支持歌手与歌单搜索、歌手详情、歌单详情与歌曲评论。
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
- **一起听（房主 / 听众，v2.4）**：在「我的」、设置或播放页更多里打开。听众端输入电脑端或安卓端 6 位房间码加入，通过 PeerJS WebRTC 同步房主的歌曲、进度、歌词与实时音频，主信令不可用时自动切换 MQTT 备用信令（仅交换 SDP / ICE，媒体与播控仍走 WebRTC），支持暂停、切歌、拖动进度（指令发回房主），断线自动重连；房主端（Android 10+）可自己创建房间，采集本机播放声音共享给房间听众并同步状态与队列，房间内提供成员控制、歌单共享与成员进出自动暂停三个开关。
- **我的歌**：我喜欢的音乐、最近播放、自建歌单（新建、重命名、删除、移除歌曲、播放全部）、本地音乐扫描。
- **后台播放**：`PlaybackService` 前台服务 + MediaStyle 通知 + MediaSession（锁屏 / 通知栏 / 耳机按键上一首、暂停、下一首）；本地文件走 `AudioEngine` 原生解码与 `AudioTrack` 输出，在线流媒体保留流式播放；通知栏显示封面与实时进度，处理音频焦点与耳机拔出。
- **系统集成**：状态栏 / 导航栏留白适配、返回键逐级处理（弹窗 → 弹层 → 播放页 → 搜索清空 → 回首页 → 退到后台）、深浅色同步状态栏图标、震动反馈。

## 尚未移植与已知限制

- 汽水音乐需要外部签名服务和账号 token，暂未匿名接入；YouTube Music / Spotify 等账号平台也未接入。
- 各平台个人歌单同步与 VIP / 付费歌曲播放：网易云已支持官方网页登录与 App 扫码登录，QQ 音乐 / 酷狗支持官方网页或 Cookie 绑定；未登录时会员曲目会提示需要会员或登录，试听曲目会标明试听时长。真实扫码确认登录依赖手机网易云 App，若线上触发风控（8821）请改用官方网页登录。
- 桌面专属能力不在手机端照搬：WASAPI / ASIO / 多声道输出、桌面歌词、Windows 桌面悬浮窗、系统托盘、全局快捷键、文件关联、超级性能模式（安卓端另提供桌面小组件）。
- 音频输出限制：公开 `AudioTrack` 不提供可保证的独占混音旁路，`AudioCapabilitiesProbe.supportsExclusive=false`，当前以低延迟共享直出 + USB 偏好路由为准；原生 DSD 公共 API 不可用，DSF/DFF 统一走整数抽取 PCM；`armeabi-v7a` 未构建，仅支持 64 位 ARM 与 x86_64。
- 一起听房主需要 Android 10 及以上系统（系统 `AudioPlaybackCapture` 限制），且部分定制系统可能限制应用采集自身播放输出；不支持的设备仍可作为听众加入房间。B 站内嵌播放器在部分 WebView 机型上可能受内核限制，可点「在浏览器打开」。

## 目录结构

```
android/
├─ app/src/main/
│  ├─ AndroidManifest.xml
│  ├─ java/com/fairy/music/
│  │  ├─ FairyApp.java          # Application 入口
│  │  ├─ FairyWidgetProvider.java # 桌面小组件（4×2 封面 / 进度 / 控制）
│  │  ├─ MainActivity.java      # 全屏 WebView、资源拦截、原生桥（含 togetherCapture 授权桥）
│  │  ├─ PlaybackService.java   # AudioEngine + MediaSession + 前台通知 + 多平台地址解析 + 小组件状态同步
│  │  ├─ audio/                 # v7 音频引擎：解码器/输出抽象、MediaCodec、JNI、AudioTrack、路径判定
│  │  └─ TogetherCaptureService.java # 一起听音频采集：房主共享本机 / 听众播放自己的歌 + 127.0.0.1 PCM 流
│  ├─ cpp/                      # fairy_codecs.cpp（DSF/DFF/WavPack/APE/ALAC）与 third_party 源码
│  ├─ jniLibs/                  # arm64-v8a / x86_64 libfairy_codecs.so
│  ├─ res/                      # 主题、颜色、字符串、通知、启动图标、小组件布局与 drawable
│  └─ assets/www/               # index.html / styles.css / app.js / peerjs.min.js / tg-signal.js / vendor/qrcode.js / app-icon.png
├─ native/build-codecs.ps1      # NDK 构建独立解码库（默认 arm64-v8a,x86_64）
├─ keystore/fairy-music.keystore
└─ build-apk.ps1                # 手动构建链（aapt2 / javac / d8 / zipalign / apksigner），默认 2.14.0 / 25
```

## 架构

- WebView 通过 `shouldInterceptRequest` 将 `https://fairy.local/...` 映射到 `assets/www/...`，为页面提供稳定安全上下文与 localStorage。
- 前端通过 `window.FairyNative` 调用原生桥：
  - 同步：`sync('playerState' | 'volume' | 'hasAudioPermission' | 'device' | 'downloads' | 'networkInfo' | 'systemPalette' | 'audioRoute')`（`playerState` 含 `lastError`、`preview`、`previewEnd` 与 v2.12 `speed`；`networkInfo` 返回 `connected/wifi/cellular/ethernet/vpn/metered/type`；`device` 返回 `version: 2.14.0`、`widthDp`、`heightDp`、`tablet` 等字段；`audioRoute`（v2.13）返回当前音频输出设备 `kind / kindLabel / product / name / type`；`systemPalette`（v2.11）返回 `supported/dark/light/dark2/light2`，Android 12+ 读取系统壁纸主色）
  - 异步：`call(method, args)`，支持 `http`、`turnCreds`、`scanLocal`、`localCover`、`requestAudioPermission`、`requestNotifications`、`player`（含 `sleep` 定时指令与 `setQueue` 队列同步）、`audioFx`、`volumeSet`、`download`（start / cancel / remove / clearDone）、`setUi`、`toast`、`vibrate`、`openUrl`、`requestPinWidget`（请求系统添加桌面小组件）、`platformLogin`（官方登录 WebView 读取 Cookie）、`neteaseLogin`（v2.7：`start / poll / openApp / saveQr`，扫码登录与保存二维码到相册）、`shareText`（v2.9：`{ title, text }` 调起系统分享面板）、`togetherCapture`（`prepare / stop / status`，请求录音权限与 MediaProjection 授权并启动 / 停止采集服务，返回本地 PCM 流端口）
- 一起听房主采集链路：`MainActivity.togetherCapture(prepare)` 在 UI 线程检查 Android 10+、申请 `RECORD_AUDIO`，再调 `MediaProjectionManager.createScreenCaptureIntent()`；`TogetherCaptureService` 以 `mediaProjection` 前台服务类型启动，注册 `MediaProjection.Callback`，用 `AudioPlaybackCaptureConfiguration` 匹配 `USAGE_MEDIA / USAGE_GAME / USAGE_UNKNOWN` 构建 48kHz 16bit `AudioRecord`，采集线程（`THREAD_PRIORITY_URGENT_AUDIO`）每 20ms 广播分片到 `127.0.0.1` 随机端口上的 `/capture.pcm` 分块 HTTP 流（带 CORS 与 `Access-Control-Allow-Private-Network: true`，客户端队列 80 片满时丢弃最旧分片）；前端 `AudioContext` + `ScriptProcessor` 读取该流生成 `MediaStream` 供 PeerJS / MQTT 会话发送，采集流 EOF 时自动退出房间。
- `PlaybackService` 本地文件（`file://` 或 `content://`）走 `AudioEngine`：优先 `MediaCodecAudioDecoder`，失败或格式不受支持时由 `NativeCodecDecoder` 经 JNI 调用 `libfairy_codecs.so`（DSF/DFF/APE/WavPack/ALAC）；输出走 `AudioTrackOutput`，使用 `USAGE_MEDIA / CONTENT_TYPE_MUSIC`，Android 10+ 设置 `ALLOW_CAPTURE_BY_ALL` 使本应用输出可被一起听采集。在线流媒体仍由 `MediaPlayer` 播放并应用相同的音频属性。
- 桌面小组件：`PlaybackService` 在发布播放状态、切歌、停止与每约 10 秒进度刷新时调用 `FairyWidgetProvider.sync()`，把状态写入 `fairy_widget` SharedPreferences，并将封面圆角裁切缓存为 `filesDir/widget_cover.png`；小组件按钮通过服务 Intent 控制上一首 / 播放暂停 / 下一首，服务未存活时点击打开应用。
- 音效使用系统 `Equalizer` / `BassBoost` / `Virtualizer` / `LoudnessEnhancer`，参数保存在 `fairy_fx` SharedPreferences；初始化在后台线程完成，音频焦点恢复后重新绑定。
- 网络请求统一走原生 `HttpURLConnection`（4 线程池），避免 WebView CORS / Referer 差异；封面等图片由 WebView 直接加载。
- 本地音乐使用 MediaStore 查询（`IS_MUSIC != 0` 且时长 ≥ 15 秒，最多 2500 首），封面优先读取专辑封面，失败时读取音频内嵌封面并压缩为 JPEG。
- 播放状态由前端每 450ms 轮询原生 `getStateJson()`，原生自动切歌、错误序号与通知栏控制会同步回界面。
- 在线队列会把 `source / mid / mediaMid / hash / hqHash / br` 传给原生 `PlaybackService`；QQ 音乐 / 酷狗由前端预解析当前曲目地址，网易云在线播放（含试听与会员判断）交给原生解析，其余曲目在原生切歌时后台解析；原生遇到空 URL、会员 / 登录受限或试听片段时写入准确的 `lastError / preview / previewEnd`。

## 构建

需要 Windows、PowerShell 7、JDK 17（含 javac / jar / keytool），以及 Android build-tools 与 `android-35` 平台包。

脚本默认工具路径：

- SDK：`C:\Users\y\.tools\android-manual`
- build-tools：`...\bt\android-15`
- 平台：`...\plat\android-35\android.jar`

```powershell
$env:JAVA_HOME = "C:\Users\y\.tools\jdk17\extract\jdk-17.0.21.1+2"
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"
pwsh -File .\android\build-apk.ps1 -VersionName 2.14.0 -VersionCode 25 -JdkBin "$env:JAVA_HOME\bin"
```

不传版本参数时脚本默认构建 `2.14.0 / VersionCode 25`。`d8` 依赖 `JAVA_HOME` 来定位 JDK 工具，构建前请同时设置环境变量。

仓库已包含预编译的 `arm64-v8a` 与 `x86_64` `libfairy_codecs.so`，普通构建直接打包即可。修改 `cpp/` 或 `third_party/` 后需先安装 NDK（r27+）并重新生成：

```powershell
pwsh -File .\android\native\build-codecs.ps1 -Ndk "$env:TEMP\android_ndk_r27c\android-ndk-r27c"
```

可选参数：`-SdkDir`、`-BuildToolsDir`、`-AndroidJar`、`-JdkBin`、`-KeyStore`、`-KeyAlias`、`-KeyStorePass`、`-GenerateNewKeystore`。

构建流程：aapt2 compile → aapt2 link → javac（`--release 8`）→ jar → d8 → 写入 `classes.dex` 与 `assets/www/*`（ZIP 条目强制使用正斜杠）→ zipalign → apksigner v1/v2 签名 → 证书指纹校验并输出到 `dist/android/FairyMusic-Android-v<版本>.apk`。

> 注意：在 Windows 上直接把 `assets` 交给 `aapt2 link -A` 可能生成带反斜杠的 ZIP 条目，导致 WebView 请求 `https://fairy.local/index.html` 返回 404。构建脚本已改为手动写入 `assets/www/...` 并校验条目路径，请勿删除该步骤。

签名口令读取优先级：`-KeyStorePass` 参数 > 环境变量 `FAIRY_KS_PASS` > 本地不入库的 `android/signing.local.json`（字段 `storePassword` / `keyPassword` / `keyAlias`）> 交互式终端安全输入。非交互环境缺少口令会直接报错，不再使用默认密码。`*.keystore`、`*.jks`、`android/keystore/`、`signing.local.json` 已在 `.gitignore` 中忽略，严禁提交。

签名密钥位于 `android/keystore/fairy-music.keystore`（alias `fairymusic`）。若密钥文件不存在，脚本默认报错退出以防止静默生成新密钥造成覆盖安装签名冲突；仅在确认首次创建时才显式传 `-GenerateNewKeystore`。签名后会执行 `apksigner verify --print-certs`，证书 SHA-256 必须与仓库内的 `android/signing-cert.sha256` 完全一致，否则立即删除 APK 并报错退出。

## 安装与权限

- 将 `dist/android/FairyMusic-Android-v2.14.0.apk` 传到手机或平板覆盖安装（与 v1.4.0–v2.13.0 使用同一签名，可直接升级），或在模拟器中执行 `adb install -r <apk>`。首次安装需要允许「安装未知来源应用」。
- 一起听房主：首次创建房间时依次允许「录音」权限与系统「录制或投射」授权弹窗（用于采集本机播放声音，不会保存或上传画面）；Android 10 以下仅支持作为听众。
- 桌面小组件：Android 8.0+ 可在「设置 → 添加桌面小组件」按提示固定，或长按桌面空白处从「小组件 → Fairy Music」添加 4×2 组件。
- 本地音乐：首次点击「本地音乐」时申请 `READ_MEDIA_AUDIO`（Android 13+）或 `READ_EXTERNAL_STORAGE`（Android 8–12）。
- 通知：Android 13+ 首次播放时申请 `POST_NOTIFICATIONS`，用于显示后台播放控制通知。
- 网络：`INTERNET`、`ACCESS_NETWORK_STATE`（用于仅 Wi‑Fi 下载与移动网络提示）；前台服务：`FOREGROUND_SERVICE`、`FOREGROUND_SERVICE_MEDIA_PLAYBACK`、`FOREGROUND_SERVICE_MEDIA_PROJECTION`；一起听房主：`RECORD_AUDIO`（运行时申请）。

## 验证

使用 Electron 390×844 视口 + mock 原生桥（真实网络请求）运行 `android_test` 下的回归套件：

- **主界面 / 交互**：`main.js` 59/59 通过，覆盖首页、播放、收藏、歌单、歌词与翻译、自动切歌、错误恢复、搜索 / 专辑、本地扫描与播放、主题 / 主题色 / 字号、播放页更多（7 行）、音效均衡器、睡眠定时、音量同步、队列、返回键、模式切换、滑动切页与刷新持久化。
- **v1.5 专项**：`v15_test.js` 20/20 通过，覆盖多平台默认值与平台切换、QQ 搜索（含回退通道）、QQ 免费歌曲解析与歌词、酷狗搜索、免费歌曲解析与歌词、听歌统计弹层、B 站视频搜索（多线路重试）、内嵌播放器 / 返回列表、视觉开关、仅 Wi‑Fi 下载拦截、移动网络播放提示、一起听上次房间、舞台左右滑 / 双击 / 上滑手势与无 JS 错误。
- **v1.6 动效专项**：`v16_test.js` 12/12 通过，覆盖版本与动效结构、底部导航滑块与页面方向切换、搜索结果错峰入场、播放层光环 / 流光 / 微光、切歌换场动画、统计卡片与柱状图生长、设置分组入场、弹层拖动回弹与下滑关闭、播放页拖动跟手 / 切页 / 上滑关闭、减弱动效保护与无 JS 错误。
- **v1.7 唱片与排版专项**：`v17_test.js` 10/10 通过，覆盖悬浮胶囊底栏与迷你播放胶囊、桌面端 v5.62 黑胶声槽 / 片芯压环 / 44% 片芯尺寸 / 5.6s 旋转、五组金属渐变唱臂与 -18°↔+10° 落针回位 / 循迹微摆 / 支架与投影淡入淡出、大封面左对齐信息 / 玻璃胶囊操作栏 / 流体背景、暂停定格与圆角封面切换、扁平主题圆角适配、减弱动效保护与无 JS 错误。
- **v1.8 无封面与平板专项**：`v18_test.js` 14/14 通过（offscreen 渲染，避免被前台全屏应用遮挡），覆盖版本号与桌面端同款占位图（路径 / 圆 / 渐变逐项比对）、1180×820 平板首页侧栏与 6 列推荐、侧栏导航与深浅色切换、居中设置弹层、本地列表居中弹层与列表行 fallback 标记、播放条曲目 / 占位封面、播放控制 / 模式 / 收藏同步 / 音量 / 进度拖动、双栏播放页几何与标题位置、播放页与播放条收藏双向同步、800×1280 竖屏平板、运行中旋转至 1280×800、切回 390×844 手机布局恢复（侧栏 / 播放条隐藏、手机底栏与迷你胶囊恢复）、原生 Manifest 方向与 `device` 1.8.0 字段、无 JS 错误。
- **v1.9 播放记忆与平板专项**：`v19_test.js` 13/13 通过（offscreen 渲染），覆盖版本 1.9.0 与侧栏「正在播放」入口、无曲目点击提示、播放并拖动进度后后台快照写入、点击「正在播放」打开播放页、重载后暂停恢复队列 / 位置 / 模式且显示继续收听卡片、点击卡片从保存位置续播、宽平板设置双栏几何、停止清空后不再恢复、手机 390×844 恢复第二首与卡片尺寸适配、手机续播、手机设置单栏与切回平板双栏、原生 Manifest 方向与 `device` 1.9.0 字段、无 JS 错误。
- **v2.0 桌面功能移植专项**：`v20_test.js` 27/27 通过（自带 mock 网络与确定性媒体 mock），覆盖版本 2.3.0、搜索四分类与平台能力限制（QQ 仅歌曲 / 歌手，网易云与酷狗支持歌单）、歌手圆形卡片网格与详情热门 / 最新排序、公开歌单详情与创建者显示（修复 `[object Object]`）、网易云 / QQ / 酷狗评论解析与热门 / 全部切换、加载更多与缓存、自定义主题色实时预览 / 持久化 / 最近色卡去重、全屏封面与动态 MV 封面（匹配、排除错误视频、播放地址、无匹配呼吸降级）、重载持久化、平板 4 列歌手网格与双栏设置。
- **v2.1 资料 / 更新 / 管理专项**：`v21_test.js` 23/23 通过，覆盖版本 2.3.0 与新入口、资料头像与昵称修改及持久化、非法头像回退、搜索历史单条删除与清空、下载管理清空已完成（按钮显隐、取消保留、确认删除、空态）、关于与更新（APK 版本解析优先于桌面标签、下载 APK / 打开发布页、最新版本判断、错误重试、安卓标签兜底）、手机与平板弹层截图及无 JS 错误。
- **v2.2 音质 / 本地匹配专项**：`v22_test.js` 16/16 通过，覆盖版本 2.3.0 与三平台在线 / 下载音质控件、分平台独立切换与持久化、旧版单一音质设置自动迁移、网易云 `br` 与 QQ 分档文件名、下载音质写入记录、原生播放队列逐曲 `br`、本地匹配评分（正确 / 同歌名不同歌手 / 无关）、本地歌曲自动匹配网易云歌词与缺失封面、QQ 音乐搜索与歌词回退、无匹配降级、本地「更多」重新匹配与隐藏下载项、匹配缓存重载持久化、原生 / 前端静态接线，以及手机与平板截图、无 JS 错误。
- **v2.3 小组件 / 操作面板 / 本地工具专项**：`v23_test.js` 16/16 通过，覆盖版本 2.3.0 与歌词校准 / 小组件入口、歌词校准保存与实际切换高亮行、本地扫描、歌曲操作面板 6 项操作（下一首播放、加入队列、加入歌单、喜欢、本地重新匹配、歌曲信息）、下一首播放插入与原生 `setQueue` 同步、队列移除与同步、末尾添加与去重、移除当前曲目 / 最后一首清空停止、收藏 / 歌单 / 歌曲信息、本地搜索与四种排序、重新打开重置搜索、小组件添加入口、原生 Manifest / `FairyWidgetProvider` / `setQueue` / `requestPinAppWidget` 静态接线、平板居中本地工具弹层与无页面错误；配套截图覆盖手机操作面板、队列弹层、本地工具、设置小组件入口与平板本地弹层。
- **v2.4 手机房主专项**：`v24_test.js` 34/34 通过（Electron 390×844 + 平板 1180×820，mock 原生桥 + 本地 48k 立体声 PCM 模拟流 + 页面内真实 `RTCPeerConnection` 环路），覆盖空闲面板双入口、本地播放、拒绝采集授权提示与清理、创建房间（PeerJS 房间 ID / MQTT 房间 / ICE 配置 / 采集流与 48k 上下文 / 房主 UI 与 3 个开关）、原生 PCM 流经 WebAudio 管线输出可测信号（peak≈0.43）、PeerJS 听众 welcome 与队列、hello 成员更新与周期状态广播、通话应答采集流与 `ptime=10 / maxaveragebitrate=160000` SDP 转换、听众 pause / toggle / seek / playAt / next 指令、队列新增推送、三个房间开关（成员控制拒绝与恢复、歌单共享关闭与恢复、成员进出自动暂停）、MQTT offer→answer→ICE 真实环路连通并收到候选、welcome 与宿主音频 RTP（inbound bytes 持续增长）、MQTT 听众 hello / 状态同步 / seek 指令、采集流中断自动关闭房间与全部资源清理、关闭后听众加入表单回归、平板房主面板视口内与可滚动、Manifest / `TogetherCaptureService` / `MainActivity` 静态接线与 APK 存在性、无页面错误与 peer 回调异常；截图覆盖空闲、授权拒绝、房主面板、房主含听众、歌单未共享、MQTT 听众、关闭后空闲与平板房主面板。
- **回归基线**：v2.3 改动后重跑 `main.js` 59/59、`v15_test.js` 20/20、`v16_test.js` 12/12、`v17_test.js` 10/10、`v18_test.js` 14/14、`v19_test.js` 13/13、`v20_test.js` 27/27、`v21_test.js` 23/23、`v22_test.js` 16/16、`v23_test.js` 16/16 全部通过（共 210 项）。v2.4 改动后重跑听众端 `together_test.js` 20/20、`mqtt_test.js` 10/10 全部通过。
- **下载管理**：`download_test.js` 13/13 通过。
- **一起听**：`together_test.js` 20/20 通过（真实 PeerJS 房主端到端；首轮曾出现一次 `together_seek_seconds` 跨进程时序未收到 seek 的偶发失败，单独复测 20/20 通过，一起听逻辑未改动）；`mqtt_test.js` 10/10 通过（强制禁用 PeerJS，验证公共 MQTT 备用信令）。
- **打包验证**：v2.3.0 APK（858,821 字节，约 0.82 MB）已通过 `aapt2` 信息检查（versionCode 14 / versionName 2.3.0、`screenOrientation=unspecified`、`resizeableActivity=true`、Manifest 注册 `FairyWidgetProvider` 与 `APPWIDGET_UPDATE` / `android.appwidget.provider` 元数据，APK 含 `res/layout/widget_fairy.xml`、`res/xml/fairy_widget_info.xml` 与 5 个小组件 drawable）、APK 内 `www/index.html` / `www/app.js` / `www/styles.css` / `tg-signal.js` / `peerjs.min.js` 哈希与源码一致性校验，以及 `apksigner verify`（v2 / v3 签名），SHA-256 `C3F27F979D603FC0831045042C34E1F65E6163AF4EBE948105460645251DEA51`。桌面小组件按钮控制与进度刷新、原生 `setQueue` 不重启播放、系统均衡器、通知栏封面与后台长时间播放建议在真机上继续确认。
- **v2.4.0 打包验证**：`dist/android/FairyMusic-Android-v2.4.0.apk`（879,301 字节，约 0.84 MB，versionCode 15 / versionName 2.4.0，minSdk 26，targetSdk 35）使用 JDK 17 重新构建并通过 `apksigner verify`（v2 / v3 签名），APK 内 `assets/www/app.js` 哈希与源码一致，SHA-256 `b8c4b2735dedb1c58f8456bb825e547e3c8fb979d6e623e45c690e539388cd33`。MediaProjection 授权弹窗、`AudioPlaybackCapture` 实际采集效果（不同 ROM 可能限制）、通知栏常驻与长时间后台共享仍建议在 Android 10+ 真机上最终确认。
- **v2.5 平台账号 / 平板与触控专项**：`v25_test.js` 46/46 通过、`v24_test.js` 34/34 通过（Electron 390×844 与 1180×820 平板视口，触摸通过 CDP `Input.dispatchTouchEvent` 注入），覆盖导航方式识别（手势 / 三键）、安全区、触控输入模式与热区、左右滑切页与开关禁用、首页 / 我的 / 设置三处平台账号入口、原生官方登录等待态与取消、登录完成写入原生存储、网易云资料与个人歌单、歌单详情打开、Cookie 手动绑定无效拒绝与 QQ 有效绑定（昵称 / UIN）、QQ 解析自动携带 Cookie 与 uin、解绑确认与原生清除、刷新后从原生持久化恢复、平板首页触摸滚动、侧栏返回按钮、弹层触摸滚动与下滑关闭、边缘右滑返回、双栏播放页显示与下滑收起、关闭播放页后主界面可滚动、我的三列账号卡片与全程零页面错误。
- **v2.5.0 打包与真机验证**：`dist/android/FairyMusic-Android-v2.5.0.apk`（约 0.85 MB，versionCode 16 / versionName 2.5.0，minSdk 26，targetSdk 35）使用 JDK 17 构建并通过 `apksigner verify`（v2 / v3 签名）。另在 MuMu 模拟器（Android 12）上安装真实 APK 验证：276dp 窄屏手机首页 / 滚动 / 搜索 / 左右滑切页、每日推荐播放与系统 MediaSession 元数据（「两 难 / 加木」）、播放页开关与上滑收起、原生官方登录 WebView 弹窗加载与取消、系统返回键逐层关闭，以及 1067×667dp 平板布局下首页触摸滚动、设置弹层触摸滚动、平台账号面板、双栏播放页显示与封面下滑关闭均正常。
- **v2.6 竖屏紧凑化与设置导航**：`v26_test.js` 30/30 通过、`v25_test.js` 46/46 回归通过（Electron 390×844 手机、320px 窄屏、1000×700 平板）。覆盖竖屏尺寸指标（tabbar 54 / 顶栏 44 / 标题 25 / 每日推荐封面 98 / 电台 84 / 榜单封面 58 / 菜单行 47 / 右侧留白 14）、设置四分类导航（外观 / 歌词 / 播放 / 系统）与图标、点击滚动到位并高亮、手动滚动 scroll-spy、滚到底高亮最后一项、重开设置回顶部、29 个旧设置控件 id 全部保留、设置行触控高度 ≥44px、歌词翻译字号 18.5px（相对旧版 12.5px 为 1.48 倍）、320px 首页无溢出且平台胶囊单行、设置导航不裁切、1000×700 平板布局回归与全程零页面错误。
- **v2.7 扫码登录与播放提示专项**：`v27_test.js` 21/21 通过（Electron 390×844 手机、320px 窄屏、1000×700 平板 offscreen + 原生桥 mock）。覆盖账号面板网易云主入口为 App 扫码登录并保留网页登录 / Cookie 绑定、真实可用二维码生成（235×235 GIF）与等待状态、手机竖排与平板横排 146px 二维码布局、320px 窄屏无横向溢出且按钮完整可见、保存 PNG 到原生相册、拉起网易云 App、802 已扫码蒙层与昵称、803 保存凭证并刷新昵称、8821 风控拦截与一键切换官方网页登录绑定、二维码过期蒙层与刷新、关闭账号面板清理轮询、未登录试听提示、会员 / 登录错误弹窗且不自动连跳、点「去绑定账号」自动打开账号面板并进入扫码、点「以后再说」仅关闭弹窗、零渲染层报错。
- **v2.7.0 打包与真机验证**：`dist/android/FairyMusic-Android-v2.7.0.apk`（约 0.88 MB，versionCode 18 / versionName 2.7.0，minSdk 26，targetSdk 35）使用 JDK 17 构建并通过 `apksigner verify`（v2 / v3 签名）。MuMu 模拟器（Android 12，1600×1000 @240dpi 横向平板）安装真实 APK 验证：未登录打开账号面板点击「App 扫码登录」由原生生成真实 unikey 与 263×263 二维码并轮询到「等待扫码」；会员曲目《不奉陪》停在当前并提示「该歌曲需要会员或登录」，弹出「需要登录网易云音乐」引导，点「去绑定账号」自动打开账号面板与真实二维码；试听曲目《愿与愁》正常出声并提示「当前为 45 秒试听」，免费曲目《海屿你》正常完整播放且无试听标记。真实 803 扫码确认登录需用手机网易云 App 完成（本轮仅在 mock 中验证 803 / 8821 分支）。
- **v2.8 横屏模式专项**：`v28_test.js` 27/27 通过（Electron offscreen + 原生桥 mock + CDP 触摸事件）。覆盖手机竖屏 390×844 保持竖屏模式、800×360 手机横屏自动进入横屏模式（侧栏 / 底部播放条显示、顶栏 / 底栏隐藏、触控输入判定、设置文案同步「横屏模式」）、低高度侧栏完整可见、底部播放条贴底不遮挡、首页触摸上滑滚动、触控点击侧栏切页与返回入口、设置弹层居中在侧栏右侧且不重叠、分类导航与「屏幕布局」行、双栏播放页封面 / 进度 / 控制 / 操作栏在 360px 高度完整可见、横屏歌词 19px 与翻译 18px、640×360 窄屏 4 列与播放页不溢出、568×320 极矮屏侧栏设置入口完整与弹层 / 播放页不溢出、旋转回竖屏恢复手机底栏、平板横屏 1000×700 与平板竖屏 800×1100 判定、原生 `SCREEN_ORIENTATION_SENSOR` / `onConfigurationChanged` / 版本 2.8.0(19) 静态接线、零渲染层报错。
- **v2.8.0 打包与真机验证**：`dist/android/FairyMusic-Android-v2.8.0.apk`（801,550 字节，约 0.76 MB，versionCode 19 / versionName 2.8.0，minSdk 26，targetSdk 35）使用 JDK 17 构建并通过 `apksigner verify`（v2 / v3 签名），APK 内 `assets/www/app.js` / `index.html` / `styles.css` 哈希与源码一致。MuMu 模拟器（Android 12）安装真实 APK 验证：1600×1000 平板横屏首页 / 侧栏 / 底部播放条正常；切换 800×1280 @320dpi 手机竖屏为竖屏手机布局；旋转到 1280×800 横屏自动进入横屏模式，侧栏与底部播放条显示、页面可滑动；点击侧栏「设置」打开居中弹层（避开侧栏）、选择分类与滚动正常，系统区「屏幕布局」显示「横屏模式」；点击底部播放条打开双栏播放页，大黑胶封面、歌词、进度与操作栏完整显示；播放页打开状态下旋转回竖屏自动恢复竖屏单栏封面 / 歌词切换布局。
- **v2.11 专项**：`v211_test.js` 20/20 通过（Electron 390×844 + mock 原生桥，`node --check app.js` 通过），覆盖系统取色色块 / 深浅模式取色 / 不支持提示、听众歌单点播、暂停指令带 id 与乐观更新、旧快照不覆盖待确认状态、1800ms 重发同 id、确认后清除、超时回滚并 sync-req、房主指令去重与 cmd-ack、关闭控制 denied、广播守卫、新听众 welcome 与 sync-req 补发、听众 DJ 歌单同步（2 首）与 playAt 转发、DJ 代次阻止旧状态重入、超时听众清理与歌单恢复、空房间定时器停止、听众 DJ 本机歌单与 dj-stop 代次、零渲染层报错。Java 17 + build-tools 构建 `FairyMusic-Android-v2.11.0.apk`（0.78 MB，versionCode 22）通过 apksigner v2/v3 校验；MuMu 模拟器（Android 12）覆盖安装真实 APK 实测：首页正常加载、设置页「跟随系统壁纸取色」M 色块可见、点击后主题由绿色切为系统壁纸蓝青色并提示「已跟随系统壁纸取色」、深浅色强调色同步、版本显示 2.11.0。
- **v2.12 专项与真机验证**：`v212_test.js` 18/18 通过、`v211_test.js` 20/20 回归通过（`node --check app.js` 通过），覆盖首页栏目录制与隐藏、恢复默认、热搜排名榜、我的页快捷入口与三列账号、音质 / 倍速标签、0.75x–2.0x 五档倍速与一起听倍速锁定、主题切换零报错。Java 17 + build-tools 构建 `FairyMusic-Android-v2.12.0.apk`（817,934 字节，约 0.78 MB，versionCode 23，SHA-256 `D45F38684AC3E8A1E9C11921AE6368ABBB4BB87DBB34CEB2EB57BC80C03BB3A5`）通过 apksigner v2/v3 校验。MuMu 模拟器（Android 12，WebView 110 / Chrome 110，不支持 `color-mix()`）安装真实 APK 实测：首页深青强调色心动电波渐变卡与前三名角标正常、我的音乐四宫格与三列彩色平台账号卡正常、点击《两难》真实出声并显示「网易云 / 320k」标签、更多面板五档倍速切换 1.5x 后播放页倍速标签同步生效、歌词随进度滚动；期间发现并修复旧 WebView 下 `color-mix()` 失效导致的白底白字问题。
- **v2.13 设备监听专项**：`v213_device_test.js` 6/6 通过、`v212_test.js` 18/18 与 `v211_test.js` 20/20 回归通过（`node --check app.js` 通过），覆盖播放页设备胶囊、设置页「正在使用设备」卡片、2500ms 轮询切换蓝牙 / USB 声卡 / 手机扬声器、无渲染层报错。Java 17 + build-tools 构建 `FairyMusic-Android-v2.13.0.apk`（822,030 字节，约 0.78 MB，versionCode 24，SHA-256 `48d62cb1915f9364a99bac7d8e3ba74440d2c43fb79e725de40d5f0810fc4be1`）通过 apksigner v2/v3 校验；原生桥新增 `audioRoute`（Android 13+ 用 `getAudioDevicesForAttributes`，旧版按 USB / 蓝牙 / 有线耳机 / 扬声器优先级遍历输出设备）。
- **v2.14 原生音频引擎专项**：`dist/android/FairyMusic-Android-v2.14.0.apk`（3,120,039 字节，2.98 MB，versionCode 25 / versionName 2.14.0，SHA-256 `0568A2CAFF0094A54CB5812972659A099478CCED0FF4B0DCDD81FAE103730211`）通过 apksigner v2/v3 校验，内含 `lib/arm64-v8a/libfairy_codecs.so` 与 `lib/x86_64/libfairy_codecs.so`，`assets/www/app.js` / `index.html` / `styles.css` 与源码哈希一致，不含任何临时探针。MuMu 模拟器（Android 12）覆盖安装启动正常；独立解码器探针 3 轮 11 种格式全部通过（APE / DSF / DFF / WavPack / ALAC 走 DEDICATED，FLAC / MP3 / OGG / WAV / AAC 走 MediaCodec PLATFORM_NATIVE，seek / pause / resume 正常）；真实 App 内 `fairy_long.wav` 从 MediaStore 扫描、播放、暂停、续播、自然结束与循环播放均正常，MediaSession 位置持续推进。
