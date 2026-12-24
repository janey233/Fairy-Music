package com.fairy.music.audio;

import com.fairy.music.audio.AudioModels.*;

/**
 * 独立解码库 JNI 桥接：native 侧实现见 android/app/src/main/cpp/fairy_codecs.cpp。
 * libfairy_codecs.so 未打包或未加载时 ensureLoaded() 返回 false，不注册任何 binding，
 * 由 MediaCodec 继续承担原生格式，母带格式明确报 NO_DECODER。
 */
final class JniCodecBinding implements NativeCodecBinding {
    private static boolean loadTried;
    private static boolean loaded;
    static String loadError = "";

    private final AudioContainer container;
    private final String libraryName;
    private final String license;

    private JniCodecBinding(AudioContainer container, String libraryName, String license) {
        this.container = container; this.libraryName = libraryName; this.license = license;
    }

    static synchronized boolean ensureLoaded() {
        if (loadTried) return loaded;
        loadTried = true;
        try {
            System.loadLibrary("fairy_codecs");
            loaded = true;
        } catch (Throwable t) {
            loaded = false;
            loadError = t.toString();
            android.util.Log.w("FairyAudio", "loadLibrary fairy_codecs failed", t);
        }
        return loaded;
    }

    static synchronized void install() {
        if (!ensureLoaded()) return;
        NativeCodecRegistry.register(new JniCodecBinding(AudioContainer.DSF, "Fairy DSF DSD 解复用", "In-house"));
        NativeCodecRegistry.register(new JniCodecBinding(AudioContainer.DFF, "Fairy DFF DSD 解复用", "In-house"));
        NativeCodecRegistry.register(new JniCodecBinding(AudioContainer.APE, "Monkey's Audio (MAC SDK 13.73)", "BSD-3-Clause"));
        NativeCodecRegistry.register(new JniCodecBinding(AudioContainer.WAVPACK, "libwavpack 5.9.0", "BSD-3-Clause"));
        NativeCodecRegistry.register(new JniCodecBinding(AudioContainer.ALAC, "Apple ALACDecoder (Apache-2.0)", "Apache-2.0"));
        // OGG / OPUS 在 Android 上优先交给 MediaExtractor + MediaCodec；设备自带解码器不支持时明确报 NO_DECODER。
    }

    @Override public String libraryName() { return libraryName; }
    @Override public String license() { return license; }
    @Override public AudioContainer container() { return container; }

    @Override public NativeCodecHandle open(String filePath, DecoderOptions options) throws AudioException {
        long handle = nativeOpen(filePath, container.ordinal());
        if (handle == 0L) throw new AudioException(AudioErrorCode.NO_DECODER, "JNI 解码库无法打开：" + container);
        int[] info = new int[7];
        long[] longs = new long[2];
        String[] text = new String[10];
        if (!nativeGetInfo(handle, info, longs, text)) {
            nativeClose(handle);
            throw new AudioException(AudioErrorCode.DECODE_FAILED, "JNI 解码库读取音频信息失败：" + container);
        }
        return new JniHandle(handle, info, longs, text);
    }

    // ---- JNI 声明（实现见 cpp/fairy_codecs.cpp） ----
    private static native long nativeOpen(String filePath, int containerOrdinal);
    private static native boolean nativeGetInfo(long handle, int[] info, long[] longs, String[] text);
    private static native int nativeRead(long handle, byte[] buffer, int offset, int count);
    private static native boolean nativeSeek(long handle, long frameIndex);
    private static native void nativeClose(long handle);

    private static final class JniHandle implements NativeCodecHandle {
        private long handle;
        private final AudioFormatInfo format;
        private final AudioMetadata metadata;

        JniHandle(long handle, int[] info, long[] longs, String[] text) {
            this.handle = handle;
            format = new AudioFormatInfo();
            // info: [container, sampleRate, bitsPerSample, channels, isDsd, dsdRate, canSeek]
            format.container = AudioContainer.values()[Math.max(0, Math.min(AudioContainer.values().length - 1, info[0]))];
            format.sampleRate = info[1]; format.bitsPerSample = info[2]; format.channels = info[3];
            format.isDsd = info[4] != 0; format.dsdRate = info[5]; format.canSeek = info[6] != 0;
            format.channelMask = format.channels == 2 ? 3 : (format.channels == 1 ? 4 : 0);
            format.sourceSampleFormat = format.isDsd ? SampleFormat.DSD1BIT
                    : (format.bitsPerSample == 16 ? SampleFormat.PCM_S16 : (format.bitsPerSample == 24 ? SampleFormat.PCM_S24 : SampleFormat.PCM_S32));
            format.totalFrames = longs[0]; format.bitrate = longs[1];
            format.durationSeconds = format.isDsd
                    ? (format.dsdRate > 0 ? (double) format.totalFrames * 8.0 / format.dsdRate : 0)
                    : (format.sampleRate > 0 ? (double) format.totalFrames / format.sampleRate : 0);
            format.codec = text[0] != null ? text[0] : "";
            metadata = new AudioMetadata();
            // text: [codec, title, artist, album, albumArtist, composer, genre, comment, coverMime, extra]
            metadata.title = text[1] != null ? text[1] : "";
            metadata.artist = text[2] != null ? text[2] : "";
            metadata.album = text[3] != null ? text[3] : "";
            metadata.albumArtist = text[4] != null ? text[4] : "";
            metadata.composer = text[5] != null ? text[5] : "";
            metadata.genre = text[6] != null ? text[6] : "";
            metadata.comment = text[7] != null ? text[7] : "";
            metadata.coverMime = text[8] != null ? text[8] : "";
        }

        @Override public AudioFormatInfo format() { return format; }
        @Override public AudioMetadata metadata() { return metadata; }
        @Override public int readPcm(byte[] buffer, int offset, int count) throws AudioException {
            int n = nativeRead(handle, buffer, offset, count);
            if (n < 0) throw new AudioException(AudioErrorCode.DECODE_FAILED, "JNI 解码失败");
            return n;
        }
        @Override public boolean seekToFrame(long frameIndex) { return nativeSeek(handle, frameIndex); }
        @Override public void close() {
            if (handle != 0L) { nativeClose(handle); handle = 0L; }
        }
    }
}