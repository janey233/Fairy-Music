package com.fairy.music.audio;

import android.content.Context;

import com.fairy.music.audio.AudioModels.*;

import java.util.ArrayList;
import java.util.List;

/** 音频输出抽象：把解码层与独占/直通输出层彻底分离 */
public interface AudioOutput extends AutoCloseable {
    interface Listener { void onStopped(OutputStoppedEventArgs e); }

    String name();
    boolean isExclusive();
    AudioOutputFormat format();
    long playedFrames();
    int latencyMs();
    void setListener(Listener listener);

    /** 打开前校验 + 打开设备；能力不匹配返回错误码，不静默转换 */
    OutputOpenResult open(DeviceCapabilities device, AudioOutputFormat format, OutputPreferences prefs) throws AudioException;
    void start() throws AudioException;
    void write(byte[] buffer, int offset, int count) throws AudioException;
    void drain() throws AudioException;
    void pause();
    void resume();
    void stop();
    @Override void close();
}

interface AudioOutputFactory {
    String name();
    List<DeviceCapabilities> enumerateDevices(Context context);
    AudioOutput create();
}

final class AudioOutputRegistry {
    private final List<AudioOutputFactory> factories = new ArrayList<>();
    void register(AudioOutputFactory factory) { if (factory != null) factories.add(factory); }
    List<AudioOutputFactory> factories() { return factories; }
    AudioOutputFactory findFactoryFor(AudioOutputFormat format) { return factories.isEmpty() ? null : factories.get(0); }
    List<DeviceCapabilities> enumerateDevices(Context context) {
        List<DeviceCapabilities> all = new ArrayList<>();
        for (AudioOutputFactory f : factories) all.addAll(f.enumerateDevices(context));
        return all;
    }
}