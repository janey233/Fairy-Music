// 音频引擎框架自测（不依赖真实设备）：csc 编译 tools/audio-host/engine/*.cs + 本文件后运行
using System;
using FairyMusic.Audio;

internal static class EngineSelfTest
{
    private static int failures;

    private static void Check(bool ok, string name)
    {
        if (ok) Console.WriteLine("PASS " + name);
        else { failures++; Console.WriteLine("FAIL " + name); }
    }

    private static DeviceCapabilities Caps(bool exclusive, bool dop, int mixRate, int mixBits, int mixCh)
    {
        DeviceCapabilities c = new DeviceCapabilities();
        c.DeviceId = "test"; c.Name = "Test Device"; c.IsDefault = true;
        c.SupportsExclusive = exclusive; c.SupportsDop = dop; c.SupportsBitExactShared = false;
        c.MixSampleRate = mixRate; c.MixBitsPerSample = mixBits; c.MixChannels = mixCh;
        c.SupportedSampleRates = exclusive ? new int[] { 44100, 48000, 88200, 96000, 176400, 192000, 352800 } : new int[0];
        c.SupportedBitDepths = exclusive ? new int[] { 16, 24, 32 } : new int[0];
        c.SupportedChannels = exclusive ? new int[] { 2 } : new int[0];
        c.DopSampleRates = dop ? new int[] { 176400, 352800 } : new int[0];
        return c;
    }

    private static AudioFormatInfo Dsd(int dsdRate)
    {
        AudioFormatInfo f = new AudioFormatInfo();
        f.Container = AudioContainer.Dsf; f.IsDsd = true; f.DsdRate = dsdRate; f.SampleRate = dsdRate;
        f.BitsPerSample = 1; f.Channels = 2; f.SourceSampleFormat = SampleFormat.Dsd1Bit;
        f.DurationSeconds = 10; f.TotalFrames = dsdRate * 10 / 8;
        return f;
    }

    private static AudioFormatInfo Pcm(int rate, int bits, int ch)
    {
        AudioFormatInfo f = new AudioFormatInfo();
        f.Container = AudioContainer.Flac; f.SampleRate = rate; f.BitsPerSample = bits; f.Channels = ch;
        f.SourceSampleFormat = bits == 16 ? SampleFormat.PcmS16 : SampleFormat.PcmS24;
        f.DurationSeconds = 10; f.TotalFrames = rate * 10;
        return f;
    }

    private static void Main()
    {
        OutputPreferences prefs = new OutputPreferences();

        // 1) PCM 24/96 独占 bit-exact
        AudioPathDecision d1 = AudioPathPlanner.Decide(Pcm(96000, 24, 2), Caps(true, true, 48000, 16, 2), prefs);
        Check(d1.Possible && d1.Path == OutputPath.PcmBitExact && d1.OutputFormat.Exclusive && !d1.RequiresResample, "PCM24/96 exclusive bit-exact");

        // 2) DSD64 -> DoP
        AudioPathDecision d2 = AudioPathPlanner.Decide(Dsd(2822400), Caps(true, true, 48000, 16, 2), prefs);
        Check(d2.Possible && d2.Path == OutputPath.Dop && d2.OutputFormat.SampleRate == 176400 && d2.OutputFormat.BitsPerSample == 24, "DSD64 -> DoP 176.4k/24");

        // 3) DSD64 无 DoP -> 整数抽取：无 176.4k 时按 32x 选 88.2k
        DeviceCapabilities noDop = new DeviceCapabilities();
        noDop.MixSampleRate = 48000; noDop.MixBitsPerSample = 16; noDop.MixChannels = 2;
        noDop.SupportsExclusive = true;
        noDop.SupportedSampleRates = new int[] { 44100, 48000, 88200, 96000 };
        noDop.SupportedBitDepths = new int[] { 16, 24 };
        noDop.SupportedChannels = new int[] { 2 };
        AudioPathDecision d3 = AudioPathPlanner.Decide(Dsd(2822400), noDop, prefs);
        Check(d3.Possible && d3.Path == OutputPath.PcmBitExact && d3.TargetFormat.SampleRate == 88200 && !d3.RequiresResample, "DSD64 no DoP -> 88.2k integer decimation");

        // 4) DSD 无直通无 PCM -> NoCompatiblePath
        DeviceCapabilities weak = new DeviceCapabilities();
        weak.MixSampleRate = 48000; weak.MixBitsPerSample = 16; weak.MixChannels = 2;
        AudioPathDecision d4 = AudioPathPlanner.Decide(Dsd(2822400), weak, prefs);
        Check(!d4.Possible && d4.Error == AudioErrorCode.NoCompatiblePath, "DSD unsupported -> NoCompatiblePath");

        // 5) PCM 44.1k 共享、不匹配混音 48k、不允许重采样 -> FormatUnsupported
        AudioPathDecision d5 = AudioPathPlanner.Decide(Pcm(44100, 16, 2), weak, prefs);
        Check(!d5.Possible && d5.Error == AudioErrorCode.FormatUnsupported, "PCM 44.1 shared mismatch -> FormatUnsupported");

        // 6) Android 风格：SupportsBitExactShared = true 接受源采样率直出
        DeviceCapabilities android = new DeviceCapabilities();
        android.MixSampleRate = 48000; android.MixBitsPerSample = 16; android.MixChannels = 2;
        android.SupportsBitExactShared = true;
        android.SupportedSampleRates = new int[] { 44100, 48000, 96000 };
        android.SupportedBitDepths = new int[] { 16, 24 };
        android.SupportedChannels = new int[] { 2 };
        AudioPathDecision d6 = AudioPathPlanner.Decide(Pcm(96000, 24, 2), android, prefs);
        Check(d6.Possible && d6.Path == OutputPath.PcmBitExact && !d6.OutputFormat.Exclusive, "Android shared bit-exact accepts source rate");

        // 7) DoP 封装：4 帧 DSD 立体声 -> 2 个 DoP 帧 12 字节，标记 0x05/0xFA 交替
        DopPacker packer = new DopPacker();
        byte[] input = new byte[] { 0x11, 0x21, 0x12, 0x22, 0x13, 0x23, 0x14, 0x24 };
        byte[] output = new byte[12];
        int n = packer.Pack(input, 0, input.Length, 2, output, 0);
        Check(n == 12 && output[0] == 0x11 && output[1] == 0x12 && output[2] == 0x05
              && output[3] == 0x21 && output[4] == 0x22 && output[5] == 0x05
              && output[6] == 0x13 && output[7] == 0x14 && output[8] == 0xFA
              && output[9] == 0x23 && output[10] == 0x24 && output[11] == 0xFA, "DoP pack frame order + alternating markers");

        // 8) DSD -> PCM CIC：直流全 1 输入输出应为正且不越界；长度按抽取比正确
        DsdPcmDecimator dec = new DsdPcmDecimator(2, 16, 24);
        byte[] dsd = new byte[2 * 16]; // 16 帧 * 2 声道 = 每声道 16 字节 = 128 bit -> 16x 抽取应输出 8 帧
        for (int i = 0; i < dsd.Length; i++) dsd[i] = 0xFF;
        byte[] pcm = dec.Process(dsd, 0, dsd.Length);
        Check(pcm.Length == 8 * 2 * 3, "CIC output length = inputBits/16 * channels * 3");
        int sample24 = pcm[0] | (pcm[1] << 8) | (pcm[2] << 16);
        if ((sample24 & 0x800000) != 0) sample24 |= unchecked((int)0xFF000000);
        Check(sample24 > 0, "CIC all-ones DSD yields positive PCM");

        Console.WriteLine(failures == 0 ? "ALL_TESTS_PASS" : ("FAILURES=" + failures));
        Environment.Exit(failures == 0 ? 0 : 1);
    }
}