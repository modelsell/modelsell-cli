Unicode true
RequestExecutionLevel user
ManifestDPIAware true
ManifestSupportedOS Win10
SetCompressor /SOLID lzma
AllowSkipFiles off
Name "ModelSell"
BrandingText "ModelSell ${VERSION}"
OutFile "${STAGE}\${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\ModelSell"
VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=2052 "ProductName" "ModelSell"
VIAddVersionKey /LANG=2052 "FileDescription" "ModelSell 安装程序"
VIAddVersionKey /LANG=2052 "CompanyName" "ModelSell"
VIAddVersionKey /LANG=2052 "LegalCopyright" "© ModelSell"
VIAddVersionKey /LANG=2052 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=2052 "ProductVersion" "${VERSION}"

!include "MUI2.nsh"
!include "x64.nsh"
!include "WinVer.nsh"
!include "${STAGE}\payload.nsh"

!define ARP "Software\Microsoft\Windows\CurrentVersion\Uninstall\ModelSell"
!define PROTOCOL "Software\Classes\com.modelsell.cli.mac"
!define MUI_ICON ".build\ModelSell.ico"
!define MUI_UNICON ".build\ModelSell.ico"
!define MUI_WELCOMEPAGE_TITLE "安装 ModelSell"
!define MUI_WELCOMEPAGE_TEXT "查看用量，配置 Agent 和 MCP，测试与切换接口节点。$\r$\n$\r$\n应用将安装到当前用户的个人目录，并添加到开始菜单。无需管理员权限。$\r$\n$\r$\n升级前请先退出 ModelSell，并关闭仍在使用 ModelSell MCP 的 Agent。"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\ModelSell.exe"
!define MUI_FINISHPAGE_RUN_TEXT "启动 ModelSell"
!insertmacro MUI_PAGE_FINISH
!define MUI_UNCONFIRMPAGE_TEXT_TOP "卸载将保留登录信息、Agent 配置和备份。使用内置 CLI 的 Agent 可能无法继续连接，建议先在 ModelSell 中删除相关 MCP 注册或撤销配置。"
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_UNPAGE_FINISH
!insertmacro MUI_LANGUAGE "SimpChinese"

; Wails uses a named mutex. Also check for a CLI still held open by an
; external MCP client before replacing or deleting either executable.
!macro CheckExecutable target
  ${If} ${FileExists} "$INSTDIR\${target}"
    System::Call 'kernel32::CreateFileW(w "$INSTDIR\${target}", i 0x40000000, i 7, p 0, i 3, i 128, p 0)p.r0'
    IntPtrCmp $0 -1 busy
    System::Call 'kernel32::CloseHandle(p r0)'
  ${EndIf}
!macroend

!macro CheckRunning
  retry:
  System::Call 'kernel32::OpenMutexW(i 0x00100000, i 0, w "wails-app-ModelSellWindowssim")p.r0 ?e'
  Pop $1
  ${If} $0 != 0
    System::Call 'kernel32::CloseHandle(p r0)'
    Goto busy
  ${EndIf}
  ; ERROR_FILE_NOT_FOUND is the only expected failure for a closed app.
  StrCmp $1 2 0 busy
  !insertmacro CheckExecutable "ModelSell.exe"
  !insertmacro CheckExecutable "helpers\modelsell.exe"
  Goto available
  busy:
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "请退出 ModelSell 并关闭正在使用内置 CLI 的 Agent，然后重试。若仍无法继续，请检查安装目录的写入权限。" /SD IDCANCEL IDRETRY retry
    SetErrorLevel 32
    Abort
  available:
!macroend

Function .onInit
  ${IfNot} ${AtLeastWin10}
  ${OrIfNot} ${IsNativeAMD64}
    MessageBox MB_OK|MB_ICONSTOP "请在 x64 处理器的 Windows 10 或更高版本上安装 ModelSell。" /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}
  SetRegView 64
  SetShellVarContext current
  ; Ignore a caller-supplied /D path. The helper must stay at a stable path.
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\ModelSell"
FunctionEnd

Section "ModelSell"
  ReadRegStr $0 HKCU "${ARP}" "UninstallString"
  StrCmp $0 '"$INSTDIR\Uninstall.exe"' install
  StrCmp $0 "" 0 conflict
  ; A failed first install may have extracted part of the payload before
  ; UninstallString was written. Only resume in our original directory.
  ReadRegStr $1 HKCU "${ARP}" "Installing"
  StrCmp $1 "$INSTDIR" install
  StrCmp $1 "" 0 conflict
  !insertmacro CheckConflicts
  IfFileExists "$INSTDIR\Uninstall.exe" conflict
  IfFileExists "$SMPROGRAMS\ModelSell.lnk" conflict install
  conflict:
    MessageBox MB_OK|MB_ICONSTOP "安装位置已有其他文件或注册信息。请检查 $INSTDIR 和开始菜单中的 ModelSell 快捷方式后重试。" /SD IDOK
    SetErrorLevel 1
    Abort
  install:
  !insertmacro CheckRunning
  ClearErrors
  WriteRegStr HKCU "${ARP}" "Installing" "$INSTDIR"
  IfErrors failed
  SetOverwrite on
  !insertmacro InstallPayload
  SetOutPath "$INSTDIR"
  IfErrors failed
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\ModelSell.lnk" "$INSTDIR\ModelSell.exe"
  WriteRegStr HKCU "${ARP}" "DisplayName" "ModelSell"
  WriteRegStr HKCU "${ARP}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${ARP}" "Publisher" "ModelSell"
  WriteRegStr HKCU "${ARP}" "DisplayIcon" '"$INSTDIR\ModelSell.exe",0'
  WriteRegStr HKCU "${ARP}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${ARP}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${ARP}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${ARP}" "EstimatedSize" ${SIZE_KB}
  WriteRegDWORD HKCU "${ARP}" "NoModify" 1
  WriteRegDWORD HKCU "${ARP}" "NoRepair" 1
  IfErrors failed
  DeleteRegValue HKCU "${ARP}" "Installing"
  IfErrors failed done
  failed:
  MessageBox MB_OK|MB_ICONSTOP "未能完成安装，请检查当前用户的写入权限后重试。" /SD IDOK
  SetErrorLevel 1
  Abort
  done:
SectionEnd

Function un.onInit
  SetRegView 64
  SetShellVarContext current
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\ModelSell"
  ReadRegStr $0 HKCU "${ARP}" "UninstallString"
  ${If} $0 != '"$INSTDIR\Uninstall.exe"'
    MessageBox MB_OK|MB_ICONSTOP "此安装已变更，未移除任何文件。请从 Windows 设置中选择当前的 ModelSell 卸载。" /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}
FunctionEnd

Section "Uninstall"
  !insertmacro CheckRunning
  SetOutPath "$TEMP"
  ClearErrors
  !insertmacro RemovePayload
  ${If} ${Errors}
    MessageBox MB_OK|MB_ICONSTOP "部分程序文件仍被占用，已保留卸载入口。请关闭相关程序后重试。" /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}
  !insertmacro RemoveEmptyFolders
  ; A portable copy may have become the active protocol handler.
  ReadRegStr $0 HKCU "${PROTOCOL}" "ModelSellDesktop"
  ReadRegStr $1 HKCU "${PROTOCOL}\shell\open\command" ""
  ${If} $0 == "ModelSell.Windows"
  ${AndIf} $1 == '"$INSTDIR\ModelSell.exe" "%1"'
    DeleteRegValue HKCU "${PROTOCOL}\shell\open\command" ""
    DeleteRegKey /ifempty HKCU "${PROTOCOL}\shell\open\command"
    DeleteRegKey /ifempty HKCU "${PROTOCOL}\shell\open"
    DeleteRegKey /ifempty HKCU "${PROTOCOL}\shell"
    DeleteRegValue HKCU "${PROTOCOL}" "ModelSellDesktop"
    DeleteRegValue HKCU "${PROTOCOL}" "URL Protocol"
    DeleteRegValue HKCU "${PROTOCOL}" ""
    DeleteRegKey /ifempty HKCU "${PROTOCOL}"
  ${EndIf}
  Delete "$SMPROGRAMS\ModelSell.lnk"
  Delete "$INSTDIR\Uninstall.exe"
  DeleteRegKey HKCU "${ARP}"
  RMDir "$INSTDIR"
SectionEnd
