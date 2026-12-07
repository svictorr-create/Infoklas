# ІнфоКлас — запуск меню встановлення з InfoKlas-Setup.exe (файли розпаковано в тимчасову теку)
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}
$Host.UI.RawUI.WindowTitle = "ІнфоКлас — встановлення сервера"
try { & (Join-Path $PSScriptRoot "deploy\windows\install-server.ps1") -Menu }
catch { Write-Host $_ -ForegroundColor Red }
Write-Host ""
Read-Host "Натисніть Enter, щоб закрити це вікно"
