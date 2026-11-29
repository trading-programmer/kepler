// Decides whether the assistant should introduce itself again (who it is and on whose behalf it answers) on a given
// auto-reply turn. Rules:
//
//   1. No prior auto-reply (or state was cleared by the owner's manual reply) → first
//   2. > 12h since last auto-reply                                       → first
//   3. > 1h since last auto-reply AND incoming message is a new topic     → first
//   4. otherwise                                                          → continue
//
// On 'first' we also extract a fresh 3-word topic tag for the contact so future
// turns can compare against it. On 'continue' we leave the topic untouched.

import { dispatchChat, fastModel } from "../core/llm.js";

const HOUR_MS = 60 * 60 * 1000;

function parseTs(iso) {
  if (!iso) return 0;
  const t = new Date(iso).getTime();
  return Number.isFinite(t) ? t : 0;
}

async function callHaiku(systemInstruction, question, caller) {
  try {
    const r = await dispatchChat({
      systemInstruction,
      question,
      model: fastModel(),
      caller,
      maxTurns: 1,
      useCase: caller,
    });
    return (r?.text ?? "").trim();
  } catch (e) {
    console.warn(`[conversationState] ${caller} failed:`, e.message);
    return "";
  }
}

async function extractTopic(text) {
  const out = await callHaiku(
    "You extract a compact topic tag (1-3 words, lowercase, English) from a chat message. Output ONLY the tag, nothing else.",
    `Message: "${text.slice(0, 600)}"\n\nTag:`,
    "topic-extract"
  );
  // Defensive cleanup: strip quotes / trailing punctuation, cap length.
  return out
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/[.!?]+$/g, "")
    .toLowerCase()
    .slice(0, 60) || null;
}

// Single Haiku call: same-topic check + fresh tag in one shot.
async function compareAndExtract(oldTopic, text) {
  const out = await callHaiku(
    "You compare an old topic tag to a new chat message. Reply with a single line in this exact format: SAME or DIFFERENT|<new-tag>. The new tag is 1-3 lowercase English words. Use SAME if the message clearly continues the old topic; DIFFERENT|<tag> otherwise.",
    `Old topic: "${oldTopic}"\nNew message: "${text.slice(0, 600)}"\n\nAnswer:`,
    "topic-compare"
  );
  if (!out) return { sameTopic: true, newTopic: null };
  if (/^same\b/i.test(out)) return { sameTopic: true, newTopic: null };
  const m = out.match(/different\s*\|\s*(.+)$/i);
  const tag = (m?.[1] ?? "").replace(/^["'`]+|["'`]+$/g, "").toLowerCase().slice(0, 60);
  return { sameTopic: false, newTopic: tag || null };
}

export async function evaluateConversationState(profile, currentText) {
  const lastTs = parseTs(profile?.lastAutoReplyAt);
  const text = (currentText ?? "").trim();
  if (!text) return { introMode: "continue", newTopic: null };

  // Rule 1: nothing on file
  if (!lastTs) {
    return { introMode: "first", newTopic: await extractTopic(text) };
  }

  const hoursSince = (Date.now() - lastTs) / HOUR_MS;

  // Rule 2: stale
  if (hoursSince > 12) {
    return { introMode: "first", newTopic: await extractTopic(text) };
  }

  // Rule 4 fast path: very recent → continue, no Haiku needed
  if (hoursSince <= 1) {
    return { introMode: "continue", newTopic: null };
  }

  // Rule 3: 1-12h window → check topic drift
  const oldTopic = profile?.lastAutoReplyTopic;
  if (!oldTopic) {
    // We have a timestamp but no topic — extract one and continue (no intro,
    // since we already replied recently; just prime the topic for next time).
    return { introMode: "continue", newTopic: await extractTopic(text) };
  }
  const { sameTopic, newTopic } = await compareAndExtract(oldTopic, text);
  if (sameTopic) return { introMode: "continue", newTopic: null };
  return { introMode: "first", newTopic: newTopic ?? await extractTopic(text) };
}
