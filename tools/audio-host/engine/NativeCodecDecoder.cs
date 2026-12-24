// 独立轻量开源解码库的统一桥接层（DSF/DFF/APE/WavPack/ALAC/Ogg/Opus 等平台原生不支持的格式）
// 设计：C# 侧只定义 ICodedHandle/ICodecBinding，具体 P/Invoke 或 C++/CLI 封装按平台在独立文件中实现；
// 未加载对应 native 库时明确抛出 NoDecoder，由 DecoderRegistry 继续尝试后续解码器，不会静默失败。
using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;

namespace FairyMusic.Audio
{
    public interface ICodecHandle : IDisposable
    {
        AudioFormatInfo Format { get; }
        AudioMetadata Metadata { get; }
        int ReadPcm(byte[] buffer, int offset, int count);
        bool SeekToFrame(long frameIndex);
    }

    public interface ICodecBinding
    {
        string LibraryName { get; }
        string License { get; }
        AudioContainer Container { get; }
        /// <summary>打开文件；native 库缺失应抛 AudioException(NoDecoder)</summary>
        ICodecHandle Open(string filePath, DecoderOptions options);
    }

    public static class NativeCodecRegistry
    {
        private static readonly Dictionary<AudioContainer, List<ICodecBinding>> bindings =
            new Dictionary<AudioContainer, List<ICodecBinding>>();

        public static void Register(ICodecBinding binding)
        {
            if (binding == null) return;
            List<ICodecBinding> list;
            if (!bindings.TryGetValue(binding.Container, out list)) { list = new List<ICodecBinding>(); bindings[binding.Container] = list; }
            list.Add(binding);
        }

        public static void Clear() { bindings.Clear(); }

        public static IList<ICodecBinding> Resolve(AudioContainer container)
        {
            List<ICodecBinding> list;
            if (bindings.TryGetValue(container, out list)) return list;
            return new List<ICodecBinding>();
        }
    }

    /// <summary>通用独立解码器：把 native 句柄适配为 IAudioDecoder，分块读取、异步隔离、可定位</summary>
    public sealed class NativeCodecDecoder : IAudioDecoder
    {
        private readonly ICodecBinding binding;
        private ICodecHandle handle;
        private AudioFormatInfo format;
        private AudioMetadata metadata = new AudioMetadata();
        private long nextTimestampUs;
        private long sequence;
        private bool isDsd;

        public NativeCodecDecoder(ICodecBinding binding) { this.binding = binding; }
        public string Name { get { return binding.LibraryName; } }
        public DecodeBackend Backend { get { return DecodeBackend.Dedicated; } }
        public AudioContainer Container { get { return binding.Container; } }
        public AudioFormatInfo Format { get { return format; } }
        public AudioMetadata Metadata { get { return metadata; } }
        public bool CanSeek { get { return handle != null; } }

        public Task<AudioSourceInfo> OpenAsync(string filePath, DecoderOptions options, CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            handle = binding.Open(filePath, options ?? new DecoderOptions());
            if (handle == null) throw new AudioException(AudioErrorCode.NoDecoder, "独立解码库未返回有效句柄：" + binding.LibraryName);
            format = handle.Format.Clone();
            metadata = handle.Metadata ?? new AudioMetadata();
            isDsd = format.IsDsd;
            nextTimestampUs = 0; sequence = 0;
            AudioSourceInfo info = new AudioSourceInfo();
            info.FilePath = filePath;
            info.Format = format;
            info.Metadata = metadata;
            info.DecoderName = Name;
            info.Backend = Backend;
            return Task.FromResult(info);
        }

        public Task<DecodedAudioChunk> ReadChunkAsync(CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            if (handle == null) return Task.FromResult<DecodedAudioChunk>(null);
            int channels = Math.Max(1, format.Channels);
            // DSD 帧：每声道 1 字节；PCM 帧：每声道 BytesPerSample 字节；每次读取约 0.1s，且按帧对齐
            int bytesPerFrame = isDsd ? channels : channels * Math.Max(1, format.BytesPerSample);
            int targetFrames = isDsd ? Math.Max(4096, (format.DsdRate > 0 ? format.DsdRate : 2822400) / 80)
                                      : Math.Max(1024, format.SampleRate / 10);
            int bytes = Math.Max(bytesPerFrame, targetFrames * bytesPerFrame);
            byte[] buffer = new byte[bytes];
            int n = handle.ReadPcm(buffer, 0, buffer.Length);
            if (n <= 0) return Task.FromResult<DecodedAudioChunk>(null);
            n -= n % bytesPerFrame;
            DecodedAudioChunk chunk = new DecodedAudioChunk();
            chunk.Data = buffer; chunk.Offset = 0; chunk.Count = n;
            chunk.TimestampUs = nextTimestampUs; chunk.Sequence = sequence++;
            chunk.IsDsd = isDsd; chunk.Channels = channels;
            chunk.SampleRate = isDsd ? format.DsdRate : format.SampleRate;
            chunk.BitsPerSample = format.BitsPerSample;
            chunk.IsLast = (format.TotalFrames > 0 && (nextTimestampUs >= (long)(format.DurationSeconds * 1000000.0)));
            double seconds = isDsd ? (double)(n / channels) * 8.0 / Math.Max(1, format.DsdRate)
                                   : (double)(n / bytesPerFrame) / Math.Max(1, format.SampleRate);
            nextTimestampUs += (long)(seconds * 1000000.0);
            return Task.FromResult(chunk);
        }

        public Task SeekAsync(long timestampUs, CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            if (handle == null) return Task.FromResult(0);
            long frame = isDsd
                ? (long)((double)timestampUs / 1000000.0 * format.DsdRate / 8.0)
                : (long)((double)timestampUs / 1000000.0 * format.SampleRate);
            handle.SeekToFrame(frame);
            nextTimestampUs = timestampUs;
            return Task.FromResult(0);
        }

        public void Dispose()
        {
            try { if (handle != null) handle.Dispose(); } catch { }
            handle = null;
        }
    }

    public sealed class DedicatedDecoderFactory : IAudioDecoderFactory
    {
        private readonly AudioContainer container;
        private readonly string displayName;
        public DedicatedDecoderFactory(AudioContainer container, string displayName) { this.container = container; this.displayName = displayName; }
        public string Name { get { return displayName; } }
        public DecodeBackend Backend { get { return DecodeBackend.Dedicated; } }
        public bool Supports(AudioContainer c) { return c == container; }
        public IAudioDecoder Create() { return new NativeCodecDecoder(new RegistryCodecBinding(container, displayName)); }
    }

    /// <summary>把 NativeCodecRegistry 中注册的 binding 适配为可变工厂使用的 binding 代理</summary>
    internal sealed class RegistryCodecBinding : ICodecBinding
    {
        private readonly AudioContainer container;
        private readonly string name;
        public RegistryCodecBinding(AudioContainer container, string name) { this.container = container; this.name = name; }
        public string LibraryName { get { return name; } }
        public string License { get { return ""; } }
        public AudioContainer Container { get { return container; } }
        public ICodecHandle Open(string filePath, DecoderOptions options)
        {
            IList<ICodecBinding> list = NativeCodecRegistry.Resolve(container);
            Exception last = null;
            for (int i = 0; i < list.Count; i++)
            {
                try
                {
                    ICodecHandle h = list[i].Open(filePath, options);
                    if (h != null) return h;
                }
                catch (Exception ex) { last = ex; }
            }
            throw new AudioException(AudioErrorCode.NoDecoder,
                "未找到可用的 " + container + " 独立解码库（" + name + "）" + (last != null ? "：" + last.Message : ""), last);
        }
    }

    /// <summary>默认引擎注册：平台原生 MF 优先，独立库兜底所有母带与额外格式</summary>
    public static class DefaultCodecSetup
    {
        public static DecoderRegistry CreateRegistry()
        {
            NativeCodecRegistry.Clear();
            NativeCodecRegistry.Register(new DsdCodecBinding(AudioContainer.Dsf, "DSF DSD 解复用"));
            NativeCodecRegistry.Register(new DsdCodecBinding(AudioContainer.Dff, "DFF DSD 解复用"));
            NativeCodecRegistry.Register(new ApeCodecBinding());
            NativeCodecRegistry.Register(new WavPackCodecBinding());
            NativeCodecRegistry.Register(new AlacCodecBinding(AudioContainer.Alac));
            NativeCodecRegistry.Register(new VorbisCodecBinding());
            NativeCodecRegistry.Register(new AlacCodecBinding(AudioContainer.Aac));

            DecoderRegistry r = new DecoderRegistry();
            r.Register(new MediaFoundationDecoderFactory());
            r.Register(new DedicatedDecoderFactory(AudioContainer.Dsf, "DSF DSD 解复用"));
            r.Register(new DedicatedDecoderFactory(AudioContainer.Dff, "DFF DSD 解复用"));
            r.Register(new DedicatedDecoderFactory(AudioContainer.Ape, "Monkey's Audio (MAC SDK)"));
            r.Register(new DedicatedDecoderFactory(AudioContainer.WavPack, "libwavpack"));
            r.Register(new DedicatedDecoderFactory(AudioContainer.Alac, "Apple ALAC"));
            r.Register(new DedicatedDecoderFactory(AudioContainer.Aac, "Apple ALAC"));
            r.Register(new DedicatedDecoderFactory(AudioContainer.Ogg, "libvorbis"));
            r.Register(new DedicatedDecoderFactory(AudioContainer.Opus, "libopus"));
            r.Register(new DedicatedDecoderFactory(AudioContainer.Other, "libgme / 通用兜底"));
            return r;
        }
    }
}