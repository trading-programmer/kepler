// Runs in every frame of a page, in a world of its own that the page cannot see: writes down what a person would see, as
// text in reading order, with a number on everything that can be pressed or filled in. A number stays with its thing.
globalThis.kepler ??= (() => {
  const numbers = new WeakMap(), things = new Map(); let last = 0, touched = performance.now();
  const start = () => new MutationObserver(() => { touched = performance.now(); }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  start();
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "HEAD", "META", "LINK", "svg", "IFRAME", "OBJECT"]), ROLES = new Set(["button", "link", "checkbox", "radio", "tab", "menuitem", "menuitemradio", "menuitemcheckbox", "option", "switch", "combobox", "textbox", "searchbox", "slider", "spinbutton"]);
  const BLOCK = /^(block|flex|grid|list-item|table|table-row|flow-root|table-caption)$/, squeeze = (s) => String(s ?? "").replace(/\s+/g, " ").trim(), short = (s, n = 90) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  const seen = (e) => e.checkVisibility?.({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true }) !== false;
  const number = (e) => { let n = numbers.get(e); if (!n) { n = ++last; numbers.set(e, n); things.set(n, new WeakRef(e)); } return n; };
  const kids = (e) => (e.shadowRoot ? [...e.shadowRoot.childNodes] : e.tagName === "SLOT" && e.assignedNodes().length ? e.assignedNodes() : [...e.childNodes]);
  const said = (e) => squeeze(e.innerText || e.textContent || [...e.querySelectorAll("img[alt],[aria-label],title")].map((x) => x.getAttribute("alt") || x.getAttribute("aria-label") || x.textContent).join(" "));
  // a label's own words, without those of the choice or field that lies in it
  const words = (l) => { let t = ""; const go = (n) => { for (const c of n.childNodes) if (c.nodeType === 3) t += c.data; else if (c.nodeType === 1 && !/^(SELECT|TEXTAREA|SCRIPT|STYLE)$/.test(c.tagName)) { t += " "; go(c); t += " "; } }; go(l); return t; };
  function name(e) {
    const by = e.getAttribute("aria-labelledby");
    const label = by ? by.split(/\s+/).map((id) => e.getRootNode().getElementById?.(id)?.textContent).join(" ") : e.getAttribute("aria-label") || [...(e.labels ?? [])].map(words).join(" ");
    return squeeze(label || (/^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName) ? (/^(submit|button|reset)$/.test(e.type) ? e.value : e.placeholder || e.title || e.name || e.id) : said(e) || e.title || e.getAttribute("alt")));
  }
  function kind(e, css) {
    const t = e.tagName, role = e.getAttribute("role");
    if (t === "INPUT") return e.type === "hidden" ? null : /^(checkbox|radio)$/.test(e.type) ? "box" : /^(submit|button|reset|image)$/.test(e.type) ? "button" : e.type === "file" ? "file" : "field";
    if (t === "TEXTAREA" || (e.isContentEditable && !e.parentElement?.isContentEditable)) return "field";
    if (t === "SELECT") return "choice";
    if (t === "BUTTON" || t === "SUMMARY") return "button";
    if (t === "A" && e.href) return "link";
    if (ROLES.has(role)) return /check|radio|switch|option/.test(role) ? "box" : /text|search|spin/.test(role) ? "field" : role === "link" ? "link" : "button";
    if (/^(DIV|SPAN)$/.test(t) && !role && e.getAttribute("aria-label") && !e.querySelector("a,button,input,select,textarea,[role],[tabindex]")) return "button"; // named for those who cannot see it: there is something to it
    // a plain element made to be pressed: the hand over it, and not over what it lies in
    return css.cursor === "pointer" && t !== "LABEL" && getComputedStyle(e.parentElement ?? e).cursor !== "pointer" && (squeeze(e.textContent) || e.getAttribute("aria-label")) && !e.querySelector("a,button,input,select,textarea") ? "button" : null;
  }
  function shown(e, k) {
    const n = number(e), off = e.disabled || e.getAttribute("aria-disabled") === "true" ? " off" : "", label = short(name(e), k === "link" ? 80 : k === "box" ? 240 : 100);
    const looks = (k === "button" || k === "link") && e.hasAttribute("aria-label") ? squeeze(e.innerText) : "", also = looks && !low(label).includes(low(looks)) ? ` (${short(looks, 80)})` : "";
    if (k === "field") { const v = e.isContentEditable ? squeeze(e.innerText) : e.type === "password" ? "•".repeat(Math.min(8, e.value.length)) : e.value ?? ""; return `[${n} field${off}] ${label}${v ? ` = "${short(squeeze(v), 120)}"` : ""}`; }
    if (k === "choice") return `[${n} choice${off}] ${label} = "${squeeze(e.selectedOptions[0]?.text)}" of ${[...e.options].slice(0, 12).map((o) => squeeze(o.text)).join(" / ")}${e.options.length > 12 ? ` / … ${e.options.length} in all` : ""}`;
    if (k === "box") return `[${n} box${off} ${e.checked || /true|mixed/.test(e.getAttribute("aria-checked") ?? e.getAttribute("aria-selected") ?? "") ? "on" : "off"}] ${label}`;
    if (k === "file") return `[${n} file] ${label}`;
    return `[${n}${k === "link" ? "" : " button"}${off}${e.getAttribute("aria-expanded") === "false" ? " closed" : ""}] ${label || (k === "link" ? `(to ${short(e.getAttribute("href"), 60)})` : "(no name)")}${also}`;
  }
  function read() {
    const lines = []; let line = "", link = null;
    const flush = () => { const s = squeeze(line); if (s && s !== "|" && s !== lines.at(-1)) lines.push(s); line = ""; };
    const walk = (node) => {
      if (node.nodeType === 3) { if (node.data.trim()) line += node.data.replace(/\s+/g, " "); else if (line && !line.endsWith(" ")) line += " "; return; }
      if (node.nodeType !== 1 || SKIP.has(node.tagName) || node.getAttribute("aria-hidden") === "true" && !node.querySelector("a,button,input")) return;
      const css = getComputedStyle(node);
      if (css.display === "none" || (css.display !== "contents" && !seen(node) && !(node.tagName === "INPUT" && node.labels?.length))) return;
      const block = BLOCK.test(css.display), k = kind(node, css);
      if (node.tagName === "LABEL" && node.control && node.control.type !== "hidden" && !k) { for (const c of node.querySelectorAll("a[href],button,input,select,textarea")) walk(c); return; } // its words are said with what it names
      if (block) flush();
      if (k === "link") { const same = link && link.href === node.href && name(link) === name(node); link = node; if (same) return; }
      if (k) { line += ` ${shown(node, k)} `; if (k !== "link" || block) flush(); return; }
      if (node.tagName === "IMG") { const a = squeeze(node.alt); if (a && a.length > 2 && !`${lines.at(-1) ?? ""}${line}`.includes(a)) line += ` (picture: ${short(a, 70)}) `; return; }
      if (node.tagName === "BR") return flush();
      if (/^H[1-6]$/.test(node.tagName)) line += `${"#".repeat(Number(node.tagName[1]))} `;
      if (/^T[DH]$/.test(node.tagName) && node.previousElementSibling) line += " | ";
      for (const c of kids(node)) walk(c);
      if (block) flush();
    };
    if (document.body) walk(document.body);
    flush();
    return lines;
  }
  const get = (n) => { const e = things.get(n)?.deref(); return e?.isConnected ? e : null; };
  const low = (s) => squeeze(s).toLowerCase().replace(/[“”"'’]/g, "");
  // By its number or by its words: exactly those words first, then beginning with them, then holding them; what is on the screen before what is not.
  function find(what, kinds, words) {
    const by = what.match(/^(.+?)\s+@\s+(.+)$/);
    if (!words && /^\d+$/.test(what)) { const e = get(Number(what)); return e ? { e } : { none: `there is no ${what} on the page any more` }; }
    const all = [], add = (root) => { for (const e of root.querySelectorAll("*")) { if (e.shadowRoot) add(e.shadowRoot); const css = getComputedStyle(e), k = kind(e, css); if (k && (!kinds || kinds.includes(k)) && css.display !== "none" && (seen(e) || e.labels?.length)) all.push([e, low(name(e)), k]); } };
    add(document);
    const w = low(by ? by[1] : what);
    if (by) {
      const far = (e) => { let n = 0; for (let x = e; x; x = x.parentElement ?? x.getRootNode().host, n++) if (low(x.innerText).includes(low(by[2])) || [...(x.querySelectorAll?.("[aria-label],img[alt]") ?? [])].some((y) => low(y.getAttribute("aria-label") ?? y.alt).includes(low(by[2])))) return n; return Infinity; };
      const hit = all.filter(([, s]) => s.includes(w)).map(([e, s, k]) => [e, far(e), k, s]).filter(([, n]) => n < Infinity).sort((a, b) => a[1] - b[1]);
      if (!hit.length) return { none: null };
      if (hit[1]?.[1] === hit[0][1]) return { none: `"${what}" fits several: ${hit.filter((h) => h[1] === hit[0][1]).slice(0, 6).map(([e, , k]) => shown(e, k)).join("  ")}` };
      return { e: hit[0][0] };
    }
    for (const fits of [(s) => s === w, (s) => s.startsWith(w), (s) => s.includes(w)]) {
      const hit = all.filter(([, s]) => fits(s)); if (!hit.length) continue;
      const names = new Set(hit.map(([, s]) => s)); // several things of the same words do the same more often than not; different words do not
      if (names.size > 1 || hit.length > 1) { const inside = hit.filter(([e]) => { const r = e.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && !e.disabled; }); if (names.size > 1 || (kinds == null && hit.length > 3)) return { none: `"${what}" fits several: ${hit.slice(0, 6).map(([e, , k]) => shown(e, k)).join("  ")}` }; return { e: (inside[0] ?? hit[0])[0] }; }
      return { e: hit[0][0] };
    }
    // words that belong to nothing pressable: many pages listen on any element, so the words themselves are pressed
    if (!kinds) for (const e of document.body.querySelectorAll("*")) if (!SKIP.has(e.tagName) && !e.children.length && low(e.textContent) === w && seen(e)) return { e };
    return { none: null };
  }
  // real: a link that leads to another page and does nothing else; post: the button of a form that sends something
  const manner = (e) => { const a = e.closest?.("a[href]"), h = a?.getAttribute("href") ?? ""; return { real: !!a && !/^(#|javascript:)/i.test(h) && a.getAttribute("role") !== "button", post: e.form?.method === "post" && e.type === "submit" }; };
  return {
    read, quiet: () => performance.now() - touched,
    // where to press: the middle of what is seen of it, after it was brought into view
    async spot(what, kinds, words) {
      const f = find(what, kinds, words); if (!f.e) return f;
      let e = f.e; if (e.tagName === "INPUT" && !seen(e) && e.labels?.length) e = e.labels[0];
      if (e.disabled) return { none: `${shown(f.e, kind(f.e, getComputedStyle(f.e)) ?? "button")} is switched off` };
      e.scrollIntoView({ block: "center", inline: "center", behavior: "instant" }); await new Promise((r) => { requestAnimationFrame(() => r()); setTimeout(r, 120); }); // a window that is covered draws nothing
      const r = [...e.getClientRects()].find((x) => x.width > 1 && x.height > 1) ?? e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
      let top = document.elementFromPoint(x, y); while (top?.shadowRoot) { const t = top.shadowRoot.elementFromPoint(x, y); if (!t || t === top) break; top = t; }
      const free = top && (top === e || e.contains(top) || top.contains(e) || e.getRootNode().host?.contains(top));
      return { x, y, free: !!free, over: free || !top ? null : short(squeeze(top.innerText) || top.tagName.toLowerCase(), 50), n: number(f.e), name: short(name(f.e), 80), kind: kind(f.e, getComputedStyle(f.e)) ?? "button", main: self === top_(), ...manner(f.e) };
    },
    push(n) { const e = get(n); if (!e) return false; e.click(); return true; },
    focus(n) { const e = get(n); if (!e) return false; e.focus(); if (e.select) e.select(); else if (e.isContentEditable) { const r = document.createRange(); r.selectNodeContents(e); const s = getSelection(); s.removeAllRanges(); s.addRange(r); } return true; },
    // dates, times, colours and sliders take no typing: their value is set
    set(n, text) { const e = get(n); if (!e || !/^(date|time|datetime-local|month|week|color|range)$/.test(e.type)) return false; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(e, text); for (const t of ["input", "change"]) e.dispatchEvent(new Event(t, { bubbles: true })); return true; },
    value(n) { const e = get(n); return e ? (e.isContentEditable ? e.innerText : e.value ?? "") : null; },
    // what Enter (or the space bar) would set off where the cursor is, or null; in a place for a message Enter mostly sends it
    enter(enter) {
      let e = document.activeElement; while (e?.shadowRoot?.activeElement) e = e.shadowRoot.activeElement;
      if (!e || e === document.body || e.tagName === "IFRAME") return null;
      const on = (b) => ({ name: name(b), kind: "button", ...manner(b) });
      if (/^(button|link|box)$/.test(kind(e, getComputedStyle(e)) ?? "") && !/^(checkbox|radio)$/.test(e.type)) return on(e);
      if (!enter) return null;
      if (e.isContentEditable || e.tagName === "TEXTAREA" || /messag|nachricht|comment|kommentar|reply|antwort/i.test(name(e))) return { name: "send", kind: "button" };
      const b = e.form?.querySelector("button:not([type=button]),input[type=submit]"); return b ? on(b) : null;
    },
    choose(n, text) { const e = get(n), w = low(text), o = [...e.options].find((x) => low(x.text) === w || x.value === text) ?? [...e.options].find((x) => low(x.text).includes(w)); if (!o) return { none: `there is no "${text}" among ${[...e.options].slice(0, 20).map((x) => squeeze(x.text)).join(" / ")}` }; e.value = o.value; e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); return { ok: squeeze(o.text) }; },
    // of the fields filled in just now, those that stand empty again as their form is about to go out
    lost(n, fields) { const b = get(n)?.closest("button,input"); return b?.form && b.type === "submit" ? fields.filter((f) => { const e = get(f); return e && e.form === b.form && !e.value; }) : []; },
    empty: (fields) => fields.filter((f) => { const e = get(f); return e && e.value === ""; }),
    element: (n) => get(n), where: () => ({ y: Math.round(scrollY), high: document.documentElement.scrollHeight, screen: innerHeight }),
  };
  function top_() { try { return window.top; } catch { return null; } }
})();
