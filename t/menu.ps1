param($repo,$case,$w)
$t=[IO.File]::ReadAllText("$repo/deploy/windows/install-server.ps1"); $j=$t.IndexOf("# ---------- Версії: що")
$ErrorActionPreference="Stop"; $InstallDir="$w/$case"; $Port=3000; $Src=$repo; $HasSrc=$true
function Installed{ Test-Path "$InstallDir/package.json" }; function Get-Ver{ (Get-Content "$InstallDir/package.json" -Raw|ConvertFrom-Json).version }
function Get-Service{}; $script:n=0; function Read-Host($p){ Write-Host "$p`: 0"; "0" }
New-Item -ItemType Directory -Force "$InstallDir/data/kiosk"|Out-Null;if($env:KEXE){Copy-Item $env:KEXE "$InstallDir/data/kiosk/kiosk-setup.exe"}
if($case -in "old","api403","offline"){ '{"version":"1.2.3"}'|Set-Content "$InstallDir/package.json" }
if($case -eq "current"){ '{"version":"99.0.0"}'|Set-Content "$InstallDir/package.json" }
$body=$t.Substring($j)
if($case -eq "oldsetup"){ $body=$body.Replace('$SrcVer = if ($HasSrc)','$SrcVer = if ($false) {""} elseif ($HasSrc) { "1.0.5" } elseif ($true)') }
$real=Get-Command Invoke-RestMethod -CommandType Cmdlet
if($case -in "offline","api403"){function global:Invoke-RestMethod{ $u=$args|?{"$_" -like "https*"}; if($case -eq "offline" -or ($case -eq "api403" -and $u -like "*api.github*")){throw "net"}; & $real -Uri "$u" -TimeoutSec 8 -Headers @{"User-Agent"="InfoKlas"} }}
"##### $case"; . ([scriptblock]::Create($body))
