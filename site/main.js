// The page's few moving parts: the small copy of Kepler at the top, the film, the plugins, the lines to copy.
(() => {
  const $ = (s) => document.querySelector(s);

  // ── counting: a visit, the line copied, the app taken ── Each fetches a file of a few bytes from GitHub, which counts how
  // often. Nothing about the visitor goes along and nothing is kept in their browser. Always 0.13.0's files: the count stays
  // with the file.
  const COUNT = "https://github.com/trading-programmer/kepler/releases/download/v0.13.0/page-", counted = new Set();
  function count(what) {
    if (location.hostname !== "trading-programmer.github.io" || navigator.webdriver || counted.has(what)) return;
    counted.add(what);
    fetch(`${COUNT}${what}.txt`, { mode: "no-cors", cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer", keepalive: true }).catch(() => { /* offline or blocked: not counted */ });
  }
  count("visit");
  document.addEventListener("click", (e) => { if (e.target.closest?.('a[href$="kepler-android.apk"]')) count("app"); });

  // ── the small Kepler: one session asks after the other, and Allow means go on ──
  const card = $("#card"), kepler = $("#kepler"), star = $("#charges"), said = star.querySelector("span"), hint = $("#hint");
  const ASKS = [
    { who: "Retry failed charges", repo: "billing-api", ask: "It wants to add the attempts column.", cmd: "npm run db:migrate", then: "Adds the attempts column" },
    { who: "Retry failed charges", repo: "billing-api", ask: "It wants to run the tests.", cmd: "npm test", then: "Runs the tests" },
    { who: "Retry failed charges", repo: "billing-api", ask: "All 42 tests pass. Commit it?", cmd: "git commit -m \"Retry failed charges with backoff\"", then: "Commits it", last: true },
  ];
  let at = 0, timer = 0;
  const work = (el, what) => { el.dataset.for = what; el.dataset.s = 1; el.textContent = `${what}, 1 s`; };
  function calm(text, more) { card.classList.add("calm"); card.dataset.calm = more; $("#ask").textContent = text; }
  function show() {
    const a = ASKS[at];
    card.classList.remove("calm");
    for (const k of ["who", "repo", "ask", "cmd"]) $(`#${k}`).textContent = a[k];
    star.className = star.className.replace(/ ?(work|need)/g, "") + " need";
    delete said.dataset.for; said.textContent = "Needs you";
  }
  $("#yes").addEventListener("click", () => {
    const a = ASKS[at];
    star.classList.replace("need", "work"); work(said, a.then);
    calm("Nothing needs you.", "Three sessions are working. Kepler calls you when one needs you.");
    kepler.classList.add("glad"); setTimeout(() => kepler.classList.remove("glad"), 1600);
    hint.textContent = "On your phone it is the same button.";
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!a.last) { at++; show(); return; }
      star.classList.remove("work"); delete said.dataset.for; said.textContent = "Done, just now"; at = 0;
      calm("Retry failed charges is done.", "Two sessions are still working.");
    }, 5200);
  });
  $("#no").addEventListener("click", () => {
    calm("Fine, it waits.", "Its light stays on until you have looked at it.");
    clearTimeout(timer); timer = setTimeout(show, 4200);
  });
  setInterval(() => { for (const s of document.querySelectorAll("#stars [data-for]")) { s.dataset.s = Number(s.dataset.s) + 1; s.textContent = `${s.dataset.for}, ${s.dataset.s} s`; } }, 1000);

  // ── the film: fetched only when somebody wants it ──
  const film = () => {
    const v = document.createElement("video");
    Object.assign(v, { controls: true, autoplay: true, playsInline: true, poster: "img/film.webp", src: "https://github.com/user-attachments/assets/5b2cd92d-c604-4f34-a8f8-ab17784f869f" });
    $("#play").replaceWith(v); v.focus();
  };
  $("#play").addEventListener("click", film);

  // ── the plugins: pressed, one says what it does ──
  const tells = $("#tells"), tiles = [...document.querySelectorAll("#tiles button")];
  function tell(b) {
    for (const t of tiles) t.setAttribute("aria-pressed", String(t === b));
    const name = document.createElement("b"), needs = document.createElement("span");
    name.textContent = b.querySelector("span").textContent; needs.textContent = b.dataset.needs ? ` Needs: ${b.dataset.needs}.` : "";
    tells.replaceChildren(name, ` ${b.dataset.what}.`, needs);
  }
  for (const b of tiles) b.addEventListener("click", () => tell(b));
  if (matchMedia("(min-width: 641px)").matches) tell(tiles.find((b) => b.querySelector("span").textContent === "GitHub") ?? tiles[0]);

  // ── how to install it: the visitor's own system first, and a button to copy ──
  const tabs = [...document.querySelectorAll("[data-os]")];
  function pick(os) {
    for (const t of tabs) t.setAttribute("aria-selected", String(t.dataset.os === os));
    for (const p of document.querySelectorAll("[data-pane]")) p.hidden = p.dataset.pane !== os;
  }
  for (const t of tabs) t.addEventListener("click", () => pick(t.dataset.os));
  if (!/Win/.test(navigator.platform) && /Mac|Linux/.test(navigator.platform) && !/Android|iPhone|iPad/.test(navigator.userAgent)) pick("unix");
  for (const pre of document.querySelectorAll("pre")) {
    const b = document.createElement("button");
    Object.assign(b, { type: "button", textContent: "Copy" });
    pre.addEventListener("copy", () => count("install")); // by hand
    b.addEventListener("click", async () => {
      count("install");
      try { await navigator.clipboard.writeText(pre.querySelector("code").textContent); b.textContent = "Copied"; } catch { b.textContent = "Press Ctrl+C"; getSelection().selectAllChildren(pre.querySelector("code")); }
      setTimeout(() => { b.textContent = "Copy"; }, 2000);
    });
    pre.append(b);
  }
})();
