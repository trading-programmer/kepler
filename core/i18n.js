// User-facing phrases the server says itself (spoken acknowledgements, notes in the chat, notifications) in the
// owner's language. Each module keeps its own small table, so a module and its words stay together:
//
//   const PHRASES = {
//     en: { lookingIntoIt: "One moment, let me look into that." },
//     de: { lookingIntoIt: "Moment, ich schau mir das an." },
//   };
//   phrase(PHRASES, "lookingIntoIt");
//
// Text the LLM writes is not translated here: prompts are English and ask for the answer in languageName().

import { language, assistantName } from "./identity.js";

// The phrase in the owner's language, English when that language lacks it. {name} placeholders are filled from
// `vars`; {assistant} is always the assistant's name.
export function phrase(table, key, vars = {}) {
  const text = table[language()]?.[key] ?? table.en?.[key];
  if (text === undefined) throw new Error(`No phrase "${key}" in this table`);
  return text.replace(/\{(\w+)\}/g, (m, k) => (k === "assistant" ? assistantName() : vars[k] ?? m));
}
