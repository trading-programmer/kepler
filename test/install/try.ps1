# The installer for Windows as a new user meets it: no Node.js and no git on PATH, installed, answering, installed over with
# the owner's things kept, taken off again. This checkout's installer with an archive of this checkout, or with ONLINE=1 the
# installer as it is online with the newest release (.github/workflows/install.yml).
param([Parameter(Mandatory)][string]$Archive)
$ErrorActionPreference = 'Stop'
$installer = if ($env:ONLINE) { Invoke-RestMethod https://trading-programmer.github.io/kepler/install.ps1 } else { Get-Content -Raw (Join-Path $PSScriptRoot '..\..\site\install.ps1') }
$env:KEPLER_HOME = "$(Join-Path $env:TEMP "kepler $([char]0x65E5)$([char]0x0416)")\" # letters outside the code page, a space, a \ at the end
if (-not $env:ONLINE) { $env:KEPLER_FROM = $Archive }
$env:PORT = '8137'
$env:PATH = "$env:SystemRoot\System32;$env:SystemRoot;$env:SystemRoot\System32\WindowsPowerShell\v1.0"
$home_ = $env:KEPLER_HOME.TrimEnd('\'); $app = "$home_\app"; $path = $env:PATH; $entry = Join-Path ([Environment]::GetFolderPath('Programs')) 'Kepler.lnk'
function Test-Answer { try { (Invoke-WebRequest -UseBasicParsing -TimeoutSec 10 "http://127.0.0.1:$env:PORT/setup").StatusCode -eq 200 } catch { $false } }
function Assert-That($is, $else) { if (-not $is) { Get-ChildItem "$app\logs\*.log" -ErrorAction SilentlyContinue | Get-Content -Tail 40; throw "BAD: $else" } }
Assert-That (-not (Get-Command node, git -ErrorAction SilentlyContinue)) 'this computer has a Node.js or git on PATH: nothing is tried'

'== a new user'
Invoke-Expression $installer
Assert-That (Test-Answer) 'Kepler does not answer'
Assert-That ((Test-Path $entry) -and (Get-Item $entry).Length -gt 100) 'there is no entry in the Start menu'
Assert-That ($env:PATH -eq $path) 'PATH is not as it was'
'== an update over it, while it runs'
Set-Content "$app\data\mine.txt" 'mine'; Set-Content "$app\.env" '# mine'
if ($env:ONLINE) { $env:KEPLER_VERSION = (Get-Content -Raw "$app\package.json" | ConvertFrom-Json).version }
Invoke-Expression $installer
Assert-That (Test-Answer) 'Kepler does not answer after the update'
Assert-That ((Get-Content "$app\data\mine.txt") -eq 'mine' -and (Test-Path "$app\data\config.json") -and (Test-Path "$app\.env")) "the update lost what is the owner's"
Assert-That (-not (Test-Path "$home_\work") -and -not (Test-Path "$home_\install.lock")) 'something was left behind'
'== one that breaks off'
$env:KEPLER_FROM = Join-Path $env:TEMP 'nothing.zip'
Invoke-Expression $installer
Assert-That ((Get-Content "$app\data\mine.txt") -eq 'mine') "the one that broke off lost what is the owner's"
'== one that broke off in the middle, by a power cut: a server had made itself a new data folder already'
& "$home_\node\node.exe" "$app\scripts\stop.js"; Start-Sleep 2
New-Item -ItemType Directory "$home_\work\kepler" | Out-Null
Move-Item $app "$home_\work\old"; Move-Item "$home_\work\old\data" "$home_\work\kepler\data"
New-Item -ItemType Directory "$app\data" | Out-Null
Invoke-Expression $installer
Assert-That ((Get-Content "$app\data\mine.txt") -eq 'mine' -and (Test-Path "$app\server.js")) 'the old one did not come back'
'== doctor, and away with it'
Assert-That ("$(& "$home_\kepler.cmd" doctor)" -match 'Node\.js') 'kepler doctor says nothing'
& "$home_\kepler.cmd" remove
Start-Sleep 2
Assert-That (-not (Test-Answer)) 'kepler remove did not end it'
Assert-That (-not (Test-Path $entry)) 'the entry in the Start menu is still there'
Assert-That (Test-Path "$app\data\mine.txt") "kepler remove took what is the owner's"
'== good'
exit 0
