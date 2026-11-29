// Research (assistant/research.js): a question's words, every source side by side — one this PC lacks says so, one that
// fails says why —, the hits numbered for the write-up, the write-up streamed in, kept with the recent ones; a deeper
// run's answer when it ends.
import { test } from "node:test";
import assert from "node:assert/strict";
import { insertSessionRun, updateSessionRun, addRunEvent } from "../../core/db.js";
import { termsOf, startResearch, getResearch, recentResearch, digDeeper, followDeep } from "../../assistant/research.js";

test("a question's own words, without its frame", () => {
  assert.deepEqual(termsOf("was macht Fleet"), ["Fleet"]);
  assert.deepEqual(termsOf("Wie funktioniert der FBM-Upload?"), ["FBM-Upload"]);
  assert.deepEqual(termsOf("What does the router function do"), ["router", "function"]);
  assert.deepEqual(termsOf("was ist das"), ["was", "ist", "das"], "all frame: its words");
});

const sources = {
  net: async () => [{ title: "Fleet is the PROJ container service ACME reaches through APIM", meta: "service:Fleet" }],
  atlas: async () => [{ title: "AvailabilityFunctionFLEETACA", meta: "monitoring-function/Acme.Orders.DevOps.Monitoring/AvailabilityFunctionFLEETACA.cs", file: "C:/x.cs" }],
  git: async () => [{ title: "fix: remove fleet availability check", meta: "monitoring-function · 451bc74" }, { title: "Add fleet container apps intergration" }],
  confluence: async () => { throw Object.assign(new Error("Confluence is not connected on this PC"), { unavailable: true }); },
  jira: async () => { throw new Error("401 Unauthorized"); },
};

test("every source side by side, the hits numbered, the write-up streamed in and kept", async () => {
  let seen = null;
  const write = async (r, onText) => {
    seen = r.status;
    for (const part of ["## Kurz gesagt\n", "Fleet ist ein PROJ-Dienst [N1][A1]."]) onText(part);
    return "## Kurz gesagt\nFleet ist ein PROJ-Dienst [N1][A1].";
  };
  const { id, done } = startResearch("was macht Fleet", { sources, write });
  assert.equal(getResearch(id).status, "gathering");
  await done;
  const r = getResearch(id);
  assert.equal(r.status, "done");
  assert.deepEqual(r.terms, ["Fleet"]);
  assert.deepEqual(r.sources.git.hits.map((h) => h.ref), ["G1", "G2"]);
  assert.equal(r.sources.net.hits[0].ref, "N1");
  assert.equal(r.sources.confluence.state, "unavailable");
  assert.equal(r.sources.jira.state, "failed");
  assert.match(r.sources.jira.note, /401/);
  assert.equal(seen, "writing", "written once every source answered");
  assert.equal(r.text, "## Kurz gesagt\nFleet ist ein PROJ-Dienst [N1][A1].");
  assert.equal(recentResearch()[0].id, id);
  assert.equal(recentResearch()[0].q, "was macht Fleet");
});

test("nothing to look up is refused; a write-up that fails says so", async () => {
  assert.throws(() => startResearch("   "), /nothing to search for/);
  const { id, done } = startResearch("FBM", { sources, write: async () => { throw new Error("Claude is not reachable"); } });
  await done;
  assert.equal(getResearch(id).status, "failed");
  assert.match(getResearch(id).error, /not reachable/);
});

test("dig deeper: a reading run on the question, its answer into the research when it ends", async () => {
  const { id, done } = startResearch("Fleet", { sources, write: async () => "short" });
  await done;
  let started = null;
  const r = await digDeeper(id, { start: async (opts) => { started = opts; insertSessionRun({ id: "deep-1", kind: "new", template: null, input: opts.input, title: opts.title, repoPath: null, workspace: "none", model: null, mine: false }); return { runId: "deep-1" }; } });
  assert.equal(r.deep.state, "running");
  assert.equal(started.readOnly, "strict");
  assert.equal(started.interactive, true, "Alex started it: never held for Claude's reserve");
  assert.match(started.input, /\[G1\] fix: remove fleet availability check/);
  updateSessionRun("deep-1", { status: "done" });
  addRunEvent("deep-1", { type: "result", summary: "## Kurz gesagt\nFleet läuft als Container App." });
  followDeep();
  assert.equal(getResearch(id).deep.state, "done");
  assert.match(getResearch(id).deep.text, /Container App/);
});
