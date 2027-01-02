; NCH Windows 설치 파일 (Inno Setup 7 이상 — 6 에는 ChineseSimplified.isl 이 없음) — packaging/windows/build.js 가 부름
;   ISCC /DAppVersion=1.4.0 /DSourceDir=dist\stage\NCH /DOutputDir=dist nch.iss
; 관리자 권한 없이 사용자 폴더(%LOCALAPPDATA%\Programs\NCH)에 설치. 데이터는 %LOCALAPPDATA%\NCH (실행기가 만듦).

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef SourceDir
  #define SourceDir "..\..\dist\stage\NCH"
#endif
#ifndef OutputDir
  #define OutputDir "..\..\dist"
#endif

[Setup]
; AppId 는 바꾸지 말 것 — 새 판이 기존 설치를 덮어쓰는 기준
AppId={{185C3182-335D-44EB-B55B-331106F744AD}
AppName=NCH (Noxbly Complex Harness)
AppVersion={#AppVersion}
AppVerName=NCH {#AppVersion}
AppPublisher=NOXBLY R&D
AppPublisherURL=https://github.com/noxbly/NoxblyComplexHarness
AppSupportURL=https://github.com/noxbly/NoxblyComplexHarness/issues
AppUpdatesURL=https://github.com/noxbly/NoxblyComplexHarness/releases
AppCopyright=Copyright (c) 2026 NOXBLY R&D
VersionInfoVersion={#AppVersion}
VersionInfoProductName=NCH
PrivilegesRequired=lowest
DefaultDirName={autopf}\NCH
DisableProgramGroupPage=yes
DisableDirPage=auto
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputDir={#OutputDir}
OutputBaseFilename=NCH-Setup-{#AppVersion}-x64
SetupIconFile=nch.ico
UninstallDisplayIcon={app}\nch.ico
UninstallDisplayName=NCH {#AppVersion}
LicenseFile=..\..\LICENSE
WizardStyle=modern
Compression=lzma2/max
SolidCompression=yes
LZMANumBlockThreads=4
; 켜져 있는 NCH 를 닫고 설치·제거 (Restart Manager + 아래 [Code] 의 프로세스 정리)
CloseApplications=yes
RestartApplications=no
ShowLanguageDialog=auto

[Languages]
Name: "korean"; MessagesFile: "compiler:Languages\Korean.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"
Name: "chinesesimplified"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"
Name: "japanese"; MessagesFile: "compiler:Languages\Japanese.isl"

[CustomMessages]
korean.RunNch=NCH 실행
english.RunNch=Launch NCH
chinesesimplified.RunNch=启动 NCH
japanese.RunNch=NCH を起動
korean.DeleteData=NCH 데이터(계정·설정·실행 기록·받은 도구)도 지울까요?%n%n%1%n%n[아니요]를 누르면 데이터는 남아 다시 설치했을 때 그대로 씁니다.
english.DeleteData=Also delete NCH data (accounts, settings, run history, downloaded tools)?%n%n%1%n%nChoose No to keep it for a later reinstall.
chinesesimplified.DeleteData=是否同时删除 NCH 数据(账号、设置、运行记录、下载的工具)?%n%n%1%n%n选择“否”将保留数据,重新安装后可继续使用。
japanese.DeleteData=NCH のデータ(アカウント・設定・実行履歴・ダウンロードしたツール)も削除しますか?%n%n%1%n%n「いいえ」を選ぶとデータは残り、再インストール後もそのまま使えます。
korean.OpenDataDir=NCH 데이터 폴더 열기
english.OpenDataDir=Open NCH data folder
chinesesimplified.OpenDataDir=打开 NCH 数据文件夹
japanese.OpenDataDir=NCH データフォルダーを開く

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[InstallDelete]
; 새 판을 설치할 때 이전 판 프로그램 파일을 먼저 지움 (데이터 폴더는 따로라 영향 없음)
Type: filesandordirs; Name: "{app}\app"
Type: filesandordirs; Name: "{app}\runtime"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{autoprograms}\NCH"; Filename: "{app}\runtime\node\node.exe"; Parameters: """{app}\nch-launcher.js"""; WorkingDir: "{app}"; IconFilename: "{app}\nch.ico"; Comment: "Noxbly Complex Harness"
Name: "{autoprograms}\{cm:OpenDataDir}"; Filename: "{localappdata}\NCH"
Name: "{autodesktop}\NCH"; Filename: "{app}\runtime\node\node.exe"; Parameters: """{app}\nch-launcher.js"""; WorkingDir: "{app}"; IconFilename: "{app}\nch.ico"; Tasks: desktopicon

[Dirs]
Name: "{localappdata}\NCH"; Flags: uninsneveruninstall

[Run]
Filename: "{app}\runtime\node\node.exe"; Parameters: """{app}\nch-launcher.js"""; WorkingDir: "{app}"; Description: "{cm:RunNch}"; Flags: postinstall nowait skipifsilent

[UninstallDelete]
; 실행 중 생긴 파이썬 캐시 등 (설치 폴더 안만)
Type: filesandordirs; Name: "{app}\app"
Type: filesandordirs; Name: "{app}\runtime"

[Code]
{ 설치 폴더의 node.exe·python.exe 로 돌고 있는 NCH(서버·하네스·aider)를 끔 — 다른 곳의 node 는 건드리지 않음 }
procedure StopNch();
var
  Code: Integer;
  Cmd: String;
begin
  Cmd := '-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "' +
    '$d = ''' + ExpandConstant('{app}') + '\''; ' +
    'Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($d, [StringComparison]::OrdinalIgnoreCase) } | ' +
    'ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"';
  Exec('powershell.exe', Cmd, '', SW_HIDE, ewWaitUntilTerminated, Code);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  if DirExists(ExpandConstant('{app}\runtime')) then StopNch();
  Result := '';
end;

function InitializeUninstall(): Boolean;
begin
  StopNch();
  Result := True;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  DataDir: String;
begin
  if CurUninstallStep = usPostUninstall then
  begin
    DataDir := ExpandConstant('{localappdata}\NCH');
    if DirExists(DataDir) and not UninstallSilent then
      if MsgBox(FmtMessage(CustomMessage('DeleteData'), [DataDir]), mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
        DelTree(DataDir, True, True, True);
  end;
end;
