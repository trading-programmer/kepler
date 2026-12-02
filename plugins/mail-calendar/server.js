// Mail & calendar: the provider switch (Google, or Microsoft via an ICS feed and a mail drop), the syncs, the
// assistant's reminders of events, mail triage, and the owner's open reminder questions in the chat's context.

export default async function activate(ctx) {
  const { default: createGoogleRouter } = await import("../../api/google.js");
  const { default: createMailCalendarRouter } = await import("../../api/mailCalendar.js");
  ctx.apiRouter((router) => {
    router.use(createGoogleRouter());
    router.use(createMailCalendarRouter());
  });

  ctx.task({ name: "calendar-sync", every: 60, delay: 90, run: async () => (await import("../../assistant/calendarSync.js")).syncCalendarIfDue() });
  // The live feed (the wire plugin): meetings moved, added or cancelled, and the mail that needs the owner.
  const { calendarFeed, mailFeed } = await import("./feed.js");
  const db = await ctx.db();
  const { timezone } = ctx.identity;
  const when = (iso) => new Date(iso).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit", timeZone: timezone() });
  ctx.feed(calendarFeed({ db, when }));
  ctx.feed(mailFeed({ db }));
  ctx.task({ name: "calendar-reminders", every: 60, delay: 120, run: async () => (await import("../../assistant/calendarReminders.js")).runCalendarReminders() });
  ctx.task({
    name: "mail-sync",
    every: 60,
    delay: 45,
    run: async () => {
      // A failed sync must not skip the triage of mail already in: triage runs regardless, then the error surfaces.
      let syncError = null;
      try {
        await (await import("../../assistant/mail.js")).syncMail();
      } catch (e) {
        syncError = e;
        ctx.log.error("mail sync failed, triaging anyway:", e?.stack || e);
      }
      await (await import("../../assistant/mailTriage.js")).triageMail();
      if (syncError) throw syncError;
    },
  });

  // A reminder's open question ("are you going?"), so the owner's answer in any channel finds its event.
  ctx.chatContext(async () => (await import("../../assistant/calendarReminders.js")).openQuestionsBlock() || null);

  const { mailCalendarTools } = await import("./tools.js");
  for (const t of mailCalendarTools()) ctx.tool(t);

  // The chosen provider can deliver: Google connected with Gmail and Calendar access, or the ICS feed answers and a
  // drop folder exists.
  ctx.testConnection(async () => {
    const { mailCalendarProvider } = await import("../../assistant/mailCalendar.js");
    const provider = mailCalendarProvider();
    if (provider === "off") return { ok: false, detail: "the provider is off: pick Google or Microsoft under \"Mail and calendar from\"" };
    try {
      if (provider === "google") {
        const { getConnectionStatus } = await import("../../integrations/google/oauth.js");
        const s = getConnectionStatus();
        if (!s.configured) return { ok: false, detail: "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are not set" };
        if (!s.connected) return { ok: false, detail: "the Google account is not connected yet: Settings › Mail & Calendar › Connect" };
        if (s.missingScopes.length) return { ok: false, detail: `connected as ${s.email}, but without ${s.missingScopes.join(", ")}: connect again` };
        const { listCalendars } = await import("../../integrations/google/calendar.js");
        const calendars = await listCalendars();
        return { ok: true, detail: `connected as ${s.email}; ${calendars.length} calendars` };
      }
      const { resolveDropDirs } = await import("../../assistant/mailDrop.js");
      const icsUrl = process.env.OUTLOOK_ICS_URL?.trim();
      if (!icsUrl) return { ok: false, detail: "no Outlook calendar (ICS link) entered" };
      const res = await fetch(icsUrl, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) return { ok: false, detail: `the ICS feed answers ${res.status}` };
      if (!(await res.text()).includes("BEGIN:VCALENDAR")) return { ok: false, detail: "the ICS link gives no calendar" };
      // Mail is optional: the calendar works without a drop folder.
      const dirs = resolveDropDirs();
      return {
        ok: true,
        detail: dirs.length
          ? `the calendar answers; mail drop in ${dirs.join(", ")}`
          : "the calendar answers. No mail drop folder yet — optional: a Power Automate flow saving mail into OneDrive - <organization>/Kepler/mail",
      };
    } catch (e) {
      return { ok: false, detail: e.message };
    }
  });
}
