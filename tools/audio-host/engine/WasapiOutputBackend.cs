// Windows 输出后端框架：WASAPI 独占 / 共享 + 设备能力探测
// 前置校验：IsFormatSupported(Exclusive, exactFormat) -> Initialize -> 映射 HRESULT -> 失败由 AudioEngine 回落
using System;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using NAudio.CoreAudioApi;
using NAudio.Wave;

namespace FairyMusic.Audio
{
    public sealed class WasapiOutputFactory : IAudioOutputFactory
    {
        private static readonly int[] ProbeRates = new int[] { 44100, 48000, 88200, 96000, 176400, 192000, 352800, 384000 };
        private static readonly int[] ProbeBits = new int[] { 16, 24, 32 };

        public string Name { get { return "WASAPI"; } }

        public IList<DeviceCapabilities> EnumerateDevices()
        {
            List<DeviceCapabilities> result = new List<DeviceCapabilities>();
            string defaultId = "";
            try
            {
                using (MMDeviceEnumerator en = new MMDeviceEnumerator())
                {
                    try { defaultId = en.GetDefaultAudioEndpoint(DataFlow.Render, Role.Multimedia).ID; } catch { }
                    MMDeviceCollection devices = en.EnumerateAudioEndPoints(DataFlow.Render, DeviceState.Active);
                    for (int i = 0; i < devices.Count; i++) result.Add(ProbeDevice(devices[i], defaultId));
                }
            }
            catch { }
            return result;
        }

        internal static MMDeviceEnumerator NewEnumerator() { return new MMDeviceEnumerator(); }

        internal static MMDevice FindDevice(string deviceId)
        {
            MMDeviceEnumerator en = new MMDeviceEnumerator();
            if (!String.IsNullOrEmpty(deviceId))
            {
                try { return en.GetDevice(deviceId); } catch { }
            }
            return en.GetDefaultAudioEndpoint(DataFlow.Render, Role.Multimedia);
        }

        public static DeviceCapabilities ProbeDevice(MMDevice dev, string defaultId)
        {
            DeviceCapabilities caps = new DeviceCapabilities();
            caps.DeviceId = dev.ID;
            caps.Name = dev.FriendlyName;
            caps.IsDefault = (defaultId.Length > 0 && String.Equals(dev.ID, defaultId, StringComparison.OrdinalIgnoreCase));
            string upper = (dev.FriendlyName ?? "").ToUpperInvariant();
            caps.IsUsb = upper.Contains("USB") || upper.Contains("DAC");
            caps.Driver = "WASAPI";
            caps.SupportsNativeDsd = false; // 通用 WASAPI 不暴露原生 DSD，需 ASIO/厂商驱动扩展；不在默认后端中启用
            try
            {
                WaveFormat mix = dev.AudioClient.MixFormat;
                if (mix != null)
                {
                    caps.MixSampleRate = mix.SampleRate;
                    caps.MixBitsPerSample = mix.BitsPerSample;
                    caps.MixChannels = mix.Channels;
                    caps.MixIsFloat = mix.Encoding == WaveFormatEncoding.IeeeFloat;
                }
            }
            catch { caps.MixSampleRate = 48000; caps.MixBitsPerSample = 24; caps.MixChannels = 2; }

            List<int> rates = new List<int>();
            List<int> bits = new List<int>();
            List<int> channels = new List<int>();
            bool anyExclusive = false;
            int stereoCh = 2;
            for (int r = 0; r < ProbeRates.Length; r++)
            {
                int rate = ProbeRates[r];
                bool rateOk = false;
                for (int b = 0; b < ProbeBits.Length; b++)
                {
                    int bit = ProbeBits[b];
                    if (ProbeExclusive(dev, rate, bit, stereoCh))
                    {
                        rateOk = true;
                        if (!bits.Contains(bit)) bits.Add(bit);
                        anyExclusive = true;
                    }
                }
                if (rateOk && !rates.Contains(rate)) rates.Add(rate);
                if (caps.MixChannels > 2)
                {
                    for (int b = 0; b < ProbeBits.Length; b++)
                    {
                        int bit = ProbeBits[b];
                        if (ProbeExclusive(dev, rate, bit, caps.MixChannels))
                        {
                            anyExclusive = true;
                            if (!bits.Contains(bit)) bits.Add(bit);
                            if (!channels.Contains(caps.MixChannels)) channels.Add(caps.MixChannels);
                        }
                    }
                }
            }
            if (!channels.Contains(2)) channels.Add(2);
            caps.SupportedSampleRates = rates.ToArray();
            caps.SupportedBitDepths = bits.ToArray();
            caps.SupportedChannels = channels.ToArray();
            caps.SupportsExclusive = anyExclusive;
            // Windows 10+ WASAPI 共享模式由 NAudio 启用 AUTO_CONVERTPCM | SRC_DEFAULT_QUALITY：
            // 任意合法 PCM 格式可交给系统音频引擎混音，应用层不做重采样
            caps.SupportsBitExactShared = true;
            caps.SharedAcceptsAnyPcm = true;

            List<int> dopRates = new List<int>();
            int[] dopCandidates = new int[] { 176400, 352800, 705600 };
            for (int i = 0; i < dopCandidates.Length; i++)
            {
                if (ProbeExclusive(dev, dopCandidates[i], 24, 2)) dopRates.Add(dopCandidates[i]);
            }
            caps.DopSampleRates = dopRates.ToArray();
            caps.SupportsDop = dopRates.Count > 0;
            return caps;
        }

        private static bool ProbeExclusive(MMDevice dev, int rate, int bits, int channels)
        {
            try
            {
                WaveFormat fmt = channels > 2
                    ? (WaveFormat)MakeExtensible(rate, bits, channels, MaskForChannels(channels))
                    : new WaveFormat(rate, bits, channels);
                WaveFormatExtensible closest;
                return dev.AudioClient.IsFormatSupported(AudioClientShareMode.Exclusive, fmt, out closest);
            }
            catch { return false; }
        }

        public IAudioOutput Create() { return new WasapiOutput(); }

        internal static int MaskForChannels(int ch)
        {
            if (ch == 1) return 0x4;
            if (ch == 2) return 0x3;
            if (ch == 4) return 0x33;
            if (ch == 6) return 0x3F;
            if (ch == 8) return 0x63F;
            return 0;
        }

        internal static WaveFormatExtensible MakeExtensible(int rate, int bits, int channels, int mask)
        {
            WaveFormatExtensible ext = new WaveFormatExtensible(rate, bits, channels);
            try
            {
                FieldInfo fi = typeof(WaveFormatExtensible).GetField("dwChannelMask", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public);
                if (fi != null) fi.SetValue(ext, mask);
            }
            catch { }
            return ext;
        }
    }

    /// <summary>阻塞式推送 WaveProvider：解码线程写、WASAPI 读线程拉，环形缓冲控制内存上限</summary>
    internal sealed class PushWaveProvider : IWaveProvider
    {
        private readonly object gate = new object();
        private readonly byte[] ring;
        private int readPos, writePos, count;
        private bool endOfStream;
        private readonly WaveFormat format;

        public PushWaveProvider(WaveFormat format, int capacityBytes)
        {
            this.format = format;
            this.ring = new byte[Math.Max(format.BlockAlign * 1024, capacityBytes)];
        }

        public WaveFormat WaveFormat { get { return format; } }
        public int BufferedBytes { get { lock (gate) return count; } }
        private volatile float gain = 1f;
        public void SetGain(float g) { gain = g < 0f ? 0f : (g > 1f ? 1f : g); }

        public void Write(byte[] data, int offset, int len, CancellationToken ct)
        {
            if (len <= 0) return;
            lock (gate)
            {
                while (len > 0 && !endOfStream)
                {
                    int free = ring.Length - count;
                    if (free == 0)
                    {
                        Monitor.Wait(gate, 50);
                        ct.ThrowIfCancellationRequested();
                        continue;
                    }
                    int n = Math.Min(Math.Min(free, len), ring.Length - writePos);
                    Buffer.BlockCopy(data, offset, ring, writePos, n);
                    writePos = (writePos + n) % ring.Length;
                    count += n; offset += n; len -= n;
                    Monitor.PulseAll(gate);
                }
            }
        }

        public void MarkEnd() { lock (gate) { endOfStream = true; Monitor.PulseAll(gate); } }

        public int Read(byte[] buffer, int offset, int countRequested)
        {
            int n;
            lock (gate)
            {
                while (count == 0 && !endOfStream) Monitor.Wait(gate, 50);
                if (count == 0 && endOfStream) return 0;
                n = Math.Min(Math.Min(countRequested, count), ring.Length - readPos);
                Buffer.BlockCopy(ring, readPos, buffer, offset, n);
                readPos = (readPos + n) % ring.Length;
                count -= n;
                Monitor.PulseAll(gate);
            }
            float g = gain;
            if (g < 0.999f) PcmGain.Apply(buffer, offset, n, format, g);
            return n;
        }
    }

    public sealed class WasapiOutput : IAudioOutput
    {
        private WasapiOut output;
        private PushWaveProvider provider;
        private AudioOutputFormat outputFormat;
        private MMDevice device;
        private bool stopping;
        private bool pausedByStop;
        private float volume = 1f;
        public string Name { get { return "WASAPI"; } }
        public bool IsExclusive { get; private set; }
        public AudioOutputFormat Format { get { return outputFormat; } }
        public event EventHandler<OutputStoppedEventArgs> Stopped;

        public OutputOpenResult Open(DeviceCapabilities caps, AudioOutputFormat format, OutputPreferences prefs)
        {
            OutputOpenResult res = new OutputOpenResult();
            res.RequestedPath = format != null ? format.Path : OutputPath.PcmBitExact;
            res.IsExclusive = format != null && format.Exclusive;
            try
            {
                if (caps == null || format == null) throw new AudioException(AudioErrorCode.InternalError, "缺少设备或目标格式");
                device = WasapiOutputFactory.FindDevice(caps.DeviceId);
                bool wantExclusive = format.Exclusive;
                WaveFormat wf;
                if (format.WireFormat == SampleFormat.PcmF32)
                    wf = WaveFormat.CreateIeeeFloatWaveFormat(format.SampleRate, format.Channels);
                else if (format.Channels > 2)
                    wf = WasapiOutputFactory.MakeExtensible(format.SampleRate, format.BitsPerSample, format.Channels, format.ChannelMask > 0 ? format.ChannelMask : WasapiOutputFactory.MaskForChannels(format.Channels));
                else
                    wf = new WaveFormat(format.SampleRate, format.BitsPerSample, format.Channels);

                if (wantExclusive)
                {
                    WaveFormatExtensible closest;
                    bool ok = false;
                    try { ok = device.AudioClient.IsFormatSupported(AudioClientShareMode.Exclusive, wf, out closest); } catch { ok = false; }
                    if (!ok)
                    {
                        res.Error = AudioErrorCode.FormatUnsupported;
                        res.Message = "独占模式不支持 " + format.SampleRate + "Hz/" + format.BitsPerSample + "bit/" + format.Channels + "ch";
                        return res;
                    }
                }
                // 共享模式：NAudio 以 AutoConvertPcm | SrcDefaultQuality 初始化 WASAPI，
                // 源 PCM 格式直接交给 Windows 音频引擎混音，应用层不做重采样

                int bufferBytes = Math.Max(wf.BlockAlign * 4096, (int)(wf.AverageBytesPerSecond * Math.Max(50, prefs != null ? prefs.BufferDurationMs : 200) / 1000));
                provider = new PushWaveProvider(wf, bufferBytes);
                provider.SetGain(volume);
                output = new WasapiOut(device, wantExclusive ? AudioClientShareMode.Exclusive : AudioClientShareMode.Shared, true, Math.Max(50, prefs != null ? prefs.BufferDurationMs : 200));
                output.PlaybackStopped += new EventHandler<StoppedEventArgs>(OnPlaybackStopped);
                output.Init(provider);
                IsExclusive = wantExclusive;
                outputFormat = format;
                res.Success = true;
                res.ActualFormat = format;
                res.IsExclusive = wantExclusive;
                res.BufferFrames = provider.WaveFormat.BlockAlign > 0 ? bufferBytes / provider.WaveFormat.BlockAlign : 0;
                return res;
            }
            catch (AudioException ex)
            {
                res.Error = ex.Code; res.Message = ex.Message; return res;
            }
            catch (Exception ex)
            {
                int hr = Marshal.GetHRForException(ex);
                res.Error = MapError(hr, ex);
                res.Message = ex.Message;
                return res;
            }
        }

        private static AudioErrorCode MapError(int hr, Exception ex)
        {
            // AUDCLNT_E_DEVICE_IN_USE / AUDCLNT_E_EXCLUSIVE_MODE_NOT_ALLOWED / AUDCLNT_E_UNSUPPORTED_FORMAT
            if (hr == unchecked((int)0x8889000A)) return AudioErrorCode.DeviceBusy;
            if (hr == unchecked((int)0x88890008)) return AudioErrorCode.FormatUnsupported;
            if (hr == unchecked((int)0x8889000E)) return AudioErrorCode.ExclusiveNotAllowed;
            if (hr == unchecked((int)0x88890004)) return AudioErrorCode.DeviceNotFound;
            string msg = (ex != null && ex.Message != null) ? ex.Message.ToLowerInvariant() : "";
            if (msg.Contains("already in use") || msg.Contains("device in use")) return AudioErrorCode.DeviceBusy;
            if (msg.Contains("not supported") || msg.Contains("unsupported")) return AudioErrorCode.FormatUnsupported;
            return AudioErrorCode.DeviceLost;
        }

        private void OnPlaybackStopped(object sender, StoppedEventArgs e)
        {
            if (stopping || pausedByStop) return;
            EventHandler<OutputStoppedEventArgs> h = Stopped;
            if (h == null) return;
            OutputStoppedEventArgs args = new OutputStoppedEventArgs();
            args.Reason = e.Exception != null ? AudioErrorCode.DeviceLost : AudioErrorCode.None;
            args.Message = e.Exception != null ? e.Exception.Message : "ended";
            h(this, args);
        }

        public Task StartAsync(CancellationToken ct)
        {
            if (output == null) throw new AudioException(AudioErrorCode.DeviceNotFound, "输出尚未打开");
            stopping = false;
            output.Play();
            return Task.FromResult(0);
        }

        public Task WriteAsync(byte[] buffer, int offset, int count, CancellationToken ct)
        {
            if (provider == null) throw new AudioException(AudioErrorCode.DeviceLost, "输出已经关闭");
            return Task.Run(delegate { provider.Write(buffer, offset, count, ct); }, ct);
        }

        public async Task DrainAsync(CancellationToken ct)
        {
            if (provider == null) return;
            while (provider.BufferedBytes > 0 && !ct.IsCancellationRequested)
                await Task.Delay(20, ct).ConfigureAwait(false);
        }

        public void Pause()
        {
            try
            {
                if (output == null) return;
                if (IsExclusive)
                {
                    // 独占模式下直接 Pause 部分驱动会持续输出噪声，改为 Stop 并由 Resume 重启
                    pausedByStop = true;
                    output.Stop();
                }
                else output.Pause();
            }
            catch { }
        }

        public void Resume()
        {
            try
            {
                if (output == null) return;
                if (pausedByStop) { pausedByStop = false; }
                output.Play();
            }
            catch { }
        }

        public void SetVolume(float v)
        {
            volume = v < 0f ? 0f : (v > 1f ? 1f : v);
            if (provider != null) provider.SetGain(volume);
        }

        public Task StopAsync()
        {
            stopping = true;
            try { if (provider != null) provider.MarkEnd(); } catch { }
            try { if (output != null) output.Stop(); } catch { }
            return Task.FromResult(0);
        }

        public long PlayedFrames
        {
            get
            {
                if (provider == null || outputFormat == null) return 0;
                int block = outputFormat.Channels * (outputFormat.BitsPerSample / 8);
                if (block <= 0) return 0;
                long buffered = provider.BufferedBytes;
                // 由调用方维护已写入字节数；这里给出已消费近似值，精确位置应结合 AudioClock 校正
                return buffered / block;
            }
        }

        public TimeSpan Latency
        {
            get
            {
                if (provider == null) return TimeSpan.Zero;
                double sec = 0;
                try { sec = provider.BufferedBytes / (double)provider.WaveFormat.AverageBytesPerSecond; } catch { }
                return TimeSpan.FromSeconds(sec);
            }
        }

        public void Dispose()
        {
            try { if (output != null) { output.PlaybackStopped -= OnPlaybackStopped; output.Stop(); output.Dispose(); } } catch { }
            output = null; provider = null;
            try { if (device != null) device.Dispose(); } catch { }
            device = null;
        }
    }
}