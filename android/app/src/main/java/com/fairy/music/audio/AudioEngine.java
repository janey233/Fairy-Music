package com.fairy.music.audio;

import android.content.Context;

import com.fairy.music.audio.AudioModels.*;

import java.util.ArrayList;
import java.util.List;

/**
 * Android 音频引擎编排器：解码（MediaCodec 优先，独立库兜底）-> 直通/DoP/整数抽取 -> 输出抽象。
 * 独占打开失败按策略回落：NativeDsd -> DoP -> PcmBitExact -> PcmResampled（仅用户显式允许）。
 */
public final class AudioEngine implements AutoCloseable {
    private final Context context;
    private final DecoderRegistry decoders = new DecoderRegistry();
    private final AudioOutputRegistry outputs = new AudioOutputRegistry();
    private AudioDecoder decoder;
    private AudioOutput output;
    private AudioPathDecision decision;
    private OutputPreferences prefs = new OutputPreferences();
    private DopPacker dopPacker;
    private DsdPcmDecimator decimator;
    private Thread pipeline;
    private volatile boolean running;
    private volatile long positionUs;
    private volatile long seekRequestUs = -1;
    private volatile AudioErrorCode lastError = AudioErrorCode.NONE;
    private final List<String> fallbackLog = new ArrayList<>();
    private volatile Listener listener;

    /** 播放生命周期回调：由管线线程触发，调用方需自行切回主线程。 */
    public interface Listener {
        void onCompleted();
        void onError(AudioErrorCode code, String message);
    }

    public void setListener(Listener l) { this.listener = l; }

    public AudioEngine(Context context) {
        this.context = context.getApplicationContext();
        JniCodecBinding.install();
        decoders.register(new MediaCodecAudioDecoderFactory());
        decoders.register(new DedicatedDecoderFactory(AudioContainer.DSF, "Fairy DSF DSD 解复用"));
        decoders.register(new DedicatedDecoderFactory(AudioContainer.DFF, "Fairy DFF DSD 解复用"));
        decoders.register(new DedicatedDecoderFactory(AudioContainer.APE, "Monkey's Audio (MAC SDK 13.73)"));
        decoders.register(new DedicatedDecoderFactory(AudioContainer.WAVPACK, "libwavpack 5.9.0"));
        decoders.register(new DedicatedDecoderFactory(AudioContainer.ALAC, "Apple ALACDecoder (Apache-2.0)"));
        decoders.register(new DedicatedDecoderFactory(AudioContainer.OTHER, "通用独立解码器兜底"));
        outputs.register(new AudioTrackOutputFactory());
    }

    public String currentPath() { return decision != null ? decision.path.name() : ""; }
    public AudioOutputFormat activeOutputFormat() { return output != null ? output.format() : null; }
    public boolean isExclusive() { return output != null && output.isExclusive(); }
    public List<String> fallbackLog() { return fallbackLog; }
    public double positionSeconds() { return positionUs / 1000000.0; }
    public int latencyMs() { return output != null ? output.latencyMs() : 0; }
    public AudioErrorCode lastError() { return lastError; }

    public AudioSourceInfo open(String filePath, String preferredDeviceId, OutputPreferences preferences) throws AudioException {
        prefs = preferences != null ? preferences : new OutputPreferences();
        decoder = decoders.open(filePath, new DecoderOptions());
        List<DeviceCapabilities> devices = outputs.enumerateDevices(context);
        DeviceCapabilities device = pickDevice(devices, preferredDeviceId, prefs.preferUsbDevice);
        if (device == null) {
            decoder.close(); decoder = null;
            throw new AudioException(AudioErrorCode.DEVICE_NOT_FOUND, "没有可用的音频输出设备");
        }
        fallbackLog.clear();
        AudioPathDecision probe = AudioPathPlanner.decide(decoder.format(), device, prefs);
        if (!probe.possible && !probe.requiresResample) {
            fallbackLog.add("no-path:" + probe.error + ":" + probe.reason);
            decoder.close(); decoder = null;
            throw new AudioException(AudioErrorCode.NO_COMPATIBLE_PATH, "没有可用的输出路径：" + probe.reason);
        }
        if (!tryOpenWithFallback(device)) {
            fallbackLog.add("open-failed");
            decoder.close(); decoder = null;
            throw new AudioException(AudioErrorCode.NO_COMPATIBLE_PATH, "无法打开音频输出：" + fallbackLog);
        }
        prepareTransform();
        AudioSourceInfo info = new AudioSourceInfo();
        info.filePath = filePath;
        info.format = decoder.format();
        info.metadata = decoder.metadata();
        info.decoderName = decoder.name();
        info.backend = decoder.backend();
        return info;
    }

    private DeviceCapabilities pickDevice(List<DeviceCapabilities> devices, String preferredId, boolean preferUsb) {
        if (devices.isEmpty()) return null;
        if (preferredId != null && !preferredId.isEmpty()) {
            for (DeviceCapabilities c : devices) if (c.deviceId.equalsIgnoreCase(preferredId)) return c;
        }
        if (preferUsb) {
            for (DeviceCapabilities c : devices) if (c.isUsb) return c;
        }
        for (DeviceCapabilities c : devices) if (c.isDefault) return c;
        return devices.get(0);
    }

    private boolean tryOpenWithFallback(DeviceCapabilities device) throws AudioException {
        AudioFormatInfo src = decoder.format();
        OutputPreferences attempt = clonePrefs(prefs);
        for (int guard = 0; guard < 4; guard++) {
            AudioPathDecision d = AudioPathPlanner.decide(src, device, attempt);
            if (!d.possible) { fallbackLog.add("no-path:" + d.error + ":" + d.reason); return false; }
            if (d.requiresResample) {
                // 框架未内置重采样器；Android 将源采样率直接交给 AudioTrack，由系统决定是否重采样
                fallbackLog.add("resample-required");
                return false;
            }
            AudioOutputFactory factory = outputs.findFactoryFor(d.outputFormat);
            if (factory == null) { fallbackLog.add("no-output-factory"); return false; }
            AudioOutput candidate = factory.create();
            OutputOpenResult res;
            try { res = candidate.open(device, d.outputFormat, prefs); }
            catch (Exception e) { res = new OutputOpenResult(); res.error = AudioErrorCode.INTERNAL_ERROR; res.message = e.getMessage(); }
            if (res.success) {
                output = candidate;
                decision = d;
                return true;
            }
            fallbackLog.add(d.path + "->" + res.error + ":" + res.message);
            candidate.close();
            if (d.path == OutputPath.NATIVE_DSD_STREAM) attempt.allowNativeDsd = false;
            else if (d.path == OutputPath.DOP) attempt.allowDop = false;
            else if (d.path == OutputPath.PCM_BIT_EXACT) {
                if (d.outputFormat.exclusive) attempt.preferExclusive = false;
                else attempt.allowResample = true;
            } else return false;
        }
        return false;
    }

    private void prepareTransform() {
        if (decision.path == OutputPath.DOP) dopPacker = new DopPacker();
        else if (decoder.format().isDsd && decision.targetFormat != null && !decision.targetFormat.isDsd && !decision.requiresResample) {
            int ratio = decoder.format().dsdRate / Math.max(1, decision.targetFormat.sampleRate);
            decimator = new DsdPcmDecimator(decoder.format().channels, ratio, decision.targetFormat.bitsPerSample);
        }
    }

    public void start() throws AudioException {
        if (output == null) throw new AudioException(AudioErrorCode.DEVICE_NOT_FOUND, "尚未打开输出");
        running = true;
        output.start();
        pipeline = new Thread(new Runnable() {
            @Override public void run() { runPipeline(); }
        }, "FairyAudioPipeline");
        pipeline.setPriority(Thread.MAX_PRIORITY);
        pipeline.start();
    }

    private void runPipeline() {
        try {
            while (running) {
                // seek 必须在解码管线线程内执行：MediaCodec 不支持跨线程并发调用
                long pendingSeek = seekRequestUs;
                if (pendingSeek >= 0) {
                    seekRequestUs = -1;
                    decoder.seek(pendingSeek);
                    positionUs = pendingSeek;
                }
                DecodedAudioChunk chunk = decoder.readChunk();
                if (chunk == null) break;
                positionUs = chunk.timestampUs;
                int channels = chunk.channels > 0 ? chunk.channels : decoder.format().channels;
                if (decision.path == OutputPath.DOP) {
                    byte[] outBuf = new byte[(chunk.count / (channels * 2)) * channels * 3];
                    int written = dopPacker.pack(chunk.data, chunk.offset, chunk.count, channels, outBuf, 0);
                    output.write(outBuf, 0, written);
                } else if (decimator != null) {
                    byte[] outBuf = decimator.process(chunk.data, chunk.offset, chunk.count);
                    output.write(outBuf, 0, outBuf.length);
                } else {
                    output.write(chunk.data, chunk.offset, chunk.count);
                }
            }
            if (running && output != null) output.drain();
            if (running) {
                Listener l = listener;
                if (l != null) l.onCompleted();
            }
        } catch (Throwable t) {
            lastError = (t instanceof AudioException) ? ((AudioException) t).code : AudioErrorCode.DECODE_FAILED;
            if (running) {
                Listener l = listener;
                if (l != null) l.onError(lastError, t.getMessage() != null ? t.getMessage() : lastError.name());
            }
        }
    }

    public void pause() { if (output != null) output.pause(); }
    public void resume() { if (output != null) output.resume(); }
    public void setVolume(float volume) {
        float v = Math.max(0f, Math.min(1f, volume));
        if (prefs != null) prefs.volume = v;
        if (output instanceof AudioTrackOutput) ((AudioTrackOutput) output).setVolume(v);
    }

    public void stop() {
        running = false;
        if (output != null) { try { output.stop(); } catch (Throwable ignored) {} }
        if (pipeline != null) {
            try { pipeline.join(1000); } catch (InterruptedException ignored) { Thread.currentThread().interrupt(); }
            pipeline = null;
        }
    }

    public void seekTo(long timestampUs) {
        // 只登记请求，由解码管线线程在下一轮循环中串行调用 decoder.seek()
        seekRequestUs = Math.max(0L, timestampUs);
    }

    private static OutputPreferences clonePrefs(OutputPreferences p) {
        OutputPreferences c = new OutputPreferences();
        c.deviceId = p.deviceId; c.preferExclusive = p.preferExclusive;
        c.allowNativeDsd = p.allowNativeDsd; c.allowDop = p.allowDop; c.allowPcmFallback = p.allowPcmFallback;
        c.allowResample = p.allowResample; c.bufferDurationMs = p.bufferDurationMs; c.prebufferMs = p.prebufferMs;
        c.volume = p.volume; c.lowLatency = p.lowLatency; c.preferUsbDevice = p.preferUsbDevice;
        return c;
    }

    @Override public void close() {
        running = false;
        if (pipeline != null) {
            try { pipeline.join(500); } catch (InterruptedException ignored) { Thread.currentThread().interrupt(); }
            pipeline = null;
        }
        if (output != null) { try { output.close(); } catch (Throwable ignored) {} output = null; }
        if (decoder != null) { try { decoder.close(); } catch (Throwable ignored) {} decoder = null; }
    }
}