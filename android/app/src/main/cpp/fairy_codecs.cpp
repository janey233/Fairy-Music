// Fairy Music v7 Android 独立解码库（NDK，无 FFmpeg）
// 支持：DSF / DFF（DSD 解复用，输出 MSB-first 交错 DSD 字节）、WavPack（libwavpack 5.9.0，BSD-3-Clause）、
// APE（Monkey's Audio SDK 13.73，BSD-3-Clause）、ALAC（Apple ALACDecoder，Apache-2.0）。其余格式由 Android MediaExtractor + MediaCodec 负责。
#include <jni.h>
#include <cstdint>
#include <cstring>
#include <cstdio>
#include <string>
#include <vector>
#include <memory>
#include <algorithm>

#include "wavpack.h"
#include "All.h"
#include "MACLib.h"
#include "ALACDecoder.h"
#include "ALACBitUtilities.h"

namespace fairyaudio {

struct FormatInfo {
    int container = 0;
    int sampleRate = 0;
    int bitsPerSample = 0;
    int channels = 0;
    int isDsd = 0;
    int dsdRate = 0;
    int canSeek = 0;
    int64_t totalFrames = 0;
    int64_t bitrate = 0;
    std::string codec;
};

class CodecInstance {
public:
    virtual ~CodecInstance() = default;
    virtual const FormatInfo& info() const = 0;
    virtual int Read(uint8_t* buffer, int count) = 0;
    virtual bool SeekToFrame(int64_t frameIndex) = 0;
};

// 枚举与 Java AudioModels.AudioContainer 顺序严格一致
enum Container {
    C_UNKNOWN = 0, C_WAV, C_FLAC, C_ALAC, C_APE, C_WAVPACK, C_DSF, C_DFF, C_MP3, C_AAC, C_OGG, C_OPUS, C_AIFF, C_OTHER
};

static inline uint16_t rdLE16(const uint8_t* p) { return (uint16_t)(p[0] | (p[1] << 8)); }
static inline uint32_t rdLE32(const uint8_t* p) { return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24); }
static inline uint64_t rdLE64(const uint8_t* p) { return (uint64_t)rdLE32(p) | ((uint64_t)rdLE32(p + 4) << 32); }
static inline uint32_t rdBE32(const uint8_t* p) { return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) | ((uint32_t)p[2] << 8) | (uint32_t)p[3]; }
static inline uint64_t rdBE64(const uint8_t* p) { return ((uint64_t)rdBE32(p) << 32) | rdBE32(p + 4); }
static inline uint16_t rdBE16(const uint8_t* p) { return (uint16_t)((p[0] << 8) | p[1]); }

static inline uint8_t bitReverse8(uint8_t b) {
    b = (uint8_t)(((b & 0xF0) >> 4) | ((b & 0x0F) << 4));
    b = (uint8_t)(((b & 0xCC) >> 2) | ((b & 0x33) << 2));
    b = (uint8_t)(((b & 0xAA) >> 1) | ((b & 0x55) << 1));
    return b;
}

// --------------------------- DSF ---------------------------
class DsfCodec : public CodecInstance {
    FormatInfo fmt;
    FILE* fp = nullptr;
    int64_t dataStart = 0;
    int64_t dataBytes = 0;
    int64_t totalFrames = 0;   // DSD byte-frames per channel
    int64_t curFrame = 0;
    uint32_t blockSize = 4096;
    std::vector<uint8_t> blockBuf;
    int64_t blockIndex = -1;
    uint32_t blockFrames = 0;

    bool loadBlock(int64_t idx) {
        if (idx == blockIndex) return true;
        if (!fp) return false;
        int64_t off = dataStart + idx * (int64_t)blockSize * fmt.channels;
        if (off < dataStart || off >= dataStart + dataBytes) { blockIndex = idx; blockFrames = 0; return false; }
        int64_t want = (int64_t)blockSize * fmt.channels;
        int64_t maxRead = dataStart + dataBytes - off;
        if (want > maxRead) want = maxRead;
        blockBuf.assign((size_t)blockSize * (size_t)fmt.channels, 0);
        if (fseeko(fp, (off_t)off, SEEK_SET) != 0) return false;
        size_t got = fread(blockBuf.data(), 1, (size_t)want, fp);
        blockFrames = (uint32_t)(got / (size_t)fmt.channels);
        blockIndex = idx;
        return blockFrames > 0;
    }

public:
    DsfCodec(const std::string& path, std::string* err) {
        fp = fopen(path.c_str(), "rb");
        if (!fp) { if (err) *err = "cannot open DSF"; return; }
        uint8_t hdr[28];
        if (fread(hdr, 1, 28, fp) != 28 || memcmp(hdr, "DSD ", 4) != 0) { if (err) *err = "not DSF"; return; }
        uint64_t dsdChunkSize = rdLE64(hdr + 4);
        if (dsdChunkSize < 28) { if (err) *err = "bad DSF header"; return; }
        if (fseeko(fp, (off_t)dsdChunkSize, SEEK_SET) != 0) { if (err) *err = "bad DSF offset"; return; }
        uint32_t ch = 0, rate = 0, bits = 1;
        uint64_t sampleCountBits = 0;
        dataStart = -1; dataBytes = 0;
        for (int guard = 0; guard < 8; guard++) {
            uint8_t chdr[12];
            size_t n = fread(chdr, 1, 12, fp);
            if (n < 12) break;
            uint64_t csize = rdLE64(chdr + 4);
            int64_t bodyPos = ftello(fp);
            if (memcmp(chdr, "fmt ", 4) == 0) {
                uint8_t f[52];
                size_t want = (size_t)std::min<uint64_t>(csize, sizeof(f));
                if (fread(f, 1, want, fp) < 48) break;
                // fmt 块体：formatVersion(0) formatID(4) channelType(8) channelNum(12)
                // samplingFrequency(16) bitsPerSample(20) sampleCount(24) blockSizePerChannel(32)
                uint32_t channelNum = rdLE32(f + 12);
                uint32_t samplingFreq = rdLE32(f + 16);
                uint32_t bitsPerSample = rdLE32(f + 20);
                uint64_t sc = rdLE64(f + 24);
                uint32_t bs = rdLE32(f + 32);
                ch = channelNum; rate = samplingFreq; sampleCountBits = sc; blockSize = bs > 0 ? bs : 4096; bits = bitsPerSample;
            } else if (memcmp(chdr, "data", 4) == 0) {
                dataStart = bodyPos;
                dataBytes = (int64_t)csize > 12 ? (int64_t)(csize - 12) : 0;
                // 与 DSD 块一致：DSF 的块大小包含 12 字节块头
                if (dataBytes == 0) dataBytes = (int64_t)csize;
                break;
            }
            if (csize < 12) break;
            if (fseeko(fp, (off_t)(bodyPos + (int64_t)csize - 12), SEEK_SET) != 0) break;
        }
        if (ch < 1 || ch > 2 || rate < 1000 || dataStart < 0) { if (err) *err = "unsupported DSF layout"; return; }
        (void)bits;
        fmt.container = C_DSF; fmt.codec = "DSF DSD"; fmt.channels = (int)ch; fmt.dsdRate = (int)rate;
        fmt.sampleRate = (int)rate; fmt.bitsPerSample = 1; fmt.isDsd = 1; fmt.canSeek = 1;
        totalFrames = (int64_t)(sampleCountBits / 8);
        int64_t maxBytesFrames = dataBytes / (int64_t)ch;
        if (totalFrames <= 0 || totalFrames > maxBytesFrames) totalFrames = maxBytesFrames;
        fmt.totalFrames = totalFrames;
        fmt.bitrate = (int64_t)rate * ch;
    }
    ~DsfCodec() override { if (fp) fclose(fp); }
    const FormatInfo& info() const override { return fmt; }

    int Read(uint8_t* out, int count) override {
        if (!fp || count <= 0 || curFrame >= totalFrames) return 0;
        int maxFrames = count / fmt.channels;
        int done = 0;
        while (done < maxFrames && curFrame < totalFrames) {
            int64_t idx = curFrame / blockSize;
            uint32_t off = (uint32_t)(curFrame % blockSize);
            if (!loadBlock(idx)) break;
            if (off >= blockFrames) { curFrame = (idx + 1) * (int64_t)blockSize; blockIndex = -1; continue; }
            int n = (int)std::min<int64_t>(std::min<int64_t>(maxFrames - done, (int64_t)blockFrames - off), totalFrames - curFrame);
            for (int i = 0; i < n; i++) {
                for (int c = 0; c < fmt.channels; c++) {
                    uint8_t b = blockBuf[(size_t)c * blockSize + off + i];
                    out[(done + i) * fmt.channels + c] = bitReverse8(b);
                }
            }
            done += n; curFrame += n;
        }
        return done * fmt.channels;
    }

    bool SeekToFrame(int64_t frame) override {
        if (frame < 0) frame = 0;
        if (frame > totalFrames) frame = totalFrames;
        curFrame = frame; blockIndex = -1; return true;
    }
};

// --------------------------- DFF (DSDIFF) ---------------------------
class DffCodec : public CodecInstance {
    FormatInfo fmt;
    FILE* fp = nullptr;
    int64_t dataStart = 0;
    int64_t dataBytes = 0;
    int64_t totalFrames = 0;
    int64_t curFrame = 0;

    bool parseProp(uint64_t size) {
        int64_t end = ftello(fp) + (int64_t)size;
        uint8_t form[4];
        if (fread(form, 1, 4, fp) != 4) return false;
        int rate = 0, ch = 0;
        while (ftello(fp) + 12 <= end) {
            uint8_t h[12];
            if (fread(h, 1, 12, fp) != 12) break;
            uint64_t cs = rdBE64(h + 4);
            int64_t body = ftello(fp);
            if (memcmp(h, "FS  ", 4) == 0) {
                uint8_t b[4]; if (cs >= 4 && fread(b, 1, 4, fp) == 4) rate = (int)rdBE32(b);
            } else if (memcmp(h, "CHNL", 4) == 0) {
                if (cs >= 2 && cs <= 64) { uint8_t b[64]; if (fread(b, 1, (size_t)cs, fp) == cs) ch = rdBE16(b); }
            }
            int64_t next = body + (int64_t)cs + (int64_t)(cs & 1);
            if (fseeko(fp, (off_t)next, SEEK_SET) != 0) break;
        }
        if (rate > 0) fmt.dsdRate = rate;
        if (ch > 0) fmt.channels = ch;
        return fseeko(fp, (off_t)end, SEEK_SET) == 0;
    }

public:
    DffCodec(const std::string& path, std::string* err) {
        fp = fopen(path.c_str(), "rb");
        if (!fp) { if (err) *err = "cannot open DFF"; return; }
        uint8_t h[12];
        if (fread(h, 1, 12, fp) != 12 || memcmp(h, "FRM8", 4) != 0) { if (err) *err = "not DFF"; return; }
        uint64_t frm8Size = rdBE64(h + 4);
        int64_t fileEnd = ftello(fp) - 12 + (int64_t)frm8Size + 12;
        uint8_t form[4];
        if (fread(form, 1, 4, fp) != 4 || memcmp(form, "DSD ", 4) != 0) { if (err) *err = "not DSDIFF"; return; }
        fmt.channels = 0; fmt.dsdRate = 0;
        while (ftello(fp) + 12 <= fileEnd) {
            uint8_t chdr[12];
            if (fread(chdr, 1, 12, fp) != 12) break;
            uint64_t csize = rdBE64(chdr + 4);
            int64_t body = ftello(fp);
            if (memcmp(chdr, "PROP", 4) == 0) {
                parseProp(csize);
            } else if (memcmp(chdr, "DSD ", 4) == 0) {
                dataStart = body; dataBytes = (int64_t)csize; break;
            }
            int64_t next = body + (int64_t)csize + (int64_t)(csize & 1);
            if (fseeko(fp, (off_t)next, SEEK_SET) != 0) break;
        }
        if (fmt.channels < 1 || fmt.channels > 2 || fmt.dsdRate < 1000 || dataStart < 0) { if (err) *err = "unsupported DFF layout"; return; }
        fmt.container = C_DFF; fmt.codec = "DFF DSD"; fmt.sampleRate = fmt.dsdRate; fmt.bitsPerSample = 1;
        fmt.isDsd = 1; fmt.canSeek = 1;
        totalFrames = dataBytes / fmt.channels;
        fmt.totalFrames = totalFrames;
        fmt.bitrate = (int64_t)fmt.dsdRate * fmt.channels;
    }
    ~DffCodec() override { if (fp) fclose(fp); }
    const FormatInfo& info() const override { return fmt; }

    int Read(uint8_t* out, int count) override {
        if (!fp || count <= 0 || curFrame >= totalFrames) return 0;
        int maxFrames = count / fmt.channels;
        int n = (int)std::min<int64_t>(maxFrames, totalFrames - curFrame);
        int64_t off = dataStart + curFrame * fmt.channels;
        if (fseeko(fp, (off_t)off, SEEK_SET) != 0) return 0;
        size_t got = fread(out, 1, (size_t)n * fmt.channels, fp);
        int frames = (int)(got / fmt.channels);
        curFrame += frames;
        return frames * fmt.channels;
    }
    bool SeekToFrame(int64_t frame) override {
        if (frame < 0) frame = 0;
        if (frame > totalFrames) frame = totalFrames;
        curFrame = frame; return true;
    }
};

// --------------------------- WavPack ---------------------------
class WavPackCodec : public CodecInstance {
    FormatInfo fmt;
    WavpackContext* wpc = nullptr;
    int bytesPerSample = 2;
    int outBytes = 2;
    int64_t totalFrames = 0;
    int64_t curFrame = 0;

public:
    WavPackCodec(const std::string& path, std::string* err) {
        char emsg[160] = {0};
        wpc = WavpackOpenFileInput(path.c_str(), emsg, OPEN_NORMALIZE, 0);
        if (!wpc) { if (err) *err = std::string("wavpack open: ") + emsg; return; }
        int ch = WavpackGetNumChannels(wpc);
        int rate = WavpackGetSampleRate(wpc);
        int bits = WavpackGetBitsPerSample(wpc);
        bytesPerSample = WavpackGetBytesPerSample(wpc);
        if (bytesPerSample < 1) bytesPerSample = 2;
        if (bytesPerSample < 2) outBytes = 2;
        else if (bytesPerSample == 2) outBytes = 2;
        else if (bytesPerSample == 3) outBytes = 3;
        else outBytes = 4;
        if (ch < 1 || ch > 2 || rate < 1000) { if (err) *err = "unsupported WavPack params"; WavpackCloseFile(wpc); wpc = nullptr; return; }
        fmt.container = C_WAVPACK; fmt.codec = "WavPack"; fmt.channels = ch; fmt.sampleRate = rate;
        fmt.bitsPerSample = outBytes * 8; fmt.isDsd = 0; fmt.dsdRate = 0; fmt.canSeek = 1;
        totalFrames = WavpackGetNumSamples64(wpc);
        if (totalFrames < 0) totalFrames = 0;
        fmt.totalFrames = totalFrames;
        fmt.bitrate = (int64_t)rate * ch * outBytes * 8;
        (void)bits;
    }
    ~WavPackCodec() override { if (wpc) WavpackCloseFile(wpc); }
    const FormatInfo& info() const override { return fmt; }

    int Read(uint8_t* out, int count) override {
        if (!wpc || count <= 0) return 0;
        int frameBytes = fmt.channels * outBytes;
        int wantFrames = count / frameBytes;
        if (wantFrames <= 0) return 0;
        std::vector<int32_t> tmp((size_t)wantFrames * fmt.channels);
        uint32_t got = WavpackUnpackSamples(wpc, tmp.data(), (uint32_t)wantFrames);
        if (got == 0) return 0;
        uint8_t* dst = out;
        for (size_t i = 0; i < (size_t)got * fmt.channels; i++) {
            int32_t s = tmp[i];
            if (outBytes == 2) {
                int32_t v;
                if (bytesPerSample < 2) v = (s - 128) << 8;
                else v = s;
                if (v > 32767) v = 32767; if (v < -32768) v = -32768;
                dst[0] = (uint8_t)(v & 0xFF); dst[1] = (uint8_t)((v >> 8) & 0xFF); dst += 2;
            } else if (outBytes == 3) {
                int32_t v = s;
                if (v > 8388607) v = 8388607; if (v < -8388608) v = -8388608;
                dst[0] = (uint8_t)(v & 0xFF); dst[1] = (uint8_t)((v >> 8) & 0xFF); dst[2] = (uint8_t)((v >> 16) & 0xFF); dst += 3;
            } else {
                uint32_t u = (uint32_t)s;
                dst[0] = (uint8_t)(u & 0xFF); dst[1] = (uint8_t)((u >> 8) & 0xFF);
                dst[2] = (uint8_t)((u >> 16) & 0xFF); dst[3] = (uint8_t)((u >> 24) & 0xFF); dst += 4;
            }
        }
        curFrame += got;
        return (int)(got * frameBytes);
    }
    bool SeekToFrame(int64_t frame) override {
        if (!wpc) return false;
        if (frame < 0) frame = 0;
        if (totalFrames > 0 && frame > totalFrames) frame = totalFrames;
        int ok = WavpackSeekSample64(wpc, frame);
        if (ok) curFrame = frame;
        return ok != 0;
    }
};

// --------------------------- APE (Monkey's Audio SDK) ---------------------------
static std::wstring utf8ToWide(const std::string& s) {
    std::wstring out;
    size_t i = 0;
    while (i < s.size()) {
        unsigned char c = (unsigned char)s[i];
        uint32_t cp = c;
        int extra = 0;
        if (c >= 0xF0) { cp = c & 0x07; extra = 3; }
        else if (c >= 0xE0) { cp = c & 0x0F; extra = 2; }
        else if (c >= 0xC0) { cp = c & 0x1F; extra = 1; }
        i++;
        for (int k = 0; k < extra && i < s.size(); k++, i++) cp = (cp << 6) | (s[i] & 0x3F);
        out.push_back((wchar_t)cp);
    }
    return out;
}

class ApeCodec : public CodecInstance {
    FormatInfo fmt;
    APE::IAPEDecompress* dec = nullptr;
    int blockAlign = 4;
    int64_t totalFrames = 0;

public:
    ApeCodec(const std::string& path, std::string* err) {
        int ec = 0;
        std::wstring wp = utf8ToWide(path);
        dec = CreateIAPEDecompress(wp.c_str(), &ec, true, false, false);
        if (!dec) { if (err) *err = "MAC open failed: " + std::to_string(ec); return; }
        int ch = (int)dec->GetInfo(APE::IAPEDecompress::APE_INFO_CHANNELS);
        int rate = (int)dec->GetInfo(APE::IAPEDecompress::APE_INFO_SAMPLE_RATE);
        int bits = (int)dec->GetInfo(APE::IAPEDecompress::APE_INFO_BITS_PER_SAMPLE);
        blockAlign = (int)dec->GetInfo(APE::IAPEDecompress::APE_INFO_BLOCK_ALIGN);
        totalFrames = dec->GetInfo(APE::IAPEDecompress::APE_INFO_TOTAL_BLOCKS);
        if (ch < 1 || ch > 2 || rate < 1000 || bits < 8) { if (err) *err = "unsupported APE params"; delete dec; dec = nullptr; return; }
        int bytes = bits <= 16 ? 2 : (bits <= 24 ? 3 : 4);
        fmt.container = C_APE; fmt.codec = "Monkey's Audio"; fmt.channels = ch; fmt.sampleRate = rate;
        fmt.bitsPerSample = bytes * 8; fmt.isDsd = 0; fmt.canSeek = 1;
        fmt.totalFrames = totalFrames;
        fmt.bitrate = (int64_t)dec->GetInfo(APE::IAPEDecompress::APE_INFO_AVERAGE_BITRATE);
        blockAlign = ch * bytes;
    }
    ~ApeCodec() override { if (dec) delete dec; }
    const FormatInfo& info() const override { return fmt; }

    int Read(uint8_t* out, int count) override {
        if (!dec || count <= 0) return 0;
        int wantFrames = count / blockAlign;
        if (wantFrames <= 0) return 0;
        int64_t got = 0;
        int rc = dec->GetData(out, wantFrames, &got);
        if (rc != 0 || got <= 0) return 0;
        return (int)(got * blockAlign);
    }
    bool SeekToFrame(int64_t frame) override {
        if (!dec) return false;
        if (frame < 0) frame = 0;
        if (totalFrames > 0 && frame > totalFrames) frame = totalFrames;
        return dec->Seek(frame) == 0;
    }
};

// --------------------------- ALAC (Apple ALACDecoder, Apache-2.0) ---------------------------
static bool readMp4Box(FILE* fp, int64_t& pos, int64_t limit, uint32_t& type, uint64_t& bodyPos, uint64_t& bodySize) {
    if (pos + 8 > limit) return false;
    if (fseeko(fp, (off_t)pos, SEEK_SET) != 0) return false;
    uint8_t h[16];
    if (fread(h, 1, 8, fp) != 8) return false;
    uint64_t size = rdBE32(h);
    type = rdBE32(h + 4);
    int hdr = 8;
    if (size == 1) {
        if (fread(h + 8, 1, 8, fp) != 8) return false;
        size = rdBE64(h + 8); hdr = 16;
    } else if (size == 0) {
        size = (uint64_t)(limit - pos);
    }
    if (size < (uint64_t)hdr || pos + (int64_t)size > limit) return false;
    bodyPos = (uint64_t)(pos + hdr);
    bodySize = size - (uint64_t)hdr;
    return true;
}

class AlacCodec : public CodecInstance {
    struct Packet { int64_t off; uint32_t size; uint32_t dur; };
    FormatInfo fmt;
    FILE* fp = nullptr;
    std::vector<Packet> packets;
    std::vector<std::pair<int64_t, int64_t>> stts;   // (count, duration)
    std::vector<uint32_t> stsz;
    std::vector<std::pair<uint32_t, std::pair<uint32_t, uint32_t>>> stsc; // firstChunk, samplesPerChunk, descIndex
    std::vector<uint64_t> chunkOffsets;
    int64_t timescale = 0;
    int64_t totalSamples = 0;
    ALACDecoder* dec = nullptr;
    uint8_t cookie[32];
    uint32_t cookieLen = 24;
    uint32_t bits = 16;
    int bytesPerSample = 2;
    int64_t curFrame = 0;
    int64_t curPacket = -1;
    std::vector<uint8_t> pktBuf;
    std::vector<uint8_t> pcmBuf;
    uint32_t pcmFrames = 0;
    uint32_t pcmPos = 0;
    int64_t pcmStartFrame = 0;

    static bool parseStsd(FILE* fp, uint64_t bodyPos, uint64_t bodySize, uint8_t* cookieOut, uint32_t* cookieLenOut,
                          int* channels, int* rate, uint32_t* frameLen) {
        uint8_t meta[16];
        if (bodySize < 16) return false;
        if (fseeko(fp, (off_t)bodyPos, SEEK_SET) != 0 || fread(meta, 1, 8, fp) != 8) return false;
        uint32_t count = rdBE32(meta + 4);
        if (count == 0) return false;
        int64_t pos = (int64_t)bodyPos + 8;
        uint64_t end = bodyPos + bodySize;
        for (uint32_t i = 0; i < count && (uint64_t)pos + 8 <= end; i++) {
            uint32_t type = 0; uint64_t bp = 0, bs = 0;
            int64_t boxStart = pos;
            if (!readMp4Box(fp, pos, (int64_t)end, type, bp, bs)) return false;
            if (type == 0x616c6163u) { // 'alac'
                std::vector<uint8_t> entry((size_t)bs);
                if (bs < 36 || bs > 4096) return false;
                if (fseeko(fp, (off_t)bp, SEEK_SET) != 0 || fread(entry.data(), 1, (size_t)bs, fp) != bs) return false;
                const uint8_t* p = entry.data();
                // SampleEntry: 6 reserved + 2 dataRefIndex + 2 version + 2 revision + 4 vendor + 2 channels + 2 sampleSize
                // + 2 compressionId + 2 packetSize + 4 sampleRate(16.16) = 28 bytes
                if (bs < 28 + 8) return false;
                *channels = rdBE16(p + 16);
                uint32_t sampleSize = rdBE16(p + 18);
                *rate = (int)(rdBE32(p + 24) >> 16);
                int64_t child = 28;
                int version = rdBE16(p + 8);
                if (version == 1) child += 16;
                else if (version == 2) child += 36;
                while (child + 8 <= (int64_t)bs) {
                    uint32_t ct = rdBE32(p + child + 4);
                    uint32_t cs = rdBE32(p + child);
                    if (cs < 8 || child + cs > (int64_t)bs) break;
                    if (ct == 0x616c6163u) { // 'alac' config atom
                        const uint8_t* c = p + child + 8;
                        uint32_t clen = cs - 8;
                        if (clen >= 28 && rdBE32(c) == 0) { c += 4; clen -= 4; }
                        if (clen < 24) return false;
                        memcpy(cookieOut, c, 24);
                        *cookieLenOut = 24;
                        *frameLen = rdBE32(c);
                        uint32_t bitDepth = c[5];
                        uint32_t cookieCh = c[9];
                        if (cookieCh > 0) *channels = (int)cookieCh;
                        uint32_t cookieRate = rdBE32(c + 20);
                        if (cookieRate > 0) *rate = (int)cookieRate;
                        if (bitDepth > 0 && sampleSize == 0) sampleSize = bitDepth;
                        return true;
                    }
                    child += cs;
                }
            }
            pos = boxStart + (int64_t)((bp - boxStart) + bs);
        }
        return false;
    }

    static bool parseStbl(FILE* fp, uint64_t bodyPos, uint64_t bodySize, AlacCodec* self) {
        int64_t pos = (int64_t)bodyPos;
        int64_t end = (int64_t)(bodyPos + bodySize);
        bool gotStsd = false;
        bool gotStsz = false, gotStsc = false, gotChunks = false;
        while (pos + 8 <= end) {
            uint32_t type = 0; uint64_t bp = 0, bs = 0;
            if (!readMp4Box(fp, pos, end, type, bp, bs)) break;
            if (type == 0x73747364u) { // stsd
                uint8_t cookie[32] = {0}; uint32_t clen = 0; int ch = 0; int rate = 0; uint32_t fl = 4096;
                if (parseStsd(fp, bp, bs, cookie, &clen, &ch, &rate, &fl)) {
                    memcpy(self->cookie, cookie, 24); self->cookieLen = clen;
                    if (ch > 0) self->fmt.channels = ch;
                    if (rate > 0) self->fmt.sampleRate = rate;
                    self->frameLenCfg = fl > 0 ? fl : 4096;
                    gotStsd = true;
                }
            } else if (type == 0x7374737au) { // stsz
                uint8_t h[12];
                if (bs >= 12 && fseeko(fp, (off_t)bp, SEEK_SET) == 0 && fread(h, 1, 12, fp) == 12) {
                    uint32_t fixed = rdBE32(h + 4), n = rdBE32(h + 8);
                    self->stsz.resize(n);
                    if (fixed > 0) { std::fill(self->stsz.begin(), self->stsz.end(), fixed); }
                    else {
                        std::vector<uint8_t> raw((size_t)n * 4);
                        if (n > 0 && fread(raw.data(), 1, raw.size(), fp) == raw.size()) {
                            for (uint32_t i = 0; i < n; i++) self->stsz[i] = rdBE32(raw.data() + (size_t)i * 4);
                        } else self->stsz.clear();
                    }
                    gotStsz = !self->stsz.empty();
                }
            } else if (type == 0x73747363u) { // stsc
                uint8_t h[8];
                if (bs >= 8 && fseeko(fp, (off_t)bp, SEEK_SET) == 0 && fread(h, 1, 8, fp) == 8) {
                    uint32_t n = rdBE32(h + 4);
                    std::vector<uint8_t> raw((size_t)n * 12);
                    if (n == 0 || (n < 100000 && fread(raw.data(), 1, raw.size(), fp) == raw.size())) {
                        self->stsc.clear();
                        for (uint32_t i = 0; i < n; i++) {
                            const uint8_t* e = raw.data() + (size_t)i * 12;
                            self->stsc.push_back({rdBE32(e), {rdBE32(e + 4), rdBE32(e + 8)}});
                        }
                        gotStsc = !self->stsc.empty();
                    }
                }
            } else if (type == 0x73747374u) { // stts
                uint8_t h[8];
                if (bs >= 8 && fseeko(fp, (off_t)bp, SEEK_SET) == 0 && fread(h, 1, 8, fp) == 8) {
                    uint32_t n = rdBE32(h + 4);
                    std::vector<uint8_t> raw((size_t)n * 8);
                    if (n == 0 || (n < 1000000 && fread(raw.data(), 1, raw.size(), fp) == raw.size())) {
                        self->stts.clear();
                        for (uint32_t i = 0; i < n; i++) {
                            const uint8_t* e = raw.data() + (size_t)i * 8;
                            self->stts.push_back({(int64_t)rdBE32(e), (int64_t)rdBE32(e + 4)});
                        }
                    }
                }
            } else if (type == 0x7374636fu || type == 0x636f3634u) { // stco / co64
                uint8_t h[8];
                if (bs >= 8 && fseeko(fp, (off_t)bp, SEEK_SET) == 0 && fread(h, 1, 8, fp) == 8) {
                    uint32_t n = rdBE32(h + 4);
                    self->chunkOffsets.clear();
                    if (type == 0x7374636fu) {
                        std::vector<uint8_t> raw((size_t)n * 4);
                        if (n == 0 || (n < 2000000 && fread(raw.data(), 1, raw.size(), fp) == raw.size())) {
                            for (uint32_t i = 0; i < n; i++) self->chunkOffsets.push_back(rdBE32(raw.data() + (size_t)i * 4));
                            gotChunks = !self->chunkOffsets.empty();
                        }
                    } else {
                        std::vector<uint8_t> raw((size_t)n * 8);
                        if (n == 0 || (n < 2000000 && fread(raw.data(), 1, raw.size(), fp) == raw.size())) {
                            for (uint32_t i = 0; i < n; i++) self->chunkOffsets.push_back(rdBE64(raw.data() + (size_t)i * 8));
                            gotChunks = !self->chunkOffsets.empty();
                        }
                    }
                }
            }
            pos = (int64_t)(bp + bs);
        }
        return gotStsd && gotStsz && gotStsc && gotChunks;
    }

    static bool parseTrak(FILE* fp, uint64_t bodyPos, uint64_t bodySize, AlacCodec* self) {
        int64_t pos = (int64_t)bodyPos;
        int64_t end = (int64_t)(bodyPos + bodySize);
        bool gotStbl = false;
        uint64_t stblPos = 0, stblSize = 0;
        int64_t mdTimescale = 0;
        bool gotMdhd = false;
        while (pos + 8 <= end) {
            uint32_t type = 0; uint64_t bp = 0, bs = 0;
            if (!readMp4Box(fp, pos, end, type, bp, bs)) break;
            if (type == 0x6d646961u) { // mdia
                int64_t p2 = (int64_t)bp, e2 = (int64_t)(bp + bs);
                while (p2 + 8 <= e2) {
                    uint32_t t = 0; uint64_t b = 0, s = 0;
                    if (!readMp4Box(fp, p2, e2, t, b, s)) break;
                    if (t == 0x6d646864u) { // mdhd
                        uint8_t m[32]; size_t want = (size_t)std::min<uint64_t>(s, sizeof(m));
                        if (want >= 20 && fseeko(fp, (off_t)b, SEEK_SET) == 0 && fread(m, 1, want, fp) == want) {
                            int ver = m[0];
                            if (ver == 1 && want >= 28) mdTimescale = (int64_t)rdBE32(m + 20);
                            else if (ver == 0) mdTimescale = (int64_t)rdBE32(m + 12);
                            gotMdhd = mdTimescale > 0;
                        }
                    } else if (t == 0x6d696e66u) { // minf
                        int64_t p3 = (int64_t)b, e3 = (int64_t)(b + s);
                        while (p3 + 8 <= e3) {
                            uint32_t t3 = 0; uint64_t b3 = 0, s3 = 0;
                            if (!readMp4Box(fp, p3, e3, t3, b3, s3)) break;
                            if (t3 == 0x7374626cu) { stblPos = b3; stblSize = s3; gotStbl = true; }
                            p3 = (int64_t)(b3 + s3);
                        }
                    }
                    p2 = (int64_t)(b + s);
                }
            }
            pos = (int64_t)(bp + bs);
        }
        if (!gotMdhd || !gotStbl) return false;
        int64_t saved = self->timescale;
        self->timescale = mdTimescale;
        bool ok = parseStbl(fp, stblPos, stblSize, self);
        if (!ok) { self->timescale = saved; return false; }
        return true;
    }

    bool buildPackets() {
        if (timescale <= 0 || stsz.empty() || stsc.empty() || chunkOffsets.empty()) return false;
        packets.clear(); packets.reserve(stsz.size());
        size_t sample = 0;
        uint32_t stscIdx = 0;
        int64_t sampleCursor = 0;
        for (size_t ci = 0; ci < chunkOffsets.size() && sample < stsz.size(); ci++) {
            uint32_t chunkNum = (uint32_t)(ci + 1);
            while (stscIdx + 1 < stsc.size() && stsc[stscIdx + 1].first <= chunkNum) stscIdx++;
            uint32_t perChunk = stsc[stscIdx].second.first;
            if (perChunk == 0 || perChunk > 4096) return false;
            uint64_t off = chunkOffsets[ci];
            for (uint32_t k = 0; k < perChunk && sample < stsz.size(); k++) {
                uint32_t sz = stsz[sample];
                uint32_t dur = frameLenCfg > 0 ? frameLenCfg : 4096;
                // 按 stts 表推导当前样本时长
                int64_t d = sampleDurationAt((int64_t)sample);
                if (d > 0) dur = (uint32_t)d;
                packets.push_back({(int64_t)off, sz, dur});
                off += sz;
                sampleCursor += dur;
                sample++;
            }
        }
        totalSamples = 0;
        for (const auto& p : packets) totalSamples += p.dur;
        return !packets.empty() && totalSamples > 0;
    }

    int64_t sampleDurationAt(int64_t sampleIndex) const {
        if (stts.empty()) return frameLenCfg;
        int64_t acc = 0;
        for (const auto& e : stts) {
            if (sampleIndex < acc + e.first) return e.second;
            acc += e.first;
        }
        return stts.back().second;
    }

    int64_t sampleStartAt(int64_t sampleIndex) const {
        if (stts.empty()) return sampleIndex * frameLenCfg;
        int64_t acc = 0, start = 0;
        for (const auto& e : stts) {
            if (sampleIndex < acc + e.first) return start + (sampleIndex - acc) * e.second;
            acc += e.first; start += e.first * e.second;
        }
        return start;
    }

    bool decodePacket(int64_t idx) {
        if (!dec || idx < 0 || idx >= (int64_t)packets.size()) return false;
        const Packet& p = packets[(size_t)idx];
        pktBuf.assign(p.size, 0);
        if (p.size == 0 || fseeko(fp, (off_t)p.off, SEEK_SET) != 0 || fread(pktBuf.data(), 1, p.size, fp) != p.size) return false;
        size_t cap = std::max<size_t>((size_t)p.dur * (size_t)fmt.channels * 4 + 64, (size_t)maxFrameBytes + 64);
        pcmBuf.assign(cap, 0);
        BitBuffer bb;
        BitBufferInit(&bb, pktBuf.data(), p.size);
        uint32_t outSamples = 0;
        int32_t rc = dec->Decode(&bb, pcmBuf.data(), p.dur, (uint32_t)fmt.channels, &outSamples);
        if (rc != 0 || outSamples == 0) return false;
        pcmFrames = outSamples; pcmPos = 0;
        pcmStartFrame = sampleStartAt(idx);
        curPacket = idx;
        return true;
    }

    uint32_t frameLenCfg = 4096;
    uint32_t maxFrameBytes = 0;

public:
    AlacCodec() = default;
    AlacCodec(const std::string& path, std::string* err) {
        fp = fopen(path.c_str(), "rb");
        if (!fp) { if (err) *err = "cannot open ALAC"; return; }
        fmt.container = C_ALAC; fmt.codec = "ALAC";
        bool gotMoov = false;
        fseeko(fp, 0, SEEK_END);
        int64_t fileSize = ftello(fp);
        fseeko(fp, 0, SEEK_SET);
        int64_t pos = 0;
        while (pos + 8 <= fileSize) {
            uint32_t type = 0; uint64_t bp = 0, bs = 0;
            if (!readMp4Box(fp, pos, fileSize, type, bp, bs)) break;
            if (type == 0x6d6f6f76u) { // moov
                gotMoov = true;
                int64_t p = (int64_t)bp, e = (int64_t)(bp + bs);
                while (p + 8 <= e) {
                    uint32_t t = 0; uint64_t b = 0, s = 0;
                    if (!readMp4Box(fp, p, e, t, b, s)) break;
                    if (t == 0x7472616bu) { // trak
                        AlacCodec probe;
                        probe.timescale = timescale;
                        if (parseTrak(fp, b, s, &probe) && probe.fmt.channels > 0) {
                            // 将解析结果搬到 this
                            memcpy(cookie, probe.cookie, 24); cookieLen = probe.cookieLen;
                            frameLenCfg = probe.frameLenCfg; timescale = probe.timescale;
                            stts = std::move(probe.stts); stsz = std::move(probe.stsz);
                            stsc = std::move(probe.stsc); chunkOffsets = std::move(probe.chunkOffsets);
                            fmt.channels = probe.fmt.channels; fmt.sampleRate = probe.fmt.sampleRate;
                            bits = 16;
                            break;
                        }
                    }
                    p = (int64_t)(b + s);
                }
                if (fmt.channels > 0) break;
            }
            pos = (int64_t)(bp + bs);
        }
        if (!gotMoov || fmt.channels < 1 || fmt.channels > 2 || fmt.sampleRate < 1000) { if (err) *err = "unsupported ALAC layout"; return; }
        // cookie: frameLength(0) bitDepth(5) numChannels(9) maxFrameBytes(12) sampleRate(20)
        bits = cookie[5];
        maxFrameBytes = rdBE32(cookie + 12);
        fmt.sampleRate = (int)rdBE32(cookie + 20);
        int outBits = bits <= 16 ? 16 : (bits <= 24 ? 24 : 32);
        fmt.bitsPerSample = outBits; bytesPerSample = outBits / 8;
        fmt.isDsd = 0; fmt.canSeek = 1;
        dec = new ALACDecoder();
        int32_t rc = dec->Init(cookie, cookieLen);
        if (rc != 0) { if (err) *err = "ALAC init failed " + std::to_string(rc); delete dec; dec = nullptr; return; }
        if (!buildPackets()) { if (err) *err = "ALAC sample table invalid"; delete dec; dec = nullptr; return; }
        fmt.totalFrames = totalSamples;
        double durSec = timescale > 0 ? (double)totalSamples / (double)timescale : 0;
        fmt.bitrate = durSec > 0 ? (int64_t)((double)fileSize * 8.0 / durSec) : 0;
    }
    ~AlacCodec() override { if (dec) delete dec; if (fp) fclose(fp); }

    const FormatInfo& info() const override { return fmt; }

    int Read(uint8_t* out, int count) override {
        if (!dec || !fp || count <= 0 || curFrame >= totalSamples) return 0;
        int frameBytes = fmt.channels * bytesPerSample;
        int wantFrames = count / frameBytes;
        if (wantFrames <= 0) return 0;
        int done = 0;
        while (done < wantFrames && curFrame < totalSamples) {
            if (curPacket < 0 || curFrame < pcmStartFrame || curFrame >= pcmStartFrame + (int64_t)pcmFrames) {
                // 定位到包含 curFrame 的包
                int64_t lo = 0, hi = (int64_t)packets.size() - 1, found = -1;
                while (lo <= hi) {
                    int64_t mid = (lo + hi) / 2;
                    int64_t st = sampleStartAt(mid), en = st + packets[(size_t)mid].dur;
                    if (curFrame < st) hi = mid - 1;
                    else if (curFrame >= en) lo = mid + 1;
                    else { found = mid; break; }
                }
                if (found < 0) break;
                if (!decodePacket(found)) break;
                if (curFrame > pcmStartFrame) pcmPos = (uint32_t)(curFrame - pcmStartFrame);
                else pcmPos = 0;
                curFrame = pcmStartFrame + pcmPos;
            }
            if (curPacket < 0) break;
            uint32_t avail = pcmFrames - pcmPos;
            int n = (int)std::min<uint32_t>(avail, (uint32_t)std::min<int64_t>(wantFrames - done, totalSamples - curFrame));
            if (n <= 0) break;
            memcpy(out + (size_t)done * frameBytes, pcmBuf.data() + (size_t)pcmPos * frameBytes, (size_t)n * frameBytes);
            done += n; pcmPos += (uint32_t)n; curFrame += n;
            if (pcmPos >= pcmFrames) curPacket = -1;
        }
        return done * frameBytes;
    }

    bool SeekToFrame(int64_t frame) override {
        if (frame < 0) frame = 0;
        if (frame > totalSamples) frame = totalSamples;
        curFrame = frame; curPacket = -1; pcmFrames = 0; pcmPos = 0;
        return true;
    }
};

static std::unique_ptr<CodecInstance> CreateCodec(int container, const std::string& path, std::string* error) {
    if (container == C_ALAC) return std::unique_ptr<CodecInstance>(new AlacCodec(path, error));
    if (container == C_DSF) return std::unique_ptr<CodecInstance>(new DsfCodec(path, error));
    if (container == C_DFF) return std::unique_ptr<CodecInstance>(new DffCodec(path, error));
    if (container == C_WAVPACK) return std::unique_ptr<CodecInstance>(new WavPackCodec(path, error));
    if (container == C_APE) return std::unique_ptr<CodecInstance>(new ApeCodec(path, error));
    if (error) *error = "native codec not built for this container";
    return nullptr;
}

struct Handle {
    std::unique_ptr<CodecInstance> codec;
};

} // namespace fairyaudio

using namespace fairyaudio;

extern "C" JNIEXPORT jlong JNICALL
Java_com_fairy_music_audio_JniCodecBinding_nativeOpen(JNIEnv* env, jclass, jstring filePath, jint container) {
    if (filePath == nullptr) return 0;
    const char* utf = env->GetStringUTFChars(filePath, nullptr);
    std::string path(utf ? utf : "");
    if (utf) env->ReleaseStringUTFChars(filePath, utf);
    std::string error;
    std::unique_ptr<CodecInstance> instance;
    try { instance = CreateCodec(container, path, &error); }
    catch (...) { instance.reset(); }
    if (!instance) return 0;
    const FormatInfo& f = instance->info();
    if (f.channels <= 0 || f.sampleRate <= 0 || f.codec.empty()) return 0;
    Handle* h = new Handle();
    h->codec = std::move(instance);
    return reinterpret_cast<jlong>(h);
}

extern "C" JNIEXPORT jboolean JNICALL
Java_com_fairy_music_audio_JniCodecBinding_nativeGetInfo(JNIEnv* env, jclass, jlong handle, jintArray infoArr, jlongArray longsArr, jobjectArray textArr) {
    Handle* h = reinterpret_cast<Handle*>(handle);
    if (!h || !h->codec || !infoArr || !longsArr || !textArr) return JNI_FALSE;
    const FormatInfo& f = h->codec->info();
    jint info[7] = { f.container, f.sampleRate, f.bitsPerSample, f.channels, f.isDsd, f.dsdRate, f.canSeek };
    jlong longs[2] = { (jlong)f.totalFrames, (jlong)f.bitrate };
    env->SetIntArrayRegion(infoArr, 0, 7, info);
    env->SetLongArrayRegion(longsArr, 0, 2, longs);
    for (int i = 0; i < 10; i++) env->SetObjectArrayElement(textArr, i, nullptr);
    env->SetObjectArrayElement(textArr, 0, env->NewStringUTF(f.codec.c_str()));
    return JNI_TRUE;
}

extern "C" JNIEXPORT jint JNICALL
Java_com_fairy_music_audio_JniCodecBinding_nativeRead(JNIEnv* env, jclass, jlong handle, jbyteArray buffer, jint offset, jint count) {
    Handle* h = reinterpret_cast<Handle*>(handle);
    if (!h || !h->codec || !buffer || count <= 0) return 0;
    jsize len = env->GetArrayLength(buffer);
    if (offset < 0 || offset >= len) return 0;
    if (count > len - offset) count = len - offset;
    std::vector<uint8_t> tmp((size_t)count);
    int n = 0;
    try { n = h->codec->Read(tmp.data(), count); } catch (...) { n = 0; }
    if (n <= 0) return 0;
    if (n > count) n = count;
    env->SetByteArrayRegion(buffer, offset, n, reinterpret_cast<const jbyte*>(tmp.data()));
    return n;
}

extern "C" JNIEXPORT jboolean JNICALL
Java_com_fairy_music_audio_JniCodecBinding_nativeSeek(JNIEnv* env, jclass, jlong handle, jlong frameIndex) {
    Handle* h = reinterpret_cast<Handle*>(handle);
    if (!h || !h->codec) return JNI_FALSE;
    bool ok = false;
    try { ok = h->codec->SeekToFrame((int64_t)frameIndex); } catch (...) { ok = false; }
    return ok ? JNI_TRUE : JNI_FALSE;
}

extern "C" JNIEXPORT void JNICALL
Java_com_fairy_music_audio_JniCodecBinding_nativeClose(JNIEnv* env, jclass, jlong handle) {
    Handle* h = reinterpret_cast<Handle*>(handle);
    if (!h) return;
    delete h;
}