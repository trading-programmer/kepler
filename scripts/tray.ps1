# Kepler in the tray: the logon task from scripts\install-autostart.ps1 starts this, hidden (scripts\run-hidden.vbs). It
# runs Kepler — scripts\supervise.js, which keeps the server and, where SoX is, the voice companion alive — and starts
# the supervisor again when it ends (a crash, a console's Kepler that answered first and has gone since). Restart (its
# menu, the orbit's settings) renews the tray too. Its icon: Kepler's while the server answers, with an amber dot while
# it starts, grey while it is down. Right-click: Open orbit (also a double-click), Show logs (today's log, live), Open
# setup, Restart Kepler, Quit Kepler. One tray per user.
#
#   powershell -STA -File scripts\tray.ps1 -Node <node.exe> [-Port <port>]
param([string]$Node = 'node', [int]$Port = 0)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
# An error in a click or a timer is logged and the tray goes on: unhandled, .NET shows its dialog over the desktop and
# the tray stands still behind it. Set before the first control.
[System.Windows.Forms.Application]::SetUnhandledExceptionMode([System.Windows.Forms.UnhandledExceptionMode]::CatchException)

$root = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $root 'logs'
$port = if ($Port) { $Port } elseif ($env:PORT) { [int]$env:PORT } else { 8081 }
# The supervisor and the server it starts take it from here.
$env:PORT = "$port"

$mutex = New-Object System.Threading.Mutex($false, 'Local\KeplerTray')
if (-not $mutex.WaitOne(0)) { return }

# A line in today's log beside the supervisor's: opened to append with every share mode (Add-Content wants the file to
# itself, and node has it open), tried a few times; a line that does not get in is lost, the tray goes on.
function Write-TrayLog([string]$line) {
  $file = Join-Path $logDir "server-$((Get-Date).ToUniversalTime().ToString('yyyy-MM-dd')).log"
  $bytes = [System.Text.Encoding]::UTF8.GetBytes("$((Get-Date).ToUniversalTime().ToString('o')) [tray] $line`n")
  for ($i = 0; $i -lt 5; $i++) {
    try {
      $fs = [System.IO.File]::Open($file, [System.IO.FileMode]::Append, [System.IO.FileAccess]::Write, [System.IO.FileShare]'ReadWrite, Delete')
      try { $fs.Write($bytes, 0, $bytes.Length) } finally { $fs.Dispose() }
      return
    } catch { Start-Sleep -Milliseconds 40 }
  }
}

# ── the icon: Kepler's (assets\icon\kepler.ico) while the server answers, with an amber dot while it starts, grey
# while it is down ──
# Its 32 px frame, read as the PNG it is: every frame of kepler.ico is one, which System.Drawing's Icon reads as noise.
function Read-IcoFrame([string]$file, [int]$size) {
  $b = [System.IO.File]::ReadAllBytes($file)
  for ($i = 0; $i -lt [BitConverter]::ToUInt16($b, 4); $i++) {
    $e = 6 + 16 * $i
    if (($(if ($b[$e] -eq 0) { 256 } else { $b[$e] })) -ne $size) { continue }
    $len = [BitConverter]::ToInt32($b, $e + 8); $off = [BitConverter]::ToInt32($b, $e + 12)
    return [System.Drawing.Image]::FromStream((New-Object System.IO.MemoryStream(, [byte[]]$b[$off..($off + $len - 1)])))
  }
  throw "no $size px frame in $file"
}
$base = Read-IcoFrame (Join-Path $root 'assets\icon\kepler.ico') 32
function New-StateIcon([string]$dot, [switch]$Grey) {
  $bmp = New-Object System.Drawing.Bitmap 32, 32
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  if ($Grey) {
    $m = New-Object System.Drawing.Imaging.ColorMatrix(, [single[][]]@(
      [single[]]@(0.3, 0.3, 0.3, 0, 0), [single[]]@(0.59, 0.59, 0.59, 0, 0), [single[]]@(0.11, 0.11, 0.11, 0, 0),
      [single[]]@(0, 0, 0, 0.55, 0), [single[]]@(0, 0, 0, 0, 1)))
    $attr = New-Object System.Drawing.Imaging.ImageAttributes
    $attr.SetColorMatrix($m)
    $g.DrawImage($base, (New-Object System.Drawing.Rectangle(0, 0, 32, 32)), 0, 0, 32, 32, [System.Drawing.GraphicsUnit]::Pixel, $attr)
  } else { $g.DrawImage($base, 0, 0, 32, 32) }
  if ($dot) {
    $g.FillEllipse((New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(11, 15, 23))), 18, 18, 14, 14)
    $g.FillEllipse((New-Object System.Drawing.SolidBrush([System.Drawing.ColorTranslator]::FromHtml($dot))), 20, 20, 10, 10)
  }
  $g.Dispose()
  [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
}
$icons = @{ up = New-StateIcon; starting = New-StateIcon '#FFB86B'; down = New-StateIcon -Grey }
[System.Windows.Forms.Application]::add_ThreadException({ param($s, $e) Write-TrayLog "error: $($e.Exception.Message)" })
$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = $icons.starting
$tray.Text = 'Kepler: starting'
$tray.Visible = $true

# ── Kepler: the supervisor, started again when it ends — 2 s, then twice as long each time up to a minute, from 2 s
# again once it ran 5 minutes ──
$script:proc = $null; $script:quitting = $false; $script:backoff = 2; $script:startedAt = Get-Date; $script:nextStart = $null
function Start-Kepler {
  $script:startedAt = Get-Date
  $script:proc = Start-Process -FilePath $Node -ArgumentList "`"$root\scripts\supervise.js`" --parent $PID" -WorkingDirectory $root -WindowStyle Hidden -PassThru
}
# Every Kepler, a console's too (scripts\stop.js --any).
function Stop-Kepler {
  $script:proc = $null
  $script:nextStart = $null
  & $Node (Join-Path $root 'scripts\stop.js') --any | Out-Null
}
function Test-Up {
  try {
    $req = [System.Net.WebRequest]::Create("http://127.0.0.1:$port/api/state")
    $req.Timeout = 800
    $res = $req.GetResponse()
    $ok = [int]$res.StatusCode -eq 200
    $res.Close()
    return $ok
  } catch { return $false }
}
function Show-State {
  $up = Test-Up
  if ($up -and $script:proc) { $tray.Icon = $icons.up; $tray.Text = 'Kepler: running' }
  elseif ($up) { $tray.Icon = $icons.up; $tray.Text = 'Kepler: running in a console' }
  elseif ($script:proc -or $script:nextStart) { $tray.Icon = $icons.starting; $tray.Text = 'Kepler: starting' }
  else { $tray.Icon = $icons.down; $tray.Text = 'Kepler: stopped' }
}
$watch = New-Object System.Windows.Forms.Timer
$watch.Interval = 2000
$watch.Add_Tick({
  try {
    if ($script:quitting) { return }
    if ($script:proc -and $script:proc.HasExited) {
      if (((Get-Date) - $script:startedAt).TotalMinutes -gt 5) { $script:backoff = 2 }
      $script:nextStart = (Get-Date).AddSeconds($script:backoff)
      $script:backoff = [Math]::Min($script:backoff * 2, 60)
      $script:proc = $null
    }
    if (-not $script:proc -and $script:nextStart -and (Get-Date) -ge $script:nextStart) { $script:nextStart = $null; Start-Kepler }
    Show-State
  } catch { Write-TrayLog "watch: $($_.Exception.Message)" }
})

# ── the logs: today's file (scripts\supervise.js and the console's runner write it), live; ERR lines red, WARN yellow,
# the HTTP lines dim, the supervisor amber, the voice companion violet ──
$script:form = $null; $script:box = $null; $script:reader = $null; $script:readerDay = $null; $script:carry = ''
$colors = @{
  text = [System.Drawing.Color]::FromArgb(214, 222, 238); err = [System.Drawing.Color]::FromArgb(255, 120, 120); warn = [System.Drawing.Color]::FromArgb(236, 202, 96)
  http = [System.Drawing.Color]::FromArgb(110, 122, 148); sup = [System.Drawing.Color]::FromArgb(255, 184, 107)
  voice = [System.Drawing.Color]::FromArgb(197, 156, 255); time = [System.Drawing.Color]::FromArgb(90, 100, 124)
}
function Read-NewLog {
  $day = (Get-Date).ToUniversalTime().ToString('yyyy-MM-dd')
  if ($day -ne $script:readerDay) {
    $file = Join-Path $logDir "server-$day.log"
    if (-not (Test-Path $file)) { return '' }
    if ($script:reader) { $script:reader.Dispose() }
    $fs = [System.IO.File]::Open($file, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]'ReadWrite, Delete')
    $cut = $fs.Length -gt 400KB
    if ($cut) { [void]$fs.Seek(-400KB, [System.IO.SeekOrigin]::End) }
    $script:reader = New-Object System.IO.StreamReader($fs, [System.Text.Encoding]::UTF8)
    $script:readerDay = $day
    $script:carry = ''
    if ($cut) { [void]$script:reader.ReadLine() } # a line cut in two
  }
  return $script:reader.ReadToEnd()
}
function Add-LogText([string]$text) {
  if (-not $text) { return }
  $parts = ($script:carry + $text) -split "`n"
  $script:carry = $parts[-1]
  if ($parts.Count -lt 2) { return } # no whole line yet
  $box = $script:box
  $box.SuspendLayout()
  foreach ($l in $parts[0..($parts.Count - 2)]) {
    $l = $l.TrimEnd("`r")
    $time = ''
    if ($l -match '^(\d{4}-\d\d-\d\dT[\d:.]+Z) (.*)$') { $time = ([DateTime]::Parse($Matches[1])).ToLocalTime().ToString('HH:mm:ss') + ' '; $l = $Matches[2] }
    # By the line's level, not its words (a line saying "0 failed" is no error): ERR red, WARN yellow.
    $color = if ($l -match '\] ERR ') { $colors.err } elseif ($l -match '\] WARN ') { $colors.warn } elseif ($l -match '\[http\]') { $colors.http } elseif ($l -match '^\[(supervisor|tray|runner)\]') { $colors.sup } elseif ($l -match '^\[voice') { $colors.voice } else { $colors.text }
    $box.SelectionStart = $box.TextLength; $box.SelectionLength = 0; $box.SelectionColor = $colors.time
    $box.AppendText($time)
    $box.SelectionColor = $color
    $box.AppendText("$l`n")
  }
  # The last 5,000 lines are enough to read back.
  if ($box.Lines.Count -gt 6000) {
    $box.ReadOnly = $false
    $box.Select(0, $box.GetFirstCharIndexFromLine($box.Lines.Count - 5000))
    $box.SelectedText = ''
    $box.ReadOnly = $true
  }
  $box.SelectionStart = $box.TextLength
  $box.ScrollToCaret()
  $box.ResumeLayout()
}
$tail = New-Object System.Windows.Forms.Timer
$tail.Interval = 700
$tail.Add_Tick({ try { Add-LogText (Read-NewLog) } catch { Write-TrayLog "logs: $($_.Exception.Message)" } })
function Show-Logs {
  if (-not $script:form) {
    $f = New-Object System.Windows.Forms.Form
    $f.Text = 'Kepler: logs'
    $f.Size = New-Object System.Drawing.Size(1200, 720)
    $f.StartPosition = 'CenterScreen'
    $f.Icon = $icons.up
    $f.BackColor = [System.Drawing.Color]::FromArgb(11, 15, 23)
    $b = New-Object System.Windows.Forms.RichTextBox
    $b.Dock = 'Fill'; $b.ReadOnly = $true; $b.WordWrap = $false; $b.DetectUrls = $false; $b.BorderStyle = 'None'
    $b.BackColor = [System.Drawing.Color]::FromArgb(11, 15, 23); $b.ForeColor = $colors.text
    $b.Font = New-Object System.Drawing.Font('Consolas', 9.5)
    $f.Controls.Add($b)
    # Closed, it hides; the tail rests until it shows again.
    $f.Add_FormClosing({ param($s, $e) if (-not $script:quitting) { $e.Cancel = $true; $script:form.Hide(); $tail.Stop() } })
    $script:form = $f; $script:box = $b
    Add-LogText (Read-NewLog)
  }
  $tail.Start()
  $script:form.Show()
  $script:form.WindowState = 'Normal'
  $script:form.Activate()
}

# ── the menu ──
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$openItem = $menu.Items.Add('Open orbit')
$openItem.Font = New-Object System.Drawing.Font($openItem.Font, [System.Drawing.FontStyle]::Bold)
$oneItem = $menu.Items.Add('Open Kepler One')
$showItem = $menu.Items.Add('Show logs')
$setupItem = $menu.Items.Add('Open setup')
$restartItem = $menu.Items.Add('Restart Kepler')
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
$quitItem = $menu.Items.Add('Quit Kepler')
$tray.ContextMenuStrip = $menu
# The orbit in a window of its own (scripts\open-app.mjs: Chrome's app mode, else Edge, else the browser) — also on a
# double-click.
function Open-Orbit([string]$Page = '') { Start-Process -FilePath $Node -ArgumentList "`"$root\scripts\open-app.mjs`" $Page" -WorkingDirectory $root -WindowStyle Hidden }
$openItem.Add_Click({ Open-Orbit })
# Kepler One, the big screen led by voice (assistant\one\): the same line opens it and closes it. What is missing for it (a voice,
# a screen) the orbit asks for.
function Invoke-One([string]$Path, [string]$Method = 'Post') { Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/one$Path" -Method $Method -TimeoutSec $(if ($Method -eq 'Get') { 1 } else { 4 }) }
$menu.Add_Opening({ try { $oneItem.Text = if ((Invoke-One '' 'Get').state -eq 'off') { 'Open Kepler One' } else { 'Close Kepler One' }; $oneItem.Enabled = $true } catch { $oneItem.Text = 'Open Kepler One'; $oneItem.Enabled = $false } })
$oneItem.Add_Click({
  try {
    $now = Invoke-One '' 'Get'
    if ($now.state -ne 'off') { [void](Invoke-One '/close') } elseif ($now.needs) { Open-Orbit '/orbit' } else { [void](Invoke-One '/open') }
  } catch { Write-TrayLog "Kepler One: $($_.Exception.Message)" }
})
$setupItem.Add_Click({ Open-Orbit '/setup' })
$showItem.Add_Click({ Show-Logs })
$tray.Add_DoubleClick({ Open-Orbit })
$restartItem.Add_Click({
  try {
    $tray.Icon = $icons.starting; $tray.Text = 'Kepler: restarting'
    Write-TrayLog 'restart (tray)'
    # Tray and Kepler afresh (install-autostart.ps1 -Restart ends this tray, Kepler, and starts the logon task): the
    # tray's own code too, not only the server's.
    Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -ArgumentList "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$root\scripts\install-autostart.ps1`" -Restart"
  } catch { Write-TrayLog "restart: $($_.Exception.Message)" }
})
$quitItem.Add_Click({
  $script:quitting = $true
  $watch.Stop(); $tail.Stop()
  Write-TrayLog 'quit (tray)'
  try { Stop-Kepler } catch { Write-TrayLog "quit: $($_.Exception.Message)" }
  $tray.Visible = $false
  $tray.Dispose()
  if ($script:form) { $script:form.Close() }
  [System.Windows.Forms.Application]::Exit()
})

Write-TrayLog "up (pid $PID)"
Start-Kepler
$watch.Start()
[System.Windows.Forms.Application]::Run()
$mutex.ReleaseMutex()
