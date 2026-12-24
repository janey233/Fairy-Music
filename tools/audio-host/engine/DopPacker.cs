// DoP (DSD over PCM) 封装器：DSD64 -> 176.4kHz/24bit，DSD128 -> 352.8kHz/24bit，DSD256 -> 705.6kHz/24bit
// 24bit 样本 = 低 16bit 两个连续 DSD 字节 + 高 8bit 交替标记 0x05 / 0xFA
using System;

namespace FairyMusic.Audio
{
    public sealed class DopPacker
    {
        private bool markerA = true;

        public void Reset() { markerA = true; }

        public static int OutputRateFor(int dsdRate) { return dsdRate / 16; }

        /// <summary>
        /// 输入：按帧交错的 DSD 原始字节（每帧每声道 1 字节，count 必须是 2*channels 的整数倍）
        /// 输出：24bit little-endian PCM 样本，每声道 3 字节，返回写入 output 的字节数
        /// </summary>
        public int Pack(byte[] input, int inputOffset, int inputCount, int channels, byte[] output, int outputOffset)
        {
            if (input == null || output == null) throw new ArgumentNullException();
            if (channels <= 0) throw new ArgumentOutOfRangeException("channels");
            int group = channels * 2;
            if (inputCount <= 0 || inputCount % group != 0)
                throw new ArgumentException("DoP 输入长度必须是 2*channels 的整数倍", "inputCount");
            int dopFrames = inputCount / group;
            int outBytes = dopFrames * channels * 3;
            if (output.Length - outputOffset < outBytes) throw new ArgumentException("DoP 输出缓冲区不足");
            int src = inputOffset;
            int dst = outputOffset;
            for (int f = 0; f < dopFrames; f++)
            {
                byte marker = markerA ? (byte)0x05 : (byte)0xFA;
                markerA = !markerA;
                for (int ch = 0; ch < channels; ch++)
                {
                    byte lo = input[src + ch];
                    byte mid = input[src + channels + ch];
                    output[dst++] = lo;
                    output[dst++] = mid;
                    output[dst++] = marker;
                }
                src += group;
            }
            return outBytes;
        }
    }
}