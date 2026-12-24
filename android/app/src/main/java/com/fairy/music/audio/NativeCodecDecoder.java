package com.fairy.music.audio;

import com.fairy.music.audio.AudioModels.*;

import java.util.ArrayList;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;

/**
 * 独立轻量开源解码库 JNI 桥接（DSF/DFF/APE/WavPack/ALAC 等 MediaCodec 不保证支持的格式）。
 * 对应 native 库：dsd2pcm（BSD）、libwavpack（BSD-3-Clause）、Apple ALAC（Apache-2.0）、
 * Monkey's Audio（BSD-3-Clause）、libvorbis（BSD-3-Clause）、libopus（BSD-3-Clause）。
 * native 库未打包时明确抛 NO_DECODER，由 DecoderRegistry 继续尝试其他解码器。
 */
interface NativeCodecBinding {
    String libraryName();
    String license();
    AudioContainer container();
    NativeCodecHandle open(String filePath, DecoderOptions options) throws AudioException;
}

interface NativeCodecHandle extends AutoCloseable {
    AudioFormatInfo format();
    AudioMetadata metadata();
    int readPcm(byte[] buffer, int offset, int count) throws AudioException;
    boolean seekToFrame(long frameIndex);
    @Override void close();
}

final class NativeCodecRegistry {
    private static final Map<AudioContainer, List<NativeCodecBinding>> BINDINGS = new EnumMap<>(AudioContainer.class);
    static void register(NativeCodecBinding b) {
        List<NativeCodecBinding> list = BINDINGS.get(b.container());
        if (list == null) { list = new ArrayList<>(); BINDINGS.put(b.container(), list); }
        list.add(b);
    }
    static List<NativeCodecBinding> resolve(AudioContainer c) {
        List<NativeCodecBinding> l = BINDINGS.get(c);
        return l != null ? l : new ArrayList<NativeCodecBinding>();
    }
}

final class NativeCodecDecoder implements AudioDecoder {
    private final NativeCodecBinding binding;
    private NativeCodecHandle handle;
    private AudioFormatInfo format;
    private AudioMetadata metadata = new AudioMetadata();
    private boolean isDsd;
    private long sequence;
    private long nextTimestampUs;

    NativeCodecDecoder(NativeCodecBinding binding) { this.binding = binding; }
    @Override public String name() { return binding.libraryName(); }
    @Override public DecodeBackend backend() { return DecodeBackend.DEDICATED; }
    @Override public AudioContainer container() { return binding.container(); }
    @Override public AudioFormatInfo format() { return format; }
    @Override public AudioMetadata metadata() { return metadata; }
    @Override public boolean canSeek() { return handle != null; }

    @Override public AudioSourceInfo open(String filePath, DecoderOptions options) throws AudioException {
        NativeCodecBinding chosen = binding;
        if (chosen == null && !NativeCodecRegistry.resolve(AudioModels.detectContainer(filePath)).isEmpty()) {
            chosen = NativeCodecRegistry.resolve(AudioModels.detectContainer(filePath)).get(0);
        }
        if (chosen == null) throw new AudioException(AudioErrorCode.NO_DECODER, "未找到独立解码库");
        handle = chosen.open(filePath, options != null ? options : new DecoderOptions());
        if (handle == null) throw new AudioException(AudioErrorCode.NO_DECODER, "独立解码库未返回句柄：" + chosen.libraryName());
        format = handle.format().clone();
        metadata = handle.metadata() != null ? handle.metadata() : new AudioMetadata();
        isDsd = format.isDsd;
        sequence = 0; nextTimestampUs = 0;
        AudioSourceInfo info = new AudioSourceInfo();
        info.filePath = filePath;
        info.format = format;
        info.metadata = metadata;
        info.decoderName = name();
        info.backend = backend();
        return info;
    }

    @Override public DecodedAudioChunk readChunk() throws AudioException {
        if (handle == null) return null;
        int channels = Math.max(1, format.channels);
        int bytesPerFrame = isDsd ? channels : channels * Math.max(1, format.bytesPerSample());
        int targetFrames = isDsd ? Math.max(4096, (format.dsdRate > 0 ? format.dsdRate : 2822400) / 80) : Math.max(1024, format.sampleRate / 10);
        int bytes = Math.max(bytesPerFrame, targetFrames * bytesPerFrame);
        byte[] buffer = new byte[bytes];
        int n = handle.readPcm(buffer, 0, bytes);
        if (n <= 0) return null;
        n -= n % bytesPerFrame;
        DecodedAudioChunk c = new DecodedAudioChunk();
        c.data = buffer; c.offset = 0; c.count = n;
        c.timestampUs = nextTimestampUs; c.sequence = sequence++;
        c.isDsd = isDsd; c.channels = channels;
        c.sampleRate = isDsd ? format.dsdRate : format.sampleRate;
        c.bitsPerSample = format.bitsPerSample;
        double seconds = isDsd ? (double) (n / channels) * 8.0 / Math.max(1, format.dsdRate) : (double) (n / bytesPerFrame) / Math.max(1, format.sampleRate);
        nextTimestampUs += (long) (seconds * 1000000.0);
        return c;
    }

    @Override public void seek(long timestampUs) throws AudioException {
        if (handle == null) return;
        long frame = isDsd ? (long) ((double) timestampUs / 1000000.0 * format.dsdRate / 8.0) : (long) ((double) timestampUs / 1000000.0 * format.sampleRate);
        handle.seekToFrame(frame);
        nextTimestampUs = timestampUs;
    }

    @Override public void close() {
        if (handle != null) { try { handle.close(); } catch (Throwable ignored) {} }
        handle = null;
    }
}

final class DedicatedDecoderFactory implements AudioDecoderFactory {
    private final AudioContainer container;
    private final String displayName;
    DedicatedDecoderFactory(AudioContainer container, String displayName) { this.container = container; this.displayName = displayName; }
    @Override public String name() { return displayName; }
    @Override public DecodeBackend backend() { return DecodeBackend.DEDICATED; }
    @Override public boolean supports(AudioContainer c) { return c == container; }
    @Override public AudioDecoder create() { return new NativeCodecDecoder(new RegistryBinding(container, displayName)); }
}

final class RegistryBinding implements NativeCodecBinding {
    private final AudioContainer container;
    private final String name;
    RegistryBinding(AudioContainer container, String name) { this.container = container; this.name = name; }
    @Override public String libraryName() { return name; }
    @Override public String license() { return ""; }
    @Override public AudioContainer container() { return container; }
    @Override public NativeCodecHandle open(String filePath, DecoderOptions options) throws AudioException {
        List<NativeCodecBinding> list = NativeCodecRegistry.resolve(container);
        Exception last = null;
        for (NativeCodecBinding b : list) {
            try {
                NativeCodecHandle h = b.open(filePath, options);
                if (h != null) return h;
            } catch (Exception e) { last = e; }
        }
        throw new AudioException(AudioErrorCode.NO_DECODER,
                "未找到可用的 " + container + " 独立解码库（" + name + "）" + (last != null ? "：" + last.getMessage() : ""));
    }
}