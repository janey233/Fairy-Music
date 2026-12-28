#requires -Version 7.0
<#
  Fairy Music Android —— 无 Gradle 手工构建脚本
  用法：
    pwsh -File build-apk.ps1
    pwsh -File build-apk.ps1 -VersionName 1.0.1 -VersionCode 2
  签名口令读取顺序：-KeyStorePass > 环境变量 FAIRY_KS_PASS > android/signing.local.json
    （storePassword / keyPassword / keyAlias，该文件不入库）；都没有时交互式终端安全询问。
  证书指纹锁定：android/signing-cert.sha256，签名后自动校验，不一致立即删除 APK 并报错退出。
  依赖：
    - Android build-tools（aapt2 / d8 / zipalign / apksigner）
    - Android platform android.jar（默认 platform 35）
    - JDK（javac / jar / keytool，JDK 8 及以上）
#>
[CmdletBinding()]
param(
  [string]$SdkDir = "C:\Users\y\.tools\android-manual",
  [string]$BuildToolsDir = "",
  [string]$AndroidJar = "",
  [string]$JdkBin = "",
  [string]$VersionName = "2.18.9.5",
  [int]$VersionCode = 37,
  [string]$OutputDir = "",
  [string]$KeyStore = "",
  [string]$KeyStorePass = "",
  [string]$KeyAlias = "",
  [switch]$GenerateNewKeystore,
  [switch]$SkipWebBuild
)

$ErrorActionPreference = "Stop"

function Invoke-Checked {
  param([string]$File, [string[]]$Arguments, [string]$Label)
  Write-Host "== $Label ==" -ForegroundColor Cyan
  & $File @Arguments
  if ($LASTEXITCODE -ne 0) { throw "$Label 失败（exit code $LASTEXITCODE）" }
}

function Resolve-JdkBin {
  param([string]$Hint)
  $candidates = @()
  if ($Hint) { $candidates += $Hint }
  if ($env:JAVA_HOME) { $candidates += (Join-Path $env:JAVA_HOME "bin") }
  try {
    $out = (& java -XshowSettings:properties -version 2>&1 | Out-String)
    if ($out -match '(?m)^\s*java\.home\s*=\s*(.+?)\s*$') {
      $javaHomeDir = $Matches[1].Trim()
      $javaHomeDir = $javaHomeDir.TrimEnd('\')
      if ($javaHomeDir.Length -eq 2 -and $javaHomeDir[1] -eq ':') { $javaHomeDir += '\' }
      $candidates += (Join-Path $javaHomeDir "bin")
    }
  } catch { }
  $javac = Get-Command javac -ErrorAction SilentlyContinue
  if ($javac) { $candidates += (Split-Path $javac.Source -Parent) }
  foreach ($c in $candidates) {
    if ($c -and (Test-Path (Join-Path $c "javac.exe")) -and (Test-Path (Join-Path $c "jar.exe")) -and (Test-Path (Join-Path $c "keytool.exe"))) {
      return (Resolve-Path $c).Path
    }
  }
  throw "找不到完整 JDK（需要 javac / jar / keytool），请用 -JdkBin 指定 JDK 的 bin 目录。"
}

function Read-LocalSigningConfig {
  param([string]$AndroidDir)
  $configPath = Join-Path $AndroidDir "signing.local.json"
  if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) { return $null }
  try {
    return (Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json)
  } catch {
    throw "无法解析本地签名配置 android/signing.local.json：$($_.Exception.Message)"
  }
}

function Read-InteractiveSigningPassword {
  if (-not [Environment]::UserInteractive -or [Console]::IsInputRedirected) {
    throw "未提供签名密钥口令。请通过 -KeyStorePass、环境变量 FAIRY_KS_PASS 或 android/signing.local.json（storePassword / keyPassword / keyAlias）配置；非交互环境不会使用默认密码，已中止构建。"
  }
  $sec = Read-Host "请输入签名密钥口令（输入不会显示）" -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
  try {
    return [Runtime.InteropServices.Marshal]::PtrToStringUni($bstr)
  } finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  }
}

function Get-ExpectedSigningCertSha256 {
  param([string]$Path)
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
    throw "缺少签名证书指纹基准文件：$Path。为防止产出未锁定指纹的 APK，已中止构建。"
  }
  $fp = ((Get-Content -LiteralPath $Path -Raw -ErrorAction Stop) -replace '\s', '').ToLowerInvariant()
  if ($fp -notmatch '^[0-9a-f]{64}$') {
    throw "签名证书指纹基准文件格式错误（应为 64 位 SHA-256 十六进制）：$Path"
  }
  return $fp
}

function Get-ApkCertSha256 {
  param([string]$Apk, [string]$Apksigner)
  $out = & $Apksigner verify --verbose --print-certs $Apk 2>&1 | ForEach-Object { "$_" }
  $out | ForEach-Object { Write-Host $_ }
  if ($LASTEXITCODE -ne 0) { throw "apksigner 校验失败（exit code $LASTEXITCODE）" }
  $found = $null
  foreach ($line in $out) {
    if ($line -match 'Signer #1 certificate SHA-256 digest:\s*([0-9a-fA-F:]+)') {
      $found = ($Matches[1] -replace ':', '').ToLowerInvariant()
      break
    }
  }
  if (-not $found -or $found -notmatch '^[0-9a-f]{64}$') {
    throw "无法从 apksigner 输出解析签名证书 SHA-256 指纹。"
  }
  return $found
}

$androidDir = $PSScriptRoot
$mainDir = Join-Path $androidDir "app\src\main"
$resDir = Join-Path $mainDir "res"
$assetsDir = Join-Path $mainDir "assets"
$manifest = Join-Path $mainDir "AndroidManifest.xml"
$javaDir = Join-Path $mainDir "java"

if (-not $BuildToolsDir) { $BuildToolsDir = Join-Path $SdkDir "bt\android-15" }
if (-not $AndroidJar) { $AndroidJar = Join-Path $SdkDir "plat\android-35\android.jar" }
if (-not $OutputDir) {
  $projectRoot = Split-Path $androidDir -Parent
  $OutputDir = Join-Path $projectRoot "dist\android"
}
if (-not $KeyStore) { $KeyStore = Join-Path $androidDir "keystore\fairy-music.keystore" }

foreach ($req in @(
  @{ Path = (Join-Path $BuildToolsDir "aapt2.exe"); Name = "aapt2.exe" },
  @{ Path = (Join-Path $BuildToolsDir "d8.bat"); Name = "d8.bat" },
  @{ Path = (Join-Path $BuildToolsDir "zipalign.exe"); Name = "zipalign.exe" },
  @{ Path = (Join-Path $BuildToolsDir "apksigner.bat"); Name = "apksigner.bat" },
  @{ Path = $AndroidJar; Name = "android.jar" },
  @{ Path = $manifest; Name = "AndroidManifest.xml" }
)) {
  if (-not (Test-Path $req.Path)) { throw "缺少构建依赖：$($req.Name)（$($req.Path)）" }
}

$resolvedJdkBin = Resolve-JdkBin -Hint $JdkBin
$javacExe = Join-Path $resolvedJdkBin "javac.exe"
$jarExe = Join-Path $resolvedJdkBin "jar.exe"
$keytoolExe = Join-Path $resolvedJdkBin "keytool.exe"

$aapt2 = Join-Path $BuildToolsDir "aapt2.exe"
$d8 = Join-Path $BuildToolsDir "d8.bat"
$zipalign = Join-Path $BuildToolsDir "zipalign.exe"
$apksigner = Join-Path $BuildToolsDir "apksigner.bat"

# 签名配置：口令优先级 参数 > 环境变量 FAIRY_KS_PASS > android/signing.local.json > 交互输入
$localSigning = Read-LocalSigningConfig -AndroidDir $androidDir
$localStorePass = if ($localSigning -and $localSigning.storePassword) { [string]$localSigning.storePassword } else { "" }
$localKeyPass = if ($localSigning -and $localSigning.keyPassword) { [string]$localSigning.keyPassword } else { "" }
$localKeyAlias = if ($localSigning -and $localSigning.keyAlias) { [string]$localSigning.keyAlias } else { "" }
if (-not $KeyAlias) { if ($localKeyAlias) { $KeyAlias = $localKeyAlias } else { $KeyAlias = "fairymusic" } }

$passSource = ""
if ($KeyStorePass) {
  $signingStorePass = $KeyStorePass
  $signingKeyPass = $KeyStorePass
  $passSource = "命令行参数"
} elseif ($env:FAIRY_KS_PASS) {
  $signingStorePass = $env:FAIRY_KS_PASS
  $signingKeyPass = $env:FAIRY_KS_PASS
  $passSource = "环境变量 FAIRY_KS_PASS"
} elseif ($localStorePass) {
  $signingStorePass = $localStorePass
  $signingKeyPass = if ($localKeyPass) { $localKeyPass } else { $localStorePass }
  $passSource = "android/signing.local.json"
} else {
  $signingStorePass = Read-InteractiveSigningPassword
  $signingKeyPass = $signingStorePass
  $passSource = "交互输入"
}
if (-not $signingStorePass) { throw "签名密钥口令为空，已中止构建。" }

if (-not (Test-Path -LiteralPath $KeyStore -PathType Leaf)) {
  if (-not $GenerateNewKeystore) {
    throw "未找到签名密钥：$KeyStore。为防止签名冲突已中止构建；如确为首次创建新密钥请显式传 -GenerateNewKeystore。"
  }
  $ksDir = Split-Path $KeyStore -Parent
  if ($ksDir -and -not (Test-Path -LiteralPath $ksDir)) { New-Item -ItemType Directory -Path $ksDir -Force | Out-Null }
  $env:FAIRY_KEYTOOL_STORE_PASS = $signingStorePass
  $env:FAIRY_KEYTOOL_KEY_PASS = $signingKeyPass
  try {
    Invoke-Checked $keytoolExe @(
      "-genkeypair", "-v",
      "-keystore", $KeyStore,
      "-alias", $KeyAlias,
      "-keyalg", "RSA", "-keysize", "2048", "-validity", "10000",
      "-storepass:env", "FAIRY_KEYTOOL_STORE_PASS",
      "-keypass:env", "FAIRY_KEYTOOL_KEY_PASS",
      "-dname", "CN=Fairy Music, OU=Mobile, O=Fairy Music, L=Local, ST=Local, C=CN"
    ) "生成签名密钥（keytool）"
  } finally {
    Remove-Item Env:FAIRY_KEYTOOL_STORE_PASS -ErrorAction SilentlyContinue
    Remove-Item Env:FAIRY_KEYTOOL_KEY_PASS -ErrorAction SilentlyContinue
  }
} else {
  # 构建前先验证 store 口令与别名，避免错误口令跑到签名阶段才失败
  $env:FAIRY_KEYTOOL_STORE_PASS = $signingStorePass
  try {
    & $keytoolExe -list -keystore $KeyStore -alias $KeyAlias -storepass:env FAIRY_KEYTOOL_STORE_PASS *> $null
    if ($LASTEXITCODE -ne 0) {
      throw "签名密钥口令错误或别名不存在（alias=$KeyAlias），已中止构建。"
    }
  } finally {
    Remove-Item Env:FAIRY_KEYTOOL_STORE_PASS -ErrorAction SilentlyContinue
  }
}
$expectedCertSha256 = Get-ExpectedSigningCertSha256 -Path (Join-Path $androidDir "signing-cert.sha256")
Write-Host "签名配置：keystore=$KeyStore；alias=$KeyAlias；口令来源=$passSource；证书指纹锁定已启用"

# 0. 打包前自动从 src/android + shared/ 同源构建并同步 Web 前端到 app/src/main/assets/www
if (-not $SkipWebBuild) {
  $webProjectRoot = Split-Path $androidDir -Parent
  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
  if (-not $nodeCmd) { throw "未找到 node：安卓打包前需运行 tools/build-web.mjs 同步前端产物（可用 -SkipWebBuild 显式跳过）。" }
  Invoke-Checked $nodeCmd.Source @((Join-Path $webProjectRoot "tools\build-web.mjs"), "--target", "android") "同步同源 Web 前端产物（tools/build-web.mjs --target android）"
}

$work = Join-Path $androidDir "build\manual"
if (Test-Path $work) { Remove-Item -LiteralPath $work -Recurse -Force }
$dirs = @{
  root = $work
  gen = Join-Path $work "gen"
  classes = Join-Path $work "classes"
  dex = Join-Path $work "dex"
  out = Join-Path $work "out"
}
foreach ($d in $dirs.Values) { New-Item -ItemType Directory -Path $d -Force | Out-Null }

Write-Host "JDK: $resolvedJdkBin"
Write-Host "Build-Tools: $BuildToolsDir"
Write-Host "Android platform: $AndroidJar"

# 1. 编译资源
$compiledRes = Join-Path $work "compiled-res.zip"
Invoke-Checked $aapt2 @("compile", "--dir", $resDir, "-o", $compiledRes) "编译资源（aapt2 compile）"

# 2. 链接资源（assets 在第 6 步以正斜杠路径写入，避免 Windows 下 aapt2 生成反斜杠条目导致 WebView 404）
$baseApk = Join-Path $work "base.apk"
Invoke-Checked $aapt2 @(
  "link",
  "-o", $baseApk,
  "--manifest", $manifest,
  "-I", $AndroidJar,
  "--java", $dirs.gen,
  "--min-sdk-version", "26",
  "--target-sdk-version", "35",
  "--version-code", [string]$VersionCode,
  "--version-name", [string]$VersionName,
  $compiledRes
) "链接资源（aapt2 link）"

# 3. 编译 Java
$javaFiles = @()
$javaFiles += Get-ChildItem -LiteralPath $javaDir -Recurse -Filter *.java | ForEach-Object { $_.FullName }
$javaFiles += Get-ChildItem -LiteralPath $dirs.gen -Recurse -Filter *.java | ForEach-Object { $_.FullName }
if ($javaFiles.Count -eq 0) { throw "没有找到 Java 源文件。" }
$sourcesRsp = Join-Path $work "sources.txt"
$javaFiles | ForEach-Object { '"' + ($_ -replace '\\', '/') + '"' } | Set-Content -LiteralPath $sourcesRsp -Encoding UTF8
Invoke-Checked $javacExe @("--release", "8", "-encoding", "UTF-8", "-cp", $AndroidJar, "-d", $dirs.classes, "@$sourcesRsp") "编译 Java（javac --release 8）"

# 4. 打成 classes.jar，供 d8 使用
$classesJar = Join-Path $work "classes.jar"
Invoke-Checked $jarExe @("--create", "--file", $classesJar, "-C", $dirs.classes, ".") "打包 class 文件（jar）"

# 5. D8 生成 classes.dex
Invoke-Checked $d8 @("--lib", $AndroidJar, "--min-api", "26", "--output", $dirs.dex, $classesJar) "转换 dex（d8）"
$dexFile = Join-Path $dirs.dex "classes.dex"
if (-not (Test-Path $dexFile)) { throw "D8 未生成 classes.dex" }

# 6. 将 classes.dex 与 assets 写入 APK（ZIP 条目统一使用正斜杠）
$unsignedApk = Join-Path $work "unsigned.apk"
Copy-Item -LiteralPath $baseApk -Destination $unsignedApk -Force
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::Open($unsignedApk, [System.IO.Compression.ZipArchiveMode]::Update)
try {
  $existing = $zip.GetEntry("classes.dex")
  if ($existing) { $existing.Delete() }
  [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $dexFile, "classes.dex", [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
  @($zip.Entries | Where-Object { $_.FullName -match '^assets[\\/]' }) | ForEach-Object { $_.Delete() }
  $assetsRoot = (Resolve-Path -LiteralPath $assetsDir).Path.TrimEnd('\', '/')
  Get-ChildItem -LiteralPath $assetsRoot -Recurse -File | ForEach-Object {
    $rel = $_.FullName.Substring($assetsRoot.Length).TrimStart('\', '/') -replace '\\', '/'
    $entryName = "assets/$rel"
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $entryName, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
  }
  # v7：打入独立解码库 libfairy_codecs.so（arm64-v8a / x86_64），不压缩以便 zipalign -p 页对齐
  $libsRoot = Join-Path $mainDir "jniLibs"
  if (-not (Test-Path -LiteralPath $libsRoot)) { throw "缺少 jniLibs（请先运行 android/native/build-codecs.ps1 构建 libfairy_codecs.so）" }
  @($zip.Entries | Where-Object { $_.FullName -match '^lib[\\/]' }) | ForEach-Object { $_.Delete() }
  $libsAbs = (Resolve-Path -LiteralPath $libsRoot).Path.TrimEnd('\', '/')
  $soCount = 0
  Get-ChildItem -LiteralPath $libsAbs -Recurse -Filter *.so -File | ForEach-Object {
    $rel = $_.FullName.Substring($libsAbs.Length).TrimStart('\', '/') -replace '\\', '/'
    $entryName = "lib/$rel"
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $entryName, [System.IO.Compression.CompressionLevel]::NoCompression) | Out-Null
    $soCount++
  }
  if ($soCount -eq 0) { throw "jniLibs 中没有 .so 文件" }
  $badEntries = @($zip.Entries | Where-Object { $_.FullName -match '\\' -or $_.FullName -match '^assets/' -and $_.FullName -notmatch '^assets/www/[^\\]+$' })
  if ($badEntries.Count -gt 0) { throw "APK 内存在异常资源路径：" + (($badEntries | ForEach-Object { $_.FullName }) -join ', ') }
} finally {
  $zip.Dispose()
}

# 7. zipalign
$alignedApk = Join-Path $work "aligned.apk"
Invoke-Checked $zipalign @("-f", "-p", "4", $unsignedApk, $alignedApk) "对齐（zipalign）"

# 8. 签名（v1 + v2）：口令通过子进程环境变量传递，不出现在命令行参数或日志中
if (-not (Test-Path -LiteralPath $OutputDir)) { New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null }
$finalApk = Join-Path $OutputDir ("FairyMusic-Android-v" + $VersionName + ".apk")
if (Test-Path -LiteralPath $finalApk) { Remove-Item -LiteralPath $finalApk -Force }
$env:FAIRY_APKSIGNER_KS_PASS = $signingStorePass
$env:FAIRY_APKSIGNER_KEY_PASS = $signingKeyPass
try {
  Invoke-Checked $apksigner @(
    "sign",
    "--ks", $KeyStore,
    "--ks-key-alias", $KeyAlias,
    "--ks-pass", "env:FAIRY_APKSIGNER_KS_PASS",
    "--key-pass", "env:FAIRY_APKSIGNER_KEY_PASS",
    "--v1-signing-enabled", "true",
    "--v2-signing-enabled", "true",
    "--out", $finalApk,
    $alignedApk
  ) "签名（apksigner）"

  # 9. 校验：证书指纹必须与仓库内基准完全一致，否则立即删除产物并报错
  $actualCertSha256 = Get-ApkCertSha256 -Apk $finalApk -Apksigner $apksigner
  if ($actualCertSha256 -ne $expectedCertSha256) {
    throw "签名证书指纹不一致：期望 $expectedCertSha256，实际 $actualCertSha256。"
  }
  Write-Host "证书指纹校验通过：$actualCertSha256" -ForegroundColor Green
} catch {
  if (Test-Path -LiteralPath $finalApk) {
    Remove-Item -LiteralPath $finalApk -Force -ErrorAction SilentlyContinue
  }
  throw
} finally {
  Remove-Item Env:FAIRY_APKSIGNER_KS_PASS -ErrorAction SilentlyContinue
  Remove-Item Env:FAIRY_APKSIGNER_KEY_PASS -ErrorAction SilentlyContinue
}

# 10. 产物信息
$aapt2Badging = Join-Path $BuildToolsDir "aapt.exe"
if (Test-Path $aapt2Badging) {
  Write-Host "== APK 信息 ==" -ForegroundColor Cyan
  & $aapt2Badging dump badging $finalApk | Select-Object -First 6
}
$fi = Get-Item -LiteralPath $finalApk
$sizeMb = [Math]::Round($fi.Length / 1MB, 2)
Write-Host ""
Write-Host ("构建完成：" + $fi.FullName + "  (" + $sizeMb + " MB)") -ForegroundColor Green
