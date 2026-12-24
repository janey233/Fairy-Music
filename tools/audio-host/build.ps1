# 编译 SonaAudio.exe（Windows 音频独占输出助手）
# 依赖：tools/audio-host/nuget 下的 NAudio.Core.dll / NAudio.Wasapi.dll（netstandard2.0）与 .NET Framework 4.x 的 csc.exe
# v5.31：额外引用系统自带的 WinMetadata（Windows.Media / Windows.Foundation / Windows.Storage），用于发布系统媒体会话（GSMTC）
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$bin = Join-Path $root 'bin'
New-Item -ItemType Directory -Force -Path $bin | Out-Null

$csc = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path -LiteralPath $csc)) { $csc = "$env:WINDIR\Microsoft.NET\Framework\v4.0.30319\csc.exe" }
$fxDir = Split-Path -Parent $csc
$core = Join-Path $root 'nuget\naudio.core\lib\netstandard2.0\NAudio.Core.dll'
$wasapi = Join-Path $root 'nuget\naudio.wasapi\lib\netstandard2.0\NAudio.Wasapi.dll'
$alac = Join-Path $root 'nuget\alacnet\lib\netstandard2.0\ALACDecoder.dll'
$nvorbis = Join-Path $root 'nuget\nvorbis\lib\netstandard2.0\NVorbis.dll'
$nativeDir = Join-Path $root 'native'
$netstd = Get-ChildItem 'C:\Windows\Microsoft.NET\assembly\GAC_MSIL\netstandard' -Recurse -Filter netstandard.dll | Select-Object -First 1 -ExpandProperty FullName
$winmdDir = Join-Path $env:WINDIR 'System32\WinMetadata'

Copy-Item -LiteralPath $core -Destination $bin -Force
Copy-Item -LiteralPath $wasapi -Destination $bin -Force
Copy-Item -LiteralPath $alac -Destination $bin -Force
Copy-Item -LiteralPath $nvorbis -Destination $bin -Force
$nvDeps = Join-Path $root 'nuget\nvorbis\deps'
if (Test-Path -LiteralPath $nvDeps) {
  Get-ChildItem -LiteralPath $nvDeps -Filter *.dll | ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination $bin -Force }
}
foreach ($n in @('wavpackdll.dll', 'MACDll64.dll')) {
  $src = Join-Path $nativeDir $n
  if (Test-Path -LiteralPath $src) { Copy-Item -LiteralPath $src -Destination $bin -Force }
}

$sources = @((Join-Path $root 'SonaAudio.cs'))
$engineDir = Join-Path $root 'engine'
if (Test-Path -LiteralPath $engineDir) {
  $sources += Get-ChildItem -LiteralPath $engineDir -Filter *.cs | Sort-Object Name | ForEach-Object { $_.FullName }
}
$argsList = @(
  '/nologo', '/optimize+', '/target:exe', "/out:$bin\SonaAudio.exe",
  "/r:$core", "/r:$wasapi", "/r:$alac", "/r:$nvorbis", "/r:$netstd", '/r:System.Core.dll',
  "/r:$winmdDir\Windows.Foundation.winmd", "/r:$winmdDir\Windows.Media.winmd", "/r:$winmdDir\Windows.Storage.winmd",
  "/r:$fxDir\System.Runtime.dll", "/r:$fxDir\System.Runtime.WindowsRuntime.dll", "/r:$fxDir\System.Runtime.InteropServices.WindowsRuntime.dll"
) + $sources
& $csc @argsList 2>&1 | ForEach-Object { $_.ToString() } | Select-Object -First 20
if ($LASTEXITCODE -ne 0) { throw "compile failed: $LASTEXITCODE" }
Get-ChildItem -LiteralPath $bin | Select-Object Name, Length | Format-Table -AutoSize | Out-String