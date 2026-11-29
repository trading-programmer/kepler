// The anatomy: the references the code itself carries, read at each repo's
// mainline — the wiring a project has before any activity. Generic per
// ecosystem, no project knowledge:
//
// - JS/TS: relative import / export-from / require / dynamic import
// - C#: `using` of a namespace declared in the world (any repo), ProjectReference,
//   PackageReference naming a project of the world (a package built elsewhere)
// - Python: imports resolving to a module of the repo
// - Kotlin/Java: an import of a class in a package declared in the world (any
//   repo) reaches the file named after it; a wildcard import the whole package
// - Terraform: local module sources
// - Groovy (Jenkins libraries): imports, and calls of the library's steps and classes by name
// - GitHub workflows: local `uses:`
// - any script or pipeline: a mentioned path that exists in the repo
//
// Rows: [repo, path, target repo, target path, kind, target is a directory].
// A `using` names its namespace (`using:<namespace>`): it reaches every file
// declaring it, so its weight is split.

import { commitAt, readBlobs, repoFiles } from "./git.js";
import { basename, dirname, join, normpath } from "./paths.js";
import { findall, py } from "./pyre.js";

const MAX_BYTES = 400_000;
// Vendored third-party code too: a commit vendoring a library would otherwise turn it into a large part of the atlas.
export const NOISE = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|packages\.lock\.json|\.terraform\.lock\.hcl)$|(^|\/)(dist|node_modules|bin|obj|vendor|third_party|ansible_collections)\/|\.min\.(js|css)$/i;
const TEXT = /\.(js|jsx|mjs|cjs|ts|tsx|cs|csproj|py|tf|groovy|kt|kts|java|ya?ml|ps1|psm1|sh|bash|cmd|bat)$|(^|\/)[^/]*dockerfile[^/]*$/i;

const JS_IMPORT = py(String.raw`(?:import\s+(?:[\w*{}\s,$]+?\s+from\s+)?|export\s+[\w*{}\s,$]+?\s+from\s+|require\(\s*|import\(\s*)['"](\.{1,2}/[^'"]+)['"]`, { flags: "g" });
const JS_EXT = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", "/index.ts", "/index.tsx", "/index.js", "/index.jsx"];
const CS_NAMESPACE = py(String.raw`^\s*namespace\s+([\w.]+)`, { flags: "g", multiline: true });
const CS_USING = py(String.raw`^\s*(?:global\s+)?using\s+(?:static\s+)?([\w.]+)\s*;`, { flags: "g", multiline: true });
const PROJECT_REF = py(String.raw`<ProjectReference\s+Include="([^"]+)"`, { flags: "g" });
const PACKAGE_REF = py(String.raw`<PackageReference\s+Include="([^"]+)"`, { flags: "g" });
const PY_FROM = py(String.raw`^\s*from\s+(\.*[\w.]*)\s+import\s`, { flags: "g", multiline: true });
const PY_IMPORT = py(String.raw`^\s*import\s+([\w.]+)`, { flags: "g", multiline: true });
const TF_SOURCE = py(String.raw`source\s*=\s*"(\.{1,2}/[^"]+)"`, { flags: "g" });
const GROOVY_IMPORT = py(String.raw`^\s*import\s+([\w.]+)`, { flags: "g", multiline: true });
const JVM_PACKAGE = py(String.raw`^\s*package\s+([\w.]+)`, { flags: "g", multiline: true });
const JVM_IMPORT = py(String.raw`^\s*import\s+(?:static\s+)?([\w.]+\*?)`, { flags: "g", multiline: true });
const IDENT = py(String.raw`\b([A-Za-z_]\w{3,})\b`, { flags: "g" });
const USES = py(String.raw`uses:\s*['\"]?\./([^\s'\"@]+)`, { flags: "g" });
const PATH_MENTION = py(String.raw`([\w.\-/\\]*[/\\][\w.\-]+\.(?:ps1|psm1|sh|py|ya?ml|groovy|tf|js|ts|cs|csproj|sql|dockerfile|json)\b)`, { flags: "gi" });
const GROOVY_FILE = /^(.*?)\/?(vars|src)\/.*?([^/]+)\.groovy$/;

function resolve(files, base, spec, exts = [""]) {
  const p = normpath(join(base, spec.replaceAll("\\", "/")));
  for (const ext of exts) if (files.has(p + ext)) return p + ext;
  if (p.endsWith(".js")) for (const ext of [".ts", ".tsx"]) if (files.has(p.slice(0, -3) + ext)) return p.slice(0, -3) + ext;  // TypeScript ESM imports name the emitted .js
  return null;
}

function* dirsAbove(d) {
  while (d) { yield d; d = dirname(d); }
}

// What a file's text says, before anything is resolved against the world.
function extract(p, text, groovyNames) {
  const low = p.toLowerCase(), x = {};
  // What it declares for the world: namespaces, packages (case-sensitive).
  if (p.endsWith(".cs")) x.namespaces = findall(CS_NAMESPACE, text);
  else if (p.endsWith(".kt") || p.endsWith(".java")) x.jvmPackages = findall(JVM_PACKAGE, text);
  // What it references.
  if (/\.(js|jsx|mjs|cjs|ts|tsx)$/.test(low)) x.imports = findall(JS_IMPORT, text);
  else if (low.endsWith(".cs")) x.usings = [...new Set(findall(CS_USING, text))];
  else if (low.endsWith("proj")) { x.projects = findall(PROJECT_REF, text); x.packages = findall(PACKAGE_REF, text); }
  else if (low.endsWith(".py")) x.modules = [...findall(PY_FROM, text), ...findall(PY_IMPORT, text)];
  else if (/\.(kt|java)$/.test(low)) x.jvmImports = [...new Set(findall(JVM_IMPORT, text))];
  else if (low.endsWith(".tf")) x.sources = findall(TF_SOURCE, text);
  else if (low.endsWith(".groovy")) {
    const lib = [...groovyNames.keys()].find((r) => p.startsWith(r ? r + "/" : ""));
    if (lib !== undefined) {
      const names = groovyNames.get(lib);
      x.lib = lib;
      x.groovyImports = findall(GROOVY_IMPORT, text);
      x.calls = [...new Set(findall(IDENT, text))].filter((id) => names.has(id));
    }
  }
  if (`/${p}`.includes("/workflows/") || `/${p}`.includes("/actions/")) x.uses = findall(USES, text);
  if (!/\.(cs|js|jsx|ts|tsx|py|kt|java)$/.test(low)) x.mentions = [...new Set(findall(PATH_MENTION, text))];
  return x;
}

// The rows at `at` (a date: the mainline's last commit before it) or, without
// it, at each repo's mainline now. `repos`: repo → { cwd, ref, head }; blobs
// are asked for by commit id (a ref name costs a lookup per blob).
export async function readAnatomy(repos, at = null) {
  const shas = {};
  for (const [repo, { cwd, ref, head }] of Object.entries(repos)) {
    const sha = at ? await commitAt(cwd, ref, at) : head;
    if (sha) shas[repo] = sha;
  }
  const files = {}, dirs = {}, extracted = {};
  const namespaces = new Map(), packages = new Map(), projects = new Map();
  for (const [repo, sha] of Object.entries(shas)) {
    const cwd = repos[repo].cwd;
    const fs = new Set((await repoFiles(cwd, sha)).filter((f) => !NOISE.test(f)));
    files[repo] = fs;
    const ds = new Set();
    for (const f of fs) for (const d of dirsAbove(dirname(f))) ds.add(d);
    dirs[repo] = ds;
    // Jenkins library root → stem → path; sorted, so a stem two files share resolves the same every run.
    const groovyNames = new Map();
    for (const p of [...fs].sort()) {
      const m = GROOVY_FILE.exec(p);
      if (m) {
        if (!groovyNames.has(m[1])) groovyNames.set(m[1], new Map());
        groovyNames.get(m[1]).set(m[3], p);
      }
    }
    const texts = [...fs].filter((f) => TEXT.test(f)).sort();
    const out = new Map();
    await readBlobs(cwd, sha, texts, MAX_BYTES, (p, raw) => {
      // A byte order mark is no whitespace to `^\s*`: it would hide a first-line namespace or using.
      const text = raw.startsWith("﻿") ? raw.slice(1) : raw;
      const x = extract(p, text, groovyNames);
      x.groovyNames = groovyNames;
      out.set(p, x);
      for (const ns of x.namespaces ?? []) {
        if (!namespaces.has(ns)) namespaces.set(ns, new Set());
        namespaces.get(ns).add(`${repo}\0${p}`);
      }
      for (const pkg of x.jvmPackages ?? []) {
        if (!packages.has(pkg)) packages.set(pkg, new Set());
        packages.get(pkg).add(`${repo}\0${p}`);
      }
      if (p.endsWith("proj")) projects.set(basename(p).replace(/\.[^.]*$/, ""), [repo, p]);
    });
    extracted[repo] = out;
  }

  const refs = new Map();
  for (const [repo, out] of Object.entries(extracted)) {
    const fs = files[repo], ds = dirs[repo];
    for (const [p, x] of out) {
      const base = dirname(p);
      const add = (targetRepo, target, kind) => {
        if (target && !(targetRepo === repo && target === p)) refs.set([repo, p, targetRepo, target, kind].join("\0"), [repo, p, targetRepo, target, kind]);
      };
      for (const spec of x.imports ?? []) add(repo, resolve(fs, base, spec, JS_EXT), "import");
      for (const ns of x.usings ?? []) for (const t of namespaces.get(ns) ?? []) { const [tr, tp] = t.split("\0"); add(tr, tp, `using:${ns}`); }
      for (const spec of x.projects ?? []) add(repo, resolve(fs, base, spec), "project");
      for (const name of x.packages ?? []) if (projects.has(name) && projects.get(name)[0] !== repo) add(...projects.get(name), "package");
      for (const mod of x.modules ?? []) {
        const dots = mod.length - mod.replace(/^\.+/, "").length;
        const parts = mod.replace(/^\.+/, "").replaceAll(".", "/");
        const roots = dots ? [normpath(join(base, ...Array(dots - 1).fill("..")))] : [base, ""];
        for (const r of roots) {
          const hit = parts ? resolve(fs, r, parts, [".py", "/__init__.py"]) : null;
          if (hit) { add(repo, hit, "import"); break; }
        }
      }
      for (const imp of x.jvmImports ?? []) {
        if (imp.endsWith(".*")) {
          for (const t of packages.get(imp.slice(0, -2)) ?? []) { const [tr, tp] = t.split("\0"); add(tr, tp, `using:${imp.slice(0, -2)}`); }
        } else {
          const cut = imp.lastIndexOf("."), pkg = imp.slice(0, Math.max(0, cut)), name = imp.slice(cut + 1);
          for (const t of packages.get(pkg) ?? []) { const [tr, tp] = t.split("\0"); if (basename(tp).replace(/\.[^.]*$/, "") === name) add(tr, tp, "import"); }
        }
      }
      for (const spec of x.sources ?? []) { const t = normpath(join(base, spec)); add(repo, ds.has(t) ? t : null, "module"); }
      if (x.lib !== undefined) {
        const names = x.groovyNames.get(x.lib);
        for (const imp of x.groovyImports) add(repo, names.get(imp.slice(imp.lastIndexOf(".") + 1)) ?? null, "import");
        for (const id of x.calls) add(repo, names.get(id), "call");
      }
      for (const spec of x.uses ?? []) { const t = normpath(spec.replace(/\/+$/, "")); add(repo, fs.has(t) || ds.has(t) ? t : null, "uses"); }
      for (const mention of x.mentions ?? []) {
        const m = mention.replaceAll("\\", "/").replace(/^[./]+/, "");
        for (const candidate of [normpath(join(base, mention.replaceAll("\\", "/"))), m]) {
          if (fs.has(candidate)) { add(repo, candidate, "mention"); break; }
        }
      }
    }
  }
  const cmp = (a, b) => { for (let i = 0; i < 5; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1; return 0; };
  return [...refs.values()].sort(cmp).map((r) => [...r, !files[r[2]].has(r[3])]);
}

// Cosine-normalised wiring per unit pair ("a|b", a < b). A reference weighs
// 1; a `using` is split over the files declaring its namespace.
export function anatomyEdges(world, rows) {
  const fanout = new Map();
  for (const [repo, path, , , kind] of rows) if (kind.startsWith("using:")) { const k = `${repo}\0${path}\0${kind}`; fanout.set(k, (fanout.get(k) ?? 0) + 1); }
  const raw = new Map(), strength = new Map();
  for (const [repo, path, targetRepo, target, kind, isDir] of rows) {
    const w = kind.startsWith("using:") ? 1 / fanout.get(`${repo}\0${path}\0${kind}`) : 1;
    const a = world.unitOf(repo, path).key, b = world.unitOf(targetRepo, isDir ? join(target, "_") : target).key;
    if (a === b) continue;
    const pair = a < b ? `${a}|${b}` : `${b}|${a}`;
    raw.set(pair, (raw.get(pair) ?? 0) + w);
    strength.set(a, (strength.get(a) ?? 0) + w);
    strength.set(b, (strength.get(b) ?? 0) + w);
  }
  const out = new Map();
  for (const [pair, w] of raw) { const [a, b] = pair.split("|"); out.set(pair, w / Math.sqrt(strength.get(a) * strength.get(b))); }
  return out;
}
