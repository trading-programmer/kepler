' Starts the Kepler tray (scripts\tray.ps1) without a console window: the logon task from install-autostart.ps1 runs
' it; argument 1 = node.exe, which the tray runs Kepler with; argument 2 = Kepler's port.
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
node = "node"
If WScript.Arguments.Count > 0 Then node = WScript.Arguments(0)
port = ""
If WScript.Arguments.Count > 1 Then port = " -Port " & WScript.Arguments(1)
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = root
sh.Run "powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & root & "\scripts\tray.ps1"" -Node """ & node & """" & port, 0, False
