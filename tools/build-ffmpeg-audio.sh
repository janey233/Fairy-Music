#!/usr/bin/env bash
# 构建最小化的纯音频 FFmpeg（Windows x64，LGPL 动态链接）
# - 只保留本地母带转码需要的音频解复用器、音频解码器、FLAC 编码器/封装器
# - 移除全部视频编解码、网络协议、滤镜、硬件加速、外部依赖与 ffplay/ffprobe
# - 共享库方式分发，满足 LGPL 的可替换/重链接要求，同时让体积从此前 130MB+ 降到数 MB
#
# 产物目录（默认 dist-ffmpeg/audio-only）：
#   ffmpeg.exe
#   avcodec-*.dll / avformat-*.dll / avutil-*.dll / swresample-*.dll
#   ffmpeg-LICENSE.txt
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FFMPEG_COMMIT="2f9b44c128c0c386325982e55d1fabb22c408c40"
FFMPEG_VERSION="N-130592-g2f9b44c128-20261223-audio-only"
FFMPEG_SOURCE_SHA256="2806c4b503d88236299c746b8b4ee394daca2f78ee01ff61906af2b94ffee6d6"
FFMPEG_SOURCE_URL="https://github.com/FFmpeg/FFmpeg/archive/${FFMPEG_COMMIT}.tar.gz"

OUT_DIR="${OUT_DIR:-$ROOT/dist-ffmpeg/audio-only}"
WORK_DIR="${WORK_DIR:-$ROOT/tools/.cache/ffmpeg-audio}"
JOBS="${JOBS:-$(nproc 2>/dev/null || echo 4)}"

mkdir -p "$WORK_DIR" "$OUT_DIR"

TARBALL="$WORK_DIR/ffmpeg-src-${FFMPEG_COMMIT}.tar.gz"
if ! printf '%s  %s\n' "$FFMPEG_SOURCE_SHA256" "$TARBALL" | sha256sum -c - >/dev/null 2>&1; then
  echo "[ffmpeg-audio] 下载固定源码 ${FFMPEG_COMMIT:0:12}…"
  rm -f "$TARBALL.part"
  curl -fL --retry 3 --retry-delay 2 --connect-timeout 30 -o "$TARBALL.part" "$FFMPEG_SOURCE_URL"
  mv "$TARBALL.part" "$TARBALL"
fi
printf '%s  %s\n' "$FFMPEG_SOURCE_SHA256" "$TARBALL" | sha256sum -c -

SRC_DIR="$WORK_DIR/ffmpeg-src-${FFMPEG_COMMIT}"
if [ ! -f "$SRC_DIR/configure" ]; then
  rm -rf "$SRC_DIR"
  mkdir -p "$SRC_DIR"
  tar -xzf "$TARBALL" --strip-components=1 -C "$SRC_DIR"
fi

BUILD_DIR="$WORK_DIR/build-${FFMPEG_COMMIT}"
STAGE_DIR="$WORK_DIR/stage-${FFMPEG_COMMIT}"
rm -rf "$BUILD_DIR" "$STAGE_DIR"
mkdir -p "$BUILD_DIR" "$STAGE_DIR"
cd "$BUILD_DIR"

# 解码器：只包含本地母带/无损封装可能用到的音频解码器，不含任何视频解码器
DECODERS="aac,aac_fixed,ac3,ac3_fixed,alac,ape,dca,dsd_lsbf,dsd_lsbf_planar,dsd_msbf,dsd_msbf_planar,eac3,flac,mlp,mp1,mp1float,mp2,mp2float,mp3,mp3float,mpc7,mpc8,opus,tak,truehd,tta,vorbis,wavpack,wmalossless,wmapro,wmav1,wmav2,wmavoice,pcm_alaw,pcm_mulaw,pcm_s8,pcm_u8,pcm_s16le,pcm_s16be,pcm_s24le,pcm_s24be,pcm_s32le,pcm_s32be,pcm_f32le,pcm_f32be,pcm_f64le,pcm_f64be,pcm_s16le_planar,pcm_s24le_planar,pcm_s32le_planar,pcm_s16be_planar,pcm_s8_planar,pcm_u16le,pcm_u16be,pcm_u24le,pcm_u24be,pcm_u32le,pcm_u32be,pcm_s64le,pcm_s64be,pcm_bluray,pcm_dvd,adpcm_ima_qt,adpcm_ima_wav,adpcm_ms,mace3,mace6"
# 解复用器：AIFF/WAV、APE、WMA(ASF)、CAF、DSF、FLAC、MKA(Matroska)、ALAC(MOV)、MPC、OGG、TAK、TTA、WV/W64
DEMUXERS="aiff,ape,asf,caf,dsf,flac,matroska,mov,mpc,mpc8,ogg,tak,tta,wav,w64,wv"
# 解析器：仅音频
PARSERS="aac,ac3,dca,flac,mlp,mpegaudio,opus,tak,vorbis"

echo "[ffmpeg-audio] configure (audio-only, shared LGPL, no network/video/filters)"
"$SRC_DIR/configure" \
  --prefix="$STAGE_DIR" \
  --arch=x86_64 \
  --target-os=mingw32 \
  --enable-shared \
  --disable-static \
  --disable-pthreads \
  --enable-w32threads \
  --disable-everything \
  --enable-ffmpeg \
  --disable-autodetect \
  --disable-network \
  --disable-doc \
  --disable-debug \
  --disable-avdevice \
  --disable-swscale \
  --disable-ffplay \
  --disable-ffprobe \
  --disable-iconv \
  --disable-zlib \
  --disable-bzlib \
  --disable-lzma \
  --enable-protocol=file \
  --enable-demuxer="$DEMUXERS" \
  --enable-muxer=flac \
  --enable-encoder=flac \
  --enable-decoder="$DECODERS" \
  --enable-parser="$PARSERS" \
  --extra-cflags="-O2" \
  --extra-ldflags="-static-libgcc"

make -j"$JOBS"
make install

BIN_STAGE="$STAGE_DIR/bin"
if [ ! -f "$BIN_STAGE/ffmpeg.exe" ]; then
  echo "[ffmpeg-audio] 构建失败：未生成 ffmpeg.exe" >&2
  exit 1
fi

rm -rf "$OUT_DIR"
mkdir -p "$OUT_DIR"
cp "$BIN_STAGE/ffmpeg.exe" "$OUT_DIR/ffmpeg.exe"
cp "$BIN_STAGE"/*.dll "$OUT_DIR/"
cp "$SRC_DIR/COPYING.LGPLv3" "$OUT_DIR/ffmpeg-LICENSE.txt"

# 去掉调试符号，保持 DLL 可被替换（LGPL 动态链接）
strip --strip-unneeded "$OUT_DIR/ffmpeg.exe" "$OUT_DIR"/*.dll 2>/dev/null || true

# 运行自检（在 MSYS2 / 正常 Windows 环境均可直接执行）
"$OUT_DIR/ffmpeg.exe" -hide_banner -version | head -4
echo "[ffmpeg-audio] 产物："
ls -lh "$OUT_DIR"
echo "[ffmpeg-audio] 完成 → $OUT_DIR"