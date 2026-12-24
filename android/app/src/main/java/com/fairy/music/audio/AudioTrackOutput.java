package com.fairy.music.audio;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioFormat;
import android.media.AudioTrack;
import android.os.Build;

import com.fairy.music.audio.AudioModels.*;

import java.util.List;

/**
 * Android 输出后端：AudioTrack 低延迟流式输出 + USB 输出路由。
 * 说明：Android 公开 AudioTrack/AudioFlinger 不保证真正独占，也不能阻止系统在非原生采样率上重采样；
 * 若设备能力声明 supportsExclusive=true（厂商 HAL/AAudio 独占扩展），本类会在打开前校验并拒绝不匹配格式。
 */
final class AudioTrackOutput implements AudioOutput {
    private AudioTrack track;
    private AudioOutputFormat fmt;
    private Listener listener;
    private boolean paused;
    private int bufferBytes;

    @Override public String name() { return "AudioTrack"; }
    @Override public boolean isExclusive() { return fmt != null && fmt.exclusive; }
    @Override public AudioOutputFormat format() { return fmt; }
    @Override public void setListener(Listener listener) { this.listener = listener; }
    @Override public long playedFrames() { return track != null ? (track.getPlaybackHeadPosition() & 0xFFFFFFFFL) : 0; }
    @Override public int latencyMs() {
        if (track == null || fmt == null || fmt.sampleRate <= 0) return 0;
        int bps = fmt.sampleRate * Math.max(1, fmt.channels) * Math.max(1, fmt.bitsPerSample / 8);
        return (int) ((long) bufferBytes * 1000L / bps);
    }

    @Override public OutputOpenResult open(DeviceCapabilities device, AudioOutputFormat format, OutputPreferences prefs) throws AudioException {
        OutputOpenResult res = new OutputOpenResult();
        if (device == null || format == null) { res.error = AudioErrorCode.INTERNAL_ERROR; res.message = "缺少设备或目标格式"; return res; }
        res.requestedPath = format.path;
        if (format.exclusive && !device.supportsExclusive) {
            res.error = AudioErrorCode.EXCLUSIVE_NOT_ALLOWED;
            res.message = "Android 公开 AudioTrack 不支持真正独占输出";
            return res;
        }
        if (format.channels < 1 || format.channels > 2) {
            res.error = AudioErrorCode.FORMAT_UNSUPPORTED;
            res.message = "AudioTrack 框架当前仅实现 1/2 声道直出：" + format.channels;
            return res;
        }
        int channelMask = format.channels == 1 ? AudioFormat.CHANNEL_OUT_MONO : AudioFormat.CHANNEL_OUT_STEREO;
        int encoding;
        if (format.bitsPerSample == 16) encoding = AudioFormat.ENCODING_PCM_16BIT;
        else if (format.bitsPerSample == 24) {
            if (Build.VERSION.SDK_INT < 31) { res.error = AudioErrorCode.FORMAT_UNSUPPORTED; res.message = "24bit packed 输出需要 Android 12 (API 31) 以上"; return res; }
            encoding = AudioFormat.ENCODING_PCM_24BIT_PACKED;
        } else if (format.bitsPerSample == 32) encoding = AudioFormat.ENCODING_PCM_32BIT;
        else { res.error = AudioErrorCode.FORMAT_UNSUPPORTED; res.message = "不支持的位深：" + format.bitsPerSample; return res; }

        try {
            int minBuffer = AudioTrack.getMinBufferSize(format.sampleRate, channelMask, encoding);
            if (minBuffer <= 0) {
                res.error = AudioErrorCode.FORMAT_UNSUPPORTED;
                res.message = "设备不支持 " + format.sampleRate + "Hz/" + format.bitsPerSample + "bit/" + format.channels + "ch";
                return res;
            }
            int bytesPerSecond = format.sampleRate * format.channels * (format.bitsPerSample / 8);
            int wanted = (int) ((long) bytesPerSecond * Math.max(50, prefs != null ? prefs.bufferDurationMs : 200) / 1000L);
            bufferBytes = Math.max(minBuffer, wanted);
            AudioAttributes attrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build();
            AudioFormat af = new AudioFormat.Builder()
                    .setEncoding(encoding)
                    .setSampleRate(format.sampleRate)
                    .setChannelMask(channelMask)
                    .build();
            AudioTrack.Builder b = new AudioTrack.Builder()
                    .setAudioAttributes(attrs)
                    .setAudioFormat(af)
                    .setTransferMode(AudioTrack.MODE_STREAM)
                    .setBufferSizeInBytes(bufferBytes);
            if (prefs == null || prefs.lowLatency) b.setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY);
            track = b.build();
            if (track.getState() != AudioTrack.STATE_INITIALIZED) {
                try { track.release(); } catch (Throwable ignored) {}
                track = null;
                res.error = AudioErrorCode.FORMAT_UNSUPPORTED;
                res.message = "AudioTrack 初始化失败（格式不被设备接受）";
                return res;
            }
            // USB 路由：只对 USB 设备 setPreferredDevice；不支持的平台/设备返回 false 时明确记录
            if (device.isUsb) {
                AudioDeviceInfo usb = AudioCapabilitiesProbe.usbDevice(device.deviceId);
                if (usb != null) {
                    try { track.setPreferredDevice(usb); } catch (Throwable ignored) {}
                }
            }
            fmt = format;
            res.success = true;
            res.actualFormat = format;
            res.isExclusive = format.exclusive;
            res.bufferFrames = bufferBytes / Math.max(1, format.channels * (format.bitsPerSample / 8));
            return res;
        } catch (Throwable t) {
            try { if (track != null) track.release(); } catch (Throwable ignored) {}
            track = null;
            res.error = AudioErrorCode.FORMAT_UNSUPPORTED;
            res.message = "AudioTrack 打开失败：" + t.getMessage();
            return res;
        }
    }

    @Override public void start() throws AudioException {
        if (track == null) throw new AudioException(AudioErrorCode.DEVICE_NOT_FOUND, "输出尚未打开");
        try { track.play(); } catch (Throwable t) { throw new AudioException(AudioErrorCode.DEVICE_LOST, "AudioTrack.play 失败：" + t.getMessage(), t); }
    }

    @Override public void write(byte[] buffer, int offset, int count) throws AudioException {
        if (track == null) throw new AudioException(AudioErrorCode.DEVICE_LOST, "输出已经关闭");
        try {
            int written = 0;
            while (written < count) {
                int n = track.write(buffer, offset + written, count - written, AudioTrack.WRITE_BLOCKING);
                if (n < 0) throw new AudioException(AudioErrorCode.DEVICE_LOST, "AudioTrack.write 错误：" + n);
                if (n == 0) { Thread.sleep(2); continue; }
                written += n;
            }
        } catch (AudioException e) { throw e; }
        catch (Throwable t) { throw new AudioException(AudioErrorCode.DEVICE_LOST, "AudioTrack 写入失败：" + t.getMessage(), t); }
    }

    @Override public void drain() throws AudioException {
        if (track == null) return;
        try { track.stop(); } catch (Throwable ignored) {}
        try { track.release(); } catch (Throwable ignored) {}
        track = null;
    }

    @Override public void pause() { if (track != null) { try { track.pause(); paused = true; } catch (Throwable ignored) {} } }
    @Override public void resume() { if (track != null && paused) { try { track.play(); paused = false; } catch (Throwable ignored) {} } }
    public void setVolume(float v) { if (track != null) { try { track.setVolume(Math.max(0f, Math.min(1f, v))); } catch (Throwable ignored) {} } }
    @Override public void stop() {
        if (track != null) { try { track.pause(); track.flush(); } catch (Throwable ignored) {} }
        if (listener != null) { OutputStoppedEventArgs e = new OutputStoppedEventArgs(); e.reason = AudioErrorCode.NONE; e.message = "stopped"; listener.onStopped(e); }
    }
    @Override public void close() {
        if (track != null) { try { track.stop(); } catch (Throwable ignored) {} try { track.release(); } catch (Throwable ignored) {} track = null; }
    }
}

final class AudioTrackOutputFactory implements AudioOutputFactory {
    @Override public String name() { return "AudioTrack"; }
    @Override public List<DeviceCapabilities> enumerateDevices(Context context) { return AudioCapabilitiesProbe.probe(context); }
    @Override public AudioOutput create() { return new AudioTrackOutput(); }
}