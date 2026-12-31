# Installs Kepler on Windows, and run again it brings Kepler up to date:
#   irm https://trading-programmer.github.io/kepler/install.ps1 | iex
#
# Everything goes into %LOCALAPPDATA%\Kepler: a Node.js of its own (from nodejs.org, checked by its SHA-256) and Kepler's
# newest release (from GitHub). Beside that there is one entry in the Start menu. No administrator, no change to PATH.
# Your part of it, app\data (settings, keys, memory, plugins of your own) and app\.env, stays as it is with an update.
# To remove Kepler: kepler.cmd remove, in that folder.
#
#   $env:KEPLER_HOME   another folder        $env:KEPLER_VERSION   this version (0.13.0), also over the same one
#   $env:KEPLER_FROM   an archive of Kepler, a file or an address (to try a change)
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue' # Windows PowerShell draws its bar so often that a download takes ten times as long
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $repo = 'https://github.com/trading-programmer/kepler'
  $line = 'irm https://trading-programmer.github.io/kepler/install.ps1 | iex'
  $nodeLine = 'https://nodejs.org/dist/latest-v24.x'
  $kepler = if ($env:KEPLER_HOME) { [IO.Path]::GetFullPath($env:KEPLER_HOME).TrimEnd('\') } else { Join-Path $env:LOCALAPPDATA 'Kepler' }
  $app = "$kepler\app"; $node = "$kepler\node"; $work = "$kepler\work"
  $yours = 'data', 'logs', '.env'
  $lock = $null; $stopped = $false; $done = $false
  $tar = "$env:SystemRoot\System32\tar.exe" # named in full: Git brings a tar that reads no zip

  function Write-Step($text) { Write-Host "  $text" }
  # Just written files are often still held by a virus scanner: a few more tries.
  function Move-Folder($from, $to) {
    for ($i = 1; ; $i++) {
      try { [IO.Directory]::Move($from, $to); return } catch { if ($i -ge 8) { throw "$from is in use. Close what has it open (a terminal, an editor) and run this again. ($($_.Exception.InnerException.Message))" }; Start-Sleep -Milliseconds 700 }
    }
  }
  # Remove-Item takes minutes for the 10,000 files of an old Kepler: it is only for what is read-only or on a share.
  function Remove-Folder($folder) {
    if (-not (Test-Path -LiteralPath $folder)) { return }
    try { [IO.Directory]::Delete("\\?\$folder", $true) } catch { Remove-Item -LiteralPath $folder -Recurse -Force -Confirm:$false }
  }
  # An update that broke off, now or some other day, before the new Kepler was in its place (it is still in the work folder
  # then): what is yours goes back to the old one, and that and its Node.js to where they were.
  function Undo-Swap {
    if (-not (Test-Path "$work\kepler")) { return }
    if (Test-Path "$work\old") {
      foreach ($own in $yours) { if (Test-Path -LiteralPath "$work\kepler\$own") { Move-Folder "$work\kepler\$own" "$work\old\$own" } }
      if (Test-Path $app) { $left = "$kepler\left-$(Get-Date -Format yyyyMMddHHmmss)"; Move-Folder $app $left; Write-Step "Something wrote into $app meanwhile. That is in $left now." }
      Move-Folder "$work\old" $app
    }
    if (Test-Path "$work\node.old") { if (Test-Path $node) { Move-Folder $node "$work\node.new" }; Move-Folder "$work\node.old" $node }
  }
  # Never with your data in it, whatever went wrong before.
  function Remove-Work {
    $data = @('*\data', '*\*\data' | ForEach-Object { "$work\$_\config.json"; "$work\$_\kepler.db" } | Where-Object { Test-Path $_ })
    if ($data.Count) { throw "Your data is in $(Split-Path (Resolve-Path $data[0]).Path). Move it to $app\data before you go on." }
    Remove-Folder $work
  }
  # What runs out of Kepler's folder. The tray first, it starts the others again; then Kepler's own stop, which knows what
  # it started from elsewhere (SoX at the microphone); then whatever is left.
  function Stop-Kepler {
    for ($i = 0; $i -lt 20; $i++) {
      $mine = @(Get-CimInstance Win32_Process | Where-Object {
        $exe = "$($_.ExecutablePath)"
        $exe.StartsWith("$app\", 'OrdinalIgnoreCase') -or $exe.StartsWith("$node\", 'OrdinalIgnoreCase') -or ($_.Name -eq 'powershell.exe' -and "$($_.CommandLine)".IndexOf("$app\scripts\tray.ps1", [StringComparison]::OrdinalIgnoreCase) -ge 0)
      })
      if (-not $mine.Count) { return }
      if ($i -eq 0) { Write-Step 'Kepler is running: it ends for the update' }
      foreach ($p in $mine | Where-Object Name -eq 'powershell.exe') { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
      if ($i -eq 0 -and (Test-Path "$app\logs\supervisor.pid")) { & "$node\node.exe" "$app\scripts\stop.js" | Out-Null; continue }
      foreach ($p in $mine | Where-Object Name -ne 'powershell.exe') { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
      Start-Sleep -Milliseconds 500
    }
    throw 'Kepler does not end. End it yourself and run this again.'
  }
  # kepler.cmd, and the entry in the Start menu
  function Write-Entries {
    Set-Content "$kepler\kepler.cmd" -Encoding Ascii -Value @'
@echo off
rem kepler: opens Kepler, started first when it does not run. kepler stop: ends it. kepler doctor: says what is wrong.
rem kepler remove: takes it off this computer.
set "do=open-app.mjs"
if /i "%~1"=="stop" set "do=stop.js"
if /i "%~1"=="doctor" set "do=doctor.mjs"
if /i "%~1"=="remove" set "do=uninstall.mjs"
if not "%do%"=="open-app.mjs" shift /1
"%~dp0node\node.exe" "%~dp0app\scripts\%do%" %1 %2 %3
'@
    # Through the shell's own links: WScript.Shell fails on a user name with letters outside the system's code page.
    $menu = [Environment]::GetFolderPath('Programs')
    try {
      [IO.File]::WriteAllBytes("$menu\Kepler.lnk", [byte[]]@())
      $entry = (New-Object -ComObject Shell.Application).NameSpace($menu).ParseName('Kepler.lnk').GetLink
      $entry.Path = "$node\node.exe"; $entry.Arguments = "`"$app\scripts\open-app.mjs`""; $entry.WorkingDirectory = $kepler
      $entry.SetIconLocation("$app\assets\icon\kepler.ico", 0); $entry.Description = 'Kepler'; $entry.ShowCommand = 7
      $entry.Save()
    } catch { Write-Step "There is no entry in the Start menu ($($_.Exception.Message)). Open Kepler with $kepler\kepler.cmd" }
  }

  $before = @{ PATH = $env:PATH; npm_config_cache = $env:npm_config_cache; HTTPS_PROXY = $env:HTTPS_PROXY; NODE_USE_SYSTEM_CA = $env:NODE_USE_SYSTEM_CA }
  try {
    try {
      Write-Host ''
      Write-Host '  K E P L E R' -ForegroundColor Cyan
      if ($env:KEPLER_SUPERVISED) { throw "this is a session of Kepler's, which would end with it. Run it in a PowerShell of your own" }
      if (-not (Test-Path $tar)) { throw 'Windows 10 (version 1803) or newer is needed' }
      $cpu = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
      $arch = switch ($cpu) { 'AMD64' { 'x64' } 'ARM64' { 'arm64' } default { throw "Kepler needs a 64-bit Windows; this one is $cpu" } }
      New-Item -ItemType Directory -Force $kepler | Out-Null
      # Held open until the end, and let go by Windows if this window is closed.
      try { $lock = [IO.File]::Open("$kepler\install.lock", 'OpenOrCreate', 'ReadWrite', 'None') } catch { throw 'another install is at work. Wait until it is through' }
      Undo-Swap; Remove-Work # one that was broken off
      New-Item -ItemType Directory $work | Out-Null

      # Which Kepler
      if ($env:KEPLER_FROM) { $version = $null; $from = $env:KEPLER_FROM }
      else {
        $version = $env:KEPLER_VERSION
        if (-not $version) {
          $ask = [Net.WebRequest]::Create("$repo/releases/latest"); $ask.AllowAutoRedirect = $false
          $answer = $ask.GetResponse(); $to = "$($answer.Headers['Location'])"; $answer.Close()
          if ($to -notmatch '/tag/v(\d+\.\d+\.\d+)$') { throw "GitHub did not say which version is the newest ($to)" }
          $version = $Matches[1]
        }
        $from = "$repo/archive/refs/tags/v$version.zip"
      }
      $have = if (Test-Path "$app\package.json") { (Get-Content -Raw "$app\package.json" | ConvertFrom-Json).version }
      if ($have -and $have -eq $version -and -not $env:KEPLER_VERSION) {
        Write-Entries # the last run may have ended before it came to them
        Write-Step "You have $have, the newest."; Write-Step "Open it from the Start menu, or: $kepler\kepler.cmd"; Write-Host ''; return
      }

      # Node.js, Kepler's own: which one the computer has does not matter, and it stays as it is
      $sums = Invoke-RestMethod "$nodeLine/SHASUMS256.txt"
      if ("$sums" -notmatch "(?m)^([0-9a-f]{64})  node-(v[\d.]+)-win-$arch\.zip\s*$") { throw 'nodejs.org did not list a Node.js for this Windows' }
      $sum = $Matches[1]; $nodeVersion = $Matches[2]; $nodeNew = $null
      if (-not (Test-Path "$node\node.exe") -or (& "$node\node.exe" --version) -ne $nodeVersion) {
        Write-Step "Getting Node.js $nodeVersion"
        Invoke-WebRequest -UseBasicParsing "$nodeLine/node-$nodeVersion-win-$arch.zip" -OutFile "$work\node.zip"
        if ((Get-FileHash "$work\node.zip" -Algorithm SHA256).Hash -ne $sum) { throw 'the Node.js that came down is not the one nodejs.org names. Try again later' }
        Push-Location $work; try { & $tar -xf node.zip; if ($LASTEXITCODE) { throw 'Node.js could not be unpacked' } } finally { Pop-Location }
        Remove-Item "$work\node.zip"
        $nodeNew = "$work\node-$nodeVersion-win-$arch"
      }
      $with = if ($nodeNew) { $nodeNew } else { $node }
      $npm = "$with\node_modules\npm\bin\npm-cli.js"

      # Kepler, put together beside the one that runs
      Write-Step "Getting Kepler $version"
      New-Item -ItemType Directory "$work\kepler" | Out-Null
      if (Test-Path -LiteralPath $from) { Copy-Item -LiteralPath $from "$work\kepler.archive" } else { Invoke-WebRequest -UseBasicParsing $from -OutFile "$work\kepler.archive" }
      Push-Location "$work\kepler"
      try {
        & $tar -xf ..\kepler.archive --strip-components 1
        if ($LASTEXITCODE -or -not (Test-Path 'server.js')) { throw 'Kepler could not be unpacked' }
        Remove-Item "$work\kepler.archive"
        Write-Step 'Getting its parts, about 400 MB: this takes a few minutes'
        $env:PATH = "$with;$env:PATH"; $env:npm_config_cache = "$work\cache"
        # In a company's network: Windows' certificates and proxy, which npm does not look at by itself.
        $env:NODE_USE_SYSTEM_CA = '1'
        if (-not $env:HTTPS_PROXY) {
          $registry = [uri]"$(& "$with\node.exe" $npm config get registry)"
          $proxy = [Net.WebRequest]::DefaultWebProxy.GetProxy($registry)
          if ($proxy -and "$proxy" -ne "$registry") { $env:HTTPS_PROXY = "$proxy" }
        }
        # A second try: a part that comes from GitHub (better-sqlite3) sometimes does not arrive.
        foreach ($try in 1, 2) { & "$with\node.exe" $npm ci --omit=dev --ignore-scripts=false --no-audit --no-fund --no-update-notifier --loglevel=error; if (-not $LASTEXITCODE) { break } }
        if ($LASTEXITCODE) { throw 'npm could not get all parts of Kepler; what it said stands above' }
        & "$with\node.exe" -e "new (require('better-sqlite3'))(':memory:').close()"
        if ($LASTEXITCODE) { throw 'Kepler came down, but its database does not run on this computer; why stands above' }
      } finally { Pop-Location }
      # The settings say it when there is a new version.
      $again = if ($env:KEPLER_HOME) { "`$env:KEPLER_HOME = '$($kepler.Replace("'", "''"))'; $line" } else { $line }
      [IO.File]::WriteAllText("$work\kepler\.installed", "$again`n")

      # The new one takes the old one's place, with what is yours.
      $stopped = Test-Path $app
      if ($stopped) { Stop-Kepler }
      if ($nodeNew) { if (Test-Path $node) { Move-Folder $node "$work\node.old" }; Move-Folder $nodeNew $node }
      if (Test-Path $app) {
        Move-Folder $app "$work\old"
        foreach ($own in $yours) { if (Test-Path -LiteralPath "$work\old\$own") { Move-Folder "$work\old\$own" "$work\kepler\$own" } }
      }
      Move-Folder "$work\kepler" $app
      $done = $true
    } catch {
      Write-Host "  That did not work: $($_.Exception.Message)" -ForegroundColor Red
      if ($lock) {
        try { Undo-Swap } catch { Write-Host "  $($_.Exception.Message)" -ForegroundColor Red }
        if (Test-Path "$app\server.js") { Write-Host "  The one you had is still there$(if ($stopped) { ', and may be off now' }): $kepler\kepler.cmd" }
      }
      Write-Host "  Help: $repo/issues"
    } finally {
      foreach ($name in $before.Keys) { [Environment]::SetEnvironmentVariable($name, $before[$name], 'Process') }
      if ($lock -and -not $done) { try { Remove-Work } catch { Write-Step "$($_.Exception.Message)" } }
    }
    if ($done) {
      Write-Entries
      $now = (Get-Content -Raw "$app\package.json" | ConvertFrom-Json).version
      Write-Host "  Kepler $now is installed." -ForegroundColor Green
      Write-Step "From now on you find it in the Start menu. It lives in $kepler"
      if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Write-Step 'There is no git on this computer. Kepler runs without it, but reads your repositories only with it: https://git-scm.com' }
      Write-Host ''
      $port = if ($env:PORT) { [int]$env:PORT } elseif ((Test-Path "$app\.env") -and "$(Get-Content -Raw "$app\.env")" -match '(?m)^\s*PORT\s*=\s*"?(\d+)') { [int]$Matches[1] } else { 8081 }
      $call = New-Object Net.Sockets.TcpClient
      $taken = try { $call.Connect('127.0.0.1', $port); $true } catch { $false } finally { $call.Close() }
      if ($taken) { Write-Step "Something else runs on port $port, another Kepler perhaps. End it, or write PORT=$($port + 1) into $app\.env; then open Kepler from the Start menu." }
      else { & "$node\node.exe" "$app\scripts\open-app.mjs" }
      # Last, with Kepler open already: a virus scanner makes minutes of it.
      if (Test-Path "$work\old") { Write-Step 'Clearing the old one away. You can go on in Kepler.' }
      try { Remove-Work } catch { Write-Step "$($_.Exception.Message)" }
    }
  } finally {
    if ($lock) { $lock.Dispose(); Remove-Item -LiteralPath "$kepler\install.lock" -Force -Confirm:$false -ErrorAction SilentlyContinue }
  }
}
