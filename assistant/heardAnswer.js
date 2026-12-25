// An answer the owner hears (a session's voice, assistant/sessionHost.js setVoice): Claude itself writes what is spoken,
// word for word and while it writes, above a line of three dashes; what is only read stands below. A second model that
// summed it up left out what mattered, and began only once the whole answer was there.

const TAG = "heard";
// The session's prompt is fixed at its start, the voice goes on and off: each message says whether its answer is heard.
// A block of its own that opens with a tag, so the chat shows only the owner's words, read back too.
// It asks for a first word too: whoever only listens heard nothing for as long as the work took, unsure it had arrived.
export const heardNote = () => `<${TAG}>The answer to this message is spoken aloud. If you need any tool for it, say comes with the very first `
  + `call: one short sentence that answers what they said and what you do now. On longer work, a word on how it goes about once a minute. Talk, do not write.</${TAG}>`;
// The assistant's own session has its own rule for what it says while it works (assistant/ownerSession.js): next to nothing.
export const heardNoteForAssistant = () => `<${TAG}>The answer to this message is spoken aloud. Talk, do not write.</${TAG}>`;

// A good voice makes it plain when the words were written for the eye.
const TALK = "Talk the way people talk to a friend across the table, not like an article read aloud: everyday words, short main clauses, "
  + "the small words and shortened forms your language has when spoken, a thought begun with \"so\", \"well\" or \"yeah\" where one would, a "
  + "sentence left loose. None of what gives writing away: no colon that announces something, no sentence without a verb for effect, no neat "
  + "row of three, no \"not this but that\", no nouns where people use a verb, no last line that rounds it off. What you say through say, too.";

const parts = (owner) => "Write it in two parts:\n"
  + "- First what is heard, in plain spoken sentences, the answer itself at the very start: the result, and where there is any, everything that "
  + `went wrong or is a risk and every decision or answer you need from ${owner}, with its choices. Where there is none, do not say so. As short as talking is, but nothing they need is left out. `
  + "No tables, code, file paths, ids or long lists there.\n"
  + "- Then, only if there is more, an empty line, a line with nothing but --- and below it what is only read: tables, code, paths, "
  + "measurements, sources. The last sentence above that line always tells them what stands below, as in: the comparison is below.\n"
  + "Asked to read it out, say it in spoken sentences above the line.\n"
  + TALK;

export const heardRule = (owner) => `## Answers ${owner} hears\n`
  + `A message with <${TAG}> comes from ${owner} listening, maybe away from the screen. Your last words of the turn are then spoken `
  + `word for word, while you write them, until a message comes without it. ${parts(owner)}`;

// For an agent whose system prompt is its own (assistant/sessionAcp.js): the rule comes with the message.
export const heardNoteWithRule = (owner) => `<${TAG}>${owner} is listening, maybe away from the screen: your answer to this message is spoken `
  + "word for word, while you write it. If you need any tool for it, write one short sentence before the very first call: it answers what "
  + "they said and what you do now. On longer work, a sentence on how it goes about once a minute. Then the answer. "
  + `${parts(owner)}</${TAG}>`;
// The owner's message as they wrote it, where such an agent hands the whole prompt back.
export const withoutHeardNote = (text) => text.replace(new RegExp(`^<${TAG}>[^]*?</${TAG}>\\s*`), "");

// What is heard of an answer, as far as it is written: up to the line, without code blocks and tables. over: the line
// is there, nothing after it is spoken.
export function heardPart(text) {
  const bare = text.replace(/^[ \t]*```[^]*?(?:^[ \t]*```[ \t]*$|(?![^]))/gm, "").replace(/^[ \t]*\|.*$/gm, "");
  const line = /(?<=\S\s*)^[ \t]*-{3,}[ \t]*$/m.exec(bare); // one before the first word parts nothing
  return { text: line ? bare.slice(0, line.index) : bare, over: !!line };
}
