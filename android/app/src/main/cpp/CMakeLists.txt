# Fairy Music v7 Android 独立解码库构建框架（可选；不启用时 MediaCodec 仍可播放原生格式）
# 工具链：Android NDK r26+ / CMake 3.22+
cmake_minimum_required(VERSION 3.22)
project(fairy_codecs CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# 第三方轻量解码库（需要按各自仓库/发布包准备源码或预编译 .so）
# option(FAIRY_HAVE_WAVPACK "libwavpack (BSD-3-Clause)" OFF)
# option(FAIRY_HAVE_DSD "dsd2pcm + DSF/DFF demux (BSD-3-Clause)" OFF)
# option(FAIRY_HAVE_ALAC "Apple ALAC (Apache-2.0)" OFF)
# option(FAIRY_HAVE_APE "Monkey's Audio SDK (BSD-3-Clause)" OFF)
# option(FAIRY_HAVE_VORBIS "libvorbis (BSD-3-Clause)" OFF)
# option(FAIRY_HAVE_OPUS "libopus (BSD-3-Clause)" OFF)

add_library(fairy_codecs SHARED
    fairy_codecs.cpp
)

target_link_libraries(fairy_codecs
    android
    log
)

# 示例：启用 libwavpack 时取消注释并链接预编译静态/动态库
# target_compile_definitions(fairy_codecs PRIVATE FAIRY_HAVE_WAVPACK=1)
# target_include_directories(fairy_codecs PRIVATE ${CMAKE_SOURCE_DIR}/third_party/wavpack/include)
# target_link_libraries(fairy_codecs PRIVATE ${CMAKE_SOURCE_DIR}/third_party/wavpack/lib/${ANDROID_ABI}/libwavpack.a)

# 产物放入 app/src/main/jniLibs/<abi>/libfairy_codecs.so，由 build-apk.ps1 一起打包