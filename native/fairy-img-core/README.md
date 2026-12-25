# FairyImgCore（Rust 原生图像子进程）

纯 Rust 实现的可选原生图像缩略图工作进程，源码随仓库版本控制，编译产物位于 `tools/audio-host/bin/FairyImgCore.exe`（随 `extra-resource` 进入安装目录 `resources/audio/FairyImgCore.exe`，约 1.14 MB，不依赖额外 DLL）。

## 为什么默认关闭热路径？

在真实 Electron 主进程内用 60 张 1200×1200 实生成 JPEG 对比（见 `main/img-native.js`）：

- Chromium Skia `nativeImage`（C++ AVX2）：60 张缩到 96×96 总计约 **268 ms**，主线程 setInterval 最大调度滞后 **0 ms**。
- 纯 Rust `image` crate（Lanczos3）+ JSON/base64 stdio IPC：单进程串行约 **867 ms**（约慢 3 倍），并增加序列化开销。

因此列表小封面热路径**默认仍走最快的 Skia `nativeImage`**（`SONA_ENABLE_RUST_THUMB=1` 可显式开启 Rust 子进程，适合后续批量离线转码等重活）。`FairyImgCore.exe` 通过 stdin EOF 跟随父进程退出，另带 15 秒闲置自动回收与 3 次失败 120 秒熔断回退。

## 正式默认开启的收益（与缩放引擎无关）

1. `fetchScaledImage` 先查 `thumbCache` 内存再查磁盘缓存，命中时**不再调用 `fetchImage` 把原图拉入 96MB `imageCache`**。
2. 48MB 有界磁盘缩略图缓存（默认 `<userData>/thumb-cache`，可用 `SONA_THUMB_CACHE_DIR` 覆盖，mTime LRU 清理，临时文件原子 rename 防半文件）。
   - 实测 120 张 400×400 来源封面：冷请求 **1019 ms** → 进程彻底重启后 **285 ms**（快 3.6 倍），157 张缩略图仅占 **776 KB** 磁盘。
3. 仅对两处 CSS 尺寸已核实的极小封面传缩略图尺寸：`.hc-mini-cover`（42×42 CSS px）传 `96`（桶 96），`.hd-stk`（≤132 CSS px）传 `224`（桶 240）。其余大图、播放页封面、歌词页背景全部保持原图 URL 不变，**零 CSS / 主题文件改动**。

## 重新编译（Windows MSVC）

```powershell
$env:CARGO_HOME = 'D:\FairyMusic-Dev\cargo-home'
$env:RUSTUP_HOME = 'D:\FairyMusic-Dev\rustup-home'
cmd /c call "D:\FairyMusic-Dev\VSBuildTools\VC\Auxiliary\Build\vcvars64.bat" && set PATH=%CARGO_HOME%\bin;%PATH% && cargo build --release --manifest-path native\fairy-img-core\Cargo.toml --target-dir D:\FairyMusic-Dev\cargo-target-imgcore
Copy-Item D:\FairyMusic-Dev\cargo-target-imgcore\release\fairy_img_core.exe tools\audio-host\bin\FairyImgCore.exe -Force
& tools\audio-host\bin\FairyImgCore.exe --selftest
```
