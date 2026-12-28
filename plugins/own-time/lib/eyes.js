// Its eyes: pictures of Kepler as the owner sees it, from a browser of its own on this computer. It names a view and gets
// the picture; the only things ever pressed are the buttons that open a view — never one that does something.
import { z } from "zod";

const MOST = 20;                                   // pictures an evening: each starts a browser
const DESKTOP = { width: 1440, height: 900 }, PHONE = { width: 412, height: 900 };

const same = (a, b) => String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();

/** "orbit", a station's name, "session: <title>" or "changes: <title>" → { path, open }; sessions: the open ones. */
export function viewOf(view, sessions = []) {
  const [, kind, rest] = /^(session|changes)\s*:\s*(.+)$/i.exec(String(view ?? "").trim()) ?? [];
  if (!kind) return { path: "/orbit?look=1", open: same(view, "orbit") ? null : { station: String(view).trim() } };
  const s = sessions.find((x) => same(x.title, rest)) ?? sessions.find((x) => String(x.title ?? "").toLowerCase().includes(rest.trim().toLowerCase()));
  if (!s) throw new Error(`no open session "${rest}"${sessions.length ? `; open: ${sessions.map((x) => x.title).join(", ")}` : "; none is open now"}`);
  return { path: `/session?key=${encodeURIComponent(s.key)}&look=1`, open: kind.toLowerCase() === "changes" ? { changes: true } : null };
}

// Runs in the page before the picture: opens the view, and reads off what else there is to look at.
export function opener(open) {
  const press = (find) => `(() => { const el = ${find}; if (!el) return false; el.click(); return true; })()`;
  return async ({ value, sleep }) => {
    // The views are the places under Everything; what does something instead (the screensaver, a reload) is no view.
    const PLACES = '[...document.querySelectorAll("#oAll .al-out .al-i:not([data-does])")]', everything = press('document.querySelector("#oAllWay")');
    const all = !open?.changes && await value(everything);
    if (all) await sleep(400);
    const names = all ? await value(`${PLACES}.map((b) => b.querySelector("b").textContent)`) ?? [] : [];
    if (all && !names.includes("Settings")) names.push("Settings"); // its sign in the bar
    if (open?.station) {
      const want = JSON.stringify(open.station.toLowerCase());
      const ok = await value(want === '"settings"' ? press('document.querySelector("#oSetSign")') : press(`${PLACES}.find((b) => b.querySelector("b").textContent.toLowerCase() === ${want})`));
      if (!ok) throw new Error(`Kepler has no view "${open.station}"; there are: orbit, ${names.join(", ")}`);
      await sleep(2500);
    } else if (all) await value(everything); // only read: closed again
    if (open?.changes) {
      if (!await value(press(`document.querySelector("#changesView:not([hidden])")`))) throw new Error("this session shows no changes yet");
      await sleep(2500);
    }
    return names;
  };
}

/** look's handler. base: Kepler's own address; shoot: assistant/pageShot.js shootPage; sessions(): [{ key, title }]. */
export function createLook({ base, shoot, sessions }) {
  let taken = 0;
  return async ({ view, phone = false }) => {
    const text = (t, isError = false) => ({ content: [{ type: "text", text: t }], ...(isError && { isError: true }) });
    if (taken >= MOST) return text(`That were ${MOST} pictures, enough for one time.`, true);
    try {
      const open = sessions(), v = viewOf(view, open);
      taken++;
      const shot = await shoot({ url: base + v.path, ...(phone ? PHONE : DESKTOP), waitMs: 1500, prepare: opener(v.open) });
      return { content: [
        { type: "image", data: shot.data.toString("base64"), mimeType: shot.mime },
        { type: "text", text: `Views: orbit${shot.found?.length ? `, ${shot.found.join(", ")}` : ""}.${open.length ? ` Open sessions: ${open.map((s) => s.title).join(", ")}.` : " No session is open now."}` },
      ] };
    } catch (e) { return text(e.message, true); }
  };
}

export const LOOK_ABOUT = `A picture of Kepler as it looks right now. view: "orbit" (the whole of it), the name of a place under Everything (e.g. "Repositories", "Backlog", "Settings"), "session: <title>" for a session's chat, or "changes: <title>" for what a session changed. phone: as on the phone.`;
export const LOOK_SCHEMA = { view: z.string().min(1).max(200), phone: z.boolean().optional() };
