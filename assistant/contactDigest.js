// Per-contact daily digest generator.
// Summarises a day's conversations with a contact into structured JSON:
// { summary, openThreads, commitments }.

import { dispatchChat, fastModel } from '../core/llm.js';
import { ownerFirstName, assistantName, languageName } from '../core/identity.js';
import {
  insertContactDigest,
  getContactDigest,
  getActiveContactsForDate,
  readAuditForContactDate,
} from '../core/db.js';

const systemPrompt = () => `You analyze Teams conversation transcripts and produce structured daily digests for ${ownerFirstName()}.
Output valid JSON only, no markdown fences.
Schema: { "summary": "2-4 sentence overview of topics discussed", "openThreads": ["thread descriptions that seem unresolved"], "commitments": ["things either party committed to doing"] }
If there are no open threads or commitments, use empty arrays. Write the summary, threads and commitments in ${languageName()}.`;

function extractMessageText(payload) {
  return payload?.body?.content
    ?? payload?.text
    ?? payload?.message
    ?? '';
}

function formatTranscript(contactName, messages) {
  return messages.flatMap(msg => {
    const text = extractMessageText(msg.payload);
    if (msg.action === 'owner-replied') return [`[${msg.ts}] ${ownerFirstName()}: ${text}`];
    const lines = [`[${msg.ts}] ${contactName}: ${text}`];
    // 'sent' rows carry the assistant's auto-reply; dry-run drafts never reached the contact.
    if (msg.action === 'sent' && msg.payload?.reply) lines.push(`[${msg.ts}] ${assistantName()}: ${msg.payload.reply}`);
    return lines;
  }).join('\n');
}

/**
 * Generate (or return cached) a daily digest for one contact.
 *
 * @param {string} contactName
 * @param {string} date  YYYY-MM-DD
 * @param {object[]} messages  audit_log rows (hydrated payloads) for that contact+day
 * @returns {object|null}
 */
export async function generateContactDigest(contactName, date, messages) {
  if (messages.length === 0) return null;

  const existing = getContactDigest(contactName, date);
  if (existing) return existing;

  const transcript = formatTranscript(contactName, messages);

  const { text } = await dispatchChat({
    useCase: 'chat',
    question: `Daily digest for conversations with ${contactName} on ${date}:\n\n${transcript}`,
    systemInstruction: systemPrompt(),
    claudeContext: {
      model: fastModel(),
      maxTurns: 1,
    },
  });

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = { summary: text, openThreads: [], commitments: [] };
  }

  insertContactDigest({
    contactName,
    chatId: messages[0]?.chatId ?? null,
    digestDate: date,
    summary: parsed.summary ?? '',
    openThreads: Array.isArray(parsed.openThreads) ? parsed.openThreads : [],
    commitments: Array.isArray(parsed.commitments) ? parsed.commitments : [],
    messageCount: messages.length,
  });

  return getContactDigest(contactName, date);
}

/**
 * Generate digests for all active contacts on a given date.
 *
 * @param {string} date  YYYY-MM-DD (typically yesterday)
 * @returns {{ generated: number, skipped: number, contacts: string[] }}
 */
export async function generateAllDigests(date) {
  const contacts = getActiveContactsForDate(date);
  const nextDate = new Date(new Date(date).getTime() + 86400_000).toISOString().slice(0, 10);

  let generated = 0;
  let skipped = 0;
  const processedContacts = [];

  for (const contact of contacts) {
    const messages = readAuditForContactDate(
      contact,
      date + 'T00:00:00.000Z',
      nextDate + 'T00:00:00.000Z',
    );

    const result = await generateContactDigest(contact, date, messages);
    if (result) {
      generated++;
      processedContacts.push(contact);
    } else {
      skipped++;
    }
  }

  return { generated, skipped, contacts: processedContacts };
}
