// Repo-relative POSIX paths, with the exact semantics of Python's posixpath:
// the atlas's path rules were written against them and must map every path the same way.

export function dirname(p) {
  const i = p.lastIndexOf("/") + 1;
  let head = p.slice(0, i);
  if (head && head !== "/".repeat(head.length)) head = head.replace(/\/+$/, "");
  return head;
}

export const basename = (p) => p.slice(p.lastIndexOf("/") + 1);

export function join(a, ...parts) {
  let path = a;
  for (const b of parts) {
    if (b.startsWith("/")) path = b;
    else if (!path || path.endsWith("/")) path += b;
    else path += "/" + b;
  }
  return path;
}

export function normpath(path) {
  if (path === "") return ".";
  let initial = path.startsWith("/") ? 1 : 0;
  if (initial && path.startsWith("//") && !path.startsWith("///")) initial = 2;
  const out = [];
  for (const comp of path.split("/")) {
    if (comp === "" || comp === ".") continue;
    if (comp !== ".." || (!initial && !out.length) || (out.length && out[out.length - 1] === "..")) out.push(comp);
    else if (out.length) out.pop();
  }
  const p = "/".repeat(initial) + out.join("/");
  return p || ".";
}

// d and every directory above it, the repo root ("") last.
export function* ancestors(d) {
  while (true) {
    yield d;
    if (!d || dirname(d) === d) return;
    d = dirname(d);
  }
}

export const within = (path, d) => path === d || path.startsWith(d + "/");

// "a/b" + "x" → "a/b/x"; "" + "x" → "x".
export const joinDir = (d, name) => (d ? `${d}/${name}` : name);

// Python's str.rsplit(".", 1)[0]: the name without its last extension.
export const stem = (name) => { const i = name.lastIndexOf("."); return i >= 0 ? name.slice(0, i) : name; };
