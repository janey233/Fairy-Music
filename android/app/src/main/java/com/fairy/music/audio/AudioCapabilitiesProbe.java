package com.fairy.music.audio;

import android.content.Context;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.os.Build;

import com.fairy.music.audio.AudioModels.*;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Android 公开 API 能力探测：AudioTrack 低延迟路径、USB 输出路由；不虚报真正独占/原生 DSD */
final class AudioCapabilitiesProbe {
    private AudioCapabilitiesProbe() {}

    private static final Map<String, AudioDeviceInfo> USB_DEVICES = new HashMap<>();

    static synchronized AudioDeviceInfo usbDevice(String deviceId) { return USB_DEVICES.get(deviceId); }

    static List<DeviceCapabilities> probe(Context context) {
        List<DeviceCapabilities> list = new ArrayList<>();
        AudioManager am = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        int mixRate = 48000;
        int framesPerBuffer = 256;
        if (am != null) {
            try { mixRate = Integer.parseInt(am.getProperty(AudioManager.PROPERTY_OUTPUT_SAMPLE_RATE)); } catch (Throwable ignored) {}
            try { framesPerBuffer = Integer.parseInt(am.getProperty(AudioManager.PROPERTY_OUTPUT_FRAMES_PER_BUFFER)); } catch (Throwable ignored) {}
        }
        boolean api31 = Build.VERSION.SDK_INT >= 31;

        DeviceCapabilities def = base(mixRate, api31);
        def.deviceId = "default";
        def.name = "系统默认输出（AudioTrack）";
        def.isDefault = true;
        def.isLowLatencyCapable = true;
        list.add(def);

        // 常见 USB DAC / USB 耳机：通过 AudioTrack.setPreferredDevice 走系统 USB 路由（非直接 libusb 等时传输）
        USB_DEVICES.clear();
        if (am != null) {
            try {
                AudioDeviceInfo[] devices = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS);
                for (AudioDeviceInfo d : devices) {
                    int type = d.getType();
                    boolean usb = type == AudioDeviceInfo.TYPE_USB_DEVICE || type == AudioDeviceInfo.TYPE_USB_HEADSET || type == AudioDeviceInfo.TYPE_USB_ACCESSORY;
                    if (!usb) continue;
                    String id = "usb:" + d.getId();
                    USB_DEVICES.put(id, d);
                    DeviceCapabilities c = base(mixRate, api31);
                    c.deviceId = id;
                    c.name = d.getProductName() != null ? d.getProductName().toString() : "USB 音频设备";
                    c.isUsb = true;
                    c.isLowLatencyCapable = true;
                    list.add(c);
                }
            } catch (Throwable ignored) {}
        }
        return list;
    }

    private static DeviceCapabilities base(int mixRate, boolean api31) {
        DeviceCapabilities c = new DeviceCapabilities();
        c.driver = "AudioTrack";
        c.mixSampleRate = mixRate;
        c.mixBitsPerSample = 16;
        c.mixChannels = 2;
        // 44.1k 家族完整列出，供 DSD -> PCM 整数抽取（176.4k/88.2k/44.1k）优先命中；实际打开失败由引擎回落
        c.supportedSampleRates = new int[] {44100, 48000, 88200, 96000, 176400, 192000};
        c.supportedBitDepths = api31 ? new int[] {16, 24, 32} : new int[] {16, 32};
        c.supportedChannels = new int[] {1, 2};
        // 公开 AudioTrack 不保证真正独占：不虚报；需要硬件独占时应接入厂商 AAudio/HAL 扩展并置 true
        c.supportsExclusive = false;
        // AudioTrack 接受源采样率直出（是否最终被 AudioFlinger 重采样取决于设备 HAL，框架层不主动转换）
        c.supportsBitExactShared = true;
        c.supportsNativeDsd = false;
        c.nativeDsdRates = new int[0];
        // API 31+ 支持 24bit packed 输出，具备 DoP 线格式前提（仍需 exclusive=true 才会被 AudioPathPlanner 选中）
        c.supportsDop = api31;
        c.dopSampleRates = api31 ? new int[] {176400, 352800, 705600} : new int[0];
        return c;
    }
}