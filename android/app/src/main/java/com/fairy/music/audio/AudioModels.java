package com.fairy.music.audio;

import java.util.HashMap;
import java.util.Map;

/**
 * Fairy Music v7 音频引擎：Android 侧统一数据模型（Java 8，minSdk 26 / targetSdk 35）
 * 解码层与输出层只通过本包模型交互，播放器上层不感知 MediaCodec 还是独立 codec。
 */
public final class AudioModels {
    private AudioModels() {}

    public enum AudioContainer { UNKNOWN, WAV, FLAC, ALAC, APE, WAVPACK, DSF, DFF, MP3, AAC, OGG, OPUS, AIFF, OTHER }
    public enum DecodeBackend { PLATFORM_NATIVE(1), DEDICATED(2); public final int rank; DecodeBackend(int r){rank=r;} }
    public enum OutputPath { NATIVE_DSD_STREAM(1), DOP(2), PCM_BIT_EXACT(3), PCM_RESAMPLED(4); public final int rank; OutputPath(int r){rank=r;} }
    public enum SampleFormat { UNKNOWN, PCM_S16, PCM_S24, PCM_S32, PCM_F32, DSD1BIT }
    public enum AudioErrorCode {
        NONE, NO_DECODER, UNSUPPORTED_CONTAINER, DECODE_FAILED, DEVICE_NOT_FOUND, DEVICE_BUSY,
        EXCLUSIVE_NOT_ALLOWED, FORMAT_UNSUPPORTED, DOP_UNSUPPORTED, NATIVE_DSD_UNSUPPORTED,
        NO_COMPATIBLE_PATH, DEVICE_LOST, CANCELLED, RESAMPLE_REQUIRED, INTERNAL_ERROR
    }

    public static final class AudioMetadata {
        public String title = "", artist = "", album = "", albumArtist = "", composer = "", genre = "", comment = "", lyrics = "", coverMime = "";
        public int trackNumber, discNumber, year;
        public byte[] coverData;
        public final Map<String, String> extra = new HashMap<>();
    }

    public static final class AudioFormatInfo implements Cloneable {
        public AudioContainer container = AudioContainer.UNKNOWN;
        public String codec = "";
        public int sampleRate;          // PCM 采样率；DSD 时为 DSD 位率（如 2822400）
        public int bitsPerSample;       // PCM 位深；DSD 固定 1
        public int channels;
        public int channelMask = 3;
        public SampleFormat sourceSampleFormat = SampleFormat.UNKNOWN;
        public boolean isDsd;
        public int dsdRate;
        public long totalFrames;
        public double durationSeconds;
        public long bitrate;
        public boolean canSeek;

        public int bytesPerSample() {
            if (isDsd) return 1;
            if (sourceSampleFormat == SampleFormat.PCM_S16) return 2;
            if (sourceSampleFormat == SampleFormat.PCM_S24) return 3;
            return 4;
        }
        @Override public AudioFormatInfo clone() {
            try { return (AudioFormatInfo) super.clone(); } catch (CloneNotSupportedException e) { throw new AssertionError(e); }
        }
    }

    public static final class AudioSourceInfo {
        public String filePath = "", decoderName = "";
        public long fileSize;
        public AudioFormatInfo format;
        public AudioMetadata metadata = new AudioMetadata();
        public DecodeBackend backend;
    }

    public static final class DecoderOptions {
        public boolean preferPlatformNative = true;
        public boolean readMetadata = true;
        public int bufferBytes = 256 * 1024;
    }

    public static final class DecodedAudioChunk {
        public byte[] data = new byte[0];
        public int offset, count;
        public long timestampUs, sequence;
        public boolean isLast, isDsd;
        public int channels, sampleRate, bitsPerSample;
    }

    public static final class OutputPreferences {
        public String deviceId = "";
        public boolean preferExclusive = true;
        public boolean allowNativeDsd = true;
        public boolean allowDop = true;
        public boolean allowPcmFallback = true;
        /** Android 默认也禁止重采样；只有用户显式允许才走 PcmResampled 兜底 */
        public boolean allowResample = false;
        public int bufferDurationMs = 200;
        public int prebufferMs = 250;
        public float volume = 1.0f;
        public boolean lowLatency = true;
        public boolean preferUsbDevice = true;
    }

    public static final class DeviceCapabilities {
        public String deviceId = "", name = "", driver = "";
        public boolean isDefault, isUsb, supportsExclusive, supportsDop, supportsNativeDsd, isLowLatencyCapable;
        /** 共享路径是否接受与混音格式不同的源格式直出（Android AudioTrack 可接收源采样率，但 AudioFlinger 仍可能在系统层重采样） */
        public boolean supportsBitExactShared;
        public int mixSampleRate, mixBitsPerSample, mixChannels;
        public boolean mixIsFloat;
        public int[] supportedSampleRates = new int[0], supportedBitDepths = new int[0], supportedChannels = new int[0];
        public int[] dopSampleRates = new int[0], nativeDsdRates = new int[0];

        public boolean supportsRate(int rate) { for (int r : supportedSampleRates) if (r == rate) return true; return false; }
        public boolean supportsPcm(int rate, int bits, int channels) {
            if (!supportsRate(rate)) return false;
            boolean b = false; for (int x : supportedBitDepths) if (x == bits) { b = true; break; }
            if (!b) return false;
            for (int x : supportedChannels) if (x == channels) return true;
            return false;
        }
        public boolean supportsDopRate(int rate) { for (int r : dopSampleRates) if (r == rate) return true; return false; }
        public boolean supportsNativeDsdRate(int rate) { for (int r : nativeDsdRates) if (r == rate) return true; return false; }
    }

    /** 输出层实际线格式：Native DSD / DoP(PCM 24bit) / PCM */
    public static final class AudioOutputFormat {
        public OutputPath path = OutputPath.PCM_BIT_EXACT;
        public SampleFormat wireFormat = SampleFormat.UNKNOWN;
        public int sampleRate, bitsPerSample, channels, channelMask, dsdRate;
        public boolean exclusive;
        public long totalFrames;

        public static AudioOutputFormat forPcm(int rate, int bits, int channels, int channelMask, boolean exclusive, long totalFrames) {
            AudioOutputFormat f = new AudioOutputFormat();
            f.path = OutputPath.PCM_BIT_EXACT;
            f.sampleRate = rate; f.bitsPerSample = bits; f.channels = channels; f.channelMask = channelMask;
            f.exclusive = exclusive; f.totalFrames = totalFrames; f.dsdRate = 0;
            f.wireFormat = bits == 16 ? SampleFormat.PCM_S16 : (bits == 24 ? SampleFormat.PCM_S24 : SampleFormat.PCM_S32);
            return f;
        }
        public static AudioOutputFormat forDop(int dsdRate, int channels, boolean exclusive, long totalFrames) {
            AudioOutputFormat f = new AudioOutputFormat();
            f.path = OutputPath.DOP; f.wireFormat = SampleFormat.PCM_S24; f.sampleRate = dsdRate / 16; f.bitsPerSample = 24;
            f.channels = channels; f.channelMask = channels == 2 ? 3 : 0; f.dsdRate = dsdRate; f.exclusive = exclusive; f.totalFrames = totalFrames;
            return f;
        }
        public static AudioOutputFormat forNativeDsd(int dsdRate, int channels, boolean exclusive, long totalFrames) {
            AudioOutputFormat f = new AudioOutputFormat();
            f.path = OutputPath.NATIVE_DSD_STREAM; f.wireFormat = SampleFormat.DSD1BIT; f.sampleRate = dsdRate; f.bitsPerSample = 1;
            f.channels = channels; f.channelMask = channels == 2 ? 3 : 0; f.dsdRate = dsdRate; f.exclusive = exclusive; f.totalFrames = totalFrames;
            return f;
        }
    }

    public static final class OutputOpenResult {
        public boolean success, isExclusive, fallbackUsed;
        public AudioErrorCode error = AudioErrorCode.NONE;
        public String message = "";
        public OutputPath requestedPath;
        public AudioOutputFormat actualFormat;
        public int bufferFrames;
    }

    public static final class AudioPathDecision {
        public boolean possible, requiresResample;
        public OutputPath path;
        public AudioFormatInfo targetFormat;
        public AudioOutputFormat outputFormat;
        public String reason = "", fallbackPlan = "";
        public AudioErrorCode error = AudioErrorCode.NONE;
    }

    public static final class OutputStoppedEventArgs {
        public AudioErrorCode reason = AudioErrorCode.NONE;
        public String message = "";
    }

    public static final class AudioException extends Exception {
        public final AudioErrorCode code;
        public AudioException(AudioErrorCode code, String message) { super(message); this.code = code; }
        public AudioException(AudioErrorCode code, String message, Throwable cause) { super(message, cause); this.code = code; }
    }

    public static AudioContainer detectContainer(String path) {
        if (path == null) return AudioContainer.UNKNOWN;
        String p = path.toLowerCase();
        if (p.endsWith(".dsf")) return AudioContainer.DSF;
        if (p.endsWith(".dff")) return AudioContainer.DFF;
        if (p.endsWith(".ape")) return AudioContainer.APE;
        if (p.endsWith(".wv")) return AudioContainer.WAVPACK;
        if (p.endsWith(".flac")) return AudioContainer.FLAC;
        if (p.endsWith(".wav") || p.endsWith(".wave")) return AudioContainer.WAV;
        if (p.endsWith(".alac")) return AudioContainer.ALAC;
        if (p.endsWith(".m4a") || p.endsWith(".aac")) return AudioContainer.AAC;
        if (p.endsWith(".mp3")) return AudioContainer.MP3;
        if (p.endsWith(".ogg") || p.endsWith(".oga")) return AudioContainer.OGG;
        if (p.endsWith(".opus")) return AudioContainer.OPUS;
        if (p.endsWith(".aif") || p.endsWith(".aiff")) return AudioContainer.AIFF;
        return AudioContainer.OTHER;
    }
}