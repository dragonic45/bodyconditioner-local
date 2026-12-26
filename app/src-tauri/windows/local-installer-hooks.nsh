; A LAN installation always has its own name, data directory and shortcuts.
; A normal update is allowed only over the same LAN installation. Never stop
; a running app, change network policy, or install a remote-access service.
!macroundef CheckIfAppIsRunning
!macro CheckIfAppIsRunning executableName productName
  nsis_tauri_utils::FindProcessCurrentUser "${executableName}"
  Pop $R0
  ${If} $R0 = 0
    SetErrorLevel 73
    IfSilent +2 0
    MessageBox MB_OK "${productName}을 정상 종료한 뒤 다시 설치해 주세요."
    Quit
  ${EndIf}
!macroend
!macro NSIS_HOOK_PREINSTALL
  !insertmacro CheckIfAppIsRunning "${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
  IfFileExists "$INSTDIR\bodyconditioner-charting-demo.exe" local_wrong_destination 0
  IfFileExists "$INSTDIR\bodyconditioner-headquarters.exe" local_wrong_destination 0
  IfFileExists "$INSTDIR\bodyconditioner-charting-public.exe" local_wrong_destination 0
  IfFileExists "$INSTDIR\bodyconditioner-store-validation.exe" local_wrong_destination 0
  IfFileExists "$INSTDIR\bodyconditioner-hq-validation.exe" local_wrong_destination 0
  IfFileExists "$INSTDIR\${MAINBINARYNAME}.exe" local_destination_ok 0
  IfFileExists "$INSTDIR\paired-hub\*.*" local_wrong_destination local_destination_ok
  local_wrong_destination:
    SetErrorLevel 74
    IfSilent +2 0
    MessageBox MB_OK "기존 매장판과 다른 설치 폴더를 선택해 주세요."
    Quit
  local_destination_ok:
!macroend
!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
!macroend
!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro CheckIfAppIsRunning "${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
!macroend
