// Kepler Doctor from the command line: npm run doctor [-- --json] [-- --port 8099] [-- --root <folder>]
// Read-only: it starts no server, writes nothing, and reaches nothing but 127.0.0.1 on Kepler's port. Exit code 1
// only when a check errors; warnings (setup unfinished, optional tools missing) still exit 0. Imports only Node
// builtins and core/doctor.js, so it answers even before npm install has run.

import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildDoctorReport, formatDoctorReport, parseDoctorArgs } from "../core/doctor.js";

const USAGE = `Usage: npm run doctor -- [options]

Checks this Kepler install without starting it: Node, dependencies, git, the
Claude/Copilot tools, data and setup, the database, providers and keys (by
presence only, never their values), repository folders, plugin manifests,
the port, and the optional browser and SoX.

Options:
  --json          print the report as JSON (for scripts and bug reports)
  --port <n>      check this port instead of PORT / 8081
  --root <folder> check another Kepler checkout
  --help          this text

Exit code: 0 when nothing errors (warnings allowed), 1 on errors, 2 on bad arguments.`;

let args;
try {
  args = parseDoctorArgs(process.argv.slice(2));
} catch (e) {
  console.error(`doctor: ${e.message}\n\n${USAGE}`);
  process.exit(2);
}

if (args.help) {
  console.log(USAGE);
} else {
  const root = args.root
    ? path.resolve(args.root)
    : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const report = await buildDoctorReport({ root, port: args.port });
  console.log(args.json ? JSON.stringify(report, null, 2) : formatDoctorReport(report));
  process.exit(report.ok ? 0 : 1);
}
