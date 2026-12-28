; Service that removes forbidden programs (see windows/software.ps1). The task is created on every install and update.
!macro customInstall
  nsExec::Exec '"$WINDIR\sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\software.ps1" -Mode install'
  Pop $0
!macroend
!macro customUnInstall
  ${ifNot} ${isUpdated}
    nsExec::Exec '"$WINDIR\sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\software.ps1" -Mode uninstall'
    Pop $0
  ${endIf}
!macroend
