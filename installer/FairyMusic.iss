; ============================================================
;  Fairy Music 安装脚本（Inno Setup 6.7+）
;  编译：ISCC.exe /DAppVersion=5.72.0 /DProjectRoot=<项目根> installer\FairyMusic.iss
;  或直接：npm run installer
; ============================================================

#ifndef AppVersion
  #define AppVersion "5.72.0"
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
UninstallDisplayIcon={app}\runtime\{#AppExeName}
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
Name: "chs"; MessagesFile: "languages\ChineseSimplified.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: checkedonce

[InstallDelete]
; v5.68：旧版把 Electron 运行时直接铺在安装根目录；升级时清掉这些已知旧文件，
; 统一迁移到 runtime\ 子目录，避免新旧两套运行时并存。不触碰用户自己的文件。
Type: filesandordirs; Name: "{app}\resources"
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
; v5.68：运行时统一收进 runtime\ 子目录，安装根目录只保留启动入口与卸载程序
Source: "{#SourceDir}\*"; DestDir: "{app}\runtime"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
; 安装目录内的启动入口（双击即可运行，不必进入 runtime 找 exe）
Name: "{app}\启动 {#AppName}"; Filename: "{app}\runtime\{#AppExeName}"; WorkingDir: "{app}\runtime"; Comment: "{#AppName} {#AppVersion}"
Name: "{autoprograms}\{#AppName}"; Filename: "{app}\runtime\{#AppExeName}"; WorkingDir: "{app}\runtime"; Comment: "{#AppName} {#AppVersion}"
Name: "{autoprograms}\卸载 {#AppName}"; Filename: "{uninstallexe}"; Comment: "卸载 {#AppName}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\runtime\{#AppExeName}"; WorkingDir: "{app}\runtime"; Comment: "{#AppName} {#AppVersion}"; Tasks: desktopicon

[Run]
Filename: "{app}\runtime\{#AppExeName}"; Description: "{cm:LaunchProgram,{#AppName}}"; WorkingDir: "{app}\runtime"; Flags: nowait postinstall skipifsilent
; v5.72.0：一键更新静默安装完成后由安装器直接拉起新版本（仅带 /AUTOSTART=1 参数时执行）
Filename: "{app}\runtime\{#AppExeName}"; WorkingDir: "{app}\runtime"; Flags: nowait; Check: ShouldAutoStart

[UninstallDelete]
; 仅清理运行期可能产生的日志/缓存，用户数据目录（%APPDATA%）不动
Type: files; Name: "{app}\runtime\debug.log"
Type: filesandordirs; Name: "{app}\runtime\Cache"
Type: files; Name: "{app}\debug.log"
Type: filesandordirs; Name: "{app}\Cache"

[Code]
var
  DrivePage: TInputOptionWizardPage;
  DriveRoots: array[0..25] of String;
  DriveCount: Integer;

function ShouldAutoStart(): Boolean;
begin
  Result := ExpandConstant('{param:AUTOSTART|0}') = '1';
end;

procedure InitializeWizard;
var
  I: Integer;
  Letter, Root, Caption, SysDrive, CurDrive: String;
  Sel: Integer;
begin
  DriveCount := 0;
  DrivePage := CreateInputOptionPage(wpWelcome,
    '选择安装硬盘',
    '选择 Fairy Music 要安装到哪个硬盘',
    '选中一个硬盘后点击“下一步”，下一页仍可修改安装文件夹。',
    True, False);
  SysDrive := Uppercase(Copy(ExpandConstant('{sd}'), 1, 1));
  for I := 0 to 23 do begin
    Letter := Chr(Ord('C') + I);
    Root := Letter + ':\';
    if DirExists(Root) then begin
      Caption := Letter + ' 盘';
      if Uppercase(Letter) = SysDrive then
        Caption := Caption + '（系统盘）';
      DriveRoots[DriveCount] := Root;
      DrivePage.Add(Caption);
      DriveCount := DriveCount + 1;
    end;
  end;
  if DriveCount = 0 then begin
    DriveRoots[0] := ExpandConstant('{sd}\');
    DrivePage.Add('C 盘');
    DriveCount := 1;
  end;
  Sel := 0;
  CurDrive := Uppercase(Copy(WizardForm.DirEdit.Text, 1, 1));
  for I := 0 to DriveCount - 1 do
    if Uppercase(Copy(DriveRoots[I], 1, 1)) = CurDrive then
      Sel := I;
  DrivePage.SelectedValueIndex := Sel;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  Sel: Integer;
  Root, Cur, CurDrive, NewDrive: String;
begin
  Result := True;
  if CurPageID = DrivePage.ID then begin
    Sel := DrivePage.SelectedValueIndex;
    if (Sel >= 0) and (Sel < DriveCount) then begin
      Root := DriveRoots[Sel];
      Cur := WizardForm.DirEdit.Text;
      CurDrive := Uppercase(Copy(Cur, 1, 1));
      NewDrive := Uppercase(Copy(Root, 1, 1));
      if CurDrive <> NewDrive then
        WizardForm.DirEdit.Text := AddBackslash(Root) + 'Fairy Music';
    end;
  end;
end;
