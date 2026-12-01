// The orbit's theme as the host keeps it (assistant/orbitHost.js themeOf): the Earth or a plugin's "<plugin>/<theme>",
// nothing else; a pick reaches every open page (assistant/orbitPlugins.js toEveryPage).
import { test } from "node:test";
import assert from "node:assert/strict";
import { themeOf } from "../../assistant/orbitHost.js";
import { joinBroadcasts, toEveryPage } from "../../assistant/orbitPlugins.js";

test("a theme is the Earth or a plugin's own", () => {
  for (const t of ["earth", "cluster-reply/cluster-reply", "skies/night_2"]) assert.equal(themeOf(t), t);
});

test("anything else is refused, and says what it was", () => {
  for (const t of ["", "Earth", "skies", "skies/", "/night", "Skies/night", "skies/night/x", "skies/ni ght", null, 7, { theme: "earth" }]) {
    assert.throws(() => themeOf(t), /not a theme/, JSON.stringify(t));
  }
});

test("a pick reaches every open page, and none that left", () => {
  const a = [], b = [];
  const leaveA = joinBroadcasts((m) => a.push(m));
  const leaveB = joinBroadcasts((m) => b.push(m));
  assert.equal(toEveryPage({ type: "orbit:theme", theme: "skies/night" }), 2);
  leaveB();
  toEveryPage({ type: "orbit:theme", theme: "earth" });
  leaveA();
  assert.deepEqual(a.map((m) => m.theme), ["skies/night", "earth"]);
  assert.deepEqual(b, [{ type: "orbit:theme", theme: "skies/night" }]);
});
