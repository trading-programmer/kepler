// The optional work-network check (config workNetwork.check): an address that only answers inside the company VPN.
// A web address counts as reachable on any HTTP answer (401, 404 and even a certificate this machine does not trust: the
// host answered), except a gateway's 999, which some company gateways send from outside the VPN instead of the page. A git remote (git@…, ssh://…, git://…, or a local
// path in tests) counts when `git ls-remote` succeeds. A bare host name is taken as https://.

import http from "node:http";
import https from "node:https";
import { execFile as execFileCb } from "node:child_process";
import { promisify } from "node:util";

const execFile = promisify(execFileCb);

// Errors that still prove the host answered: the TLS handshake happened, only its certificate is not trusted here
// (company CAs often are not).
const CERT_ERRORS = new Set([
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "SELF_SIGNED_CERT_IN_CHAIN", "DEPTH_ZERO_SELF_SIGNED_CERT", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "CERT_HAS_EXPIRED", "ERR_TLS_CERT_ALTNAME_INVALID", "CERT_UNTRUSTED",
]);
export const answeredDespite = (error) => CERT_ERRORS.has(error?.code ?? error?.cause?.code);

// Statuses a gateway answers with from outside the VPN: the host is not really reached.
export const OUTSIDE_STATUSES = new Set([999]);

const invalid = (why) => Object.assign(new Error(why), { status: 400 });

// { kind: "http" | "git", url } for what the owner typed, null for nothing; throws on what cannot be an address.
export function parseWorkNetworkTarget(value) {
  const v = String(value ?? "").trim();
  if (!v) return null;
  if (v.length > 500 || /\s/.test(v) || v.startsWith("-")) throw invalid("The work-network check is not an address");
  if (/^https?:\/\//i.test(v)) {
    try { return { kind: "http", url: new URL(v).toString() }; } catch { throw invalid("The work-network check is not a valid web address"); }
  }
  if (/^(ssh|git):\/\//i.test(v) || /^[\w.-]+@[\w.-]+:/.test(v)) return { kind: "git", url: v };
  if (/^[a-z0-9.-]+(:\d{1,5})?(\/\S*)?$/i.test(v) && v.includes(".")) return { kind: "http", url: new URL(`https://${v}`).toString() };
  throw invalid("The work-network check must be a web address (https://…), a host name or a git remote");
}

// One HEAD request: the status the host answered with, 0 for an answer with a certificate not trusted here, or null for
// no answer. Node's http takes every status code (fetch only 200–599).
export function headStatus(url, timeoutMs) {
  return new Promise((resolve) => {
    const u = new URL(url);
    const req = (u.protocol === "http:" ? http : https).request(u, { method: "HEAD", timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("timeout", () => req.destroy(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })));
    req.on("error", (e) => resolve(answeredDespite(e) ? 0 : null));
    req.end();
  });
}

const runGit = (url, timeout) => execFile("git", ["ls-remote", "--quiet", url, "HEAD"], {
  timeout,
  windowsHide: true,
  env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
}).then(() => true, () => false);

// Whether a status means the work network is reachable.
export const insideBy = (status) => status !== null && !OUTSIDE_STATUSES.has(status);

// Whether the target answers now. head and git: a test's own.
export async function probeWorkNetwork(target, timeoutMs, { head = headStatus, git = runGit } = {}) {
  return target.kind === "git" ? git(target.url, timeoutMs) : insideBy(await head(target.url, timeoutMs));
}
