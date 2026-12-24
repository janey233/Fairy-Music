// Ogg Vorbis 独立轻量解码（NVorbis，纯托管 MIT；不依赖 FFmpeg/GStreamer）
using System;
using System.IO;
using NVorbis;

namespace FairyMusic.Audio
{
    internal sealed class VorbisCodecHandle : ICodecHandle
    {
        private readonly VorbisReader reader;
        private readonly AudioFormatInfo format;
        private readonly AudioMetadata metadata;
        private bool disposed;

        public VorbisCodecHandle(string path)
        {
            try
            {
                reader = new VorbisReader(path);
                if (reader.Channels <= 0 || reader.SampleRate <= 0)
                    throw new AudioException(AudioErrorCode.UnsupportedContainer, "Ogg Vorbis 音频参数无效");
                format = new AudioFormatInfo();
                format.Container = AudioContainer.Ogg;
                format.Codec = "Vorbis";
                format.SampleRate = reader.SampleRate;
                format.BitsPerSample = 24;
                format.Channels = reader.Channels;
                format.ChannelMask = reader.Channels == 1 ? 4 : (reader.Channels == 2 ? 3 : 0);
                format.IsDsd = false;
                format.SourceSampleFormat = SampleFormat.PcmS24;
                format.TotalFrames = reader.TotalSamples;
                format.DurationSeconds = reader.TotalTime.TotalSeconds;
                format.CanSeek = true;
                metadata = NativeFileUtil.BaseMetadata(path);
            }
            catch (DllNotFoundException) { throw new AudioException(AudioErrorCode.NoDecoder, "缺少 NVorbis.dll"); }
            catch (BadImageFormatException) { throw new AudioException(AudioErrorCode.NoDecoder, "NVorbis.dll 位数不匹配"); }
        }

        public AudioFormatInfo Format { get { return format; } }
        public AudioMetadata Metadata { get { return metadata; } }

        public int ReadPcm(byte[] buffer, int offset, int count)
        {
            if (disposed || reader == null) return 0;
            int channels = format.Channels;
            int frames = count / (channels * 3);
            if (frames <= 0) return 0;
            float[] floats = new float[frames * channels];
            int got = 0;
            while (got < floats.Length)
            {
                int n = reader.ReadSamples(floats, got, floats.Length - got);
                if (n <= 0) break;
                got += n;
            }
            int outFrames = got / channels;
            if (outFrames <= 0) return 0;
            int pos = offset;
            for (int i = 0; i < outFrames * channels; i++)
            {
                float v = floats[i];
                if (v > 1f) v = 1f; else if (v < -1f) v = -1f;
                int s = (int)Math.Round(v * 8388607.0);
                buffer[pos++] = (byte)(s & 0xFF);
                buffer[pos++] = (byte)((s >> 8) & 0xFF);
                buffer[pos++] = (byte)((s >> 16) & 0xFF);
            }
            return outFrames * channels * 3;
        }

        public bool SeekToFrame(long frameIndex)
        {
            if (disposed || reader == null) return false;
            if (frameIndex < 0) frameIndex = 0;
            try { reader.DecodedPosition = frameIndex; return true; }
            catch { return false; }
        }

        public void Dispose()
        {
            if (disposed) return; disposed = true;
            try { if (reader != null) reader.Dispose(); } catch { }
        }
    }

    internal sealed class VorbisCodecBinding : ICodecBinding
    {
        public string LibraryName { get { return "NVorbis (Ogg Vorbis)"; } }
        public string License { get { return "MIT"; } }
        public AudioContainer Container { get { return AudioContainer.Ogg; } }
        public ICodecHandle Open(string filePath, DecoderOptions options) { return new VorbisCodecHandle(filePath); }
    }
}