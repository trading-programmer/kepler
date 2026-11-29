import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { parseWorkNetworkTarget, probeWorkNetwork, headStatus, insideBy, answeredDespite } from "../../core/workNetwork.js";

test("what the owner types becomes a web address or a git remote", () => {
  assert.equal(parseWorkNetworkTarget(""), null);
  assert.deepEqual(parseWorkNetworkTarget("https://jira.example.com/status"), { kind: "http", url: "https://jira.example.com/status" });
  assert.deepEqual(parseWorkNetworkTarget("jira.example.com"), { kind: "http", url: "https://jira.example.com/" });
  assert.deepEqual(parseWorkNetworkTarget("intranet.example.com:8443/health"), { kind: "http", url: "https://intranet.example.com:8443/health" });
  assert.deepEqual(parseWorkNetworkTarget("git@git.example.com:team/infra.git"), { kind: "git", url: "git@git.example.com:team/infra.git" });
  assert.deepEqual(parseWorkNetworkTarget("ssh://git.example.com/team/infra.git"), { kind: "git", url: "ssh://git.example.com/team/infra.git" });
  for (const bad of ["--upload-pack=evil", "not an address", "localhost"]) assert.throws(() => parseWorkNetworkTarget(bad), { status: 400 }, bad);
});

test("a host's status counts as inside, except a gateway's 999; no answer as outside", async () => {
  for (const status of [200, 302, 401, 404, 503, 999]) {
    const server = http.createServer((req, res) => { res.writeHead(status); res.end(); });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const got = await headStatus(`http://127.0.0.1:${server.address().port}/`, 2000);
      assert.equal(got, status);
      assert.equal(insideBy(got), status !== 999, `status ${status}`);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }
  // Nothing listens on port 9 here: refused, so outside.
  assert.equal(await headStatus("http://127.0.0.1:9/", 2000), null);
  assert.equal(insideBy(null), false);
  assert.equal(insideBy(0), true, "an answer with an untrusted certificate");
});

test("a certificate this machine does not trust still means the host answered", () => {
  assert.equal(answeredDespite({ code: "SELF_SIGNED_CERT_IN_CHAIN" }), true);
  assert.equal(answeredDespite({ cause: { code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" } }), true);
  assert.equal(answeredDespite({ code: "ENOTFOUND" }), false);
  assert.equal(answeredDespite({ code: "ECONNREFUSED" }), false);
});

test("the probe asks the web or git, by the target's kind", async () => {
  const seen = [];
  const head = async (url) => { seen.push(["head", url]); return 401; };
  const git = async (url) => { seen.push(["git", url]); return false; };
  assert.equal(await probeWorkNetwork({ kind: "http", url: "https://jira.example.com/" }, 1000, { head, git }), true);
  assert.equal(await probeWorkNetwork({ kind: "git", url: "git@git.example.com:team/infra.git" }, 1000, { head, git }), false);
  assert.deepEqual(seen, [["head", "https://jira.example.com/"], ["git", "git@git.example.com:team/infra.git"]]);
});
