// The orbit's theme as the host keeps it (assistant/orbitHost.js themeOf): one of its own or a plugin's "<plugin>/<theme>",
// nothing else; a pick reaches every open page (assistant/orbitPlugins.js toEveryPage).
import { test } from "node:test";
import assert from "node:assert/strict";
import { themeOf } from "../../assistant/orbitHost.js";
import { joinBroadcasts, toEveryPage } from "../../assistant/orbitPlugins.js";

test("a theme is one of the orbit's own or a plugin's", () => {
  for (const t of ["night", "ember", "moss", "moon", "skies/dawn", "skies/night_2"]) assert.equal(themeOf(t), t);
});

test("anything else is refused, and says what it was", () => {
  for (const t of ["", "Night", "earth", "skies", "skies/", "/night", "Skies/night", "skies/night/x", "skies/ni ght", null, 7, { theme: "night" }]) {
    assert.throws(() => themeOf(t), /not a theme/, JSON.stringify(t));
  }
});

test("a pick reaches every open page, and none that left", () => {
  const a = [], b = [];
  const leaveA = joinBroadcasts((m) => a.push(m));
  const leaveB = joinBroadcasts((m) => b.push(m));
  assert.equal(toEveryPage({ type: "orbit:theme", theme: "skies/night" }), 2);
  leaveB();
  toEveryPage({ type: "orbit:theme", theme: "night" });
  leaveA();
  assert.deepEqual(a.map((m) => m.theme), ["skies/night", "night"]);
  assert.deepEqual(b, [{ type: "orbit:theme", theme: "skies/night" }]);
});
