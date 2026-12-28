import express from 'express';
import multer from 'multer';
import { askAssistant } from '../assistant/assistantConversation.js';
import { appendChatMemory, getChatMemory, clearChatMemory, shownProactive, chatClearedKey, DASHBOARD_CHAT } from '../assistant/memory.js';
import { distillMemories } from '../assistant/memoryStore.js';
import { transcribe } from '../assistant/stt.js';
import { synthesize } from '../assistant/tts.js';
import { assistantName, language, ownerFirstName } from '../core/identity.js';
import { requestOrigin } from '../core/access.js';
import { keplerOne } from '../assistant/one/index.js';
import { createDecider } from '../assistant/one/allow.js';
import { createOpener } from '../assistant/one/open.js';
import { thisName } from '../assistant/keplers/index.js';
import { matchIntent } from '../assistant/intentMatcher.js';
import { callCardId, callTurn, CALL_START, callFiller } from '../assistant/callTurn.js';
import { splitSpoken, spokenSoFar, spokenText, writtenHint } from '../assistant/spokenPart.js';
import { createSpokenAnswer } from '../assistant/spokenAnswer.js';
import { heardPart } from '../assistant/heardAnswer.js';
import { talking } from '../assistant/talkMode.js';
import { floor } from '../assistant/floor.js';
import { onToolDone } from '../assistant/tools/index.js';
import { isRoom, sessionTalk } from '../assistant/sessionTalk.js';
import { keplers } from '../assistant/keplers/current.js';
import { phrase } from '../core/i18n.js';
import { playMs, silence } from '../assistant/audioFile.js';
import { expectsReply } from '../assistant/followUp.js';
import { MAX_IMAGES, MAX_FILES, uploadedImages, keepFiles, withAttachments } from '../assistant/attachments.js';
import { proactiveBus } from '../assistant/proactiveBus.js';
import { phoneWaits } from '../assistant/phoneTasks.js';
import { PICTURES_DIR, keptPicture } from '../assistant/chatPictures.js';
import {
  nextPendingVoiceMessage,
  retireStaleVoiceMessages,
  markProactiveDispatched,
  setMeta,
} from '../core/db.js';
import fs from 'fs';
import { randomUUID } from 'crypto';

const voiceUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 }, // 25 MB (Whisper hard limit)
});

// Dashboard chat image upload — paste/drop/file picker in chat composer.
// Images go straight to Claude as vision content blocks; no resize.
const dashboardImageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024, files: 6 },
  fileFilter: (_req, file, cb) => cb(null, /^image\/(png|jpe?g|gif|webp)$/i.test(file.mimetype || '')),
});

// Tool calls with no memory value — skip chat distillation for these turns.
const NO_DISTILL_TOOLS = new Set(['listAvailableRepos']);
// The Agent SDK reports tools as mcp__<server>__<name>; the bare name is matched.
const isNoDistillTool = (name) => NO_DISTILL_TOOLS.has(String(name).replace(/^mcp__.+?__/, ''));

// The orbit's chat bar: its pasted screenshots come along in /ask-deep's JSON as the orbit's other composers send them — { type, data (base64), name? },
// at most six, the formats Claude reads (as /ask's upload takes them).
const ASK_IMAGES = 6;
const IMAGE_TYPE = /^image\/(png|jpe?g|gif|webp)$/i;
function askImages(images) {
  if (images == null) return [];
  if (!Array.isArray(images)) throw new Error("'images' must be a list of { type, data }");
  if (images.length > ASK_IMAGES) throw new Error(`at most ${ASK_IMAGES} images a message, not ${images.length}`);
  return images.map((img, i) => {
    if (!IMAGE_TYPE.test(String(img?.type ?? ''))) throw new Error(`image ${i + 1}: not a picture Claude reads (${img?.type}) — PNG, JPEG, GIF or WebP`);
    if (typeof img.data !== 'string' || !img.data) throw new Error(`image ${i + 1}: no base64 data`);
    return { contentType: img.type, base64: img.data };
  });
}
// A step the assistant takes, for the phone to show as it happens: the tool and what it works on (a command's own
// description before the command).
function stepEvent(name, input) {
  let detail = '';
  try {
    detail = String(input?.description ?? input?.command ?? input?.pattern ?? input?.file_path ?? input?.query ?? input?.url ?? '').replace(/\s+/g, ' ').slice(0, 120);
  } catch { /* display only */ }
  return { type: 'tool', name: String(name ?? ''), detail };
}
const withImages = (question, n) => question + (n ? ` [+${n} image${n > 1 ? 's' : ''}]` : '');

// Read aloud in the orbit's chat bar: a reply's words without their markup — code blocks, table rules,
// link targets, list and heading marks, emphasis — which the voice would stumble over (as the voice turns strip it).
// Speech APIs take ~4096 characters; a longer reply is cut at the last sentence end before SPEAK_MAX.
const SPEAK_MAX = 4000;
export function speakable(text) {
  const plain = String(text ?? '')
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/^[ \t]*\|?[ \t]*:?-{2,}[-|: \t]*$/gm, '')
    .replace(/\|/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^[ \t]*(#+|[-•+]|\*(?=[ \t])|>)[ \t]+/gm, '')
    .replace(/[*`#~]/g, '') // underscores stay: identifiers (max_retry_count), not emphasis
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (plain.length <= SPEAK_MAX) return plain;
  const cut = plain.slice(0, SPEAK_MAX);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '), cut.lastIndexOf('\n'));
  return (end > SPEAK_MAX / 2 ? cut.slice(0, end + 1) : cut).trim();
}
const speakWithConfig = (text, opts) => synthesize({ text, ...opts });

// The spoken answers under way, by the id their stream opens with: a mute (POST /voice/mute) leaves the rest of one
// unspoken, so the speech it would still cost is not paid. Gone with the stream.
const voiceTurns = new Map();
  const SPOKE_MS = 6000; // so long ago somebody began to speak, where the device does not say
  const AHEAD_MS = 300; // a piece of an answer heard elsewhere is with the device so long before its turn

// ask: askAssistant (askKepler, or the owner's assistant session behind its front desk); remember: where a turn is kept (appendChatMemory); speak: text → mp3 Buffer, speakParts and inPieces: the voice of a spoken answer (assistant/spokenAnswer.js) — each a test's own (a
// test's turn must never reach data/memory.json, nor its speech OpenAI). picturesDir: where the assistant's pictures are kept.
const THINKS_MS = 20_000; // how long the others wait for the first sound of an answer
// Called by its name, and its computer is off.
const AWAY = { en: { away: "{name} is not there right now." }, de: { away: "{name} ist gerade nicht da." } };

// How long the phone app's waiting request is held open; the app gives up a minute later (Server.waiting).
const PHONE_WAIT_MS = 4 * 60_000;

export default function createChatRouter({ cfg, ask = askAssistant, remember = appendChatMemory, speak = speakWithConfig, speakParts, inPieces, picturesDir = PICTURES_DIR, phoneWaitMs = PHONE_WAIT_MS,
  opens = createOpener({ talks: sessionTalk, keplers: () => [{ id: null, name: thisName() }, ...(keplers()?.all() ?? []).filter((k) => k.connected)], language, name: assistantName, named: () => keplerOne().named(), listed: () => keplerOne().listed() }),
  decides = createDecider({ talks: sessionTalk, seenBy: (start) => keplerOne().talk.seenBy(start), language, name: assistantName }) }) {
  const router = express.Router();

  // ######################## MANUAL TEACHING ########################

  router.post('/ask', dashboardImageUpload.array('images', 6), async (req, res) => {
    try {
      const body = req.body ?? {};
      const sentence = body.sentence;
      const chatId = body.chatId;
      const senderName = body.senderName;
      const persistMemory = body.persistMemory;
      const fast = body.fast === true || body.fast === 'true';
      const voice = body.voice === true || body.voice === 'true';
      const uploaded = req.files ?? [];
      const images = uploaded.map(f => ({
        contentType: f.mimetype,
        base64: f.buffer.toString('base64'),
      }));

      // Allow image-only ("look at this picture") with no text.
      if ((!sentence || typeof sentence !== 'string') && images.length === 0) {
        return res.status(400).json({ error: "The body needs a 'sentence' string." });
      }

      const effectiveSentence = sentence?.trim() || (images.length ? '(image to analyze)' : '');
      const ctx = { chatId, senderName, fast: !!fast, voice: !!voice, origin: requestOrigin(req), images: images.length ? images : undefined };
      const { text, toolsUsed, toolDetails, via } = await ask(effectiveSentence, ctx);
      console.log(`Answer: ${text} [tools: ${toolsUsed.join(',')}]`);
      const usedNoDistillTools = toolsUsed.some(t => isNoDistillTool(t));
      const shouldPersist = persistMemory !== false && chatId && text;
      const persistedQuestion = effectiveSentence + (images.length ? ` [+${images.length} image${images.length > 1 ? 's' : ''}]` : '');
      if (shouldPersist) {
        remember(chatId, { question: persistedQuestion, reply: text, sender: senderName, toolDetails, ...(via && { via }) });
      }
      if (text) {
        if (!usedNoDistillTools) {
          distillMemories(persistedQuestion, text, chatId || 'dashboard', { name: senderName || ownerFirstName() }).catch(e => console.warn('[memory] distill error:', e.message));
        } else {
          console.log('[memory] skipped distillation — mechanical tools used:', toolsUsed.filter(t => isNoDistillTool(t)).join(', '));
        }
      }
      res.json({ answer: text, toolsUsed, toolDetails });
    } catch (error) {
      console.error('[ask] the answer failed:', error);
      res.status(500).json({ error: error.message });
    }
  });

  // Deep-work chat: same contract as /ask but streams progress as NDJSON —
  // {type:'tool', name, detail} per native/MCP tool call, {type:'answer',
  // answer, toolsUsed} at the end. Deep sessions run minutes; without the
  // tool stream the dashboard would sit on a silent spinner. images (the orbit's chat bar): pasted
  // screenshots as { type, data (base64), name? }, ≤ 6 — a message of pictures alone asks about them, as /ask does.
  router.post('/ask-deep', async (req, res) => {
    const { sentence, chatId, senderName } = req.body ?? {};
    let images;
    try { images = askImages(req.body?.images); } catch (e) { return res.status(400).json({ error: e.message }); }
    if ((typeof sentence !== 'string' || !sentence.trim()) && !images.length) {
      return res.status(400).json({ error: "The body needs a 'sentence' string." });
    }
    if (!chatId || !String(chatId).startsWith('dashboard:')) {
      return res.status(403).json({ error: 'deep mode is dashboard-only' });
    }
    const question = (typeof sentence === 'string' && sentence.trim()) || '(Bild zur Analyse)';

    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache',
      'X-Accel-Buffering': 'no',
    });
    const emit = (obj) => { try { res.write(JSON.stringify(obj) + '\n'); } catch { /* client gone */ } };

    try {
      // deep is NOT forced here — askKepler resolves it (/deep, /quick,
      // config.deep.mode auto/manual/always), so this route doubles as the
      // generic streaming ask for all dashboard text messages.
      const ctx = {
        chatId, senderName, origin: requestOrigin(req),
        onToolCall: (name, input) => {
          let detail = '';
          try {
            const v = input?.command ?? input?.pattern ?? input?.file_path ?? input?.query ?? '';
            detail = String(v).slice(0, 120);
          } catch { /* display only */ }
          emit({ type: 'tool', name, detail });
        },
        onTextDelta: (text) => emit({ type: 'delta', text }),
        onPicture: (p) => emit({ type: 'picture', url: p.url, ...(p.caption && { caption: p.caption }) }),
        images: images.length ? images : undefined,
      };
      const { text, toolsUsed, toolDetails, deep, via, pictures } = await ask(question, ctx);
      if (chatId && text) {
        remember(chatId, { question: withImages(question, images.length), reply: text, sender: senderName, toolDetails, ...(via && { via }), ...(pictures?.length && { pictures }) });
      }
      emit({ type: 'answer', answer: text, toolsUsed, toolDetails, deep: !!deep });
    } catch (error) {
      console.error('[ask-deep] failed:', error);
      emit({ type: 'error', message: error.message });
    } finally {
      res.end();
    }
  });

  router.get('/chat/history', (req, res) => {
    const chatId = req.query.chatId || 'dashboard:owner';
    // A done-notice is shown by its proactive row; its entry in the thread is for the prompts (assistant/memory.js).
    const history = getChatMemory(chatId).filter(e => e.via !== 'notice');
    // Merge proactive messages only into the dashboard chat — they're
    // produced by the server, not tied to any other chat thread.
    if (chatId === DASHBOARD_CHAT) {
      const proactive = shownProactive()
        .map(m => ({
          ts: m.createdAt,
          proactive: true,
          message: m.message,
          severity: m.severity,
          route: m.route,
          triggerSource: m.triggerSource,
          ...(m.pictures.length && { pictures: m.pictures }),
        }));
      const merged = [...history, ...proactive].sort(
        (a, b) => new Date(a.ts).getTime() - new Date(b.ts).getTime()
      );
      return res.json(merged);
    }
    res.json(history);
  });

  // A picture the assistant showed in the conversation (assistant/chatPictures.js): only a kept picture's own name.
  router.get('/chat/pictures/:name', (req, res) => {
    let picture;
    try { picture = keptPicture(req.params.name, { dir: picturesDir }); } catch (e) { return res.status(400).json({ error: e.message }); }
    if (!fs.existsSync(picture.file)) return res.status(404).json({ error: 'no such picture' });
    // Its name is a fresh uuid each time: the bytes behind it never change.
    res.set('Cache-Control', 'private, max-age=31536000, immutable');
    res.type(picture.contentType);
    fs.createReadStream(picture.file).pipe(res);
  });

  router.delete('/chat/history', (req, res) => {
    const chatId = req.query.chatId || 'dashboard:owner';
    clearChatMemory(chatId);
    setMeta(chatClearedKey(chatId), new Date().toISOString());
    res.json({ status: 'cleared' });
  });

  // Lightweight delta endpoint for live-appending proactive messages to the
  // dashboard chat without re-rendering the whole history.
  router.get('/chat/proactive-since', (req, res) => {
    const sinceIso = req.query.since;
    const filtered = shownProactive().filter(m => !sinceIso || m.createdAt > sinceIso);
    res.json(filtered.map(m => ({
      ts: m.createdAt,
      message: m.message,
      severity: m.severity,
      route: m.route,
      triggerSource: m.triggerSource,
      ...(m.origin && { origin: m.origin }),
      ...(m.place && { place: m.place }),
      ...(m.pictures.length && { pictures: m.pictures }),
    })));
  });

  // The phone app's "messages at once": held open until there is a message for the phone after `since` → { fresh: true },
  // or the wait is over → { fresh: false }. The app then reads proactive-since and asks again. An app that names itself
  // (`device`, `tablet`) and what it can do (`can`, comma-separated) may get a task instead → { fresh: false, task }
  // (assistant/phoneTasks.js): it does it and reports to POST /api/mobile/task.
  router.get('/chat/proactive-wait', (req, res) => {
    const since = req.query.since;
    if (!since) return res.status(400).json({ error: "'since' is missing" });
    const fresh = () => shownProactive().some((m) => m.route === 'phone' && m.createdAt > since);
    if (fresh()) return res.json({ fresh: true });
    let leave = () => {};
    const end = () => { clearTimeout(timer); proactiveBus.off('phone-ready', look); leave(); };
    const look = () => { if (fresh()) { end(); res.json({ fresh: true }); } };
    const timer = setTimeout(() => { end(); res.json({ fresh: false }); }, phoneWaitMs);
    proactiveBus.on('phone-ready', look);
    const { device, tablet, can } = req.query;
    if (device && can) leave = phoneWaits({ device: String(device), tablet: tablet === '1', can: String(can).split(','), give: (task) => { end(); res.json({ fresh: false, task }); } });
    res.on('close', end);
  });

  // A reply read aloud (the orbit's chat bar): { text } → { audio } — base64 mp3 of its words in the assistant's voice
  // (speakable), played where the owner clicked; the phone app's done-notices too (Feeds.kt), which move no mouth at the PC.
  router.post('/speak', async (req, res) => {
    const text = speakable(req.body?.text);
    if (!text) return res.status(400).json({ error: "nothing to say: 'text' has no words" });
    try {
      res.json({ audio: (await speak(text, { markState: requestOrigin(req) === 'pc' })).toString('base64') });
    } catch (e) {
      console.warn('[speak] failed:', e.message);
      res.status(502).json({ error: e.message });
    }
  });


  // ######################## VOICE (MOBILE) ########################
  // POST /api/voice/ask — multipart/form-data with field "audio" (m4a/wav/mp3/webm).
  // Optional fields: chatId (default "mobile:owner"), speak (default true).
  // Response: { transcript, reply, audioBase64, toolsUsed }
  router.post('/voice/ask', voiceUpload.single('audio'), async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'audio file required (multipart field "audio")' });
    const chatId = req.body?.chatId || 'mobile:owner';
    const senderName = req.body?.senderName || ownerFirstName();
    const speak = req.body?.speak !== 'false';
    const filename = req.file.originalname || 'audio.m4a';
    const contentType = req.file.mimetype || 'audio/mp4';

    try {
      const transcript = (await transcribe(req.file.buffer, { filename, contentType })).trim();
      if (!transcript) return res.json({ transcript: '', reply: '', audioBase64: null, toolsUsed: [] });

      // Fast-path: check local intent matcher before calling LLM
      const intent = await matchIntent(transcript);
      if (intent.matched) {
        appendChatMemory(chatId, { question: transcript, reply: intent.reply, sender: senderName });
        let audioBase64 = null;
        if (speak && intent.reply && !intent.silent) {
          const buf = await synthesize({
            text: intent.reply,
          });
          audioBase64 = buf.toString('base64');
        }
        return res.json({ transcript, reply: intent.reply, audioBase64, toolsUsed: intent.toolsUsed, toolDetails: [] });
      }

      const { text, toolsUsed, toolDetails, via } = await ask(transcript, { chatId, senderName, voice: true, origin: requestOrigin(req) });
      appendChatMemory(chatId, { question: transcript, reply: text, sender: senderName, toolDetails, ...(via && { via }) });
      if (text) {
        const usedNoDistillTools = toolsUsed.some(t => isNoDistillTool(t));
        if (!usedNoDistillTools) {
          distillMemories(transcript, text, chatId, { name: senderName }).catch(e => console.warn('[memory] distill error:', e.message));
        }
      }

      let audioBase64 = null;
      if (speak && text) {
        // A talk is listened to, not read (assistant/talkMode.js): the whole answer is spoken.
        const buf = await synthesize({
          text: chatId === DASHBOARD_CHAT && talking() ? heardPart(text).text : spokenText(text),
        });
        audioBase64 = buf.toString('base64');
      }
      res.json({ transcript, reply: text, audioBase64, toolsUsed, toolDetails });
    } catch (e) {
      console.error('[voice/ask] error:', e.message);
      res.status(500).json({ error: e.response?.data?.error?.message || e.message });
    }
  });

  // POST /api/voice/ask-stream — same input as /voice/ask, but streams the reply
  // back as newline-delimited JSON. The phone can start playing audio while the
  // LLM is still generating text.
  //
  // Events (one JSON per line, application/x-ndjson):
  //   {type:"turn", id:"..."}               // first: the answer's id, for POST /voice/mute
  //   {type:"transcript", text:"..."}
  //   {type:"audio", seq:N, text:"...", base64:"...", ms?:N} // its sound, an MP3 or a WAV, to play one after the other: a sentence, or of a voice
  //                                         // heard while it speaks a piece of it — the text with the first ("" after), ms: about how long all of it takes
  //   {type:"text", text:"..."}             // a sentence left unspoken: muted, or asked with quiet=1
  //   {type:"tool", name:"...", detail:"..."} // a step the assistant takes, as it takes it
  //   {type:"picture", url:"...", caption?:"..."} // a picture the assistant shows (GET url, with the same auth)
  //   {type:"through", session:"...", kepler:"..."|null, speaker:"..."|null, lasting:bool} // the owner is put through to a session: it answers, in its voice; lasting: until they say "back"
  //   {type:"itself"}                       // what follows the assistant says itself: an order to the big screen is done, or the session it put them through to is silent or away
  //   {type:"connected", session:"...", kepler:"..."|null, lasting:bool} // before reply_text: the next sentence at this place goes to that session
  //   {type:"reply_text", text:"..."}       // full final reply
  //   {type:"expects_reply", reply:bool}    // the answer waits for the owner's reply now: the phone listens again (assistant/followUp.js)
  //   {type:"latency", stage:"...", ms:N}   // stage marks since the request: transcript, firstDelta, firstAudio
  //   {type:"ping"}                         // every 20 s: the stream is alive (ignored by readers)
  //   {type:"done"}
  //   {type:"error", message:"..."}
  // place: where the owner speaks (a room's id, say), for whom they are put through to there (assistant/sessionTalk.js);
  // fresh=1: they called the assistant by its name just now.
  // to: the name they called (a room that listens for several). Another Kepler's of theirs: that one answers, in its voice
  // ({type:"through", session:null, kepler, speaker}); any other name is this one's.
  // Multipart may carry pictures ("images") and files ("files") with the audio or the text (assistant/attachments.js).
  const voiceFields = voiceUpload.fields([{ name: 'audio', maxCount: 1 }, { name: 'images', maxCount: MAX_IMAGES }, { name: 'files', maxCount: MAX_FILES }]);
  router.post('/voice/ask-stream', voiceFields, async (req, res) => {
    const audio = req.files?.audio?.[0];
    // Typed input (VS Code knowledge net) skips Whisper and runs the same
    // spoken pipeline — the assistant answers aloud exactly as on F8.
    const typed = !audio && typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    let images, files;
    try {
      images = uploadedImages(req.files?.images);
      files = keepFiles(req.files?.files);
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }
    const attached = images.length + files.length;
    if (!audio && !typed && !attached) return res.status(400).json({ error: 'audio file (multipart field "audio"), text or attachments required' });
    const chatId = req.body?.chatId || 'mobile:owner';
    const senderName = req.body?.senderName || ownerFirstName();
    // The phone's switch: straight to the assistant session, past its front desk (assistant/assistantConversation.js).
    const direct = ['1', 'true', true].includes(req.body?.direct);
    // The phone and the PC are places only while Kepler One is led from them.
    const place = typeof req.body?.place === 'string' && req.body.place ? req.body.place.slice(0, 80) : keplerOne().talk.here(requestOrigin(req)) ? requestOrigin(req) : null, fresh = ['1', 'true', true].includes(req.body?.fresh);
    const to = String(req.body?.to ?? '').trim().toLowerCase(), other = to ? keplers()?.all().find((k) => k.name.toLowerCase() === to) ?? null : null;
    // The phone's quiet switch (a seminar, a train): the answer as text only, nothing synthesized.
    const quiet = ['1', 'true', true].includes(req.body?.quiet);
    // Full-duplex barge-in (assistant/fullDuplex.js): what of the previous answer the owner actually heard before
    // cutting in, and what was still unheard. The note is built here, not taken from the client as prompt text.
    const heard = typeof req.body?.heard === 'string' ? req.body.heard.trim().slice(0, 2000) : '';
    const unheard = typeof req.body?.unheard === 'string' ? req.body.unheard.trim().slice(0, 2000) : '';
    const interruptionNote = heard || unheard
      ? `[The owner interrupted your previous answer. Heard: "${heard}"${unheard ? ` Not heard: "${unheard}" — do not assume the owner knows this part.` : ''}]\n`
      : '';
    const filename = audio?.originalname || 'audio.m4a';
    const contentType = audio?.mimetype || 'audio/mp4';

    const t0 = Date.now();
    const tlog = (label) => console.log(`[voice-stream] +${Date.now() - t0}ms  ${label}`);

    res.status(200);
    res.setHeader('Content-Type', 'application/x-ndjson');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    let spoke = false;
    // Kepler One led from here (assistant/one/talk.js): the answer is heard out of the big screen where that is the speaker, and
    // this device gets as long a silence in its place, each piece only when its turn has come and the end once it was heard: so a
    // stop here stops it there, and a screen that goes away in the middle leaves the rest to the device. A room does all of it itself.
    const big = keplerOne().talk, ear = isRoom(place) ? null : place ?? requestOrigin(req);
    let screen = null, paced = Promise.resolve(), till = 0, last = null;
    const write = (obj) => {
      try {
        res.write(JSON.stringify(obj) + '\n');
        res.flush?.();
      } catch (_) {}
    };
    const turnOf = async (at) => { while (Date.now() < at && !screen.gone() && !res.destroyed) await new Promise((r) => setTimeout(r, 50)); };
    // The screen is gone: what it was at is said again, here.
    const again = () => { if (screen.gone() && last?.till > Date.now()) write(last.obj); last = null; };
    const hand = (obj, ms) => {
      const at = Math.max(till, Date.now()), mine = { obj, till: at + ms };
      till = mine.till;
      screen.file(obj.base64, obj.text, ms);
      paced = paced.then(async () => {
        await turnOf(at - AHEAD_MS);
        if (screen.gone()) { again(); write(obj); return; }
        last = mine;
        write({ ...obj, base64: silence(ms).toString('base64') });
      });
    };
    const sendEvent = (obj) => {
      const over = obj.type === 'done' || obj.type === 'error';
      if (obj.type === 'audio' || obj.type === 'text') big.says(place ?? ear, obj.text);
      if (obj.type === 'reply_text') big.answer(place ?? ear, obj.text);
      if (obj.type === 'audio') {
        const ms = playMs(Buffer.from(obj.base64, 'base64'));
        floor.sounds(who, ms);
        if (!spoke) { big.at(ear, 'speaking'); screen = big.voice(ear); }
        spoke = true;
        if (screen) { hand(obj, ms); return; }
      }
      if (over && !spoke) floor.leave(who);
      if (screen && (over || obj.type === 'expects_reply')) {
        screen.whole(); // nothing more of it comes
        paced = paced.then(async () => { await screen.end(); again(); write(obj); if (over) big.at(ear, 'idle'); });
        return;
      }
      write(obj);
      if (over) big.at(ear, 'idle');
    };
    const close = () => paced.then(() => { try { res.end(); } catch (_) {} });

    // A phone that hung up hears nothing more either: what is left goes unspoken.
    const turnId = randomUUID(), turn = { muted: quiet }, gone = new AbortController();
    let through = null; // the session that answers, once the owner is put through: { session, kepler, speaker }
    voiceTurns.set(turnId, turn);
    // The owner asked aloud and waits for the answer: whoever else wanted to speak waits for it (assistant/floor.js).
    const who = `answer:${turnId}`;
    if (!quiet) floor.take(who, { direct: true, holdMs: THINKS_MS });
    // A long turn (a test run, a helper at work) may say nothing for minutes: the phone's read timeout (180 s) took that
    // for a dead stream and lost the answer (live 2026-12-05). A line now and then keeps it open.
    const keepAlive = setInterval(() => sendEvent({ type: 'ping' }), 20_000);
    // A list, steps, a heading or a table stay on the screen (assistant/spokenPart.js): the voice stops at the first one, says
    // where the rest is, and is quiet after. In a talk (assistant/talkMode.js) there is no screen: every sentence is spoken —
    // asked each time, so a talk turned on in this turn counts at once. A session writes what is heard for the ear. What stands
    // under a line of dashes, a table and code are never read out.
    let written = false, seq = 0, said = false;
    // In a room, what the owner sees happen (a tool's `seen`: the light is on) needs no word: the answer stays in the chat.
    // It is said as ever when any of it failed, or another tool had a part in it.
    const called = new Set(), ran = [], inRoom = isRoom(place);
    const stopListening = onToolDone((d) => ran.push(d));
    const seen = () => { const mine = ran.filter((d) => called.has(d.name)); return inRoom && mine.length > 0 && mine.every((d) => d.seen); };
    const answer = createSpokenAnswer({
      turn: turnId, speaker: () => through?.speaker, unspoken: () => turn.muted || seen(), speak: speakParts, inPieces,
      heard(text, ended) {
        if (written) return { text: '', over: true };
        if (through || (chatId === DASHBOARD_CHAT && talking())) return heardPart(text);
        const cut = spokenSoFar(text, ended);
        written = cut.written;
        return { text: written && !cut.told && !turn.muted ? `${cut.spoken}\n${writtenHint(big.here(place ?? ear))}` : cut.spoken, over: written };
      },
      onText(text) { if (seen()) return; said = true; sendEvent({ type: 'text', text }); },
      onAudio({ audio, text, ms }) {
        if (!said) { tlog(`>>> first audio: "${text.slice(0, 40)}"`); sendEvent({ type: 'latency', stage: 'firstAudio', ms: Date.now() - t0 }); }
        said = true;
        sendEvent({ type: 'audio', seq: ++seq, text, base64: audio, ...(ms && { ms }) });
      },
      onError(e) { console.warn('[voice-stream] tts error:', e.message); },
    });
    // Whether what was said waits for the owner's reply (assistant/followUp.js). Not on a call: it listens after each
    // answer anyway. A failed check opens no microphone and says why.
    const sendExpects = async (said) => {
      if (callCardId(chatId)) return;
      if (seen()) { sendEvent({ type: 'expects_reply', reply: false }); return; }
      try {
        sendEvent({ type: 'expects_reply', reply: await expectsReply(said) });
      } catch (e) {
        console.warn('[voice/ask-stream] follow-up check failed:', e.message);
        sendEvent({ type: 'expects_reply', reply: false, error: e.message });
      }
    };
    // A client that hung up (barge-in aborts the stream, a dropped connection) hears nothing more: nothing more is
    // synthesized. The answer is still kept in the thread — what of it the owner did not hear comes with their next
    // turn (heard / unheard).
    res.on('close', () => { clearInterval(keepAlive); stopListening(); turn.muted = true; voiceTurns.delete(turnId); if (!res.writableFinished) { floor.leave(who); gone.abort(); screen?.stop(); big.at(ear, 'idle'); } });
    sendEvent({ type: 'turn', id: turnId });
    big.hush(ear);

    try {
      const transcript = typed || (audio ? (await transcribe(audio.buffer, { filename, contentType })).trim() : '');
      tlog(`${typed ? 'typed' : audio ? 'transcribed' : 'attachments only'}: "${transcript.slice(0, 60)}"${attached ? ` +${attached} attached` : ''}`);
      sendEvent({ type: 'latency', stage: 'transcript', ms: Date.now() - t0 });
      const callId = callCardId(chatId);
      if (!(callId && transcript === CALL_START)) sendEvent({ type: 'transcript', text: transcript });
      const helps = keplerOne().helpOrder(place ?? ear, transcript, { fresh }), film = helps ? null : keplerOne().showOrder(place ?? ear, transcript); // rests: a film speaks now, the microphone waits for its name
      if (helps || film || big.readsOn(place ?? ear, transcript)) {
        sendEvent({ type: 'expects_reply', reply: helps, ...(film?.rests && { rests: true }) });
        sendEvent({ type: 'reply_text', text: '' });
        sendEvent({ type: 'done' });
        return close();
      }
      big.heard(place ?? ear, transcript);
      if (transcript) big.at(ear, 'thinking');
      if (!transcript && !attached) {
        sendEvent({ type: 'reply_text', text: '' });
        sendEvent({ type: 'done' });
        return close();
      }

      // A call about an urgent session question (assistant/callTurn.js): the opening
      // and an answer naming an option skip the LLM; the rest reaches it with context.
      let question = interruptionNote + transcript;
      if (callId) {
        const turn = callTurn(callId, transcript);
        if (turn.reply) {
          appendChatMemory(chatId, { question: transcript, reply: turn.reply, sender: senderName });
          tlog(`call fast path: "${turn.reply.slice(0, 40)}"`);
          answer.say(turn.reply);
          await answer.done();
          sendEvent({ type: 'reply_text', text: turn.reply });
          sendEvent({ type: 'done' });
          return close();
        }
        question = turn.agentPrompt;
      }

      // "Open session web-app", said to Kepler One (assistant/one/open.js), also out of another session.
      // … and "allow", or no, to one that waits for a permission (assistant/one/allow.js).
      const onBig = chatId === DASHBOARD_CHAT && !attached && !other && big.here(place), opened = onBig ? (await opens(place, transcript)) ?? (await decides(place, transcript, { start: t0 - (Number(req.body?.spoke) || SPOKE_MS), sure: { 0: false, none: 'none', failed: 'failed' }[req.body?.sure] ?? true })) : null;
      if (opened) {
        if (opened.line || opened.changed || opened.home) await keplerOne().seeSession(); // it stands there before its name is said
        if (opened.home) keplerOne().home(); else if (opened.start) keplerOne().start();
        if (opened.reply) { appendChatMemory(chatId, { question: transcript, reply: opened.reply, sender: senderName }); sendEvent({ type: 'itself' }); answer.say(opened.reply); }
        await answer.done();
        if (opened.line) sendEvent({ type: 'connected', session: opened.line.title, kepler: opened.line.kepler?.name ?? null, lasting: true });
        sendEvent({ type: 'expects_reply', reply: !opened.close, ...(opened.close && { rests: true }) });
        sendEvent({ type: 'reply_text', text: opened.reply });
        if (opened.close) keplerOne().close().catch((e) => console.error(`[voice/ask-stream] Kepler One was not closed: ${e.message}`));
        sendEvent({ type: 'done' });
        return close();
      }

      // Fast-path: check local intent matcher before calling LLM
      const intent = callId || attached || other || (chatId === DASHBOARD_CHAT && sessionTalk.through(place, { fresh })) ? { matched: false } : await matchIntent(transcript);
      if (intent.matched) {
        appendChatMemory(chatId, { question: transcript, reply: intent.reply, sender: senderName });
        // What the owner hears for themselves (the music starts) is written only: a voice would pause it again.
        if (intent.reply && !intent.silent) answer.say(intent.reply);
        await answer.done();
        sendEvent({ type: 'reply_text', text: intent.reply });
        sendEvent({ type: 'tools', toolsUsed: intent.toolsUsed });
        if (intent.silent) sendEvent({ type: 'expects_reply', reply: false });
        else await sendExpects(intent.reply);
        sendEvent({ type: 'done' });
        close();
        return;
      }

      let firstDeltaLogged = false;
      const onTextDelta = (delta) => {
        if (!firstDeltaLogged) { tlog(`first LLM delta`); sendEvent({ type: 'latency', stage: 'firstDelta', ms: Date.now() - t0 }); firstDeltaLogged = true; }
        answer.write(delta);
      };
      const onSaid = () => answer.pause();
      // A step may take a while: the "one moment, let me check" before it is said now, not after it.
      const onToolCall = (name, input) => {
        called.add(String(name).split('__').at(-1));
        sendEvent(stepEvent(name, input));
        onSaid();
      };

      // In a call the agent's 10-15 s must not be silence.
      if (callId && !turn.muted) answer.say(callFiller());

      // Called by the other Kepler's name: it hears this as said in a room of its own, and what it says is spoken here.
      if (other && !attached) {
        through = { session: null, kepler: other.name, speaker: sessionTalk.voiceOf({ kepler: other }) };
        let whole = '', reply = false, told = false;
        const tell = async () => { told = true; await answer.done(); sendEvent({ type: 'reply_text', text: whole }); };
        if (!other.connected) { through = null; answer.say(whole = phrase(AWAY, 'away', { name: other.name })); }
        else {
          sendEvent({ type: 'through', ...through });
          const events = keplers().stream(other.id, 'spoken', { text: question, place, fresh }, { firstMs: 30_000, nextMs: 60_000 });
          gone.signal.addEventListener('abort', () => { events.return(); }, { once: true });
          for await (const e of events) {
            if (e.type === 'text') answer.say(e.text);
            else if (e.type === 'through') sendEvent({ type: 'through', ...(through = { session: e.session, kepler: e.kepler ?? other.name, speaker: sessionTalk.voiceOf({ kepler: other }, e.speaker), lasting: !!e.lasting }) });
            else if (e.type === 'reply_text') { whole = e.text; await tell(); } // at once: whether it waits for a reply, that one still finds out
            else if (e.type === 'expects_reply') reply = !!e.reply;
            else if (e.type === 'connected') sendEvent({ ...e, kepler: e.kepler ?? other.name });
            else if (e.type === 'error') throw new Error(`${other.name}: ${e.message}`);
          }
        }
        if (!told) await tell();
        sendEvent({ type: 'expects_reply', reply });
        sendEvent({ type: 'done' });
        return close();
      }

      const onPicture = (p) => {
        sendEvent({ type: 'picture', url: p.url, ...(p.caption && { caption: p.caption }) });
        if (big.here(place ?? ear)) { const { file, contentType } = keptPicture(path.basename(p.url), { dir: picturesDir }); keplerOne().pictured(place ?? ear, { id: p.url, file, type: contentType }); }
      };

      const asked = keplerOne().asking(place ?? ear);
      const { text: finalText, toolsUsed, toolDetails, via, pictures } = await ask(question, {
        chatId, senderName, said: transcript, voice: true, direct, origin: requestOrigin(req), place, fresh, signal: gone.signal, onLine: (to) => { through = to; sendEvent(to ? { type: 'through', ...to } : { type: 'itself' }); }, onTextDelta, onSaid, onToolCall, onPicture,
        ...(images.length && { images }), ...(files.length && { files }),
      }).finally(asked);
      tlog(`answer done${via ? ` (${via})` : ''}: ${(finalText || '').length} chars, ${toolsUsed?.length || 0} tools`);

      // Nothing of it was written as it went (a reply built by tool calls alone): said now.
      if (!firstDeltaLogged && finalText) {
        if (through) { through = null; sendEvent({ type: 'itself' }); } // the session is away: that is the assistant's to say
        answer.say(finalText);
      }
      await answer.done();

      // What was said to a session stands in that session's chat.
      if (finalText && via !== 'through') {
        try { remember(chatId, { question: withAttachments(transcript, images.length, files), reply: finalText, sender: senderName, toolDetails, ...(via && { via }), ...(pictures?.length && { pictures }) }); } catch (_) {}
        const usedNoDistillTools = (toolsUsed || []).some(t => isNoDistillTool(t));
        if (!usedNoDistillTools) {
          distillMemories(transcript, finalText, chatId, { name: senderName }).catch(e => console.warn('[memory] distill error:', e.message));
        }
      }

      // Put through, just now too: the talk goes on, with the session. Said before the answer's end, from which on a room listens.
      const line = chatId === DASHBOARD_CHAT ? sessionTalk.through(place) : null;
      if (line) sendEvent({ type: 'connected', session: line.title, kepler: line.kepler?.name ?? null, lasting: !!line.lasting });
      sendEvent({ type: 'reply_text', text: finalText || '' });
      sendEvent({ type: 'tools', toolsUsed: toolsUsed || [], toolDetails: toolDetails || [] });
      // What was spoken: a written part (code, a table) is not where the answer asks.
      if (line) sendEvent({ type: 'expects_reply', reply: true });
      else await sendExpects(splitSpoken(finalText || '').spoken);
      sendEvent({ type: 'done' });
      close();
    } catch (e) {
      console.error('[voice/ask-stream] error:', e.message);
      // What was written before it is said first: its sound, come after the stream had ended, ended the process.
      await answer.done().catch((err) => console.warn('[voice-stream] the rest was not said:', err.message));
      sendEvent({ type: 'error', message: e.response?.data?.error?.message || e.message || 'unknown' });
      close();
    }
  });

  // POST /api/voice/mute {turnId} — the rest of that answer comes as text only ({type:"text"}), no more speech.
  router.post('/voice/mute', (req, res) => {
    const turn = voiceTurns.get(String(req.body?.turnId ?? ''));
    if (!turn) return res.status(404).json({ error: 'no answer under way with that turnId' });
    turn.muted = true;
    res.json({ ok: true });
  });

  // Long-poll endpoint for the local voiceCompanion process. Holds the
  // request open up to 25s waiting for a proactive voice message to land —
  // well inside the companion's 60 s timeout, so an event-loop hold of a few
  // seconds never makes it time out.
  // On hit: returns base64 audio + metadata, marks the row dispatched. On
  // timeout: 204 No Content (companion will reconnect).
  // The voice companion reports real playback: {text, ms} when a chunk starts,
  // {done:true} when its queue drained — drives the HUD speaking state.
  router.post('/voice/playing', async (req, res) => {
    const { markPlayback, stopSpeaking } = await import('../core/keplerState.js');
    if (req.body?.done) stopSpeaking();
    else markPlayback(req.body?.text, Number(req.body?.ms) || 0);
    res.status(204).end();
  });

  router.get('/voice/proactive/next', async (req, res) => {
    const dropAudio = (audioPath) => fs.rm(audioPath, { force: true }, (e) => {
      if (e) console.warn('[proactive] audio file cleanup failed:', e.message);
    });
    let held = false;
    const claimAndSend = () => {
      for (const stale of retireStaleVoiceMessages()) {
        if (stale.audioPath) dropAudio(stale.audioPath);
      }
      held = !floor.free('pc'); // somebody speaks: tried again as soon as it is quiet
      if (held) return false;
      const row = nextPendingVoiceMessage();
      if (!row) return false;
      let buf;
      try {
        buf = fs.readFileSync(row.audioPath);
      } catch (e) {
        console.warn('[proactive] audio file unreadable:', e.message);
        // Mark dispatched so we don't retry the broken row forever.
        markProactiveDispatched(row.id);
        return false;
      }
      markProactiveDispatched(row.id);
      floor.sounds('pc', playMs(buf));
      res.json({
        id: row.id,
        message: row.message,
        severity: row.severity,
        triggerSource: row.triggerSource,
        sources: row.sources,
        audio: buf.toString('base64'),
        createdAt: row.createdAt,
      });
      dropAudio(row.audioPath);
      return true;
    };

    // Already pending? Return immediately.
    if (claimAndSend()) return;

    // Otherwise, wait for the dispatcher to emit voice-ready.
    let settled = false;
    const onReady = () => {
      if (settled) return;
      if (claimAndSend()) {
        settled = true;
        cleanup();
      }
      // If claim failed (race with another companion), keep waiting.
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      res.status(204).end();
    }, 25_000);
    const quiet = setInterval(() => { if (held && floor.free('pc')) onReady(); }, 500);
    const cleanup = () => {
      clearTimeout(timer);
      clearInterval(quiet);
      proactiveBus.off('voice-ready', onReady);
    };
    req.on('close', () => {
      if (!settled) { settled = true; cleanup(); }
    });
    proactiveBus.on('voice-ready', onReady);
  });

  return router;
}
