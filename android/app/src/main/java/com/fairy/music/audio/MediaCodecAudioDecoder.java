package com.fairy.music.audio;

import com.fairy.music.audio.AudioModels.*;

import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;

import java.io.File;
import java.io.IOException;
import java.nio.ByteBuffer;

/** Android 平台原生解码：MediaExtractor 解复用 + MediaCodec 同步解码输出 PCM */
final class MediaCodecAudioDecoder implements AudioDecoder {
    private MediaExtractor extractor;
    private MediaCodec codec;
    private AudioFormatInfo format;
    private AudioMetadata metadata = new AudioMetadata();
    private String filePath = "";
    private boolean inputDone;
    private long sequence;
    private int sampleRate, channels, bitsPerSample;

    @Override public String name() { return "Android MediaCodec"; }
    @Override public DecodeBackend backend() { return DecodeBackend.PLATFORM_NATIVE; }
    @Override public AudioContainer container() { return format != null ? format.container : AudioContainer.UNKNOWN; }
    @Override public AudioFormatInfo format() { return format; }
    @Override public AudioMetadata metadata() { return metadata; }
    @Override public boolean canSeek() { return extractor != null; }

    @Override public AudioSourceInfo open(String path, DecoderOptions options) throws AudioException {
        filePath = path;
        try {
            extractor = new MediaExtractor();
            extractor.setDataSource(path);
            int track = -1;
            MediaFormat mf = null;
            for (int i = 0; i < extractor.getTrackCount(); i++) {
                MediaFormat f = extractor.getTrackFormat(i);
                String mime = f.getString(MediaFormat.KEY_MIME);
                if (mime != null && mime.startsWith("audio/")) {
                    track = i; mf = f; break;
                }
            }
            if (track < 0 || mf == null) throw new AudioException(AudioErrorCode.UNSUPPORTED_CONTAINER, "文件内没有音频轨道");
            extractor.selectTrack(track);
            String mime = mf.getString(MediaFormat.KEY_MIME);
            codec = MediaCodec.createDecoderByType(mime);
            codec.configure(mf, null, null, 0);
            codec.start();

            sampleRate = mf.containsKey(MediaFormat.KEY_SAMPLE_RATE) ? mf.getInteger(MediaFormat.KEY_SAMPLE_RATE) : 44100;
            channels = mf.containsKey(MediaFormat.KEY_CHANNEL_COUNT) ? mf.getInteger(MediaFormat.KEY_CHANNEL_COUNT) : 2;
            bitsPerSample = 16;
            if (mf.containsKey("bits-per-sample")) {
                try { bitsPerSample = mf.getInteger("bits-per-sample"); } catch (Throwable ignored) {}
            }

            format = new AudioFormatInfo();
            format.container = AudioModels.detectContainer(path);
            format.codec = mime;
            format.sampleRate = sampleRate;
            format.bitsPerSample = bitsPerSample;
            format.channels = channels;
            format.channelMask = channels == 2 ? 3 : (channels == 1 ? 4 : 0);
            format.sourceSampleFormat = bitsPerSample == 16 ? SampleFormat.PCM_S16 : (bitsPerSample == 24 ? SampleFormat.PCM_S24 : SampleFormat.PCM_S32);
            format.isDsd = false; format.dsdRate = 0;
            double durationSec = 0;
            if (mf.containsKey(MediaFormat.KEY_DURATION)) {
                try { durationSec = mf.getLong(MediaFormat.KEY_DURATION) / 1000000.0; } catch (Throwable ignored) {}
            }
            format.durationSeconds = durationSec;
            format.totalFrames = (long) (durationSec * sampleRate);
            format.bitrate = mf.containsKey(MediaFormat.KEY_BIT_RATE) ? mf.getInteger(MediaFormat.KEY_BIT_RATE) : 0;
            format.canSeek = true;

            metadata = new AudioMetadata();
            String name = new File(path).getName();
            int dot = name.lastIndexOf('.');
            metadata.title = dot > 0 ? name.substring(0, dot) : name;

            inputDone = false; sequence = 0;
            AudioSourceInfo info = new AudioSourceInfo();
            info.filePath = path;
            info.fileSize = new File(path).length();
            info.format = format;
            info.metadata = metadata;
            info.decoderName = name();
            info.backend = backend();
            return info;
        } catch (AudioException e) {
            close(); throw e;
        } catch (Exception e) {
            close();
            throw new AudioException(AudioErrorCode.DECODE_FAILED, "MediaCodec 打开失败：" + e.getMessage(), e);
        }
    }

    @Override public DecodedAudioChunk readChunk() throws AudioException {
        if (codec == null) return null;
        try {
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            for (int guard = 0; guard < 200; guard++) {
                if (!inputDone) {
                    int inIdx = codec.dequeueInputBuffer(10000);
                    if (inIdx >= 0) {
                        ByteBuffer ib = codec.getInputBuffer(inIdx);
                        if (ib == null) continue;
                        int size = extractor.readSampleData(ib, 0);
                        if (size < 0) {
                            codec.queueInputBuffer(inIdx, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                            inputDone = true;
                        } else {
                            long pts = extractor.getSampleTime();
                            codec.queueInputBuffer(inIdx, 0, size, pts, 0);
                            extractor.advance();
                        }
                    }
                }
                int outIdx = codec.dequeueOutputBuffer(info, 10000);
                if (outIdx >= 0) {
                    boolean eos = (info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0;
                    if (info.size > 0) {
                        ByteBuffer ob = codec.getOutputBuffer(outIdx);
                        if (ob != null) {
                            byte[] data = new byte[info.size];
                            ob.position(info.offset);
                            ob.limit(info.offset + info.size);
                            ob.get(data, 0, info.size);
                            codec.releaseOutputBuffer(outIdx, false);
                            DecodedAudioChunk chunk = new DecodedAudioChunk();
                            chunk.data = data; chunk.offset = 0; chunk.count = data.length;
                            chunk.timestampUs = Math.max(0, info.presentationTimeUs);
                            chunk.sequence = sequence++;
                            chunk.isDsd = false; chunk.channels = channels;
                            chunk.sampleRate = sampleRate; chunk.bitsPerSample = bitsPerSample;
                            chunk.isLast = eos;
                            return chunk;
                        }
                    }
                    codec.releaseOutputBuffer(outIdx, false);
                    if (eos) return null;
                } else if (outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    MediaFormat of = codec.getOutputFormat();
                    if (of.containsKey(MediaFormat.KEY_SAMPLE_RATE)) sampleRate = of.getInteger(MediaFormat.KEY_SAMPLE_RATE);
                    if (of.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) channels = of.getInteger(MediaFormat.KEY_CHANNEL_COUNT);
                    if (of.containsKey(MediaFormat.KEY_PCM_ENCODING)) {
                        int enc = of.getInteger(MediaFormat.KEY_PCM_ENCODING);
                        if (enc == 3) bitsPerSample = 16; // ENCODING_PCM_16BIT
                        else if (enc == 21) bitsPerSample = 24; // ENCODING_PCM_24BIT_PACKED (API 31)
                        else if (enc == 22) bitsPerSample = 32; // ENCODING_PCM_32BIT
                        else if (enc == 4) bitsPerSample = 32; // ENCODING_PCM_FLOAT
                    }
                } else if (outIdx == MediaCodec.INFO_TRY_AGAIN_LATER && inputDone) {
                    // 等待解码器吐出 EOS
                }
            }
            return null;
        } catch (Exception e) {
            throw new AudioException(AudioErrorCode.DECODE_FAILED, "MediaCodec 解码失败：" + e.getMessage(), e);
        }
    }

    @Override public void seek(long timestampUs) throws AudioException {
        if (extractor == null || codec == null) return;
        try {
            extractor.seekTo(timestampUs, MediaExtractor.SEEK_TO_CLOSEST_SYNC);
            codec.flush();
            inputDone = false;
            sequence++; // seek 后丢弃旧序号的缓冲数据，避免播放器误判时间轴回退
        } catch (Exception e) {
            throw new AudioException(AudioErrorCode.DECODE_FAILED, "seek 失败：" + e.getMessage(), e);
        }
    }

    @Override public void close() {
        try { if (codec != null) { codec.stop(); codec.release(); } } catch (Throwable ignored) {}
        try { if (extractor != null) extractor.release(); } catch (Throwable ignored) {}
        codec = null; extractor = null;
    }
}

final class MediaCodecAudioDecoderFactory implements AudioDecoderFactory {
    @Override public String name() { return "Android MediaCodec"; }
    @Override public DecodeBackend backend() { return DecodeBackend.PLATFORM_NATIVE; }
    @Override public boolean supports(AudioContainer c) {
        return c == AudioContainer.WAV || c == AudioContainer.FLAC || c == AudioContainer.MP3 ||
               c == AudioContainer.AAC || c == AudioContainer.ALAC || c == AudioContainer.OGG ||
               c == AudioContainer.OPUS || c == AudioContainer.AIFF || c == AudioContainer.OTHER;
    }
    @Override public AudioDecoder create() { return new MediaCodecAudioDecoder(); }
}