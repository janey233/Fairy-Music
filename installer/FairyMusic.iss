; ============================================================
;  Fairy Music 安装脚本（Inno Setup 6.7+）
;  编译：ISCC.exe /DAppVersion=5.35.0 /DProjectRoot=<项目根> installer\FairyMusic.iss
;  或直接：npm run installer
; ============================================================

#ifndef AppVersion
  #define AppVersion "5.35.0"
#endif
#ifndef ProjectRoot
  #define ProjectRoot ".."
#endif

#define AppName "Fairy Music"
#define AppExeName "Fairy Music.exe"
#define AppPublisher "Fairy Music"
#define SourceDir AddBackslash(ProjectRoot) + "dist\Fairy Music-win32-x64"

[Setup]
; AppId 唯一标识本应用（升级安装会沿用同一目录，无需手写 GUID 的第二次转义）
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
DisableWelcomePage=no
DisableReadyPage=no
; 当前用户安装，不弹 UAC；卸载项写入 HKCU，可在「应用和功能」中看到
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
OutputDir={#ProjectRoot}\dist\installer
OutputBaseFilename=Fairy-Music-Setup-{#AppVersion}-x64
SetupIconFile={#ProjectRoot}\assets\icon.ico
UninstallDisplayIcon={app}\{#AppExeName}
UninstallDisplayName={#AppName} {#AppVersion}
WizardStyle=modern
WizardImageFile={#ProjectRoot}\installer\brand\wizard-large.png
WizardSmallImageFile={#ProjectRoot}\installer\brand\wizard-small.png
WizardImageStretch=yes
Compression=lzma2/max
SolidCompression=yes
CloseApplications=yes
RestartApplications=no
AllowUNCPath=no
ShowLanguageDialog=no
SetupLogging=no

[Languages]
Name: "chs"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: checkedonce

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\{#AppName}"; Filename: "{app}\{#AppExeName}"; WorkingDir: "{app}"; Comment: "{#AppName} {#AppVersion}"
Name: "{autoprograms}\卸载 {#AppName}"; Filename: "{uninstallexe}"; Comment: "卸载 {#AppName}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExeName}"; WorkingDir: "{app}"; Comment: "{#AppName} {#AppVersion}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#AppExeName}"; Description: "{cm:LaunchProgram,{#AppName}}"; WorkingDir: "{app}"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
; 仅清理安装目录内运行期可能产生的日志/缓存，用户数据目录（%APPDATA%）不动
Type: files; Name: "{app}\debug.log"
Type: filesandordirs; Name: "{app}\Cache"
