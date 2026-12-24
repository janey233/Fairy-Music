// SonaAudio — Sona Music 的 Windows 音频输出助手
// 用法：
//   SonaAudio.exe list
//       输出可用输出设备（JSON 数组）：id / name / isDefault / usb / channels / sampleRate / bits
//   SonaAudio.exe play --device <id> --url <url> --volume <0..1> [--start <sec>] [--meta <base64-json>] [--mirror <deviceId>] [--channels <0|2|4|6|8>]
//       WASAPI 独占（Exclusive）模式播放，通过 stdin 接收控制命令，stdout 输出 JSON 事件
//       v5.50：--channels 0/不传=自动（设备混音为 4/6/8 声道时先尝试对应多声道，再回退立体声）；2=立体声；4=4.0；6=5.1；8=7.1
//              多声道使用 WaveFormatExtensible + 标准 ChannelMask，立体声源经 ChannelUpmixProvider 矩阵上混
//       v5.50：SonaAudio.exe selftest — 校验多声道上混器（通道数 / 帧数 / 声道取值）并输出 JSON
//       命令：play | pause | seek <sec> | volume <0..1> | stop | quit
//       事件：ready / state / pos / ended / stopped / error / warn
//       v5.31：--meta 携带曲目信息（title/artist/album/cover）时，通过系统媒体会话（GSMTC）发布，
//              让壁纸引擎（媒体集成）与 Windows 媒体控件在独占模式下也能识别当前歌曲并控制播放；
//              --mirror 指定另一台输出设备时，把同一份 PCM 以共享模式镜像过去（供壁纸引擎音频可视化采集）
// 依赖：NAudio.Core.dll、NAudio.Wasapi.dll（与 exe 位于同一目录）；系统 WinMetadata（编译期）
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using NAudio.CoreAudioApi;
using NAudio.MediaFoundation;
using NAudio.Wave;
using FairyMusic.Audio;
using Windows.Media;
using Windows.Storage.Streams;

namespace SonaAudioHost
{
    /// <summary>把任意位深的 PCM / IEEE Float 音频按音量缩放（独占模式下由软件完成音量控制）</summary>
    class VolumeWaveProvider : IWaveProvider
    {
        private readonly IWaveProvider source;
        public float Volume = 1f;
        /// <summary>v5.31：镜像输出环形缓冲（非空时把缩放后的 PCM 复制一份给镜像设备）</summary>
        public MirrorBuffer Mirror;

        public VolumeWaveProvider(IWaveProvider source) { this.source = source; }

        public WaveFormat WaveFormat { get { return source.WaveFormat; } }

        public int Read(byte[] buffer, int offset, int count)
        {
            int read = source.Read(buffer, offset, count);
            float v = Volume;
            if (v < 0f) v = 0f;
            if (v > 1f) v = 1f;
            if (read > 0 && v != 1f) Scale(buffer, offset, read, v);
            if (read > 0 && Mirror != null) Mirror.Write(buffer, offset, read);
            return read;
        }

        private void Scale(byte[] buffer, int offset, int read, float v)
        {
            WaveFormat wf = source.WaveFormat;
            int bits = wf.BitsPerSample;
            bool isFloat = wf.Encoding == WaveFormatEncoding.IeeeFloat && bits == 32;

            if (bits == 16 && !isFloat)
            {
                int end = offset + read - 1;
                for (int i = offset; i < end; i += 2)
                {
                    short s = (short)(buffer[i] | (buffer[i + 1] << 8));
                    int nv = (int)(s * v);
                    if (nv > 32767) nv = 32767; else if (nv < -32768) nv = -32768;
                    buffer[i] = (byte)(nv & 0xff);
                    buffer[i + 1] = (byte)((nv >> 8) & 0xff);
                }
            }
            else if (bits == 24 && !isFloat)
            {
                int end = offset + read - 2;
                for (int i = offset; i < end; i += 3)
                {
                    int val = buffer[i] | (buffer[i + 1] << 8) | (buffer[i + 2] << 16);
                    if ((val & 0x800000) != 0) val |= unchecked((int)0xff000000);
                    int nv = (int)(val * (double)v);
                    if (nv > 8388607) nv = 8388607; else if (nv < -8388608) nv = -8388608;
                    buffer[i] = (byte)(nv & 0xff);
                    buffer[i + 1] = (byte)((nv >> 8) & 0xff);
                    buffer[i + 2] = (byte)((nv >> 16) & 0xff);
                }
            }
            else if (bits == 32)
            {
                int end = offset + read - 3;
                for (int i = offset; i < end; i += 4)
                {
                    if (isFloat)
                    {
                        float f = BitConverter.ToSingle(buffer, i) * v;
                        byte[] b = BitConverter.GetBytes(f);
                        buffer[i] = b[0]; buffer[i + 1] = b[1]; buffer[i + 2] = b[2]; buffer[i + 3] = b[3];
                    }
                    else
                    {
                        int val = BitConverter.ToInt32(buffer, i);
                        int nv = (int)(val * (double)v);
                        byte[] b = BitConverter.GetBytes(nv);
                        buffer[i] = b[0]; buffer[i + 1] = b[1]; buffer[i + 2] = b[2]; buffer[i + 3] = b[3];
                    }
                }
            }
        }
    }

    /// <summary>v5.31：线程安全的字节环形缓冲。写端＝独占播放线程，读端＝共享镜像输出线程；写满时丢弃最旧数据，保持低延迟。</summary>
    sealed class MirrorBuffer
    {
        private readonly byte[] data;
        private int readPos, writePos, count;
        private readonly object gate = new object();

        public MirrorBuffer(int capacity) { data = new byte[Math.Max(4096, capacity)]; }

        public void Write(byte[] src, int offset, int len)
        {
            if (len <= 0) return;
            lock (gate)
            {
                if (len >= data.Length)
                {
                    offset += len - data.Length;
                    len = data.Length;
                    readPos = 0; writePos = 0; count = 0;
                }
                int overflow = count + len - data.Length;
                if (overflow > 0)
                {
                    readPos = (readPos + overflow) % data.Length;
                    count -= overflow;
                }
                int first = Math.Min(len, data.Length - writePos);
                System.Buffer.BlockCopy(src, offset, data, writePos, first);
                if (len > first) System.Buffer.BlockCopy(src, offset + first, data, 0, len - first);
                writePos = (writePos + len) % data.Length;
                count += len;
            }
        }

        public int Read(byte[] dst, int offset, int len)
        {
            lock (gate)
            {
                int n = Math.Min(len, count);
                if (n <= 0) return 0;
                int first = Math.Min(n, data.Length - readPos);
                System.Buffer.BlockCopy(data, readPos, dst, offset, first);
                if (n > first) System.Buffer.BlockCopy(data, 0, dst, offset + first, n - first);
                readPos = (readPos + n) % data.Length;
                count -= n;
                return n;
            }
        }

        public void Clear() { lock (gate) { readPos = 0; writePos = 0; count = 0; } }
    }

    /// <summary>v5.31：镜像输出读取端。环形缓冲不够时补静音，保证共享模式输出线程永不阻塞、永不结束。</summary>
    sealed class MirrorReadProvider : IWaveProvider
    {
        private readonly MirrorBuffer buffer;
        private readonly WaveFormat format;

        public MirrorReadProvider(MirrorBuffer buffer, WaveFormat format) { this.buffer = buffer; this.format = format; }

        public WaveFormat WaveFormat { get { return format; } }

        public int Read(byte[] dst, int offset, int count)
        {
            int got = buffer.Read(dst, offset, count);
            if (got < count) Array.Clear(dst, offset + got, count - got);
            return count;
        }
    }

    /// <summary>
    /// v5.50：把中间立体声 PCM（16/24bit）按目标声道布局矩阵上混到 4.0 / 5.1 / 7.1。
    /// 纯软件、零额外依赖：FL/FR 直达；C 取中置；LFE 经一阶低通（约 110Hz）；BL/BR 与 SL/SR 由左右声道带相位差的系数派生。
    /// 输出格式为 WaveFormatExtensible（带标准 ChannelMask：4.0=0x33 / 5.1=0x3F / 7.1=0x63F），交给 WASAPI 独占直通声卡。
    /// </summary>
    sealed class ChannelUpmixProvider : IWaveProvider
    {
        private readonly IWaveProvider source;
        private readonly WaveFormatExtensible outFmt;
        private readonly int inChannels, outChannels, inBits, outBits, inFrame, outFrame;
        private readonly bool inFloat, outFloat;
        private readonly byte[] inBuf = new byte[8192];
        private int inLen;
        private readonly double lfeCoef;
        private double lfeL, lfeR;

        public ChannelUpmixProvider(IWaveProvider source, WaveFormatExtensible outFormat)
        {
            this.source = source;
            this.outFmt = outFormat;
            WaveFormat inf = source.WaveFormat;
            inChannels = Math.Max(1, inf.Channels);
            outChannels = outFormat.Channels;
            inBits = inf.BitsPerSample;
            outBits = outFormat.BitsPerSample;
            inFloat = inf.Encoding == WaveFormatEncoding.IeeeFloat && inBits == 32;
            outFloat = outFormat.Encoding == WaveFormatEncoding.IeeeFloat && outBits == 32;
            inFrame = Math.Max(1, (inBits / 8) * inChannels);
            outFrame = Math.Max(1, (outBits / 8) * outChannels);
            double cutoff = 110.0;
            lfeCoef = 1.0 - Math.Exp(-2.0 * Math.PI * cutoff / Math.Max(8000, outFormat.SampleRate));
        }

        public WaveFormat WaveFormat { get { return outFmt; } }

        public int Read(byte[] dst, int offset, int count)
        {
            int wantFrames = count / outFrame;
            if (wantFrames <= 0) return 0;
            int doneFrames = 0;
            int writePos = offset;
            while (doneFrames < wantFrames)
            {
                if (inLen < inFrame)
                {
                    int need = (wantFrames - doneFrames) * inFrame;
                    int room = inBuf.Length - inLen;
                    if (need > room) need = room;
                    if (need < inFrame) need = inFrame - inLen;
                    int got = source.Read(inBuf, inLen, need);
                    if (got <= 0) break;
                    inLen += got;
                    if (inLen < inFrame) continue;
                }
                int avail = inLen / inFrame;
                if (avail <= 0) continue;
                int use = Math.Min(avail, wantFrames - doneFrames);
                int pos = 0;
                for (int f = 0; f < use; f++)
                {
                    float l, r;
                    if (inChannels >= 2)
                    {
                        l = ReadSample(inBuf, pos);
                        r = ReadSample(inBuf, pos + (inBits / 8));
                    }
                    else
                    {
                        l = ReadSample(inBuf, pos);
                        r = l;
                    }
                    pos += inFrame;
                    WriteFrame(dst, writePos, l, r);
                    writePos += outFrame;
                }
                doneFrames += use;
                int consumed = use * inFrame;
                int rest = inLen - consumed;
                if (rest > 0) System.Buffer.BlockCopy(inBuf, consumed, inBuf, 0, rest);
                inLen = rest;
            }
            return doneFrames * outFrame;
        }

        private float ReadSample(byte[] b, int pos)
        {
            if (inFloat) return BitConverter.ToSingle(b, pos);
            if (inBits == 16) return (short)(b[pos] | (b[pos + 1] << 8)) / 32768f;
            if (inBits == 24)
            {
                int v = b[pos] | (b[pos + 1] << 8) | (b[pos + 2] << 16);
                if ((v & 0x800000) != 0) v |= unchecked((int)0xff000000);
                return v / 8388608f;
            }
            if (inBits == 32) return BitConverter.ToInt32(b, pos) / 2147483648f;
            return 0f;
        }

        private static float Clamp(float v)
        {
            if (v > 0.9999f) return 0.9999f;
            if (v < -0.9999f) return -0.9999f;
            return v;
        }

        private void WriteSample(byte[] dst, int pos, float s)
        {
            s = Clamp(s);
            if (outFloat)
            {
                byte[] fb = BitConverter.GetBytes(s);
                dst[pos] = fb[0]; dst[pos + 1] = fb[1]; dst[pos + 2] = fb[2]; dst[pos + 3] = fb[3];
            }
            else if (outBits == 16)
            {
                int v = (int)Math.Round(s * 32767.0);
                dst[pos] = (byte)(v & 0xff); dst[pos + 1] = (byte)((v >> 8) & 0xff);
            }
            else if (outBits == 24)
            {
                int v = (int)Math.Round(s * 8388607.0);
                dst[pos] = (byte)(v & 0xff); dst[pos + 1] = (byte)((v >> 8) & 0xff); dst[pos + 2] = (byte)((v >> 16) & 0xff);
            }
            else
            {
                int v = (int)Math.Round(s * 2147483647.0);
                byte[] ib = BitConverter.GetBytes(v);
                dst[pos] = ib[0]; dst[pos + 1] = ib[1]; dst[pos + 2] = ib[2]; dst[pos + 3] = ib[3];
            }
        }

        private void WriteFrame(byte[] dst, int pos, float l, float r)
        {
            float sl = Clamp(l), sr = Clamp(r);
            if (outChannels <= 2)
            {
                WriteSample(dst, pos, sl);
                WriteSample(dst, pos + (outBits / 8), sr);
                return;
            }
            float rearL = Clamp(sl * 0.56f + sr * 0.12f);
            float rearR = Clamp(sr * 0.56f + sl * 0.12f);
            if (outChannels == 4)
            {
                int b = outBits / 8;
                WriteSample(dst, pos, sl);
                WriteSample(dst, pos + b, sr);
                WriteSample(dst, pos + b * 2, rearL);
                WriteSample(dst, pos + b * 3, rearR);
                return;
            }
            lfeL += lfeCoef * (sl - lfeL);
            lfeR += lfeCoef * (sr - lfeR);
            float half = (float)(((lfeL + lfeR) * 0.5) * 0.55);
            float c = Clamp((sl + sr) * 0.36f);
            int bs = outBits / 8;
            WriteSample(dst, pos, sl);          // FL
            WriteSample(dst, pos + bs, sr);     // FR
            WriteSample(dst, pos + bs * 2, c);  // FC
            WriteSample(dst, pos + bs * 3, half); // LFE
            WriteSample(dst, pos + bs * 4, rearL); // BL
            WriteSample(dst, pos + bs * 5, rearR); // BR
            if (outChannels >= 8)
            {
                float sideL = Clamp(sl * 0.42f - sr * 0.08f);
                float sideR = Clamp(sr * 0.42f - sl * 0.08f);
                WriteSample(dst, pos + bs * 6, sideL); // SL
                WriteSample(dst, pos + bs * 7, sideR); // SR
            }
        }
    }

    /// <summary>
    /// v5.31：通过系统媒体会话（GSMTC / Windows 媒体控件）发布当前曲目。
    /// 桌面程序没有 CoreWindow，需用 ISystemMediaTransportControlsInterop::GetForWindow 绑定一个隐藏窗口；
    /// 壁纸引擎的「媒体集成」正是读取 GSMTC 会话，因此在独占输出（Electron 不发声）时也能识别歌曲、封面、进度并接收播放控制。
    /// 所有实例方法只能在创建它的主线程（跑消息泵的线程）调用，按钮 / 拖动事件由消息泵回调。
    /// </summary>
    sealed class SmtcPublisher : IDisposable
    {
        [ComImport, Guid("ddb0472d-c911-4a1f-86d9-dc3d71a95f5a"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface ISmtcInterop
        {
            [PreserveSig] int GetIids(out uint count, out IntPtr iids);
            [PreserveSig] int GetRuntimeClassName(out IntPtr name);
            [PreserveSig] int GetTrustLevel(out int level);
            [PreserveSig] int GetForWindow(IntPtr appWindow, ref Guid riid, out IntPtr controls);
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public int x; public int y; }

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr CreateWindowEx(int exStyle, string className, string windowName, int style, int x, int y, int width, int height, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr param);
        [DllImport("user32.dll")] private static extern bool DestroyWindow(IntPtr hwnd);
        [DllImport("user32.dll")] private static extern bool PeekMessage(out MSG msg, IntPtr hwnd, uint min, uint max, uint remove);
        [DllImport("user32.dll")] private static extern bool TranslateMessage(ref MSG msg);
        [DllImport("user32.dll")] private static extern IntPtr DispatchMessage(ref MSG msg);
        [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);
        [DllImport("combase.dll")] private static extern int RoInitialize(int initType);
        [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
        private static extern int SetCurrentProcessExplicitAppUserModelID(string appUserModelId);

        private const uint WM_APP = 0x8000;
        private IntPtr hwnd = IntPtr.Zero;
        private SystemMediaTransportControls ctl;
        private InMemoryRandomAccessStream coverStream;
        private double duration;
        private double lastPos = -100;
        private bool disposed;

        public static SmtcPublisher TryCreate()
        {
            try
            {
                RoInitialize(1); // RO_INIT_MULTITHREADED；CLR 通常已初始化，重复调用只会返回 S_FALSE
                try { SetCurrentProcessExplicitAppUserModelID("com.sona.music"); } catch { }
                var p = new SmtcPublisher();
                p.Init();
                if (p.ctl == null) { p.Dispose(); return null; }
                return p;
            }
            catch (Exception ex)
            {
                Program.Emit("{\"event\":\"warn\",\"code\":\"SMTC\",\"message\":\"" + Program.Esc("smtc init: " + ex.Message) + "\"}");
                return null;
            }
        }

        private void Init()
        {
            object factory = System.Runtime.InteropServices.WindowsRuntime.WindowsRuntimeMarshal.GetActivationFactory(typeof(SystemMediaTransportControls));
            var interop = (ISmtcInterop)factory;
            hwnd = CreateWindowEx(0, "STATIC", "SonaMusicMedia", 0, 0, 0, 0, 0, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
            if (hwnd == IntPtr.Zero) return;
            Guid iid = new Guid("99fa3ff4-1742-42a6-902e-087d41f965ec"); // ISystemMediaTransportControls
            IntPtr ptr = IntPtr.Zero;
            int hr = interop.GetForWindow(hwnd, ref iid, out ptr);
            if (hr != 0 || ptr == IntPtr.Zero) return;
            object obj = Marshal.GetObjectForIUnknown(ptr);
            Marshal.Release(ptr);
            ctl = obj as SystemMediaTransportControls;
            if (ctl == null) return;
            ctl.IsEnabled = true;
            ctl.IsPlayEnabled = true;
            ctl.IsPauseEnabled = true;
            ctl.IsNextEnabled = true;
            ctl.IsPreviousEnabled = true;
            ctl.IsStopEnabled = false;
            ctl.IsFastForwardEnabled = false;
            ctl.IsRewindEnabled = false;
            ctl.IsRecordEnabled = false;
            ctl.ButtonPressed += OnButtonPressed;
            try { ctl.PlaybackPositionChangeRequested += OnSeekRequested; } catch { }
        }

        private void OnButtonPressed(SystemMediaTransportControls sender, SystemMediaTransportControlsButtonPressedEventArgs args)
        {
            string b;
            switch (args.Button)
            {
                case SystemMediaTransportControlsButton.Play: b = "play"; break;
                case SystemMediaTransportControlsButton.Pause: b = "pause"; break;
                case SystemMediaTransportControlsButton.Next: b = "next"; break;
                case SystemMediaTransportControlsButton.Previous: b = "prev"; break;
                case SystemMediaTransportControlsButton.Stop: b = "stop"; break;
                default: return;
            }
            Program.Emit("{\"event\":\"smtc-button\",\"button\":\"" + b + "\"}");
        }

        private void OnSeekRequested(SystemMediaTransportControls sender, PlaybackPositionChangeRequestedEventArgs args)
        {
            try { Program.Emit("{\"event\":\"smtc-seek\",\"position\":" + Program.F(args.RequestedPlaybackPosition.TotalSeconds) + "}"); } catch { }
        }

        public void Publish(string title, string artist, string album, string coverUrl, double total, double position, bool playing)
        {
            if (ctl == null || disposed) return;
            try
            {
                duration = total > 0 ? total : 0;
                var upd = ctl.DisplayUpdater;
                upd.Type = MediaPlaybackType.Music;
                var mp = upd.MusicProperties;
                mp.Title = title ?? "";
                mp.Artist = artist ?? "";
                mp.AlbumTitle = album ?? "";
                try { upd.AppMediaId = "com.sona.music"; } catch { }
                var cover = LoadCover(coverUrl);
                if (cover != null) upd.Thumbnail = cover;
                upd.Update();
                ctl.PlaybackStatus = playing ? MediaPlaybackStatus.Playing : MediaPlaybackStatus.Paused;
                lastPos = -100;
                SetPosition(position, true);
            }
            catch (Exception ex)
            {
                Program.Emit("{\"event\":\"warn\",\"code\":\"SMTC\",\"message\":\"" + Program.Esc("smtc publish: " + ex.Message) + "\"}");
            }
        }

        public void SetState(bool playing)
        {
            if (ctl == null || disposed) return;
            try { ctl.PlaybackStatus = playing ? MediaPlaybackStatus.Playing : MediaPlaybackStatus.Paused; } catch { }
        }

        public void SetPosition(double pos, bool force)
        {
            if (ctl == null || disposed || duration <= 0) return;
            if (!force && Math.Abs(pos - lastPos) < 0.9) return;
            try
            {
                lastPos = pos;
                double p = Math.Max(0, Math.Min(pos, duration));
                var tl = new SystemMediaTransportControlsTimelineProperties();
                tl.StartTime = TimeSpan.Zero;
                tl.EndTime = TimeSpan.FromSeconds(duration);
                tl.MinSeekTime = TimeSpan.Zero;
                tl.MaxSeekTime = TimeSpan.FromSeconds(duration);
                tl.Position = TimeSpan.FromSeconds(p);
                ctl.UpdateTimelineProperties(tl);
            }
            catch { }
        }

        private RandomAccessStreamReference LoadCover(string url)
        {
            try
            {
                if (coverStream != null) { try { coverStream.Dispose(); } catch { } coverStream = null; }
                if (string.IsNullOrEmpty(url)) return null;
                if (!url.StartsWith("http://", StringComparison.OrdinalIgnoreCase) && !url.StartsWith("https://", StringComparison.OrdinalIgnoreCase)) return null;
                byte[] data;
                var req = (HttpWebRequest)WebRequest.Create(url);
                req.Timeout = 3500;
                req.ReadWriteTimeout = 3500;
                req.Proxy = null; // 封面走本机代理（127.0.0.1），绕过系统代理
                req.UserAgent = "SonaMusic/5.31";
                using (var resp = (HttpWebResponse)req.GetResponse())
                using (var rs = resp.GetResponseStream())
                using (var ms = new MemoryStream())
                {
                    byte[] buf = new byte[16384];
                    int n;
                    while ((n = rs.Read(buf, 0, buf.Length)) > 0)
                    {
                        ms.Write(buf, 0, n);
                        if (ms.Length > 5 * 1024 * 1024) break;
                    }
                    data = ms.ToArray();
                }
                if (data.Length < 64) return null;
                var st = new InMemoryRandomAccessStream();
                var writer = new DataWriter(st.GetOutputStreamAt(0));
                writer.WriteBytes(data);
                var op = writer.StoreAsync();
                int waited = 0;
                while (op.Status == Windows.Foundation.AsyncStatus.Started && waited < 3000) { Thread.Sleep(5); waited += 5; }
                if (op.Status != Windows.Foundation.AsyncStatus.Completed) return null;
                if (op.GetResults() != (uint)data.Length) return null;
                try { writer.DetachStream(); } catch { }
                st.Seek(0);
                coverStream = st;
                return RandomAccessStreamReference.CreateFromStream(st);
            }
            catch { return null; }
        }

        public void Pump()
        {
            if (hwnd == IntPtr.Zero) return;
            MSG msg;
            int guard = 0;
            while (guard++ < 64 && PeekMessage(out msg, IntPtr.Zero, 0, 0, 1))
            {
                TranslateMessage(ref msg);
                DispatchMessage(ref msg);
            }
        }

        public void Wake()
        {
            if (hwnd != IntPtr.Zero) PostMessage(hwnd, WM_APP, IntPtr.Zero, IntPtr.Zero);
        }

        public void Dispose()
        {
            if (disposed) return;
            disposed = true;
            try
            {
                if (ctl != null)
                {
                    try { ctl.ButtonPressed -= OnButtonPressed; } catch { }
                    try { ctl.PlaybackPositionChangeRequested -= OnSeekRequested; } catch { }
                    try { ctl.PlaybackStatus = MediaPlaybackStatus.Closed; } catch { }
                    try { ctl.IsEnabled = false; } catch { }
                    ctl = null;
                }
            }
            catch { }
            try { if (coverStream != null) { coverStream.Dispose(); coverStream = null; } } catch { }
            try { if (hwnd != IntPtr.Zero) { DestroyWindow(hwnd); hwnd = IntPtr.Zero; } } catch { }
        }
    }

    static class Program
    {
        private static readonly object OutLock = new object();

        internal static string Esc(string s)
        {
            if (s == null) return "";
            StringBuilder sb = new StringBuilder(s.Length + 8);
            foreach (char c in s)
            {
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 32) sb.Append("\\u").Append(((int)c).ToString("x4"));
                        else sb.Append(c);
                        break;
                }
            }
            return sb.ToString();
        }

        internal static void Emit(string json)
        {
            lock (OutLock)
            {
                try { Console.Out.WriteLine(json); Console.Out.Flush(); } catch { }
            }
        }

        internal static string F(double d) { return d.ToString("0.###", CultureInfo.InvariantCulture); }

        /* ----- v5.31：--meta 的扁平 JSON 解析（只含字符串字段：title / artist / album / cover） ----- */
        static int FindStringEnd(string json, int quotePos)
        {
            for (int i = quotePos + 1; i < json.Length; i++)
            {
                char c = json[i];
                if (c == '\\') { i++; continue; }
                if (c == '"') return i;
            }
            return -1;
        }

        static string UnescapeJson(string s)
        {
            if (s.IndexOf('\\') < 0) return s;
            StringBuilder sb = new StringBuilder(s.Length);
            for (int i = 0; i < s.Length; i++)
            {
                char c = s[i];
                if (c != '\\' || i + 1 >= s.Length) { sb.Append(c); continue; }
                char e = s[++i];
                switch (e)
                {
                    case 'n': sb.Append('\n'); break;
                    case 'r': sb.Append('\r'); break;
                    case 't': sb.Append('\t'); break;
                    case 'b': sb.Append('\b'); break;
                    case 'f': sb.Append('\f'); break;
                    case 'u':
                        int code;
                        if (i + 4 < s.Length && int.TryParse(s.Substring(i + 1, 4), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out code))
                        {
                            sb.Append((char)code);
                            i += 4;
                        }
                        break;
                    default: sb.Append(e); break;
                }
            }
            return sb.ToString();
        }

        static Dictionary<string, string> ParseFlatJson(string json)
        {
            var d = new Dictionary<string, string>();
            if (string.IsNullOrEmpty(json)) return d;
            int i = 0;
            while (i < json.Length)
            {
                int q = json.IndexOf('"', i);
                if (q < 0) break;
                int ke = FindStringEnd(json, q);
                if (ke < 0) break;
                string key = UnescapeJson(json.Substring(q + 1, ke - q - 1));
                int colon = json.IndexOf(':', ke + 1);
                if (colon < 0) break;
                int p = colon + 1;
                while (p < json.Length && char.IsWhiteSpace(json[p])) p++;
                if (p < json.Length && json[p] == '"')
                {
                    int ve = FindStringEnd(json, p);
                    if (ve < 0) break;
                    d[key] = UnescapeJson(json.Substring(p + 1, ve - p - 1));
                    i = ve + 1;
                }
                else
                {
                    int e = p;
                    while (e < json.Length && json[e] != ',' && json[e] != '}') e++;
                    i = e + 1;
                }
            }
            return d;
        }

        static string MetaGet(Dictionary<string, string> d, string key)
        {
            string v;
            return d != null && d.TryGetValue(key, out v) && v != null ? v : "";
        }

        static int Main(string[] args)
        {
            try
            {
                Console.OutputEncoding = new UTF8Encoding(false);
                Console.InputEncoding = new UTF8Encoding(false);
            }
            catch { }

            if (args.Length == 0) { Emit("{\"event\":\"error\",\"message\":\"missing command\"}"); return 2; }
            string cmd = args[0].ToLowerInvariant();
            try
            {
                if (cmd == "list") return ListDevices();
                if (cmd == "watch") return WatchDevices();
                if (cmd == "play") return Play(args);
                if (cmd == "selftest") return SelfTest();
                Emit("{\"event\":\"error\",\"message\":\"unknown command\"}");
                return 2;
            }
            catch (Exception ex)
            {
                Emit("{\"event\":\"error\",\"code\":\"FATAL\",\"message\":\"" + Esc(ex.GetType().Name + ": " + ex.Message) + "\"}");
                return 1;
            }
        }

        static string BuildDeviceList(out string signature)
        {
            var enumerator = new MMDeviceEnumerator();
            string defaultId = "";
            try { defaultId = enumerator.GetDefaultAudioEndpoint(DataFlow.Render, Role.Multimedia).ID; } catch { }
            var sb = new StringBuilder();
            var sig = new StringBuilder();
            sb.Append("[");
            bool first = true;
            foreach (var d in enumerator.EnumerateAudioEndPoints(DataFlow.Render, DeviceState.Active))
            {
                string name = "";
                int ch = 0, sr = 0, bits = 0;
                try { name = d.FriendlyName; } catch { }
                try
                {
                    var mf = d.AudioClient.MixFormat;
                    ch = mf.Channels; sr = mf.SampleRate; bits = mf.BitsPerSample;
                }
                catch { }
                string upper = (name + " " + SafeDeviceName(d)).ToUpperInvariant();
                bool isUsb = upper.Contains("USB") || upper.Contains("DAC") || upper.Contains("EXTERNAL") || upper.Contains("外置");
                bool isDef = d.ID == defaultId;
                if (!first) sb.Append(",");
                first = false;
                if (!first) { } // no-op：保持 first 语义清晰
                sb.Append("{\"id\":\"").Append(Esc(d.ID)).Append("\",\"name\":\"").Append(Esc(name))
                  .Append("\",\"default\":").Append(isDef ? "true" : "false")
                  .Append(",\"usb\":").Append(isUsb ? "true" : "false")
                  .Append(",\"channels\":").Append(ch).Append(",\"sampleRate\":").Append(sr).Append(",\"bits\":").Append(bits).Append("}");
                sig.Append(d.ID).Append("|").Append(name).Append("|").Append(isDef ? "D" : "-").Append("|").Append(ch).Append("|").Append(sr).Append("|").Append(bits).Append(";");
            }
            sb.Append("]");
            if (sig.Length == 0) sig.Append("default:").Append(defaultId);
            signature = sig.ToString();
            return sb.ToString();
        }

        static int ListDevices()
        {
            string sig;
            string json = BuildDeviceList(out sig);
            Emit("{\"event\":\"devices\",\"list\":" + json + "}");
            return 0;
        }

        /// <summary>v6.0：设备监听长驻进程，每秒轮询活动输出端点，变化时输出最新设备列表</summary>
        static int WatchDevices()
        {
            // 父进程（Electron 主进程）退出后 stdin 关闭，助手进程随之退出，避免残留
            var watcher = new Thread(() =>
            {
                try { while (Console.In.ReadLine() != null) { } } catch { }
                Environment.Exit(0);
            });
            watcher.IsBackground = true;
            watcher.Start();
            string lastSig = null;
            while (true)
            {
                try
                {
                    string sig;
                    string json = BuildDeviceList(out sig);
                    if (lastSig == null || sig != lastSig)
                    {
                        lastSig = sig;
                        Emit("{\"event\":\"devices\",\"list\":" + json + "}");
                    }
                }
                catch { }
                Thread.Sleep(800);
            }
        }

        /// <summary>v5.50：selftest 用的固定立体声 PCM16 测试信号（L=0.5 / R=0.25）</summary>
        sealed class ToneProvider : IWaveProvider
        {
            private readonly WaveFormat fmt;
            private int remain;
            public ToneProvider(int rate, int frames) { fmt = new WaveFormat(rate, 16, 2); remain = frames; }
            public WaveFormat WaveFormat { get { return fmt; } }
            public int Read(byte[] buffer, int offset, int count)
            {
                int frames = Math.Min(remain, count / 4);
                if (frames <= 0) return 0;
                short l = (short)(0.5 * 32767), r = (short)(0.25 * 32767);
                for (int f = 0; f < frames; f++)
                {
                    int p = offset + f * 4;
                    buffer[p] = (byte)(l & 0xff); buffer[p + 1] = (byte)((l >> 8) & 0xff);
                    buffer[p + 2] = (byte)(r & 0xff); buffer[p + 3] = (byte)((r >> 8) & 0xff);
                }
                remain -= frames;
                return frames * 4;
            }
        }

        static int SelfTest()
        {
            bool allOk = true;
            var sb = new StringBuilder("[");
            int[][] cases = new int[][] { new int[] { 4, 0x33 }, new int[] { 6, 0x3F }, new int[] { 8, 0x63F } };
            double[][] expects = new double[][] {
                new double[] { 0.5, 0.25, 0.31, 0.20 },
                new double[] { 0.5, 0.25, 0.27, 0.20625, 0.31, 0.20 },
                new double[] { 0.5, 0.25, 0.27, 0.20625, 0.31, 0.20, 0.19, 0.065 }
            };
            for (int ci = 0; ci < cases.Length; ci++)
            {
                int outCh = cases[ci][0], mask = cases[ci][1];
                int frames = 4800, frameBytes = 3 * outCh;
                var src = new ToneProvider(48000, frames);
                var ext = new WaveFormatExtensible(48000, 24, outCh);
                SetExtMask(ext, mask);
                var up = new ChannelUpmixProvider(src, ext);
                byte[] buf = new byte[frames * frameBytes + 16384];
                int filled = 0;
                while (filled < buf.Length)
                {
                    int n = up.Read(buf, filled, Math.Min(4096, buf.Length - filled));
                    if (n <= 0) break;
                    filled += n;
                }
                int gotFrames = filled / frameBytes;
                bool ok = gotFrames == frames && GetExtMask(ext) == mask && up.WaveFormat.Channels == outCh;
                var vals = new StringBuilder("[");
                for (int ch = 0; ch < outCh; ch++)
                {
                    int p = (gotFrames - 1) * frameBytes + ch * 3;
                    int v = buf[p] | (buf[p + 1] << 8) | (buf[p + 2] << 16);
                    if ((v & 0x800000) != 0) v |= unchecked((int)0xff000000);
                    double val = v / 8388607.0;
                    if (Math.Abs(val - expects[ci][ch]) > 0.002) ok = false;
                    if (ch > 0) vals.Append(",");
                    vals.Append(F(Math.Round(val, 4)));
                }
                vals.Append("]");
                if (!ok) allOk = false;
                if (ci > 0) sb.Append(",");
                sb.Append("{\"channels\":").Append(outCh).Append(",\"mask\":").Append(GetExtMask(ext))
                  .Append(",\"frames\":").Append(gotFrames).Append(",\"values\":").Append(vals.ToString()).Append(",\"ok\":").Append(ok ? "true" : "false").Append("}");
            }
            sb.Append("]");
            Emit("{\"event\":\"selftest\",\"ok\":" + (allOk ? "true" : "false") + ",\"tests\":" + sb.ToString() + "}");
            return allOk ? 0 : 1;
        }

        static string SafeDeviceName(MMDevice d)
        {
            try { return d.DeviceFriendlyName ?? ""; } catch { return ""; }
        }

        static bool SameFormat(WaveFormat a, WaveFormat b)
        {
            bool af = a.Encoding == WaveFormatEncoding.IeeeFloat;
            bool bf = b.Encoding == WaveFormatEncoding.IeeeFloat;
            if (af != bf) return false;
            return a.SampleRate == b.SampleRate && a.BitsPerSample == b.BitsPerSample && a.Channels == b.Channels;
        }

        /* v5.50：NAudio 的 WaveFormatExtensible 没有公开 ChannelMask 属性（构造函数默认等于 (1<<channels)-1，4.0 时是 0xF 而非标准 Quad 0x33），
           这里直接写其私有 dwChannelMask 字段，确保 WASAPI 收到标准声道掩码 */
        static void SetExtMask(WaveFormatExtensible wf, int mask)
        {
            var f = typeof(WaveFormatExtensible).GetField("dwChannelMask", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic);
            if (f != null) f.SetValue(wf, mask);
        }

        static int GetExtMask(WaveFormatExtensible wf)
        {
            var f = typeof(WaveFormatExtensible).GetField("dwChannelMask", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic);
            return f != null ? (int)f.GetValue(wf) : 0;
        }

        static int MaskForChannels(int ch)
        {
            if (ch == 4) return 0x33;    // FL FR BL BR (Quad)
            if (ch == 6) return 0x3F;    // FL FR FC LFE BL BR (5.1)
            if (ch == 8) return 0x63F;   // FL FR FC LFE BL BR SL SR (7.1)
            return 0x3;                  // FL FR
        }

        /// <summary>v7：本地文件播放走全新原生音频引擎（MF/独立轻量库解码 + WASAPI 共享/独占/DoP/DSD 直通），不再使用 FFmpeg</summary>
        static int PlayLocal(string filePath, string mode, string deviceId, float volume, double startSec, string metaB64, string mirrorId)
        {
            if (!File.Exists(filePath))
            {
                Emit("{\"event\":\"error\",\"code\":\"MISSING\",\"message\":\"" + Esc("本地文件不存在：" + filePath) + "\"}");
                return 2;
            }
            bool wantExclusive = string.Equals(mode, "exclusive", StringComparison.OrdinalIgnoreCase);
            AudioEngine engine = new AudioEngine();
            SmtcPublisher smtc = null;
            var smtcQueue = new ConcurrentQueue<Action>();
            var timer = new System.Threading.Timer(delegate(object st) { }, null, Timeout.Infinite, Timeout.Infinite);
            var done = new ManualResetEvent(false);
            bool finished = false;
            bool paused = false;
            bool stopRequested = false;
            try
            {
                OutputPreferences prefs = new OutputPreferences();
                prefs.DeviceId = deviceId;
                prefs.PreferExclusive = wantExclusive;
                prefs.AllowNativeDsd = true;
                prefs.AllowDop = true;
                prefs.AllowPcmFallback = true;
                prefs.AllowResample = false;
                prefs.BufferDurationMs = 200;
                prefs.PrebufferMs = 150;
                prefs.Volume = volume;

                try
                {
                    engine.OpenAsync(filePath, deviceId, prefs, CancellationToken.None).GetAwaiter().GetResult();
                }
                catch (Exception ex)
                {
                    string extra = "";
                    try { if (engine.FallbackLog != null && engine.FallbackLog.Count > 0) extra = " [" + string.Join("; ", new List<string>(engine.FallbackLog).ToArray()) + "]"; } catch { }
                    Emit("{\"event\":\"error\",\"code\":\"EXCLUSIVE_FAILED\",\"message\":\"" + Esc(ex.Message + extra) + "\"}");
                    try { engine.Dispose(); } catch { }
                    return 3;
                }

                AudioFormatInfo src = engine.SourceFormat;
                double duration = src != null && src.DurationSeconds > 0 ? src.DurationSeconds : 0;
                try
                {
                    if (startSec > 0 && (duration <= 0 || startSec < duration - 0.05))
                        engine.SeekAsync(startSec, CancellationToken.None).GetAwaiter().GetResult();
                }
                catch (Exception ex)
                {
                    Emit("{\"event\":\"warn\",\"code\":\"SEEK\",\"message\":\"" + Esc("start seek: " + ex.Message) + "\"}");
                    startSec = 0;
                }

                string devName = "", devId = "";
                try
                {
                    var enumerator = new MMDeviceEnumerator();
                    MMDevice d = null;
                    if (deviceId.Length > 0) { try { d = enumerator.GetDevice(deviceId); } catch { d = null; } }
                    if (d == null) d = enumerator.GetDefaultAudioEndpoint(DataFlow.Render, Role.Multimedia);
                    devName = d.FriendlyName; devId = d.ID;
                }
                catch { }

                if (metaB64.Length > 0)
                {
                    try
                    {
                        var metaJson = Encoding.UTF8.GetString(Convert.FromBase64String(metaB64));
                        var meta = ParseFlatJson(metaJson);
                        smtc = SmtcPublisher.TryCreate();
                        if (smtc != null)
                            smtc.Publish(MetaGet(meta, "title"), MetaGet(meta, "artist"), MetaGet(meta, "album"), MetaGet(meta, "cover"), duration, startSec, true);
                    }
                    catch (Exception ex)
                    {
                        Emit("{\"event\":\"warn\",\"code\":\"SMTC\",\"message\":\"" + Esc("smtc meta: " + ex.Message) + "\"}");
                    }
                }
                Action<Action> postSmtc = delegate(Action act)
                {
                    if (smtc == null || act == null) return;
                    smtcQueue.Enqueue(act);
                    smtc.Wake();
                };

                engine.PlaybackStopped += delegate(object s, OutputStoppedEventArgs e)
                {
                    if (finished) return;
                    finished = true;
                    if (e != null && e.Reason != AudioErrorCode.None)
                    {
                        Emit("{\"event\":\"error\",\"code\":\"PLAYBACK\",\"message\":\"" + Esc(e.Message) + "\"}");
                    }
                    else if (stopRequested)
                    {
                        Emit("{\"event\":\"stopped\"}");
                    }
                    else
                    {
                        Emit("{\"event\":\"ended\"}");
                    }
                    done.Set();
                    if (smtc != null) { try { smtc.Wake(); } catch { } }
                };

                try { engine.StartAsync(CancellationToken.None).GetAwaiter().GetResult(); }
                catch (Exception ex)
                {
                    Emit("{\"event\":\"error\",\"code\":\"EXCLUSIVE_FAILED\",\"message\":\"" + Esc(ex.Message) + "\"}");
                    try { engine.Dispose(); } catch { }
                    return 3;
                }

                AudioOutputFormat active = engine.ActiveOutputFormat;
                int outRate = active != null ? active.SampleRate : (src != null ? src.SampleRate : 0);
                int outBits = active != null ? active.BitsPerSample : (src != null && src.BitsPerSample > 0 ? src.BitsPerSample : 16);
                int outCh = active != null ? active.Channels : (src != null ? src.Channels : 2);
                string readyMode = engine.IsExclusive ? "exclusive" : "shared";
                if (mirrorId.Length > 0)
                    Emit("{\"event\":\"warn\",\"code\":\"MIRROR\",\"message\":\"v7 local engine mirror is not available; use shared mode for audio capture\"}");

                Emit("{\"event\":\"ready\",\"mode\":\"" + readyMode + "\",\"native\":true,\"path\":\"" + Esc(engine.CurrentPath) + "\",\"decoder\":\"" + Esc(engine.DecoderName) + "\",\"device\":\"" + Esc(devName) + "\",\"deviceId\":\"" + Esc(devId) + "\",\"sampleRate\":" + outRate + ",\"bits\":" + outBits + ",\"channels\":" + outCh + ",\"upmix\":false,\"canSeek\":true,\"duration\":" + F(duration) + ",\"mirror\":false,\"mirrorDevice\":\"\",\"smtc\":" + (smtc != null ? "true" : "false") + "}");

                timer = new System.Threading.Timer(delegate(object st)
                {
                    if (finished || paused) return;
                    try
                    {
                        double pos = engine.PositionSeconds;
                        Emit("{\"event\":\"pos\",\"position\":" + F(pos) + "}");
                        if (smtc != null) postSmtc(delegate { if (smtc != null) smtc.SetPosition(pos, false); });
                    }
                    catch { }
                }, null, 250, 250);

                var inputThread = new Thread(delegate()
                {
                    try
                    {
                        string line;
                        while ((line = Console.In.ReadLine()) != null)
                        {
                            line = line.Trim();
                            if (line.Length == 0) continue;
                            string c = line, a = "";
                            int sp = line.IndexOf(' ');
                            if (sp > 0) { c = line.Substring(0, sp); a = line.Substring(sp + 1).Trim(); }
                            c = c.ToLowerInvariant();
                            try
                            {
                                if (c == "pause")
                                {
                                    if (!finished && !paused)
                                    {
                                        paused = true;
                                        engine.Pause();
                                        Emit("{\"event\":\"state\",\"state\":\"paused\"}");
                                        postSmtc(delegate { if (smtc != null) smtc.SetState(false); });
                                    }
                                }
                                else if (c == "play" || c == "resume")
                                {
                                    if (!finished && paused)
                                    {
                                        paused = false;
                                        engine.Resume();
                                        Emit("{\"event\":\"state\",\"state\":\"playing\"}");
                                        postSmtc(delegate { if (smtc != null) smtc.SetState(true); });
                                    }
                                }
                                else if (c == "seek")
                                {
                                    double sec;
                                    if (double.TryParse(a, NumberStyles.Float, CultureInfo.InvariantCulture, out sec) && sec >= 0)
                                    {
                                        try
                                        {
                                            engine.SeekAsync(sec, CancellationToken.None).GetAwaiter().GetResult();
                                            if (paused) engine.Pause();
                                            Emit("{\"event\":\"pos\",\"position\":" + F(sec) + "}");
                                            double seekTo = sec;
                                            postSmtc(delegate { if (smtc != null) smtc.SetPosition(seekTo, true); });
                                        }
                                        catch (Exception ex)
                                        {
                                            Emit("{\"event\":\"warn\",\"code\":\"SEEK\",\"message\":\"" + Esc("seek: " + ex.Message) + "\"}");
                                        }
                                    }
                                }
                                else if (c == "volume")
                                {
                                    float v;
                                    if (float.TryParse(a, NumberStyles.Float, CultureInfo.InvariantCulture, out v))
                                    {
                                        engine.SetVolume(v);
                                    }
                                }
                                else if (c == "stop" || c == "quit")
                                {
                                    stopRequested = true;
                                    try { engine.StopAsync().GetAwaiter().GetResult(); } catch { }
                                    break;
                                }
                            }
                            catch (Exception ex)
                            {
                                Emit("{\"event\":\"warn\",\"message\":\"" + Esc(c + ": " + ex.Message) + "\"}");
                            }
                        }
                    }
                    catch { }
                    if (!finished)
                    {
                        finished = true;
                        try { engine.StopAsync().GetAwaiter().GetResult(); } catch { }
                        Emit("{\"event\":\"stopped\"}");
                    }
                    done.Set();
                    if (smtc != null) { try { smtc.Wake(); } catch { } }
                });
                inputThread.IsBackground = true;
                inputThread.Start();

                if (smtc == null) done.WaitOne();
                else
                {
                    while (!done.WaitOne(0))
                    {
                        try { smtc.Pump(); } catch { }
                        Action act;
                        while (smtcQueue.TryDequeue(out act)) { try { act(); } catch { } }
                        Thread.Sleep(15);
                    }
                }
            }
            finally
            {
                try { timer.Dispose(); } catch { }
                try { if (smtc != null) smtc.Dispose(); } catch { }
                try { engine.Dispose(); } catch { }
            }
            return 0;
        }

        static int Play(string[] args)
        {
            string deviceId = "", url = "", metaB64 = "", mirrorId = "", filePath = "", mode = "exclusive";
            float volume = 1f;
            double startSec = 0;
            int reqChannels = 0;
            for (int i = 1; i < args.Length; i++)
            {
                string k = args[i];
                string v = i + 1 < args.Length ? args[i + 1] : "";
                if (k == "--device") { deviceId = v; i++; }
                else if (k == "--url") { url = v; i++; }
                else if (k == "--file") { filePath = v; i++; }
                else if (k == "--mode") { mode = v; i++; }
                else if (k == "--volume") { float.TryParse(v, NumberStyles.Float, CultureInfo.InvariantCulture, out volume); i++; }
                else if (k == "--start") { double.TryParse(v, NumberStyles.Float, CultureInfo.InvariantCulture, out startSec); i++; }
                else if (k == "--meta") { metaB64 = v; i++; }
                else if (k == "--mirror") { mirrorId = v; i++; }
                else if (k == "--channels") { int.TryParse(v, NumberStyles.Integer, CultureInfo.InvariantCulture, out reqChannels); i++; }
            }
            if (filePath.Length > 0)
                return PlayLocal(filePath, mode, deviceId, volume, startSec, metaB64, mirrorId);
            if (url.Length == 0) { Emit("{\"event\":\"error\",\"code\":\"ARGS\",\"message\":\"missing --url\"}"); return 2; }
            if (volume < 0f) volume = 0f; if (volume > 1f) volume = 1f;
            if (reqChannels != 2 && reqChannels != 4 && reqChannels != 6 && reqChannels != 8) reqChannels = 0;

            MediaFoundationApi.Startup();
            var enumerator = new MMDeviceEnumerator();
            MMDevice device;
            if (deviceId.Length > 0)
            {
                try { device = enumerator.GetDevice(deviceId); }
                catch { device = enumerator.GetDefaultAudioEndpoint(DataFlow.Render, Role.Multimedia); }
            }
            else device = enumerator.GetDefaultAudioEndpoint(DataFlow.Render, Role.Multimedia);

            // v5.50：读取设备混音格式，决定声道布局尝试顺序
            int mixRate = 48000, mixBits = 24, mixCh = 2;
            try
            {
                var mf = device.AudioClient.MixFormat;
                if (mf != null) { mixRate = mf.SampleRate; mixBits = mf.BitsPerSample; mixCh = mf.Channels; }
            }
            catch { }
            var layoutAttempts = new List<int>();
            if (reqChannels == 0)
            {
                if (mixCh == 4 || mixCh == 6 || mixCh == 8) layoutAttempts.Add(mixCh);
                layoutAttempts.Add(2);
            }
            else layoutAttempts.Add(reqChannels);

            // 依次尝试的独占格式：[rate, bits, channels, mask, native]
            // 立体声：音源原生格式 → 44.1/16 → 48/16 → 48/24 → 44.1/24
            // 多声道（4/6/8）：设备混音采样率优先（24bit → 16bit），再尝试 48k / 44.1k 的 24/16bit
            var candidates = new List<int[]>();
            var seenCand = new HashSet<string>();
            for (int li = 0; li < layoutAttempts.Count; li++)
            {
                int ch = layoutAttempts[li];
                int mask = MaskForChannels(ch);
                if (ch == 2)
                {
                    if (seenCand.Add("n")) candidates.Add(new int[] { 0, 0, 2, 3, 1 });
                    int[][] st = new int[][] {
                        new int[] { 44100, 16 }, new int[] { 48000, 16 }, new int[] { 48000, 24 }, new int[] { 44100, 24 }
                    };
                    for (int i = 0; i < st.Length; i++)
                    {
                        string key = st[i][0] + ":" + st[i][1] + ":2";
                        if (seenCand.Add(key)) candidates.Add(new int[] { st[i][0], st[i][1], 2, 3, 0 });
                    }
                }
                else
                {
                    int br = (mixRate >= 8000 && mixRate <= 384000) ? mixRate : 48000;
                    int bb = (mixBits == 16 || mixBits == 24) ? mixBits : 24;
                    int[][] rateBits = new int[][] {
                        new int[] { br, bb }, new int[] { br, bb == 16 ? 24 : 16 },
                        new int[] { 48000, 24 }, new int[] { 48000, 16 },
                        new int[] { 44100, 24 }, new int[] { 44100, 16 }
                    };
                    for (int i = 0; i < rateBits.Length; i++)
                    {
                        string key = rateBits[i][0] + ":" + rateBits[i][1] + ":" + ch;
                        if (seenCand.Add(key)) candidates.Add(new int[] { rateBits[i][0], rateBits[i][1], ch, mask, 0 });
                    }
                    // 多声道全部失败时，仅「自动」布局回退到立体声
                    if (reqChannels == 0 && li == layoutAttempts.Count - 1 && ch != 2)
                    {
                        if (seenCand.Add("n")) candidates.Add(new int[] { 0, 0, 2, 3, 1 });
                    }
                }
            }

            WasapiOut wasapi = null;
            WaveStream reader = null;
            MediaFoundationResampler resampler = null;
            ChannelUpmixProvider upmix = null;
            VolumeWaveProvider volProv = null;
            string lastError = "";
            int usedRate = 0, usedBits = 0, usedCh = 0;
            bool usedUpmix = false;

            foreach (int[] cand in candidates)
            {
                MediaFoundationReader r = null;
                MediaFoundationResampler rs = null;
                ChannelUpmixProvider up = null;
                IWaveProvider top = null;
                try
                {
                    // RepositionInRead：在读取线程内部完成定位，避免播放线程读数据时跨线程改位置导致 COMException
                    r = new MediaFoundationReader(url, new MediaFoundationReader.MediaFoundationReaderSettings { RepositionInRead = true });
                    WaveFormat srcFmt = r.WaveFormat;
                    int cRate = cand[0], cBits = cand[1], cCh = cand[2], cMask = cand[3];
                    bool native = cand[4] == 1;
                    WaveFormat target;
                    if (native)
                    {
                        top = r;
                        target = srcFmt;
                    }
                    else if (cCh == 2)
                    {
                        target = new WaveFormat(cRate, cBits, 2);
                        top = r;
                        if (!SameFormat(srcFmt, target))
                        {
                            rs = new MediaFoundationResampler(r, target);
                            rs.ResamplerQuality = 60;
                            top = rs;
                        }
                    }
                    else
                    {
                        // 中间态始终是立体声 PCM（16/24bit），再经 ChannelUpmixProvider 上混到目标布局
                        var inter = new WaveFormat(cRate, cBits, 2);
                        IWaveProvider st = r;
                        if (!SameFormat(srcFmt, inter))
                        {
                            rs = new MediaFoundationResampler(r, inter);
                            rs.ResamplerQuality = 60;
                            st = rs;
                        }
                        var ext = new WaveFormatExtensible(cRate, cBits, cCh);
                        SetExtMask(ext, cMask);
                        up = new ChannelUpmixProvider(st, ext);
                        top = up;
                        target = ext;
                    }
                    // v5.50：先向 WASAPI 查询独占格式是否受支持，不支持的声道布局直接换下一个候选
                    bool fmtOk = true;
                    try
                    {
                        WaveFormatExtensible closest = null;
                        fmtOk = device.AudioClient.IsFormatSupported(AudioClientShareMode.Exclusive, target, out closest);
                    }
                    catch { fmtOk = true; }
                    if (!fmtOk)
                    {
                        throw new InvalidOperationException("Unsupported Wave Format (" + target.SampleRate + "Hz/" + target.BitsPerSample + "bit/" + target.Channels + "ch)");
                    }
                    var vp = new VolumeWaveProvider(top);
                    vp.Volume = volume;
                    var w = new WasapiOut(device, AudioClientShareMode.Exclusive, true, 100);
                    w.Init(vp);
                    wasapi = w; reader = r; resampler = rs; upmix = up; volProv = vp;
                    usedRate = target.SampleRate; usedBits = target.BitsPerSample; usedCh = target.Channels;
                    usedUpmix = up != null;
                    break;
                }
                catch (Exception ex)
                {
                    lastError = ex.GetType().Name + ": " + ex.Message;
                    try { if (rs != null) rs.Dispose(); } catch { }
                    try { if (r != null) r.Dispose(); } catch { }
                }
            }

            if (wasapi == null)
            {
                Emit("{\"event\":\"error\",\"code\":\"EXCLUSIVE_FAILED\",\"message\":\"" + Esc(lastError) + "\"}");
                return 3;
            }

            double duration = 0;
            try { duration = reader.TotalTime.TotalSeconds; } catch { }
            double initialPos = 0;
            // v5.50：重采样 / 多声道上混时也支持起始定位（RepositionInRead 在首次读取时完成 seek，resampler 尚未缓存数据）
            if (startSec > 0 && startSec < duration)
            {
                try { reader.CurrentTime = TimeSpan.FromSeconds(startSec); initialPos = startSec; } catch { }
            }

            // v5.31：镜像输出——把独占播放的同一份 PCM 以共享模式送到另一台设备（通常是一台虚拟声卡），
            // 供壁纸引擎的音频可视化（WASAPI loopback）在独占模式下仍能采集到声音
            WasapiOut mirrorWasapi = null;
            MediaFoundationResampler mirrorResampler = null;
            MirrorBuffer mirrorRing = null;
            string mirrorName = "";
            if (mirrorId.Length > 0 && mirrorId != device.ID)
            {
                try
                {
                    MMDevice mdev = enumerator.GetDevice(mirrorId);
                    if (mdev != null && mdev.ID != device.ID)
                    {
                        WaveFormat exclFmt = volProv.WaveFormat;
                        mirrorRing = new MirrorBuffer(exclFmt.AverageBytesPerSecond * 2);
                        var mprov = new MirrorReadProvider(mirrorRing, exclFmt);
                        try
                        {
                            var mw = new WasapiOut(mdev, AudioClientShareMode.Shared, true, 100);
                            mw.Init(mprov);
                            mirrorWasapi = mw;
                        }
                        catch (Exception ex1)
                        {
                            // 某些设备不接受自动转换：改用 MediaFoundation 重采样到该设备的混音格式
                            try
                            {
                                var mrs = new MediaFoundationResampler(mprov, mdev.AudioClient.MixFormat);
                                mrs.ResamplerQuality = 60;
                                var mw2 = new WasapiOut(mdev, AudioClientShareMode.Shared, true, 100);
                                mw2.Init(mrs);
                                mirrorResampler = mrs;
                                mirrorWasapi = mw2;
                            }
                            catch (Exception ex2)
                            {
                                mirrorRing = null;
                                Emit("{\"event\":\"warn\",\"code\":\"MIRROR\",\"message\":\"" + Esc("mirror init: " + ex1.Message + " / " + ex2.Message) + "\"}");
                            }
                        }
                        if (mirrorWasapi != null)
                        {
                            volProv.Mirror = mirrorRing;
                            try { mirrorName = mdev.FriendlyName; } catch { }
                            try { mirrorWasapi.Play(); }
                            catch (Exception exm)
                            {
                                Emit("{\"event\":\"warn\",\"code\":\"MIRROR\",\"message\":\"" + Esc("mirror play: " + exm.Message) + "\"}");
                                volProv.Mirror = null; mirrorRing = null;
                                try { mirrorWasapi.Dispose(); } catch { }
                                mirrorWasapi = null;
                            }
                        }
                    }
                }
                catch (Exception ex)
                {
                    Emit("{\"event\":\"warn\",\"code\":\"MIRROR\",\"message\":\"" + Esc("mirror: " + ex.Message) + "\"}");
                    mirrorRing = null; volProv.Mirror = null;
                }
            }

            // v5.31：系统媒体会话（GSMTC）——独占播放时 Electron 不再发声，Chromium 的媒体会话随之消失；
            // 这里由助手进程接管发布曲目信息，壁纸引擎（媒体集成）与 Windows 媒体控件仍能识别并联动
            SmtcPublisher smtc = null;
            if (metaB64.Length > 0)
            {
                try
                {
                    var metaJson = Encoding.UTF8.GetString(Convert.FromBase64String(metaB64));
                    var meta = ParseFlatJson(metaJson);
                    smtc = SmtcPublisher.TryCreate();
                    if (smtc != null)
                    {
                        smtc.Publish(MetaGet(meta, "title"), MetaGet(meta, "artist"), MetaGet(meta, "album"), MetaGet(meta, "cover"), duration, initialPos, true);
                    }
                }
                catch (Exception ex)
                {
                    Emit("{\"event\":\"warn\",\"code\":\"SMTC\",\"message\":\"" + Esc("smtc meta: " + ex.Message) + "\"}");
                }
            }
            var smtcQueue = new ConcurrentQueue<Action>();
            Action<Action> postSmtc = delegate(Action act)
            {
                if (smtc == null || act == null) return;
                smtcQueue.Enqueue(act);
                smtc.Wake();
            };

            bool stopRequested = false;
            bool paused = false;
            bool pauseStop = false;
            bool finished = false;
            var done = new ManualResetEvent(false);
            var volRef = volProv;
            var readerRef = reader;

            wasapi.PlaybackStopped += delegate(object s, StoppedEventArgs e)
            {
                if (e != null && e.Exception != null)
                {
                    finished = true;
                    Emit("{\"event\":\"error\",\"code\":\"PLAYBACK\",\"message\":\"" + Esc(e.Exception.GetType().Name + ": " + e.Exception.Message) + "\"}");
                }
                else if (pauseStop && !stopRequested)
                {
                    // 暂停触发的停流：只是把设备静下来，播放线程稍后由 play 命令重新拉起，不算结束
                    return;
                }
                else if (stopRequested)
                {
                    finished = true;
                    Emit("{\"event\":\"stopped\"}");
                }
                else
                {
                    finished = true;
                    Emit("{\"event\":\"ended\"}");
                }
                done.Set();
                if (smtc != null) { try { smtc.Wake(); } catch { } }
            };

            wasapi.Play();

            string devName = "";
            try { devName = device.FriendlyName; } catch { }
            Emit("{\"event\":\"ready\",\"mode\":\"exclusive\",\"device\":\"" + Esc(devName) + "\",\"deviceId\":\"" + Esc(device.ID) + "\",\"sampleRate\":" + usedRate + ",\"bits\":" + usedBits + ",\"channels\":" + usedCh + ",\"upmix\":" + (usedUpmix ? "true" : "false") + ",\"canSeek\":" + ((resampler == null && upmix == null) ? "true" : "false") + ",\"duration\":" + F(duration) + ",\"mirror\":" + (mirrorWasapi != null ? "true" : "false") + ",\"mirrorDevice\":\"" + Esc(mirrorName) + "\",\"smtc\":" + (smtc != null ? "true" : "false") + "}");

            // 定时上报进度
            var timer = new System.Threading.Timer(delegate(object st)
            {
                if (finished || paused) return;
                try
                {
                    double pos = readerRef.CurrentTime.TotalSeconds;
                    Emit("{\"event\":\"pos\",\"position\":" + F(pos) + "}");
                    if (smtc != null)
                    {
                        postSmtc(delegate { if (smtc != null) smtc.SetPosition(pos, false); });
                    }
                }
                catch { }
            }, null, 250, 250);

            // stdin 控制循环（后台线程，主线程等待结束）
            var inputThread = new Thread(delegate()
            {
                try
                {
                    string line;
                    while ((line = Console.In.ReadLine()) != null)
                    {
                        if (line == null) break;
                        line = line.Trim();
                        if (line.Length == 0) continue;
                        string c = line, a = "";
                        int sp = line.IndexOf(' ');
                        if (sp > 0) { c = line.Substring(0, sp); a = line.Substring(sp + 1).Trim(); }
                        c = c.ToLowerInvariant();
                        try
                        {
                            if (c == "pause")
                            {
                                // NAudio 2.2 的 WasapiOut.Pause() 只把内部状态改成 Paused：独占模式下 AudioClient 仍在跑、
                                // 播放线程却不再续写缓冲，硬件会把最后一包缓冲反复重放（听起来就是卡住的杂音/嗡嗡声）；
                                // 恢复时 Play() 又只改状态。这里改用 Stop() 真正停掉设备流（Reset 清空缓冲），
                                // play 命令再用 Play() 在原位置重建播放线程，缓冲和读取位置都延续下去。
                                if (!finished && !paused)
                                {
                                    paused = true;
                                    pauseStop = true;
                                    Emit("{\"event\":\"state\",\"state\":\"paused\"}");
                                    try { wasapi.Stop(); }
                                    catch (Exception ex) { Emit("{\"event\":\"warn\",\"message\":\"" + Esc("pause-stop: " + ex.Message) + "\"}"); }
                                    if (mirrorRing != null) mirrorRing.Clear();
                                    if (mirrorWasapi != null) { try { mirrorWasapi.Pause(); } catch { } }
                                    postSmtc(delegate { if (smtc != null) smtc.SetState(false); });
                                }
                            }
                            else if (c == "play" || c == "resume")
                            {
                                if (!finished && (paused || wasapi.PlaybackState != NAudio.Wave.PlaybackState.Playing))
                                {
                                    pauseStop = false;
                                    paused = false;
                                    if (mirrorWasapi != null) { try { mirrorWasapi.Play(); } catch { } }
                                    wasapi.Play();
                                    Emit("{\"event\":\"state\",\"state\":\"playing\"}");
                                    postSmtc(delegate { if (smtc != null) smtc.SetState(true); });
                                }
                            }
                            else if (c == "seek")
                            {
                                double sec;
                                if (double.TryParse(a, NumberStyles.Float, CultureInfo.InvariantCulture, out sec) && sec >= 0)
                                {
                                    if (resampler != null || upmix != null)
                                    {
                                        Emit("{\"event\":\"warn\",\"code\":\"SEEK_UNSUPPORTED\",\"message\":\"resampled/upmixed exclusive mode does not support live seek; renderer restarts at target position\"}");
                                    }
                                    else
                                    {
                                        try
                                        {
                                            readerRef.CurrentTime = TimeSpan.FromSeconds(sec);
                                            if (mirrorRing != null) mirrorRing.Clear();
                                            Emit("{\"event\":\"pos\",\"position\":" + F(sec) + "}");
                                            double seekTo = sec;
                                            postSmtc(delegate { if (smtc != null) smtc.SetPosition(seekTo, true); });
                                        }
                                        catch (Exception ex)
                                        {
                                            Emit("{\"event\":\"warn\",\"code\":\"SEEK\",\"message\":\"" + Esc("seek: " + ex.Message) + "\"}");
                                        }
                                    }
                                }
                            }
                            else if (c == "volume")
                            {
                                float v;
                                if (float.TryParse(a, NumberStyles.Float, CultureInfo.InvariantCulture, out v)) volRef.Volume = v;
                            }
                            else if (c == "stop")
                            {
                                stopRequested = true;
                                wasapi.Stop();
                                break;
                            }
                            else if (c == "quit")
                            {
                                stopRequested = true;
                                wasapi.Stop();
                                break;
                            }
                        }
                        catch (Exception ex)
                        {
                            Emit("{\"event\":\"warn\",\"message\":\"" + Esc(c + ": " + ex.Message) + "\"}");
                        }
                    }
                }
                catch { }
                try { if (!finished) { stopRequested = true; wasapi.Stop(); } } catch { }
                done.Set();
                if (smtc != null) { try { smtc.Wake(); } catch { } }
            });
            inputThread.IsBackground = true;
            inputThread.Start();

            // 主线程：有媒体会话时跑消息泵（系统媒体会话的按钮 / 拖动事件走窗口消息），否则直接等待结束
            if (smtc == null)
            {
                done.WaitOne();
            }
            else
            {
                while (!done.WaitOne(0))
                {
                    try { smtc.Pump(); } catch { }
                    Action act;
                    while (smtcQueue.TryDequeue(out act)) { try { act(); } catch { } }
                    Thread.Sleep(15);
                }
            }
            timer.Dispose();
            if (smtc != null) { try { smtc.Dispose(); } catch { } }
            try { if (mirrorWasapi != null) { mirrorWasapi.Stop(); mirrorWasapi.Dispose(); } } catch { }
            try { if (mirrorResampler != null) mirrorResampler.Dispose(); } catch { }
            try { wasapi.Dispose(); } catch { }
            try { if (resampler != null) resampler.Dispose(); } catch { }
            try { if (reader != null) reader.Dispose(); } catch { }
            return 0;
        }
    }
}
