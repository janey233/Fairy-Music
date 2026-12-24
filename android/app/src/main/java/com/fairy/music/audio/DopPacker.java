package com.fairy.music.audio;

import com.fairy.music.audio.AudioModels.*;

/** DoP 封装：DSD64 -> 176.4kHz/24bit，DSD128 -> 352.8kHz/24bit，DSD256 -> 705.6kHz/24bit；低 16bit DSD + 高 8bit 0x05/0xFA 交替标记 */
final class DopPacker {
    private boolean markerA = true;
    void reset() { markerA = true; }
    static int outputRateFor(int dsdRate) { return dsdRate / 16; }

    /** 输入按帧交错 DSD 字节（每帧每声道 1 字节，count 必须是 2*channels 的整数倍）；输出 24bit little-endian PCM 字节 */
    int pack(byte[] input, int inputOffset, int inputCount, int channels, byte[] output, int outputOffset) {
        if (input == null || output == null) throw new NullPointerException();
        if (channels <= 0) throw new IllegalArgumentException("channels");
        int group = channels * 2;
        if (inputCount <= 0 || inputCount % group != 0) throw new IllegalArgumentException("DoP 输入长度必须是 2*channels 的整数倍");
        int dopFrames = inputCount / group;
        int outBytes = dopFrames * channels * 3;
        if (output.length - outputOffset < outBytes) throw new IllegalArgumentException("DoP 输出缓冲区不足");
        int src = inputOffset, dst = outputOffset;
        for (int f = 0; f < dopFrames; f++) {
            byte marker = markerA ? (byte) 0x05 : (byte) 0xFA;
            markerA = !markerA;
            for (int ch = 0; ch < channels; ch++) {
                output[dst++] = input[src + ch];
                output[dst++] = input[src + channels + ch];
                output[dst++] = marker;
            }
            src += group;
        }
        return outBytes;
    }
}