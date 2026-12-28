<#
  ІнфоКлас — СЕРВЕР на шкільному ПК з Windows 10/11 (наприклад, ПК вчителя).
  Найпростіше: двічі клацнути install-server.bat — з'явиться меню:
    1 — встановити / перевстановити з цієї теки (дані зберігаються)
    2 — оновити до останньої версії з GitHub (дані зберігаються)
    3 — показати пароль вчителя
    4 — змінити пароль вчителя
    5 — повністю видалити ІнфоКлас (крім теки інсталятора); дані — архівом, залишити або видалити
    6 — зберегти архів даних (резервна копія / перенесення на інший ПК)
    7 — відновити дані з архіву (перенесення сервера з іншого ПК)

  Без меню (від імені адміністратора, з теки проєкту):
    Set-ExecutionPolicy -Scope Process Bypass -Force
    .\deploy\windows\install-server.ps1 -TeacherPassword "надійний-пароль"
    .\deploy\windows\install-server.ps1 -Uninstall          # видалити (дані залишаться)
    .\deploy\windows\install-server.ps1 -Backup             # архів даних у «Документи»
    .\deploy\windows\install-server.ps1 -Restore D:\InfoKlas-arhiv-20261204-1700.zip
    .\deploy\windows\install-server.ps1 -Uninstall -PurgeData  # видалити все, дані — архівом у «Документи»

  Встановлення:
   1. встановлює Node.js LTS і NSSM (через winget), якщо їх немає;
   2. готує нову версію поруч зі старою, зупиняє службу, робить резервну копію бази й замінює файли в C:\InfoKlas;
      якщо нова версія не запускається — повертає попередню;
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
  [switch]$Backup,
  [string]$Restore = "",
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

$MarkKey = "HKLM:\SOFTWARE\InfoKlas"
function Set-Mark([string]$name, [string]$value = "1") { if (-not (Test-Path $MarkKey)) { New-Item -Path $MarkKey -Force | Out-Null }; Set-ItemProperty -Path $MarkKey -Name $name -Value $value }
function Get-Mark([string]$name) { try { return (Get-ItemProperty -Path $MarkKey -Name $name -ErrorAction Stop).$name } catch { return $null } }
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
# Файли програми в $InstallDir (дані — окремо, у data)
$AppItems = "server", "public", "kiosk", "node_modules", "package.json", "package-lock.json", "installed.json"
# Перейменування теки; антивірус інколи ненадовго тримає щойно створені файли
function Move-Retry([string]$from, [string]$to) {
  for ($i = 1; ; $i++) { try { Move-Item -Force -LiteralPath $from -Destination $to -ErrorAction Stop; return } catch { if ($i -ge 8) { throw }; Start-Sleep 1 } }
}
# Повернути попередню версію з .old (також якщо минуле оновлення обірвалося, напр. вимкнули ПК)
function Restore-Unfinished([string]$prev) {
  if (Test-Path "$prev\server") {
    # server — останнім: поки він у .old, відновлення ще не завершене і його можна повторити
    foreach ($item in $AppItems[($AppItems.Count - 1)..0]) {
      if (-not (Test-Path "$prev\$item")) { continue }
      if (Test-Path "$InstallDir\$item") { Remove-Item -Recurse -Force "$InstallDir\$item" }
      Move-Retry "$prev\$item" "$InstallDir\$item"
    }
  }
  if (Test-Path $prev) { Remove-Item -Recurse -Force $prev }
}
function Wait-Server {
  for ($i = 0; $i -lt 15; $i++) { Start-Sleep 2; try { $null = Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 "http://localhost:$Port/"; return $true } catch {} }
  return $false
}

function Install-Server {
  Write-Host "== 1. Node.js і NSSM" -ForegroundColor Cyan
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
    if ($LASTEXITCODE -eq 0) { Set-Mark "NodeInstalledByInfoKlas" }
    Refresh-Path
  }
  $nodeVer = [version]((node -v).TrimStart('v'))
  if ($nodeVer -lt [version]"22.5.0") { throw "Потрібен Node.js 22.5+ (зараз $nodeVer). Оновіть його на ПК-сервері: winget upgrade OpenJS.NodeJS.LTS. Сервер не змінено." }
  if (-not (Get-Command nssm -ErrorAction SilentlyContinue)) {
    winget install --id NSSM.NSSM -e --accept-source-agreements --accept-package-agreements
    if ($LASTEXITCODE -eq 0) { Set-Mark "NssmInstalledByInfoKlas" }
    Refresh-Path
  }

  # Нову версію повністю готуємо поруч (разом із залежностями), поки старий сервер працює.
  # Якщо щось не вдалося — далі не йдемо, і старий сервер навіть не зупиняється.
  Set-Mark "InstallDir" $InstallDir
  Write-Host "== 2. Підготовка нової версії" -ForegroundColor Cyan
  $stage = Join-Path $InstallDir ".new"; $prev = Join-Path $InstallDir ".old"
  New-Item -ItemType Directory -Force -Path $InstallDir, "$InstallDir\data", "$InstallDir\logs" | Out-Null
  Restore-Unfinished $prev
  if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
  New-Item -ItemType Directory -Force -Path $stage, "$stage\kiosk" | Out-Null
  foreach ($item in "server", "public", "package.json", "package-lock.json") { Copy-Item -Recurse -Force (Join-Path $Src $item) $stage }
  # installed.json (яку версію з GitHub встановлено) запише Update-FromGitHub; встановлення з теки — версія невідома
  if (Test-Path (Join-Path $Src "installed.json")) { Copy-Item -Force (Join-Path $Src "installed.json") $stage }   # InfoKlas-Setup.exe знає свою версію
  Copy-Item -Recurse -Force (Join-Path $Src "kiosk\windows") "$stage\kiosk"   # скрипт підготовки учнівських ПК (роздає сервер)
  Push-Location $stage
  try { npm ci --omit=dev; $npmCode = $LASTEXITCODE } finally { Pop-Location }
  if ($npmCode -ne 0 -or -not (Test-Path "$stage\node_modules\express")) {
    Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue
    throw "Не вдалося завантажити залежності (npm, код $npmCode). Перевірте інтернет і повторіть. Попередню версію не змінено."
  }

  Write-Host "== 3. Заміна версії в $InstallDir" -ForegroundColor Cyan
  if (Get-Service InfoKlas -ErrorAction SilentlyContinue) { nssm stop InfoKlas | Out-Null; Start-Sleep 2 }
  try {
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
    New-Item -ItemType Directory -Force -Path $prev | Out-Null
    foreach ($item in $AppItems) { if (Test-Path "$InstallDir\$item") { Move-Retry "$InstallDir\$item" "$prev\$item" } }
    foreach ($item in $AppItems) { if (Test-Path "$stage\$item") { Move-Retry "$stage\$item" "$InstallDir\$item" } }

    Ensure-TeacherPassword

    Write-Host "== 4. Служба Windows 'InfoKlas'" -ForegroundColor Cyan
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
    if (-not (Wait-Server)) { throw "нова версія не запустилася (журнал: $InstallDir\logs\server.log)" }
    Write-Host "   Сервер відповідає на http://localhost:$Port" -ForegroundColor Green
  } catch {
    $why = $_.Exception.Message
    if (-not (Test-Path "$prev\server")) { throw "Встановлення не завершено: $why" }   # перше встановлення — повертати нічого
    Write-Host "   $why" -ForegroundColor Red
    Write-Host "   Повертаю попередню версію..." -ForegroundColor Yellow
    nssm stop InfoKlas 2>$null | Out-Null; Start-Sleep 2
    Restore-Unfinished $prev
    Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue
    nssm start InfoKlas 2>$null | Out-Null
    $back = if (Wait-Server) { "Повернуто попередню версію, сервер працює." } else { "Попередню версію повернуто, але сервер не відповідає." }
    throw "Оновлення не вдалося: $why. $back"
  }
  # спершу перейменовуємо: недовидалена .old не повинна здатися незавершеним оновленням
  $trash = Join-Path $InstallDir ".trash"
  Remove-Item -Recurse -Force $trash -ErrorAction SilentlyContinue
  Move-Retry $prev $trash
  Remove-Item -Recurse -Force $trash, $stage -ErrorAction SilentlyContinue

  Write-Host "== 5. Брандмауер (лише приватні адреси шкільної мережі)" -ForegroundColor Cyan
  Get-NetFirewallRule -DisplayName "InfoKlas" -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  # Profile Any: шкільна мережа часто має тип «Загальнодоступна» — тоді правило лише для Private/Domain не діє.
  # RemoteAddress — усі приватні діапазони (класи, Wi-Fi для телефонів можуть бути в різних підмережах); з інтернету порт закритий.
  New-NetFirewallRule -DisplayName "InfoKlas" -Direction Inbound -Protocol TCP -LocalPort $Port -Action Allow -Profile Any -RemoteAddress 10.0.0.0/8,172.16.0.0/12,192.168.0.0/16 | Out-Null

  $ips = Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike "127.*" -and $_.IPAddress -notlike "169.254.*" } | Select-Object -ExpandProperty IPAddress
  $ver = Get-Ver
  Write-Host ""
  Write-Host "Готово! Сервер ІнфоКлас $ver працює як служба Windows і запускається сам." -ForegroundColor Green
  Write-Host "  Вчитель на цьому ПК:   http://localhost:$Port"
  foreach ($ip in $ips) { Write-Host "  Учні / кіоски в класі: http://${ip}:$Port" }
  Write-Host "  Дані: $InstallDir\data   Резервні копії: $InstallDir\data\backup   Журнал: $InstallDir\logs\server.log"
  Write-Host "Порада: у налаштуваннях роутера закріпіть за цим ПК постійну IP-адресу."
  $global:InfoKlasUpdateOk = $true   # для кнопки «Оновити» (див. startServerUpdate у server\index.js)
}

# ---------- Оновлення з GitHub ----------
function Update-FromGitHub {
  Write-Host "== Завантаження останньої версії з GitHub" -ForegroundColor Cyan
  $tmp = Join-Path $env:TEMP "infoklas-update"
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Force -Path $tmp | Out-Null
  $zip = Join-Path $tmp "infoklas.zip"
  # точна версія (коміт), щоб сервер знав, що встановлено, і показував «Доступна нова версія»
  $sha = ""; $date = ""
  try { $c = Invoke-RestMethod -UseBasicParsing -Headers @{ "User-Agent" = "InfoKlas" } "https://api.github.com/repos/svictorr-create/Infoklas/commits/main"; $sha = $c.sha; $date = $c.commit.committer.date } catch {}
  $url = if ($sha) { "https://codeload.github.com/svictorr-create/Infoklas/zip/$sha" } else { $RepoZip }
  try { Invoke-WebRequest -UseBasicParsing $url -OutFile $zip }
  catch {
    $global:InfoKlasUpdateError = "Не вдалося завантажити нову версію: $($_.Exception.Message). Працює попередня версія."
    Write-Host $global:InfoKlasUpdateError -ForegroundColor Red; return
  }
  Expand-Archive -Force $zip $tmp
  $new = Get-ChildItem $tmp -Directory | Select-Object -First 1
  Get-ChildItem -Recurse -LiteralPath $new.FullName | Unblock-File
  $script = Join-Path $new.FullName "deploy\windows\install-server.ps1"
  # Встановлюємо новою версією скрипта (вона може містити нові кроки)
  & $script -Source $new.FullName -Port $Port -InstallDir $InstallDir
  $ok = $false
  for ($i = 0; $i -lt 10 -and -not $ok; $i++) { try { $null = Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 "http://localhost:$Port/"; $ok = $true } catch { Start-Sleep 3 } }
  if ($sha -and $ok) {
    [IO.File]::WriteAllText((Join-Path $InstallDir "installed.json"), (@{ sha = $sha; date = $date } | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))
  }
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}

# ---------- Видалення ----------
# Повністю прибирає ІнфоКлас з цього ПК: службу, правило брандмауера, файли програми ($InstallDir),
# тимчасові файли, записи в реєстрі; за бажанням — Node.js і NSSM (якщо їх встановлював ІнфоКлас).
# Тека, з якої запущено інсталятор (розпакований ZIP), НЕ видаляється — з неї можна встановити знову.
# Дані: архів у «Документи» / залишити теку data / видалити без збереження — на вибір.
#   $mode: archive | keep | purge
function Uninstall-Server([string]$mode, [bool]$ask) {
  $hasSomething = (Installed) -or (Get-Service InfoKlas -ErrorAction SilentlyContinue) -or (Test-Path $InstallDir) -or (Test-Path $MarkKey)
  if (-not $hasSomething) { Write-Host "ІнфоКлас на цьому ПК не встановлено." -ForegroundColor Yellow; return }
  $data = Join-Path $InstallDir "data"
  $hasData = Test-Path (Join-Path $data "school.db")
  $removeTools = $false
  if ($ask) {
    Write-Host ""
    Write-Host "  ═══ Повне видалення ІнфоКлас з цього ПК ═══" -ForegroundColor Yellow
    Write-Host "  Буде видалено: службу InfoKlas, правило брандмауера, програму в $InstallDir, тимчасові файли."
    Write-Host "  Тека інсталятора ($Src) залишиться — з неї можна встановити знову."
    Write-Host "  Учні та вчитель не зможуть підключитися, доки сервер не встановлять знову."
    Write-Host ""
    if ($hasData) {
      Write-Host "  Зберегти дані (класи, учні, журнал, оцінки, уроки, роботи учнів, пароль вчителя)?" -ForegroundColor Cyan
      Write-Host "  1 — Так, архівом у «Документи» (рекомендовано; відновлення — пункт 7 на будь-якому ПК)"
      Write-Host "  2 — Так, залишити теку $data (повторне встановлення сюди підхопить усе саме)"
      Write-Host "  3 — Ні, видалити все без збереження"
      Write-Host "  0 — Скасувати"
      switch (Read-Host "  Ваш вибір") {
        "1" { $mode = "archive" }
        "2" { $mode = "keep" }
        "3" {
          $mode = "purge"
          Write-Host "  УВАГА: усі класи, учні, оцінки, журнал і роботи учнів буде втрачено НАЗАВЖДИ." -ForegroundColor Red
          if ((Read-Host "  Щоб підтвердити, введіть слово ВИДАЛИТИ") -cne "ВИДАЛИТИ") { Write-Host "  Скасовано." -ForegroundColor Yellow; return }
        }
        default { Write-Host "  Скасовано." -ForegroundColor Yellow; return }
      }
    } else {
      if ((Read-Host "  Даних на цьому ПК немає. Видалити ІнфоКлас? (так/ні)") -notin @("так", "Так", "ТАК", "т", "y", "yes")) { Write-Host "  Скасовано." -ForegroundColor Yellow; return }
      $mode = "purge"
    }
    $ourNode = Get-Mark "NodeInstalledByInfoKlas"; $ourNssm = Get-Mark "NssmInstalledByInfoKlas"
    if ($ourNode -or $ourNssm) {
      $what = (@($(if ($ourNode) { "Node.js" }), $(if ($ourNssm) { "NSSM" })) | Where-Object { $_ }) -join " і "
      $removeTools = (Read-Host "  Видалити також $what (встановлено разом з ІнфоКлас)? (так/ні)") -in @("так", "Так", "ТАК", "т", "y", "yes")
    }
  }
  Set-Location $env:TEMP   # щоб поточна тека не заважала видаленню

  # 0. Дані — архів до будь-яких змін
  if ($hasData -and $mode -eq "archive") {
    Write-Host "== 0. Архів даних" -ForegroundColor Cyan
    Stop-InfoKlas | Out-Null   # база має бути закрита; назад службу не запускаємо — її зараз буде видалено
    $zip = Join-Path (Docs-Dir) ("InfoKlas-arhiv-" + (Get-Date -Format "yyyyMMdd-HHmm") + ".zip")
    try { $n = Zip-Folder $data $zip @("backup"); Write-Host "   $zip  ($n файлів)" -ForegroundColor Green }
    catch { $zip = $null; Write-Host "   $($_.Exception.Message)" -ForegroundColor Red }
    if (-not $zip -or -not (Test-Path $zip)) {
      Write-Host "   Архів не створено — дані залишаю в $data, щоб нічого не втратити." -ForegroundColor Yellow
      $mode = "keep"
    }
  }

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

  Write-Host "== 3. Файли програми" -ForegroundColor Cyan
  # тека інсталятора не видаляється, навіть якщо її розпакували всередину $InstallDir
  $protect = @($Src, $PSScriptRoot) | Where-Object { $_ } | ForEach-Object { (Resolve-Path $_ -ErrorAction SilentlyContinue).Path } | Where-Object { $_ }
  $isProtected = { param($p) foreach ($x in $protect) { if ($x -eq $p -or $x.StartsWith($p.TrimEnd('\') + '\')) { return $true } }; return $false }
  if (Test-Path $InstallDir) {
    $items = Get-ChildItem -Force -LiteralPath $InstallDir | Where-Object { $mode -eq "purge" -or $mode -eq "archive" -or $_.Name -ne "data" }
    foreach ($it in $items) {
      if (& $isProtected $it.FullName) { Write-Host "   залишено (тека інсталятора): $($it.FullName)" -ForegroundColor Yellow; continue }
      Remove-Item -Recurse -Force -LiteralPath $it.FullName -ErrorAction SilentlyContinue
    }
    if (-not (Get-ChildItem -Force -LiteralPath $InstallDir -ErrorAction SilentlyContinue) -and -not (& $isProtected (Resolve-Path $InstallDir).Path)) { Remove-Item -Force -LiteralPath $InstallDir -ErrorAction SilentlyContinue }
    $left = @(Get-ChildItem -Force -Recurse -LiteralPath $InstallDir -ErrorAction SilentlyContinue | Where-Object { -not ($mode -eq "keep" -and $_.FullName -like "$data*") -and -not (& $isProtected $_.FullName) })
    if ($left.Count) { Write-Host "   Деякі файли зайняті й не видалились — перезавантажте ПК і видаліть теку $InstallDir вручну." -ForegroundColor Yellow }
    elseif ($mode -eq "keep") { Write-Host "   програму видалено; дані залишились у $data" }
    else { Write-Host "   $InstallDir видалено" }
  } else { Write-Host "   теки $InstallDir немає" }

  Write-Host "== 4. Тимчасові файли й записи в реєстрі" -ForegroundColor Cyan
  Get-ChildItem -Force -LiteralPath $env:TEMP -Filter "infoklas*" -ErrorAction SilentlyContinue | Where-Object { -not (& $isProtected $_.FullName) } | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
  Write-Host "   очищено"

  if ($removeTools) {
    Write-Host "== 5. Node.js і NSSM" -ForegroundColor Cyan
    if ($ourNssm) { winget uninstall --id NSSM.NSSM -e --silent --accept-source-agreements 2>$null | Out-Null; Write-Host "   NSSM видалено" }
    if ($ourNode) { winget uninstall --id OpenJS.NodeJS.LTS -e --silent --accept-source-agreements 2>$null | Out-Null; Write-Host "   Node.js видалено" }
  }
  if (Test-Path $MarkKey) { Remove-Item -Recurse -Force $MarkKey -ErrorAction SilentlyContinue }

  Write-Host ""
  Write-Host "ІнфоКлас видалено з цього ПК." -ForegroundColor Green
  if ($mode -eq "archive" -and $zip) { Write-Host "  Дані збережено: $zip" -ForegroundColor Green; Write-Host "  Відновити: install-server.bat → «7 — Відновити дані з архіву» (на цьому чи іншому ПК)." }
  if ($mode -eq "keep") { Write-Host "  Дані залишились у $data — повторне встановлення в $InstallDir підхопить усе саме." }
  if ($mode -eq "purge") { Write-Host "  Дані видалено." }
  if (-not $removeTools) { Write-Host "  Node.js і NSSM залишились (їх можуть використовувати інші програми). Видалити: «Параметри» → «Програми»." }
  Write-Host "  Тека інсталятора: $Src — її можна видалити вручну, якщо ІнфоКлас більше не потрібен."
}

# ---------- Архів даних і відновлення (перенесення сервера на інший ПК) ----------
# Архів — звичайний ZIP із вмістом теки data: база school.db, файли уроків і робіт учнів (uploads),
# пароль вчителя. Резервні копії (data\backup) в архів не входять. ZIP пишеться засобами .NET —
# працює з великими відео й українськими назвами файлів.
function Zip-Folder([string]$dir, [string]$zipPath, [string[]]$skip) {
  Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
  if (Test-Path $zipPath) { Remove-Item -Force $zipPath }
  $root = (Resolve-Path $dir).Path.TrimEnd('\')
  $zip = [System.IO.Compression.ZipFile]::Open($zipPath, [System.IO.Compression.ZipArchiveMode]::Create)
  try {
    $files = Get-ChildItem -LiteralPath $root -Recurse -File -Force | Where-Object {
      $rel = $_.FullName.Substring($root.Length + 1)
      -not ($skip | Where-Object { $rel -eq $_ -or $rel.StartsWith($_ + '\') })
    }
    $n = 0
    foreach ($f in $files) {
      $rel = $f.FullName.Substring($root.Length + 1).Replace('\', '/')
      $null = [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $f.FullName, $rel, [System.IO.Compression.CompressionLevel]::Optimal)
      $n++
    }
    return $n
  } finally { $zip.Dispose() }
}
function Stop-InfoKlas { if (Get-Service InfoKlas -ErrorAction SilentlyContinue) { if (Get-Command nssm -ErrorAction SilentlyContinue) { nssm stop InfoKlas 2>$null | Out-Null } else { Stop-Service InfoKlas -Force -ErrorAction SilentlyContinue }; Start-Sleep 2; return $true }; return $false }
function Start-InfoKlas { if (Get-Service InfoKlas -ErrorAction SilentlyContinue) { if (Get-Command nssm -ErrorAction SilentlyContinue) { nssm start InfoKlas 2>$null | Out-Null } else { Start-Service InfoKlas -ErrorAction SilentlyContinue } } }
function Docs-Dir { $d = [Environment]::GetFolderPath("MyDocuments"); if (-not $d -or -not (Test-Path $d)) { $d = $env:PUBLIC }; return $d }

function Backup-Data([string]$target = "") {
  $data = Join-Path $InstallDir "data"
  if (-not (Test-Path (Join-Path $data "school.db"))) { Write-Host "Даних ІнфоКлас на цьому ПК немає ($data\school.db)." -ForegroundColor Yellow; return $null }
  if (-not $target) { $target = Join-Path (Docs-Dir) ("InfoKlas-arhiv-" + (Get-Date -Format "yyyyMMdd-HHmm") + ".zip") }
  Write-Host "== Архів даних" -ForegroundColor Cyan
  # службу зупиняємо на час архівування, щоб база була цілісною (учні на ~хвилину втратять зв'язок)
  $wasRunning = Stop-InfoKlas
  try { $n = Zip-Folder $data $target @("backup") }
  finally { if ($wasRunning) { Start-InfoKlas } }
  $size = [math]::Round((Get-Item $target).Length / 1MB, 1)
  Write-Host "   Готово: $target  ($n файлів, $size МБ)" -ForegroundColor Green
  Write-Host "   Скопіюйте цей файл на флешку. На новому ПК: install-server.bat → «7 — Відновити дані з архіву»."
  return $target
}

# Пошук архівів: Документи, Робочий стіл, Завантаження, корені флешок і дисків
function Find-Archives {
  $dirs = @((Docs-Dir), [Environment]::GetFolderPath("Desktop"), (Join-Path $env:USERPROFILE "Downloads"), $env:PUBLIC, (Join-Path $env:PUBLIC "Documents"))
  try { $dirs += (Get-PSDrive -PSProvider FileSystem | Where-Object { $_.Root -and $_.Root -ne "$env:SystemDrive\" } | ForEach-Object { $_.Root }) } catch {}
  $dirs += "$env:SystemDrive\"
  $found = @()
  foreach ($d in ($dirs | Where-Object { $_ } | Select-Object -Unique)) {
    if (Test-Path $d) { $found += Get-ChildItem -LiteralPath $d -Filter "InfoKlas-arhiv-*.zip" -File -ErrorAction SilentlyContinue }
  }
  return @($found | Sort-Object LastWriteTime -Descending | Select-Object -First 9)
}
function Pick-Archive {
  $list = Find-Archives
  Write-Host ""
  Write-Host "  Звідки відновити дані?" -ForegroundColor Yellow
  for ($i = 0; $i -lt $list.Count; $i++) {
    Write-Host ("  {0} — {1}  ({2:dd.MM.yyyy HH:mm}, {3} МБ)" -f ($i + 1), $list[$i].FullName, $list[$i].LastWriteTime, [math]::Round($list[$i].Length / 1MB, 1))
  }
  if (-not $list.Count) { Write-Host "  (архівів InfoKlas-arhiv-*.zip у Документах, на Робочому столі, у Завантаженнях і на флешках не знайдено)" }
  Write-Host "  В — вибрати файл у вікні (ZIP-архів або файл бази school.db)"
  Write-Host "  або вставте повний шлях до файлу; 0 — скасувати"
  $a = (Read-Host "  Ваш вибір").Trim().Trim('"')
  if (-not $a -or $a -eq "0") { return $null }
  if ($a -match '^\d$' -and [int]$a -ge 1 -and [int]$a -le $list.Count) { return $list[[int]$a - 1].FullName }
  if ($a -in @("В", "в", "B", "b")) {
    try {
      Add-Type -AssemblyName System.Windows.Forms
      $dlg = New-Object System.Windows.Forms.OpenFileDialog
      $dlg.Title = "Архів даних ІнфоКлас"
      $dlg.Filter = "Архів ІнфоКлас (*.zip;school.db)|*.zip;school.db|Усі файли (*.*)|*.*"
      $dlg.InitialDirectory = Docs-Dir
      if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { return $dlg.FileName }
    } catch { Write-Host "  Вікно вибору файлу недоступне — вставте шлях вручну." -ForegroundColor Yellow }
    return $null
  }
  return $a
}

function Restore-Data([string]$src, [bool]$ask) {
  if (-not $src) { $src = Pick-Archive }
  if (-not $src) { Write-Host "  Скасовано." -ForegroundColor Yellow; return }
  if (-not (Test-Path -LiteralPath $src)) { Write-Host "Файл не знайдено: $src" -ForegroundColor Red; return }
  $tmp = Join-Path $env:TEMP ("infoklas-restore-" + (Get-Random))
  New-Item -ItemType Directory -Force -Path $tmp | Out-Null
  try {
    # 1. Розпакувати й перевірити
    Write-Host "== 1. Перевірка архіву" -ForegroundColor Cyan
    $item = Get-Item -LiteralPath $src
    if ($item.PSIsContainer) { $srcDir = $item.FullName }
    elseif ($item.Name -ieq "school.db") { Copy-Item -LiteralPath $item.FullName (Join-Path $tmp "school.db"); $srcDir = $tmp }
    else {
      Add-Type -AssemblyName System.IO.Compression.FileSystem
      try { [System.IO.Compression.ZipFile]::ExtractToDirectory($item.FullName, $tmp) }
      catch { Write-Host "   Це не ZIP-архів або він пошкоджений: $($_.Exception.Message)" -ForegroundColor Red; return }
      $srcDir = $tmp
    }
    # school.db може лежати в корені архіву або у вкладеній теці (наприклад data\)
    $db = Get-ChildItem -LiteralPath $srcDir -Recurse -Filter "school.db" -File -ErrorAction SilentlyContinue | Sort-Object { $_.FullName.Length } | Select-Object -First 1
    if (-not $db) { Write-Host "   В архіві немає бази даних school.db — це не архів ІнфоКлас." -ForegroundColor Red; return }
    $dataSrc = $db.DirectoryName
    $fs = [System.IO.File]::OpenRead($db.FullName); $hb = New-Object byte[] 15; $null = $fs.Read($hb, 0, 15); $fs.Close()
    $hdr = [System.Text.Encoding]::ASCII.GetString($hb)
    if ($hdr -ne "SQLite format 3") { Write-Host "   school.db пошкоджено (це не база SQLite)." -ForegroundColor Red; return }
    $up = Join-Path $dataSrc "uploads"
    $nUp = if (Test-Path $up) { @(Get-ChildItem -LiteralPath $up -Recurse -File).Count } else { 0 }
    Write-Host ("   База: {0} МБ, від {1:dd.MM.yyyy HH:mm}; файлів уроків і робіт: {2}" -f [math]::Round($db.Length / 1MB, 1), $db.LastWriteTime, $nUp)

    $data = Join-Path $InstallDir "data"
    $hasData = Test-Path (Join-Path $data "school.db")
    if ($ask) {
      Write-Host ""
      if ($hasData) { Write-Host "  УВАГА: поточні дані цього сервера буде ЗАМІНЕНО даними з архіву." -ForegroundColor Yellow; Write-Host "  (перед заміною вони зберігаються в $data\backup)" }
      if ((Read-Host "  Відновити? (так/ні)") -notin @("так", "Так", "ТАК", "т", "y", "yes")) { Write-Host "  Скасовано." -ForegroundColor Yellow; return }
    }

    # 2. Зберегти поточні дані
    $wasRunning = Stop-InfoKlas
    New-Item -ItemType Directory -Force -Path $data | Out-Null
    if ($hasData) {
      Write-Host "== 2. Збереження поточних даних" -ForegroundColor Cyan
      $bk = Join-Path $data "backup"
      New-Item -ItemType Directory -Force -Path $bk | Out-Null
      $prev = Join-Path $bk ("pered-vidnovlennyam-" + (Get-Date -Format "yyyyMMdd-HHmmss") + ".zip")
      $null = Zip-Folder $data $prev @("backup")
      Write-Host "   $prev"
    }

    # 3. Замінити дані (тека backup залишається)
    Write-Host "== 3. Відновлення даних" -ForegroundColor Cyan
    # Лише файл бази (напр. щоденна копія з backup\auto): файли уроків і робіт та пароль лишаємо на місці
    $dbOnly = -not $item.PSIsContainer -and $item.Name -ieq "school.db"
    Get-ChildItem -LiteralPath $data -Force | Where-Object { if ($dbOnly) { $_.Name -like "school.db*" } else { $_.Name -ne "backup" } } | Remove-Item -Recurse -Force
    Get-ChildItem -LiteralPath $dataSrc -Force | Where-Object { $_.Name -ne "backup" } | ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination $data -Recurse -Force }
    if (-not (Test-Path (Join-Path $data "school.db"))) { throw "school.db не скопійовано" }
    Write-Host "   Дані скопійовано в $data" -ForegroundColor Green

    # 4. Запуск
    if (Installed) {
      if ($wasRunning -or (Get-Service InfoKlas -ErrorAction SilentlyContinue)) { Start-InfoKlas; Start-Sleep 3 }
      try { $null = Invoke-WebRequest -UseBasicParsing -TimeoutSec 10 "http://localhost:$Port/"; Write-Host "   Сервер працює з відновленими даними: http://localhost:$Port" -ForegroundColor Green }
      catch { Write-Host "   Сервер не відповідає. Журнал: $InstallDir\logs\server.log" -ForegroundColor Yellow }
      $null = Show-TeacherPassword
    } else {
      Write-Host ""
      Write-Host "  Сервер на цьому ПК ще не встановлено. Дані вже на місці — встановлення їх підхопить." -ForegroundColor Yellow
      if ((Read-Host "  Встановити сервер зараз? (так/ні)") -in @("так", "Так", "ТАК", "т", "y", "yes")) { if ($HasSrc) { Install-Server } else { Update-FromGitHub } }
    }
    Write-Host ""
    Write-Host "Готово! Класи, учні, журнал, уроки й роботи перенесено. Пароль вчителя — той самий, що був на старому сервері." -ForegroundColor Green
    Write-Host "  Кіоски на учнівських ПК підключаються за адресою сервера. Найпростіше — дати цьому ПК ту саму IP-адресу,"
    Write-Host "  що була в старого сервера (у налаштуваннях роутера). Інакше — нова адреса в кіосках і додатку вчителя."
  } finally { Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue }
}

# ---------- Запуск ----------
if ($Backup) { $null = Backup-Data; exit 0 }
if ($Restore) { Restore-Data $Restore $false; exit 0 }
if ($Uninstall) { Uninstall-Server $(if ($PurgeData) { "archive" } else { "keep" }) $false; exit 0 }
if (-not $Menu) { if ($HasSrc) { Install-Server } else { Update-FromGitHub }; exit 0 }

# ---------- Версії: що встановлено і що найновіше на GitHub ----------
function Newer([string]$a, [string]$b) { try { return ([version]$a -gt [version]$b) } catch { return $false } }   # чи $a новіша за $b
function Get-Latest {
  $h = @{ "User-Agent" = "InfoKlas" }; $o = @{ Server = ""; ServerDate = ""; Kiosk = ""; KioskDate = ""; At = (Get-Date) }
  try {
    $rel = Invoke-RestMethod -UseBasicParsing -TimeoutSec 8 -Headers $h "https://api.github.com/repos/svictorr-create/Infoklas/releases?per_page=100"
    foreach ($x in $rel) {
      if ($x.draft -or "$($x.tag_name)" -notmatch '^(server|kiosk)-v(\d+\.\d+\.\d+)$') { continue }
      $k = if ($Matches[1] -eq "server") { "Server" } else { "Kiosk" }; $v = $Matches[2]
      if (-not $o[$k] -or (Newer $v $o[$k])) { $o[$k] = $v; $o[$k + "Date"] = try { ([datetime]$x.published_at).ToString("dd.MM.yyyy") } catch { "" } }
    }
  } catch {}
  # GitHub обмежує кількість запитів до API — тоді беремо номер версії прямо з файлів проєкту
  foreach ($p in @("Server", "package.json"), @("Kiosk", "kiosk/package.json")) {
    if (-not $o[$p[0]]) { try { $o[$p[0]] = "$((Invoke-RestMethod -UseBasicParsing -TimeoutSec 8 -Headers $h "https://raw.githubusercontent.com/svictorr-create/Infoklas/main/$($p[1])").version)" } catch {} }
  }
  return $o
}
# Версія інсталятора кіоску, який сервер роздає на ПК учнів
function Get-KioskVer {
  try { $v = "$((Get-Item (Join-Path $InstallDir "data\kiosk\kiosk-setup.exe") -ErrorAction Stop).VersionInfo.ProductVersion)".Trim(); if ($v -match '^\d+\.\d+\.\d+') { return $Matches[0] } } catch {}
  return ""
}
function Write-VerLine([string]$name, [string]$have, [string]$last, [string]$date, [string]$none) {
  Write-Host ("  {0,-18}{1,-22}" -f $name, $(if ($have) { $have } else { $none })) -NoNewline
  if (-not $last) { Write-Host "не вдалося перевірити" -ForegroundColor Yellow; return }
  Write-Host ("{0,-24}" -f ($last + $(if ($date) { " від $date" }))) -NoNewline
  if (-not $have -or $have -eq "?") { Write-Host "" }
  elseif (Newer $last $have) { Write-Host "є новіша" -ForegroundColor Yellow }
  else { Write-Host "найновіша" -ForegroundColor Green }
}
$Latest = $null
$SrcVer = if ($HasSrc) { try { "$((Get-Content (Join-Path $Src "package.json") -Raw | ConvertFrom-Json).version)" } catch { "" } } else { "" }

while ($true) {
  $ver = $null
  if (Installed) { $ver = Get-Ver; if (-not $ver) { $ver = "?" } }
  Write-Host ""
  Write-Host "  ═══ ІнфоКлас — сервер ═══" -ForegroundColor Cyan
  Write-Host ("  " + $(if ($ver) { "Встановлено у $InstallDir (порт $Port)" } else { "Сервер на цьому ПК ще не встановлено" }))
  if (-not $Latest -or -not $Latest.Server -or ((Get-Date) - $Latest.At).TotalMinutes -gt 10) {
    Write-Host "  Перевіряю найновіші версії на GitHub..." -ForegroundColor DarkGray
    $Latest = Get-Latest
  }
  Write-Host ""
  Write-Host ("  {0,-18}{1,-22}{2}" -f "", "На цьому ПК", "Найновіша версія") -ForegroundColor DarkGray
  Write-VerLine "Сервер" $ver $Latest.Server $Latest.ServerDate "не встановлено"
  Write-VerLine "Кіоск для учнів" (Get-KioskVer) $Latest.Kiosk $Latest.KioskDate "ще не завантажено"
  if (-not $Latest.Server) { Write-Host "  Немає зв'язку з GitHub: перевірте інтернет." -ForegroundColor Yellow }
  if ($SrcVer -and (Newer $Latest.Server $SrcVer)) { Write-Host "  Увага: у цьому інсталяторі старіша версія ($SrcVer). Щоб отримати $($Latest.Server), виберіть 2." -ForegroundColor Yellow }
  Write-Host ""
  $sv = if ($SrcVer) { " версію $SrcVer" } else { "" }
  $lv = if ($Latest.Server) { "версії $($Latest.Server)" } else { "останньої версії" }
  if ($HasSrc) { Write-Host "  1 — $(if ($ver) { "Перевстановити$sv з цієї теки" } else { "Встановити$sv з цієї теки" }) (дані зберігаються)" }
  Write-Host "  2 — $(if ($ver) { "Оновити до $lv з GitHub" } else { "Встановити найновішу версію $($Latest.Server) з GitHub" -replace '  ', ' ' }) (дані зберігаються)"
  if ($ver) {
    Write-Host "  3 — Показати пароль вчителя"
    Write-Host "  4 — Змінити пароль вчителя"
  }
  if ($ver -or (Test-Path $InstallDir) -or (Get-Service InfoKlas -ErrorAction SilentlyContinue)) { Write-Host "  5 — Видалити ІнфоКлас повністю (із запитанням про дані)" }
  if (Test-Path (Join-Path $InstallDir "data\school.db")) { Write-Host "  6 — Зберегти архів даних (резервна копія / перенесення на інший ПК)" }
  Write-Host "  7 — Відновити дані з архіву (перенесення сервера з іншого ПК)"
  Write-Host "  0 — Вихід"
  $c = Read-Host "  Ваш вибір"
  try {
    switch ($c) {
      "1" { if ($HasSrc) { Install-Server } }
      "2" { Update-FromGitHub }
      "3" { if ($ver) { $null = Show-TeacherPassword } }
      "4" { if ($ver) { Set-TeacherPassword (Ask-NewPassword); $null = Show-TeacherPassword } }
      "5" { Uninstall-Server "keep" $true }
      "6" { $null = Backup-Data }
      "7" { Restore-Data "" $true }
      "0" { exit 0 }
      default { }
    }
  } catch { Write-Host "ПОМИЛКА: $($_.Exception.Message)" -ForegroundColor Red }
}
