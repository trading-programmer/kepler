// Text to phonemes for offline Piper voices (assistant/ttsLocal.js): espeak-ng as k2-fsa's piper-phonemize compiles it
// to WebAssembly. GPL-3.0-or-later, so it is neither in the repository nor in package.json: the owner's click downloads
// the pinned npm package into data/models/, where it is unpacked on first use.

import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { createSttModel } from "./sttModel.js";

export const PIPER_PHONEMIZE = {
  name: "piper-phonemize 1.6.1", what: "phonemizer", tag: "tts", from: "Settings › General › Offline voices",
  folder: "piper-phonemize-1.6.1-npm", revision: "1.6.1",
  base: "https://registry.npmjs.org/piper-phonemize/-",
  files: { archive: { file: "piper-phonemize-1.6.1.tgz", size: 9_268_244, sha256: "eb2a3bd07b23038dcb7c57d85e11367448eec0fa7b9ad66b95a6572590d3d4bd" } },
};

const octal = (header, at, length) => parseInt(header.toString("latin1", at, at + length).replace(/\0.*$/s, "").trim() || "0", 8);
const string = (header, at, length) => header.toString("utf8", at, at + length).replace(/\0.*$/s, "");

/**
 * The files of an npm package (.tgz, plain ustar as npm packs it) written into `to`. An entry of another kind (a link)
 * or with a path that leaves `to` throws before anything of it is written.
 */
export function unpackTgz(tgz, to) {
  const tar = gunzipSync(tgz), root = path.resolve(to);
  for (let at = 0; at + 512 <= tar.length;) {
    const header = tar.subarray(at, at + 512);
    if (header.every((b) => b === 0)) return;
    const size = octal(header, 124, 12), type = String.fromCharCode(header[156]), prefix = string(header, 345, 155);
    const name = prefix ? `${prefix}/${string(header, 0, 100)}` : string(header, 0, 100);
    const file = path.resolve(root, name);
    if (!file.startsWith(root + path.sep)) throw new Error(`The archive has a path outside its folder: ${name}`);
    if (type === "0" || type === "\0") {
      if (at + 512 + size > tar.length) throw new Error(`The archive ends inside ${name}`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, tar.subarray(at + 512, at + 512 + size));
    } else if (type !== "5") throw new Error(`The archive has an entry of type "${type}": ${name}`);
    at += 512 + Math.ceil(size / 512) * 512;
  }
}

// model: the download (a test's own); load: requires the unpacked package (a test's fake).
export function createPhonemizer({ model = createSttModel({ model: PIPER_PHONEMIZE }), load = createRequire(import.meta.url) } = {}) {
  let phonemize = null;

  function ready() {
    if (phonemize) return phonemize;
    const { archive } = model.paths();
    const folder = path.join(model.folder, "package");
    if (!fs.existsSync(folder)) {
      // Unpacked beside and renamed, so a folder that is there is whole.
      const part = path.join(model.folder, "unpacking");
      fs.rmSync(part, { recursive: true, force: true });
      unpackTgz(fs.readFileSync(archive), part);
      fs.renameSync(path.join(part, "package"), folder);
      fs.rmSync(part, { recursive: true, force: true });
    }
    phonemize = load(folder).phonemize;
    return phonemize;
  }

  // The phonemes of a text in espeak-ng's language, one string per sentence.
  function phonemes(text, language) {
    const sentences = ready()(text, language).map((points) => String.fromCodePoint(...points));
    // The WebAssembly build writes German "ʊɐ" (durch, kurz, Sturm) as "??"; a question mark in the text is one "?".
    return language === "de" ? sentences.map((s) => s.replaceAll("??", "ʊɐ")) : sentences;
  }

  return { model, phonemes };
}
