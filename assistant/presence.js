// assistant/presence.js — can the assistant speak up right now? The signal is the synced calendar (Mail & Calendar):
// a running meeting means "don't speak". Kepler asks Microsoft Graph for chat scopes only, never presence.

import { inMeetingNow } from "./calendarSync.js";
import { getConfig } from "../core/config.js";

/** True when a voice interruption would land well: not in a meeting,
 *  not while the owner is coding in VS Code (only if opted in, unless urgent). */
export async function isInterruptible({ severity } = {}) {
  // Coding-flow gate — OFF by default: someone who works in coding sessions all day would never be spoken to, and
  // while an agent works the owner is often just waiting (a good moment). The explicit Do Not Disturb switch is the
  // owner's own say. Opt in via config.
  if (getConfig().colleague?.respectCodingFlow === true && severity !== "high") {
    try {
      const { isInFlow } = await import("./colleague.js");
      if (await isInFlow()) return false;
    } catch { /* no flow signal — fall through */ }
  }
  return !inMeetingNow();
}
