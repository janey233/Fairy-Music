#requires -Version 7.0
# 构建 Android 独立解码库 libfairy_codecs.so（DSF/DFF + WavPack + Monkey's Audio APE + Apple ALAC）
# 不依赖 CMake：直接调用 NDK clang / clang++ 交叉编译 arm64-v8a 与 x86_64。
param(
  [string]$Ndk = "",
  [string]$Abis = "arm64-v8a,x86_64"
)
$ErrorActionPreference = "Stop"
$nativeDir = $PSScriptRoot
$cppDir = (Resolve-Path (Join-Path $PSScriptRoot "..\app\src\main\cpp")).Path
if (-not $Ndk) {
  if ($env:ANDROID_NDK_HOME) { $Ndk = $env:ANDROID_NDK_HOME }
  elseif ($env:ANDROID_NDK_ROOT) { $Ndk = $env:ANDROID_NDK_ROOT }
  else {
    $cand = Join-Path $env:TEMP "android_ndk_r27c\android-ndk-r27c"
    if (Test-Path $cand) { $Ndk = $cand }
  }
}
if (-not $Ndk -or -not (Test-Path $Ndk)) { throw "未找到 Android NDK（可用 -Ndk 指定，或设置 ANDROID_NDK_HOME）" }
$llvmBin = Join-Path $Ndk "toolchains\llvm\prebuilt\windows-x86_64\bin"
$clang = Join-Path $llvmBin "clang.exe"
$clangxx = Join-Path $llvmBin "clang++.exe"
if (-not (Test-Path $clang) -or -not (Test-Path $clangxx)) { throw "NDK LLVM 工具链不完整：$llvmBin" }
$env:PATH = "$llvmBin;$env:PATH"

$tp = Join-Path $cppDir "third_party"
$wvSrc = Join-Path $tp "wavpack\src"
$wvInc = Join-Path $tp "wavpack\include"
$mac = Join-Path $tp "mac"
$macInc1 = Join-Path $mac "Source\MACLib"
$macInc2 = Join-Path $mac "Source\Shared"
$alac = Join-Path $tp "alac"
$alacC = @('ALACBitUtilities.c','ag_dec.c','dp_dec.c','EndianPortable.c','matrix_dec.c')

$wvFiles = @(
  'common_utils.c','decorr_utils.c','entropy_utils.c','extra1.c','extra2.c','open_utils.c','open_filename.c','open_legacy.c',
  'unpack.c','unpack_utils.c','unpack_floats.c','unpack_seek.c','unpack3.c','unpack3_open.c','unpack3_seek.c','tags.c','tag_utils.c','read_words.c','write_words.c'
)
$macShared = @('BufferIO','CharacterHelper','CircleBuffer','CPUFeatures','CRC','GlobalFunctions','MemoryIO','Semaphore','Thread','WholeFileIO','StdLibFileIO')
$macLib = @(
  'APECompress','APECompressCore','APECompressCreate','APEDecompress','APEDecompressCore','APEHeader','APEInfo','APELink','APETag',
  'BitArray','FloatTransform','MACLib','MACProgressHelper','MD5','NewPredictor','NNFilter','NNFilterGeneric','Prepare','UnBitArray','UnBitArrayBase',
  'WAVInputSource','Interim','Old\NewPredictorOld','Old\AntiPredictorOld','Old\AntiPredictorExtraHighOld','Old\AntiPredictorFastOld',
  'Old\AntiPredictorHighOld','Old\AntiPredictorNormalOld','Old\APEDecompressCoreOld','Old\APEDecompressOld','Old\UnBitArrayOld','Old\UnMACOld'
)

$abiMap = @{
  'arm64-v8a' = @{ Target = 'aarch64-linux-android26'; IsArm = $true }
  'x86_64'    = @{ Target = 'x86_64-linux-android26';  IsArm = $false }
}

$buildRoot = Join-Path $env:TEMP "fairy_codecs_build"
New-Item -ItemType Directory -Force -Path $buildRoot | Out-Null

foreach ($abi in ($Abis -split ',' | ForEach-Object { $_.Trim() })) {
  if (-not $abiMap.ContainsKey($abi)) { throw "不支持的 ABI：$abi" }
  $meta = $abiMap[$abi]
  $target = $meta.Target
  $bdir = Join-Path $buildRoot $abi
  if (Test-Path $bdir) { Remove-Item -LiteralPath $bdir -Recurse -Force }
  New-Item -ItemType Directory -Force -Path $bdir | Out-Null
  $objs = New-Object System.Collections.Generic.List[string]

  Write-Host "== 编译 WavPack ($abi) ==" -ForegroundColor Cyan
  foreach ($f in $wvFiles) {
    $o = Join-Path $bdir ("wv_" + ($f -replace '\.c$', '.o'))
    & $clang "--target=$target" -c -O2 -fPIC -I $wvInc -I $wvSrc -o $o (Join-Path $wvSrc $f)
    if ($LASTEXITCODE -ne 0) { throw "WavPack 编译失败：$f" }
    $objs.Add($o)
  }

  Write-Host "== 编译 Monkey's Audio SDK ($abi) ==" -ForegroundColor Cyan
  $macList = @()
  foreach ($n in $macShared) { $macList += @{ Src = (Join-Path $mac "Source\Shared\$n.cpp"); Name = "sh_$n" } }
  foreach ($n in $macLib) { $macList += @{ Src = (Join-Path $mac "Source\MACLib\$n.cpp"); Name = "lib_$($n -replace '[\\/]','_')" } }
  $macList += @{ Src = (Join-Path $mac "Source\MACDll\MACDll.cpp"); Name = "macdll_MACDll" }
  if ($meta.IsArm) { $macList += @{ Src = (Join-Path $mac "Source\MACLib\NNFilterNeon.cpp"); Name = 'lib_NNFilterNeon' } }
  else {
    foreach ($n in @('NNFilterSSE2','NNFilterSSE4.1','NNFilterAVX2','NNFilterAVX512')) {
      $macList += @{ Src = (Join-Path $mac "Source\MACLib\$n.cpp"); Name = "lib_$n" }
    }
  }
  foreach ($item in $macList) {
    if (-not (Test-Path $item.Src)) { throw "缺少 MAC 源码：$($item.Src)" }
    $o = Join-Path $bdir ("mac_" + $item.Name + ".o")
    & $clangxx "--target=$target" -std=c++17 -O2 -fPIC -DPLATFORM_LINUX -DPLATFORM_ANDROID -I $macInc1 -I $macInc2 -c $item.Src -o $o 2>&1 | Where-Object { $_ -match 'error:' } | Select-Object -First 5 | ForEach-Object { $_.ToString() }
    if ($LASTEXITCODE -ne 0) { throw "MAC 编译失败：$($item.Src)" }
    $objs.Add($o)
  }

  Write-Host "== 编译 Apple ALAC ($abi) ==" -ForegroundColor Cyan
  foreach ($f in $alacC) {
    $o = Join-Path $bdir ("alac_" + ($f -replace '\.c$', '.o'))
    & $clang "--target=$target" -c -O2 -fPIC -I $alac -o $o (Join-Path $alac $f)
    if ($LASTEXITCODE -ne 0) { throw "ALAC 编译失败：$f" }
    $objs.Add($o)
  }
  $o = Join-Path $bdir "alac_ALACDecoder.o"
  & $clangxx "--target=$target" -std=c++17 -c -O2 -fPIC -I $alac -o $o (Join-Path $alac "ALACDecoder.cpp")
  if ($LASTEXITCODE -ne 0) { throw "ALAC 编译失败：ALACDecoder.cpp" }
  $objs.Add($o)

  Write-Host "== 编译 JNI 胶水层 ($abi) ==" -ForegroundColor Cyan
  $jo = Join-Path $bdir "fairy_codecs.o"
  & $clangxx "--target=$target" -std=c++17 -O2 -fPIC -DPLATFORM_LINUX -DPLATFORM_ANDROID -I $wvInc -I $macInc1 -I $macInc2 -I $alac -c (Join-Path $cppDir "fairy_codecs.cpp") -o $jo
  if ($LASTEXITCODE -ne 0) { throw "fairy_codecs.cpp 编译失败" }
  $objs.Add($jo)

  $outDir = Join-Path $cppDir "..\jniLibs\$abi"
  New-Item -ItemType Directory -Force -Path $outDir | Out-Null
  $so = Join-Path $outDir "libfairy_codecs.so"
  Write-Host "== 链接 $abi ==" -ForegroundColor Cyan
  & $clangxx "--target=$target" -shared -o $so '-Wl,-soname,libfairy_codecs.so' -static-libstdc++ @objs -landroid -llog
  if ($LASTEXITCODE -ne 0) { throw "链接失败：$abi" }
  $sz = [Math]::Round((Get-Item -LiteralPath $so).Length / 1KB, 1)
  Write-Host "生成：$so ($sz KB)" -ForegroundColor Green
}