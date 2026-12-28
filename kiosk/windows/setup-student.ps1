<#
  ІнфоКлас — підготовка учнівського ПК з Windows 10/11.
  Запуск: правою кнопкою на PowerShell → «Запустити від імені адміністратора», потім:

    Set-ExecutionPolicy -Scope Process Bypass -Force
    .\setup-student.ps1 -Installer ".\InfoKlas Kiosk Setup 1.5.0.exe"

  Скрипт запитає, ДЛЯ КОГО встановити кіоск:
    1 — окремий обліковий запис учня (рекомендовано). Назву обираєте ви (типово "uchen");
        запис створюється без прав адміністратора. Інших облікових записів кіоск не торкається.
    2 — усі користувачі цього ПК, крім адміністраторів (напр. коли учні входять під своїми
        записами чи шкільним доменом). Кіоск стартує в кожному такому записі, обмеження
        отримують усі наявні записи без прав адміністратора і всі НОВІ записи цього ПК.
  Кіоск стартує сам (заблокованим), розблоковується, коли вчитель натискає «Почати урок»,
  і знову блокується після «Завершити урок».

  Параметри (щоб не питати):
    -For student -Student "uchen7"   окремий запис учня з такою назвою
    -For all                         усі користувачі, крім адміністраторів
    -AutoLogin     Windows одразу входить у запис учня (лише для -For student)
    -NoAutoStart   не запускати кіоск автоматично — лише вручну через Veyon

  Що робить:
   1. тихо встановлює кіоск-клієнт;
   2. (-For student) створює/оновлює локальний обліковий запис учня — звичайний користувач, НЕ адміністратор;
   3. для учнів вимикає: Диспетчер задач, командний рядок, редактор реєстру, Панель керування,
      «Виконати…», блокування та зміну пароля (Ctrl+Alt+Del);
   4. ховає «Змінити користувача»;
   5. додає кіоск в автозапуск; з -AutoLogin — Windows одразу входить у запис учня.
#>
param(
  [string]$Installer = "",
  [string]$Student = "",
  [string]$For = "",               # student | all
  [switch]$AutoLogin,
  [switch]$NoAutoStart,
  [string]$StudentPassword = "",   # для автоматичного встановлення (щоб не вводити пароль на кожному ПК)
  [string]$ConfigJson = "",        # лише записати налаштування кіоску (сервер, ключ ПК) у профілі учнів і вийти
  [switch]$Quiet                   # не показувати підсумкові підказки (їх показує скрипт автоматичного встановлення)
)
$ErrorActionPreference = "Stop"

if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host "Запустіть PowerShell від імені адміністратора." -ForegroundColor Red; exit 1
}
$KioskExe = "$env:ProgramFiles\InfoKlas Kiosk\InfoKlas Kiosk.exe"
$ProgData = Join-Path $env:ProgramData "InfoKlas"
$Launcher = Join-Path $ProgData "kiosk-start.ps1"
# Адреса сервера й ключ ПК для служби оновлення. Служба працює від імені SYSTEM, тому не читає config.json
# з профілю учня (учень може його змінити), а лише цей файл: доступ — тільки адміністратори й SYSTEM.
$UpdConfig = Join-Path $ProgData "updater.json"
$HklmRun = "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run"
$adminsGroup = (Get-LocalGroup -SID "S-1-5-32-544").Name
$usersGroup = (Get-LocalGroup -SID "S-1-5-32-545").Name   # «Користувачі» / «Users» незалежно від мови Windows

# ---------- Допоміжні функції ----------
function Set-Reg($path, $name, $value, $type = "DWord") {
  if (-not (Test-Path $path)) { New-Item -Path $path -Force | Out-Null }
  New-ItemProperty -Path $path -Name $name -Value $value -PropertyType $type -Force | Out-Null
}
# Тека службових скриптів: змінювати можуть лише адміністратори і SYSTEM (навіть якщо її хтось створив раніше)
function Protect-ProgData {
  New-Item -ItemType Directory -Force -Path $ProgData | Out-Null
  icacls $ProgData /setowner "*S-1-5-32-544" /T /C /Q | Out-Null
  icacls $ProgData /reset /T /C /Q | Out-Null
  icacls $ProgData /inheritance:r /grant:r "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-32-545:(OI)(CI)RX" /Q | Out-Null
  if (Test-Path $UpdConfig) { icacls $UpdConfig /inheritance:r /grant:r "*S-1-5-18:F" "*S-1-5-32-544:F" /Q | Out-Null }
}
# SID усіх членів групи «Адміністратори» (через ADSI — працює і з доменними записами, і з «осиротілими» SID)
function Get-AdminSids {
  $set = @{}
  try {
    $grp = [ADSI]"WinNT://$env:COMPUTERNAME/$adminsGroup,group"
    foreach ($m in @($grp.Invoke("Members"))) {
      try { $b = $m.GetType().InvokeMember("objectSid", "GetProperty", $null, $m, $null); $set[(New-Object Security.Principal.SecurityIdentifier($b, 0)).Value] = $true } catch {}
    }
  } catch {}
  return $set
}
# Назва облікового запису учня: як у Windows — до 20 символів, без \ / [ ] : ; | = , + * ? < > @ " ` $
function Test-StudentName([string]$n) {
  if (-not $n -or $n.Trim() -ne $n) { return "назва не може бути порожньою чи починатися/закінчуватися пробілом" }
  if ($n.Length -gt 20) { return "назва — не довше 20 символів" }
  if ($n -notmatch '^[\p{L}\p{Nd}._ -]+$' -or $n.EndsWith(".")) { return "дозволено лише літери, цифри, пробіл, крапку, дефіс і підкреслення (без крапки в кінці)" }
  if ($n -eq $env:USERNAME) { return "це ваш поточний обліковий запис (адміністратора) — оберіть іншу назву" }
  $u = Get-LocalUser -Name $n -ErrorAction SilentlyContinue
  if ($u -and (Get-AdminSids).ContainsKey($u.SID.Value)) { return "'$n' — обліковий запис АДМІНІСТРАТОРА; кіоск у ньому заблокував би обслуговування ПК. Оберіть іншу назву" }
  return $null
}
# Профілі, для яких діє кіоск: @{ Sid; Name; Path } (Sid = "DEFAULT" — шаблон для нових записів)
function Get-Targets {
  $list = @()
  $pl = "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList"
  if ($For -eq "student") {
    $sid = (Get-LocalUser -Name $Student).SID.Value
    $list += @{ Sid = $sid; Name = $Student; Path = (Get-ItemProperty "$pl\$sid").ProfileImagePath }
  } else {
    $admins = Get-AdminSids
    foreach ($k in Get-ChildItem $pl) {
      $sid = $k.PSChildName
      if ($sid -notlike "S-1-5-21-*" -or $admins.ContainsKey($sid)) { continue }
      $p = (Get-ItemProperty $k.PSPath).ProfileImagePath
      if (-not $p -or -not (Test-Path (Join-Path $p "NTUSER.DAT"))) { continue }
      $name = try { (New-Object Security.Principal.SecurityIdentifier($sid)).Translate([Security.Principal.NTAccount]).Value } catch { Split-Path $p -Leaf }
      $list += @{ Sid = $sid; Name = $name; Path = $p }
    }
    $def = (Get-ItemProperty $pl).Default
    if (-not $def) { $def = Join-Path $env:SystemDrive "Users\Default" }
    $def = [Environment]::ExpandEnvironmentVariables($def)
    if (Test-Path (Join-Path $def "NTUSER.DAT")) { $list += @{ Sid = "DEFAULT"; Name = "(нові облікові записи)"; Path = $def } }
  }
  return $list
}
# Відкрити реєстр профілю (якщо користувач не увійшов — тимчасово підвантажити NTUSER.DAT)
function Open-Hive($t) {
  if ($t.Sid -ne "DEFAULT" -and (Test-Path "Registry::HKEY_USERS\$($t.Sid)")) { return @{ Root = "Registry::HKEY_USERS\$($t.Sid)"; Mount = $null } }
  $m = "InfoKlas_" + ($t.Sid -replace '[^\w]', '_')
  reg load "HKU\$m" (Join-Path $t.Path "NTUSER.DAT") 2>$null | Out-Null
  if ($LASTEXITCODE -ne 0) { return $null }
  return @{ Root = "Registry::HKEY_USERS\$m"; Mount = "HKU\$m" }
}
function Close-Hive($h) {
  if ($h -and $h.Mount) { [gc]::Collect(); Start-Sleep -Milliseconds 300; reg unload $h.Mount 2>$null | Out-Null }
}
function Set-Restrictions($root, [bool]$runPerUser) {
  $sys = "$root\Software\Microsoft\Windows\CurrentVersion\Policies\System"
  Set-Reg $sys "DisableTaskMgr" 1            # Диспетчер задач
  Set-Reg $sys "DisableLockWorkstation" 1    # «Заблокувати» в Ctrl+Alt+Del
  Set-Reg $sys "DisableChangePassword" 1     # «Змінити пароль»
  Set-Reg $sys "DisableRegistryTools" 1      # regedit
  $exp = "$root\Software\Microsoft\Windows\CurrentVersion\Policies\Explorer"
  Set-Reg $exp "NoRun" 1                     # Win+R
  Set-Reg $exp "NoControlPanel" 1            # Панель керування і Параметри
  Set-Reg "$root\Software\Policies\Microsoft\Windows\System" "DisableCMD" 1   # командний рядок
  # Автозапуск кіоску в цьому записі (заблокованим). У режимі «усі користувачі» — спільний запуск з HKLM
  $run = "$root\Software\Microsoft\Windows\CurrentVersion\Run"
  if ($runPerUser -and -not $NoAutoStart -and (Test-Path $KioskExe)) { Set-Reg $run "InfoKlasKiosk" "`"$KioskExe`" --from-login" "String" }
  elseif (Test-Path $run) { Remove-ItemProperty -Path $run -Name "InfoKlasKiosk" -ErrorAction SilentlyContinue }
}

# ---------- 0. Для кого ----------
$For = $For.ToLower()
if ($For -notin @("student", "all")) {
  if ($Quiet -or $ConfigJson) { $For = "student" }
  else {
    Write-Host ""
    Write-Host "  Для кого встановити кіоск на цьому ПК?" -ForegroundColor Cyan
    Write-Host "  1 — Окремий обліковий запис учня (рекомендовано; назву оберете далі, типово uchen)"
    Write-Host "  2 — Усі користувачі цього ПК, крім адміністраторів"
    while ($true) {
      $a = Read-Host "  Ваш вибір [Enter = 1]"
      if ($a -in @("", "1")) { $For = "student"; break }
      if ($a -eq "2") { $For = "all"; break }
    }
  }
}
if ($For -eq "student") {
  if (-not $Student) {
    if ($Quiet -or $ConfigJson) { $Student = "uchen" }
    else {
      while ($true) {
        $a = (Read-Host "  Назва облікового запису учня [Enter = uchen]").Trim()
        if (-not $a) { $a = "uchen" }
        $err = Test-StudentName $a
        if (-not $err) { $Student = $a; break }
        Write-Host "   $err" -ForegroundColor Yellow
      }
    }
  }
  $err = Test-StudentName $Student
  if ($err) { Write-Host "Обліковий запис '$Student': $err." -ForegroundColor Red; exit 1 }
}

# ---------- Лише налаштування кіоску (викликає скрипт автоматичного встановлення після реєстрації ПК) ----------
if ($ConfigJson) {
  foreach ($t in Get-Targets) {
    $dir = Join-Path $t.Path "AppData\Roaming\infoklas-kiosk"
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    [IO.File]::WriteAllText((Join-Path $dir "config.json"), $ConfigJson, (New-Object Text.UTF8Encoding $false))
    if ($t.Sid -ne "DEFAULT") { icacls $dir /grant "*$($t.Sid):(OI)(CI)F" /T /Q | Out-Null }
    Write-Host "   налаштування кіоску: $($t.Name)"
  }
  $c = $ConfigJson | ConvertFrom-Json
  New-Item -ItemType Directory -Force -Path $ProgData | Out-Null
  [IO.File]::WriteAllText($UpdConfig, (@{ server = $c.server; key = $c.key } | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))
  Protect-ProgData
  $global:LASTEXITCODE = 0; return
}

# ---------- 1. Встановлення кіоску ----------
Write-Host "== 1. Встановлення кіоску" -ForegroundColor Cyan
if ($Installer -and (Test-Path $Installer)) {
  Start-Process -FilePath (Resolve-Path $Installer) -ArgumentList "/S" -Wait
} else {
  Write-Host "   Інсталятор не вказано — пропускаю (можна встановити пізніше вручну)."
}
if (-not (Test-Path $KioskExe)) { Write-Host "   Увага: не знайдено $KioskExe" -ForegroundColor Yellow }

# ---------- 2. Обліковий запис учня ----------
if ($For -eq "student") {
  Write-Host "== 2. Обліковий запис учня: $Student" -ForegroundColor Cyan
  $exists = [bool](Get-LocalUser -Name $Student -ErrorAction SilentlyContinue)
  if ($StudentPassword) { $pw = ConvertTo-SecureString $StudentPassword -AsPlainText -Force }
  else {
    $plain = { param($s) [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)) }
    while ($true) {
      $pw = Read-Host "Пароль для '$Student' (знатиме лише вчитель)" -AsSecureString
      if (-not (& $plain $pw)) { Write-Host "   Пароль не може бути порожнім." -ForegroundColor Yellow; continue }
      $pw2 = Read-Host "Ще раз" -AsSecureString
      if ((& $plain $pw) -ceq (& $plain $pw2)) { break }
      Write-Host "   Паролі не збігаються — спробуйте ще раз." -ForegroundColor Yellow
    }
  }
  if (-not $exists) {
    New-LocalUser -Name $Student -Password $pw -FullName $Student -PasswordNeverExpires -UserMayNotChangePassword | Out-Null
    Write-Host "   створено обліковий запис '$Student'"
  } else {
    Set-LocalUser -Name $Student -Password $pw
    # раніше запис створювався з повним іменем «Учень» — на екрані входу показуємо справжню назву
    if ((Get-LocalUser -Name $Student).FullName -eq "Учень") { Set-LocalUser -Name $Student -FullName $Student }
    Write-Host "   обліковий запис '$Student' уже був — пароль оновлено"
  }
  Add-LocalGroupMember -Group $usersGroup -Member $Student -ErrorAction SilentlyContinue
  Write-Host "   $Student — звичайний користувач без прав адміністратора."

  # Створюємо профіль учня (одноразовий запуск процесу від його імені), щоб записати його налаштування
  $cred = New-Object System.Management.Automation.PSCredential("$env:COMPUTERNAME\$Student", $pw)
  $sid = (Get-LocalUser -Name $Student).SID.Value
  $pp = try { (Get-ItemProperty "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\$sid" -ErrorAction Stop).ProfileImagePath } catch { $null }
  if (-not $pp -or -not (Test-Path "$pp\NTUSER.DAT")) {
    Start-Process -FilePath "cmd.exe" -ArgumentList "/c exit" -Credential $cred -LoadUserProfile -WindowStyle Hidden -Wait
  }
} else {
  Write-Host "== 2. Усі користувачі ПК, крім адміністраторів" -ForegroundColor Cyan
  Write-Host "   Окремий обліковий запис учня не створюється."
  if ($AutoLogin) { Write-Host "   Автовхід доступний лише для окремого запису учня — пропускаю." -ForegroundColor Yellow; $AutoLogin = $false }
}

# ---------- 3. Обмеження й автозапуск ----------
Write-Host "== 3. Обмеження й автозапуск кіоску" -ForegroundColor Cyan
$targets = @(Get-Targets)
foreach ($t in $targets) {
  $h = Open-Hive $t
  if (-not $h) { Write-Host "   $($t.Name): профіль зайнятий — пропущено (повторіть, коли цей користувач вийде з системи)" -ForegroundColor Yellow; continue }
  try { Set-Restrictions $h.Root ($For -eq "student"); Write-Host "   $($t.Name)" }
  finally { Close-Hive $h }
}
Set-Reg "HKLM:\SOFTWARE\InfoKlas" "KioskFor" $For "String"
Set-Reg "HKLM:\SOFTWARE\InfoKlas" "KioskStudent" $(if ($For -eq "student") { $Student } else { "" }) "String"
Set-Reg "HKLM:\SOFTWARE\InfoKlas" "KioskAutoStart" $(if ($NoAutoStart) { 0 } else { 1 })

Protect-ProgData

# Запуск кіоску в сеансі користувача (автозапуск «усі користувачі» і перезапуск після оновлення)
$ps = @'
# ІнфоКлас: запуск кіоску в сеансі користувача — лише там, де він має працювати
$m = Get-ItemProperty "HKLM:\SOFTWARE\InfoKlas" -ErrorAction SilentlyContinue
if (-not $m -or $m.KioskAutoStart -eq 0) { exit }
if ($m.KioskFor -eq "student") { if ($env:USERNAME -ne $m.KioskStudent) { exit } }
elseif ((whoami /groups /fo csv | Out-String) -match "S-1-5-32-544") { exit }
Start-Process -FilePath "$env:ProgramFiles\InfoKlas Kiosk\InfoKlas Kiosk.exe" -ArgumentList "--from-login"
'@
[IO.File]::WriteAllText($Launcher, $ps, (New-Object Text.UTF8Encoding $true))
$launchCmd = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$Launcher`""
if ($For -eq "all" -and -not $NoAutoStart -and (Test-Path $KioskExe)) {
  Set-Reg $HklmRun "InfoKlasKiosk" "powershell.exe $launchCmd" "String"
  Write-Host "   автозапуск для всіх користувачів (крім адміністраторів) увімкнено"
} else {
  Remove-ItemProperty -Path $HklmRun -Name "InfoKlasKiosk" -ErrorAction SilentlyContinue
}

# ---------- Служба оновлення кіоску ----------
# Завдання Планувальника від імені SYSTEM: під час запуску ПК і кожні 5 хв питає сервер, чи є нова версія.
# Оновлює, коли кіоск не працює (або одразу — якщо вчитель натиснув «Оновити кіоск»), і знову запускає його.
Write-Host "== Служба оновлення кіоску" -ForegroundColor Cyan
$upd = @'
# ІнфоКлас: оновлення кіоску з сервера (запускає Планувальник від імені SYSTEM)
$ErrorActionPreference = "Stop"; $ProgressPreference = "SilentlyContinue"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Exe = "$env:ProgramFiles\InfoKlas Kiosk\InfoKlas Kiosk.exe"
$Log = "$env:ProgramData\InfoKlas\kiosk-update.log"
function Log($m) { try { Add-Content -Path $Log -Value ("{0:yyyy-MM-dd HH:mm} {1}" -f (Get-Date), $m) -Encoding UTF8 } catch {} }
function Ver { if ((Test-Path $Exe) -and ((Get-Item $Exe).VersionInfo.ProductVersion -match '(\d+\.\d+\.\d+)')) { return $Matches[1] }; return "0.0.0" }
# Адреса сервера і ключ ПК — лише з захищеного файлу (config.json у профілі учень може змінити)
$cfg = $null
try { $cfg = Get-Content -Raw "$env:ProgramData\InfoKlas\updater.json" | ConvertFrom-Json } catch {}
if (-not $cfg -or -not $cfg.server -or -not $cfg.key) { exit 0 }   # кіоск встановлено вручну — оновлюється вручну
$srv = $cfg.server.TrimEnd("/"); $key = $cfg.key; $v = Ver
function Report($body) { $body.key = $key; try { Invoke-RestMethod -UseBasicParsing -TimeoutSec 20 -Method Post -ContentType "application/json" -Uri "$srv/api/device/update-result" -Body ($body | ConvertTo-Json) | Out-Null } catch {} }
try { $r = Invoke-RestMethod -UseBasicParsing -TimeoutSec 20 "$srv/api/device/update?key=$([Uri]::EscapeDataString($key))&v=$v" } catch { exit 0 }
if (-not $r.newer) { exit 0 }
$running = @(Get-Process -Name "InfoKlas Kiosk" -ErrorAction SilentlyContinue)
if ($running.Count -and -not $r.now) { exit 0 }   # кіоск працює — чекаємо, поки вчитель натисне «Оновити» або ПК перезапустять
$tmp = Join-Path $env:ProgramData "InfoKlas\kiosk-setup.exe"
try {
  Log "оновлення $v -> $($r.version)"
  Invoke-WebRequest -UseBasicParsing -TimeoutSec 900 "$srv$($r.url)" -OutFile $tmp
  Report @{ started = $true }
  if ($running.Count) { $running | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep 3 }
  $p = Start-Process -FilePath $tmp -ArgumentList "/S" -Wait -PassThru
  $nv = Ver
  if ($nv -eq $r.version) { Log "готово: $nv"; Report @{ ok = $true; version = $nv } }
  else { Log "не вдалося (код $($p.ExitCode), версія $nv)"; Report @{ ok = $false; version = $nv; error = "інсталятор завершився з кодом $($p.ExitCode)" } }
} catch { Log "помилка: $($_.Exception.Message)"; Report @{ ok = $false; error = $_.Exception.Message } }
finally {
  Remove-Item -Force $tmp -ErrorAction SilentlyContinue
  if ($running.Count) { try { Start-ScheduledTask -TaskName "InfoKlas Kiosk Start" } catch {} }   # повернути кіоск учням
}
'@
$UpdScript = Join-Path $ProgData "kiosk-update.ps1"
[IO.File]::WriteAllText($UpdScript, $upd, (New-Object Text.UTF8Encoding $true))
try {
  $act = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$UpdScript`""
  $t1 = New-ScheduledTaskTrigger -AtStartup; $t1.Delay = "PT1M"
  $t2 = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650)
  $set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 30)
  Register-ScheduledTask -TaskName "InfoKlas Kiosk Update" -Action $act -Trigger $t1, $t2 -Settings $set -User "SYSTEM" -RunLevel Highest -Force | Out-Null
  # перезапуск кіоску після оновлення — у сеансі кожного користувача, що увійшов (скрипт сам вирішує, кому)
  $act2 = New-ScheduledTaskAction -Execute "powershell.exe" -Argument $launchCmd
  $pr2 = New-ScheduledTaskPrincipal -GroupId $usersGroup -RunLevel Limited
  Register-ScheduledTask -TaskName "InfoKlas Kiosk Start" -Action $act2 -Principal $pr2 -Settings (New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -MultipleInstances Parallel) -Force | Out-Null
  if ($Quiet -or (Test-Path $UpdConfig)) { Write-Host "   кіоск оновлюватиметься з сервера сам (перевірка кожні 5 хв)" }
  else { Write-Host "   Автоматичне оновлення працює лише після встановлення файлом зі сторінки «Комп'ютери»." -ForegroundColor Yellow }
} catch { Write-Host "   не вдалося створити завдання оновлення: $($_.Exception.Message)" -ForegroundColor Yellow }

# ---------- 4. Налаштування комп'ютера ----------
Write-Host "== 4. Налаштування комп'ютера" -ForegroundColor Cyan
Set-Reg "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System" "HideFastUserSwitching" 1
# Учні не повинні бачити заставку з блокуванням — кіоск блокує сам
Set-Reg "HKLM:\SOFTWARE\Policies\Microsoft\Windows\Personalization" "NoLockScreen" 1

$wl = "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon"
# Пароль автовходу — у захищеному сховищі Windows (секрет LSA, як робить Sysinternals Autologon), а не відкритим текстом у реєстрі
$lsaCode = @'
using System; using System.Runtime.InteropServices;
public static class InfoKlasLsa {
  [StructLayout(LayoutKind.Sequential)] struct US { public ushort Length, MaximumLength; public IntPtr Buffer; }
  [StructLayout(LayoutKind.Sequential)] struct OA { public int Length; public IntPtr RootDirectory, ObjectName; public uint Attributes; public IntPtr SecurityDescriptor, SecurityQualityOfService; }
  [DllImport("advapi32.dll")] static extern uint LsaOpenPolicy(IntPtr system, ref OA attrs, uint access, out IntPtr policy);
  [DllImport("advapi32.dll")] static extern uint LsaStorePrivateData(IntPtr policy, ref US key, ref US data);
  [DllImport("advapi32.dll")] static extern uint LsaClose(IntPtr policy);
  [DllImport("advapi32.dll")] static extern int LsaNtStatusToWinError(uint status);
  static US Str(string s) { US u = new US(); u.Buffer = Marshal.StringToHGlobalUni(s); u.Length = (ushort)(s.Length * 2); u.MaximumLength = (ushort)(s.Length * 2 + 2); return u; }
  static void Check(uint st) { if (st != 0) throw new System.ComponentModel.Win32Exception(LsaNtStatusToWinError(st)); }
  public static void Store(string key, string value) {
    OA oa = new OA(); oa.Length = Marshal.SizeOf(typeof(OA)); IntPtr p;
    Check(LsaOpenPolicy(IntPtr.Zero, ref oa, 0x20, out p));   // POLICY_CREATE_SECRET
    US k = Str(key), v = Str(value);
    try { Check(LsaStorePrivateData(p, ref k, ref v)); }
    finally { Marshal.ZeroFreeGlobalAllocUnicode(v.Buffer); Marshal.FreeHGlobal(k.Buffer); LsaClose(p); }
  }
}
'@
# Автовхід у цей запис уже ввімкнено раніше — лишаємо його з новим паролем
if (-not $AutoLogin -and $For -eq "student") {
  $w = Get-ItemProperty $wl -ErrorAction SilentlyContinue
  if ("$($w.AutoAdminLogon)" -eq "1" -and $w.DefaultUserName -eq $Student) { $AutoLogin = $true }
}
if ($AutoLogin) {
  $plainPw = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($pw))
  Set-Reg $wl "AutoAdminLogon" "1" "String"
  Set-Reg $wl "DefaultUserName" $Student "String"
  Set-Reg $wl "DefaultDomainName" $env:COMPUTERNAME "String"
  try {
    if (-not ("InfoKlasLsa" -as [type])) { Add-Type -TypeDefinition $lsaCode }
    [InfoKlasLsa]::Store("DefaultPassword", $plainPw)
    Remove-ItemProperty -Path $wl -Name "DefaultPassword" -ErrorAction SilentlyContinue   # відкритий пароль зі старих версій
  } catch {
    Set-Reg $wl "DefaultPassword" $plainPw "String"
    Write-Host "   УВАГА: захищене сховище недоступне ($($_.Exception.Message)) — пароль автовходу збережено в реєстрі відкрито." -ForegroundColor Yellow
  }
  Write-Host "   Автовхід у '$Student' увімкнено."
}

$global:LASTEXITCODE = 0
if ($Quiet) { return }
Write-Host ""
Write-Host "Готово. Перезавантажте ПК." -ForegroundColor Green
if ($For -eq "student") { Write-Host "Кіоск стартуватиме в обліковому записі '$Student'. Інших записів це не стосується." }
else {
  Write-Host "Кіоск стартуватиме в усіх облікових записах без прав адміністратора, зокрема в НОВИХ."
  Write-Host "Обмеження (Диспетчер задач, cmd, Панель керування…) отримають і нові записи — навіть адміністраторські;" -ForegroundColor Yellow
  Write-Host "тому нових адміністраторів краще створювати до встановлення кіоску або зняти обмеження вручну." -ForegroundColor Yellow
}
Write-Host "Перший запуск кіоску попросить адресу сервера, номер ПК і логін вчителя — один раз у кожному обліковому записі."
Write-Host "Обліковий запис адміністратора не змінено — ним ви й надалі обслуговуєте ПК."
