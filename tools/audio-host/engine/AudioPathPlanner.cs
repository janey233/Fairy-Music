// 直通判定与独占输出前置校验的纯逻辑层（不依赖具体设备 API，便于单测与双端复用）
using System;
using System.Collections.Generic;

namespace FairyMusic.Audio
{
    public static class AudioPathPlanner
    {
        public const int DopMarkerA = 0x05;
        public const int DopMarkerB = 0xFA;

        public static AudioPathDecision Decide(AudioFormatInfo source, DeviceCapabilities caps, OutputPreferences prefs)
        {
            AudioPathDecision d = new AudioPathDecision();
            if (source == null || caps == null) { d.Error = AudioErrorCode.InternalError; d.Reason = "缺少音源或设备能力"; return d; }
            if (prefs == null) prefs = new OutputPreferences();
            AudioFormatInfo src = source.Clone();

            if (src.IsDsd)
            {
                int channels = src.Channels <= 0 ? 2 : src.Channels;
                int dsdRate = src.DsdRate > 0 ? src.DsdRate : src.SampleRate;

                // 1) 原生 DSD 流直通：只有后端明确声明支持原生 DSD（如 ASIO DSD / 厂商 USB 驱动）
                if (prefs.AllowNativeDsd && caps.SupportsNativeDsd && caps.SupportsNativeDsdRate(dsdRate))
                {
                    d.Possible = true;
                    d.Path = OutputPath.NativeDsdStream;
                    d.TargetFormat = src.Clone();
                    d.TargetFormat.IsDsd = true; d.TargetFormat.DsdRate = dsdRate; d.TargetFormat.SampleRate = dsdRate;
                    d.OutputFormat = AudioOutputFormat.ForNativeDsd(dsdRate, channels, caps.SupportsExclusive, (long)(src.DurationSeconds * dsdRate));
                    d.Reason = "设备声明支持原生 DSD 直通";
                    d.FallbackPlan = "Dop,PcmBitExact";
                    return d;
                }

                // 2) DoP 封装直通：DSD64=176.4k/24bit，DSD128=352.8k/24bit，DSD256=705.6k/24bit
                int dopRate = dsdRate / 16;
                bool dopFormatOk = caps.SupportsExclusive && caps.SupportsPcm(dopRate, 24, channels) && caps.SupportsDopRate(dopRate);
                if (prefs.AllowDop && dopFormatOk)
                {
                    d.Possible = true;
                    d.Path = OutputPath.Dop;
                    d.TargetFormat = src.Clone();
                    d.TargetFormat.DsdRate = dsdRate;
                    d.OutputFormat = AudioOutputFormat.ForDop(dsdRate, channels, true, (long)(src.DurationSeconds * dopRate));
                    d.Reason = "设备独占支持 " + dopRate + "Hz/24bit，可走 DoP 直通";
                    d.FallbackPlan = "PcmBitExact";
                    return d;
                }

                // 3) 设备不支持直通：DSD -> PCM，只用整数倍抽取（16x / 32x / 64x），不进行任意重采样
                if (prefs.AllowPcmFallback)
                {
                    int[] ratios = new int[] { 16, 32, 64 };
                    int[] bitPrefs = new int[] { 24, 32, 16 };
                    for (int ri = 0; ri < ratios.Length; ri++)
                    {
                        int pcmRate = dsdRate / ratios[ri];
                        if (pcmRate < 44100) continue;
                        for (int bi = 0; bi < bitPrefs.Length; bi++)
                        {
                            int pcmBits = bitPrefs[bi];
                            bool exclusiveOk = prefs.PreferExclusive && caps.SupportsExclusive && caps.SupportsPcm(pcmRate, pcmBits, channels);
                            bool dsdSharedOk = caps.SharedAcceptsAnyPcm
                                || (!caps.MixIsFloat && pcmRate == caps.MixSampleRate && pcmBits == caps.MixBitsPerSample && channels == caps.MixChannels)
                                || (caps.SupportsBitExactShared && caps.SupportsPcm(pcmRate, pcmBits, channels));
                            if (!exclusiveOk && !dsdSharedOk) continue;
                            AudioFormatInfo target = src.Clone();
                            target.IsDsd = false;
                            target.SampleRate = pcmRate;
                            target.BitsPerSample = pcmBits;
                            target.SourceSampleFormat = pcmBits == 16 ? SampleFormat.PcmS16 : (pcmBits == 24 ? SampleFormat.PcmS24 : SampleFormat.PcmS32);
                            target.DsdRate = dsdRate;
                            d.Possible = true;
                            d.Path = OutputPath.PcmBitExact;
                            d.TargetFormat = target;
                            d.OutputFormat = AudioOutputFormat.ForPcm(pcmRate, pcmBits, channels, target.ChannelMask, exclusiveOk, (long)(src.DurationSeconds * pcmRate));
                            d.OutputFormat.DsdRate = 0;
                            d.Reason = exclusiveOk
                                ? "设备不支持 DSD 直通，按 " + ratios[ri] + "x 整数抽取为 PCM（无重采样）"
                                : "设备不支持 DSD 直通，按 " + ratios[ri] + "x 整数抽取为 PCM，共享模式交给系统混音";
                            d.FallbackPlan = "PcmResampled";
                            return d;
                        }
                    }
                }

                // 4) 用户显式允许重采样才兜底到设备混音格式
                if (prefs.AllowResample)
                {
                    d.Possible = true;
                    d.Path = OutputPath.PcmResampled;
                    AudioFormatInfo target = src.Clone();
                    target.IsDsd = false;
                    target.SampleRate = caps.MixSampleRate;
                    target.BitsPerSample = caps.MixBitsPerSample;
                    target.Channels = caps.MixChannels;
                    target.SourceSampleFormat = caps.MixBitsPerSample == 16 ? SampleFormat.PcmS16 : (caps.MixBitsPerSample == 24 ? SampleFormat.PcmS24 : SampleFormat.PcmS32);
                    d.TargetFormat = target;
                    d.OutputFormat = AudioOutputFormat.ForPcm(caps.MixSampleRate, caps.MixBitsPerSample, caps.MixChannels, target.ChannelMask, false, 0);
                    d.OutputFormat.Path = OutputPath.PcmResampled;
                    d.RequiresResample = true;
                    d.Reason = "设备不支持 DSD 直通或整数抽取 PCM，用户已允许重采样";
                    return d;
                }

                d.Possible = false;
                d.Error = AudioErrorCode.NoCompatiblePath;
                d.Reason = "设备不支持原生 DSD/DoP，也不支持 44.1k 家族整数抽取 PCM；未开启重采样";
                return d;
            }

            // PCM 源：全部走 bit-exact，不做无必要的格式转换/重采样
            int rate = src.SampleRate;
            int bits = src.BitsPerSample;
            int ch = src.Channels <= 0 ? 2 : src.Channels;

            if (prefs.PreferExclusive && caps.SupportsExclusive && caps.SupportsPcm(rate, bits, ch))
            {
                d.Possible = true;
                d.Path = OutputPath.PcmBitExact;
                d.TargetFormat = src.Clone();
                d.OutputFormat = AudioOutputFormat.ForPcm(rate, bits, ch, src.ChannelMask, true, src.TotalFrames);
                d.Reason = "独占模式支持源采样率/位深/声道，PCM 直通";
                d.FallbackPlan = "SharedMix";
                return d;
            }

            // 共享模式：与系统混音格式完全一致、后端可接收源格式直出（Android AudioTrack），
// 或 Windows WASAPI 共享模式 AUTO_CONVERTPCM 交给系统音频引擎混音（应用层不重采样）
            bool sharedOk = (!caps.MixIsFloat && rate == caps.MixSampleRate && bits == caps.MixBitsPerSample && ch == caps.MixChannels)
                || (caps.SupportsBitExactShared && caps.SupportsPcm(rate, bits, ch))
                || caps.SharedAcceptsAnyPcm;
            if (sharedOk)
            {
                d.Possible = true;
                d.Path = OutputPath.PcmBitExact;
                d.TargetFormat = src.Clone();
                d.OutputFormat = AudioOutputFormat.ForPcm(rate, bits, ch, src.ChannelMask, false, src.TotalFrames);
                d.Reason = caps.SharedAcceptsAnyPcm ? "共享 PCM 直出（系统音频引擎混音，应用层不重采样）" : "共享 PCM 直出（应用层不重采样）";
                d.FallbackPlan = prefs.AllowResample ? "PcmResampled" : "";
                return d;
            }

            if (prefs.AllowResample)
            {
                d.Possible = true;
                d.Path = OutputPath.PcmResampled;
                AudioFormatInfo target = src.Clone();
                target.SampleRate = caps.MixSampleRate;
                target.BitsPerSample = caps.MixBitsPerSample;
                target.Channels = caps.MixChannels;
                target.SourceSampleFormat = caps.MixBitsPerSample == 16 ? SampleFormat.PcmS16 : (caps.MixBitsPerSample == 24 ? SampleFormat.PcmS24 : SampleFormat.PcmS32);
                d.TargetFormat = target;
                d.OutputFormat = AudioOutputFormat.ForPcm(caps.MixSampleRate, caps.MixBitsPerSample, caps.MixChannels, target.ChannelMask, false, src.TotalFrames);
                d.OutputFormat.Path = OutputPath.PcmResampled;
                d.RequiresResample = true;
                d.Reason = "设备不支持源 PCM 精确格式，用户已允许重采样到混音格式";
                return d;
            }

            d.Possible = false;
            d.Error = AudioErrorCode.FormatUnsupported;
            d.Reason = "设备不支持 " + rate + "Hz/" + bits + "bit/" + ch + "ch，且未开启重采样";
            return d;
        }

        public static OutputPath NextFallback(OutputPath current, OutputPreferences prefs)
        {
            if (current == OutputPath.NativeDsdStream && prefs.AllowDop) return OutputPath.Dop;
            if (current == OutputPath.NativeDsdStream) return prefs.AllowPcmFallback ? OutputPath.PcmBitExact : OutputPath.NativeDsdStream;
            if (current == OutputPath.Dop && prefs.AllowPcmFallback) return OutputPath.PcmBitExact;
            if (current == OutputPath.PcmBitExact && prefs.AllowResample) return OutputPath.PcmResampled;
            return current;
        }
    }
}