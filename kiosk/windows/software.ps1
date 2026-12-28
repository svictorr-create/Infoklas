<#
  ІнфоКлас — встановлені програми на учнівському ПК: пошук і видалення заборонених.
  Лежить у теці програми (змінити може лише адміністратор). Режими:
    scan     — список програм: для всіх користувачів, у профілі учня, з Microsoft Store, а також файли заборонених
               програм, які учень просто завантажив (без встановлення). Запускає кіоск від імені учня.
    remove   — видалити те, що встановлено у профілі учня. Теж від імені учня: йому доступні лише його файли.
    service  — видалити програму, встановлену для всіх користувачів (Планувальник, від імені SYSTEM).
               Що видаляти, каже сервер; звідси береться лише назва запису в реєстрі, а команда — із самого реєстру.
    install / uninstall — створити / прибрати завдання Планувальника (викликає інсталятор кіоску).
  Дані (JSON у base64) — у змінній середовища INFOKLAS_ARG.
#>
param([string]$Mode = "scan")
$ErrorActionPreference = "Stop"; $ProgressPreference = "SilentlyContinue"
try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch {}
$Task = "InfoKlas Kiosk Service"
$Un = "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"
$ArgObj = $null
if ($env:INFOKLAS_ARG) { $ArgObj = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:INFOKLAS_ARG)) | ConvertFrom-Json }

# ---------- Реєстр ----------
function Open-Un($where) {
  $hive = if ($where -eq "HKCU") { "CurrentUser" } else { "LocalMachine" }
  $view = if ($where -eq "HKLM32") { "Registry32" } else { "Registry64" }
  [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive, $view)
}
function Get-Entry($where, $key) {
  $b = Open-Un $where
  try {
    $k = $b.OpenSubKey("$Un\$key"); if (-not $k) { return $null }
    $v = { param($n) "$($k.GetValue($n))".Trim() }
    $e = [pscustomobject]@{ Where = $where; Key = $key; Name = (& $v "DisplayName"); Publisher = (& $v "Publisher"); Version = (& $v "DisplayVersion"); Icon = (& $v "DisplayIcon")
      Location = (& $v "InstallLocation").Trim('"'); Uninstall = (& $v "UninstallString"); Quiet = (& $v "QuietUninstallString"); Msi = ((& $v "WindowsInstaller") -eq "1")
      Hidden = (((& $v "SystemComponent") -eq "1") -or [bool](& $v "ParentKeyName")) }
    $k.Close(); return $e
  } finally { $b.Close() }
}
function Get-Keys($where) { $b = Open-Un $where; try { $k = $b.OpenSubKey($Un); if ($k) { $n = $k.GetSubKeyNames(); $k.Close(); $n } } finally { $b.Close() } }
function Split-Cmd($s) {
  $s = [Environment]::ExpandEnvironmentVariables("$s").Trim()
  if ($s -match '^"([^"]+)"\s*(.*)$') { return @($Matches[1], $Matches[2]) }
  if ($s -match '^(.+?\.exe)(?:\s+(.*))?$') { return @($Matches[1], "$($Matches[2])") }
  return @($s, "")
}
# Тека програми: з реєстру, а якщо її не вказано — тека значка чи деінсталятора
function Get-Folder($e) {
  $c = @($e.Location, $(if ($e.Icon) { Split-Path -Parent (($e.Icon -replace ',-?\d+$', '').Trim('"')) -ErrorAction SilentlyContinue }), $(if ($e.Uninstall -and $e.Uninstall -notmatch 'msiexec') { Split-Path -Parent (Split-Cmd $e.Uninstall)[0] -ErrorAction SilentlyContinue }))
  foreach ($p in $c) { try { if ($p -and [IO.Path]::IsPathRooted($p) -and (Test-Path -LiteralPath $p -PathType Container)) { return [IO.Path]::GetFullPath($p).TrimEnd('\') } } catch {} }
  return ""
}
function Get-Exes($dir, $icon) {
  $r = New-Object Collections.Generic.List[string]
  $i = ("$icon" -replace ',-?\d+$', '').Trim('"'); if ($i -match '\.exe$') { $r.Add([IO.Path]::GetFileName($i)) }
  # не заглядаємо в спільні теки — там чужі програми
  if ($dir -and $dir.Split('\').Count -gt 2 -and $dir -notmatch '\\(Program Files( \(x86\))?|Windows|System32|Programs|Local|Roaming|Package Cache|Desktop|Downloads|Documents)$') {
    try { $subs = @($dir) + @([IO.Directory]::GetDirectories($dir) | Select-Object -First 25)
      foreach ($d in $subs) { try { [IO.Directory]::GetFiles($d, "*.exe") | Select-Object -First 25 | ForEach-Object { $r.Add([IO.Path]::GetFileName($_)) } } catch {} } } catch {}
  }
  @($r | Select-Object -Unique | Select-Object -First 60)
}

# ---------- Автозапуск ----------
function Get-RunValues {
  foreach ($p in "HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run", "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run", "HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run") {
    try { $k = Get-Item $p -ErrorAction Stop; foreach ($n in $k.GetValueNames()) { [pscustomobject]@{ Path = $p; Name = $n; Cmd = [Environment]::ExpandEnvironmentVariables("$($k.GetValue($n))") } } } catch {}
  }
}
function Get-Links($dirs) {
  try { $sh = New-Object -ComObject WScript.Shell } catch { return }
  foreach ($d in $dirs) { if ($d -and (Test-Path -LiteralPath $d)) { Get-ChildItem -LiteralPath $d -Filter *.lnk -Recurse -ErrorAction SilentlyContinue | ForEach-Object { try { $l = $sh.CreateShortcut($_.FullName); [pscustomobject]@{ File = $_.FullName; Cmd = "$($l.TargetPath) $($l.Arguments)" } } catch {} } } }
}
$Inside = { param($cmd, $dir) $dir -and "$cmd".ToLowerInvariant().Contains($dir.ToLowerInvariant() + '\') }

# ---------- Файли, завантажені без встановлення ----------
function Find-Files($names, $known) {
  $want = New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase); foreach ($n in $names) { [void]$want.Add("$n") }
  $script:Partial = $false; $found = New-Object Collections.Generic.List[string]; if (-not $want.Count) { return $found }
  $sys = "$env:SystemDrive\"; $clock = [Diagnostics.Stopwatch]::StartNew(); $q = New-Object Collections.Generic.Queue[object]
  $q.Enqueue(@($env:USERPROFILE, 7)); if ($env:PUBLIC) { $q.Enqueue(@($env:PUBLIC, 5)) }
  # учень може створювати теки в корені диска C:
  try { foreach ($d in [IO.Directory]::GetDirectories($sys)) { if ([IO.Path]::GetFileName($d) -notmatch '^(Windows.*|Program Files.*|ProgramData|Users|Recovery|PerfLogs|System Volume Information|\$.*|MSOCache|Documents and Settings)$') { $q.Enqueue(@($d, 4)) } } } catch {}
  $skip = '\\(AppData\\Local\\(Microsoft|Packages|InfoKlas)|AppData\\Roaming\\Microsoft|node_modules|\.git)$'
  while ($q.Count) {
    if ($clock.Elapsed.TotalSeconds -gt 40) { $script:Partial = $true; break }
    $d, $depth = $q.Dequeue()
    if ($known.Contains($d)) { continue }
    try { foreach ($f in [IO.Directory]::GetFiles($d, "*.exe")) { if ($want.Contains([IO.Path]::GetFileName($f)) -and $found.Count -lt 60) { $found.Add($f) } } } catch { continue }
    if ($depth -le 0) { continue }
    try { foreach ($s in [IO.Directory]::GetDirectories($d)) { if ($s -notmatch $skip -and -not ([IO.File]::GetAttributes($s) -band [IO.FileAttributes]::ReparsePoint)) { $q.Enqueue(@($s, ($depth - 1))) } } } catch {}
  }
  return $found
}

function Invoke-Scan($files) {
  $items = New-Object Collections.Generic.List[object]; $run = @(Get-RunValues)
  $start = @(Get-Links @([Environment]::GetFolderPath("Startup"), [Environment]::GetFolderPath("CommonStartup")))
  $auto = { param($dir) [bool](@($run + $start | Where-Object { & $Inside $_.Cmd $dir }).Count) }
  $known = New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
  foreach ($w in "HKCU", "HKLM", "HKLM32") {
    foreach ($k in @(Get-Keys $w)) {
      try {
        $e = Get-Entry $w $k; if (-not $e -or -not $e.Name -or $e.Hidden) { continue }
        $dir = Get-Folder $e; $ex = @(Get-Exes $dir $e.Icon); if ($dir -and $w -eq "HKCU" -and $ex.Count) { [void]$known.Add($dir) }
        $items.Add([ordered]@{ id = "reg:${w}:$k"; kind = "program"; scope = $(if ($w -eq "HKCU") { "user" } else { "machine" }); name = $e.Name; publisher = $e.Publisher; version = $e.Version; exes = $ex; path = $dir; autostart = (& $auto $dir) })
      } catch {}
    }
  }
  try {   # Microsoft Store — застосунки цього користувача
    foreach ($a in @(Get-AppxPackage -ErrorAction Stop | Where-Object { -not $_.IsFramework -and -not $_.NonRemovable -and $_.SignatureKind -ne "System" -and -not $_.IsResourcePackage })) {
      $ex = @(); $title = ""
      try { $m = [xml][IO.File]::ReadAllText((Join-Path $a.InstallLocation "AppxManifest.xml")); $title = "$($m.Package.Properties.DisplayName)"
        $ex = @($m.Package.Applications.Application | ForEach-Object { if ($_.Executable) { [IO.Path]::GetFileName($_.Executable) } } | Select-Object -Unique) } catch {}
      if (-not $title -or $title -like "ms-resource:*") { $title = ($a.Name -split '\.')[-1] }
      $items.Add([ordered]@{ id = "appx:$($a.Name)"; kind = "store"; scope = "user"; name = $title; publisher = $(if ($a.Name -like "Microsoft*" -or $a.Publisher -match "O=Microsoft Corporation") { "Microsoft" } else { ($a.Name -split '\.')[0] }); version = "$($a.Version)"; exes = $ex; path = ""; autostart = $false })
    }
  } catch { $script:NoStore = $true }
  foreach ($f in @(Find-Files $files $known)) {
    $d = Split-Path -Parent $f
    $items.Add([ordered]@{ id = "file:$f"; kind = "file"; scope = "user"; name = [IO.Path]::GetFileName($f); publisher = ""; version = ""; exes = @([IO.Path]::GetFileName($f)); path = $f; autostart = [bool](@($run + $start | Where-Object { "$($_.Cmd)".ToLowerInvariant().Contains($f.ToLowerInvariant()) }).Count) })
  }
  $admin = [bool]((whoami.exe /groups /fo csv | Out-String) -match "S-1-5-32-544")
  [ordered]@{ items = $items.ToArray(); admin = $admin; partial = [bool]($script:Partial -or $script:NoStore) }
}

# ---------- Видалення ----------
function Get-Silent($e) {
  if ($e.Msi -or $e.Uninstall -match 'msiexec') { $g = "$($e.Key) $($e.Uninstall)"; if ($g -match '\{[0-9A-Fa-f-]{36}\}') { return @("$env:SystemRoot\System32\msiexec.exe", "/x $($Matches[0]) /qn /norestart") } }
  if ($e.Quiet) { return Split-Cmd $e.Quiet }
  if (-not $e.Uninstall) { return $null }
  $exe, $a = Split-Cmd $e.Uninstall
  if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { return $null }
  if ($exe -match '\\unins\d+\.exe$') { return @($exe, "$a /VERYSILENT /SUPPRESSMSGBOXES /NORESTART") }                # Inno Setup
  if ($exe -match '\\Update\.exe$' -and $a -match '--uninstall') { return @($exe, "$a -s") }                           # Squirrel (Discord тощо)
  if ($exe -match '\\setup\.exe$' -and $a -match '--uninstall') { return @($exe, "$a --force-uninstall") }             # Chrome та похідні
  try {                                                                                                                # NSIS
    $s = [IO.File]::Open($exe, "Open", "Read", "ReadWrite"); try { $b = New-Object byte[] ([Math]::Min($s.Length, 3MB)); [void]$s.Read($b, 0, $b.Length) } finally { $s.Close() }
    if ([Text.Encoding]::ASCII.GetString($b).Contains("NullsoftInst")) { return @($exe, "$a /S") }
  } catch {}
  return $null
}
function Stop-In($dir) { if ($dir) { Get-Process -ErrorAction SilentlyContinue | Where-Object { try { $_.Path -and $_.Path.StartsWith("$dir\", [StringComparison]::OrdinalIgnoreCase) } catch { $false } } | Stop-Process -Force -ErrorAction SilentlyContinue } }
function Start-Silent($cmd, $sec, $done) {
  $o = @{ FilePath = $cmd[0]; PassThru = $true; WindowStyle = "Hidden" }; if ("$($cmd[1])".Trim()) { $o.ArgumentList = $cmd[1].Trim() }
  $p = Start-Process @o; $t = [Diagnostics.Stopwatch]::StartNew()
  # деінсталятори часто запускають свою копію й одразу виходять — чекаємо, поки зникне запис у реєстрі
  while ($t.Elapsed.TotalSeconds -lt $sec -and -not (& $done)) { if ($p.HasExited -and $t.Elapsed.TotalSeconds -gt 25) { break }; Start-Sleep -Milliseconds 700 }
  if (-not $p.HasExited -and -not (& $done)) { & "$env:SystemRoot\System32\taskkill.exe" /f /t /pid $p.Id 2>$null | Out-Null }
  if ($p.HasExited) { $p.ExitCode }
}
# Теку можна стерти лише всередині профілю учня і не таку, де лежить щось інше
function Test-UserFolder($dir) {
  if (-not $dir) { return $false }
  $d = [IO.Path]::GetFullPath($dir).TrimEnd('\'); $home_ = $env:USERPROFILE.TrimEnd('\')
  if (-not $d.StartsWith("$home_\", [StringComparison]::OrdinalIgnoreCase)) { return $false }
  if ([IO.File]::GetAttributes($d) -band [IO.FileAttributes]::ReparsePoint) { return $false }
  $keep = @($env:LOCALAPPDATA, $env:APPDATA, "$env:LOCALAPPDATA\Programs", "$env:LOCALAPPDATA\Temp", "$env:LOCALAPPDATA\Microsoft", "$env:APPDATA\Microsoft", "$env:APPDATA\infoklas-kiosk", "$env:LOCALAPPDATA\Packages", "$home_\Downloads", "$home_\OneDrive")
  $keep += "Desktop", "MyDocuments", "MyPictures", "MyMusic", "MyVideos", "StartMenu", "Startup" | ForEach-Object { [Environment]::GetFolderPath($_) }
  foreach ($k in $keep) { if ($k -and ("$k\".StartsWith("$d\", [StringComparison]::OrdinalIgnoreCase))) { return $false } }   # сама ця тека або її батьківська
  $docs = [Environment]::GetFolderPath("MyDocuments"); if ("$d\".StartsWith("$docs\InfoKlas\", [StringComparison]::OrdinalIgnoreCase)) { return $false }   # роботи учня
  return $true
}
function Remove-Tree($dir) {
  Stop-In $dir; Start-Sleep -Milliseconds 500
  for ($i = 0; $i -lt 3 -and (Test-Path -LiteralPath $dir); $i++) {
    try { [IO.Directory]::Delete($dir, $true) }   # не заходить у посилання на інші теки
    catch { Get-ChildItem -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue | ForEach-Object { try { if ($_.Attributes -band [IO.FileAttributes]::ReadOnly) { $_.Attributes = "Normal" } } catch {} }; Stop-In $dir; Start-Sleep 1 }
  }
  -not (Test-Path -LiteralPath $dir)
}
function Clear-Traces($dir) {
  if (-not $dir) { return }
  Get-RunValues | Where-Object { $_.Path -like "HKCU:*" -and (& $Inside $_.Cmd $dir) } | ForEach-Object { Remove-ItemProperty -Path $_.Path -Name $_.Name -ErrorAction SilentlyContinue }
  Get-Links @([Environment]::GetFolderPath("Desktop"), [Environment]::GetFolderPath("StartMenu"), "$env:APPDATA\Microsoft\Internet Explorer\Quick Launch") | Where-Object { & $Inside $_.Cmd $dir } | ForEach-Object { Remove-Item -LiteralPath $_.File -Force -ErrorAction SilentlyContinue }
}
function Remove-UserItem($id) {
  if ($id -like "appx:*") {
    $p = @(Get-AppxPackage -Name $id.Substring(5)); $p | Remove-AppxPackage -ErrorAction Stop
    if (@(Get-AppxPackage -Name $id.Substring(5)).Count) { throw "Windows не видалила застосунок" }; return
  }
  if ($id -like "file:*") {
    # Файл не стираємо, а переносимо в карантин (30 днів): назва могла збігтися з чимось потрібним
    $f = $id.Substring(5); if (-not (Test-Path -LiteralPath $f -PathType Leaf)) { return }
    $n = [IO.Path]::GetFileName($f)
    Get-Process -ErrorAction SilentlyContinue | Where-Object { try { $_.Path -eq $f } catch { $false } } | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 600
    $q = "$env:LOCALAPPDATA\InfoKlas\quarantine"; New-Item -ItemType Directory -Force -Path $q | Out-Null
    $to = Join-Path $q ("{0:yyyyMMdd-HHmmss}-{1}.blocked" -f (Get-Date), $n); Move-Item -LiteralPath $f -Destination $to -Force; (Get-Item -LiteralPath $to).LastWriteTime = Get-Date
    Get-RunValues | Where-Object { $_.Path -like "HKCU:*" -and $_.Cmd.ToLowerInvariant().Contains($f.ToLowerInvariant()) } | ForEach-Object { Remove-ItemProperty -Path $_.Path -Name $_.Name -ErrorAction SilentlyContinue }
    Get-ChildItem $q -File | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-30) } | Remove-Item -Force -ErrorAction SilentlyContinue
    return
  }
  if ($id -notmatch '^reg:HKCU:([^\\]+)$') { throw "цю програму кіоск видалити не може" }
  $key = $Matches[1]; $e = Get-Entry "HKCU" $key; if (-not $e) { return }
  $dir = Get-Folder $e; $own = Test-UserFolder $dir; Stop-In $dir
  $cmd = Get-Silent $e; if ($cmd) { try { [void](Start-Silent $cmd 60 { -not (Get-Entry "HKCU" $key) }) } catch {} }
  # Деінсталятор не впорався (або показав вікно) — прибираємо самі: це файли й реєстр самого учня
  if ($dir -and (Test-Path -LiteralPath $dir)) {
    if ($own) { if (-not (Remove-Tree $dir)) { throw "не вдалося стерти теку $dir" } }
    elseif (Get-Entry "HKCU" $key) { throw "деінсталятор не спрацював, а тека $dir — поза профілем учня. Видаліть вручну" }
  }
  Clear-Traces $dir
  if (Get-Entry "HKCU" $key) { $b = Open-Un "HKCU"; try { $b.DeleteSubKeyTree("$Un\$key", $false) } finally { $b.Close() } }
}

# ---------- Служба (SYSTEM) ----------
# Від імені системи запускаємо лише те, чого не міг підмінити звичайний користувач
function Test-Protected($path, $stop) {
  $ok = @("S-1-5-18", "S-1-5-32-544", "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464", "S-1-3-0")
  if (-not $script:Admins) {   # окремі адміністратори цього ПК — теж довірені
    $script:Admins = @(try { ([ADSI]"WinNT://$env:COMPUTERNAME/$((New-Object Security.Principal.SecurityIdentifier 'S-1-5-32-544').Translate([Security.Principal.NTAccount]).Value.Split('\')[-1]),group").psbase.Invoke("Members") | ForEach-Object { (New-Object Security.Principal.SecurityIdentifier ([byte[]]$_.GetType().InvokeMember("objectSid", "GetProperty", $null, $_, $null)), 0).Value } } catch {}) + "none"
  }
  $ok += $script:Admins
  $mask = 0x2 -bor 0x4 -bor 0x40 -bor 0x10000 -bor 0x40000 -bor 0x80000 -bor 0x40000000 -bor 0x10000000
  $p = [IO.Path]::GetFullPath($path)
  while ($p -and $p.TrimEnd('\') -ne $stop.TrimEnd('\')) {
    if ([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint) { return $false }
    $acl = Get-Acl -LiteralPath $p
    if ($ok -notcontains $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value) { return $false }
    foreach ($r in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) { if ($r.AccessControlType -eq "Allow" -and ($ok -notcontains $r.IdentityReference.Value) -and ([int]$r.FileSystemRights -band $mask)) { return $false } }
    $p = Split-Path -Parent $p
  }
  return [bool]$p
}
# Назва, як її надсилає кіоск і зберігає сервер
function Format-Name($s) { $t = ("$s" -replace '[\x00-\x1f]', ' ').Trim(); if ($t.Length -gt 160) { $t = $t.Substring(0, 160) }; $t }
function Remove-MachineItem($id, $name) {
  if ($id -notmatch '^reg:(HKLM|HKLM32):([^\\]+)$') { throw "невідомий запис" }
  $w = $Matches[1]; $key = $Matches[2]; $e = Get-Entry $w $key; if (-not $e) { return }
  # Список програм надсилає кіоск від імені учня, тож його могли підмінити: видаляємо лише те, назву чого бачив учитель
  if (-not $name -or (Format-Name $e.Name) -cne (Format-Name $name)) { throw "назва не збігається: на ПК це «$($e.Name)», а в списку — «$name». Нічого не видалено; перевірте ПК" }
  $cmd = Get-Silent $e; if (-not $cmd) { throw "немає тихого видалення — видаліть у Windows вручну (запис адміністратора)" }
  if ($cmd[0] -ne "$env:SystemRoot\System32\msiexec.exe") {
    $exe = [IO.Path]::GetFullPath($cmd[0])
    $root = @($env:ProgramFiles, ${env:ProgramFiles(x86)}, "$env:ProgramData\Package Cache") | Where-Object { $_ -and $exe.StartsWith("$_\", [StringComparison]::OrdinalIgnoreCase) } | Select-Object -First 1
    if (-not $root -or -not (Test-Protected $exe $root)) { throw "учні мають доступ до теки цієї програми, тож запускати її деінсталятор від імені системи небезпечно — видаліть вручну (запис адміністратора)" }
  }
  $dir = Get-Folder $e; if ($dir -and $dir -match '\\Program Files( \(x86\))?\\') { Stop-In $dir }
  $code = Start-Silent $cmd 300 { -not (Get-Entry $w $key) }
  if (Get-Entry $w $key) { throw "деінсталятор не видалив програму (код $code)" }
}
function Invoke-Service {
  $f = "$env:ProgramData\InfoKlas\updater.json"
  if (-not (Test-Path -LiteralPath $f) -or -not (Test-Protected $f $env:ProgramData)) { return }   # кіоск встановлено вручну
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $c = Get-Content -Raw -Encoding UTF8 $f | ConvertFrom-Json; $srv = "$($c.server)".TrimEnd("/"); if (-not $srv -or -not $c.key) { return }
  $r = Invoke-RestMethod -UseBasicParsing -TimeoutSec 20 "$srv/api/device/service?key=$([Uri]::EscapeDataString($c.key))"
  foreach ($i in @($r.items)) {
    if (-not $i -or -not $i.id) { continue }; $id = "$($i.id)"
    $res = @{ key = $c.key; id = $id; ok = $true }
    try { Remove-MachineItem $id "$($i.name)" } catch { $res.ok = $false; $res.error = "$($_.Exception.Message)" }
    try { "{0:yyyy-MM-dd HH:mm} {1} {2} {3}" -f (Get-Date), $id, $(if ($res.ok) { "видалено" } else { "помилка:" }), $res.error | Add-Content -Encoding UTF8 "$env:ProgramData\InfoKlas\kiosk-service.log" } catch {}
    try { Invoke-RestMethod -UseBasicParsing -TimeoutSec 20 -Method Post -ContentType "application/json; charset=utf-8" -Uri "$srv/api/device/service-result" -Body ([Text.Encoding]::UTF8.GetBytes(($res | ConvertTo-Json))) | Out-Null } catch {}
  }
}

switch ($Mode) {
  "scan" { Invoke-Scan @($ArgObj.files) | ConvertTo-Json -Depth 5 -Compress }
  "remove" {
    $res = foreach ($id in @($ArgObj.ids)) { try { Remove-UserItem $id; [ordered]@{ id = $id; ok = $true } } catch { [ordered]@{ id = $id; ok = $false; error = "$($_.Exception.Message)" } } }
    [ordered]@{ results = @($res) } | ConvertTo-Json -Depth 4 -Compress
  }
  "service" { try { Invoke-Service } catch { exit 0 } }
  "install" {
    $a = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Mode service"
    $t1 = New-ScheduledTaskTrigger -AtStartup; $t1.Delay = "PT2M"
    $t2 = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(2) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650)
    $s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 60)
    Register-ScheduledTask -TaskName $Task -Action $a -Trigger $t1, $t2 -Settings $s -User "SYSTEM" -RunLevel Highest -Force | Out-Null
  }
  "uninstall" { Unregister-ScheduledTask -TaskName $Task -Confirm:$false -ErrorAction SilentlyContinue }
}
