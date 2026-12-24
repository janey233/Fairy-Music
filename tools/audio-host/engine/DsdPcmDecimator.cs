// DSD -> PCM 整数抽取（CIC 4 阶 / 差分延迟 1，抽取比 16/32/64）
// 仅在设备不支持原生 DSD / DoP 时由 AudioPathPlanner 选用；不进行任意采样率重采样
using System;

namespace FairyMusic.Audio
{
    public sealed class DsdPcmDecimator
    {
        private const int Stages = 4;
        private readonly int channels;
        private readonly int ratio;   // 以 DSD bit 为单位：16/32/64
        private readonly int bits;
        private readonly long[,] integrators;
        private readonly long[,] combs;
        private readonly double scale;
        private int bitPhase;        // 当前已积累的 DSD bit 数（每声道）

        public DsdPcmDecimator(int channels, int ratio, int bits)
        {
            if (channels <= 0) throw new ArgumentOutOfRangeException("channels");
            if (ratio != 16 && ratio != 32 && ratio != 64) throw new ArgumentOutOfRangeException("ratio");
            if (bits != 16 && bits != 24 && bits != 32) throw new ArgumentOutOfRangeException("bits");
            this.channels = channels; this.ratio = ratio; this.bits = bits;
            integrators = new long[Stages, channels];
            combs = new long[Stages, channels];
            double gain = Math.Pow(ratio, Stages);
            double full = bits == 32 ? 2147483647.0 : (double)((1L << (bits - 1)) - 1);
            // DSD 0dBFS 调制指数约 50%，CIC 输出摆幅约为 gain/2；按 0.5 归一到满刻度
            scale = full / (gain * 0.5);
        }

        /// <summary>输入：按帧交错的 DSD 字节（每声道 1 字节/帧，MSB 优先）；输出：little-endian PCM 字节</summary>
        public byte[] Process(byte[] input, int offset, int inputCount)
        {
            if (inputCount <= 0) return new byte[0];
            int frames = inputCount / channels;
            int outFrames = (bitPhase + frames * 8) / ratio;
            int bytesPerSample = bits / 8;
            byte[] output = new byte[outFrames * channels * bytesPerSample];
            int outPos = 0;
            int p = offset;
            for (int f = 0; f < frames; f++)
            {
                for (int ch = 0; ch < channels; ch++)
                {
                    byte b = input[p + ch];
                    for (int bit = 7; bit >= 0; bit--)
                    {
                        long x = ((b >> bit) & 1) != 0 ? 1L : -1L;
                        for (int s = 0; s < Stages; s++)
                        {
                            integrators[s, ch] += x;
                            x = integrators[s, ch];
                        }
                    }
                }
                p += channels;
                bitPhase += 8;
                if (bitPhase >= ratio)
                {
                    bitPhase -= ratio;
                    for (int ch = 0; ch < channels; ch++)
                    {
                        long combIn = integrators[Stages - 1, ch];
                        for (int s = 0; s < Stages; s++)
                        {
                            long prev = combs[s, ch];
                            combs[s, ch] = combIn;
                            combIn = combIn - prev;
                        }
                        double sample = combIn * scale;
                        WriteSample(output, ref outPos, sample, bits);
                    }
                }
            }
            return output;
        }

        private static void WriteSample(byte[] buffer, ref int pos, double sample, int bits)
        {
            long max = (1L << (bits - 1)) - 1;
            long min = -(1L << (bits - 1));
            long v = (long)Math.Round(sample);
            if (v > max) v = max; else if (v < min) v = min;
            buffer[pos++] = (byte)(v & 0xFF);
            buffer[pos++] = (byte)((v >> 8) & 0xFF);
            if (bits == 16) return;
            buffer[pos++] = (byte)((v >> 16) & 0xFF);
            if (bits == 24) return;
            buffer[pos++] = (byte)((v >> 24) & 0xFF);
        }
    }
}