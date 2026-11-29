// Which colleague a name is (assistant/people.js) and which colleague a commit's author is (assistant/atlas/index.js
// peopleOf). core/db.js is in memory under node --test.
import { test } from "node:test";
import assert from "node:assert/strict";
import db from "../../core/db.js";
import { canonicalPersonKey } from "../../assistant/people.js";
import { peopleOf } from "../../assistant/atlas/index.js";

test("a directory name \"Last First, DEPT\" is the colleague the roster spells First Last", () => {
  // Without the teams plugin the roster learns from the git authors.
  db.prepare("INSERT INTO git_events (ts, repo, hash, author) VALUES ('2026-10-14T10:00:00Z', 'web-app', 'abc1', ?)").run("Weber Jonas, ENG-42");
  assert.equal(canonicalPersonKey("person:Weber Jonas, ENG-42"), "person:Jonas Weber");
  assert.equal(canonicalPersonKey("person:Jonas"), "person:Jonas Weber");
  assert.equal(canonicalPersonKey("person:Jonas Weber"), "person:Jonas Weber");
});

test("a commit's author is one colleague whatever their mail and spelling; a bot is none", () => {
  const row = (entity, commits) => ({ entity, node: "code:ai-service/src", weight: commits / 10, commits, lastAt: "2026-10-20" });
  const authors = {
    "r.kumar@example.com": "ravi kumar",
    "ravi.kumar@partner.example.com": "Ravi Kumar (ext.)",
    "lfischer@host1.corp.example.com": "Léna Físcher",
    "lena.fischer@example.org": "Lena Fischer",
    "qqwosh1@corp.example.com": "QQWOSH1 ACME",
  };
  const bots = new Set(["qqwosh1@corp.example.com"]);
  const resolve = ({ author, authorEmail }) => (bots.has(authorEmail) ? { isBot: true, key: null, displayName: null } : { isBot: false, key: `email:${authorEmail}`, displayName: author });
  const people = peopleOf([
    row("author:r.kumar@example.com", 441), row("author:ravi.kumar@partner.example.com", 149),
    row("author:lfischer@host1.corp.example.com", 1), row("author:lena.fischer@example.org", 515),
    row("author:qqwosh1@corp.example.com", 197), row("ticket:PROJ-1", 3),
  ], authors, resolve);
  assert.deepEqual(people.map((p) => [p.entity, p.commits]).sort(), [
    ["person:Lena Fischer", 516], // the most commits
    ["person:Ravi Kumar", 590], // capitalised before lower case, however few its commits
    ["ticket:PROJ-1", 3],
  ]);
});

test("Alex is no colleague, under a second Teams id too", async () => {
  // The owner writing from a second account must not join the roster as a colleague.
  db.prepare("INSERT INTO embeddings (source, type, author, authorId, timestamp, text, embedding) VALUES ('teams', 'message', ?, ?, '2026-10-30T10:00:00Z', 'x', ?)")
    .run("Morgan Alex, ENG-42", "owner-second-account", Buffer.alloc(8));
  const { linkMemoriesToPeople, peopleInText, canonicalEntities } = await import("../../assistant/people.js");
  linkMemoriesToPeople(); // the roster read again
  assert.deepEqual(peopleInText("Alex Morgan fixed the proxy"), []);
  assert.deepEqual(canonicalEntities(["person:Alex Morgan", "person:Jonas Weber"]), ["person:Jonas Weber"]);
});
