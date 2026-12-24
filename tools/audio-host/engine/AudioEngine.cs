// 音频引擎编排器：解码 -> (直通/DoP/整数抽取) -> 输出抽象；独占打开失败按策略回落
using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;

namespace FairyMusic.Audio
{
    public sealed class AudioEngine : IDisposable
    {
        private readonly DecoderRegistry decoders;
        private readonly AudioOutputRegistry outputs = new AudioOutputRegistry();
        private IAudioDecoder decoder;
        private IAudioOutput output;
        private AudioPathDecision decision;
        private DeviceCapabilities activeDevice;
        private OutputPreferences prefs = new OutputPreferences();
        private CancellationTokenSource cts;
        private Task pipeline;
        private DopPacker dopPacker;
        private DsdPcmDecimator dsdDecimator;
        private byte[] dopCarry;
        private long positionUs;
        private volatile bool started;
        private volatile bool suppressStopped;
        private volatile bool completed;
        private volatile bool stopEventFired;
        private float volume = 1f;
        private bool disposed;
        private readonly object lifecycleGate = new object();
        private readonly List<string> fallbackLog = new List<string>();

        public string CurrentPath { get { return decision != null ? decision.Path.ToString() : ""; } }
        public AudioOutputFormat ActiveOutputFormat { get; private set; }
        public bool IsExclusive { get { return output != null && output.IsExclusive; } }
        public IList<string> FallbackLog { get { return fallbackLog; } }
        public double PositionSeconds { get { return Interlocked.Read(ref positionUs) / 1000000.0; } }
        public TimeSpan Latency { get { return output != null ? output.Latency : TimeSpan.Zero; } }
        public bool IsCompleted { get { return completed; } }
        public Exception LastError { get; private set; }
        public AudioFormatInfo SourceFormat { get { return decoder != null ? decoder.Format : null; } }
        public string DecoderName { get { return decoder != null ? decoder.Name : ""; } }
        public event EventHandler<OutputStoppedEventArgs> PlaybackStopped;

        public AudioEngine()
        {
            decoders = DefaultCodecSetup.CreateRegistry();
            outputs.Register(new WasapiOutputFactory());
        }

        public DecoderRegistry Decoders { get { return decoders; } }
        public AudioOutputRegistry Outputs { get { return outputs; } }

        public async Task OpenAsync(string filePath, string preferredDeviceId, OutputPreferences preferences, CancellationToken ct)
        {
            prefs = preferences ?? new OutputPreferences();
            volume = prefs.Volume;
            decoder = await decoders.OpenAsync(filePath, new DecoderOptions(), ct).ConfigureAwait(false);
            DeviceCapabilities device = PickDevice(preferredDeviceId);
            if (device == null)
            {
                decoder.Dispose(); decoder = null;
                throw new AudioException(AudioErrorCode.DeviceNotFound, "没有可用的音频输出设备");
            }
            activeDevice = device;
            fallbackLog.Clear();
            AudioPathDecision probe = AudioPathPlanner.Decide(decoder.Format, device, prefs);
            if (!probe.Possible && !probe.RequiresResample)
            {
                fallbackLog.Add("no-path:" + probe.Error + ":" + probe.Reason);
                decoder.Dispose(); decoder = null;
                throw new AudioException(AudioErrorCode.NoCompatiblePath, "没有可用的输出路径：" + probe.Reason);
            }
            if (!TryOpenWithFallback(device, ct))
            {
                decoder.Dispose(); decoder = null;
                throw new AudioException(AudioErrorCode.NoCompatiblePath, "无法打开音频输出：" + string.Join("; ", fallbackLog.ToArray()));
            }
            PrepareTransform();
        }

        private DeviceCapabilities PickDevice(string preferredDeviceId)
        {
            IList<DeviceCapabilities> devices = outputs.EnumerateDevices();
            if (devices.Count == 0) return null;
            if (!String.IsNullOrEmpty(preferredDeviceId))
            {
                for (int i = 0; i < devices.Count; i++)
                    if (String.Equals(devices[i].DeviceId, preferredDeviceId, StringComparison.OrdinalIgnoreCase)) return devices[i];
            }
            for (int i = 0; i < devices.Count; i++) if (devices[i].IsDefault) return devices[i];
            return devices[0];
        }

        private bool TryOpenWithFallback(DeviceCapabilities device, CancellationToken ct)
        {
            AudioFormatInfo src = decoder.Format;
            OutputPreferences attempt = ClonePrefs(prefs, true, true, true, prefs.AllowResample);
            for (int guard = 0; guard < 5; guard++)
            {
                AudioPathDecision d = AudioPathPlanner.Decide(src, device, attempt);
                if (!d.Possible)
                {
                    fallbackLog.Add("no-path:" + d.Error + ":" + d.Reason);
                    return false;
                }
                if (d.RequiresResample)
                {
                    fallbackLog.Add("resample-not-built");
                    return false;
                }
                IAudioOutputFactory factory = outputs.FindFactoryFor(d.OutputFormat);
                if (factory == null) { fallbackLog.Add("no-output-factory"); return false; }
                IAudioOutput candidate = factory.Create();
                OutputOpenResult res;
                try { res = candidate.Open(device, d.OutputFormat, attempt); }
                catch (Exception ex) { res = new OutputOpenResult(); res.Error = AudioErrorCode.InternalError; res.Message = ex.Message; }
                if (res.Success)
                {
                    output = candidate;
                    decision = d;
                    ActiveOutputFormat = res.ActualFormat ?? d.OutputFormat;
                    candidate.SetVolume(volume);
                    candidate.Stopped += OnOutputStopped;
                    return true;
                }
                fallbackLog.Add(d.Path + "->" + res.Error + ":" + res.Message);
                candidate.Dispose();
                ct.ThrowIfCancellationRequested();

                if (d.Path == OutputPath.NativeDsdStream) attempt.AllowNativeDsd = false;
                else if (d.Path == OutputPath.Dop) attempt.AllowDop = false;
                else if (d.Path == OutputPath.PcmBitExact)
                {
                    if (d.OutputFormat.Exclusive) { attempt.PreferExclusive = false; }
                    else return false;
                }
                else return false;
            }
            return false;
        }

        private void OnOutputStopped(object sender, OutputStoppedEventArgs e)
        {
            if (suppressStopped && e.Reason == AudioErrorCode.None) return;
            if (e.Reason != AudioErrorCode.None && !suppressStopped)
            {
                LastError = new AudioException(e.Reason, e.Message);
                FireStopped(e);
            }
        }

        private void FireStopped(OutputStoppedEventArgs e)
        {
            if (stopEventFired) return;
            stopEventFired = true;
            EventHandler<OutputStoppedEventArgs> h = PlaybackStopped;
            if (h != null) h(this, e);
        }

        private void PrepareTransform()
        {
            dopPacker = null; dsdDecimator = null; dopCarry = null;
            if (decision.Path == OutputPath.Dop) dopPacker = new DopPacker();
            else if (decoder.Format.IsDsd && decision.TargetFormat != null && !decision.TargetFormat.IsDsd && !decision.RequiresResample)
            {
                int ratio = decoder.Format.DsdRate / Math.Max(1, decision.TargetFormat.SampleRate);
                dsdDecimator = new DsdPcmDecimator(decoder.Format.Channels, ratio, decision.TargetFormat.BitsPerSample);
            }
        }

        public async Task StartAsync(CancellationToken ct)
        {
            lock (lifecycleGate)
            {
                if (output == null) throw new AudioException(AudioErrorCode.DeviceNotFound, "尚未打开输出");
                if (started) return;
                cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                completed = false; stopEventFired = false; suppressStopped = false;
                started = true;
            }
            await output.StartAsync(cts.Token).ConfigureAwait(false);
            pipeline = Task.Run(delegate { RunPipeline(cts.Token); });
        }

        private void RunPipeline(CancellationToken ct)
        {
            try
            {
                while (!ct.IsCancellationRequested)
                {
                    DecodedAudioChunk chunk = decoder.ReadChunkAsync(ct).GetAwaiter().GetResult();
                    if (chunk == null) break;
                    Interlocked.Exchange(ref positionUs, chunk.TimestampUs);
                    byte[] payload = chunk.Data;
                    int offset = chunk.Offset;
                    int count = chunk.Count;
                    int chunkChannels = chunk.Channels > 0 ? chunk.Channels : decoder.Format.Channels;

                    if (decision.Path == OutputPath.Dop)
                    {
                        WriteDop(payload, offset, count, chunkChannels, ct);
                    }
                    else if (dsdDecimator != null)
                    {
                        byte[] outBuf = dsdDecimator.Process(payload, offset, count);
                        if (outBuf.Length > 0) output.WriteAsync(outBuf, 0, outBuf.Length, ct).GetAwaiter().GetResult();
                    }
                    else
                    {
                        output.WriteAsync(payload, offset, count, ct).GetAwaiter().GetResult();
                    }
                }
                if (decision.Path == OutputPath.Dop && dopCarry != null && dopCarry.Length > 0 && !ct.IsCancellationRequested)
                {
                    int group = Math.Max(1, decoder.Format.Channels) * 2;
                    byte[] padded = new byte[group];
                    Buffer.BlockCopy(dopCarry, 0, padded, 0, dopCarry.Length);
                    WriteDop(padded, 0, padded.Length, decoder.Format.Channels, ct);
                }
                if (output != null && !ct.IsCancellationRequested) output.DrainAsync(ct).GetAwaiter().GetResult();
                if (!ct.IsCancellationRequested && !suppressStopped)
                {
                    completed = true;
                    OutputStoppedEventArgs args = new OutputStoppedEventArgs();
                    args.Reason = AudioErrorCode.None; args.Message = "ended";
                    FireStopped(args);
                }
            }
            catch (OperationCanceledException) { }
            catch (Exception ex)
            {
                LastError = ex;
                if (!ct.IsCancellationRequested && !suppressStopped)
                {
                    OutputStoppedEventArgs args = new OutputStoppedEventArgs();
                    args.Reason = (ex is AudioException) ? ((AudioException)ex).Code : AudioErrorCode.DecodeFailed;
                    args.Message = ex.Message;
                    FireStopped(args);
                }
            }
        }

        private void WriteDop(byte[] payload, int offset, int count, int channels, CancellationToken ct)
        {
            int group = channels * 2;
            int total = count;
            int srcOffset = offset;
            byte[] work;
            if (dopCarry != null && dopCarry.Length > 0)
            {
                work = new byte[dopCarry.Length + count];
                Buffer.BlockCopy(dopCarry, 0, work, 0, dopCarry.Length);
                Buffer.BlockCopy(payload, offset, work, dopCarry.Length, count);
                srcOffset = 0; total = work.Length;
                dopCarry = null;
            }
            else
            {
                work = payload;
            }
            int usable = total - (total % group);
            if (usable > 0)
            {
                byte[] outBuf = new byte[(usable / group) * channels * 3];
                int written = dopPacker.Pack(work, srcOffset, usable, channels, outBuf, 0);
                output.WriteAsync(outBuf, 0, written, ct).GetAwaiter().GetResult();
            }
            int remain = total - usable;
            if (remain > 0)
            {
                dopCarry = new byte[remain];
                Buffer.BlockCopy(work, srcOffset + usable, dopCarry, 0, remain);
            }
        }

        /// <summary>定位：未开始播放时只移动解码器；已开始时重建输出管线并从目标位置继续</summary>
        public async Task SeekAsync(double seconds, CancellationToken ct)
        {
            if (seconds < 0) seconds = 0;
            long targetUs = (long)(seconds * 1000000.0);
            if (!started)
            {
                await decoder.SeekAsync(targetUs, ct).ConfigureAwait(false);
                Interlocked.Exchange(ref positionUs, targetUs);
                return;
            }
            CancellationTokenSource oldCts;
            Task oldPipeline;
            IAudioOutput oldOutput;
            lock (lifecycleGate)
            {
                if (!started || activeDevice == null || disposed) throw new InvalidOperationException("尚未开始播放");
                suppressStopped = true;
                oldCts = cts; oldPipeline = pipeline; oldOutput = output;
            }
            try { if (oldCts != null) oldCts.Cancel(); } catch { }
            try { if (oldOutput != null) { oldOutput.Stopped -= OnOutputStopped; await oldOutput.StopAsync().ConfigureAwait(false); } } catch { }
            if (oldPipeline != null) { try { await Task.WhenAny(oldPipeline, Task.Delay(1000)).ConfigureAwait(false); } catch { } }
            try { if (oldOutput != null) oldOutput.Dispose(); } catch { }
            if (oldCts != null) { try { oldCts.Dispose(); } catch { } }

            await decoder.SeekAsync(targetUs, ct).ConfigureAwait(false);
            Interlocked.Exchange(ref positionUs, targetUs);
            completed = false; LastError = null; stopEventFired = false;

            bool opened = TryOpenWithFallback(activeDevice, ct);
            if (!opened) throw new AudioException(AudioErrorCode.NoCompatiblePath, "定位后无法重新打开音频输出");
            PrepareTransform();
            CancellationTokenSource newCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            lock (lifecycleGate) { cts = newCts; suppressStopped = false; }
            await output.StartAsync(newCts.Token).ConfigureAwait(false);
            pipeline = Task.Run(delegate { RunPipeline(newCts.Token); });
        }

        public void Pause() { if (output != null) output.Pause(); }
        public void Resume() { if (output != null) output.Resume(); }
        public void SetVolume(float v)
        {
            volume = v < 0f ? 0f : (v > 1f ? 1f : v);
            if (output != null) output.SetVolume(volume);
        }

        public async Task StopAsync()
        {
            CancellationTokenSource localCts;
            Task localPipeline;
            IAudioOutput localOutput;
            lock (lifecycleGate)
            {
                suppressStopped = true; started = false;
                localCts = cts; localPipeline = pipeline; localOutput = output;
            }
            if (localCts != null) { try { localCts.Cancel(); } catch { } }
            if (localOutput != null) { try { localOutput.Stopped -= OnOutputStopped; await localOutput.StopAsync().ConfigureAwait(false); } catch { } }
            if (localPipeline != null) { try { await Task.WhenAny(localPipeline, Task.Delay(1000)).ConfigureAwait(false); } catch { } }
        }

        private static OutputPreferences ClonePrefs(OutputPreferences p, bool allowNativeDsd, bool allowDop, bool allowPcmFallback, bool allowResample)
        {
            OutputPreferences c = new OutputPreferences();
            c.DeviceId = p.DeviceId;
            c.PreferExclusive = p.PreferExclusive;
            c.AllowNativeDsd = allowNativeDsd;
            c.AllowDop = allowDop;
            c.AllowPcmFallback = allowPcmFallback;
            c.AllowResample = allowResample;
            c.BufferDurationMs = p.BufferDurationMs;
            c.PrebufferMs = p.PrebufferMs;
            c.Volume = p.Volume;
            c.LowLatency = p.LowLatency;
            c.PreferUsbDevice = p.PreferUsbDevice;
            return c;
        }

        public void Dispose()
        {
            if (disposed) return; disposed = true;
            suppressStopped = true;
            try { if (cts != null) cts.Cancel(); } catch { }
            try { if (output != null) { output.Stopped -= OnOutputStopped; output.Dispose(); } } catch { }
            try { if (decoder != null) decoder.Dispose(); } catch { }
            output = null; decoder = null;
        }
    }
}