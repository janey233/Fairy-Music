package com.fairy.music.audio;

import com.fairy.music.audio.AudioModels.*;

/** DSD -> PCM 整数抽取：CIC 4 阶 / 差分延迟 1，抽取比 16/32/64；仅在设备不支持原生 DSD/DoP 时兜底，不做任意重采样 */
final class DsdPcmDecimator {
    private static final int STAGES = 4;
    private final int channels, ratio, bits;
    private final long[][] integrators, combs;
    private final double scale;
    private int bitPhase;

    DsdPcmDecimator(int channels, int ratio, int bits) {
        if (channels <= 0) throw new IllegalArgumentException("channels");
        if (ratio != 16 && ratio != 32 && ratio != 64) throw new IllegalArgumentException("ratio");
        if (bits != 16 && bits != 24 && bits != 32) throw new IllegalArgumentException("bits");
        this.channels = channels; this.ratio = ratio; this.bits = bits;
        integrators = new long[STAGES][channels];
        combs = new long[STAGES][channels];
        double gain = Math.pow(ratio, STAGES);
        double full = bits == 32 ? 2147483647.0 : (double) ((1L << (bits - 1)) - 1);
        scale = full / (gain * 0.5);
    }

    /** 输入按帧交错 DSD 字节（每帧每声道 1 字节，MSB 优先）；输出 little-endian PCM 字节 */
    byte[] process(byte[] input, int offset, int inputCount) {
        if (inputCount <= 0) return new byte[0];
        int frames = inputCount / channels;
        int outFrames = (bitPhase + frames * 8) / ratio;
        int bytesPerSample = bits / 8;
        byte[] output = new byte[outFrames * channels * bytesPerSample];
        int outPos = 0, p = offset;
        for (int f = 0; f < frames; f++) {
            for (int ch = 0; ch < channels; ch++) {
                byte b = input[p + ch];
                for (int bit = 7; bit >= 0; bit--) {
                    long x = ((b >> bit) & 1) != 0 ? 1L : -1L;
                    for (int s = 0; s < STAGES; s++) {
                        integrators[s][ch] += x;
                        x = integrators[s][ch];
                    }
                }
            }
            p += channels;
            bitPhase += 8;
            if (bitPhase >= ratio) {
                bitPhase -= ratio;
                for (int ch = 0; ch < channels; ch++) {
                    long combIn = integrators[STAGES - 1][ch];
                    for (int s = 0; s < STAGES; s++) {
                        long prev = combs[s][ch];
                        combs[s][ch] = combIn;
                        combIn = combIn - prev;
                    }
                    outPos = writeSample(output, outPos, combIn * scale);
                }
            }
        }
        return output;
    }

    private int writeSample(byte[] buffer, int pos, double sample) {
        long max = (1L << (bits - 1)) - 1, min = -(1L << (bits - 1));
        long v = Math.round(sample);
        if (v > max) v = max; else if (v < min) v = min;
        buffer[pos++] = (byte) (v & 0xFF);
        buffer[pos++] = (byte) ((v >> 8) & 0xFF);
        if (bits == 16) return pos;
        buffer[pos++] = (byte) ((v >> 16) & 0xFF);
        if (bits == 24) return pos;
        buffer[pos++] = (byte) ((v >> 24) & 0xFF);
        return pos;
    }
}