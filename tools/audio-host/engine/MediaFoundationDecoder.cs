// Windows 平台原生解码器：Media Foundation（WAV/FLAC/MP3/AAC/AIFF，部分系统支持 ALAC）
// 不依赖 FFmpeg；失败时由 DecoderRegistry 自动尝试独立解码库兜底
using System;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using NAudio.Wave;

namespace FairyMusic.Audio
{
    public sealed class MediaFoundationDecoderFactory : IAudioDecoderFactory
    {
        public string Name { get { return "Windows Media Foundation"; } }
        public DecodeBackend Backend { get { return DecodeBackend.PlatformNative; } }

        public bool Supports(AudioContainer container)
        {
            return container == AudioContainer.Wav || container == AudioContainer.Flac ||
                   container == AudioContainer.Mp3 || container == AudioContainer.Aac ||
                   container == AudioContainer.Alac || container == AudioContainer.Aiff ||
                   container == AudioContainer.Other;
        }

        public IAudioDecoder Create() { return new MediaFoundationDecoder(); }
    }

    public sealed class MediaFoundationDecoder : IAudioDecoder
    {
        private MediaFoundationReader reader;
        private AudioFormatInfo format;
        private AudioMetadata metadata = new AudioMetadata();
        private string filePath = "";
        private long nextTimestampUs;
        private long sequence;

        public string Name { get { return "Media Foundation"; } }
        public DecodeBackend Backend { get { return DecodeBackend.PlatformNative; } }
        public AudioContainer Container { get { return format != null ? format.Container : AudioContainer.Unknown; } }
        public AudioFormatInfo Format { get { return format; } }
        public AudioMetadata Metadata { get { return metadata; } }
        public bool CanSeek { get { return reader != null; } }

        public Task<AudioSourceInfo> OpenAsync(string path, DecoderOptions options, CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            filePath = path;
            reader = new MediaFoundationReader(path, new MediaFoundationReader.MediaFoundationReaderSettings { RepositionInRead = true });
            WaveFormat wf = reader.WaveFormat;
            format = new AudioFormatInfo();
            format.Container = AudioFileProbe.Detect(path);
            format.Codec = "MediaFoundation";
            format.SampleRate = wf.SampleRate;
            format.BitsPerSample = wf.BitsPerSample;
            format.Channels = wf.Channels;
            format.ChannelMask = wf.Channels == 2 ? 3 : (wf.Channels == 1 ? 4 : 0);
            format.SourceSampleFormat = wf.BitsPerSample == 16 ? SampleFormat.PcmS16 : (wf.BitsPerSample == 24 ? SampleFormat.PcmS24 : SampleFormat.PcmS32);
            format.IsDsd = false;
            format.DsdRate = 0;
            format.TotalFrames = wf.BlockAlign > 0 ? reader.Length / wf.BlockAlign : 0;
            format.DurationSeconds = reader.TotalTime.TotalSeconds;
            format.Bitrate = wf.AverageBytesPerSecond * 8L;
            format.CanSeek = true;
            metadata = new AudioMetadata();
            metadata.Title = Path.GetFileNameWithoutExtension(path);
            nextTimestampUs = 0; sequence = 0;

            AudioSourceInfo info = new AudioSourceInfo();
            info.FilePath = path;
            try { info.FileSize = new FileInfo(path).Length; } catch { }
            info.Format = format;
            info.Metadata = metadata;
            info.DecoderName = Name;
            info.Backend = Backend;
            return Task.FromResult(info);
        }

        public Task<DecodedAudioChunk> ReadChunkAsync(CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            if (reader == null) return Task.FromResult<DecodedAudioChunk>(null);
            int block = reader.WaveFormat.BlockAlign > 0 ? reader.WaveFormat.BlockAlign : 4;
            int bytes = Math.Max(block * 1024, (reader.WaveFormat.AverageBytesPerSecond / 10) / block * block);
            byte[] buffer = new byte[bytes];
            int n = reader.Read(buffer, 0, buffer.Length);
            if (n <= 0) return Task.FromResult<DecodedAudioChunk>(null);
            DecodedAudioChunk chunk = new DecodedAudioChunk();
            chunk.Data = buffer;
            chunk.Offset = 0;
            chunk.Count = n;
            chunk.TimestampUs = nextTimestampUs;
            chunk.Sequence = sequence++;
            chunk.IsLast = false;
            chunk.IsDsd = false;
            chunk.Channels = reader.WaveFormat.Channels;
            chunk.SampleRate = reader.WaveFormat.SampleRate;
            chunk.BitsPerSample = reader.WaveFormat.BitsPerSample;
            int bytesPerSec = Math.Max(1, reader.WaveFormat.AverageBytesPerSecond);
            nextTimestampUs = reader.Position * 1000000L / bytesPerSec;
            return Task.FromResult(chunk);
        }

        public Task SeekAsync(long timestampUs, CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            if (reader == null) return Task.FromResult(0);
            long bytesPerSec = Math.Max(1, reader.WaveFormat.AverageBytesPerSecond);
            long pos = timestampUs * bytesPerSec / 1000000L;
            pos -= pos % reader.WaveFormat.BlockAlign;
            if (pos < 0) pos = 0;
            if (pos > reader.Length) pos = reader.Length;
            reader.Position = pos;
            nextTimestampUs = timestampUs;
            return Task.FromResult(0);
        }

        public void Dispose()
        {
            try { if (reader != null) reader.Dispose(); } catch { }
            reader = null;
        }
    }
}