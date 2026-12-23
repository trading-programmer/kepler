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

  // ── Mail handed over as a file (assistant/mailFiles.js), whatever the provider: a .eml Outlook saved into Downloads,
  // taken within seconds (watched; a look every minute as well), its folder gone with its text. ──
  const fs = await import("node:fs");
  const path = await import("node:path");
  const { DATA_DIR } = await import("../../core/firstRun.js");
  const store = await import("../../core/db.js");
  const { createMailFiles, downloadsDir, mailFilePath, openableFile } = await import("../../assistant/mailFiles.js");
  const filesRoot = path.join(DATA_DIR, "mail-files");
  // Only files that appear after the first start: the .eml already in Downloads are the owner's.
  let since = Number(store.getMeta("mailFiles:since"));
  if (!since) { since = Date.now(); store.setMeta("mailFiles:since", since); }
  const mailFiles = createMailFiles({
    root: filesRoot, dirs: () => [downloadsDir()].filter((d) => fs.existsSync(d)), since: () => since, upsert: store.upsertDroppedMail, log: ctx.log,
  });
  const changed = () => ctx.orbit.broadcast("changed", {}).catch(() => {});
  // A mail handed over: the pages hear which (the PC's opens the station on it).
  const took = (rows) => { if (rows.length) ctx.orbit.broadcast("changed", { took: rows.at(-1).id }).catch(() => {}); };
  let unwatch = null;
  ctx.onStart(() => { unwatch = mailFiles.watch(took); });
  ctx.onStop(() => { unwatch?.(); unwatch = null; });
  ctx.task({ name: "mail-files", every: 60, delay: 20, run: async () => {
    const { mailTextCutoff } = await import("../../assistant/mail.js");
    took(await mailFiles.scan());
    mailFiles.prune(store.keptFileMailIds(mailTextCutoff()));
  } });

  // ── The Mail station (ui/mail.js): the list, a mail with its text and files, Done, and a Claude session from a mail —
  // started by the owner (Session) or given to the operator (Take care of it), its attachments as files. ──
  const { stationMail } = await import("../../assistant/mail.js");
  const { splitQuoted } = await import("../../assistant/mailText.js");
  const { mailDraft, mailBrief } = await import("../../assistant/mailSession.js");
  const { sessionRepos } = await import("../../assistant/teamsSession.js");
  const { listRepos } = await import("../../git/repoRegistry.js");
  const { repoRoots } = await import("../../core/workspace.js");
  const { ownerFirstName } = await import("../../core/identity.js");
  const row = (m) => ({
    id: m.id, from: m.fromAddr, subject: m.subject, receivedAt: m.receivedAt, importance: m.importance, relevance: m.relevance,
    summary: m.summary, action: m.action, due: m.due, dropped: !!m.droppedAt, hasAttachments: !!m.hasAttachments,
  });
  const mailWhen = (iso) => new Date(iso).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: timezone() });
  const mailOf = (id) => {
    const m = store.readMailById(String(id ?? ""));
    if (!m) throw Object.assign(new Error("no such mail"), { status: 404 });
    return m;
  };
  // Where the session works: a local checkout by its path or name; none picked, the first repository root.
  const where = (repo) => {
    if (!repo) {
      const root = repoRoots()[0];
      if (!root) throw new Error("no repository root is set (Settings › Workspace): pick a repository");
      return { cwd: root, isRepo: false };
    }
    const r = sessionRepos(listRepos()).find((x) => x.path === repo || x.name.toLowerCase() === String(repo).toLowerCase());
    if (!r) throw new Error(`no such repository here: ${repo}`);
    return { cwd: r.path, isRepo: true };
  };
  const sessionOf = ({ id, task, repo }) => {
    const m = mailOf(id), w = where(repo);
    const { prompt, title } = mailBrief({ mail: m, task, owner: ownerFirstName(), when: mailWhen });
    return { cwd: w.cwd, isRepo: w.isRepo, prompt, title, files: m.files.map((f) => mailFilePath(filesRoot, m.id, f.name)) };
  };
  ctx.orbit.on("list", () => ({ mails: stationMail().map(row), dropDir: downloadsDir() }));
  ctx.orbit.on("open", (d) => {
    const m = mailOf(d?.id);
    // The whole mail: what is new, and below it the history it quotes (a forwarded mail's point is often down there).
    const { text, history } = splitQuoted(m.fullText ?? m.bodyText ?? m.preview);
    return { ...row(m), to: m.toAddrs, text, history, files: m.files, account: m.account };
  });
  ctx.orbit.on("done", (d) => { store.dismissMail(String(d?.id ?? "")); changed(); return { ok: true }; });
  ctx.orbit.on("draft", (d) => { const r = mailDraft({ mail: mailOf(d?.id), repos: sessionRepos(listRepos()) }); return { task: r.task, repo: r.repo, repos: r.repos }; });
  // The session the owner starts (the page hands it to the host: orbit:pluginSession).
  ctx.orbit.on("session", (d) => { const s = sessionOf(d ?? {}); return { cwd: s.cwd, prompt: s.prompt, title: s.title, files: s.files }; });
  // Kepler at the wheel: the operator takes the task, answers what it is sure of, asks the owner the rest, reports back.
  ctx.orbit.on("handle", async (d, { origin }) => {
    const s = sessionOf(d ?? {});
    const { assign } = await import("../../assistant/operator.js");
    const r = await assign({ task: s.prompt, title: s.title, ...(s.isRepo ? { repo: s.cwd } : { cwd: s.cwd }), files: s.files, origin });
    return { session: r.session, how: r.how };
  });
  // An attachment in its program (Excel for an .xlsx): the PC's own, so only where Kepler runs.
  ctx.orbit.on("openFile", async (d) => {
    const file = openableFile(filesRoot, mailOf(String(d?.id ?? "")), String(d?.name ?? ""));
    const { spawn } = await import("node:child_process");
    spawn("explorer.exe", [file], { detached: true, stdio: "ignore", windowsHide: false }).on("error", (e) => ctx.log.warn(`[mail-files] cannot open ${file}: ${e.message}`)).unref();
    return { ok: true };
  });

  // ── Reply: the owner's own Outlook sends (where the tenant grants Kepler no mail access, it is the only way out of either
  // mailbox) — whom to, the subject, a draft in their voice, and Outlook's compose window opened with it; a text too long
  // for the link goes onto the clipboard instead. ──
  const { replyHeaders, mailtoUrl, draftQuestion, addressesIn } = await import("../../assistant/mailReply.js");
  const { threadLanguage } = await import("../../assistant/teamsInsight.js");
  const { ownerName } = await import("../../core/identity.js");
  const langOf = (m) => threadLanguage([], { text: String(m.fullText ?? m.bodyText ?? m.preview ?? "").slice(0, 3000) });
  ctx.orbit.on("reply", (d) => { const m = mailOf(d?.id); return replyHeaders(m, { ownerName: ownerName(), lang: langOf(m) }); });
  ctx.orbit.on("write", async (d) => {
    const m = mailOf(d?.id);
    const { dispatchChat, fastModel } = await import("../../core/llm.js");
    const { readPrompt } = await import("../../core/workspace.js");
    const r = await dispatchChat({
      systemInstruction: readPrompt("mail-draft.md"), question: draftQuestion({ mail: m, note: d?.note, owner: ownerFirstName(), when: mailWhen, lang: langOf(m) }),
      model: fastModel(), caller: "mail-draft", interactive: true, maxTurns: 1, useCase: "mail-draft",
    });
    const body = String(r?.text ?? "").trim();
    if (!body) throw new Error("the model wrote no draft");
    return { body };
  });
  ctx.orbit.on("compose", async (d) => {
    const to = addressesIn(d?.to), cc = addressesIn(d?.cc);
    if (!to.length) throw new Error("say whom the mail goes to");
    const body = String(d?.body ?? "");
    const { url, bodyInUrl } = mailtoUrl({ to, cc, subject: String(d?.subject ?? ""), body });
    const { spawn } = await import("node:child_process");
    if (!bodyInUrl) {
      await new Promise((resolve, reject) => {
        const ps = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "[Console]::InputEncoding = [Text.UTF8Encoding]::new($false); Set-Clipboard -Value ([Console]::In.ReadToEnd())"],
          { windowsHide: true, stdio: ["pipe", "ignore", "pipe"] });
        let err = "";
        ps.stderr.on("data", (c) => { err += c; });
        ps.on("error", reject);
        ps.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`the clipboard took nothing: ${err.trim().slice(0, 200)}`))));
        ps.stdin.end(body, "utf8");
      });
    }
    // The default mail program's compose window (New Outlook), by the shell's own handler — no shell parses the link.
    spawn("rundll32.exe", ["url.dll,FileProtocolHandler", url], { detached: true, stdio: "ignore" }).on("error", (e) => ctx.log.warn(`[mail] cannot open Outlook: ${e.message}`)).unref();
    return { clipboard: !bodyInUrl };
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
