// Sound and video for a session's chat (assistant/mediaTool.js, kepler-view's showMedia): what it takes, and its words
// back to the session.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkMedia, showMediaAnswer } from "../../assistant/mediaTool.js";

test("files on this disk a browser plays, each there; the answer numbers them", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-media-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = (name, text = "x") => { const f = path.join(dir, name); fs.writeFileSync(f, text); return f; };
  const wav = file("a.wav"), mp4 = file("B.MP4");
  const ok = await showMediaAnswer({ files: [{ path: wav, label: "Clara" }, { path: mp4, label: " " }] });
  assert.equal(ok.isError, undefined);
  assert.match(ok.content[0].text, /1\. Clara\n2\. B\.MP4$/);
  for (const [bad, why] of [
    ["a.wav", /absolute path/], ["\\\\203.0.113.5\\share\\a.wav", /own disk/], ["//203.0.113.5/share/a.wav", /own disk/],
    [file("notes.txt"), /plays .*\.mp3.*convert/], [path.join(dir, "none.mp3"), /no such file/], [file("empty.mp3", ""), /is empty/],
  ]) await assert.rejects(checkMedia([{ path: wav }, { path: bad }]), why, bad);
  const no = await showMediaAnswer({ files: [{ path: path.join(dir, "none.mp3") }] });
  assert.deepEqual([no.isError, /no such file/.test(no.content[0].text)], [true, true]);
});
