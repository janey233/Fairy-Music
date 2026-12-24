// 音频输出抽象：把解码层与独占/直通输出层彻底分离
using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;

namespace FairyMusic.Audio
{
    public interface IAudioOutput : IDisposable
    {
        string Name { get; }
        bool IsExclusive { get; }
        AudioOutputFormat Format { get; }
        long PlayedFrames { get; }
        TimeSpan Latency { get; }
        event EventHandler<OutputStoppedEventArgs> Stopped;

        /// <summary>打开前校验 + 打开设备；不匹配时返回错误码而不是静默转换</summary>
        OutputOpenResult Open(DeviceCapabilities device, AudioOutputFormat format, OutputPreferences prefs);
        Task StartAsync(CancellationToken ct);
        Task WriteAsync(byte[] buffer, int offset, int count, CancellationToken ct);
        Task DrainAsync(CancellationToken ct);
        void Pause();
        void Resume();
        void SetVolume(float volume);
        Task StopAsync();
    }

    public interface IAudioOutputFactory
    {
        string Name { get; }
        IList<DeviceCapabilities> EnumerateDevices();
        IAudioOutput Create();
    }

    /// <summary>平台输出分支注册表；Windows 注册 WasapiOutputFactory，Android 侧对应 AudioTrack/AAudio 工厂</summary>
    public sealed class AudioOutputRegistry
    {
        private readonly List<IAudioOutputFactory> factories = new List<IAudioOutputFactory>();
        public void Register(IAudioOutputFactory factory) { if (factory != null) factories.Add(factory); }
        public IList<IAudioOutputFactory> Factories { get { return factories; } }

        public IList<DeviceCapabilities> EnumerateDevices()
        {
            List<DeviceCapabilities> all = new List<DeviceCapabilities>();
            for (int i = 0; i < factories.Count; i++)
            {
                IList<DeviceCapabilities> ds = factories[i].EnumerateDevices();
                for (int j = 0; j < ds.Count; j++) all.Add(ds[j]);
            }
            return all;
        }

        public IAudioOutputFactory FindFactoryFor(AudioOutputFormat format)
        {
            if (factories.Count > 0) return factories[0];
            return null;
        }
    }
}