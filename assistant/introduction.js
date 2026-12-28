// Getting to know the owner: after the setup the assistant appears in the orbit, introduces itself, shows the orbit, and
// talks with the owner — spoken where speech both ways is set up, else typed — to learn how they work, how they like
// to be talked to, what they care about. From that conversation it writes the owner's profile, which the prompts carry
// from then on (core/identity.js {{profile}}: the chat, the voice, Teams drafts; the orbit's sessions; the morning
// edition). Skipped, the default holds: no profile, the assistant neutral until it learns more. Started again any time
// (Settings › General).
//
// The conversation is kept in memory only while it runs; what stays is the profile (config ownerProfile), which the
// owner can read, change and delete.

import crypto from "node:crypto";
import { getConfig, patchConfig } from "../core/config.js";
import { assistantName, ownerFirstName, language, languageName } from "../core/identity.js";
import { isSetUp } from "../core/setupState.js";
import { isSecretSet } from "../core/secrets.js";
import { offlineStt } from "./sttLocal.js";
import { ttsConfig } from "./tts.js";
import { localTts } from "./ttsLocal.js";

const MAX_QUESTIONS = 14;            // the interviewer closes by itself after about 10–12; this is the hard end
const PROFILE_MAX_CHARS = 4000;
const TALK_TTL_MS = 2 * 3600_000;    // a conversation left open this long is gone

// ── the profile ──
export function ownerProfile(cfg = getConfig()) {
  const p = cfg.ownerProfile ?? {};
  return p.text ? { text: p.text, at: p.at ?? null, source: p.source ?? "conversation" } : null;
}

// Due once after the setup: no profile yet and not skipped.
export function introductionDue(cfg = getConfig()) {
  return isSetUp() && !cfg.ownerProfile?.text && !cfg.ownerProfile?.skippedAt;
}

export function saveProfile(text, source = "edited") {
  const t = String(text ?? "").trim();
  if (!t) throw Object.assign(new Error("the profile is empty"), { status: 400 });
  if (t.length > PROFILE_MAX_CHARS * 2) throw Object.assign(new Error(`the profile is longer than ${PROFILE_MAX_CHARS * 2} characters`), { status: 400 });
  patchConfig({ ownerProfile: { text: t, at: new Date().toISOString(), source, skippedAt: null } });
  return ownerProfile();
}

// The introduction that comes by itself runs on one page only: the orbit open in VS Code and in a browser window both
// asked for it, and two voices spoke at once. The first page takes it; another gets it only after 30 minutes (a page
// closed in the middle).
const CLAIM_MS = 30 * 60_000;
let claimedAt = 0;
export function claimIntroduction(now = Date.now()) {
  if (now - claimedAt < CLAIM_MS) return false;
  claimedAt = now;
  return true;
}
export function releaseIntroduction() { claimedAt = 0; }

// Skipped, or the profile deleted: the default (none) holds, and the introduction does not come again by itself.
export function skipIntroduction() {
  patchConfig({ ownerProfile: { text: null, at: null, source: null, skippedAt: new Date().toISOString() } });
}

// ── what the page needs: is speech there both ways, and the script it speaks in the owner's language ──
export async function voiceReady({ tools } = {}) {
  const v = getConfig().voice ?? {};
  const ttsProvider = v.tts?.provider ?? "openai", sttProvider = v.stt?.provider ?? "openai";
  const tts = ttsProvider === "local" ? !localTts().problem(ttsConfig().voice) : ttsProvider !== "none" && isSecretSet(ttsProvider === "elevenlabs" ? "ELEVENLABS_API_KEY" : "OPENAI_API_KEY");
  let stt = sttProvider === "local" ? !offlineStt().problem() : sttProvider !== "none" && isSecretSet("OPENAI_API_KEY");
  if (stt) {
    const t = tools ?? await (await import("../core/setup.js")).checkTools();
    stt = t.sox?.ok === true;
  }
  return { tts, stt };
}

const SCRIPT = {
  en: {
    welcome: ["Hello {owner}, I'm {assistant}.", "Good to get started properly. Let me show you around the orbit first; after that I'd like to get to know you a little."],
    tour: [
      { target: "#oCore", text: "In the middle, that is me. When something needs you, a session or an alert, it comes forward here as one large card. When nothing does, I say so." },
      { target: "#oOrbit", text: "Your sessions are the lights around me. A bright one works, a dim one is done, an amber one waits for you; a click opens its chat." },
      { target: "#oNew", text: "Here you start a new session, in a repository of your choice." },
      { target: "#oAllWay", text: "Behind Everything is every place there is: Teams, your backlog, the settings, whatever your plugins bring. Type where you want to go, or say it to me." },
      { target: "#oWidgets .wd:not([hidden])", text: "What you like to have at hand, music or news, stands where you put it. Everything, then Make it yours, and you drag it to another place." },
      { target: "@wide", text: "On a wide monitor, from 21 to 9, your chats stand left and right of me, side by side. You see a lot more at once.",
        textWide: "You're on a wide monitor, so your chats stand left and right of me, side by side; you move and size them as you like. You see a lot more at once." },
      { target: "#oAsk", text: "And this is where you talk to me, typed or with the microphone." },
    ],
    talk: "Enough about me. Now I'd like to get to know you, so I can work the way that suits you. There are no wrong answers, and you can stop whenever you like.",
    talkVoice: "Put on your headset or switch on your microphone and just talk: tap the microphone, speak, and tap it again when you're done.",
    talkText: "Just write whatever comes to mind.",
    thanks: "Thank you, {owner}. I have a picture of you now. You can read and change your profile in the settings at any time.",
    skipped: "No problem. You can catch up on this whenever you like: Everything, then Settings, then Getting to know you.",
    ui: {
      title: "Getting to know you", ready: "I'm ready when you are. Press Let's talk below and I'll start.", next: "Next", back: "Back", skip: "Skip", later: "Later", send: "Send", typeHere: "Answer here…",
      mic: "Speak", micStop: "Done speaking", listening: "Listening…", thinking: "Thinking…", question: "Question {n} of about 10",
      writeNow: "That's enough, write my profile", writing: "Writing your profile…", profileTitle: "Your profile",
      done: "Done", edit: "Edit", save: "Save", delete: "Delete profile", again: "Talk again", start: "Let's talk",
      noProfile: "No profile yet: {assistant} keeps to plain, friendly answers until you two have talked.",
      editHint: "Your profile is yours: change anything, {assistant} follows it from the next message on.",
      deleted: "Profile deleted: {assistant} is neutral again until you talk.",
    },
  },
  de: {
    welcome: ["Hallo {owner}, ich bin {assistant}.", "Schön, dass wir jetzt richtig anfangen. Ich zeig dir kurz den Orbit, und danach würde ich dich gern ein bisschen kennenlernen."],
    tour: [
      { target: "#oCore", text: "In der Mitte, das bin ich. Wenn dich etwas braucht, eine Session oder ein Alarm, kommt es hier als eine große Karte nach vorn. Und wenn nichts ist, sag ich das auch." },
      { target: "#oOrbit", text: "Deine Sessions sind die Lichter um mich herum. Ein helles arbeitet, ein dunkles ist fertig, ein gelbes wartet auf dich; ein Klick öffnet den Chat." },
      { target: "#oNew", text: "Hier startest du eine neue Session, in einem Repository deiner Wahl." },
      { target: "#oAllWay", text: "Hinter „Everything“ steckt jeder Ort, den es gibt: Teams, dein Backlog, die Einstellungen und alles, was deine Plugins mitbringen. Tipp einfach, wohin du willst, oder sag es mir." },
      { target: "#oWidgets .wd:not([hidden])", text: "Was du gern griffbereit hast, Musik oder Nachrichten, steht da, wo du es hinstellst. Über „Everything“ und „Make it yours“ ziehst du es an einen anderen Platz." },
      { target: "@wide", text: "Auf einem breiten Monitor, ab 21 zu 9, stehen deine Chats links und rechts von mir nebeneinander. So siehst du viel mehr auf einmal.",
        textWide: "Du sitzt gerade an einem breiten Monitor, deshalb stehen deine Chats links und rechts von mir nebeneinander; du verschiebst und vergrößerst sie, wie du willst. So siehst du viel mehr auf einmal." },
      { target: "#oAsk", text: "Und hier sprichst du mit mir, getippt oder mit dem Mikrofon." },
    ],
    talk: "So, genug von mir. Jetzt würde ich dich gern kennenlernen, damit ich mich auf dich einstellen kann. Es gibt keine falschen Antworten, und du kannst jederzeit aufhören.",
    talkVoice: "Setz dein Headset auf oder schalt dein Mikro an und erzähl einfach drauflos: Tipp auf das Mikro, sprich, und tipp nochmal, wenn du fertig bist.",
    talkText: "Schreib einfach, wie es dir in den Sinn kommt.",
    thanks: "Danke, {owner}. Ich habe mir ein Bild von dir gemacht. Dein Profil kannst du jederzeit in den Einstellungen ansehen und ändern.",
    skipped: "Kein Problem. Du kannst das jederzeit nachholen: Everything, dann Settings, dann Getting to know you.",
    ui: {
      title: "Kennenlernen", ready: "Ich bin so weit, wenn du es bist. Klick unten auf „Los geht's“, dann leg ich los.", next: "Weiter", back: "Zurück", skip: "Überspringen", later: "Später", send: "Senden", typeHere: "Antworte hier…",
      mic: "Sprechen", micStop: "Fertig gesprochen", listening: "Ich höre zu…", thinking: "Ich denke nach…", question: "Frage {n} von etwa 10",
      writeNow: "Das reicht, schreib mein Profil", writing: "Ich schreibe dein Profil…", profileTitle: "Dein Profil",
      done: "Fertig", edit: "Bearbeiten", save: "Speichern", delete: "Profil löschen", again: "Nochmal reden", start: "Los geht's",
      noProfile: "Noch kein Profil: {assistant} antwortet schlicht und freundlich, bis ihr geredet habt.",
      editHint: "Dein Profil gehört dir: Ändere, was du willst, {assistant} folgt ihm ab der nächsten Nachricht.",
      deleted: "Profil gelöscht: {assistant} ist wieder neutral, bis ihr redet.",
    },
  },
};

export function introductionScript() {
  const s = SCRIPT[language()] ?? SCRIPT.en;
  const fill = (t) => t.replaceAll("{owner}", ownerFirstName()).replaceAll("{assistant}", assistantName());
  return {
    welcome: s.welcome.map(fill), tour: s.tour.map((x) => ({ ...x, text: fill(x.text), ...(x.textWide && { textWide: fill(x.textWide) }) })),
    talk: fill(s.talk), talkVoice: fill(s.talkVoice), talkText: fill(s.talkText), thanks: fill(s.thanks), skipped: fill(s.skipped),
    ui: Object.fromEntries(Object.entries(s.ui).map(([k, v]) => [k, fill(v)])),
  };
}

// ── the conversation ──
const talks = new Map(); // id → { turns: [{ who: "assistant" | "owner", text }], at }

const interviewer = () => `You are ${assistantName()}, the personal assistant of ${ownerFirstName()}, and this is your first real conversation: you want to get to know ${ownerFirstName()} so you can work with them well from now on. It is spoken: what you say is read aloud.

What you want to understand, in your own order and as the conversation goes:
- how they work: a typical day, planning or diving in, detail or big picture, focus and rhythm, deciding alone or with others, the tools they live in
- how they like to be talked to: tone, length, directness, language, humour, formality; how they want plans, questions and results
- feedback and disagreement: how they want to hear criticism, how they handle being contradicted
- what gives them energy and what annoys them, at work and with assistants or colleagues
- their interests, what they know well, what they are working towards right now

How you talk: warm, curious and natural — a perceptive new colleague, not a questionnaire and not a therapist. One question per turn, open (never one to answer with yes or no), short: one or two sentences. React to what they said in a few words before you ask on — pick up a detail, ask for an example where it helps. A little dry humour is welcome. If they do not want to answer something, move on lightly. Never diagnose, never use psychological labels or tests. Speak ${languageName()}, informally, and use their first name now and then.

After about 10 to 12 questions — earlier if you have a clear picture — close: thank them in one or two sentences and say you will now write down what you learned. The facts about them so far: ${JSON.stringify({ name: ownerFirstName(), about: getConfig().identity?.about?.trim() || null })}.

Answer with JSON only: {"say": "what you say now", "done": false} — "done": true only with your closing words.`;

function parseTurn(text) {
  const m = /\{[\s\S]*\}/.exec(String(text ?? ""));
  if (!m) throw new Error("the interviewer gave no JSON");
  const j = JSON.parse(m[0]);
  const say = String(j.say ?? "").trim();
  if (!say) throw new Error("the interviewer said nothing");
  return { say, done: j.done === true };
}

// ask(system, transcript) → the model's text (a test's own).
async function askModel(system, question) {
  const { dispatchChat, chatModel } = await import("../core/llm.js");
  const { text } = await dispatchChat({
    useCase: "chat", caller: "introduction", interactive: true, question, systemInstruction: system,
    claudeContext: { model: chatModel(), maxTurns: 1, disableThinking: true },
  });
  return text;
}

function sweep(now = Date.now()) {
  for (const [id, t] of talks) if (now - t.at > TALK_TTL_MS) talks.delete(id);
}

const asked = (t) => t.turns.filter((x) => x.who === "assistant").length;

async function nextTurn(t, ask) {
  const transcript = t.turns.map((x) => `${x.who === "assistant" ? assistantName() : ownerFirstName()}: ${x.text}`).join("\n");
  const questions = asked(t);
  const hint = questions >= MAX_QUESTIONS - 1 ? "\n\nThis is your last turn: close now." : `\n\n(${questions} questions so far.)`;
  const turn = parseTurn(await ask(interviewer(), transcript ? `The conversation so far:\n${transcript}${hint}` : "Begin: one short, inviting first question."));
  if (questions >= MAX_QUESTIONS - 1) turn.done = true;
  t.turns.push({ who: "assistant", text: turn.say });
  t.at = Date.now();
  return { say: turn.say, done: turn.done, asked: asked(t) };
}

export async function startTalk({ ask = askModel } = {}) {
  sweep();
  const id = crypto.randomUUID();
  const t = { turns: [], at: Date.now() };
  talks.set(id, t);
  return { id, ...(await nextTurn(t, ask)) };
}

export async function answerTalk(id, text, { ask = askModel } = {}) {
  const t = talks.get(id);
  if (!t) throw Object.assign(new Error("this conversation is over: start a new one"), { status: 404 });
  const said = String(text ?? "").trim();
  if (!said) throw Object.assign(new Error("say something first"), { status: 400 });
  if (said.length > 8000) throw Object.assign(new Error("that answer is too long"), { status: 400 });
  t.turns.push({ who: "owner", text: said });
  return nextTurn(t, ask);
}

const profileWriter = () => `From the conversation below, write ${ownerFirstName()}'s profile: what ${assistantName()}, their assistant, should know to work with them well. In ${languageName()}, markdown, these sections with ## headings (leave out one the conversation says nothing about):
- a short portrait (two or three sentences)
- how they like to be talked to (tone, length, directness, language, humour)
- how they work (planning, detail, focus and rhythm, decisions, tools)
- feedback and disagreement
- what gives them energy, what annoys them
- interests and expertise; what they are working towards
- for ${assistantName()}: 5 to 8 concrete rules, as imperatives, that follow from all this

Only what they said or clearly meant; no psychological labels, no diagnoses, no flattery. Concrete over general. At most ${PROFILE_MAX_CHARS} characters. Answer with the profile only.`;

export async function finishTalk(id, { ask = askModel } = {}) {
  const t = talks.get(id);
  if (!t) throw Object.assign(new Error("this conversation is over: start a new one"), { status: 404 });
  if (!t.turns.some((x) => x.who === "owner")) throw Object.assign(new Error("there is nothing to write a profile from yet"), { status: 409 });
  const transcript = t.turns.map((x) => `${x.who === "assistant" ? assistantName() : ownerFirstName()}: ${x.text}`).join("\n");
  const text = String(await ask(profileWriter(), transcript) ?? "").trim().replace(/^```(?:markdown)?\s*|\s*```$/g, "").slice(0, PROFILE_MAX_CHARS);
  if (!text) throw new Error("the profile came back empty");
  talks.delete(id);
  return saveProfile(text, "conversation");
}

export function _resetTalksForTests() { talks.clear(); }
