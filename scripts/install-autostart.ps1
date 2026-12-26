# Kepler in the background on Windows: a logon task starts the tray (scripts\tray.ps1, hidden through
# scripts\run-hidden.vbs), which runs Kepler — the supervisor with the server and, where SoX is, the voice companion —
# in the user's session (their microphone, their environment and secrets; a Windows service runs in session 0 and has
# none of them), and shows its logs, restarts and quits it. The orbit's settings (the gear, VS Code) run this script;
# so can a console.
#
#   .\scripts\install-autostart.ps1              register, take over a running Kepler, start the tray now
#   .\scripts\install-autostart.ps1 -Uninstall   remove the task, end the tray and Kepler
#   .\scripts\install-autostart.ps1 -Restart     tray and Kepler afresh (the tray's menu and the orbit's settings)
#   .\scripts\install-autostart.ps1 -Status      { installed, tray, up } as JSON
#   -Port <n>                                    Kepler's port (else $env:PORT, else 8081)
#   -Node <node.exe>                             the Node.js to run Kepler with (else the one on PATH)
param([switch]$Uninstall, [switch]$Restart, [switch]$Status, [int]$Port = 0, [string]$Node = '')
$ErrorActionPreference = 'Stop'
$taskName = 'kepler'
$root = Split-Path -Parent $PSScriptRoot
$port = if ($Port) { $Port } elseif ($env:PORT) { [int]$env:PORT } else { 8081 }
$env:PORT = "$port" # scripts\stop.js ends only what listens on it

# Counted as @(Get-Trays): one tray comes out of the function as the process itself, without a Count. Only this Kepler's
# (its folder in the command line): another program's scripts\tray.ps1 is none of ours.
$trayScript = Join-Path $root 'scripts\tray.ps1'
function Get-Trays { @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($trayScript, [StringComparison]::OrdinalIgnoreCase) -ge 0 }) }
function Test-Up { try { (Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 "http://127.0.0.1:$port/api/state").StatusCode -eq 200 } catch { $false } }

if ($Status) {
  [pscustomobject]@{ installed = [bool](Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue); tray = @(Get-Trays).Count -gt 0; up = Test-Up } | ConvertTo-Json -Compress
  return
}
$node = if ($Node) { $Node } else { (Get-Command node).Source }
if ($Restart) {
  if (-not @(Get-Trays).Count) { throw 'no tray runs: install Kepler as a service first' }
  # The tray's own code afresh too, not only the server's.
  foreach ($t in Get-Trays) { Stop-Process -Id $t.ProcessId -Force }
  & $node (Join-Path $root 'scripts\stop.js') --any
  # Read once by the server (assistant/bootSound.js startedAgain): no window opens for a restart.
  Set-Content -Path (Join-Path $root 'data\.started-again') -Value (Get-Date -Format o) -Encoding ascii
  Start-ScheduledTask -TaskName $taskName
  'Kepler restarted, the tray with it'
  return
}
# A tray running now (an earlier install's code) ends first, then every Kepler — its own, a console's.
foreach ($t in Get-Trays) { Stop-Process -Id $t.ProcessId -Force }
& $node (Join-Path $root 'scripts\stop.js') --any
if ($Uninstall) {
  if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName $taskName -Confirm:$false }
  "removed task $taskName; Kepler stopped"
  return
}
$vbs = Join-Path $root 'scripts\run-hidden.vbs'
# The port goes with the task: the tray and the supervisor check it before the server starts (and read no .env).
$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "//B //Nologo `"$vbs`" `"$node`" $port" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Description "Kepler: the tray (scripts\tray.ps1) running the supervisor with server.js on :$port (logs in $root\logs)" -Force | Out-Null
Start-ScheduledTask -TaskName $taskName
"registered task $taskName (at logon, $node) and started Kepler in the tray"
