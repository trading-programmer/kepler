// The atlas' structural layer: every file of a repo belongs to exactly one
// unit, read from the build system rather than guessed. Build roots come from
// every path the repo ever had, so history maps onto the structure it had at
// the time.
//
// - Build roots: a directory with a .csproj, a package.json, *.tf files, a
//   host.json / requirements.txt / pyproject.toml, or a Jenkins shared library
//   (a vars/ folder of steps). An Angular package's root is its src/app.
//   Terraform directories are units themselves; a Jenkins library's steps and
//   classes are units of their own, its tests and resources one each; any other
//   root splits into its first-level subfolders, and the files directly in the
//   root form the root's own unit. A subfolder without files of its own is a
//   namespace, not a unit: the split descends through it. A unit holding more
//   than MAX_UNIT_FILES files divides like a cell: into its subfolders, and
//   each of its own files becomes a unit.
// - A folder whose child folders are instances of one template (INSTANCE_MIN
//   or more children, INSTANCE_SHARE of them with the same file names, digits
//   aside: team configs, generated clients, test targets) is one unit and never
//   divides: its children change in batches, they aren't code of their own.
// - Entry points are units of their own: GitHub workflows, Dockerfiles, Jenkins
//   steps and classes. GitHub actions are one unit per folder.
// - A directory with build roots below it keeps its own files as a shell unit
//   (solution files, props, READMEs, manifests), markdown apart as docs.
// - Anything else falls back to its own directory (a folder unit).
//
// A unit's key is `code:<repo>/<path>`, a shell's and a docs unit's with
// " (own files)" / " (docs)" after it.

import { ancestors, basename, dirname, joinDir as join, stem } from "./paths.js";

export const MAX_UNIT_FILES = 50;
export const INSTANCE_MIN = 10;
export const INSTANCE_SHARE = 0.8;

// Build files of the common ecosystems: .NET, Node, Azure Functions, Python, Go, Rust, JVM, PHP, Ruby.
export const BUILD_FILE = /\.(cs|fs|vb)proj$|^(package\.json|host\.json|requirements\.txt|pyproject\.toml|setup\.py|go\.mod|Cargo\.toml|pom\.xml|build\.gradle(\.kts)?|composer\.json|Gemfile)$/;
const ENTRY = /(^|\/)\.github\/workflows\/[^/]+\.ya?ml$|(^|\/)[^/]*dockerfile$|(^|\/)Dockerfile[^/]*$/i;
const ACTION = /^(\.github\/actions\/[^/]+)\//;
const JENKINS_STEP = /^(.*?)\/?vars\/[^/]+\.groovy$/;
const SUFFIX = { shell: " (own files)", docs: " (docs)" };

export const unitKey = (repo, kind, path) => `code:${repo}/${path}${SUFFIX[kind] ?? ""}`;

// Folders whose child folders look alike: the same set of file names below each, digits aside.
function instanceFolders(paths) {
  const names = new Map();
  for (const f of paths) {
    const parts = f.split("/");
    const name = parts[parts.length - 1].replace(/\d+/g, "#");
    for (let k = 0; k < parts.length - 1; k++) {
      const d = parts.slice(0, k).join("/");
      if (!names.has(d)) names.set(d, new Map());
      const children = names.get(d);
      if (!children.has(parts[k])) children.set(parts[k], new Set());
      children.get(parts[k]).add(name);
    }
  }
  const out = new Set();
  for (const [d, children] of names) {
    if (children.size < INSTANCE_MIN) continue;
    const alike = new Map();
    for (const s of children.values()) {
      const sig = [...s].sort().join("\0");
      alike.set(sig, (alike.get(sig) ?? 0) + 1);
    }
    if (Math.max(...alike.values()) >= INSTANCE_SHARE * children.size) out.add(d);
  }
  return out;
}

export class Structure {
  // pathsByRepo: repo → every path the repo has or had.
  constructor(pathsByRepo) {
    this.roots = new Map();
    this.containers = new Map();
    this.hasFiles = new Map();
    this.projectNames = new Map();
    this.fileCount = new Map();
    this.instances = new Map();
    for (const [repo, all] of Object.entries(pathsByRepo)) {
      const paths = [...all].sort();
      this.hasFiles.set(repo, new Set(paths.map(dirname)));
      this.instances.set(repo, instanceFolders(paths));
      const count = new Map();
      for (const f of paths) for (const a of ancestors(dirname(f))) count.set(a, (count.get(a) ?? 0) + 1);
      this.fileCount.set(repo, count);
      const projects = new Map();
      for (const f of paths) if (f.endsWith("proj")) projects.set(dirname(f), stem(basename(f)));
      this.projectNames.set(repo, projects);
      // Sorted, so a directory with two build files gets the same kind every run.
      const roots = new Map();
      for (const f of paths) {
        if (f.includes("node_modules/")) continue;
        const d = dirname(f), name = basename(f);
        const m = JENKINS_STEP.exec(f);
        if (m) roots.set(m[1], "jenkins");
        else if (f.endsWith(".tf")) roots.set(d, "terraform");
        else if (BUILD_FILE.test(name) && roots.get(d) !== "terraform" && roots.get(d) !== "jenkins" && !roots.has(d)) {
          roots.set(d, name.endsWith("proj") ? "project" : name === "host.json" ? "function" : "package");
        }
      }
      for (const [d, kind] of [...roots]) {
        if (kind === "package" && paths.some((p) => p.startsWith(join(d, "src/app/")))) {
          roots.delete(d);
          roots.set(join(d, "src/app"), "angular");
        }
      }
      this.roots.set(repo, roots);
      const containers = new Set();
      for (const r of roots.keys()) if (r) for (const a of ancestors(dirname(r))) containers.add(a);
      this.containers.set(repo, containers);
    }
  }

  rootOf(repo, path) {
    const roots = this.roots.get(repo);
    for (const d of ancestors(dirname(path))) if (roots.has(d)) return [d, roots.get(d)];
    return [null, null];
  }

  // The outermost instance folder holding d (or d itself), null if there is none.
  instanceAbove(repo, d) {
    let found = null;
    for (const a of ancestors(d)) if (this.instances.get(repo).has(a)) found = a;
    return found;
  }

  // The unit a path belongs to: { key, repo, kind, path, dir, order }. `kind`
  // is unit, file, shell, docs or folder; `dir` the directory the unit spans
  // (null for a file unit); `order` breaks ties stably from run to run.
  unitOf(repo, path) {
    const unit = (kind, p, dir) => ({ key: unitKey(repo, kind, p), repo, kind, path: p, dir, order: `${repo}:${kind}:${p}` });
    if (ENTRY.test(path)) return unit("file", path, null);
    const action = ACTION.exec(path);
    if (action) return unit("unit", action[1], action[1]);
    const [root, kind] = this.rootOf(repo, path);
    const instances = this.instances.get(repo);
    if (root !== null) {
      const parts = (root ? path.slice(root.length + 1) : path).split("/");
      if (kind === "terraform") return unit("unit", root, root);
      if (kind === "jenkins") {
        const test = parts[0] === "src" && parts[1] === "test";
        if ((parts[0] === "vars" || parts[0] === "src") && path.endsWith(".groovy") && !test) return unit("file", path, null);
        const d = test ? join(root, "src/test") : parts.length > 1 ? join(root, parts[0]) : root;
        return unit("unit", d, d);
      }
      if (parts.length === 1 || instances.has(root)) return unit("unit", root, root);
      const hasFiles = this.hasFiles.get(repo), count = this.fileCount.get(repo);
      const at = (depth) => join(root, parts.slice(0, depth).join("/"));
      let depth = 1;
      while (depth < parts.length - 1 && !instances.has(at(depth)) && (!hasFiles.has(at(depth)) || (count.get(at(depth)) ?? 0) > MAX_UNIT_FILES)) depth++;
      const d = at(depth);
      if (depth === parts.length - 1 && (count.get(d) ?? 0) > MAX_UNIT_FILES && !instances.has(d)) return unit("file", path, null);
      return unit("unit", d, d);
    }
    const d = dirname(path);
    if (path.toLowerCase().endsWith(".md")) return unit("docs", d || "(root)", d);
    if (this.containers.get(repo).has(d) || !d) return unit("shell", d || "(root)", d);
    const folder = this.instanceAbove(repo, d) ?? d;
    return unit("folder", folder, folder);
  }

  // The name the build system gives a unit. What the atlas adds itself stands
  // in parentheses — it's no word of the code's own.
  name(repo, kind, path) {
    const own = this.#name(repo, kind, path);
    return (kind === "unit" || kind === "folder") && this.instances.get(repo).has(path) ? `${own} (instances)` : own;
  }

  #name(repo, kind, path) {
    if (kind === "file") {
      const s = stem(basename(path));
      return `/${path}`.includes("/workflows/") ? `${s} (workflow)` : !ENTRY.test(path) ? s : path;
    }
    if (kind === "shell") return path === "(root)" ? `${repo} (root)` : `${path} (own)`;
    if (kind === "docs") return path === "(root)" ? `${repo} (docs)` : `${path} (docs)`;
    if (kind === "folder") return path;
    const [root, rootKind] = this.rootOf(repo, join(path, "x"));
    const rel = root && path !== root ? path.slice(root.length + 1) : path === root ? "" : path;
    if (rootKind === "project") {
      const project = this.projectNames.get(repo).get(root) ?? basename(root);
      return rel ? `${project} / ${rel}` : project;
    }
    if (rootKind === "terraform") return `${path} (terraform)`;
    if (rootKind === "angular") return rel || "(app root)";
    if (rootKind === "jenkins") return `${rel || root} (jenkins library)`;
    if (path.startsWith(".github/actions/")) return `${basename(path)} (action)`;
    const base = basename(root ?? "") || repo;
    return rel ? `${base} / ${rel}` : base;
  }
}
