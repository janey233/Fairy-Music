// SonaAudio — Sona Music 的 Windows 音频输出助手
// 用法：
//   SonaAudio.exe list
//       输出可用输出设备（JSON 数组）：id / name / isDefault / usb / channels / sampleRate / bits
//   SonaAudio.exe play --device <id> --url <url> --volume <0..1> [--start <sec>] [--meta <base64-json>] [--mirror <deviceId>]
//       WASAPI 独占（Exclusive）模式播放，通过 stdin 接收控制命令，stdout 输出 JSON 事件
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
                if (cmd == "play") return Play(args);
                Emit("{\"event\":\"error\",\"message\":\"unknown command\"}");
                return 2;
            }
            catch (Exception ex)
            {
                Emit("{\"event\":\"error\",\"code\":\"FATAL\",\"message\":\"" + Esc(ex.GetType().Name + ": " + ex.Message) + "\"}");
                return 1;
            }
        }

        static int ListDevices()
        {
            var enumerator = new MMDeviceEnumerator();
            string defaultId = "";
            try { defaultId = enumerator.GetDefaultAudioEndpoint(DataFlow.Render, Role.Multimedia).ID; } catch { }
            var sb = new StringBuilder();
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
                if (!first) sb.Append(",");
                first = false;
                sb.Append("{\"id\":\"").Append(Esc(d.ID)).Append("\",\"name\":\"").Append(Esc(name))
                  .Append("\",\"default\":").Append(d.ID == defaultId ? "true" : "false")
                  .Append(",\"usb\":").Append(isUsb ? "true" : "false")
                  .Append(",\"channels\":").Append(ch).Append(",\"sampleRate\":").Append(sr).Append(",\"bits\":").Append(bits).Append("}");
            }
            sb.Append("]");
            Emit("{\"event\":\"devices\",\"list\":" + sb.ToString() + "}");
            return 0;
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

        static int Play(string[] args)
        {
            string deviceId = "", url = "", metaB64 = "", mirrorId = "";
            float volume = 1f;
            double startSec = 0;
            for (int i = 1; i < args.Length; i++)
            {
                string k = args[i];
                string v = i + 1 < args.Length ? args[i + 1] : "";
                if (k == "--device") { deviceId = v; i++; }
                else if (k == "--url") { url = v; i++; }
                else if (k == "--volume") { float.TryParse(v, NumberStyles.Float, CultureInfo.InvariantCulture, out volume); i++; }
                else if (k == "--start") { double.TryParse(v, NumberStyles.Float, CultureInfo.InvariantCulture, out startSec); i++; }
                else if (k == "--meta") { metaB64 = v; i++; }
                else if (k == "--mirror") { mirrorId = v; i++; }
            }
            if (url.Length == 0) { Emit("{\"event\":\"error\",\"code\":\"ARGS\",\"message\":\"missing --url\"}"); return 2; }
            if (volume < 0f) volume = 0f; if (volume > 1f) volume = 1f;

            MediaFoundationApi.Startup();
            var enumerator = new MMDeviceEnumerator();
            MMDevice device;
            if (deviceId.Length > 0)
            {
                try { device = enumerator.GetDevice(deviceId); }
                catch { device = enumerator.GetDefaultAudioEndpoint(DataFlow.Render, Role.Multimedia); }
            }
            else device = enumerator.GetDefaultAudioEndpoint(DataFlow.Render, Role.Multimedia);

            // 依次尝试的独占格式：音源原生格式 → 44.1kHz/16bit → 48kHz/16bit → 48kHz/24bit → 44.1kHz/24bit
            int[][] candidates = new int[][] {
                null,
                new int[] { 44100, 16, 2 },
                new int[] { 48000, 16, 2 },
                new int[] { 48000, 24, 2 },
                new int[] { 44100, 24, 2 }
            };

            WasapiOut wasapi = null;
            WaveStream reader = null;
            MediaFoundationResampler resampler = null;
            VolumeWaveProvider volProv = null;
            string lastError = "";
            int usedRate = 0, usedBits = 0, usedCh = 0;

            foreach (int[] cand in candidates)
            {
                MediaFoundationReader r = null;
                MediaFoundationResampler rs = null;
                IWaveProvider top = null;
                try
                {
                    // RepositionInRead：在读取线程内部完成定位，避免播放线程读数据时跨线程改位置导致 COMException
                    r = new MediaFoundationReader(url, new MediaFoundationReader.MediaFoundationReaderSettings { RepositionInRead = true });
                    top = r;
                    WaveFormat target;
                    if (cand == null) target = r.WaveFormat;
                    else target = new WaveFormat(cand[0], cand[1], cand[2]);
                    if (!SameFormat(r.WaveFormat, target))
                    {
                        rs = new MediaFoundationResampler(r, target);
                        rs.ResamplerQuality = 60;
                        top = rs;
                    }
                    var vp = new VolumeWaveProvider(top);
                    vp.Volume = volume;
                    var w = new WasapiOut(device, AudioClientShareMode.Exclusive, true, 100);
                    w.Init(vp);
                    wasapi = w; reader = r; resampler = rs; volProv = vp;
                    usedRate = target.SampleRate; usedBits = target.BitsPerSample; usedCh = target.Channels;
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
            if (startSec > 0 && startSec < duration && resampler == null)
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
            Emit("{\"event\":\"ready\",\"mode\":\"exclusive\",\"device\":\"" + Esc(devName) + "\",\"deviceId\":\"" + Esc(device.ID) + "\",\"sampleRate\":" + usedRate + ",\"bits\":" + usedBits + ",\"channels\":" + usedCh + ",\"duration\":" + F(duration) + ",\"mirror\":" + (mirrorWasapi != null ? "true" : "false") + ",\"mirrorDevice\":\"" + Esc(mirrorName) + "\",\"smtc\":" + (smtc != null ? "true" : "false") + "}");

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
                                    if (resampler != null)
                                    {
                                        Emit("{\"event\":\"warn\",\"code\":\"SEEK_UNSUPPORTED\",\"message\":\"resampled exclusive mode does not support seek\"}");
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
