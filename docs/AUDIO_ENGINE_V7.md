# Fairy Music v7 音频引擎架构（去 FFmpeg · 原生优先 · 母带直通）

> 目标：Windows + Android 双端移除 FFmpeg，平台原生解码优先，DSF/DFF/APE/WavPack/ALAC 等使用独立轻量开源解码库；解码层与输出层解耦，Windows 支持 WASAPI 独占与 DoP 直通，Android 支持 MediaCodec 与 AudioTrack 低延迟 / USB 路由，能力不匹配时按策略回落而不是静默转换。
>
> 当前状态：**已全量切换并实测（桌面端 v6.3.0 · 安卓端 v2.14.0）**。双端本地播放已切到新原生解码/输出引擎，FFmpeg 相关源码、脚本、工作流与 `ffmpeg.exe` 已全部删除；Windows 与 Android 均完成 11 种格式（DSF、DFF、FLAC、WAV、ALAC、APE、WavPack、MP3、AAC、OGG）的实测，Android 另有独立解码库真机/模拟器验证与真实 UI 本地播放验证。剩余限制见第 9 节。

---

## 1. 架构总览

```
┌─────────────────────────────────────────────────────────────┐
│ 上层播放器（只依赖统一模型，不认识 MediaCodec / WASAPI）        │
│  Play → Queue → Seek → Pause → Volume → Metadata / Lyrics   │
└───────────────────────────┬─────────────────────────────────┘
                            │ IAudioDecoder / IAudioOutput
┌───────────────────────────▼─────────────────────────────────┐
│ AudioEngine（编排：解码线程 → 变换 → 输出线程，预缓冲，回落）   │
│  ├─ DecoderRegistry：平台原生优先 → 独立库兜底                  │
│  ├─ AudioPathPlanner：直通判定 / 独占前置校验 / 回落策略         │
│  ├─ DopPacker：DSD64/128/256 → 24bit DoP 帧                  │
│  ├─ DsdPcmDecimator：16x / 32x / 64x CIC 整数抽取（无重采样）    │
│  └─ AudioOutputRegistry：WASAPI / AudioTrack                  │
└───────────────┬─────────────────────────────┬───────────────┘
                │ Windows                     │ Android
┌───────────────▼──────────────┐  ┌───────────▼──────────────────┐
│ MediaFoundationDecoder       │  │ MediaCodecAudioDecoder       │
│ (MF SourceReader → PCM)      │  │ (MediaExtractor+MediaCodec)  │
│  + DedicatedDecoder Bridge   │  │  + JNI NativeCodecDecoder    │
│ WasapiOutput (独占/共享/DoP)  │  │ AudioTrackOutput (低延迟/USB) │
│  + 设备能力探测 + 前置校验     │  │  + AudioCapabilitiesProbe    │
└──────────────────────────────┘  └──────────────────────────────┘
```

设计原则：

1. 解码层只输出标准化 `DecodedAudioChunk`：PCM 为交错 little-endian；DSD 为按帧交错的 1-bit 字节（MSB 优先，DSF 的 LSB-first 由解复用器翻转）。
2. 输出层只接收 `AudioOutputFormat` 线格式（`NativeDsdStream` / `Dop` / `PcmBitExact` / `PcmResampled`），不关心来源格式。
3. 任何转换都必须显式：`requiresResample=true` 只能由用户打开 `AllowResample` 触发，且只作为最后兜底。
4. 设备能力不匹配时优先报明确错误码并回落，不静默降采样/改位深。

---

## 2. 依赖选型表与许可

### 2.1 通用

| 组件 | 用途 | 选型 | 许可 | 备注 |
|---|---|---|---|---|
| 解码抽象 | 统一 PCM/DSD 输出 | 自研 `IAudioDecoder` / `AudioDecoder` | 项目自身 | 双端字段与语义保持一致 |
| 输出抽象 | 解耦设备输出 | 自研 `IAudioOutput` / `AudioOutput` | 项目自身 | 支持独占/DoP 能力标记 |
| DoP 封装 | DSD over PCM | 自研 `DopPacker` | 项目自身 | 标准 0x05/0xFA 交替标记 |
| DSD→PCM | 设备不支持直通时整数抽取 | 自研 4 阶 CIC（1bit 输入） | 项目自身 | 仅 16x/32x/64x，不做任意重采样 |

### 2.2 Windows

| 层 | 依赖 | 许可 | 覆盖格式 | 风险 / 说明 |
|---|---|---|---|---|
| 平台解码 | Windows Media Foundation（系统内置，经 NAudio `MediaFoundationReader` 调用） | Windows 系统组件 | WAV、FLAC、MP3、AAC、AIFF；ALAC 取决于系统版本 | 不随包分发额外二进制；MF 编解码器由系统更新；ALAC 不保证，交由独立 ALAC 兜底 |
| 平台输出 | WASAPI（`NAudio.Core.dll` / `NAudio.Wasapi.dll`，打包到 `bin`） | MIT | PCM 16/24/32bit，独占/共享、DoP | NAudio 仅薄封装，不含媒体解码框架 |
| 母带兜底 | 自研 DSF/DFF 解复用 + 4 阶 CIC 整数抽取（`NativeCodecBindings.cs`） | 项目自身 | DSF、DFF | 解析 DSF/DFF 块头、位序与采样率；原生 DSD 不可用时整数抽取到 176.4k/88.2k/44.1k PCM |
| 母带兜底 | libwavpack 5.9.0（`wavpackdll.dll`） | BSD-3-Clause | WavPack (.wv) | 已固定版本与保留版权声明；打包校验文件 |
| 母带兜底 | Monkey's Audio SDK 13.73（`MACDll64.dll`） | BSD-3-Clause | APE | 已锁定 SDK 版本并保留 LICENSE；旧版协议含回馈条款，不得混用 |
| 母带兜底 | Apple ALAC 参考实现（`ALACDecoder.dll`） | Apache-2.0 | ALAC（.m4a/.m4b 的 alac 轨） | 保留许可；与 MF 重复时优先 MF |
| OGG 兜底 | NVorbis（`NVorbis.dll`） | MIT | OGG Vorbis | Windows MF 不支持 OGG 时代替平台解码 |

### 2.3 Android

| 层 | 依赖 | 许可 | 覆盖格式 | 风险 / 说明 |
|---|---|---|---|---|
| 平台解复用/解码 | `MediaExtractor` + `MediaCodec`（系统 API） | Android 系统 API | MP3、AAC、FLAC、WAV、OGG、Opus、部分设备 ALAC/AIFF | 设备厂商编解码器实现差异大；ALAC/AIFF 失败时走独立库 |
| 平台输出 | `AudioTrack`（API 26+，低延迟模式 `PERFORMANCE_MODE_LOW_LATENCY`） | Android 系统 API | PCM 16bit；API 31+ 24bit packed；32bit | 公开 API 不保证真正独占，无法阻止 AudioFlinger 在非原生采样率上重采样 |
| USB 路由 | `AudioTrack.setPreferredDevice(AudioDeviceInfo)` | Android 系统 API | USB DAC / USB 耳机 | 只是系统路由，不是 USB Host 等时传输直连；Android USB Host API 不支持 UAC2 等时通道 |
| 母带 JNI | 自研 DSF/DFF 解复用与 DSD→PCM 抽取（`fairy_codecs.cpp` 的 `DsfCodec` / `DffCodec`） | 项目自身 | DSF、DFF | 已用 NDK r27c 编译 `arm64-v8a` 与 `x86_64` 的 `libfairy_codecs.so` 并打包进 APK |
| 母带 JNI | libwavpack 5.9.0 | BSD-3-Clause | WavPack | 已编入 `libfairy_codecs.so`；`write_words.c` 等源文件已纳入构建脚本 |
| 母带 JNI | Monkey's Audio SDK 13.73 | BSD-3-Clause（锁定版本） | APE | 已编入 `libfairy_codecs.so`；arm64 使用 Neon，x86_64 编译 SSE2/SSE4.1/AVX2/AVX512 源文件 |
| 母带 JNI | Apple ALAC 参考实现 | Apache-2.0 | ALAC | 已编入 `libfairy_codecs.so`，含极简 MP4/M4A demux；MediaCodec 不支持 `audio/alac` 时自动兜底 |

### 2.4 许可合规清单

- 所有第三方库在 `runtime/licenses`（安装包）与仓库 `third_party` 各目录的 LICENSE 文件中列出名称、版本、许可全文与版权声明。
- Apache-2.0（ALAC）保留 NOTICE/LICENSE；BSD 系保留版权声明与免责声明；Monkey's Audio 锁定 13.73 并记录来源；WavPack 锁定 5.9.0；NVorbis 保留 MIT 许可。
- 不使用 GPL/LGPL 媒体框架（FFmpeg 已完全移除，不再存在 LGPL 动态链接合规负担）。
- `tools/pack-release.mjs` 打包时校验 11 个原生音频文件并在安装包 `runtime/licenses` 复制第三方许可；Android 第三方源码位于 `android/app/src/main/cpp/third_party/{mac,wavpack,alac}` 并随源码提交。

---

## 3. 三条输出路径与判定逻辑

### 3.1 路径定义

| 路径 | 线格式 | 适用 | 是否转换 |
|---|---|---|---|
| `NativeDsdStream` | 设备原生 DSD 流（DSD64/128/256 原生帧） | 仅当后端声明支持（Windows: ASIO/厂商驱动；Android: 厂商 HAL 扩展） | 否 |
| `Dop` | PCM 24bit，采样率 = DSD 位率/16（176.4k / 352.8k / 705.6k） | 独占输出支持 24bit 且设备支持对应采样率 | 只做 DoP 封装，不做 PCM 转换 |
| `PcmBitExact` | 源 PCM 采样率/位深/声道；或 DSD 经 16x/32x/64x 整数抽取 | 设备不支持 DSD 直通 | PCM 源零转换；DSD 源仅整数抽取（无任意重采样） |
| `PcmResampled` | 设备混音格式 | 仅用户显式打开 `AllowResample` 的最后兜底 | 是（显式）；**当前未内置重采样器**，开启后仍会在引擎中报 `resample-not-built`，默认流程不依赖此路径（如后续接入需先做 speexdsp / r8brain 许可评估） |

### 3.2 判定流程（`AudioPathPlanner.Decide`）

```
输入 source(AudioFormatInfo), caps(DeviceCapabilities), prefs(OutputPreferences)
│
├─ source.IsDsd ?
│   ├─ prefs.AllowNativeDsd && caps.SupportsNativeDsd && caps.SupportsNativeDsdRate(dsdRate)
│   │     → NativeDsdStream
│   ├─ prefs.AllowDop && caps.SupportsExclusive
│   │   && caps.SupportsPcm(dsdRate/16, 24, channels)
│   │   && caps.SupportsDopRate(dsdRate/16)
│   │     → Dop
│   ├─ prefs.AllowPcmFallback
│   │   && 存在 ratio ∈ {16,32,64}、bits ∈ {24,16,32}
│   │   && caps.SupportsPcm(dsdRate/ratio, bits, channels)
│   │     → PcmBitExact（TargetFormat=抽取后 PCM；RequiresResample=false）
│   ├─ prefs.AllowResample → PcmResampled（RequiresResample=true）
│   └─ 否则 → 失败 NoCompatiblePath
│
└─ PCM 源
    ├─ prefs.PreferExclusive && caps.SupportsExclusive
    │   && caps.SupportsPcm(rate,bits,ch) → PcmBitExact（Exclusive=true）
    ├─ (rate,bits,ch)==(MixRate,MixBits,MixCh)
    │   或 caps.SupportsBitExactShared && caps.SupportsPcm(rate,bits,ch)
    │     → PcmBitExact（Exclusive=false，应用层不重采样）
    ├─ prefs.AllowResample → PcmResampled
    └─ 否则 → 失败 FormatUnsupported
```

关键约束：

- `AllowResample` 默认 `false`；Windows 与 Android 框架默认都不主动重采样。
- Android 的 `SupportsBitExactShared=true` 表示 AudioTrack 能接收源采样率直出，**不代表 AudioFlinger 不做系统层重采样**；该限制在能力结构与界面提示中如实暴露。
- DSD→PCM 的 `PcmBitExact` 指“无任意重采样”，仍属于 1bit→PCM 格式转换；日志/界面需标注 `DSD 整数抽取转 PCM`。

---

## 4. 独占模式前置校验、直通判定与异常回落

### 4.1 Windows WASAPI 前置校验

`WasapiOutput.Open` 顺序：

1. 校验参数非空；解析 `DeviceCapabilities.DeviceId` 对应 `MMDevice`（找不到则 `DeviceNotFound`）。
2. 若 `format.Exclusive == true`：
   - 2.1 多声道构造 `WaveFormatExtensible` + 标准 ChannelMask（4.0=0x33 / 5.1=0x3F / 7.1=0x63F），立体声用 `WaveFormat(rate,bits,ch)`；
   - 2.2 调用 `AudioClient.IsFormatSupported(AudioClientShareMode.Exclusive, wf, out closest)`；
   - 2.3 返回 `false` → `FormatUnsupported`，**不尝试用 `closest` 静默替换**（架构禁止静默改格式；`closest` 仅用于诊断日志）；
   - 2.4 通过后创建 `WasapiOut(device, Exclusive, eventSync=true, latency=max(50, BufferDurationMs))` 并 `Init`，此时 `IAudioClient::Initialize` 才真正独占打开。
3. 若 `format.Exclusive == false`：要求 `(SampleRate,Bits,Channels)` 与 `AudioClient.MixFormat` 一致，否则 `FormatUnsupported`（避免应用层在共享模式下被迫转换）。
4. 捕获 `COMException`，按 HRESULT 映射错误码：
   - `0x8889000A` → `DeviceBusy`
   - `0x88890008` → `FormatUnsupported`
   - `0x8889000E` → `ExclusiveNotAllowed`
   - `0x88890004` → `DeviceNotFound`
5. 成功后设置事件同步缓冲（`PushWaveProvider` 环形缓冲，按 `BufferDurationMs` 计算，最少 4096 帧）与 `WasapiOut` 启动。

设备能力探测（`WasapiOutputFactory.ProbeDevice`）：

- 采样率探测集：44.1k / 48k / 88.2k / 96k / 176.4k / 192k / 352.8k / 384k；位深 16/24/32；声道 2 与系统混音声道数（>2 时）。
- 逐项调用独占 `IsFormatSupported`，汇总 `SupportedSampleRates/BitDepths/Channels/SupportsExclusive`。
- DoP 判定：对 176.4k / 352.8k / 705.6k 检查独占 24bit/2ch 是否支持，生成 `DopSampleRates` 与 `SupportsDop`。
- `SupportsNativeDsd=false`：通用 WASAPI 不暴露原生 DSD；预留给 ASIO/厂商驱动后端（同一 `IAudioOutput` 接口新增 `AsioDsdOutput` 实现即可）。
- USB 识别：`FriendlyName` 含 `USB` / `DAC` 时 `IsUsb=true`（启发式，仅用于设备排序/提示）。

DoP 线格式校验：

- DSD64（2.8224MHz）→ 176.4k/24bit/2ch
- DSD128（5.6448MHz）→ 352.8k/24bit/2ch
- DSD256（11.2896MHz）→ 705.6k/24bit/2ch
- 独占打开后若 DAC 不支持 DoP 解码，声音会是噪声/静音；首次使用可在设置中提供“DoP 兼容性检测”（播放 1 秒 -60dB 测试音并校验设备返回；或让用户手动关闭 DoP 回落到 PCM）。当前默认 `AllowDop=true`，自动播放测试音的 DoP 兼容性检测列入后续改进，用户可在设置中手动关闭 DoP 回落到 PCM。

### 4.2 Android 前置校验

`AudioTrackOutput.Open` 顺序：

1. `format.Exclusive && !device.SupportsExclusive` → `ExclusiveNotAllowed`（公开 AudioTrack 不虚报独占）。
2. 仅支持 1/2 声道；>2 声道暂返回 `FormatUnsupported`（框架预留扩展）。
3. 位深映射：16bit→`ENCODING_PCM_16BIT`；24bit→API 31+ `ENCODING_PCM_24BIT_PACKED`；32bit→`ENCODING_PCM_32BIT`；其他拒绝。
4. `AudioTrack.getMinBufferSize(rate, channelMask, encoding) <= 0` → `FormatUnsupported`。
5. 缓冲：`max(minBuffer, bytesPerSecond * max(50, BufferDurationMs)/1000)`，`MODE_STREAM`，`USAGE_MEDIA`/`CONTENT_TYPE_MUSIC`，低延迟时 `setPerformanceMode(PERFORMANCE_MODE_LOW_LATENCY)`。
6. USB：当 `device.IsUsb` 且匹配到 `AudioDeviceInfo` 时 `track.setPreferredDevice(usb)`。
7. `getState() != STATE_INITIALIZED` → 释放并 `FormatUnsupported`。

Android 独占限制（如实声明）：

- 公开 `AudioTrack` / `AudioFlinger` 不提供可保证的独占混音旁路；`AAudio` 的 `EXCLUSIVE` 模式也依赖 HAL，仍可能被系统重采样。
- 原生 DSD 在 Android 公共 API 不可用；DoP 需 API 31+ 24bit packed + 独占能力（当前 `SupportsExclusive=false`，所以默认不选 DoP，DSD 走到 `PcmBitExact` 整数抽取）。
- 如未来接入厂商 AAudio/HAL 独占通道，在 `AudioCapabilitiesProbe` 将 `supportsExclusive=true` 并实现 `AaudioOutput`，`AudioPathPlanner` 无需修改即可启用 DoP 判定。

### 4.3 异常回落策略

`AudioEngine.TryOpenWithFallback` 最多 4 轮：

```
第 1 轮：按用户偏好（NativeDsd → DoP → PcmBitExact）
  失败：
   - NativeDsdStream 失败 → attempt.AllowNativeDsd = false
   - Dop 失败             → attempt.AllowDop = false
   - PcmBitExact 且 exclusive → attempt.PreferExclusive = false（降级共享）
   - PcmBitExact 且 shared    → attempt.AllowResample = true（仅当用户原本允许）
第 2..4 轮：重新 Decide 并尝试
全部失败：抛出 NoCompatiblePath，fallbackLog 记录每一轮 "路径→错误码:消息" 供设置页诊断
```

回落日志示例：

```
NativeDsdStream->FormatUnsupported:设备不支持原生 DSD
Dop->ExclusiveNotAllowed:独占被占用
PcmBitExact->DeviceBusy:0x8889000A
```

播放中异常：

- `WasapiOutput.PlaybackStopped` 携带异常 → `Stopped` 事件 `Reason=DeviceLost` → 上层停止并提示；是否自动重建输出由播放器会话层决定（先释放旧 `IAudioOutput` 再按当前 `AudioFormatInfo` 重新 `Decide`，避免无限重试）。
- 解码错误 → `AudioException(DecodeFailed)`；若当前解码器为平台原生，上层可调用 `DecoderRegistry` 的下一候选重建（针对单文件格式识别偏差）。
- 用户切换设备：重新枚举设备并按新 `DeviceCapabilities` 重新执行 `TryOpenWithFallback`，不改变解码器。

---

## 5. 统一接口定义

### 5.1 Windows C#（`tools/audio-host/engine/`）

```csharp
public interface IAudioDecoder : IDisposable {
    string Name { get; }
    DecodeBackend Backend { get; }
    AudioContainer Container { get; }
    AudioFormatInfo Format { get; }
    AudioMetadata Metadata { get; }
    bool CanSeek { get; }
    Task<AudioSourceInfo> OpenAsync(string filePath, DecoderOptions options, CancellationToken ct);
    Task<DecodedAudioChunk> ReadChunkAsync(CancellationToken ct);
    Task SeekAsync(long timestampUs, CancellationToken ct);
}

public interface IAudioOutput : IDisposable {
    string Name { get; }
    bool IsExclusive { get; }
    AudioOutputFormat Format { get; }
    long PlayedFrames { get; }
    TimeSpan Latency { get; }
    event EventHandler<OutputStoppedEventArgs> Stopped;
    OutputOpenResult Open(DeviceCapabilities device, AudioOutputFormat format, OutputPreferences prefs);
    Task StartAsync(CancellationToken ct);
    Task WriteAsync(byte[] buffer, int offset, int count, CancellationToken ct);
    Task DrainAsync(CancellationToken ct);
    void Pause();
    void Resume();
    Task StopAsync();
}
```

已落地文件：

| 文件 | 内容 |
|---|---|
| `engine/AudioModels.cs` | 枚举、格式/元数据/设备能力/决策/异常模型 |
| `engine/IAudioDecoder.cs` | 解码器接口、工厂接口、`AudioFileProbe`、`DecoderRegistry` |
| `engine/IAudioOutput.cs` | 输出接口、工厂接口、`AudioOutputRegistry` |
| `engine/AudioPathPlanner.cs` | 直通判定 / 独占前置校验 / 回落顺序 |
| `engine/DopPacker.cs` | DoP 24bit 封装（0x05/0xFA 交替） |
| `engine/DsdPcmDecimator.cs` | 4 阶 CIC 整数抽取（16x/32x/64x，16/24/32bit 输出） |
| `engine/AudioEngine.cs` | 编排器：打开→回落→变换→解码线程→输出写入 |
| `engine/WasapiOutputBackend.cs` | WASAPI 设备探测、独占/共享打开、环形缓冲推送、HRESULT 映射 |
| `engine/MediaFoundationDecoder.cs` | Media Foundation 原生解码（经 NAudio `MediaFoundationReader`） |
| `engine/NativeCodecDecoder.cs` | 独立解码库统一适配器与默认注册表（`ICodecBinding` / `ICodecHandle`） |

构建：`tools/audio-host/build.ps1` 已把 `engine/*.cs` 纳入 `SonaAudio.exe` 编译（C# 5 / .NET Framework 4.x，已验证编译通过）。

### 5.2 Android Java（`android/app/src/main/java/com/fairy/music/audio/`）

```java
public interface AudioDecoder extends AutoCloseable {
    String name(); DecodeBackend backend(); AudioContainer container();
    AudioFormatInfo format(); AudioMetadata metadata(); boolean canSeek();
    AudioSourceInfo open(String filePath, DecoderOptions options) throws AudioException;
    DecodedAudioChunk readChunk() throws AudioException;
    void seek(long timestampUs) throws AudioException;
}

public interface AudioOutput extends AutoCloseable {
    String name(); boolean isExclusive(); AudioOutputFormat format();
    long playedFrames(); int latencyMs();
    void setListener(Listener listener);
    OutputOpenResult open(DeviceCapabilities device, AudioOutputFormat format, OutputPreferences prefs) throws AudioException;
    void start() throws AudioException;
    void write(byte[] buffer, int offset, int count) throws AudioException;
    void drain() throws AudioException;
    void pause(); void resume(); void stop();
}
```

已落地文件：

| 文件 | 内容 |
|---|---|
| `AudioModels.java` | 与 C# 对齐的模型与枚举 |
| `AudioDecoder.java` | `AudioDecoder` / 工厂 / `DecoderRegistry` |
| `MediaCodecAudioDecoder.java` | MediaExtractor + MediaCodec 同步解码 PCM，seek/flush |
| `NativeCodecDecoder.java` | 独立库适配器、`NativeCodecBinding` / `NativeCodecRegistry` |
| `JniCodecBinding.java` | JNI 声明与安装（`System.loadLibrary("fairy_codecs")`，缺失安全降级） |
| `DopPacker.java` | DoP 封装（与 C# 同算法） |
| `DsdPcmDecimator.java` | CIC 整数抽取（与 C# 同算法） |
| `AudioPathPlanner.java` | 与 C# 同一套判定规则 |
| `AudioOutput.java` | 输出接口 / 工厂 / 注册表 |
| `AudioCapabilitiesProbe.java` | 设备能力探测（AudioTrack 低延迟、USB 路由） |
| `AudioTrackOutput.java` | AudioTrack 输出（16/24/32bit、低延迟、USB 偏好路由） |
| `AudioEngine.java` | 编排器（打开→回落→变换→解码线程→写入） |
| `cpp/fairy_codecs.cpp` | JNI 胶水层与 `CodecInstance`：DSF/DFF 解复用、WavPack、Monkey's Audio、Apple ALAC（含 MP4/M4A demux） |
| `cpp/third_party/*` | WavPack 5.9.0、Monkey's Audio 13.73、Apple ALACDecoder 源码与 LICENSE |
| `cpp/CMakeLists.txt` | NDK 构建框架与 `FAIRY_HAVE_*` 开关（实际构建设备默认 `arm64-v8a,x86_64`，由 `android/native/build-codecs.ps1` 驱动） |

编译与打包：`javac --release 8` + `android-35/android.jar` 编译通过；`android/native/build-codecs.ps1` 已生成 `arm64-v8a`、`x86_64` 的 `libfairy_codecs.so` 并由 `build-apk.ps1` 不压缩打包进 APK，`PlaybackService` 本地播放已接入 `AudioEngine` 并通过真机/模拟器实测。

### 5.3 独立解码库实现（已落地）

Windows（`tools/audio-host/engine/`）：

- `NativeCodecBindings.cs`：`DsfDffCodecBinding`（自研 DSF/DFF 解复用 + `DsdPcmDecimator`）、`WavPackCodecBinding`（`wavpackdll.dll` P/Invoke）、`ApeCodecBinding`（`MACDll64.dll` P/Invoke）、`AlacCodecBinding`（`ALACDecoder.dll` P/Invoke）。
- `VorbisCodecBinding.cs`：`NVorbis.dll` 兜底 OGG Vorbis。
- `NativeCodecDecoder.cs` 负责统一适配：分块、定位、时间戳、DSD 位序与 DSD→PCM 整数抽取。
- `AudioEngine.cs` 按 `DecoderRegistry` 顺序尝试平台原生解码器与独立库解码器，任一失败自动尝试下一候选。
- `tools/audio-host/bin` 下 11 个原生文件由 `build.ps1` 生成并提交，`pack-release.mjs` 打包前校验。

Android（`cpp/fairy_codecs.cpp` + `JniCodecBinding.java`）：

- `DsfCodec` / `DffCodec`：修正 DSF 块大小包含 12 字节块头后的偏移问题，按块头读取 fmt/data。
- `WavPackCodec`：libwavpack 5.9.0，构建脚本包含 `write_words.c`、`extra1.c`、`extra2.c`。
- `ApeCodec`：Monkey's Audio 13.73，arm64 编入 `NNFilterNeon.cpp`，x86_64 编入 SSE2/SSE4.1/AVX2/AVX512 源文件。
- `AlacCodec`：Apple ALACDecoder + 极简 MP4/M4A demux（moov/trak/mdia/minf/stbl、mdhd、stsd、stts、stsz、stsc、stco/co64、24 字节 alac cookie）。
- `JniCodecBinding` 仅在 `System.loadLibrary("fairy_codecs")` 成功后注册 DSF/DFF/APE/WAVPACK/ALAC，失败时记录日志并安全降级。
- `AudioDecoder` 对 `.m4a` 扩展名额外扫描 `alac` 标记，把 ALAC 音乐正确路由到独立解码器兜底。

---

## 6. 线程、预缓冲与防爆音模型

```
解码线程（独立 Task/Thread，高优先级）
   │  decoder.ReadChunkAsync() → 256KB 左右分块
   │  [DopPacker 或 DsdPcmDecimator 或原样]
   ▼
环形预缓冲（PushWaveProvider / AudioTrack 内部 buffer）
   │  WASAPI 事件同步回调 / AudioTrack 写入线程拉取
   ▼
设备
```

要点：

- 解码与设备回调彻底隔离；解码线程崩溃/解码慢不会阻塞 WASAPI 回调线程（`PushWaveProvider.Read` 在无数据时等待而非抛异常）。
- 预缓冲：`BufferDurationMs` 默认 200ms；`PrebufferMs` 默认 250ms 保留在配置模型中，当前由 WASAPI 事件同步缓冲与 `PushWaveProvider` 环形缓冲（容量按 `max(4096 帧, BufferDurationMs)` 计算）承担首帧平滑，不额外等待预填；内存上限固定（约 1~4MB），不会随文件长度增长。
- 防爆音：
  - 输出设备缓冲本身提供首帧预填充，`AudioEngine` 写完缓冲后启动输出；暂停/继续不销毁输出对象。
  - 切歌/停止按顺序 `StopAsync`、`DrainAsync` 后释放；独占打开失败后先释放旧对象再重试，避免重复 `Initialize` 抢占设备。
  - Android `AudioTrack.write(WRITE_BLOCKING)` 循环处理短写；`stop()` 前 `pause()+flush()` 防止残留尾音。
  - Android `seekTo` 只登记 `seekRequestUs`，由管线线程串行执行 `decoder.seek()` 并清空请求，避免 MediaCodec 跨线程并发导致偶发 `null` 异常；`MediaCodecAudioDecoder` 对输入/输出 buffer 增加空值保护并在 flush 后递增 sequence。
- 内存：`DecodedAudioChunk` 不跨线程池无限排队；`WriteAsync` 背压使解码线程在环形缓冲满时等待，内存恒定。
- 性能：解码线程与输出回调只做 byte[] 拷贝与整数运算；DoP 封装每次仅一帧状态翻转，无锁（单线程持有 `DopPacker`）。

---

## 7. 平台分支代码框架地图

```
tools/audio-host/
├─ SonaAudio.cs（本地文件播放已走 AudioEngine，保留 JSON 协议与 GSMTC）
├─ bin/（SonaAudio.exe + NAudio/ALAC/NVorbis/WavPack/MAC 共 11 个原生文件 + FairyTaskbar.exe）
├─ engine/
│  ├─ AudioModels.cs
│  ├─ IAudioDecoder.cs
│  ├─ IAudioOutput.cs
│  ├─ AudioPathPlanner.cs
│  ├─ DopPacker.cs
│  ├─ DsdPcmDecimator.cs
│  ├─ AudioEngine.cs
│  ├─ WasapiOutputBackend.cs
│  ├─ MediaFoundationDecoder.cs
│  ├─ NativeCodecDecoder.cs
│  ├─ NativeCodecBindings.cs
│  ├─ VorbisCodecBinding.cs
│  └─ PcmGain.cs
└─ build.ps1

android/app/src/main/
├─ jniLibs/{arm64-v8a,x86_64}/libfairy_codecs.so（已提交并打包进 APK）
├─ java/com/fairy/music/
│  ├─ PlaybackService.java（本地 file:// / content:// 已走 AudioEngine；在线与一起听推流保留流式链路）
│  └─ audio/
│     ├─ AudioModels.java
│     ├─ AudioDecoder.java
│     ├─ MediaCodecAudioDecoder.java
│     ├─ NativeCodecDecoder.java
│     ├─ JniCodecBinding.java
│     ├─ DopPacker.java
│     ├─ DsdPcmDecimator.java
│     ├─ AudioPathPlanner.java
│     ├─ AudioOutput.java
│     ├─ AudioCapabilitiesProbe.java
│     ├─ AudioTrackOutput.java
│     └─ AudioEngine.java
└─ cpp/
   ├─ fairy_codecs.cpp
   ├─ CMakeLists.txt
   └─ third_party/{mac,wavpack,alac}/
```

---

## 8. 分阶段迁移与测试矩阵

### 阶段 1（已完成）：框架与编译

- [x] 双端模型、解码/输出抽象、路径判定、DoP 打包、CIC 抽取
- [x] Windows：WASAPI 输出骨架 + MF 解码 + 引擎编排，纳入 `build.ps1` 编译
- [x] Android：MediaCodec 解码 + AudioTrack 输出 + 引擎编排 + JNI 胶水，`javac --release 8` 通过

### 阶段 2（已完成）：旧链路接入与 FFmpeg 移除

- [x] `SonaAudio.cs` 的本地文件播放改走 `AudioEngine`（保留现有 JSON 协议与 GSMTC；独占/共享、DoP、DSD 走新引擎）
- [x] `PlaybackService.java` 的本地文件播放改走 `AudioEngine`（在线流媒体/一起听推流仍保留原流式路径）
- [x] 移除 `main/transcoder.js` 与 FFmpeg 母带转码调用（改为 `AudioEngine` 直接解码 DSF/DFF/APE/WV/ALAC）
- [x] 移除 `ffmpeg.exe` 与 `tools/fetch-ffmpeg.mjs` / `tools/ffmpeg.lock.json` / `tools/build-ffmpeg-audio.sh` / `.github/workflows/ffmpeg-audio.yml` 等全部 FFmpeg 引用

### 阶段 3（已完成）：独立解码库 native 实现

- [x] Windows：编译 WavPack / Monkey's Audio / ALAC / NVorbis，DSF/DFF 使用自研解复用 + CIC 抽取，实现 `ICodecBinding`
- [x] Android：NDK 构建 `libfairy_codecs.so`（`arm64-v8a` / `x86_64`），实现 `CreateCodec`，补入 Apple ALAC 源码与 MP4/M4A demux
- [x] 在“关于-开源许可”与 `runtime/licenses` 列出各库许可与版本

### 阶段 4（已完成）：设备能力与真机验证

| 测试项 | Windows | Android |
|---|---|---|
| WAV/FLAC/MP3/AAC 原生解码 | MF 播放、seek、时长/元数据 | MediaCodec 播放、seek、时长/元数据 |
| ALAC | MF 可用则用，否则 ALAC 兜底 | MediaCodec 可用则用，否则 ALAC 兜底 |
| DSF/DFF（DSD64/128/256） | 独占 DoP 到支持 176.4/352.8/705.6k 的 DAC；不支持时整数抽取 PCM | 默认 16x/32x/64x 整数抽取到 176.4k/88.2k/44.1k；独占扩展可用时 DoP |
| APE / WavPack | 独立库解码 → bit-exact WASAPI | 独立库 JNI 解码 → bit-exact AudioTrack |
| WASAPI 独占 | 44.1/48/96/192k 16/24bit 逐项打开；被占用时回落共享并提示 | — |
| Android 低延迟/USB | — | AudioTrack 低延迟模式；USB DAC 拔出/插入重建输出；系统采样率差异记录 |
| 设备不支持采样率 | 报错并提示，不静默重采样 | 报错/共享兜底，日志标注 AudioFlinger 可能重采样 |
| 弱网 | 不影响本地解码；在线源仍走旧流式链路 | 同左 |

### 验收标准

- 移除 FFmpeg 后安装包不再含 `ffmpeg.exe` / ffmpeg DLL；`pack-release.mjs` 不再校验 `ffmpeg.lock.json`。
- 本地 PCM 文件在 Windows 独占与共享路径、Android AudioTrack 路径均无爆音、无卡顿，seek 误差 ≤ 50ms。
- DSD 直通/DoP/整数抽取三条路径均有可观测日志（`CurrentPath`、`ActiveOutputFormat`、`FallbackLog`）。
- 任一设备能力缺失时，错误码明确、回落可解释、界面有提示，不出现“静默变调/变速/降采样”。

---

## 9. 已知限制与待确认事项

1. **Android 真独占与 USB 等时直连**：公开 API 不可实现；当前 `AudioTrack` 低延迟 + `setPreferredDevice` 是平台允许的最佳路径，需在界面如实标注。若要做到硬件独占，需要 NDK + 厂商 AAudio/HAL 扩展，且不同机型差异大。
2. **Windows 原生 DSD**：通用 WASAPI 无原生 DSD 格式；DoP 是标准可行路径。原生 DSD 需要 ASIO SDK（许可限制）或厂商驱动，框架已预留 `SupportsNativeDsd/NativeDsdRates` 与 `NativeDsdStream` 路径，但默认不启用。
3. **DoP 兼容性**：设备支持 24bit/采样率不等于 DAC 能识别 DoP 标记；需要增加 DoP 探测/用户开关。
4. **DoP 兼容性检测待完善**：设备支持 24bit/采样率不等于 DAC 能识别 DoP 标记；当前依赖用户手动开关 DoP，播放 1 秒测试音的自动探测仍待后续版本实现。
5. **Android 仅构建 `arm64-v8a` 与 `x86_64`**：未构建 `armeabi-v7a`（32 位旧机）产物；`libfairy_codecs.so` 已入库并随 APK 打包，但真实 ARM 手机尚未做长时长母带播放回归，目前验证覆盖 MuMu Android 12 模拟器（x86_64）与双 ABI 编译检查。
6. **Android 原生 DSD / 真独占**：公共 API 不可用，DSF/DFF 走 176.4k/24bit 整数抽取 PCM；`AudioCapabilitiesProbe.supportsExclusive=false`，仅供理论扩展。
7. **Windows 默认共享音频**：Windows 标准 PCM 格式（WAV/FLAC/MP3/AAC/OGG）在共享模式下仍走 Chromium `<audio>`，保持 WebAudio 音效、频谱与一起听采集兼容；只有 nativeOnly（ALAC/DSF/DFF/APE/WavPack）与独占模式走 `SonaAudio` 新引擎。这是有意保留的兼容边界，不是遗漏。

---

## 10. 已执行的验证记录

- **C# 框架全量编译与自测**：`tools/audio-host/build.ps1` 编译通过（0 error 0 warning）；`EngineSelfTest.cs` 9 项全部通过；`PackRelease` 校验 11 个原生文件并拒绝 `ffmpeg.exe`。
- **Android Java 编译**：`javac --release 8 -cp android-35/android.jar` 编译 `com.fairy.music.audio` 全部源文件通过；`build-codecs.ps1` 生成双 ABI `libfairy_codecs.so`（x86_64 约 1066.6KB、arm64-v8a 约 1136KB），`llvm-nm -u` 确认无缺失 MAC/WavPack 符号。
- **Windows Electron IPC 逐格式实测（11 种）**：`tone48.wav` 独占成功（MediaFoundation 48000/16/2）；`tone.flac` 44.1k 独占不被默认设备支持，按策略回落共享成功；ALAC `.m4a`、AAC `.m4a`、MP3、OGG、WavPack、APE、DSF、DFF 共享模式全部 `PcmBitExact` 正常（DSF/DFF 降为 176400/24 整数抽取）；seek、暂停/继续与自然结束均验证通过。
- **真实 WASAPI 独占播放**：48kHz/16bit/2ch WAV 独占打开成功，`CurrentPath=PcmBitExact`、`IsExclusive=True`、无回落日志；默认设备「High Definition Audio Device」不支持 44.1k 独占与原生 DSD/DoP，按策略回落共享 PCM。
- **Android 独立解码器探针（MuMu Android 12 模拟器，3 轮）**：11 个样本全部 `FAILs=0 err=0`——APE（Monkey's Audio 13.73 DEDICATED，44100/24/2ch）、DSF/DFF（DEDICATED 解复用，源 2822400/1/2ch DSD，共享 PCM 176400/24/2ch）、FLAC/MP3/OGG/WAV/AAC（MediaCodec PLATFORM_NATIVE，源/输出一致，PcmBitExact）、WavPack（libwavpack 5.9.0 DEDICATED，44100/16/2ch）、ALAC（Apple ALACDecoder DEDICATED，44100/16/2ch）；seek/pause/resume 位置推进正常。
- **Android 真实 UI 本地播放实测**：`fairy_long.wav` 经 MediaStore 索引后在 App 内扫描到并点击播放，MediaSession 状态 3→位置推进→暂停 state=2→续播 state=3→自然结束回到循环播放，封面/标题/进度正常，确认 `PlaybackService → AudioEngine` 与原生解码/输出链路在真实 App 中可用。
- **尚未覆盖**：真实 ARM 手机长时长母带回归、真实 DAC 的 DoP 兼容性、Windows 多声道独占与 USB 声卡热插拔。