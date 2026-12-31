// The Node.js Kepler runs on, for what it starts itself. The installer (site/install.ps1, site/install.sh) brings one that is
// Kepler's alone and leaves PATH as it is, so a computer may have no other, or one of another version.
import path from "node:path";

// For npm, which gets a plugin's parts: Kepler's own first, since a compiled part fits only the Node.js it was made for.
export const withOwnNode = (env = process.env, execPath = process.execPath) => ({ ...env, PATH: [path.dirname(execPath), env.PATH].filter(Boolean).join(path.delimiter) });

// For the sessions and their tools: last, so that the owner's own Node.js stays the one they work with.
export function offerOwnNode(env = process.env, execPath = process.execPath) {
  const dir = path.dirname(execPath), dirs = (env.PATH ?? "").split(path.delimiter).filter(Boolean);
  if (!dirs.includes(dir)) env.PATH = [...dirs, dir].join(path.delimiter);
}
