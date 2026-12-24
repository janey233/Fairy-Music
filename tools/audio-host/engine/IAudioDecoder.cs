// 统一解码器抽象：上层只操作 IAudioDecoder，不感知底层是 Media Foundation 还是独立解码库
using System;
using System.Collections.Generic;
using System.IO;
using System.Threading;
using System.Threading.Tasks;

namespace FairyMusic.Audio
{
    public interface IAudioDecoder : IDisposable
    {
        string Name { get; }
        DecodeBackend Backend { get; }
        AudioContainer Container { get; }
        AudioFormatInfo Format { get; }
        AudioMetadata Metadata { get; }
        bool CanSeek { get; }

        /// <summary>打开文件并完成头部探测/元数据读取，不开始解码</summary>
        Task<AudioSourceInfo> OpenAsync(string filePath, DecoderOptions options, CancellationToken ct);

        /// <summary>读取下一块原始音频。PCM 输出交错采样；DSD 输出每帧每声道 1 字节（按帧交错，由 DSD 解复用器整理）</summary>
        Task<DecodedAudioChunk> ReadChunkAsync(CancellationToken ct);

        Task SeekAsync(long timestampUs, CancellationToken ct);
    }

    public interface IAudioDecoderFactory
    {
        string Name { get; }
        DecodeBackend Backend { get; }
        bool Supports(AudioContainer container);
        IAudioDecoder Create();
    }

    /// <summary>扩展名 + 魔数探测；只做轻量识别，具体格式仍由解码器打开时确认</summary>
    public static class AudioFileProbe
    {
        public static AudioContainer Detect(string path)
        {
            string ext = Path.GetExtension(path ?? "").ToLowerInvariant();
            if (ext == ".dsf") return AudioContainer.Dsf;
            if (ext == ".dff") return AudioContainer.Dff;
            if (ext == ".ape") return AudioContainer.Ape;
            if (ext == ".wv") return AudioContainer.WavPack;
            if (ext == ".flac") return AudioContainer.Flac;
            if (ext == ".wav" || ext == ".wave") return AudioContainer.Wav;
            if (ext == ".alac") return AudioContainer.Alac;
            if (ext == ".m4a" || ext == ".aac") return AudioContainer.Aac;
            if (ext == ".mp3") return AudioContainer.Mp3;
            if (ext == ".ogg" || ext == ".oga") return AudioContainer.Ogg;
            if (ext == ".opus") return AudioContainer.Opus;
            if (ext == ".aif" || ext == ".aiff") return AudioContainer.Aiff;
            if (ext == ".mka" || ext == ".mkv") return AudioContainer.Other;

            try
            {
                using (FileStream fs = File.OpenRead(path))
                {
                    byte[] b = new byte[12];
                    int n = fs.Read(b, 0, b.Length);
                    if (n >= 4)
                    {
                        string tag = System.Text.Encoding.ASCII.GetString(b, 0, 4);
                        if (tag == "fLaC") return AudioContainer.Flac;
                        if (tag == "DSD ") return AudioContainer.Dsf;
                        if (tag == "FRM8") return AudioContainer.Dff;
                        if (tag == "wvpk") return AudioContainer.WavPack;
                        if (tag == "MAC ") return AudioContainer.Ape;
                        if (tag == "OggS") return AudioContainer.Ogg;
                        if (tag == "RIFF") return AudioContainer.Wav;
                    }
                }
            }
            catch { }
            return AudioContainer.Unknown;
        }
    }

    /// <summary>按优先级尝试解码器：平台原生在前，独立轻量库兜底；打开失败自动尝试下一个</summary>
    public sealed class DecoderRegistry
    {
        private readonly Dictionary<AudioContainer, List<IAudioDecoderFactory>> map =
            new Dictionary<AudioContainer, List<IAudioDecoderFactory>>();

        public void Register(IAudioDecoderFactory factory)
        {
            foreach (AudioContainer c in Enum.GetValues(typeof(AudioContainer)))
            {
                if (!factory.Supports(c)) continue;
                List<IAudioDecoderFactory> list;
                if (!map.TryGetValue(c, out list)) { list = new List<IAudioDecoderFactory>(); map[c] = list; }
                list.Add(factory);
            }
        }

        public IList<IAudioDecoderFactory> Resolve(AudioContainer container)
        {
            List<IAudioDecoderFactory> list;
            if (map.TryGetValue(container, out list))
            {
                List<IAudioDecoderFactory> sorted = new List<IAudioDecoderFactory>(list);
                sorted.Sort(delegate (IAudioDecoderFactory a, IAudioDecoderFactory b)
                {
                    return ((int)a.Backend).CompareTo((int)b.Backend);
                });
                return sorted;
            }
            return new List<IAudioDecoderFactory>();
        }

        public async Task<IAudioDecoder> OpenAsync(string filePath, DecoderOptions options, CancellationToken ct)
        {
            if (options == null) options = new DecoderOptions();
            AudioContainer kind = AudioFileProbe.Detect(filePath);
            IList<IAudioDecoderFactory> factories = Resolve(kind);
            if (factories.Count == 0)
                throw new AudioException(AudioErrorCode.NoDecoder, "没有可用的解码器：" + kind);
            Exception last = null;
            foreach (IAudioDecoderFactory factory in factories)
            {
                IAudioDecoder decoder = factory.Create();
                try
                {
                    await decoder.OpenAsync(filePath, options, ct).ConfigureAwait(false);
                    return decoder;
                }
                catch (OperationCanceledException) { decoder.Dispose(); throw; }
                catch (Exception ex)
                {
                    last = ex;
                    decoder.Dispose();
                    if (!options.PreferPlatformNative && factory.Backend == DecodeBackend.PlatformNative) continue;
                }
            }
            throw new AudioException(AudioErrorCode.DecodeFailed,
                "所有解码器均无法打开该文件：" + ((last != null) ? last.Message : "unknown"), last);
        }
    }
}