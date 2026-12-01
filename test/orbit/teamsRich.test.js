// The Teams station's message helpers (media/teams.js; a page script, loaded here with a window of its own): a message's
// pictures and GIFs out of its sanitized HTML — a Giphy GIF is a picture, not its alt text —, its words as rich text,
// runs of one sender, a person's initials and colour. Made-up messages.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const window = {};
vm.runInNewContext(fs.readFileSync(new URL("../../vscode-extension/media/teams.js", import.meta.url), "utf8"), { window, Math, Date, Number, String, RegExp, Set, Map, Array });
const T = window.KeplerTeams;
// What the page's context made, as plain values of this one (its arrays and objects have the other context's prototypes).
const J = (x) => JSON.parse(JSON.stringify(x));

// As teams/teams.js extractMessageRich leaves a Giphy message and one with a pasted screenshot (sanitize-html: double
// quotes, & as &amp;).
const GIPHY = '<div><img src="https://media2.giphy.com/media/v1.Y2lk/abc/giphy.gif?cid=1&amp;rid=giphy.gif&amp;ct=g" alt="Lets Go GIF by 1huddle (GIF Image)" width="220" height="124"></div>';
const SHOT = '<p>queues look calm</p><img src="/api/teams/attachment/19%3Achat/1700/aWQ%3D" alt="image" width="300">';

test("a Giphy GIF is a picture, with its address as Teams gave it", () => {
  assert.deepEqual(J(T.picturesIn(GIPHY)), [{ kind: "gif", src: "https://media2.giphy.com/media/v1.Y2lk/abc/giphy.gif?cid=1&rid=giphy.gif&ct=g", alt: "Lets Go GIF by 1huddle (GIF Image)", w: 220, h: 124 }]);
  assert.equal(T.pictureKind("https://i.giphy.com/media/x/giphy.webp"), "gif");
});

test("Teams' own pictures (the attachment proxy), inline raster data; the rest stays text", () => {
  assert.deepEqual(J(T.picturesIn(SHOT).map((p) => [p.kind, p.src, p.w])), [["attachment", "/api/teams/attachment/19%3Achat/1700/aWQ%3D", 300]]);
  assert.equal(T.picturesIn('<img src="data:image/png;base64,iVBORw0KGgo=" alt="x">')[0].kind, "data");
  const none = '<img src="https://statics.teams.example.test/emoji/smile.png" alt="🙂"><img src="data:image/svg+xml;base64,PHN2Zz4=" alt="s">'
    + '<img src="https://evil.example.test/giphy.com/x.gif" alt="a"><img src="https://media.giphy.com.evil.test/x.gif" alt="b"><img src="javascript:alert(1)">';
  assert.deepEqual(J(T.picturesIn(none)), [], "an emoji, an SVG, look-alike hosts, a script: none is shown as a picture");
  assert.equal(T.picturesIn(GIPHY + GIPHY).length, 1, "each once");
});

test("rich text: escaped, links to open, the owner's mentions, resolved Jira keys with their status — the rest plain", () => {
  const refs = new Map([["PROJ-142", { key: "PROJ-142", status: "In Progress", statusCategory: "indeterminate", assignee: "Dana Weber", title: "Upgrade", url: "https://jira.example.test/browse/PROJ-142" }]]);
  const html = T.richText('@Alex Morgan can you <b>kick</b> PROJ-142 & PROJ-9? https://example.test/x?a=1&b=2.', { mentions: ["Alex Morgan"], refs });
  assert.match(html, /^<span class="tm-at">@Alex Morgan<\/span> can you &lt;b&gt;kick&lt;\/b&gt; /);
  assert.match(html, /<span class="tm-key prog" data-href="https:\/\/jira\.example\.test\/browse\/PROJ-142" title="In Progress · Dana Weber · Upgrade">PROJ-142<\/span> &amp; PROJ-9\?/);
  assert.match(html, /<a class="lnk" data-href="https:\/\/example\.test\/x\?a=1&amp;b=2" [^>]*>https:\/\/example\.test\/x\?a=1&amp;b=2<\/a>\.$/);
  assert.equal(T.richText("@Sam hi"), "@Sam hi", "no mention of the owner: plain");
  assert.equal(T.richText('" onmouseover="x'), "&quot; onmouseover=&quot;x");
});

test("the references a thread names, and a status as a pill's tone", () => {
  assert.deepEqual(J(T.refsIn(["see PROJ-1 and https://git.example.test/o/r/pull/7#x", "PROJ-1"])), { keys: ["PROJ-1"], prs: ["https://git.example.test/o/r/pull/7"] });
  assert.equal(T.statusTone({ statusCategory: "done" }), "ok");
  assert.equal(T.statusTone({ status: "In Review" }), "prog");
  assert.equal(T.statusTone({ status: "Open" }), "new");
});

test("runs: one sender's messages in a row, the same day, ten minutes apart at most", () => {
  const m = (sender, ts) => ({ sender, ts: `2026-11-30T${ts}:00Z` });
  const msgs = [m("Dana", "13:28"), m("Dana", "13:29"), m("Bea", "13:30"), m("me", "13:41"), m("me", "13:42"), m("Dana", "13:43"), m("Dana", "13:59")];
  const runs = T.runsOf(msgs, { mine: (x) => x.sender === "me", who: (x) => (x.sender === "me" ? "You" : x.sender) });
  assert.deepEqual(J(runs.map((r) => [r.sender, r.mine, r.msgs.length])), [["Dana", false, 2], ["Bea", false, 1], ["You", true, 2], ["Dana", false, 1], ["Dana", false, 1]]);
});

test("a person's initials and colour: the same however their name is spelled", () => {
  assert.equal(T.initials("Dana Weber"), "DW");
  assert.equal(T.initials("Weber Dana, ENG-42"), "DW");
  assert.equal(T.initials("Dana Weber (ext.)"), "DW");
  assert.equal(T.initials("Platform"), "PL");
  assert.equal(T.initials(""), "?");
  assert.equal(T.colorOf("Dana Weber"), T.colorOf("Weber Dana, ENG-42"));
  assert.match(T.colorOf("Tom Nowak"), /^#[0-9A-F]{6}$/);
});
