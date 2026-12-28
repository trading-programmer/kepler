// The session the owner is put through to (assistant/sessionTalk.js), on Kepler One: its name, what it is at, what it asks, and
// what it said last, while nobody speaks. Looked at once a second; the screen hears of it only when something is different.
import { phrase } from "../../core/i18n.js";
import { shown } from "./shown.js";

const LOOK_MS = 1000;
const WORDS = {
  en: {
    working: "at work", workingFor: "at work for {m} min", asks: "waits for your answer", rights: "waits for your permission", idle: "done", idleFor: "done for {m} min", asleep: "asleep", away: "cannot be reached right now",
    command: "It wants to run this", file: "It wants to change this file", write: "It wants to write this file", plan: "It has a plan and waits for your word", url: "It wants to open this page", tool: "It wants to use {tool}", hint: "Say: yes, I allow that now, please. Or no.", below: "It goes on below. First say: all the way down.", cut: "This is too long for the screen. It can only be allowed in the session itself.",
  },
  de: {
    working: "arbeitet", workingFor: "arbeitet seit {m} Min.", asks: "wartet auf deine Antwort", rights: "wartet auf deine Erlaubnis", idle: "fertig", idleFor: "fertig seit {m} Min.", asleep: "schläft", away: "gerade nicht erreichbar",
    command: "Sie will das hier ausführen", file: "Sie will diese Datei ändern", write: "Sie will diese Datei schreiben", plan: "Sie hat einen Plan und wartet auf dein Okay", url: "Sie will diese Seite öffnen", tool: "Sie will {tool} benutzen", hint: "Sag: Ja, ich erlaube dir das jetzt. Oder nein.", below: "Unten geht es noch weiter. Sag vorher: ganz runter.", cut: "Das ist zu lang für den Schirm. Erlauben geht nur in der Session selbst.",
  },
};
const say = (key, vars) => phrase(WORDS, key, vars);

export function stateOf(g, now) {
  if (g.away) return say("away");
  if (g.ask) return say(g.ask.rights ? "rights" : "asks");
  if (g.status === "asleep") return say("asleep");
  const kind = g.status === "working" ? "working" : "idle", m = Math.floor((now - Date.parse(g.since)) / 60_000);
  return m >= 1 && m < 600 ? say(`${kind}For`, { m }) : say(kind);
}
// Its words are no markdown: what looks like it is taken out.
const md = (t) => String(t ?? "").replace(/[`*_|<>#[\]]/g, "").replace(/\s+/g, " ").trim();
// A question as it stands there: its choices numbered, so "the second one" is enough.
function askHtml(ask) {
  if (ask.rights) {
    const w = ask.wants ?? { kind: "tool", tool: "", text: ask.rights }, code = (t) => `\`\`\`\n${String(t).replace(/```/g, "~~~")}\n\`\`\``;
    const what = w.kind === "plan" ? w.text : [code(w.text || ask.rights), w.change && code(w.change)].filter(Boolean).join("\n\n");
    const said = `### ${say(w.kind, { tool: `\`${String(w.tool).replace(/`/g, "'")}\`` })}\n\n${ask.why ? `${code(ask.why)}\n\n` : ""}${what}${w.more ? `\n\n${code(w.more)}` : ""}`;
    return `<div class="card">${shown(said, { full: true }).html}</div>`;
  }
  return `<div class="card">${ask.questions.map((q) => shown(`### ${md(q.question)}\n\n${(q.options ?? []).map((o, i) => `${i + 1}. **${md(o.label)}**${o.description ? `: ${md(o.description)}` : ""}`).join("\n")}`).html).join("\n")}</div>`;
}

// look(place) → what sessionTalk.look tells, or null; place(): where the owner talks; tell(message); asks({ text, html } or null): the question that stands open; shows(id, show): what that one showed last (shows.js).
export function createSessionView({ look, place, tell, asks = () => {}, shows = () => {}, now = Date.now, lookMs = LOOK_MS, log = console }) {
  let timer = null, last = null, busy = false;
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      const at = place(), g = at ? await look(at) : null;
      if (!timer) return;
      if (!g?.away) shows(g?.id ?? null, g?.show ?? null);
      const view = g && { id: g.id, title: g.title, kepler: g.kepler, state: stateOf(g, now()), at: g.away ? "away" : g.ask ? "asks" : g.status, doing: g.ask ? null : g.doing ?? null, ask: g.ask ? { id: g.ask.id, html: askHtml(g.ask), ...(g.ask.rights && { rights: true, must: say(g.ask.wants?.cut ? "cut" : "hint"), below: g.ask.wants?.cut ? "" : say("below") }) } : null, html: g.said ? shown(g.said).html : null };
      asks(g?.ask ? { text: g.ask.rights ?? g.ask.questions[0]?.question ?? "", html: view.ask.html } : null);
      const is = JSON.stringify(view);
      if (is === last) return;
      last = is;
      tell({ type: "session", session: view });
    } catch (e) { log.warn(`[one] the session was not looked at: ${e.message}`); } finally { busy = false; }
  }
  return {
    start() { if (timer) return; last = "null"; timer = setInterval(tick, lookMs); timer.unref?.(); tick(); },
    // Just opened: seen now, not at the next look.
    async now() { if (timer) { while (busy) await new Promise((r) => { setTimeout(r, 20); }); await tick(); } },
    again() { last = "null"; },
    stop() { clearInterval(timer); timer = null; asks(null); },
  };
}
