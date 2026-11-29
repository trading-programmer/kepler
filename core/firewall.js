// The Windows firewall and Kepler over Tailscale: whether the phone gets through to Kepler's port on the Tailscale
// adapter, and a rule that lets it (the setup wizard's phone step). Windows only; elsewhere there is nothing to check.
//
// A Tailscale adapter is in a network category of its own (often Private), and the rule Windows made when Node.js first
// listened often covers only the categories ticked in its dialog then. Creating a rule needs an administrator: Windows
// asks (UAC) on the owner's screen.

import { execFile } from "node:child_process";

const ruleName = (port) => `Kepler (port ${port}) over Tailscale`;

// PowerShell writes its errors as CLIXML when stderr is no console: their text, in one line.
export function errorText(stderr) {
  const s = String(stderr ?? "");
  if (!s.startsWith("#< CLIXML")) return s.trim().split(/\r?\n/)[0];
  const decode = (x) => x.replace(/_x000D__x000A_/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
  return [...s.matchAll(/<S S="Error">([^<]*)<\/S>/g)].map((m) => decode(m[1])).join(" ").replace(/\s+/g, " ").trim().slice(0, 300);
}

// PowerShell, its script passed encoded (no quoting through cmd or Start-Process); stdout's text.
function powershell(script, { timeout = 20_000 } = {}) {
  const encoded = Buffer.from(`$ProgressPreference = 'SilentlyContinue'\n${script}`, "utf16le").toString("base64");
  return new Promise((resolve, reject) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], { timeout, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(new Error(errorText(stderr) || (err.killed ? "PowerShell took too long" : err.message)), { stderr: String(stderr) }));
      else resolve(String(stdout).trim());
    });
  });
}

const ADAPTER = "$ad = Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object { $_.InterfaceDescription -like 'Tailscale*' } | Select-Object -First 1";

// The rules through the firewall's COM API (HNetCfg.FwPolicy2): Get-NetFirewallApplicationFilter reads every filter and
// took over 20 s on a managed PC. Profile bits: Domain 1, Private 2, Public 4.
function checkScript(port) {
  return `$ErrorActionPreference = 'Stop'
${ADAPTER}
if (-not $ad) { '{"adapter":false}'; exit 0 }
$category = [string](Get-NetConnectionProfile -InterfaceAlias $ad.Name -ErrorAction SilentlyContinue).NetworkCategory
$profileName = switch ($category) { 'DomainAuthenticated' { 'Domain' } 'Private' { 'Private' } default { 'Public' } }
$bit = @{ Domain = 1; Private = 2; Public = 4 }[$profileName]
$active = Get-NetFirewallProfile -PolicyStore ActiveStore -Name $profileName
$node = (Get-Process -Id ${process.pid}).Path
$rules = @((New-Object -ComObject HNetCfg.FwPolicy2).Rules | Where-Object { $_.Enabled -and $_.Direction -eq 1 -and $_.Action -eq 1 -and ($_.Profiles -band $bit) })
$rule = @($rules | Where-Object { $_.Name -eq '${ruleName(port)}' }).Count -gt 0
$nodeRule = @($rules | Where-Object { $_.ApplicationName -eq $node }).Count -gt 0
[pscustomobject]@{ adapter = $true; profile = $profileName; firewallOn = ([string]$active.Enabled -eq 'True'); localRules = [string]$active.AllowLocalFirewallRules; rule = $rule; nodeRule = $nodeRule } | ConvertTo-Json -Compress`;
}

// What the check found → { adapter, profile, allowed, policyBlocks, rule }. A policy that forbids local rules makes
// both ours and the one Windows made for Node.js count for nothing.
export function firewallVerdict(raw) {
  if (!raw.adapter) return { adapter: false, allowed: false, policyBlocks: false, rule: false };
  const policyBlocks = raw.firewallOn && raw.localRules === "False";
  return {
    adapter: true,
    profile: raw.profile,
    allowed: !raw.firewallOn || (!policyBlocks && (raw.rule || raw.nodeRule)),
    policyBlocks,
    rule: raw.rule,
  };
}

// null where there is no Windows firewall to ask.
export async function firewallState(port) {
  if (process.platform !== "win32") return null;
  return firewallVerdict(JSON.parse(await powershell(checkScript(port), { timeout: 45_000 })));
}

// Creates the rule (TCP, Kepler's port, inbound, the Tailscale adapter only) in an elevated PowerShell, after Windows
// asked the owner; then checks again. Declined: an error with declined: true.
export async function allowThroughFirewall(port) {
  if (process.platform !== "win32") throw Object.assign(new Error("only Windows has this firewall"), { status: 400 });
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`no port: ${port}`);
  const create = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
${ADAPTER}
if (-not $ad) { exit 3 }
New-NetFirewallRule -DisplayName '${ruleName(port)}' -Direction Inbound -Action Allow -Protocol TCP -LocalPort ${port} -InterfaceAlias $ad.Name | Out-Null`;
  const elevated = Buffer.from(create, "utf16le").toString("base64");
  try {
    const out = await powershell(`$p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile -NonInteractive -EncodedCommand ${elevated}'
$p.ExitCode`, { timeout: 180_000 });
    const code = Number(out.split(/\r?\n/).pop());
    if (code === 3) throw Object.assign(new Error("no Tailscale adapter on this computer"), { status: 409 });
    if (code !== 0) throw new Error(`creating the firewall rule failed (exit ${code})`);
  } catch (e) {
    if (/cancel/i.test(e.stderr ?? e.message)) throw Object.assign(new Error("Windows asked for administrator rights and that was declined"), { status: 409, declined: true });
    throw e;
  }
  return firewallState(port);
}
