; ІнфоКлас — інсталятор сервера одним файлом (InfoKlas-Setup.exe).
; Збирає GitHub Actions («Інсталятор сервера»): усередині лише потрібне для сервера (~1 МБ) —
; server, public, package*.json, скрипти встановлення і підготовки учнівських ПК.
; Запуск: розпаковує у тимчасову теку й відкриває звичне меню install-server.ps1
; (1 — встановити, 2 — оновити, ... 7 — відновити з архіву). Кіоск сервер після встановлення
; завантажить з GitHub сам (сторінка «Комп'ютери»).
Unicode true
!ifndef VERSION
  !define VERSION "0.0.0"
!endif
Name "ІнфоКлас ${VERSION}"
Caption "ІнфоКлас ${VERSION} — встановлення сервера"
OutFile "InfoKlas-Setup.exe"
RequestExecutionLevel admin
SilentInstall silent
SetCompressor /SOLID lzma
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "InfoKlas"
VIAddVersionKey "FileDescription" "InfoKlas server setup"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "InfoKlas"

Section
  StrCpy $0 "$TEMP\infoklas-setup"
  RMDir /r $0
  SetOutPath $0
  File /r "pkg\*.*"
  ; вікно PowerShell з меню; чекаємо, поки користувач вийде з меню (0 — Вихід)
  ExecWait 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$0\setup.ps1"'
  SetOutPath $TEMP
  RMDir /r $0
SectionEnd
