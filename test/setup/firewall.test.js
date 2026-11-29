// The Windows firewall check of the setup wizard's phone step (core/firewall.js): what its PowerShell found, judged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { firewallVerdict } from "../../core/firewall.js";

const found = { adapter: true, profile: "Private", firewallOn: true, localRules: "True", rule: false, nodeRule: false };

test("the phone gets through when our rule or Node.js's covers Tailscale's network, or the firewall is off there", () => {
  assert.deepEqual(firewallVerdict(found), { adapter: true, profile: "Private", allowed: false, policyBlocks: false, rule: false });
  assert.equal(firewallVerdict({ ...found, rule: true }).allowed, true);
  assert.equal(firewallVerdict({ ...found, nodeRule: true }).allowed, true);
  assert.equal(firewallVerdict({ ...found, firewallOn: false }).allowed, true);
});

test("a policy that forbids local rules makes them count for nothing; no Tailscale adapter, nothing to judge", () => {
  assert.deepEqual(firewallVerdict({ ...found, localRules: "False", rule: true }), { adapter: true, profile: "Private", allowed: false, policyBlocks: true, rule: true });
  assert.equal(firewallVerdict({ ...found, localRules: "NotConfigured", nodeRule: true }).allowed, true);
  assert.deepEqual(firewallVerdict({ adapter: false }), { adapter: false, allowed: false, policyBlocks: false, rule: false });
});

test("PowerShell's errors as CLIXML read as one line of text", async () => {
  const { errorText } = await import("../../core/firewall.js");
  const clixml = '#< CLIXML\r\n<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04"><S S="Error">Start-Process : This command cannot be run due to the error: The operation was canceled by the user._x000D__x000A_</S><S S="Error">At line:1 char:1_x000D__x000A_</S></Objs>';
  assert.equal(errorText(clixml), "Start-Process : This command cannot be run due to the error: The operation was canceled by the user. At line:1 char:1");
  assert.equal(errorText("plain failure\nsecond line"), "plain failure");
});
