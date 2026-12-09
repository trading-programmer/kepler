// A plugin's manifest settings in Settings (api/settings.js pluginSettingEntries): one kept at a path the schema already
// lists is shown once, in the schema's place — not again under the plugin's own section.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pluginSettingEntries } from "../../api/settings.js";

test("a manifest setting at a path the schema has is left to the schema; the plugin's own stay", () => {
  const summaries = [{ id: "mail-calendar", settings: [
    { key: "provider", path: "mailCalendar.provider", label: "Mail and calendar from", type: "select", options: ["off", "microsoft"] },
    { key: "whatNeedsYou", label: "What needs you", type: "textarea" },
    { key: "dropDirs", path: "mail.dropDirs", label: "Outlook drop folders", type: "list" },
  ] }];
  const entries = pluginSettingEntries(summaries, { schemaPaths: new Set(["mailCalendar.provider", "mail.dropDirs"]) });
  assert.deepEqual(entries.map((e) => e.path), ["plugins.mail-calendar.whatNeedsYou"]);
  assert.equal(pluginSettingEntries(summaries).length, 3, "no schema named: all of them");
});
