// assistant/audioFile.js — what a spoken file is and how long it plays, by its bytes: an MP3 (OpenAI, ElevenLabs) or a WAV
// (the offline voice, assistant/ttsLocal.js). The F8 companion's player is handed both with each file.

// Layer III bitrates (kbps) by header index, MPEG-1 and MPEG-2/2.5.
const MP3_KBPS = { v1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0], v2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0] };
const ascii = (b, from, to) => b.subarray(from, to).toString("latin1");
const isWav = (b) => ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WAVE";

// The name a player expects: Windows' opens a WAV called .mp3 only after more than 2 s.
export const extOf = (b) => (isWav(b) ? ".wav" : ".mp3");

// How long it plays: a WAV by its header, a CBR MP3 by its first frame's (OpenAI's writes 128 kbps / 24 kHz; an older guess
// by size assumed 32 kbps, so a 4 s sentence held the next one back for 17 s). 0 when it is neither.
export function playMs(b) {
  if (isWav(b)) return wavMs(b);
  let i = 0;
  if (ascii(b, 0, 3) === "ID3") i = 10 + (((b[6] & 127) << 21) | ((b[7] & 127) << 14) | ((b[8] & 127) << 7) | (b[9] & 127));
  while (i < b.length - 4 && !(b[i] === 0xff && (b[i + 1] & 0xe0) === 0xe0)) i++;
  if (i >= b.length - 4) return 0;
  const kbps = (((b[i + 1] >> 3) & 3) === 3 ? MP3_KBPS.v1 : MP3_KBPS.v2)[b[i + 2] >> 4];
  return kbps ? Math.round(((b.length - i) * 8) / kbps) : 0;
}

// A WAV without a sound, for a device whose answer is heard elsewhere: it goes on as if it had played it.
export function silence(ms, rate = 16_000) {
  const size = Math.round((ms * rate) / 1000) * 2, b = Buffer.alloc(44 + size);
  b.write("RIFF", 0, "latin1"); b.writeUInt32LE(36 + size, 4); b.write("WAVEfmt ", 8, "latin1"); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36, "latin1"); b.writeUInt32LE(size, 40);
  return b;
}

function wavMs(b) {
  let perSecond = 0;
  for (let at = 12; at + 8 <= b.length;) {
    const id = ascii(b, at, at + 4), size = b.readUInt32LE(at + 4);
    if (id === "fmt " && at + 20 <= b.length) perSecond = b.readUInt32LE(at + 16);
    if (id === "data") return perSecond ? Math.round((Math.min(size, b.length - at - 8) * 1000) / perSecond) : 0;
    at += 8 + size + (size % 2);
  }
  return 0;
}
