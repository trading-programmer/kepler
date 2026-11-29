import fs from 'fs';
import path from 'path';
import { readAllLearning, insertPersonaChange } from '../core/db.js';
import { dispatchChat, fastModel } from '../core/llm.js';
import { invalidatePersonaCache } from './chatAgent.js';
import { getConfig } from '../core/config.js';
import { promptPath } from '../core/workspace.js';

// Reads the persona in use (the owner's copy or the shipped template) and writes the adapted one as the owner's copy.
const OWN_PERSONA = path.resolve('data', 'prompts', 'persona.md');
const SEVEN_DAYS_MS = 7 * 86400000;

/**
 * Analyzes interaction patterns from learning events in the last 7 days.
 * @returns {{ totalEntries: number, corrections: number, correctionRate: number, correctionDetails: Array }}
 */
export function analyzeInteractionPatterns() {
  const allLearning = readAllLearning();
  const cutoff = Date.now() - SEVEN_DAYS_MS;

  const window = allLearning.filter(entry => {
    const ts = typeof entry.timestamp === 'number' ? entry.timestamp : new Date(entry.timestamp).getTime();
    return ts >= cutoff;
  });

  // Same correction signal as learningStore/briefing: the owner edited the draft
  // before sending ('correction') or answered differently ('passive_diverge').
  const corrected = window.filter(e => e.outcome === 'correction' || e.outcome === 'passive_diverge');

  const totalEntries = window.length;
  const corrections = corrected.length;
  const correctionRate = totalEntries > 0 ? corrections / totalEntries : 0;

  const correctionDetails = corrected.map(e => ({
    incomingMessage: e.incomingMessage ?? null,
    keplerReply: e.keplerReply ?? null,
    groundTruth: e.groundTruth ?? null,
    diff: e.diff ?? null,
  }));

  console.log(`[persona-adapt] analyzeInteractionPatterns: ${totalEntries} entries in window, ${corrections} corrections (${(correctionRate * 100).toFixed(1)}%)`);

  return { totalEntries, corrections, correctionRate, correctionDetails };
}

/**
 * Calls Haiku to propose minimal targeted persona updates based on correction patterns.
 * @param {string} currentPersona
 * @param {{ corrections: number, correctionDetails: Array }} patterns
 * @returns {Promise<{ shouldUpdate: boolean, reason?: string, updatedPersona?: string, changes?: Array }>}
 */
export async function proposePersonaUpdate(currentPersona, patterns) {
  if (patterns.corrections < 3) {
    console.log('[persona-adapt] proposePersonaUpdate: insufficient corrections, skipping LLM call');
    return { shouldUpdate: false, reason: 'Insufficient correction data' };
  }

  const config = getConfig();

  const systemPrompt = `You analyze interaction patterns for a personal assistant's persona document.
Given the current persona and recent correction patterns, propose MINIMAL targeted updates.
Rules:
- Only change lines directly related to observed patterns
- Never remove factual information (job title, email, repos)
- Add or refine style/preference lines only
- Keep changes small — max 3 line changes per update
Respond with JSON only: { "shouldUpdate": boolean, "updatedPersona": "full text", "changes": [{"section": "...", "oldLine": "...", "newLine": "...", "reason": "..."}] }`;

  const topDetails = patterns.correctionDetails.slice(0, 10);
  const userMsg = `Current persona:\n${currentPersona}\n\nRecent correction patterns (last 7 days):\n${JSON.stringify(topDetails, null, 2)}`;

  const model = fastModel(config);
  console.log(`[persona-adapt] proposePersonaUpdate: calling ${model} with ${topDetails.length} correction details`);

  const response = await dispatchChat({
    question: userMsg,
    systemInstruction: systemPrompt,
    model,
    caller: 'persona-adapt',
    maxTurns: 1,
  });

  const text = typeof response === 'string' ? response : response?.content ?? response?.text ?? JSON.stringify(response);

  try {
    // Strip markdown code fences if present
    const cleaned = text.replace(/^```(?:json)?\s*/m, '').replace(/\s*```\s*$/m, '').trim();
    const parsed = JSON.parse(cleaned);
    console.log(`[persona-adapt] proposePersonaUpdate: shouldUpdate=${parsed.shouldUpdate}, changes=${parsed.changes?.length ?? 0}`);
    // An update is written straight to the persona file — never with a
    // missing/empty text or without the change list it is logged by.
    if (parsed.shouldUpdate && (typeof parsed.updatedPersona !== 'string' || !parsed.updatedPersona.trim() || !Array.isArray(parsed.changes))) {
      console.log('[persona-adapt] proposePersonaUpdate: proposal lacks updatedPersona/changes, ignoring');
      return { shouldUpdate: false, reason: 'LLM proposal malformed' };
    }
    return parsed;
  } catch (err) {
    console.log(`[persona-adapt] proposePersonaUpdate: JSON parse failed — ${err.message}`);
    return { shouldUpdate: false, reason: 'LLM response parse failed' };
  }
}

/**
 * Applies an approved persona update: writes file, logs changelog, invalidates cache.
 * @param {string} updatedPersona
 * @param {string} reason
 * @param {Array<{ section: string, oldLine: string, newLine: string, reason: string }>} changes
 * @returns {{ applied: true }}
 */
export function applyPersonaUpdate(updatedPersona, reason, changes) {
  const currentPersona = fs.readFileSync(promptPath('persona.md'), 'utf-8');

  const diffStr = changes
    .map(c => `${c.section}: "${c.oldLine}" → "${c.newLine}" (${c.reason})`)
    .join('\n');

  insertPersonaChange({
    ts: new Date().toISOString(),
    trigger: 'auto',
    reason,
    diff: diffStr,
    fullText: updatedPersona,
    previousText: currentPersona,
  });

  fs.mkdirSync(path.dirname(OWN_PERSONA), { recursive: true });
  fs.writeFileSync(OWN_PERSONA, updatedPersona, 'utf-8');
  console.log(`[persona-adapt] applyPersonaUpdate: persona updated, ${changes.length} change(s) applied`);

  invalidatePersonaCache();

  return { applied: true };
}

/**
 * Main entry point for the background persona adaptation task.
 * @returns {Promise<{ analyzed: true, patterns: object, proposed: boolean, applied: boolean }>}
 */
export async function runPersonaAdaptation() {
  console.log('[persona-adapt] runPersonaAdaptation: starting');

  const patterns = analyzeInteractionPatterns();
  const currentPersona = fs.readFileSync(promptPath('persona.md'), 'utf-8');
  const proposal = await proposePersonaUpdate(currentPersona, patterns);

  if (proposal.shouldUpdate) {
    applyPersonaUpdate(
      proposal.updatedPersona,
      proposal.changes.map(c => c.reason).join('; '),
      proposal.changes
    );
  } else {
    console.log(`[persona-adapt] runPersonaAdaptation: no update — ${proposal.reason ?? 'LLM declined'}`);
  }

  return {
    analyzed: true,
    patterns,
    proposed: proposal.shouldUpdate,
    applied: proposal.shouldUpdate,
  };
}
