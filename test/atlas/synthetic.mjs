// A small world of two repos with a fixed history, written the same way on
// every machine (fixed authors, dates, contents — so the same commit ids):
// tickets across repos, a ticket that comes back after its 90-day window, a
// sitting across repos, a sweep of 101 files (whose folder then divides like
// a cell), a lock file (noise), a ticket-shaped word that is no ticket
// (UTF-8), a bot, and references of every kind the anatomy reads (C# usings
// across repos, project and package references, TS imports, Python and
// Kotlin imports, a Terraform module, a workflow's local action, a script
// naming a path).

import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const REPOS = ["api", "web"];
export const UNTIL = "2026-05-01";

const ALICE = ["Alice Example", "alice@example.com"];
const BOB = ["Bob Builder (ext.)", "bob@example.com"];
const BOT = ["dependabot[bot]", "bot@example.com"];

const cs = (ns, usings = []) => `${usings.map((u) => `using ${u};`).join("\n")}\n\nnamespace ${ns}\n{\n    public class X {}\n}\n`;
const csproj = (refs = [], packages = []) => `<Project Sdk="Microsoft.NET.Sdk">\n  <ItemGroup>\n${refs.map((r) => `    <ProjectReference Include="${r}" />`).join("\n")}\n${packages.map((p) => `    <PackageReference Include="${p}" Version="1.0.0" />`).join("\n")}\n  </ItemGroup>\n</Project>\n`;

// [repo, iso date, author, subject, { path: content }]
const HISTORY = [
  ["api", "2026-01-05T09:00:00+01:00", ALICE, "SYN-1 Add case model and service", {
    "src/Shared/Shared.csproj": csproj(),
    "src/Shared/Models/Case.cs": cs("Shared.Models"),
    "src/Api/Api.csproj": csproj(["../Shared/Shared.csproj"]),
    "src/Api/Program.cs": "﻿" + cs("Api", ["Api.Services", "Shared.Models"]),
    "src/Api/Services/CaseService.cs": cs("Api.Services", ["Shared.Models"]),
  }],
  ["api", "2026-01-06T14:00:00+01:00", ALICE, "SYN-1 Add controller", {
    "src/Api/Controllers/CaseController.cs": cs("Api.Controllers", ["Api.Services"]),
  }],
  ["web", "2026-01-07T11:00:00+01:00", BOB, "SYN-1 Show cases", {
    "package.json": "{ \"name\": \"web\" }\n",
    "src/app/api/case-api.ts": "export class CaseApi {}\n",
    "src/app/cases/case-list.component.ts": "import { CaseApi } from '../api/case-api';\nexport class CaseList {}\n",
  }],
  ["api", "2026-01-09T10:00:00+01:00", ALICE, "Add tests", {
    "tests/Api.Tests/Api.Tests.csproj": csproj(["../../src/Api/Api.csproj"]),
    "tests/Api.Tests/CaseServiceTests.cs": cs("Api.Tests", ["Api.Services"]),
  }],
  ["api", "2026-01-12T10:00:00+01:00", ALICE, "SYN-2 Infra for the database", {
    "infra/main.tf": "module \"db\" {\n  source = \"./modules/db\"\n}\n",
    "infra/modules/db/main.tf": "resource \"null_resource\" \"db\" {}\n",
  }],
  ["api", "2026-01-14T10:00:00+01:00", BOB, "SYN-3 Deploy workflow", {
    ".github/workflows/deploy.yml": "on: push\njobs:\n  deploy:\n    steps:\n      - uses: ./.github/actions/setup\n",
    ".github/actions/setup/action.yml": "runs:\n  using: composite\n",
  }],
  ["web", "2026-01-20T09:00:00+01:00", BOB, "SYN-4 Util and BFF", {
    "src/app/shared/util.ts": "export const id = (x) => x;\n",
    "bff/Bff.csproj": csproj([], ["Shared"]),
    "bff/Proxy.cs": cs("Bff", ["Shared.Models"]),
    "scripts/build.sh": "echo build\n",
    "scripts/deploy.ps1": "& ./scripts/build.sh\n",
  }],
  ["api", "2026-01-21T09:30:00+01:00", ALICE, "SYN-4 Case fields", {
    "src/Shared/Models/Case.cs": cs("Shared.Models") + "// fields\n",
    "src/Api/Services/CaseService.cs": cs("Api.Services", ["Shared.Models"]) + "// fields\n",
  }],
  // A sitting: Alice in both repos within the hour, no ticket.
  ["api", "2026-01-27T10:00:00+01:00", ALICE, "Fix the service", {
    "src/Api/Services/CaseService.cs": cs("Api.Services", ["Shared.Models"]) + "// fix\n",
    "tests/Api.Tests/CaseServiceTests.cs": cs("Api.Tests", ["Api.Services"]) + "// fix\n",
  }],
  ["web", "2026-01-27T10:30:00+01:00", ALICE, "Fix the list", {
    "src/app/cases/case-list.component.ts": "import { CaseApi } from '../api/case-api';\nexport class CaseList {} // fix\n",
  }],
  ["api", "2026-02-02T10:00:00+01:00", ALICE, "SYN-5 Docs", {
    "README.md": "# api\n",
    "docs/guide.md": "# guide\n",
  }],
  ["api", "2026-02-05T10:00:00+01:00", BOB, "SYN-6 Controller and service", {
    "src/Api/Controllers/CaseController.cs": cs("Api.Controllers", ["Api.Services"]) + "// v2\n",
    "src/Api/Services/CaseService.cs": cs("Api.Services", ["Shared.Models"]) + "// v2\n",
  }],
  ["api", "2026-02-09T10:00:00+01:00", ALICE, "SYN-7 Handle UTF-8 names", {
    "src/Api/Program.cs": "﻿" + cs("Api", ["Api.Services", "Shared.Models"]) + "// utf-8\n",
  }],
  ["web", "2026-02-10T10:00:00+01:00", BOT, "SYN-6 Bump dependencies", {
    "package.json": "{ \"name\": \"web\", \"version\": \"1.0.1\" }\n",
    "package-lock.json": "{}\n",
    "src/app/cases/case-list.component.ts": "import { CaseApi } from '../api/case-api';\nexport class CaseList {} // v2\n",
  }],
  // A sweep: 101 generated files in one commit, then two of them again.
  ["api", "2026-02-16T10:00:00+01:00", ALICE, "Generate clients", Object.fromEntries(
    Array.from({ length: 101 }, (_, i) => [`src/Api/Generated/Client${String(i).padStart(3, "0")}.cs`, cs(`Api.Generated.C${i}`)]))],
  ["api", "2026-02-18T10:00:00+01:00", ALICE, "SYN-2 Wire two clients", {
    "src/Api/Generated/Client000.cs": cs("Api.Generated.C0", ["Shared.Models"]),
    "src/Api/Generated/Client001.cs": cs("Api.Generated.C1", ["Shared.Models"]),
    "infra/main.tf": "module \"db\" {\n  source = \"./modules/db\"\n}\n# clients\n",
  }],
  ["api", "2026-02-20T10:00:00+01:00", ALICE, "SYN-3 Report tool", {
    "tools/pyproject.toml": "[project]\nname = \"report\"\n",
    "tools/report/__init__.py": "",
    "tools/report/fetch.py": "def run():\n    return 1\n",
    "tools/report/cli.py": "from .fetch import run\nimport report.fetch\n",
  }],
  ["web", "2026-02-24T10:00:00+01:00", BOB, "SYN-5 Android app", {
    "android/core/build.gradle.kts": "plugins { kotlin(\"jvm\") }\n",
    "android/core/src/main/kotlin/de/example/core/CaseRepo.kt": "package de.example.core\n\nclass CaseRepo\n",
    "android/core/src/main/kotlin/de/example/core/Util.kt": "package de.example.core\n\nfun id() = 1\n",
    "android/app/build.gradle.kts": "dependencies { implementation(project(\":core\")) }\n",
    "android/app/src/main/kotlin/de/example/app/MainActivity.kt": "package de.example.app\n\nimport de.example.core.CaseRepo\n\nclass MainActivity\n",
    "android/app/src/main/kotlin/de/example/app/Screens.kt": "package de.example.app\n\nimport de.example.core.*\n\nclass Screens\n",
  }],
  // SYN-1 again after its 90-day window: a unit of work of its own.
  ["api", "2026-04-20T10:00:00+02:00", BOB, "SYN-1 Follow-up", {
    "src/Api/Controllers/CaseController.cs": cs("Api.Controllers", ["Api.Services"]) + "// v3\n",
    "src/Shared/Models/Case.cs": cs("Shared.Models") + "// v3\n",
  }],
];

function git(cwd, args, env = {}) {
  return execFileSync("git", ["-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", ...args], { cwd, env: { ...process.env, ...env }, encoding: "utf8" });
}

// Writes the two repos under `root` (emptied first). Each has a main branch
// and origin/main at its tip, the way a fetched clone looks.
export function createSyntheticWorld(root) {
  rmSync(root, { recursive: true, force: true });
  for (const repo of REPOS) {
    mkdirSync(join(root, repo), { recursive: true });
    // init -b needs git 2.28; the symbolic ref works on any version.
    git(join(root, repo), ["init", "-q"]);
    git(join(root, repo), ["symbolic-ref", "HEAD", "refs/heads/main"]);
  }
  for (const [repo, date, [name, email], subject, files] of HISTORY) {
    const cwd = join(root, repo);
    for (const [p, content] of Object.entries(files)) {
      mkdirSync(dirname(join(cwd, p)), { recursive: true });
      writeFileSync(join(cwd, p), content);
    }
    git(cwd, ["add", "-A"]);
    git(cwd, ["commit", "-q", "-m", subject], {
      GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email, GIT_COMMITTER_DATE: date,
    });
  }
  for (const repo of REPOS) git(join(root, repo), ["update-ref", "refs/remotes/origin/main", "main"]);
}
