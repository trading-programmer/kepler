// The work clients' one request: fetch with a timeout; a non-2xx answer throws an HttpError with its status and the
// start of its body. The URL in the message goes without its query: some services take their key there (?code=).
export class HttpError extends Error {
  constructor(status, url, body) {
    const u = new URL(url);
    super(`HTTP ${status} from ${u.origin}${u.pathname}: ${String(body).slice(0, 2000)}`);
    this.status = status;
  }
}

// json: a body sent as JSON; form: one sent form-encoded. as: "json" (an empty answer is null), "text" or "response".
export async function request(url, { method = "GET", headers = {}, json, form, timeoutMs = 15_000, as = "json" } = {}) {
  const h = { ...headers };
  let body;
  if (json !== undefined) { body = JSON.stringify(json); h["Content-Type"] = "application/json"; }
  if (form !== undefined) { body = new URLSearchParams(form).toString(); h["Content-Type"] = "application/x-www-form-urlencoded"; }
  const res = await fetch(url, { method, headers: h, body, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new HttpError(res.status, url, await res.text().catch(() => ""));
  if (as === "response") return res;
  const text = await res.text();
  if (as === "text") return text;
  return text ? JSON.parse(text) : null;
}
