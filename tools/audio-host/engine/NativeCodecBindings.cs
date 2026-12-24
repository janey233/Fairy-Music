// Fairy Music v7 Windows 独立轻量解码绑定：DSF/DFF（自带解复用）、WavPack（官方 libwavpack BSD-3）、
// Monkey's Audio（官方 MACDll BSD-3）、Apple ALAC（MIT/BSD 系移植 AlacNet）。
// 统一输出按帧交错的 PCM（little-endian）或 DSD 原始字节（每帧每声道 1 字节，MSB 优先）。
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using ALACdotNET.Decoder;

namespace FairyMusic.Audio
{
    internal static class NativeFileUtil
    {
        public static byte[] ReverseBitTable = BuildReverseBitTable();

        private static byte[] BuildReverseBitTable()
        {
            byte[] t = new byte[256];
            for (int i = 0; i < 256; i++)
            {
                int v = i, r = 0;
                for (int b = 0; b < 8; b++) { r = (r << 1) | (v & 1); v >>= 1; }
                t[i] = (byte)r;
            }
            return t;
        }

        public static ushort ReadU16LE(byte[] b, int o) { return (ushort)(b[o] | (b[o + 1] << 8)); }
        public static uint ReadU32LE(byte[] b, int o) { return (uint)(b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)); }
        public static ulong ReadU64LE(byte[] b, int o) { return (ulong)ReadU32LE(b, o) | ((ulong)ReadU32LE(b, o + 4) << 32); }
        public static ushort ReadU16BE(byte[] b, int o) { return (ushort)((b[o] << 8) | b[o + 1]); }
        public static uint ReadU32BE(byte[] b, int o) { return (uint)((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]); }
        public static ulong ReadU64BE(byte[] b, int o) { return ((ulong)ReadU32BE(b, o) << 32) | ReadU32BE(b, o + 4); }

        public static void ReadExact(Stream s, byte[] buf, int offset, int count)
        {
            int got = 0;
            while (got < count)
            {
                int n = s.Read(buf, offset + got, count - got);
                if (n <= 0) throw new EndOfStreamException("文件提前结束");
                got += n;
            }
        }

        public static string FourCC(byte[] b, int o)
        {
            return Encoding.ASCII.GetString(b, o, 4);
        }

        public static AudioMetadata BaseMetadata(string filePath)
        {
            AudioMetadata m = new AudioMetadata();
            m.Title = Path.GetFileNameWithoutExtension(filePath ?? "");
            return m;
        }
    }

    /// <summary>DSF 容器：按块存储的 DSF 字节流，读取时反转为 MSB 优先并交错成帧</summary>
    internal sealed class DsfCodecHandle : ICodecHandle
    {
        private readonly FileStream fs;
        private readonly AudioFormatInfo format;
        private readonly AudioMetadata metadata;
        private readonly long dataStart;
        private readonly long dataBytes;
        private readonly int blockSize;
        private readonly int channels;
        private readonly long totalFrames;
        private long currentFrame;

        public DsfCodecHandle(string path)
        {
            fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 65536, FileOptions.RandomAccess);
            try
            {
                byte[] h = new byte[28];
                NativeFileUtil.ReadExact(fs, h, 0, 28);
                if (NativeFileUtil.FourCC(h, 0) != "DSD ") throw new AudioException(AudioErrorCode.UnsupportedContainer, "不是有效的 DSF 文件");
                byte[] id = new byte[4];
                byte[] sz = new byte[8];
                int sampleRate = 0, bits = 0, ch = 0, block = 0;
                long sampleCountBits = 0;
                bool gotFmt = false;
                dataStart = 0; dataBytes = 0;
                while (fs.Position + 12 <= fs.Length)
                {
                    long chunkStart = fs.Position;
                    NativeFileUtil.ReadExact(fs, id, 0, 4);
                    NativeFileUtil.ReadExact(fs, sz, 0, 8);
                    ulong chunkSize = NativeFileUtil.ReadU64LE(sz, 0);
                    long payload = chunkSize >= 12 ? (long)chunkSize - 12 : 0;
                    long chunkEnd = fs.Position + payload;
                    string four = NativeFileUtil.FourCC(id, 0);
                    if (four == "fmt ")
                    {
                        if (payload < 40) throw new AudioException(AudioErrorCode.UnsupportedContainer, "DSF fmt 块过短");
                        byte[] f = new byte[40];
                        NativeFileUtil.ReadExact(fs, f, 0, 40);
                        int formatId = (int)NativeFileUtil.ReadU32LE(f, 4);
                        if (formatId != 0) throw new AudioException(AudioErrorCode.UnsupportedContainer, "DSF 仅支持未压缩 DSD 流（formatID=" + formatId + "）");
                        ch = (int)NativeFileUtil.ReadU32LE(f, 12);
                        sampleRate = (int)NativeFileUtil.ReadU32LE(f, 16);
                        bits = (int)NativeFileUtil.ReadU32LE(f, 20);
                        sampleCountBits = (long)NativeFileUtil.ReadU64LE(f, 24);
                        block = (int)NativeFileUtil.ReadU32LE(f, 32);
                        gotFmt = true;
                    }
                    else if (four == "data")
                    {
                        dataStart = fs.Position;
                        dataBytes = Math.Max(0, payload);
                        break;
                    }
                    if (chunkEnd <= chunkStart || chunkEnd > fs.Length) break;
                    fs.Position = chunkEnd;
                }
                if (!gotFmt || dataStart == 0 || ch <= 0 || sampleRate <= 0)
                    throw new AudioException(AudioErrorCode.DecodeFailed, "DSF 缺少 fmt/data 块");
                if (block <= 0) block = 4096;
                if (bits != 1 && bits != 8) { /* 1bit DSD 或按字节存储，都按字节流处理 */ }
                channels = ch;
                blockSize = block;
                long framesByData = dataBytes / Math.Max(1, ch);
                long framesByHeader = sampleCountBits > 0 ? sampleCountBits / 8 : framesByData;
                totalFrames = Math.Min(framesByData, framesByHeader > 0 ? framesByHeader : framesByData);
                format = new AudioFormatInfo();
                format.Container = AudioContainer.Dsf;
                format.Codec = "DSD (DSF, " + (sampleRate / 44100) + "x)";
                format.Channels = channels;
                format.ChannelMask = channels == 1 ? 4 : (channels == 2 ? 3 : 0);
                format.IsDsd = true;
                format.DsdRate = sampleRate;
                format.SampleRate = sampleRate;
                format.BitsPerSample = 1;
                format.SourceSampleFormat = SampleFormat.Dsd1Bit;
                format.TotalFrames = totalFrames;
                format.DurationSeconds = sampleRate > 0 ? (double)totalFrames * 8.0 / sampleRate : 0;
                format.Bitrate = sampleRate * channels;
                format.CanSeek = true;
                metadata = NativeFileUtil.BaseMetadata(path);
                currentFrame = 0;
            }
            catch
            {
                fs.Dispose();
                throw;
            }
        }

        public AudioFormatInfo Format { get { return format; } }
        public AudioMetadata Metadata { get { return metadata; } }

        public int ReadPcm(byte[] buffer, int offset, int count)
        {
            if (buffer == null || count <= 0) return 0;
            int framesWanted = count / channels;
            if (framesWanted <= 0) return 0;
            long remaining = totalFrames - currentFrame;
            if (remaining <= 0) return 0;
            if (framesWanted > remaining) framesWanted = (int)remaining;
            int done = 0;
            int outPos = offset;
            byte[] chBuf = new byte[blockSize];
            byte[] rev = NativeFileUtil.ReverseBitTable;
            while (done < framesWanted)
            {
                long blockIndex = currentFrame / blockSize;
                int inBlock = (int)(currentFrame % blockSize);
                int seg = Math.Min(framesWanted - done, blockSize - inBlock);
                long baseOffset = dataStart + blockIndex * (long)blockSize * channels;
                byte[][] planes = new byte[channels][];
                for (int c = 0; c < channels; c++)
                {
                    fs.Position = baseOffset + (long)c * blockSize + inBlock;
                    byte[] plane = new byte[seg];
                    NativeFileUtil.ReadExact(fs, plane, 0, seg);
                    planes[c] = plane;
                }
                for (int i = 0; i < seg; i++)
                {
                    for (int c = 0; c < channels; c++) buffer[outPos++] = rev[planes[c][i]];
                }
                done += seg;
                currentFrame += seg;
            }
            return done * channels;
        }

        public bool SeekToFrame(long frameIndex)
        {
            if (frameIndex < 0) frameIndex = 0;
            if (frameIndex > totalFrames) frameIndex = totalFrames;
            currentFrame = frameIndex;
            return true;
        }

        public void Dispose() { try { fs.Dispose(); } catch { } }
    }

    /// <summary>DFF（DSDIFF）容器：仅支持未压缩 DSD 流（CMPR = DSD ），DST 压缩明确拒绝</summary>
    internal sealed class DffCodecHandle : ICodecHandle
    {
        private readonly FileStream fs;
        private readonly AudioFormatInfo format;
        private readonly AudioMetadata metadata;
        private readonly long dataStart;
        private readonly long dataBytes;
        private readonly int channels;
        private readonly long totalFrames;
        private long currentFrame;

        public DffCodecHandle(string path)
        {
            fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 65536, FileOptions.RandomAccess);
            try
            {
                byte[] h = new byte[16];
                NativeFileUtil.ReadExact(fs, h, 0, 16);
                if (NativeFileUtil.FourCC(h, 0) != "FRM8" || NativeFileUtil.FourCC(h, 12) != "DSD ")
                    throw new AudioException(AudioErrorCode.UnsupportedContainer, "不是有效的 DFF(DSDIFF) 文件");
                int sampleRate = 0, ch = 0;
                string compression = "";
                dataStart = 0; dataBytes = 0;
                byte[] cid = new byte[4];
                byte[] csz = new byte[8];
                while (fs.Position + 12 <= fs.Length)
                {
                    NativeFileUtil.ReadExact(fs, cid, 0, 4);
                    NativeFileUtil.ReadExact(fs, csz, 0, 8);
                    ulong size = NativeFileUtil.ReadU64BE(csz, 0);
                    long payload = (long)Math.Min(size, (ulong)Math.Max(0L, fs.Length - fs.Position));
                    long chunkEnd = fs.Position + payload;
                    string four = NativeFileUtil.FourCC(cid, 0);
                    if (four == "PROP")
                    {
                        byte[] prop = new byte[payload];
                        NativeFileUtil.ReadExact(fs, prop, 0, prop.Length);
                        ParseProp(prop, out sampleRate, out ch, out compression);
                    }
                    else if (four == "DSD ")
                    {
                        dataStart = fs.Position;
                        dataBytes = payload;
                        fs.Position = chunkEnd;
                    }
                    else
                    {
                        fs.Position = chunkEnd;
                    }
                    if (chunkEnd > fs.Length) break;
                    if (fs.Position < fs.Length && ((fs.Position - 16 - 12) & 1) == 1) fs.Position++;
                }
                if (dataStart == 0 || dataBytes <= 0 || ch <= 0 || sampleRate <= 0)
                    throw new AudioException(AudioErrorCode.DecodeFailed, "DFF 缺少 PROP(FS/CHNL) 或 DSD 数据块");
                if (!string.IsNullOrEmpty(compression) && compression != "DSD ")
                    throw new AudioException(AudioErrorCode.UnsupportedContainer, "DFF 压缩音频（" + compression.Trim() + "）暂不支持，请使用未压缩 DFF");
                channels = ch;
                totalFrames = dataBytes / Math.Max(1, ch);
                format = new AudioFormatInfo();
                format.Container = AudioContainer.Dff;
                format.Codec = "DSD (DFF, " + (sampleRate / 44100) + "x)";
                format.Channels = channels;
                format.ChannelMask = channels == 1 ? 4 : (channels == 2 ? 3 : 0);
                format.IsDsd = true;
                format.DsdRate = sampleRate;
                format.SampleRate = sampleRate;
                format.BitsPerSample = 1;
                format.SourceSampleFormat = SampleFormat.Dsd1Bit;
                format.TotalFrames = totalFrames;
                format.DurationSeconds = sampleRate > 0 ? (double)totalFrames * 8.0 / sampleRate : 0;
                format.Bitrate = sampleRate * channels;
                format.CanSeek = true;
                metadata = NativeFileUtil.BaseMetadata(path);
                currentFrame = 0;
            }
            catch
            {
                fs.Dispose();
                throw;
            }
        }

        private static void ParseProp(byte[] prop, out int sampleRate, out int channels, out string compression)
        {
            sampleRate = 0; channels = 0; compression = "";
            if (prop.Length < 4 || NativeFileUtil.FourCC(prop, 0) != "SND ") return;
            int p = 4;
            while (p + 12 <= prop.Length)
            {
                string id = NativeFileUtil.FourCC(prop, p);
                ulong size = NativeFileUtil.ReadU64BE(prop, p + 4);
                int payloadStart = p + 12;
                long payloadLen = (long)Math.Min(size, (ulong)Math.Max(0, prop.Length - payloadStart));
                if (id == "FS  " && payloadLen >= 4) sampleRate = (int)NativeFileUtil.ReadU32BE(prop, payloadStart);
                else if (id == "CHNL" && payloadLen >= 2) channels = NativeFileUtil.ReadU16BE(prop, payloadStart);
                else if (id == "CMPR" && payloadLen >= 4) compression = NativeFileUtil.FourCC(prop, payloadStart);
                long next = payloadStart + payloadLen;
                if ((next & 1) == 1) next++;
                p = (int)next;
            }
        }

        public AudioFormatInfo Format { get { return format; } }
        public AudioMetadata Metadata { get { return metadata; } }

        public int ReadPcm(byte[] buffer, int offset, int count)
        {
            int bytesPerFrame = channels;
            int n = count - (count % bytesPerFrame);
            if (n <= 0) return 0;
            long frameLimit = totalFrames - currentFrame;
            if (frameLimit <= 0) return 0;
            long maxBytes = frameLimit * bytesPerFrame;
            if (n > maxBytes) n = (int)(maxBytes - (maxBytes % bytesPerFrame));
            if (n <= 0) return 0;
            fs.Position = dataStart + currentFrame * bytesPerFrame;
            NativeFileUtil.ReadExact(fs, buffer, offset, n);
            currentFrame += n / bytesPerFrame;
            return n;
        }

        public bool SeekToFrame(long frameIndex)
        {
            if (frameIndex < 0) frameIndex = 0;
            if (frameIndex > totalFrames) frameIndex = totalFrames;
            currentFrame = frameIndex;
            return true;
        }

        public void Dispose() { try { fs.Dispose(); } catch { } }
    }

    internal sealed class DsdCodecBinding : ICodecBinding
    {
        private readonly AudioContainer container;
        private readonly string name;
        public DsdCodecBinding(AudioContainer container, string name) { this.container = container; this.name = name; }
        public string LibraryName { get { return name; } }
        public string License { get { return "BSD-3-Clause"; } }
        public AudioContainer Container { get { return container; } }
        public ICodecHandle Open(string filePath, DecoderOptions options)
        {
            if (container == AudioContainer.Dsf) return new DsfCodecHandle(filePath);
            return new DffCodecHandle(filePath);
        }
    }

    /// <summary>WavPack 官方 libwavpack 5.9.0（BSD-3-Clause），支持 WavPack 4/5、PCM 及 DSD-as-PCM</summary>
    internal sealed class WavPackCodecHandle : ICodecHandle
    {
        private const int OPEN_WVC = 0x1;
        private const int OPEN_NORMALIZE = 0x10;
        private const int OPEN_FILE_UTF8 = 0x80;
        private const int OPEN_DSD_AS_PCM = 0x200;
        private IntPtr ctx;
        private readonly AudioFormatInfo format;
        private readonly AudioMetadata metadata;
        private readonly int blockAlign;
        private long currentFrame;

        [DllImport("wavpackdll.dll", CallingConvention = CallingConvention.Cdecl, CharSet = CharSet.Ansi)]
        private static extern IntPtr WavpackOpenFileInput(string infilename, StringBuilder error, int flags, int norm_offset);
        [DllImport("wavpackdll.dll", CallingConvention = CallingConvention.Cdecl)]
        private static extern IntPtr WavpackCloseFile(IntPtr wpc);
        [DllImport("wavpackdll.dll", CallingConvention = CallingConvention.Cdecl)]
        private static extern uint WavpackUnpackSamples(IntPtr wpc, int[] buffer, uint samples);
        [DllImport("wavpackdll.dll", CallingConvention = CallingConvention.Cdecl)]
        private static extern int WavpackSeekSample64(IntPtr wpc, long sample);
        [DllImport("wavpackdll.dll", CallingConvention = CallingConvention.Cdecl)]
        private static extern long WavpackGetNumSamples64(IntPtr wpc);
        [DllImport("wavpackdll.dll", CallingConvention = CallingConvention.Cdecl)]
        private static extern uint WavpackGetSampleRate(IntPtr wpc);
        [DllImport("wavpackdll.dll", CallingConvention = CallingConvention.Cdecl)]
        private static extern int WavpackGetNumChannels(IntPtr wpc);
        [DllImport("wavpackdll.dll", CallingConvention = CallingConvention.Cdecl)]
        private static extern int WavpackGetBitsPerSample(IntPtr wpc);
        [DllImport("wavpackdll.dll", CallingConvention = CallingConvention.Cdecl)]
        private static extern int WavpackGetBytesPerSample(IntPtr wpc);
        [DllImport("wavpackdll.dll", CallingConvention = CallingConvention.Cdecl)]
        private static extern int WavpackGetMode(IntPtr wpc);
        [DllImport("wavpackdll.dll", CallingConvention = CallingConvention.Cdecl)]
        private static extern int WavpackGetNumErrors(IntPtr wpc);

        public WavPackCodecHandle(string path)
        {
            try
            {
                StringBuilder err = new StringBuilder(256);
                int flags = OPEN_FILE_UTF8 | OPEN_NORMALIZE | OPEN_DSD_AS_PCM | OPEN_WVC;
                ctx = WavpackOpenFileInput(path, err, flags, 0);
                if (ctx == IntPtr.Zero)
                    throw new AudioException(AudioErrorCode.DecodeFailed, "libwavpack 打开失败：" + (err.Length > 0 ? err.ToString() : "未知错误"));
                int ch = WavpackGetNumChannels(ctx);
                int rate = (int)WavpackGetSampleRate(ctx);
                int bps = WavpackGetBytesPerSample(ctx);
                int bits = WavpackGetBitsPerSample(ctx);
                if (ch <= 0 || rate <= 0 || bps <= 0 || bps > 4)
                    throw new AudioException(AudioErrorCode.UnsupportedContainer, "WavPack 音频参数无效");
                int outBytes = bps >= 3 ? 3 : (bps == 2 ? 2 : 4);
                int outBits = outBytes * 8;
                // WavPack 返回整数样本（32 位右对齐）；统一输出 16/24/32bit PCM
                format = new AudioFormatInfo();
                format.Container = AudioContainer.WavPack;
                format.Codec = "WavPack";
                format.SampleRate = rate;
                format.BitsPerSample = outBits;
                format.Channels = ch;
                format.ChannelMask = ch == 1 ? 4 : (ch == 2 ? 3 : 0);
                format.IsDsd = false;
                format.SourceSampleFormat = outBytes == 2 ? SampleFormat.PcmS16 : (outBytes == 3 ? SampleFormat.PcmS24 : SampleFormat.PcmS32);
                format.CanSeek = true;
                long total = WavpackGetNumSamples64(ctx);
                format.TotalFrames = total > 0 ? total : 0;
                format.DurationSeconds = total > 0 && rate > 0 ? (double)total / rate : 0;
                metadata = NativeFileUtil.BaseMetadata(path);
                blockAlign = outBytes * ch;
                currentFrame = 0;
            }
            catch (DllNotFoundException)
            {
                throw new AudioException(AudioErrorCode.NoDecoder, "缺少 wavpackdll.dll");
            }
            catch (BadImageFormatException)
            {
                throw new AudioException(AudioErrorCode.NoDecoder, "wavpackdll.dll 位数不匹配");
            }
        }

        public AudioFormatInfo Format { get { return format; } }
        public AudioMetadata Metadata { get { return metadata; } }

        public int ReadPcm(byte[] buffer, int offset, int count)
        {
            if (ctx == IntPtr.Zero) return 0;
            int bps = format.BitsPerSample / 8;
            int frameBytes = blockAlign;
            int frames = count / frameBytes;
            if (frames <= 0) return 0;
            int[] samples = new int[frames * format.Channels];
            uint got = WavpackUnpackSamples(ctx, samples, (uint)frames);
            if (got == 0) return 0;
            int outPos = offset;
            int total = (int)got * format.Channels;
            if (bps == 2)
            {
                for (int i = 0; i < total; i++)
                {
                    int v = samples[i];
                    buffer[outPos++] = (byte)(v & 0xFF);
                    buffer[outPos++] = (byte)((v >> 8) & 0xFF);
                }
            }
            else if (bps == 3)
            {
                for (int i = 0; i < total; i++)
                {
                    int v = samples[i];
                    buffer[outPos++] = (byte)(v & 0xFF);
                    buffer[outPos++] = (byte)((v >> 8) & 0xFF);
                    buffer[outPos++] = (byte)((v >> 16) & 0xFF);
                }
            }
            else
            {
                for (int i = 0; i < total; i++)
                {
                    int v = samples[i];
                    buffer[outPos++] = (byte)(v & 0xFF);
                    buffer[outPos++] = (byte)((v >> 8) & 0xFF);
                    buffer[outPos++] = (byte)((v >> 16) & 0xFF);
                    buffer[outPos++] = (byte)((v >> 24) & 0xFF);
                }
            }
            currentFrame += (long)got;
            return (int)got * frameBytes;
        }

        public bool SeekToFrame(long frameIndex)
        {
            if (ctx == IntPtr.Zero) return false;
            if (frameIndex < 0) frameIndex = 0;
            bool ok = WavpackSeekSample64(ctx, frameIndex) != 0;
            if (ok) currentFrame = frameIndex;
            return ok;
        }

        public void Dispose()
        {
            if (ctx != IntPtr.Zero)
            {
                try { WavpackCloseFile(ctx); } catch { }
                ctx = IntPtr.Zero;
            }
        }
    }

    internal sealed class WavPackCodecBinding : ICodecBinding
    {
        public string LibraryName { get { return "libwavpack 5.9.0"; } }
        public string License { get { return "BSD-3-Clause"; } }
        public AudioContainer Container { get { return AudioContainer.WavPack; } }
        public ICodecHandle Open(string filePath, DecoderOptions options) { return new WavPackCodecHandle(filePath); }
    }

    /// <summary>Monkey's Audio 官方 MACDll64.dll（13.73 SDK，BSD-3-Clause）</summary>
    internal sealed class ApeCodecHandle : ICodecHandle
    {
        private const int APE_INFO_SAMPLE_RATE = 1003;
        private const int APE_INFO_BITS_PER_SAMPLE = 1004;
        private const int APE_INFO_BYTES_PER_SAMPLE = 1005;
        private const int APE_INFO_CHANNELS = 1006;
        private const int APE_INFO_BLOCK_ALIGN = 1007;
        private const int APE_DECOMPRESS_TOTAL_BLOCKS = 2002;
        private const int APE_DECOMPRESS_LENGTH_MS = 2003;
        private IntPtr ctx;
        private readonly AudioFormatInfo format;
        private readonly AudioMetadata metadata;
        private readonly int blockAlign;
        private long currentFrame;

        [DllImport("MACDll64.dll", CallingConvention = CallingConvention.StdCall, CharSet = CharSet.Unicode)]
        private static extern IntPtr c_APEDecompress_CreateW(string filename, out int errorCode);
        [DllImport("MACDll64.dll", CallingConvention = CallingConvention.StdCall)]
        private static extern void c_APEDecompress_Destroy(IntPtr handle);
        [DllImport("MACDll64.dll", CallingConvention = CallingConvention.StdCall)]
        private static extern int c_APEDecompress_GetData(IntPtr handle, byte[] buffer, long nBlocks, out long blocksRetrieved);
        [DllImport("MACDll64.dll", CallingConvention = CallingConvention.StdCall)]
        private static extern int c_APEDecompress_Seek(IntPtr handle, long nBlockOffset);
        [DllImport("MACDll64.dll", CallingConvention = CallingConvention.StdCall)]
        private static extern long c_APEDecompress_GetInfo(IntPtr handle, int field, long nParam1, long nParam2);

        public ApeCodecHandle(string path)
        {
            try
            {
                int err;
                ctx = c_APEDecompress_CreateW(path, out err);
                if (ctx == IntPtr.Zero)
                    throw new AudioException(AudioErrorCode.DecodeFailed, "Monkey's Audio 打开失败（错误码 " + err + "）");
                int ch = (int)c_APEDecompress_GetInfo(ctx, APE_INFO_CHANNELS, 0, 0);
                int rate = (int)c_APEDecompress_GetInfo(ctx, APE_INFO_SAMPLE_RATE, 0, 0);
                int bits = (int)c_APEDecompress_GetInfo(ctx, APE_INFO_BITS_PER_SAMPLE, 0, 0);
                int bps = (int)c_APEDecompress_GetInfo(ctx, APE_INFO_BYTES_PER_SAMPLE, 0, 0);
                int align = (int)c_APEDecompress_GetInfo(ctx, APE_INFO_BLOCK_ALIGN, 0, 0);
                long totalBlocks = c_APEDecompress_GetInfo(ctx, APE_DECOMPRESS_TOTAL_BLOCKS, 0, 0);
                long lengthMs = c_APEDecompress_GetInfo(ctx, APE_DECOMPRESS_LENGTH_MS, 0, 0);
                if (bps < 2 || bps > 4) bps = bits > 16 ? (bits > 24 ? 4 : 3) : 2;
                if (align <= 0) align = bps * ch;
                if (ch <= 0 || rate <= 0) throw new AudioException(AudioErrorCode.UnsupportedContainer, "APE 音频参数无效");
                format = new AudioFormatInfo();
                format.Container = AudioContainer.Ape;
                format.Codec = "Monkey's Audio";
                format.SampleRate = rate;
                format.BitsPerSample = bps * 8;
                format.Channels = ch;
                format.ChannelMask = ch == 1 ? 4 : (ch == 2 ? 3 : 0);
                format.IsDsd = false;
                format.SourceSampleFormat = bps == 2 ? SampleFormat.PcmS16 : (bps == 3 ? SampleFormat.PcmS24 : SampleFormat.PcmS32);
                format.TotalFrames = totalBlocks;
                format.DurationSeconds = lengthMs > 0 ? lengthMs / 1000.0 : (rate > 0 ? (double)totalBlocks / rate : 0);
                format.CanSeek = true;
                metadata = NativeFileUtil.BaseMetadata(path);
                blockAlign = align;
                currentFrame = 0;
            }
            catch (DllNotFoundException) { throw new AudioException(AudioErrorCode.NoDecoder, "缺少 MACDll64.dll"); }
            catch (BadImageFormatException) { throw new AudioException(AudioErrorCode.NoDecoder, "MACDll64.dll 位数不匹配"); }
            catch
            {
                if (ctx != IntPtr.Zero) { try { c_APEDecompress_Destroy(ctx); } catch { } ctx = IntPtr.Zero; }
                throw;
            }
        }

        public AudioFormatInfo Format { get { return format; } }
        public AudioMetadata Metadata { get { return metadata; } }

        public int ReadPcm(byte[] buffer, int offset, int count)
        {
            if (ctx == IntPtr.Zero) return 0;
            int frames = count / blockAlign;
            if (frames <= 0) return 0;
            byte[] tmp = new byte[frames * blockAlign];
            long got;
            int rc = c_APEDecompress_GetData(ctx, tmp, frames, out got);
            if (rc != 0 || got <= 0) return 0;
            int n = (int)got * blockAlign;
            Buffer.BlockCopy(tmp, 0, buffer, offset, n);
            currentFrame += got;
            return n;
        }

        public bool SeekToFrame(long frameIndex)
        {
            if (ctx == IntPtr.Zero) return false;
            if (frameIndex < 0) frameIndex = 0;
            int rc = c_APEDecompress_Seek(ctx, frameIndex);
            if (rc == 0) { currentFrame = frameIndex; return true; }
            return false;
        }

        public void Dispose()
        {
            if (ctx != IntPtr.Zero)
            {
                try { c_APEDecompress_Destroy(ctx); } catch { }
                ctx = IntPtr.Zero;
            }
        }
    }

    internal sealed class ApeCodecBinding : ICodecBinding
    {
        public string LibraryName { get { return "Monkey's Audio SDK 13.73"; } }
        public string License { get { return "BSD-3-Clause"; } }
        public AudioContainer Container { get { return AudioContainer.Ape; } }
        public ICodecHandle Open(string filePath, DecoderOptions options) { return new ApeCodecHandle(filePath); }
    }

    /// <summary>Apple ALAC 独立兜底（AlacNet，MIT/BSD 系开源移植）</summary>
    internal sealed class AlacCodecHandle : ICodecHandle
    {
        private readonly FileStream fs;
        private readonly AlacContext ctx;
        private readonly AudioFormatInfo format;
        private readonly AudioMetadata metadata;
        private readonly int blockAlign;
        private long currentFrame;

        public AlacCodecHandle(string path)
        {
            fs = File.OpenRead(path);
            try
            {
                ctx = new AlacContext(fs, false);
                int ch = ctx.GetNumChannels();
                int rate = ctx.GetSampleRate();
                int bits = ctx.GetBitsPerSample();
                int bps = ctx.GetBytesPerSample();
                if (bps < 2 || bps > 4) bps = bits > 16 ? (bits > 24 ? 4 : 3) : 2;
                if (ch <= 0 || rate <= 0) throw new AudioException(AudioErrorCode.UnsupportedContainer, "ALAC 参数无效");
                format = new AudioFormatInfo();
                format.Container = AudioContainer.Alac;
                format.Codec = "Apple ALAC";
                format.SampleRate = rate;
                format.BitsPerSample = bps * 8;
                format.Channels = ch;
                format.ChannelMask = ch == 1 ? 4 : (ch == 2 ? 3 : 0);
                format.IsDsd = false;
                format.SourceSampleFormat = bps == 2 ? SampleFormat.PcmS16 : (bps == 3 ? SampleFormat.PcmS24 : SampleFormat.PcmS32);
                int total = ctx.GetNumSamples();
                format.TotalFrames = total > 0 ? total : 0;
                format.DurationSeconds = total > 0 ? (double)total / rate : 0;
                format.CanSeek = true;
                metadata = NativeFileUtil.BaseMetadata(path);
                blockAlign = bps * ch;
                currentFrame = 0;
            }
            catch
            {
                try { if (ctx != null) ctx.Dispose(); } catch { }
                fs.Dispose();
                throw;
            }
        }

        public AudioFormatInfo Format { get { return format; } }
        public AudioMetadata Metadata { get { return metadata; } }

        public int ReadPcm(byte[] buffer, int offset, int count)
        {
            if (ctx == null) return 0;
            int aligned = count - (count % blockAlign);
            if (aligned <= 0) return 0;
            byte[] tmp = new byte[aligned];
            int n = ctx.Read(tmp);
            if (n <= 0) return 0;
            n -= n % blockAlign;
            Buffer.BlockCopy(tmp, 0, buffer, offset, n);
            currentFrame += n / blockAlign;
            return n;
        }

        public bool SeekToFrame(long frameIndex)
        {
            if (ctx == null) return false;
            try
            {
                if (frameIndex < 0) frameIndex = 0;
                ctx.SetPosition(frameIndex);
                currentFrame = frameIndex;
                return true;
            }
            catch { return false; }
        }

        public void Dispose()
        {
            try { if (ctx != null) ctx.Dispose(); } catch { }
            try { fs.Dispose(); } catch { }
        }
    }

    internal sealed class AlacCodecBinding : ICodecBinding
    {
        private readonly AudioContainer container;
        public AlacCodecBinding(AudioContainer container) { this.container = container; }
        public string LibraryName { get { return "Apple ALAC (AlacNet)"; } }
        public string License { get { return "MIT/BSD"; } }
        public AudioContainer Container { get { return container; } }
        public ICodecHandle Open(string filePath, DecoderOptions options) { return new AlacCodecHandle(filePath); }
    }
}