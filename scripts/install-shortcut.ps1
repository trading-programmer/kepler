# Creates (or removes) the Start menu shortcut "Kepler" that starts Kepler in a console (node runner.js: the server and,
# where SoX is, the voice companion), with Kepler's icon (assets\icon\kepler.ico). It goes through cmd.exe so Windows
# lets it be pinned: Start, type Kepler, right-click, Pin to taskbar — Windows lets no script pin. Started while Kepler
# runs, it starts it again: runner.js stops the server on the port and the old voice companion first.
#
#   .\scripts\install-shortcut.ps1            create (or renew)
#   .\scripts\install-shortcut.ps1 -Uninstall remove
param([switch]$Uninstall)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$lnk = Join-Path ([Environment]::GetFolderPath('Programs')) 'Kepler.lnk'

if ($Uninstall) {
  Remove-Item $lnk
  "removed $lnk"
  return
}

$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
$shortcut.TargetPath = Join-Path $env:SystemRoot 'System32\cmd.exe'
$node = (Get-Command node).Source
$shortcut.Arguments = "/c `"`"$node`" `"$(Join-Path $root 'runner.js')`"`""
$shortcut.WorkingDirectory = $root
$shortcut.IconLocation = "$(Join-Path $root 'assets\icon\kepler.ico'),0"
$shortcut.Description = 'Start Kepler (server and voice companion)'
$shortcut.Save()
"created $lnk"
