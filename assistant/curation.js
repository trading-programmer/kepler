// assistant/curation.js — what the owner's yes to the evaluator's pending verdict does, whether given on the Curation
// page (api/memory.js) or to a fact check in the deck (assistant/factChecks.js).

import fs from "node:fs";
import path from "node:path";
import { archiveMemoriesBulk, deleteMemoryById, setMemoryReview } from "../core/db.js";

// The evaluator's verdict carried out: a synced note that needs an update gets the proposed text,
// an outdated one is deleted (its file is the truth); a chat fact that is not current goes, any other
// outdated fact is archived. { deleted: true } when the row went with it.
export function approvePending(memory) {
  if (memory.source === "claude-code") {
    if (memory.evaluationStatus === "needs-update" && memory.proposedContent) {
      writeNoteBody(memory.sourcePath, memory.proposedContent);
    } else if (memory.evaluationStatus === "outdated") {
      try { fs.unlinkSync(memory.sourcePath); dropFromIndex(memory.sourcePath); }
      catch (e) { console.warn(`[memory] could not delete ${memory.sourcePath}: ${e.message}`); }
    }
  } else if (memory.source === "chat" && memory.evaluationStatus !== "current") {
    deleteMemoryById(memory.id);
    return { deleted: true };
  } else if (memory.evaluationStatus === "outdated") {
    // Any other outdated fact leaves the net; it only got its review state before and kept turning up in recall.
    archiveMemoriesBulk([memory.id], null); // keeps the evaluator's reason, sets the review state
    return { deleted: false };
  }
  setMemoryReview(memory.id, "approved");
  return { deleted: false };
}

// A deleted note's line in its folder's MEMORY.md, which Claude Code loads: the line named a file that was gone.
export function dropFromIndex(notePath) {
  const index = path.join(path.dirname(notePath), "MEMORY.md");
  if (!fs.existsSync(index)) return;
  const lines = fs.readFileSync(index, "utf8").split("\n");
  const kept = lines.filter((l) => !l.includes(`(${path.basename(notePath)})`));
  if (kept.length !== lines.length) fs.writeFileSync(index, kept.join("\n"), "utf8");
}

// The owner's words at the end of a synced note, the rest of it untouched: a model's rewrite of the whole note from a
// short answer would shrink it to that answer.
export function appendToNote(absPath, text) {
  const raw = fs.readFileSync(absPath, "utf8");
  fs.writeFileSync(absPath, `${raw.replace(/\s+$/, "")}\n\n${String(text).trim()}\n`, "utf8");
}

// A synced note's body replaced, its frontmatter kept.
export function writeNoteBody(absPath, newBody) {
  const raw = fs.readFileSync(absPath, "utf8");
  const m = raw.match(/^(---\r?\n[\s\S]*?\r?\n---\r?\n)([\s\S]*)$/);
  fs.writeFileSync(absPath, (m ? m[1] : "") + newBody.trim() + "\n", "utf8");
}
