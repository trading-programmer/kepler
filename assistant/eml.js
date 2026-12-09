// assistant/eml.js — a mail saved as a file (.eml: RFC 5322 with MIME, as Outlook's "Save as" writes it) read into
// { messageId, from, to, cc, subject, date, text, html, attachments: [{ name, type, bytes }] }. No dependency: folded
// header lines, encoded words (RFC 2047), parameters in RFC 2231 form (a long or non-ASCII file name), multipart in any
// depth, base64 and quoted-printable, the charsets TextDecoder knows. Inline pictures (a signature's logo, referenced by
// Content-ID) are no attachments; a mail attached to the mail is one, as .eml.

const CRLF2 = /\r?\n\r?\n/;

// The header block: name (lower case) → its values in order, folded lines joined. Bytes as latin1 — a raw 8-bit header
// is read as UTF-8 in words().
function headersOf(head) {
  const map = new Map();
  for (const line of head.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i < 1) continue;
    const name = line.slice(0, i).trim().toLowerCase();
    map.set(name, [...(map.get(name) ?? []), line.slice(i + 1).trim()]);
  }
  return map;
}

const decoderFor = (charset) => new TextDecoder(String(charset || "utf-8").trim().toLowerCase().replace(/^(cp|windows)-?(\d+)$/, "windows-$2"));
const textOf = (bytes, charset) => decoderFor(charset).decode(bytes);
const latin1 = (s) => Buffer.from(s, "latin1");

// Quoted-printable to bytes; underscore: the header form's space (RFC 2047 "Q").
function qpBytes(s, { header = false } = {}) {
  const t = (header ? s.replace(/_/g, " ") : s).replace(/=\r?\n/g, "");
  const out = [];
  for (let i = 0; i < t.length; i++) {
    if (t[i] === "=" && /^[0-9A-Fa-f]{2}$/.test(t.slice(i + 1, i + 3))) { out.push(parseInt(t.slice(i + 1, i + 3), 16)); i += 2; }
    else out.push(t.charCodeAt(i) & 0xff);
  }
  return Buffer.from(out);
}

// Raw 8-bit header bytes: UTF-8 where they are (RFC 6532), else the old mailers' Windows-1252.
function eightBit(raw) {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(latin1(raw)); } catch { return decoderFor("windows-1252").decode(latin1(raw)); }
}
// A header value as text: encoded words decoded (whitespace between two of them dropped), raw 8-bit bytes read.
export function words(value) {
  const raw = String(value ?? "");
  const plain = /[\x80-\xff]/.test(raw) ? eightBit(raw) : raw;
  return plain
    .replace(/(=\?[^?]+\?[BbQq]\?[^?]*\?=)\s+(?==\?)/g, "$1")
    .replace(/=\?([^?*]+)(?:\*[^?]*)?\?([BbQq])\?([^?]*)\?=/g, (_, cs, enc, data) =>
      textOf(enc.toUpperCase() === "B" ? Buffer.from(data, "base64") : qpBytes(data, { header: true }), cs));
}

// "type/sub; a=b; name*=utf-8''x" → { value, params }; RFC 2231 pieces (name*0, name*1*) joined and decoded.
export function parameters(value) {
  const parts = [];
  let cur = "", quoted = false;
  for (const ch of String(value ?? "")) {
    if (ch === '"') quoted = !quoted;
    if (ch === ";" && !quoted) { parts.push(cur); cur = ""; } else cur += ch;
  }
  parts.push(cur);
  const params = {}, pieces = {};
  for (const p of parts.slice(1)) {
    const i = p.indexOf("=");
    if (i < 0) continue;
    const key = p.slice(0, i).trim().toLowerCase();
    let val = p.slice(i + 1).trim();
    if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1).replace(/\\(.)/g, "$1");
    const m = /^([^*]+)\*(?:(\d+)\*?)?$/.exec(key);
    if (m) (pieces[m[1]] ??= []).push({ n: Number(m[2] ?? 0), val, extended: key.endsWith("*") });
    else params[key] = words(val);
  }
  for (const [key, list] of Object.entries(pieces)) {
    list.sort((a, b) => a.n - b.n);
    let charset = null;
    const bytes = list.map(({ val, extended }, i) => {
      if (!extended) return latin1(val);
      let v = val;
      if (i === 0) { const m = /^([^']*)'[^']*'(.*)$/.exec(v); if (m) { charset = m[1] || null; v = m[2]; } }
      return latin1(v.replace(/%([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))));
    });
    params[key] = textOf(Buffer.concat(bytes), charset);
  }
  return { value: parts[0].trim().toLowerCase(), params };
}

function bodyBytes(body, encoding) {
  const enc = String(encoding ?? "").trim().toLowerCase();
  if (enc === "base64") return Buffer.from(body.replace(/[^A-Za-z0-9+/=]/g, ""), "base64");
  if (enc === "quoted-printable") return qpBytes(body);
  return latin1(body);
}

// One MIME entity and those inside it, into out { text, html, attachments }.
function walk(entity, out, depth = 0) {
  if (depth > 20) throw new Error("the mail nests deeper than 20 parts");
  const at = entity.search(CRLF2);
  const head = at < 0 ? entity : entity.slice(0, at);
  const body = at < 0 ? "" : entity.slice(at).replace(/^\r?\n\r?\n/, "");
  const h = headersOf(head);
  const type = parameters(h.get("content-type")?.[0] ?? "text/plain; charset=us-ascii");
  const disp = parameters(h.get("content-disposition")?.[0] ?? "");
  if (type.value.startsWith("multipart/")) {
    const boundary = type.params.boundary;
    if (!boundary) throw new Error(`a ${type.value} part without its boundary`);
    const delim = `--${boundary}`;
    const lines = body.split(/\r?\n/);
    let part = null;
    for (const line of lines) {
      if (line.startsWith(delim)) {
        if (part) walk(part.join("\r\n"), out, depth + 1);
        if (line.startsWith(`${delim}--`)) { part = null; break; }
        part = [];
      } else if (part) part.push(line);
    }
    if (part) walk(part.join("\r\n"), out, depth + 1); // a closing boundary missing: the last part still counts
    return;
  }
  const name = disp.params.filename ?? type.params.name ?? null;
  const inline = disp.value === "inline" || (!disp.value && h.has("content-id"));
  const bytes = () => bodyBytes(body, h.get("content-transfer-encoding")?.[0]);
  if (type.value === "message/rfc822") {
    out.attachments.push({ name: name ?? `${words(headersOf(body.split(CRLF2)[0]).get("subject")?.[0] ?? "attached mail")}.eml`, type: type.value, bytes: bytes() });
    return;
  }
  const isText = type.value === "text/plain" || type.value === "text/html";
  if (isText && disp.value !== "attachment" && !name) {
    const key = type.value === "text/html" ? "html" : "text";
    if (out[key] == null) out[key] = textOf(bytes(), type.params.charset);
    return;
  }
  if (inline && h.has("content-id") && disp.value !== "attachment") return; // a picture the HTML shows (cid:)
  out.attachments.push({ name: name ?? `attachment-${out.attachments.length + 1}`, type: type.value, bytes: bytes() });
}

// A mail address list's names: "Name <a@b>, c@d" as written (decoded), or null.
const addrs = (h, key) => { const v = h.get(key); return v ? v.map(words).join(", ") : null; };

export function parseEml(buf) {
  const s = Buffer.isBuffer(buf) ? buf.toString("latin1") : String(buf);
  const at = s.search(CRLF2);
  if (at < 0) throw new Error("no header block: not a mail file");
  const h = headersOf(s.slice(0, at));
  if (!h.has("from") && !h.has("subject") && !h.has("message-id")) throw new Error("no From, Subject or Message-ID: not a mail file");
  const out = { text: null, html: null, attachments: [] };
  walk(s, out);
  const date = h.get("date")?.[0] ? new Date(h.get("date")[0]) : null;
  return {
    messageId: h.get("message-id")?.[0]?.replace(/^<|>$/g, "") || null,
    from: addrs(h, "from"), to: addrs(h, "to"), cc: addrs(h, "cc"),
    subject: h.get("subject") ? words(h.get("subject")[0]) : null,
    date: date && !Number.isNaN(date.getTime()) ? date.toISOString() : null,
    importance: (h.get("importance")?.[0] ?? (/^[12]/.test(h.get("x-priority")?.[0] ?? "") ? "high" : "normal")).toLowerCase(),
    text: out.text, html: out.html, attachments: out.attachments,
  };
}
