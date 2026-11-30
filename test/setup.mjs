// test/setup.mjs — loaded before every test file (package.json "test": node --import). The tests run on a fictional
// owner's config kept in memory: no test reads or writes data/config.json, and core/db/connection.js opens an
// in-memory database under node --test. A test that needs a setting sets it on getConfig() itself.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { useConfigInMemory } from "../core/config.js";

// The process's clock reads the same zone as the owner's identity, so local-day maths agrees on every machine.
process.env.TZ = "UTC";

useConfigInMemory({
  identity: {
    ownerName: "Alex Morgan",
    assistantName: "Kepler",
    language: "en",
    timezone: "UTC",
    location: null,
    about: "",
    aliases: [],
  },
  workspace: { repoRoots: [] },
  atlas: { repos: [] },
  // The fictional owner's tickets: keys like PROJ-123 count as tickets in the knowledge net.
  memory: { ticketProjects: ["PROJ"] },
  mailCalendar: { provider: "off" },
  setup: { completedAt: "2026-01-01T00:00:00.000Z" },
  plugins: {},
});

// No relay or bridge is reached from a test. Empty, not deleted — dotenv does not fill a variable that is there.
process.env.KEPLER_BRIDGE_URL = "";
process.env.KEPLER_BRIDGE_SECRET = "";
// Nor does the machine's own setup reach one: its port (the tests expect the default), its calendar feed.
process.env.PORT = "8081";
process.env.OUTLOOK_ICS_URL = "";

// Claude Code's config is not the owner's: what reads ~/.claude.json (the user's MCP servers for ACP agents) reads an
// empty folder's instead.
process.env.CLAUDE_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-test-claude-"));
