// PCM 音量缩放（用于 SonaAudio 新引擎输出）；支持 16/24/32bit 整数与 32bit float little-endian 交错 PCM
using System;
using NAudio.Wave;

namespace FairyMusic.Audio
{
    public static class PcmGain
    {
        public static void Apply(byte[] buffer, int offset, int count, WaveFormat format, float gain)
        {
            if (buffer == null || count <= 0 || format == null) return;
            int bits = format.BitsPerSample;
            int blockAlign = format.BlockAlign;
            if (blockAlign <= 0) blockAlign = Math.Max(1, format.Channels * Math.Max(1, bits / 8));
            int usable = count - (count % blockAlign);
            if (usable <= 0) return;
            bool isFloat = format.Encoding == WaveFormatEncoding.IeeeFloat;
            if (isFloat && bits == 32)
            {
                for (int i = offset; i + 3 < offset + usable; i += 4)
                {
                    float v = BitConverter.ToSingle(buffer, i) * gain;
                    byte[] b = BitConverter.GetBytes(v);
                    buffer[i] = b[0]; buffer[i + 1] = b[1]; buffer[i + 2] = b[2]; buffer[i + 3] = b[3];
                }
            }
            else if (bits == 16)
            {
                for (int i = offset; i + 1 < offset + usable; i += 2)
                {
                    short v = (short)(buffer[i] | (buffer[i + 1] << 8));
                    int s = (int)Math.Round(v * (double)gain);
                    if (s > 32767) s = 32767; else if (s < -32768) s = -32768;
                    buffer[i] = (byte)(s & 0xFF);
                    buffer[i + 1] = (byte)((s >> 8) & 0xFF);
                }
            }
            else if (bits == 24)
            {
                for (int i = offset; i + 2 < offset + usable; i += 3)
                {
                    int v = buffer[i] | (buffer[i + 1] << 8) | ((sbyte)buffer[i + 2] << 16);
                    int s = (int)Math.Round(v * (double)gain);
                    if (s > 8388607) s = 8388607; else if (s < -8388608) s = -8388608;
                    buffer[i] = (byte)(s & 0xFF);
                    buffer[i + 1] = (byte)((s >> 8) & 0xFF);
                    buffer[i + 2] = (byte)((s >> 16) & 0xFF);
                }
            }
            else if (bits == 32)
            {
                for (int i = offset; i + 3 < offset + usable; i += 4)
                {
                    int v = buffer[i] | (buffer[i + 1] << 8) | (buffer[i + 2] << 16) | (buffer[i + 3] << 24);
                    double d = v * (double)gain;
                    if (d > int.MaxValue) d = int.MaxValue; else if (d < int.MinValue) d = int.MinValue;
                    int s = (int)Math.Round(d);
                    buffer[i] = (byte)(s & 0xFF);
                    buffer[i + 1] = (byte)((s >> 8) & 0xFF);
                    buffer[i + 2] = (byte)((s >> 16) & 0xFF);
                    buffer[i + 3] = (byte)((s >> 24) & 0xFF);
                }
            }
        }
    }
}