package com.fairy.music.audio;

import com.fairy.music.audio.AudioModels.*;

import java.util.ArrayList;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;

/** 统一解码器抽象：上层只操作 AudioDecoder，不感知底层是 MediaCodec 还是独立 codec */
public interface AudioDecoder extends AutoCloseable {
    String name();
    DecodeBackend backend();
    AudioContainer container();
    AudioFormatInfo format();
    AudioMetadata metadata();
    boolean canSeek();

    AudioSourceInfo open(String filePath, DecoderOptions options) throws AudioException;
    DecodedAudioChunk readChunk() throws AudioException;
    void seek(long timestampUs) throws AudioException;
    @Override void close();
}

interface AudioDecoderFactory {
    String name();
    DecodeBackend backend();
    boolean supports(AudioContainer container);
    AudioDecoder create();
}

final class DecoderRegistry {
    private final Map<AudioContainer, List<AudioDecoderFactory>> map = new EnumMap<>(AudioContainer.class);

    void register(AudioDecoderFactory factory) {
        for (AudioContainer c : AudioContainer.values()) {
            if (!factory.supports(c)) continue;
            List<AudioDecoderFactory> list = map.get(c);
            if (list == null) { list = new ArrayList<>(); map.put(c, list); }
            list.add(factory);
        }
    }

    List<AudioDecoderFactory> resolve(AudioContainer container) {
        List<AudioDecoderFactory> list = map.get(container);
        List<AudioDecoderFactory> out = new ArrayList<>();
        if (list != null) {
            out.addAll(list);
            out.sort((a, b) -> Integer.compare(a.backend().rank, b.backend().rank));
        }
        return out;
    }

    AudioDecoder open(String filePath, DecoderOptions options) throws AudioException {
        if (options == null) options = new DecoderOptions();
        AudioContainer kind = AudioModels.detectContainer(filePath);
        // .m4a 可能是 AAC 也可能是 ALAC：扫 MP4 采样描述里的 'alac' 标记，避免误把 ALAC 交给 MediaCodec
        if (kind == AudioContainer.AAC && hasMp4AlacMarker(filePath)) kind = AudioContainer.ALAC;
        if (kind == AudioContainer.OTHER || kind == AudioContainer.UNKNOWN) {
            AudioContainer sniffed = sniffContainer(filePath);
            if (sniffed != AudioContainer.UNKNOWN) kind = sniffed;
        }
        List<AudioDecoderFactory> factories = resolve(kind);
        if (factories.isEmpty()) throw new AudioException(AudioErrorCode.NO_DECODER, "没有可用的解码器：" + kind);
        Exception last = null;
        for (AudioDecoderFactory f : factories) {
            AudioDecoder d = f.create();
            try {
                d.open(filePath, options);
                return d;
            } catch (Exception ex) {
                last = ex;
                d.close();
            }
        }
        throw new AudioException(AudioErrorCode.DECODE_FAILED, "所有解码器均无法打开该文件：" + (last != null ? last.getMessage() : "unknown"), last);
    }

    private static boolean hasMp4AlacMarker(String path) {
        java.io.RandomAccessFile raf = null;
        try {
            raf = new java.io.RandomAccessFile(path, "r");
            byte[] buf = new byte[64 * 1024];
            long len = raf.length();
            long headEnd = Math.min(len, 64L * 1024 * 1024);
            long tailStart = Math.max(0, len - 4L * 1024 * 1024);
            long[] ranges = headEnd >= tailStart ? new long[]{0, headEnd} : new long[]{0, headEnd, tailStart, len};
            for (int r = 0; r + 1 < ranges.length; r += 2) {
                long pos = ranges[r], end = ranges[r + 1];
                int carry = 0;
                while (pos < end) {
                    raf.seek(pos);
                    int n = raf.read(buf, carry, (int) Math.min(buf.length - carry, end - pos));
                    if (n <= 0) break;
                    int total = carry + n;
                    for (int i = 0; i + 3 < total; i++) {
                        if (buf[i] == 'a' && buf[i + 1] == 'l' && buf[i + 2] == 'a' && buf[i + 3] == 'c') return true;
                    }
                    carry = Math.min(3, total);
                    for (int k = 0; k < carry; k++) buf[k] = buf[total - carry + k];
                    pos += n;
                }
            }
            return false;
        } catch (Throwable ignored) { return false; }
        finally { if (raf != null) try { raf.close(); } catch (Throwable ignored) {} }
    }

    /** 无扩展名路径（例如 /proc/self/fd/N）通过文件头识别母带格式，避免绕过独立解码库。 */
    private static AudioContainer sniffContainer(String path) {
        java.io.FileInputStream in = null;
        try {
            in = new java.io.FileInputStream(path);
            byte[] h = new byte[12];
            int n = in.read(h);
            if (n < 4) return AudioContainer.UNKNOWN;
            if (h[0] == 'D' && h[1] == 'S' && h[2] == 'D' && h[3] == ' ') return AudioContainer.DSF;
            if (h[0] == 'F' && h[1] == 'R' && h[2] == 'M' && h[3] == '8') return AudioContainer.DFF;
            if (h[0] == 'M' && h[1] == 'A' && h[2] == 'C' && h[3] == ' ') return AudioContainer.APE;
            if (n >= 4 && h[0] == 'w' && h[1] == 'v' && h[2] == 'p' && h[3] == 'k') return AudioContainer.WAVPACK;
            if (n >= 4 && h[0] == 'f' && h[1] == 'L' && h[2] == 'a' && h[3] == 'C') return AudioContainer.FLAC;
            if (n >= 4 && h[0] == 'O' && h[1] == 'g' && h[2] == 'g' && h[3] == 'S') return AudioContainer.OGG;
            if (n >= 4 && h[0] == 'R' && h[1] == 'I' && h[2] == 'F' && h[3] == 'F') return AudioContainer.WAV;
            if (n >= 4 && h[0] == 'F' && h[1] == 'O' && h[2] == 'R' && h[3] == 'M') return AudioContainer.AIFF;
            if (n >= 3 && h[0] == 'I' && h[1] == 'D' && h[2] == '3') return AudioContainer.MP3;
            if (n >= 2 && (h[0] & 0xFF) == 0xFF && (h[1] & 0xE0) == 0xE0) return AudioContainer.AAC;
            if (n >= 8 && h[4] == 'f' && h[5] == 't' && h[6] == 'y' && h[7] == 'p') return AudioContainer.OTHER;
        } catch (Throwable ignored) {
        } finally {
            if (in != null) try { in.close(); } catch (Throwable ignored) {}
        }
        return AudioContainer.UNKNOWN;
    }
}