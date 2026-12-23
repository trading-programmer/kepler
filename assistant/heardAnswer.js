// An answer the owner hears (a session's voice, assistant/sessionHost.js setVoice): Claude itself writes what is spoken,
// word for word and while it writes, above a line of three dashes; what is only read stands below. A second model that
// summed it up left out what mattered, and began only once the whole answer was there.

const TAG = "heard";
// The session's prompt is fixed at its start, the voice goes on and off: each message says whether its answer is heard.
// A block of its own that opens with a tag, so the chat shows only the owner's words, read back too.
export const heardNote = () => `<${TAG}>The answer to this message is spoken aloud.</${TAG}>`;

export const heardRule = (owner) => `## Answers ${owner} hears\n`
  + `A message with <${TAG}> comes from ${owner} listening, maybe away from the screen. Your last words of the turn are then spoken `
  + "word for word, while you write them, until a message comes without it. Write them in two parts:\n"
  + "- First what is heard, in plain spoken sentences, the answer itself at the very start: the result, everything that went wrong or is a "
  + `risk, and every decision or answer you need from ${owner}, with its choices. As short as talking is, but nothing they need is left out. `
  + "No tables, code, file paths, ids or long lists there.\n"
  + "- Then, only if there is more, an empty line, a line with nothing but --- and below it what is only read: tables, code, paths, measurements, "
  + "sources. The last sentence above the line says what stands below.\n"
  + "Asked to read it out, say it in spoken sentences above the line.";

// What is heard of an answer, as far as it is written: up to the line, without code blocks and tables. over: the line
// is there, nothing after it is spoken.
export function heardPart(text) {
  const bare = text.replace(/^[ \t]*```[^]*?(?:^[ \t]*```[ \t]*$|(?![^]))/gm, "").replace(/^[ \t]*\|.*$/gm, "");
  const line = /^[ \t]*-{3,}[ \t]*$/m.exec(bare);
  return { text: line ? bare.slice(0, line.index) : bare, over: !!line };
}
