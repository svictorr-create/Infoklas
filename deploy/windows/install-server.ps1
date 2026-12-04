<#
  ІнфоКлас — СЕРВЕР на шкільному ПК з Windows 10/11 (наприклад, ПК вчителя).
  Найпростіше: двічі клацнути install-server.bat — з'явиться меню:
    1 — встановити / перевстановити з цієї теки (дані зберігаються)
    2 — оновити до останньої версії з GitHub (дані зберігаються)
    3 — показати пароль вчителя
    4 — змінити пароль вчителя
    5 — видалити сервер (з даними або без)

  Без меню (від імені адміністратора, з теки проєкту):
    Set-ExecutionPolicy -Scope Process Bypass -Force
    .\deploy\windows\install-server.ps1 -TeacherPassword "надійний-пароль"
    .\deploy\windows\install-server.ps1 -Uninstall          # видалити (дані залишаться)
    .\deploy\windows\install-server.ps1 -Uninstall -PurgeData  # видалити разом з даними (архів бази — у Документах)

  Встановлення:
   1. встановлює Node.js LTS і NSSM (через winget), якщо їх немає;
   2. зупиняє службу, робить резервну копію бази, копіює систему в C:\InfoKlas і встановлює залежності;
   3. пароль вчителя: якщо його ще немає — просить задати, якщо є — показує;
   4. реєструє службу Windows "InfoKlas" — сервер стартує сам при ввімкненні ПК, навіть без входу в систему;
   5. відкриває порт у брандмауері для локальної мережі школи і показує адреси для кіосків.
#>
param(
  [string]$TeacherPassword = "",
  [int]$Port = 3000,
  [string]$InstallDir = "C:\InfoKlas",
  [switch]$Menu,
  [switch]$Uninstall,
  [switch]$PurgeData,
  [string]$Source = ""        # тека з новою версією (для оновлення з GitHub)
)
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}
if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host "Запустіть PowerShell від імені адміністратора." -ForegroundColor Red; exit 1
}
$Src = if ($Source) { Resolve-Path $Source } else { Resolve-Path (Join-Path $PSScriptRoot "..\..") }
$RepoZip = "https://codeload.github.com/svictorr-create/Infoklas/zip/refs/heads/main"
# Скрипт запущено окремо (скачано одним рядком, без ZIP) — встановлюємо з GitHub
$HasSrc = Test-Path (Join-Path $Src "server\index.js")

function Refresh-Path { $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User") }
function Get-Ver {
  try { return (Get-Content (Join-Path $InstallDir "package.json") -Raw | ConvertFrom-Json).version } catch { return "" }
}
function Installed { Test-Path (Join-Path $InstallDir "server\index.js") }
function Plain($s) { [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)) }

# Порт попереднього встановлення (щоб оновлення не змінило адресу для кіосків)
if (-not $PSBoundParameters.ContainsKey('Port') -and (Get-Command nssm -ErrorAction SilentlyContinue) -and (Get-Service InfoKlas -ErrorAction SilentlyContinue)) {
  $envText = ((& nssm get InfoKlas AppEnvironmentExtra 2>$null) -join "`n") -replace "`0", ""   # nssm виводить UTF-16
  if ($envText -match 'PORT=(\d+)') { $Port = [int]$Matches[1] }
}
# Пароль, заданий старою версією скрипта (-TeacherPassword зберігався в налаштуваннях служби)
$OldEnvPw = ""
if ((Get-Command nssm -ErrorAction SilentlyContinue) -and (Get-Service InfoKlas -ErrorAction SilentlyContinue)) {
  $envText = ((& nssm get InfoKlas AppEnvironmentExtra 2>$null) -join "`n") -replace "`0", ""   # nssm виводить UTF-16
  if ($envText -match '(?m)^TEACHER_PASSWORD=(.+)$') { $OldEnvPw = $Matches[1].Trim() }
}

# ---------- Пароль вчителя (через server\teacher-password.js) ----------
function Run-PwTool([string]$cmd, [string]$pw = "") {
  $env:DATA_DIR = Join-Path $InstallDir "data"
  $env:INFOKLAS_NEW_PW = $pw
  try { $lines = & node --disable-warning=ExperimentalWarning (Join-Path $InstallDir "server\teacher-password.js") $cmd }
  finally { Remove-Item Env:INFOKLAS_NEW_PW -ErrorAction SilentlyContinue }
  $last = @($lines | Where-Object { $_ -match '^\{' })[-1]
  if (-not $last) { throw "Не вдалося прочитати відповідь: $lines" }
  return $last | ConvertFrom-Json
}
function Ask-NewPassword {
  while ($true) {
    $p1 = Plain (Read-Host "   Новий пароль вчителя (не менше 6 символів)" -AsSecureString)
    if ($p1.Length -lt 6) { Write-Host "   Закороткий пароль." -ForegroundColor Yellow; continue }
    $p2 = Plain (Read-Host "   Ще раз" -AsSecureString)
    if ($p1 -ceq $p2) { return $p1 }
    Write-Host "   Паролі не збігаються — спробуйте ще раз." -ForegroundColor Yellow
  }
}
function Set-TeacherPassword([string]$pw) {
  $r = Run-PwTool "set" $pw
  if (-not $r.ok) { throw $r.error }
  Write-Host "   Пароль вчителя збережено. Логін: $($r.login)" -ForegroundColor Green
}
function Show-TeacherPassword {
  $r = Run-PwTool "show"
  if (-not $r.exists) { Write-Host "   Обліковий запис вчителя ще не створено." -ForegroundColor Yellow; return $r }
  Write-Host ""
  Write-Host "   ┌──────────────────────────────────────────" -ForegroundColor Green
  Write-Host "   │ Логін вчителя:  $($r.login)" -ForegroundColor Green
  if ($r.password) {
    Write-Host "   │ Пароль:         $($r.password)" -ForegroundColor Green
    if ($r.password -eq 'teacher123') { Write-Host "   │ ⚠ Це стандартний пароль — змініть його (пункт 4 меню)." -ForegroundColor Yellow }
  } else {
    Write-Host "   │ Пароль: невідомий (його змінили до цієї версії)." -ForegroundColor Yellow
    Write-Host "   │ Задайте новий — пункт 4 меню." -ForegroundColor Yellow
  }
  Write-Host "   └──────────────────────────────────────────" -ForegroundColor Green
  return $r
}
function Ensure-TeacherPassword {
  Write-Host "== Пароль вчителя" -ForegroundColor Cyan
  $r = Run-PwTool "show"
  if (-not $r.exists) {
    Write-Host "   Пароль вчителя ще не встановлено — придумайте його (знатимете лише ви)."
    $pw = if ($TeacherPassword) { $TeacherPassword } else { Ask-NewPassword }
    Set-TeacherPassword $pw
  } elseif (-not $r.password) {
    # пароль невідомий скрипту: перевіряємо той, що вказали під час попереднього встановлення
    foreach ($cand in @($TeacherPassword, $OldEnvPw) | Where-Object { $_ }) { if ((Run-PwTool "adopt" $cand).ok) { break } }
  }
  $null = Show-TeacherPassword
}

# ---------- Встановлення / перевстановлення ----------
function Install-Server {
  Write-Host "== 1. Node.js і NSSM" -ForegroundColor Cyan
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
    Refresh-Path
  }
  $nodeVer = [version]((node -v).TrimStart('v'))
  if ($nodeVer -lt [version]"22.5.0") { Write-Host "Потрібен Node.js 22.5+ (зараз $nodeVer). Оновіть: winget upgrade OpenJS.NodeJS.LTS" -ForegroundColor Red; exit 1 }
  if (-not (Get-Command nssm -ErrorAction SilentlyContinue)) {
    winget install --id NSSM.NSSM -e --accept-source-agreements --accept-package-agreements
    Refresh-Path
  }

  Write-Host "== 2. Копіювання в $InstallDir" -ForegroundColor Cyan
  if (Get-Service InfoKlas -ErrorAction SilentlyContinue) { nssm stop InfoKlas | Out-Null; Start-Sleep 2 }
  New-Item -ItemType Directory -Force -Path $InstallDir, "$InstallDir\data", "$InstallDir\logs" | Out-Null
  $db = "$InstallDir\data\school.db"
  if (Test-Path $db) {
    $bk = "$InstallDir\data\backup"
    New-Item -ItemType Directory -Force -Path $bk | Out-Null
    $stamp = Get-Date -Format "yyyy-MM-dd_HH-mm"
    foreach ($f in "school.db", "school.db-wal", "school.db-shm") { if (Test-Path "$InstallDir\data\$f") { Copy-Item -Force "$InstallDir\data\$f" "$bk\$stamp-$f" } }
    # зберігаємо 10 останніх копій
    Get-ChildItem $bk -Filter "*-school.db" | Sort-Object Name -Descending | Select-Object -Skip 10 | ForEach-Object { Remove-Item -Force $_.FullName, ($_.FullName + "-wal"), ($_.FullName + "-shm") -ErrorAction SilentlyContinue }
    Write-Host "   Резервна копія бази: $bk\$stamp-school.db"
  }
  foreach ($item in "server", "public", "package.json", "package-lock.json") { Copy-Item -Recurse -Force (Join-Path $Src $item) $InstallDir }
  New-Item -ItemType Directory -Force -Path "$InstallDir\kiosk" | Out-Null
  Copy-Item -Recurse -Force (Join-Path $Src "kiosk\windows") "$InstallDir\kiosk"   # скрипт підготовки учнівських ПК (роздає сервер)
  Push-Location $InstallDir
  npm ci --omit=dev
  Pop-Location

  Ensure-TeacherPassword

  Write-Host "== 3. Служба Windows 'InfoKlas'" -ForegroundColor Cyan
  $node = (Get-Command node).Source
  if (Get-Service InfoKlas -ErrorAction SilentlyContinue) { nssm stop InfoKlas | Out-Null; nssm remove InfoKlas confirm | Out-Null }
  nssm install InfoKlas $node "--disable-warning=ExperimentalWarning" "server\index.js" | Out-Null
  nssm set InfoKlas AppDirectory $InstallDir | Out-Null
  nssm set InfoKlas AppEnvironmentExtra "PORT=$Port" "DATA_DIR=$InstallDir\data" | Out-Null
  nssm set InfoKlas AppStdout "$InstallDir\logs\server.log" | Out-Null
  nssm set InfoKlas AppStderr "$InstallDir\logs\server.log" | Out-Null
  nssm set InfoKlas Start SERVICE_AUTO_START | Out-Null
  nssm set InfoKlas AppExit Default Restart | Out-Null
  nssm start InfoKlas | Out-Null

  Write-Host "== 4. Брандмауер (лише приватні адреси шкільної мережі)" -ForegroundColor Cyan
  Get-NetFirewallRule -DisplayName "InfoKlas" -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  # Profile Any: шкільна мережа часто має тип «Загальнодоступна» — тоді правило лише для Private/Domain не діє.
  # RemoteAddress — усі приватні діапазони (класи, Wi-Fi для телефонів можуть бути в різних підмережах); з інтернету порт закритий.
  New-NetFirewallRule -DisplayName "InfoKlas" -Direction Inbound -Protocol TCP -LocalPort $Port -Action Allow -Profile Any -RemoteAddress 10.0.0.0/8,172.16.0.0/12,192.168.0.0/16 | Out-Null

  Start-Sleep 3
  try { $null = Invoke-WebRequest -UseBasicParsing -TimeoutSec 10 "http://localhost:$Port/"; Write-Host "   Сервер відповідає на http://localhost:$Port" -ForegroundColor Green }
  catch { Write-Host "   УВАГА: сервер не відповідає. Журнал: $InstallDir\logs\server.log" -ForegroundColor Red }
  $ips = Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike "127.*" -and $_.IPAddress -notlike "169.254.*" } | Select-Object -ExpandProperty IPAddress
  $ver = Get-Ver
  Write-Host ""
  Write-Host "Готово! Сервер ІнфоКлас $ver працює як служба Windows і запускається сам." -ForegroundColor Green
  Write-Host "  Вчитель на цьому ПК:   http://localhost:$Port"
  foreach ($ip in $ips) { Write-Host "  Учні / кіоски в класі: http://${ip}:$Port" }
  Write-Host "  Дані: $InstallDir\data   Резервні копії: $InstallDir\data\backup   Журнал: $InstallDir\logs\server.log"
  Write-Host "Порада: у налаштуваннях роутера закріпіть за цим ПК постійну IP-адресу."
}

# ---------- Оновлення з GitHub ----------
function Update-FromGitHub {
  Write-Host "== Завантаження останньої версії з GitHub" -ForegroundColor Cyan
  $tmp = Join-Path $env:TEMP "infoklas-update"
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Force -Path $tmp | Out-Null
  $zip = Join-Path $tmp "infoklas.zip"
  try { Invoke-WebRequest -UseBasicParsing $RepoZip -OutFile $zip }
  catch { Write-Host "Не вдалося завантажити: $($_.Exception.Message)" -ForegroundColor Red; return }
  Expand-Archive -Force $zip $tmp
  $new = Get-ChildItem $tmp -Directory | Select-Object -First 1
  Get-ChildItem -Recurse -LiteralPath $new.FullName | Unblock-File
  $script = Join-Path $new.FullName "deploy\windows\install-server.ps1"
  # Встановлюємо новою версією скрипта (вона може містити нові кроки)
  & $script -Source $new.FullName -Port $Port -InstallDir $InstallDir
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}

# ---------- Видалення ----------
# Зупиняє й видаляє службу, правило брандмауера і файли програми.
# Дані (база, файли учнів, пароль вчителя) за замовчуванням залишаються в $InstallDir\data —
# їх підхопить наступне встановлення. Якщо видаляти й дані — спершу робиться ZIP-архів у «Документах».
function Uninstall-Server([bool]$purge, [bool]$ask) {
  if (-not (Installed) -and -not (Get-Service InfoKlas -ErrorAction SilentlyContinue) -and -not (Test-Path $InstallDir)) {
    Write-Host "Сервер ІнфоКлас на цьому ПК не встановлено." -ForegroundColor Yellow; return
  }
  if ($ask) {
    Write-Host ""
    Write-Host "  Видалення сервера ІнфоКлас з $InstallDir" -ForegroundColor Yellow
    Write-Host "  Учні та вчитель не зможуть підключитися, доки сервер не встановлять знову."
    Write-Host ""
    Write-Host "  1 — Видалити програму, ДАНІ ЗАЛИШИТИ (класи, учні, журнал, роботи — у $InstallDir\data)"
    Write-Host "  2 — Видалити все разом з даними (перед цим — архів бази в «Документах»)"
    Write-Host "  0 — Скасувати"
    $m = Read-Host "  Ваш вибір"
    if ($m -eq "1") { $purge = $false }
    elseif ($m -eq "2") {
      $purge = $true
      Write-Host "  УВАГА: будуть видалені всі класи, учні, оцінки, журнал і роботи учнів." -ForegroundColor Red
      if ((Read-Host "  Щоб підтвердити, введіть слово ВИДАЛИТИ") -cne "ВИДАЛИТИ") { Write-Host "  Скасовано." -ForegroundColor Yellow; return }
    }
    else { Write-Host "  Скасовано." -ForegroundColor Yellow; return }
  }
  Set-Location $env:TEMP   # щоб поточна тека не заважала видаленню

  Write-Host "== 1. Служба Windows InfoKlas" -ForegroundColor Cyan
  if (Get-Service InfoKlas -ErrorAction SilentlyContinue) {
    if (Get-Command nssm -ErrorAction SilentlyContinue) {
      nssm stop InfoKlas 2>$null | Out-Null
      nssm remove InfoKlas confirm 2>$null | Out-Null
    } else {
      Stop-Service InfoKlas -Force -ErrorAction SilentlyContinue
      sc.exe delete InfoKlas | Out-Null
    }
    Start-Sleep 2
    Write-Host "   службу зупинено й видалено"
  } else { Write-Host "   служби немає" }

  Write-Host "== 2. Правило брандмауера" -ForegroundColor Cyan
  Get-NetFirewallRule -DisplayName "InfoKlas" -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  Write-Host "   видалено"

  Write-Host "== 3. Файли" -ForegroundColor Cyan
  if (Test-Path $InstallDir) {
    $data = Join-Path $InstallDir "data"
    if ($purge) {
      if (Test-Path (Join-Path $data "school.db")) {
        $docs = [Environment]::GetFolderPath("MyDocuments")
        if (-not $docs -or -not (Test-Path $docs)) { $docs = $env:PUBLIC }
        $zip = Join-Path $docs ("InfoKlas-arhiv-" + (Get-Date -Format "yyyyMMdd-HHmmss") + ".zip")
        try {
          Compress-Archive -Path (Join-Path $data "*") -DestinationPath $zip -Force
          Write-Host "   Архів даних (про всяк випадок): $zip" -ForegroundColor Green
        } catch {
          Write-Host "   Не вдалося створити архів даних: $($_.Exception.Message)" -ForegroundColor Red
          if ((Read-Host "   Усе одно видалити дані без архіву? (так/ні)") -ne "так") { $purge = $false }
        }
      }
    }
    if ($purge) {
      Remove-Item -Recurse -Force $InstallDir -ErrorAction SilentlyContinue
    } else {
      Get-ChildItem -Force $InstallDir | Where-Object { $_.Name -ne "data" } | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
    }
    $left = @(Get-ChildItem -Force -Recurse $InstallDir -ErrorAction SilentlyContinue | Where-Object { $purge -or $_.FullName -notlike "$data*" })
    if ($left.Count) { Write-Host "   Деякі файли зайняті й не видалились — перезавантажте ПК і видаліть теку $InstallDir вручну." -ForegroundColor Yellow }
    elseif ($purge) { Write-Host "   теку $InstallDir видалено повністю" }
    else { Write-Host "   програму видалено; дані залишились у $data" }
  }

  Write-Host ""
  Write-Host "Сервер ІнфоКлас видалено." -ForegroundColor Green
  if (-not $purge -and (Test-Path (Join-Path $InstallDir "data"))) {
    Write-Host "  Дані збережено в $InstallDir\data — після повторного встановлення все повернеться."
    Write-Host "  Щоб прибрати і їх — запустіть видалення ще раз і оберіть «Видалити все разом з даними»."
  }
  Write-Host "  Node.js і NSSM залишились (їх можуть використовувати інші програми)."
  Write-Host "  Їх можна видалити окремо: «Параметри» → «Програми» або winget uninstall OpenJS.NodeJS.LTS / NSSM.NSSM"
}

# ---------- Запуск ----------
if ($Uninstall) { Uninstall-Server ([bool]$PurgeData) $false; exit 0 }
if (-not $Menu) { if ($HasSrc) { Install-Server } else { Update-FromGitHub }; exit 0 }

while ($true) {
  $ver = $null
  if (Installed) { $ver = Get-Ver; if (-not $ver) { $ver = "?" } }
  Write-Host ""
  Write-Host "  ═══ ІнфоКлас — сервер ═══" -ForegroundColor Cyan
  Write-Host ("  " + $(if ($ver) { "Встановлено: версія $ver у $InstallDir (порт $Port)" } else { "Сервер на цьому ПК ще не встановлено" }))
  Write-Host ""
  if ($HasSrc) { Write-Host "  1 — $(if ($ver) { 'Перевстановити з цієї теки' } else { 'Встановити з цієї теки' }) (дані зберігаються)" }
  Write-Host "  2 — $(if ($ver) { 'Оновити до останньої версії з GitHub' } else { 'Встановити останню версію з GitHub' }) (дані зберігаються)"
  if ($ver) {
    Write-Host "  3 — Показати пароль вчителя"
    Write-Host "  4 — Змінити пароль вчителя"
  }
  if ($ver -or (Test-Path $InstallDir) -or (Get-Service InfoKlas -ErrorAction SilentlyContinue)) { Write-Host "  5 — Видалити сервер" }
  Write-Host "  0 — Вихід"
  $c = Read-Host "  Ваш вибір"
  try {
    switch ($c) {
      "1" { if ($HasSrc) { Install-Server } }
      "2" { Update-FromGitHub }
      "3" { if ($ver) { $null = Show-TeacherPassword } }
      "4" { if ($ver) { Set-TeacherPassword (Ask-NewPassword); $null = Show-TeacherPassword } }
      "5" { Uninstall-Server $false $true }
      "0" { exit 0 }
      default { }
    }
  } catch { Write-Host "ПОМИЛКА: $($_.Exception.Message)" -ForegroundColor Red }
}
