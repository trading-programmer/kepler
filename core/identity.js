// Who this Kepler belongs to and how it speaks: the owner's name, the assistant's name, the language it answers in,
// the timezone its clocks read and the home location (weather, the morning edition). All of it is set in the setup
// wizard and kept in data/config.json under `identity`; every prompt and every user-facing phrase reads it from here.

import { getConfig } from "./config.js";

export const DEFAULT_ASSISTANT_NAME = "Kepler";

export const LANGUAGES = {
  en: { name: "English", locale: "en-US" },
  de: { name: "German", locale: "de-DE" },
};

function identity() {
  return getConfig().identity ?? {};
}

// The owner's full name. Required once the setup is done; before that only the wizard runs.
export function ownerName() {
  const name = identity().ownerName?.trim();
  if (!name) throw new Error("identity.ownerName is not set: finish the setup at /setup");
  return name;
}

export function ownerFirstName() {
  return ownerName().split(/\s+/)[0];
}

// Whether a name in some source (a commit author, a chat sender) is the owner. The owner's full name, first name
// alone, and the aliases set in Settings (other spellings, logins, e-mail addresses) all count.
export function isOwner(name) {
  if (!name) return false;
  const n = String(name).trim().toLowerCase();
  const own = [ownerName(), ...(identity().aliases ?? [])].map((s) => String(s).trim().toLowerCase()).filter(Boolean);
  return own.includes(n);
}

export function assistantName() {
  return identity().assistantName?.trim() || DEFAULT_ASSISTANT_NAME;
}

// "en" or "de": the language the assistant answers and speaks in.
export function language() {
  const lang = identity().language;
  return Object.hasOwn(LANGUAGES, lang) ? lang : "en";
}

export function languageName() {
  return LANGUAGES[language()].name;
}

export function locale() {
  return LANGUAGES[language()].locale;
}

// The IANA timezone every stamp in a prompt and every "today" is read in. Unset = this machine's.
export function timezone() {
  return identity().timezone?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone;
}

// { name, lat, lon } or null when the owner gave none.
export function homeLocation() {
  const loc = identity().location;
  if (!loc || !Number.isFinite(loc.lat) || !Number.isFinite(loc.lon)) return null;
  return { name: loc.name ?? "", lat: loc.lat, lon: loc.lon };
}

// The owner's profile from getting to know them (assistant/introduction.js), or the default while there is none.
export function ownerProfileText() {
  return getConfig().ownerProfile?.text?.trim() || "(not known yet: keep to plain, friendly, concise answers, and ask when unsure, until you learn more)";
}

// Fills {{assistantName}}, {{ownerName}}, {{ownerFirstName}}, {{language}}, {{about}} (what the owner wrote about
// themselves in the setup: role, work, projects) and {{profile}} (ownerProfileText) in a prompt template.
export function renderTemplate(text) {
  return text
    .replaceAll("{{about}}", identity().about?.trim() || "(nothing written yet)")
    .replaceAll("{{profile}}", ownerProfileText())
    .replaceAll("{{assistantName}}", assistantName())
    .replaceAll("{{ownerName}}", ownerName())
    .replaceAll("{{ownerFirstName}}", ownerFirstName())
    .replaceAll("{{language}}", languageName());
}
