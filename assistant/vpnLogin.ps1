# One VPN login through FortiClient's own window (assistant/vpn.js runs it): its "SAML Login" pressed over MSAA — the
# free FortiClient VPN has no API for an SSL-VPN tunnel and no "always up" —, then the identity provider's password page
# filled from the Windows Credential Manager, and a push confirmation the provider may ask for left to the owner's phone.
# FortiClient builds the tunnel itself.
#
# FortiClient's Electron answers MSAA only when started with --force-renderer-accessibility: a window of it without
# the buttons is started again so (the tunnel is down by then: nothing is cut). Prints one JSON line per step
# ({ step }) and ends with { done: up | timeout | closed | no-password | rejected | error, detail }. Never prints a
# field's value; the password goes from the store straight into the password field, nowhere else.
#
#   -Connection     the VPN connection's name as FortiClient lists it: the login starts only while it is selected
#                   (empty: whichever is selected)
#   -Credential     the generic credential holding the password (cmdkey /generic:<name> /user:<sign-in name> /pass)
#   -SignInButton   a regular expression for the password page's sign-in button
param(
  [int]$TimeoutSeconds = 300,
  [string]$Credential = 'kepler-vpn',
  [string]$Exe = 'C:\Program Files\Fortinet\FortiClient\FortiClient.exe',
  [string]$SignInButton = '(?i)^(log ?in|sign ?in|verify|submit)$',
  [string]$Connection = ''
)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using Accessibility;
public static class Fct {
  [DllImport("oleacc.dll")] static extern int AccessibleObjectFromWindow(IntPtr hwnd, uint id, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out object obj);
  [DllImport("oleacc.dll")] static extern int AccessibleChildren(IAccessible parent, int start, int count, [Out] object[] children, out int got);
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr p, EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct CREDENTIAL {
    public uint Flags; public uint Type; public string TargetName; public string Comment; public long LastWritten;
    public uint CredentialBlobSize; public IntPtr CredentialBlob; public uint Persist; public uint AttributeCount;
    public IntPtr Attributes; public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CredRead(string target, uint type, uint flags, out IntPtr cred);
  [DllImport("advapi32.dll")] static extern void CredFree(IntPtr cred);

  const int DOC = 15, TEXT = 41, EDIT = 42, BUTTON = 43;
  const int PROTECTED = 0x20000000;
  class Node { public IAccessible Acc; public int Role; public int State; public string Name; }

  static string Cls(IntPtr h) { var s = new StringBuilder(256); GetClassName(h, s, 256); return s.ToString(); }
  // The visible windows of these processes Chromium draws (FortiClient's main window, its SAML login window).
  public static List<IntPtr> Windows(uint[] pids) {
    var want = new HashSet<uint>(pids); var list = new List<IntPtr>();
    EnumWindows((h, l) => { uint pid; GetWindowThreadProcessId(h, out pid); if (want.Contains(pid) && IsWindowVisible(h) && Cls(h) == "Chrome_WidgetWin_1") list.Add(h); return true; }, IntPtr.Zero);
    return list;
  }
  static IAccessible Root(IntPtr top) {
    IntPtr r = IntPtr.Zero;
    EnumChildWindows(top, (h, l) => { if (Cls(h) == "Chrome_RenderWidgetHostHWND") { r = h; return false; } return true; }, IntPtr.Zero);
    Guid g = new Guid("618736E0-3C3D-11CF-810C-00AA00389B71"); object o;
    AccessibleObjectFromWindow(r == IntPtr.Zero ? top : r, 0xFFFFFFFC, ref g, out o);
    return o as IAccessible;
  }
  static void Walk(IAccessible a, int depth, List<Node> into) {
    if (a == null || depth > 40) return;
    int n = 0; try { n = a.accChildCount; } catch {}
    if (n <= 0) return;
    var kids = new object[n]; int got;
    if (AccessibleChildren(a, 0, n, kids, out got) != 0) return;
    for (int i = 0; i < got; i++) {
      var c = kids[i] as IAccessible; if (c == null) continue;
      var node = new Node { Acc = c };
      try { node.Name = c.get_accName(0); } catch {}
      try { node.Role = Convert.ToInt32(c.get_accRole(0)); } catch {}
      try { node.State = Convert.ToInt32(c.get_accState(0)); } catch {}
      into.Add(node);
      Walk(c, depth + 1, into);
    }
  }
  static List<Node> Nodes(IntPtr top) { var l = new List<Node>(); Walk(Root(top), 0, l); return l; }
  static Node Button(List<Node> nodes, string pattern) {
    foreach (var n in nodes) if (n.Role == BUTTON && n.Name != null && Regex.IsMatch(n.Name, pattern)) return n;
    return null;
  }
  // What a page shows, for the log when it is not one this knows: its texts and buttons, never an edit field's value.
  public static string[] Describe(IntPtr top) {
    var o = new List<string>();
    foreach (var n in Nodes(top)) {
      if (string.IsNullOrEmpty(n.Name)) continue;
      if (n.Role == TEXT) o.Add(n.Name); else if (n.Role == BUTTON) o.Add("[" + n.Name + "]"); else if (n.Role == EDIT) o.Add("<" + n.Name + ">");
      if (o.Count >= 16) break;
    }
    return o.ToArray();
  }
  public static bool Has(IntPtr top, string buttonPattern) { return Button(Nodes(top), buttonPattern) != null; }
  // Whether the window shows this text: a node's name, or its value (a selection box shows its choice as its value).
  public static bool Shows(IntPtr top, string text) {
    foreach (var n in Nodes(top)) {
      string v = null; try { v = n.Acc.get_accValue(0); } catch {}
      if (string.Equals((n.Name ?? "").Trim(), text, StringComparison.OrdinalIgnoreCase) || string.Equals((v ?? "").Trim(), text, StringComparison.OrdinalIgnoreCase)) return true;
    }
    return false;
  }
  public static bool Press(IntPtr top, string buttonPattern) {
    var b = Button(Nodes(top), buttonPattern);
    if (b == null) return false;
    b.Acc.accDoDefaultAction(0);
    return true;
  }
  public static bool IsPasswordPage(IntPtr top, string signIn) {
    var nodes = Nodes(top);
    bool field = false; foreach (var n in nodes) if (n.Role == EDIT && (n.State & PROTECTED) != 0) field = true;
    return field && Button(nodes, signIn) != null;
  }
  // The password from the credential store into the page's password field, and its sign-in button: 1 done, -1 no such
  // credential.
  public static int SignIn(IntPtr top, string target, string signIn) {
    IntPtr p;
    if (!CredRead(target, 1, 0, out p)) return -1;
    try {
      var c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
      var nodes = Nodes(top);
      Node field = null; foreach (var n in nodes) if (n.Role == EDIT && (n.State & PROTECTED) != 0) { field = n; break; }
      var login = Button(nodes, signIn);
      if (field == null || login == null) return 0;
      field.Acc.set_accValue(0, Marshal.PtrToStringUni(c.CredentialBlob, (int)c.CredentialBlobSize / 2));
      login.Acc.accDoDefaultAction(0);
      return 1;
    } finally { CredFree(p); }
  }
}
"@ -ReferencedAssemblies Accessibility

function Say($o) { [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress)); [Console]::Out.Flush() }
function Done($done, $detail) { Say @{ done = $done; detail = $detail }; exit 0 }
function TunnelUp {
  [bool]([Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object { $_.Description -match 'Fortinet SSL VPN' -and $_.OperationalStatus -eq 'Up' })
}
function Pids { [uint32[]]@(Get-Process FortiClient -ErrorAction SilentlyContinue | ForEach-Object { [uint32]$_.Id }) }
function MainWindow { (Get-Process FortiClient -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -eq 'FortiClient' } | Select-Object -First 1).MainWindowHandle }
# FortiClient's window with its buttons readable: one that shows "SAML Login" (or "Disconnect": it is connected).
function ReadyWindow([int]$seconds) {
  for ($i = 0; $i -lt $seconds; $i++) {
    $w = MainWindow
    if ($w -and [Fct]::Has($w, '^(SAML Login|Disconnect)$')) { return $w }
    Start-Sleep -Seconds 1
  }
  return $null
}
function StartGui {
  Get-Process FortiClient -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { [void]$_.CloseMainWindow() }
  for ($i = 0; $i -lt 10 -and (Get-Process FortiClient -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 500 }
  Get-Process FortiClient -ErrorAction SilentlyContinue | Stop-Process -Force
  # Started from its own folder: from elsewhere its main process dies at once.
  Start-Process $Exe -ArgumentList '--force-renderer-accessibility' -WorkingDirectory (Split-Path $Exe)
}

if (TunnelUp) { Done 'up' 'already connected' }
if (-not (Test-Path $Exe)) { Done 'error' "no FortiClient at $Exe" }
$main = ReadyWindow 3
if (-not $main) { Say @{ step = 'gui' }; StartGui; $main = ReadyWindow 30 }
if (-not $main) { Done 'error' 'FortiClient shows no SAML Login button' }
if ($Connection -and -not [Fct]::Shows($main, $Connection)) { Done 'error' "FortiClient has another VPN connection selected: select '$Connection' there once" }
if (-not [Fct]::Press($main, '^SAML Login$')) { Done 'error' 'SAML Login could not be pressed' }
Say @{ step = 'clicked' }

$deadline = (Get-Date).AddSeconds($TimeoutSeconds)
$signedAt = $null; $seenLogin = $false; $described = @{}
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Seconds 2
  if (TunnelUp) { Done 'up' $(if ($signedAt) { 'signed in' } else { 'the session was still valid' }) }
  $login = [Fct]::Windows((Pids)) | Where-Object { $_ -ne $main } | Select-Object -First 1
  if (-not $login) { if ($seenLogin) { Done 'closed' 'the login window closed without a tunnel' }; continue }
  $seenLogin = $true
  if ([Fct]::IsPasswordPage($login, $SignInButton)) {
    # Once per run: the page again after it was sent is a wrong password — not tried twice (providers lock accounts).
    if ($signedAt) { if (((Get-Date) - $signedAt).TotalSeconds -gt 15) { Done 'rejected' 'the password page came back after signing in' }; continue }
    $r = [Fct]::SignIn($login, $Credential, $SignInButton)
    if ($r -eq -1) { Done 'no-password' "no credential '$Credential' in the Windows credential store" }
    if ($r -eq 1) { $signedAt = Get-Date; Say @{ step = 'password' } }
    continue
  }
  $page = [Fct]::Describe($login)
  $key = $page -join '|'
  if ($page.Count -and -not $described.ContainsKey($key)) { $described[$key] = 1; Say @{ step = 'page'; page = $page } }
}
# Given up: FortiClient's own login cancelled, so its window is ready for the next one.
[void][Fct]::Press($main, '^Cancel$')
Done 'timeout' "no tunnel within $TimeoutSeconds s"
