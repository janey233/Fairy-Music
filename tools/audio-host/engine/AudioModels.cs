// Fairy Music v7 音频引擎：统一数据模型与公共枚举（C# 5 / .NET Framework 4.x 兼容）
using System;
using System.Collections.Generic;

namespace FairyMusic.Audio
{
    public enum AudioContainer
    {
        Unknown = 0,
        Wav,
        Flac,
        Alac,
        Ape,
        WavPack,
        Dsf,
        Dff,
        Mp3,
        Aac,
        Ogg,
        Opus,
        Aiff,
        Other
    }

    public enum DecodeBackend
    {
        PlatformNative = 1,
        Dedicated = 2
    }

    /// <summary>三条输出路径：原生 DSD 流直通 / DoP 封装直通 / PCM 输出（bit-exact 或用户显式允许的重采样）</summary>
    public enum OutputPath
    {
        NativeDsdStream = 1,
        Dop = 2,
        PcmBitExact = 3,
        PcmResampled = 4
    }

    public enum SampleFormat
    {
        Unknown = 0,
        PcmS16 = 1,
        PcmS24 = 2,
        PcmS32 = 3,
        PcmF32 = 4,
        Dsd1Bit = 5
    }

    public enum AudioErrorCode
    {
        None = 0,
        NoDecoder,
        UnsupportedContainer,
        DecodeFailed,
        DeviceNotFound,
        DeviceBusy,
        ExclusiveNotAllowed,
        FormatUnsupported,
        DopUnsupported,
        NativeDsdUnsupported,
        NoCompatiblePath,
        DeviceLost,
        Cancelled,
        InternalError
    }

    public sealed class AudioMetadata
    {
        public string Title = "";
        public string Artist = "";
        public string Album = "";
        public string AlbumArtist = "";
        public string Composer = "";
        public string Genre = "";
        public int TrackNumber;
        public int DiscNumber;
        public int Year;
        public string Comment = "";
        public string Lyrics = "";
        public string CoverMime = "";
        public byte[] CoverData;
        public Dictionary<string, string> Extra = new Dictionary<string, string>();
    }

    /// <summary>解码器统一输出的原始音频信息；上层播放器只依赖这个模型，不感知底层解码器</summary>
    public sealed class AudioFormatInfo
    {
        public AudioContainer Container;
        public string Codec = "";
        public int SampleRate;          // PCM 采样率；DSD 时为 DSD 位率（如 2822400）
        public int BitsPerSample;       // PCM 位深；DSD 固定 1
        public int Channels;
        public int ChannelMask = 3;     // stereo
        public SampleFormat SourceSampleFormat = SampleFormat.Unknown;
        public bool IsDsd;
        public int DsdRate;             // DSF/DFF 的 1-bit 位率（Hz）
        public long TotalFrames;
        public double DurationSeconds;
        public long Bitrate;
        public bool CanSeek;

        public int BytesPerSample
        {
            get
            {
                if (IsDsd) return 1;
                if (SourceSampleFormat == SampleFormat.PcmS16) return 2;
                if (SourceSampleFormat == SampleFormat.PcmS24) return 3;
                return 4;
            }
        }

        public AudioFormatInfo Clone()
        {
            AudioFormatInfo f = new AudioFormatInfo();
            f.Container = Container; f.Codec = Codec; f.SampleRate = SampleRate;
            f.BitsPerSample = BitsPerSample; f.Channels = Channels; f.ChannelMask = ChannelMask;
            f.SourceSampleFormat = SourceSampleFormat; f.IsDsd = IsDsd; f.DsdRate = DsdRate;
            f.TotalFrames = TotalFrames; f.DurationSeconds = DurationSeconds; f.Bitrate = Bitrate;
            f.CanSeek = CanSeek;
            return f;
        }
    }

    public sealed class AudioSourceInfo
    {
        public string FilePath = "";
        public long FileSize;
        public AudioFormatInfo Format;
        public AudioMetadata Metadata = new AudioMetadata();
        public string DecoderName = "";
        public DecodeBackend Backend;
    }

    public sealed class DecoderOptions
    {
        public bool PreferPlatformNative = true;
        public bool ReadMetadata = true;
        public int BufferBytes = 256 * 1024;
    }

    public sealed class DecodedAudioChunk
    {
        public byte[] Data = new byte[0];
        public int Offset;
        public int Count;
        public long TimestampUs;
        public long Sequence;
        public bool IsLast;
        public bool IsDsd;
        public int Channels;
        public int SampleRate;
        public int BitsPerSample;
    }

    public sealed class OutputPreferences
    {
        public string DeviceId = "";
        public bool PreferExclusive = true;
        public bool AllowNativeDsd = true;
        public bool AllowDop = true;
        public bool AllowPcmFallback = true;
        /// <summary>默认禁止重采样；只有用户显式开启后才允许 PcmResampled 最后兜底</summary>
        public bool AllowResample = false;
        public int BufferDurationMs = 200;
        public int PrebufferMs = 250;
        public float Volume = 1.0f;
        public bool LowLatency = true;
        public bool PreferUsbDevice = true;
    }

    public sealed class DeviceCapabilities
    {
        public string DeviceId = "";
        public string Name = "";
        public bool IsDefault;
        public bool IsUsb;
        public bool SupportsExclusive;
        /// <summary>共享路径是否接受与混音格式不同的源格式直出（Android AudioTrack 可接收源采样率，但 AudioFlinger 仍可能在系统层重采样）</summary>
        public bool SupportsBitExactShared;
        /// <summary>Windows WASAPI 共享模式启用 AUTO_CONVERTPCM：任意 PCM 采样率/位深/声道可交给系统音频引擎混音</summary>
        public bool SharedAcceptsAnyPcm;
        public bool SupportsDop;
        public bool SupportsNativeDsd;
        public bool IsLowLatencyCapable;
        public int MixSampleRate;
        public int MixBitsPerSample;
        public int MixChannels;
        public bool MixIsFloat;
        public int[] SupportedSampleRates = new int[0];
        public int[] SupportedBitDepths = new int[0];
        public int[] SupportedChannels = new int[0];
        public int[] DopSampleRates = new int[0];
        public int[] NativeDsdRates = new int[0];
        public string Driver = "";

        public bool SupportsRate(int rate)
        {
            for (int i = 0; i < SupportedSampleRates.Length; i++) if (SupportedSampleRates[i] == rate) return true;
            return false;
        }

        public bool SupportsPcm(int rate, int bits, int channels)
        {
            if (!SupportsRate(rate)) return false;
            bool bitOk = false;
            for (int i = 0; i < SupportedBitDepths.Length; i++) if (SupportedBitDepths[i] == bits) { bitOk = true; break; }
            if (!bitOk) return false;
            for (int i = 0; i < SupportedChannels.Length; i++) if (SupportedChannels[i] == channels) return true;
            return false;
        }

        public bool SupportsDopRate(int dopRate)
        {
            for (int i = 0; i < DopSampleRates.Length; i++) if (DopSampleRates[i] == dopRate) return true;
            return false;
        }

        public bool SupportsNativeDsdRate(int dsdRate)
        {
            for (int i = 0; i < NativeDsdRates.Length; i++) if (NativeDsdRates[i] == dsdRate) return true;
            return false;
        }
    }

    /// <summary>输出层实际线格式：Native DSD / DoP(PCM 24bit) / PCM</summary>
    public sealed class AudioOutputFormat
    {
        public OutputPath Path;
        public SampleFormat WireFormat;
        public int SampleRate;
        public int BitsPerSample;
        public int Channels;
        public int ChannelMask;
        public int DsdRate;
        public bool Exclusive;
        public long TotalFrames;

        public static AudioOutputFormat ForPcm(int sampleRate, int bits, int channels, int channelMask, bool exclusive, long totalFrames)
        {
            AudioOutputFormat f = new AudioOutputFormat();
            f.Path = OutputPath.PcmBitExact;
            f.SampleRate = sampleRate; f.BitsPerSample = bits; f.Channels = channels;
            f.ChannelMask = channelMask; f.Exclusive = exclusive; f.TotalFrames = totalFrames;
            f.WireFormat = bits == 16 ? SampleFormat.PcmS16 : (bits == 24 ? SampleFormat.PcmS24 : SampleFormat.PcmS32);
            f.DsdRate = 0;
            return f;
        }

        public static AudioOutputFormat ForDop(int dsdRate, int channels, bool exclusive, long totalFrames)
        {
            AudioOutputFormat f = new AudioOutputFormat();
            f.Path = OutputPath.Dop;
            f.WireFormat = SampleFormat.PcmS24;
            f.SampleRate = dsdRate / 16;
            f.BitsPerSample = 24;
            f.Channels = channels;
            f.ChannelMask = channels == 2 ? 3 : 0;
            f.DsdRate = dsdRate;
            f.Exclusive = exclusive;
            f.TotalFrames = totalFrames;
            return f;
        }

        public static AudioOutputFormat ForNativeDsd(int dsdRate, int channels, bool exclusive, long totalFrames)
        {
            AudioOutputFormat f = new AudioOutputFormat();
            f.Path = OutputPath.NativeDsdStream;
            f.WireFormat = SampleFormat.Dsd1Bit;
            f.SampleRate = dsdRate;
            f.BitsPerSample = 1;
            f.Channels = channels;
            f.ChannelMask = channels == 2 ? 3 : 0;
            f.DsdRate = dsdRate;
            f.Exclusive = exclusive;
            f.TotalFrames = totalFrames;
            return f;
        }
    }

    public sealed class OutputOpenResult
    {
        public bool Success;
        public AudioErrorCode Error;
        public string Message = "";
        public AudioOutputFormat ActualFormat;
        public bool IsExclusive;
        public OutputPath RequestedPath;
        public bool FallbackUsed;
        public int BufferFrames;
    }

    public sealed class AudioPathDecision
    {
        public bool Possible;
        public OutputPath Path;
        public AudioFormatInfo TargetFormat;
        public AudioOutputFormat OutputFormat;
        public string Reason = "";
        public AudioErrorCode Error = AudioErrorCode.None;
        public bool RequiresResample;
        public string FallbackPlan = "";
    }

    public sealed class OutputStoppedEventArgs : EventArgs
    {
        public AudioErrorCode Reason;
        public string Message = "";
    }

    public sealed class AudioException : Exception
    {
        public AudioErrorCode Code;
        public AudioException(AudioErrorCode code, string message) : base(message) { Code = code; }
        public AudioException(AudioErrorCode code, string message, Exception inner) : base(message, inner) { Code = code; }
    }
}