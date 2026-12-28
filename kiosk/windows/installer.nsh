; Service that removes forbidden programs (see windows/software.ps1). The task is created on every install and update.
!macro customInstall
  nsExec::Exec '"$WINDIR\sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\software.ps1" -Mode install'
  Pop $0
!macroend
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ; the script may already be deleted at this point, so use the built-in tool
    nsExec::Exec '"$SYSDIR\schtasks.exe" /Delete /F /TN "InfoKlas Kiosk Service"'
    Pop $0
  ${endIf}
!macroend
