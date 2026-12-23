// In-process EventEmitter bridging the dispatcher and the /api/voice/proactive/next
// long-poll endpoint. The dispatcher emits 'voice-ready' once a row's
// audioPath is written; the long-poll handler awakes and claims the row.
// Pure pub/sub — no buffering. Late subscribers don't get past events.

import { EventEmitter } from "events";

class ProactiveBus extends EventEmitter {}

const bus = new ProactiveBus();
// Multiple companion processes (laptop + future second machine) could each
// hold one open long-poll, plus the scheduler may briefly listen during
// tests. Default 10 is too tight for our use case.
bus.setMaxListeners(50);

export const proactiveBus = bus;

export function emitVoiceReady(payload) {
  bus.emit("voice-ready", payload);
}

// A row routed "phone" was written: the app's waiting request (GET /api/chat/proactive-wait) answers.
export function emitPhoneReady() {
  bus.emit("phone-ready");
}
