package com.fairy.music.audio;

import com.fairy.music.audio.AudioModels.*;

/** 直通判定 / 独占前置校验的纯逻辑层（与 Windows C# AudioPathPlanner 保持同一套规则） */
final class AudioPathPlanner {
    private AudioPathPlanner() {}

    static AudioPathDecision decide(AudioFormatInfo source, DeviceCapabilities caps, OutputPreferences prefs) {
        AudioPathDecision d = new AudioPathDecision();
        if (source == null || caps == null) { d.error = AudioErrorCode.INTERNAL_ERROR; d.reason = "缺少音源或设备能力"; return d; }
        if (prefs == null) prefs = new OutputPreferences();
        AudioFormatInfo src = source.clone();

        if (src.isDsd) {
            int channels = src.channels <= 0 ? 2 : src.channels;
            int dsdRate = src.dsdRate > 0 ? src.dsdRate : src.sampleRate;

            // 1) 原生 DSD 流直通（Android 公共 API 不提供；仅厂商/自定义 HAL 声明能力时启用）
            if (prefs.allowNativeDsd && caps.supportsNativeDsd && caps.supportsNativeDsdRate(dsdRate)) {
                d.possible = true; d.path = OutputPath.NATIVE_DSD_STREAM;
                d.targetFormat = src.clone();
                d.outputFormat = AudioOutputFormat.forNativeDsd(dsdRate, channels, caps.supportsExclusive, (long) (src.durationSeconds * dsdRate));
                d.reason = "设备声明支持原生 DSD 直通";
                d.fallbackPlan = "DOP,PCM_BIT_EXACT";
                return d;
            }

            // 2) DoP 封装直通：需要独占 + 24bit PCM（Android 需 API 31+ 的 ENCODING_PCM_24BIT_PACKED）
            int dopRate = dsdRate / 16;
            boolean dopOk = caps.supportsExclusive && caps.supportsPcm(dopRate, 24, channels) && caps.supportsDopRate(dopRate);
            if (prefs.allowDop && dopOk) {
                d.possible = true; d.path = OutputPath.DOP;
                d.targetFormat = src.clone(); d.targetFormat.dsdRate = dsdRate;
                d.outputFormat = AudioOutputFormat.forDop(dsdRate, channels, true, (long) (src.durationSeconds * dopRate));
                d.reason = "设备独占支持 " + dopRate + "Hz/24bit，可走 DoP 直通";
                d.fallbackPlan = "PCM_BIT_EXACT";
                return d;
            }

            // 3) 设备不支持直通：DSD -> PCM 仅 16x/32x/64x 整数抽取，不任意重采样
            if (prefs.allowPcmFallback) {
                int[] ratios = {16, 32, 64};
                int[] bitPrefs = {24, 16, 32};
                for (int r : ratios) {
                    int pcmRate = dsdRate / r;
                    if (pcmRate < 44100) continue;
                    for (int pcmBits : bitPrefs) {
                        if (!caps.supportsPcm(pcmRate, pcmBits, channels)) continue;
                        AudioFormatInfo target = src.clone();
                        target.isDsd = false; target.sampleRate = pcmRate; target.bitsPerSample = pcmBits;
                        target.sourceSampleFormat = pcmBits == 16 ? SampleFormat.PCM_S16 : (pcmBits == 24 ? SampleFormat.PCM_S24 : SampleFormat.PCM_S32);
                        target.dsdRate = dsdRate;
                        d.possible = true; d.path = OutputPath.PCM_BIT_EXACT;
                        d.targetFormat = target;
                        d.outputFormat = AudioOutputFormat.forPcm(pcmRate, pcmBits, channels, target.channelMask, prefs.preferExclusive && caps.supportsExclusive, (long) (src.durationSeconds * pcmRate));
                        d.reason = "设备不支持 DSD 直通，按 " + r + "x 整数抽取为 PCM（无重采样）";
                        d.fallbackPlan = "PCM_RESAMPLED";
                        return d;
                    }
                }
            }

            // 4) 用户显式允许重采样才兜底
            if (prefs.allowResample) {
                d.possible = true; d.path = OutputPath.PCM_RESAMPLED;
                AudioFormatInfo target = src.clone();
                target.isDsd = false; target.sampleRate = caps.mixSampleRate; target.bitsPerSample = caps.mixBitsPerSample; target.channels = caps.mixChannels;
                target.sourceSampleFormat = caps.mixBitsPerSample == 16 ? SampleFormat.PCM_S16 : (caps.mixBitsPerSample == 24 ? SampleFormat.PCM_S24 : SampleFormat.PCM_S32);
                d.targetFormat = target;
                d.outputFormat = AudioOutputFormat.forPcm(caps.mixSampleRate, caps.mixBitsPerSample, caps.mixChannels, target.channelMask, false, 0);
                d.outputFormat.path = OutputPath.PCM_RESAMPLED;
                d.requiresResample = true;
                d.reason = "设备不支持 DSD 直通或整数抽取 PCM，用户已允许重采样";
                return d;
            }

            d.possible = false; d.error = AudioErrorCode.NO_COMPATIBLE_PATH;
            d.reason = "设备不支持原生 DSD/DoP，也不支持 44.1k 家族整数抽取 PCM；未开启重采样";
            return d;
        }

        // PCM 源：bit-exact，不做无必要的格式转换/重采样
        int rate = src.sampleRate, pcmBits = src.bitsPerSample, ch = src.channels <= 0 ? 2 : src.channels;

        if (prefs.preferExclusive && caps.supportsExclusive && caps.supportsPcm(rate, pcmBits, ch)) {
            d.possible = true; d.path = OutputPath.PCM_BIT_EXACT;
            d.targetFormat = src.clone();
            d.outputFormat = AudioOutputFormat.forPcm(rate, pcmBits, ch, src.channelMask, true, src.totalFrames);
            d.reason = "独占模式支持源采样率/位深/声道，PCM 直通";
            d.fallbackPlan = "SHARED_MIX";
            return d;
        }

        boolean sharedExact = (!caps.mixIsFloat && rate == caps.mixSampleRate && pcmBits == caps.mixBitsPerSample && ch == caps.mixChannels)
                || (caps.supportsBitExactShared && caps.supportsPcm(rate, pcmBits, ch));
        if (sharedExact) {
            d.possible = true; d.path = OutputPath.PCM_BIT_EXACT;
            d.targetFormat = src.clone();
            d.outputFormat = AudioOutputFormat.forPcm(rate, pcmBits, ch, src.channelMask, false, src.totalFrames);
            d.reason = "共享 PCM 直出（应用层不重采样）";
            d.fallbackPlan = prefs.allowResample ? "PCM_RESAMPLED" : "";
            return d;
        }

        if (prefs.allowResample) {
            d.possible = true; d.path = OutputPath.PCM_RESAMPLED;
            AudioFormatInfo target = src.clone();
            target.sampleRate = caps.mixSampleRate; target.bitsPerSample = caps.mixBitsPerSample; target.channels = caps.mixChannels;
            target.sourceSampleFormat = caps.mixBitsPerSample == 16 ? SampleFormat.PCM_S16 : (caps.mixBitsPerSample == 24 ? SampleFormat.PCM_S24 : SampleFormat.PCM_S32);
            d.targetFormat = target;
            d.outputFormat = AudioOutputFormat.forPcm(caps.mixSampleRate, caps.mixBitsPerSample, caps.mixChannels, target.channelMask, false, src.totalFrames);
            d.outputFormat.path = OutputPath.PCM_RESAMPLED;
            d.requiresResample = true;
            d.reason = "设备不支持源 PCM 精确格式，用户已允许重采样到混音格式";
            return d;
        }

        d.possible = false; d.error = AudioErrorCode.FORMAT_UNSUPPORTED;
        d.reason = "设备不支持 " + rate + "Hz/" + pcmBits + "bit/" + ch + "ch，且未开启重采样";
        return d;
    }
}