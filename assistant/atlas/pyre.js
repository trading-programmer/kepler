// Python's regex classes for str patterns, spelled for JavaScript (flag "u"):
// the atlas's code patterns are written in Python's dialect, and JavaScript's \w,
// \s and \b are ASCII (and its multiline ^ also starts after \r).

export const W = "\\p{L}\\p{N}_";                       // \w: str.isalnum() or "_"
export const S = "\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000"; // \s: str.isspace()

// A Python pattern → a JavaScript RegExp. Knows \w, \W, \s, \d and \b outside
// and \w, \s inside character classes; `multiline` makes ^ start a line only
// after \n, as re.M does.
export function py(source, { flags = "", multiline = false } = {}) {
  let out = "", inClass = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === "\\") {
      const n = source[++i];
      if (n === "w") out += inClass ? W : `[${W}]`;
      else if (n === "W") out += inClass ? (() => { throw new Error("\\W inside a class"); })() : `[^${W}]`;
      else if (n === "s") out += inClass ? S : `[${S}]`;
      else if (n === "d") out += inClass ? "\\p{Nd}" : "\\p{Nd}";
      else if (n === "b" && !inClass) out += `(?:(?<![${W}])(?=[${W}])|(?<=[${W}])(?![${W}]))`;
      // Mode "u" allows escaping only syntax characters: \" is just ".
      else out += /[A-Za-z0-9]/.test(n) || "^$\\.*+?()[]{}|/-".includes(n) ? "\\" + n : n;
      continue;
    }
    if (c === "[" && !inClass) { inClass = true; out += c; if (source[i + 1] === "^") { out += "^"; i++; } if (source[i + 1] === "]") { out += "\\]"; i++; } continue; }
    if (c === "]" && inClass) { inClass = false; out += c; continue; }
    if (c === "^" && !inClass && multiline) { out += "(?<![^\\n])"; continue; }
    out += c;
  }
  return new RegExp(out, "u" + flags);
}

// re.findall for a pattern with one group: the group of every match.
export const findall = (re, text) => [...text.matchAll(re)].map((m) => m[1]);
