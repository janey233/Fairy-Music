; ============================================================
;  Fairy Music 静默安装负载（Inno Setup 6）
;  说明：面向用户的安装界面由独立的 Fairy Music 安装器（installer\ui\InstallerForm.cs）提供，
;        本脚本只负责落盘、快捷方式、卸载项与静默更新兼容，不再显示内置向导。
;  编译：ISCC.exe /DAppVersion=5.74.0 /DProjectRoot=<项目根> installer\FairyMusic.iss
; ============================================================

#ifndef AppVersion
  #define AppVersion "6.10.16"
#endif
#ifndef ProjectRoot
  #define ProjectRoot ".."
#endif

#define AppName "Fairy Music"
#define AppExeName "Fairy Music.exe"
#define AppPublisher "Fairy Music"
#define SourceDir AddBackslash(ProjectRoot) + "dist\Fairy Music-win32-x64"

[Setup]
AppId={{6C1F3B5E-8D2A-4E77-9B41-2F0D7C9A4E13}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher={#AppPublisher}
VersionInfoVersion={#AppVersion}.0
VersionInfoCompany={#AppPublisher}
VersionInfoDescription={#AppName} 安装程序
VersionInfoProductName={#AppName}
VersionInfoProductVersion={#AppVersion}
DefaultDirName={autopf}\{#AppName}
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
DisableWelcomePage=yes
DisableReadyPage=yes
DisableStartupPrompt=yes
DisableDirPage=yes
DisableFinishedPage=yes
UsePreviousTasks=no
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
OutputDir={#ProjectRoot}\dist\installer\payload
OutputBaseFilename=Fairy-Music-Payload-{#AppVersion}-x64
SetupIconFile={#ProjectRoot}\assets\icon.ico
UninstallDisplayIcon={app}\runtime\{#AppExeName}
UninstallDisplayName={#AppName} {#AppVersion}
WizardStyle=modern
; v5.78：非固实 + 默认覆盖判断，更新时只写入真正变化的文件（Electron/主程序等未变文件直接跳过）
Compression=lzma2/normal
SolidCompression=no
CloseApplications=yes
RestartApplications=no
AllowUNCPath=no
ShowLanguageDialog=no
SetupLogging=no

[Languages]
Name: "chs"; MessagesFile: "languages\ChineseSimplified.isl"

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式"; GroupDescription: "附加快捷方式"; Flags: unchecked

[InstallDelete]
Type: filesandordirs; Name: "{app}\resources"
Type: filesandordirs; Name: "{app}\runtime\resources\audio"
Type: filesandordirs; Name: "{app}\locales"
Type: filesandordirs; Name: "{app}\Cache"
Type: files; Name: "{app}\debug.log"
Type: files; Name: "{app}\Fairy Music.exe"
Type: files; Name: "{app}\chrome_100_percent.pak"
Type: files; Name: "{app}\chrome_200_percent.pak"
Type: files; Name: "{app}\d3dcompiler_47.dll"
Type: files; Name: "{app}\dxcompiler.dll"
Type: files; Name: "{app}\electron_wer.dll"
Type: files; Name: "{app}\ffmpeg.dll"
Type: files; Name: "{app}\icudtl.dat"
Type: files; Name: "{app}\LICENSE"
Type: files; Name: "{app}\LICENSES.chromium.html"
Type: files; Name: "{app}\resources.pak"
Type: files; Name: "{app}\snapshot_blob.bin"
Type: files; Name: "{app}\v8_context_snapshot.bin"
Type: files; Name: "{app}\version"
Type: files; Name: "{app}\vk_swiftshader.dll"
Type: files; Name: "{app}\vk_swiftshader_icd.json"
Type: files; Name: "{app}\vulkan-1.dll"

[Files]
; v5.78：去掉 ignoreversion，未变化的文件（大部分 Electron 二进制）安装时直接跳过，显著加快更新
Source: "{#SourceDir}\*"; DestDir: "{app}\runtime"; Flags: recursesubdirs createallsubdirs
; v6.3.0：音频引擎属于无版本资源的原生组件，必须整目录替换并强制覆盖，避免 Inno 因版本号相同跳过旧文件（也确保旧版 ffmpeg.exe 被清理）
Source: "{#SourceDir}\resources\audio\*"; DestDir: "{app}\runtime\resources\audio"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{app}\启动 {#AppName}"; Filename: "{app}\runtime\{#AppExeName}"; WorkingDir: "{app}\runtime"; Comment: "{#AppName} {#AppVersion}"
Name: "{autoprograms}\{#AppName}"; Filename: "{app}\runtime\{#AppExeName}"; WorkingDir: "{app}\runtime"; Comment: "{#AppName} {#AppVersion}"
Name: "{autoprograms}\卸载 {#AppName}"; Filename: "{uninstallexe}"; Comment: "卸载 {#AppName}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\runtime\{#AppExeName}"; WorkingDir: "{app}\runtime"; Comment: "{#AppName} {#AppVersion}"; Tasks: desktopicon

[Run]
; 一键更新静默安装完成后由安装器直接拉起新版本（仅带 /AUTOSTART=1 参数时执行）
Filename: "{app}\runtime\{#AppExeName}"; WorkingDir: "{app}\runtime"; Flags: nowait; Check: ShouldAutoStart

[UninstallDelete]
Type: files; Name: "{app}\runtime\debug.log"
Type: filesandordirs; Name: "{app}\runtime\Cache"
Type: files; Name: "{app}\debug.log"
Type: filesandordirs; Name: "{app}\Cache"

[Code]
function ShouldAutoStart(): Boolean;
begin
  Result := ExpandConstant('{param:AUTOSTART|0}') = '1';
end;

