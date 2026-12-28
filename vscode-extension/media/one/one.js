/* Kepler One's page (assistant/one/pages.js serves it): dark until it fills the screen, the film, then the one thing there is.
   Written for browsers from 2018 on (a television's): no ?., ??, no Animation.finished. What it draws there has to be cheap: a
   television shows a video without effort, and moves transform and opacity; it is too slow for shadows and for drawing the film. */
(function () {
  "use strict";
  var d = document, story = JSON.parse(d.getElementById("story").textContent), $ = function (id) { return d.getElementById(id); };
  var stage = $("stage"), wait = $("wait"), full = false, shown = false, leaving = false, restTimer = 0;
  var LEAD = 1, FILM = 9.2, REST_MS = 180000; /* the video's second of black in front; the film's length; quiet for so long: rest */

  function say(what, more) {
    var x = new XMLHttpRequest(), m = more || {};
    m.what = what;
    m.page = story.page;
    x.open("POST", "said");
    x.setRequestHeader("Content-Type", "application/json");
    x.onerror = function () { if ((m.tries = (m.tries || 0) + 1) < 4) setTimeout(function () { say(what, m); }, 400); };
    x.send(JSON.stringify(m));
  }
  window.onerror = function (m, u, l) { say("error", { message: m + " (" + String(u).split("/").pop() + ":" + l + ")" }); };

  function fit() { d.documentElement.style.fontSize = Math.min(innerWidth, innerHeight * 16 / 9) / 100 + "px"; }
  fit();
  addEventListener("resize", fit);
  function clock() { $("clock").textContent = new Date().toLocaleTimeString(story.locale, { hour: "2-digit", minute: "2-digit" }); }
  clock();
  setInterval(clock, 5000);

  /* ── the one thing there is: what was understood, or the question while nothing is ── */
  var IDLE_MS = 25000, READ_MS = 170000, shownText = null, swap = 0, idler = 0;
  function put(text, greet) {
    if (text === shownText && !said && !atHome) return;
    var n = text.length, grows = !said && shownText !== null && text.slice(0, 8) === shownText.slice(0, 8), first = shownText === null || grows; /* still being said: it only grows */
    shownText = text;
    clearTimeout(swap);
    if (!first) { $("one").className = "off"; $("say").className = "off"; }
    swap = setTimeout(function () {
      clearAnswer();
      $("ask").textContent = n > 260 ? "\u2026" + text.slice(n - 260).replace(/^\S*\s/, "") : text;
      $("ask").className = greet ? "" : n < 40 ? "s1" : n < 90 ? "s2" : n < 170 ? "s3" : "s4";
      $("greet").textContent = greet || "";
      $("one").className = "";
    }, first ? 0 : 260);
  }
  /* ── the answer: its words come with the voice, and stay to be read ── */
  var asides = ""; /* what the owner said while the overview stands there: it stays until there is an answer */
  function leaveHome() { if (!atHome) return; clearAnswer(); shownText = asides; asides = ""; $("greet").textContent = ""; }
  var said = false, spokenWords = 0, whole = null, at0 = 0, kept = null; /* kept: the answer before, with its question */
  var reading = false, stood = null; /* the owner moved it by a word; what of the session's own stands there */
  function clearAnswer() { if (belt) clearTimeout(belt.timer); belt = null; quiet = 0; atHome = false; reading = false; stood = null; said = false; spokenWords = 0; whole = null; at0 = 0; stage.className = stage.className.replace(/ ?(?:said|own|home|must)\b/g, ""); $("text").innerHTML = ""; jump(0); $("text").style.transition = $("text").style.transform = $("text").style.fontSize = $("say").style.top = $("say").style.height = ""; $("say").className = ""; }
  /* the answer begins under the question, one line or two, and ends where it always does */
  function under() {
    var box = $("say").style, q = $("one"), rem = parseFloat(d.documentElement.style.fontSize);
    box.top = box.height = "";
    if (!$("ask").textContent) return;
    var top = q.offsetTop + q.offsetHeight + 1.5 * rem, end = $("say").offsetTop + $("say").offsetHeight;
    box.top = top / rem + "rem";
    box.height = (end - top) / rem + "rem";
  }
  function answering() { /* the question goes up, small */
    if (said) return;
    said = true;
    clearTimeout(swap);
    $("ask").textContent = shownText === story.ask ? "" : shownText;
    $("greet").textContent = "";
    $("one").className = $("ask").className = "";
    if (stage.className.indexOf("said") < 0) stage.className += " said";
    under();
  }
  var count = function (t) { return (t.match(/\S+/g) || []).length; };
  var turnNow = null, spokeUp = false; /* whose words stand there; whether the owner has said something since */
  function says(words, turn) {
    if (!words || opened) return;
    if (turn && turn !== turnNow) { /* another answer, or something said unasked: not into the text before it */
      if (said && !spokeUp) { keep(); clearAnswer(); shownText = $("ask").textContent = ""; }
      turnNow = turn;
      spokeUp = false;
    }
    stop();
    leaveHome();
    answering();
    spokenWords += count(words);
    if (whole) { uncover(spokenWords); return; }
    if (!$("text").firstChild) $("text").style.fontSize = SIZES[begins()] + "rem";
    var s = d.createElement("i");
    s.className = "n";
    s.textContent = words + " ";
    $("text").appendChild(s);
    setTimeout(function () { s.className = ""; }, 30);
    follow(s);
  }
  /* all of it is written: laid out as it will stay, uncovered as far as the voice is */
  /* as large as it fits, down to what is still read from a sofa; what is longer is read on */
  var SIZES = [2.35, 2.1, 1.9, 1.72, 1.56];
  function begins() { return session ? 2 : 0; } /* a session says more than the assistant: smaller from its first sentence on */
  function fitted() { /* what is being read to them already does not grow any more */
    for (var i = spokenWords ? begins() : 0; i < SIZES.length; i++) { $("text").style.fontSize = SIZES[i] + "rem"; if (height() <= 1) return; }
  }
  function answer(html, written) {
    stop();
    leaveHome();
    answering();
    var box = $("text"), walk, nodes = [], n;
    box.innerHTML = html;
    fitted();
    walk = d.createTreeWalker(box, NodeFilter.SHOW_TEXT, null, false);
    while ((n = walk.nextNode())) if (/\S/.test(n.nodeValue)) nodes.push(n);
    whole = [];
    nodes.forEach(function (t) {
      var f = d.createDocumentFragment();
      t.nodeValue.split(/(\s+)/).forEach(function (w) {
        if (!/\S/.test(w)) { f.appendChild(d.createTextNode(w)); return; }
        var e = d.createElement("i");
        e.textContent = w;
        e.className = whole.length < spokenWords ? "" : "n";
        whole.push(e);
        f.appendChild(e);
      });
      t.parentNode.replaceChild(f, t);
    });
    if (written || !playing.length) uncover(whole.length, true); /* what is not read out is there at once, from its beginning on: the voice may still be on its way */
    to(at0); /* it got shorter: never pushed out of sight */
    if (!written && spokenWords) follow(whole[Math.min(spokenWords, whole.length) - 1]);
  }
  function uncover(n, stay) {
    n = Math.min(n, whole.length);
    for (var i = 0; i < n; i++) if (whole[i].className) whole[i].className = "";
    if (n && !stay) follow(whole[n - 1]);
  }
  function keep() { if (whole) { uncover(whole.length, true); kept = { ask: $("ask").textContent, html: own("innerHTML"), size: $("text").style.fontSize, at: Math.min(where(), Math.max(0, height())) }; } }
  function back() {
    clearAnswer();
    shownText = kept.ask;
    answering();
    $("text").innerHTML = kept.html;
    $("text").style.fontSize = kept.size;
    whole = [].slice.call($("text").getElementsByTagName("i"));
    spokenWords = whole.length;
    to(kept.at);
  }
  function height() { return $("text").offsetHeight - $("say").clientHeight; }
  function to(y) { at0 = Math.max(0, Math.min(Math.max(0, height()), y)); $("text").style.transform = at0 ? "translate3d(0," + -at0 + "px,0)" : ""; edges(); }
  function edges() { $("say").className = (at0 > 2 ? "up " : "") + (at0 < height() - 2 ? "down" : ""); }
  function follow(e) { /* from the text's own top: in a table offsetTop counts from the cell */
    var top = e.getBoundingClientRect().top - $("text").getBoundingClientRect().top, end = top + e.offsetHeight, room = $("say").clientHeight;
    if (end > at0 + room * 0.86) to(end - room * 0.6); else if (top < at0) to(top - room * 0.15); else edges();
  }
  function scroll(way) { var room = $("say").clientHeight * 0.75; if (!said && !atHome && kept) back(); reading = true; if (said || atHome) { var y = way === "top" ? 0 : way === "end" ? height() : where() + (way === "up" ? -room : room); quiet = 0; if (belt) hold(y); else to(y); stir(); tellCard(); } }

  /* ── a text longer than its place runs on by itself, about as fast as one reads, and behind its end it begins again: who
     missed something reads on. Not while somebody speaks, and never what asks for a permission: that has to stand still ── */
  var PAUSE_MS = 6000, LINE_MS = 3200, LONG_MS = 1800000; /* before it runs; for a line; it stays so long, a short one goes earlier */
  var toldHome = false, belt = null, quiet = 0; /* belt: { el: the copy behind the end, length: from one beginning to the next, speed, goes, from, at, timer, since } */
  function pace() { return parseFloat(getComputedStyle($("text")).fontSize) * 1.46 / LINE_MS; }
  function own(what) { var e = belt && belt.el, v; if (e) $("text").removeChild(e); v = $("text")[what]; if (e) $("text").appendChild(e); return v; } /* without the copy */
  function where() { return belt && belt.goes ? Math.min(belt.length, belt.from + (Date.now() - belt.at) * belt.speed) : at0; }
  function jump(y) { var s = $("text").style; at0 = y; s.transition = "none"; s.transform = "translate3d(0," + -y + "px,0)"; void $("text").offsetHeight; }
  function lay() {
    var e = d.createElement("div");
    [].slice.call($("text").childNodes).forEach(function (n) { e.appendChild(n.cloneNode(true)); });
    e.className = "again";
    $("text").appendChild(e);
    belt.el = e;
    belt.length = e.offsetTop;
    belt.speed = pace();
  }
  function roll() { /* one long even move: the television makes it without this script */
    var s = $("text").style, ms = Math.max(0, (belt.length - at0) / belt.speed);
    belt.goes = true;
    belt.from = at0;
    belt.at = Date.now();
    s.transition = "transform " + ms + "ms linear";
    s.transform = "translate3d(0," + -belt.length + "px,0)";
    $("say").className = "up down";
    belt.timer = setTimeout(function () { jump(0); roll(); }, ms);
  }
  function hold(y) { /* moved by a word: it stands there for a moment, then runs on */
    clearTimeout(belt.timer);
    jump(where());
    belt.since = Date.now();
    belt.goes = false;
    $("text").style.transition = "";
    at0 = Math.max(0, Math.min(belt.length, y));
    $("text").style.transform = "translate3d(0," + -at0 + "px,0)";
    belt.timer = setTimeout(roll, PAUSE_MS);
  }
  function stop() { /* its words change */
    quiet = 0;
    if (!belt) return;
    var y = where();
    clearTimeout(belt.timer);
    $("text").removeChild(belt.el);
    belt = null;
    jump(Math.max(0, Math.min(y, height())));
    $("text").style.transition = "";
    edges();
  }
  function lasts() { return films() || !!belt && Date.now() - belt.since < LONG_MS; }
  addEventListener("resize", stop);
  setInterval(function () {
    if (atHome !== toldHome) { toldHome = atHome; say("home", { on: atHome }); } /* there a name alone opens one */
    if (belt) return;
    if (leaving || !(atHome || (said && whole)) || playing.length || at === "thinking" || at === "speaking" || (session && session.ask && session.ask.rights) || height() <= 2) { quiet = 0; return; }
    if (!quiet) quiet = Date.now();
    if (Date.now() - quiet < PAUSE_MS) return;
    if (whole) uncover(whole.length, true);
    belt = { since: Date.now() };
    lay();
    roll();
  }, 500);

  /* ── on the right, the last picture or film somebody showed: a film stands still until the owner says so ── */
  var ROOM = { x: 78.6, y: 25.6, w: 35.6, h: 31, up: 2.2 }, WIDE = { x: 50, y: 28.125, w: 100, h: 56.25, up: 4 }, shown_ = null, stirred = 0; /* where, in rem: its middle, how large at most, and how far a small picture is blown up */
  /* beside the words, or as large as the screen: a picture grows from one to the other, a film is there at once */
  function sized(big) {
    var s = shown_, r = big ? WIDE : ROOM, b = s.box.style, v = s.view, w = v.naturalWidth || v.videoWidth || 16, h = v.naturalHeight || v.videoHeight || 9, was = s.at, rem = parseFloat(d.documentElement.style.fontSize);
    var k = Math.min(r.w / w, r.h / h, s.film ? 1e9 : r.up / rem);
    s.at = { x: r.x, y: r.y, w: w * k };
    b.width = w * k + "rem"; b.height = h * k + "rem"; b.left = r.x - w * k / 2 + "rem"; b.top = r.y - h * k / 2 + "rem";
    stage.className = stage.className.replace(/ ?big/, "") + (big ? " big" : "");
    s.box.className = s.box.className.replace(/ ?wide/, "") + (big ? " wide" : "");
    if (was && !s.film) {
      b.transition = "none";
      b.transform = "translate3d(" + (was.x - r.x) + "rem," + (was.y - r.y) + "rem,0) scale(" + was.w / s.at.w + ")";
      void s.box.offsetHeight;
      b.transition = ""; b.transform = "";
    }
    if (s.big !== big) say("show", { key: s.key, state: big ? "big" : "small" });
    s.big = big;
    s.still = Date.now() + 850;
    hints();
    stir();
    tellCard();
    setTimeout(tellCard, 900);
  }
  function hints() { var s = shown_, f = story.film; s.hint.textContent = s.big ? (s.film && s.state !== "playing" ? f[s.state] + " \u00b7 " : "") + f.back : s.film ? f[s.state] : f.image; }
  function shows(x) {
    var old = shown_, film, box, view, tag = function (name, of) { var e = d.createElement(name); of.appendChild(e); return e; };
    shown_ = null;
    if (old) { old.box.className = "gone"; if (old.film) old.view.pause(); setTimeout(function () { if (old.film) { old.view.removeAttribute("src"); old.view.load(); } $("show").removeChild(old.box); tellCard(); }, 700); }
    stage.className = stage.className.replace(/ ?(?:shows|big)\b/g, "");
    if (!x) return;
    film = x.kind === "video";
    box = tag("div", $("show"));
    view = d.createElement(film ? "video" : "img");
    shown_ = { key: x.key, film: film, box: box, view: view, state: "still", big: false };
    function ready() {
      if (!shown_ || shown_.view !== view || box.className) return;
      if (film && view.duration > 1) view.currentTime = Math.min(2, view.duration / 10); /* many begin in the dark: until it starts, a moment later stands there */
      box.className = "in" + (film ? " film still" : "");
      sized(!!old && old.big && !(session && session.ask));
      stage.className += " shows";
      void box.offsetHeight;
      box.className += " on";
    }
    function fails() { if (shown_ && shown_.view === view) { say("error", { message: "a " + x.kind + " cannot be shown" + (view.error ? ": " + (view.error.message || view.error.code) : "") }); say("show", { key: x.key, state: "gone" }); shows(null); } }
    view.addEventListener(film ? "loadeddata" : "load", ready);
    view.addEventListener("error", fails);
    if (film) { view.preload = "auto"; view.playsInline = true; }
    box.appendChild(view);
    ["a", "b", "c", "e", "ray"].forEach(function (c) { tag("i", box).className = c; });
    var foot = tag("p", box);
    if (film) tag("b", foot).textContent = x.name;
    shown_.hint = tag("span", foot);
    if (film) {
      var bar = tag("u", box);
      tag("s", box);
      var is = function (state) { if (!shown_ || shown_.view !== view || shown_.state === state) return; shown_.state = state; box.className = box.className.replace(/still|playing|paused|ended/, state); hints(); say("show", { key: x.key, state: state }); stir(); };
      view.addEventListener("playing", function () { is("playing"); });
      view.addEventListener("pause", function () { if (!view.ended) is("paused"); });
      view.addEventListener("ended", function () { is("ended"); });
      view.addEventListener("timeupdate", function () { bar.style.transform = "scaleX(" + (view.duration ? view.currentTime / view.duration : 0) + ")"; if (Date.now() - stirred > 20000) { stirred = Date.now(); stir(); } });
    }
    view.src = "show/" + x.key;
  }
  function filmTo(what) {
    var s = shown_, p;
    if (s && s.at && (what === "big" || what === "small")) { if (s.big !== (what === "big")) sized(what === "big"); return; }
    if (!s || !s.film) return;
    if (what === "pause") { s.view.pause(); return; }
    if (what === "again" || s.state === "still") s.view.currentTime = 0;
    softer();
    p = s.view.play();
    if (p && p.then) p.then(null, function (e) { say("error", { message: "the film does not start: " + e.message }); });
  }
  function films() { return !!shown_ && shown_.state === "playing"; }
  function softer() { if (shown_ && shown_.film) shown_.view.volume = at === "idle" ? 1 : 0.15; } /* somebody is talking, or about to */

  /* ── the session the owner is put through to: who it is, and, while nobody speaks, what it asks or said last ── */
  var session = null, news = false, asked = null, opened = false; /* opened: only just, its own words stand there, not what is said about it */
  function meets(s) {
    if (!s && !session) return false;
    var other = (s && s.id) !== (session && session.id), who = $("who"), fresh;
    if (s && !other && s.at === "away") { s.html = session.html; s.ask = session.ask; } /* out of reach for a moment: what stands there stays */
    fresh = !!s && (other || (s.ask && s.ask.id) !== asked || s.html !== session.html);
    news = !!s && (news || fresh);
    session = s;
    if (s && s.ask && s.ask.id !== asked) help(null); /* what it wants from the owner has to be seen */
    asked = s && s.ask ? s.ask.id : null;
    if (/ must\b/.test(stage.className) && !(s && s.ask)) { stage.className = stage.className.replace(/ must\b/, ""); settledAt = 0; } /* answered: neither what to say nor what it was about stays */
    stage.className = stage.className.replace(/ ?(?:sess|step)\b/g, "") + (s ? " sess" + (s.doing ? " step" : "") : "");
    if (other) { /* nothing of one under the name of another */
      kept = null;
      settledAt = 0;
      clearTimeout(swap);
      clearTimeout(settling);
      clearAnswer();
      shownText = $("ask").textContent = $("greet").textContent = "";
      opened = !!s;
    }
    if (!s) {
      news = false;
      setTimeout(function () { if (!session) who.firstChild.textContent = who.childNodes[1].textContent = who.lastChild.textContent = ""; }, 700);
      opened = true; /* that they are back is only heard */
      start();
      return true;
    }
    who.className = s.at;
    who.firstChild.textContent = s.title + (s.kepler ? " \u00b7 " + s.kepler : "");
    who.childNodes[1].textContent = s.state;
    who.lastChild.textContent = s.doing || "";
    if (other) { news = false; stands(); } else settle();
    if (said) under();
    return fresh;
  }
  /* nothing is being said and nothing of what the owner said is still open: the session's own stands there. While it works, one
     word of it follows the other: each stays long enough to be read, and one that is being read on stays for good */
  var READS_MS = 15000, settledAt = 0;
  /* a permission is given only to what stood here, all of it: Kepler is told */
  var card = null, bared = false; /* bared: the film is off the page */
  function bare() { bared = true; tellCard(); }
  function tooWide() { return [$("text")].concat([].slice.call($("text").querySelectorAll("pre, code, table, p, li, h3, h4"))).some(function (e) { var r = e.getBoundingClientRect(), s = $("say").getBoundingClientRect(); return e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0 || r.right > s.right + 1 || r.left < s.left - 1; }); }
  function tellCard() {
    var id = bared && !helping && !(shown_ && (shown_.big || Date.now() < shown_.still)) && !/\b(?:rest|leaving)\b/.test(d.body.className) && stood && session && session.ask && session.ask.rights && stood === session.ask.html ? session.ask.id : null, whole = !!id && height() - at0 <= 2 && !tooWide(), is = id + " " + whole;
    if (is === card) return;
    card = is;
    say("stands", { ask: id, whole: whole });
  }
  function stands() {
    var html = session.ask ? session.ask.html : session.html;
    if (!html) return;
    settledAt = Date.now();
    clearTimeout(swap);
    if (said) keep();
    clearAnswer();
    if (session.ask && shown_ && shown_.big) sized(false); /* what it wants from the owner has to be seen */
    shownText = "";
    stage.className += " own";
    if (session.ask && session.ask.must) {
      $("must").firstChild.textContent = session.ask.must;
      $("must").lastChild.textContent = session.ask.below;
      stage.className += " must";
    }
    answer(html, true);
    stood = html;
    tellCard();
    $("ask").textContent = "";
    $("one").className = "";
  }
  function sameWords(html) { /* the answer they just heard: it stays as it stands, with their question */
    var e = d.createElement("div"), bare = function (t) { return t.replace(/\s+/g, ""); };
    e.innerHTML = html;
    return said && bare(e.textContent) === bare(own("textContent"));
  }
  function settle() {
    if (session && session.ask && stood !== session.ask.html) news = true; /* what it waits for comes back after every word */
    if (!session || !news || playing.length || at === "thinking" || at === "speaking") return;
    clearTimeout(settling);
    settling = setTimeout(function () {
      if (!session || playing.length || at === "thinking" || at === "speaking") return;
      var html = session.ask ? session.ask.html : session.html, left = settledAt + (height() > 2 ? PAUSE_MS + $("text").offsetHeight / pace() : READS_MS) - Date.now(); /* a long one runs through once */
      if (session.at === "working" && (reading || (stood && left > 0))) { settling = setTimeout(settle, Math.max(3000, left)); return; }
      news = false;
      if (html && html !== stood && ((session.ask && session.ask.rights) || !sameWords(html))) stands(); /* a permission stands there as such, with what to say to it */
    }, 1200);
  }
  var settling = 0;

  /* ── the other sessions: who waits for the owner, who has answered ── */
  function others(list, more) {
    var box = $("others"), names = [].map.call(box.children, function (e) { return e.getAttribute("data-of"); }), news = false;
    box.innerHTML = "";
    list.concat(more ? [{ title: "+" + more, kind: "more" }] : []).forEach(function (s) {
      var e = d.createElement("i"), of = s.kind + " " + s.title, known = names.indexOf(of) >= 0;
      e.textContent = s.title.length > 26 ? s.title.slice(0, 25) + "\u2026" : s.title;
      e.setAttribute("data-of", of);
      e.className = s.kind + (known ? " on" : "");
      box.appendChild(e);
      if (!known) { news = news || s.kind !== "more"; setTimeout(function () { e.className += " on"; }, 40); }
    });
    if (news) stir();
  }

  /* ── the overview: all sessions, when the owner calls for it, from anywhere ── */
  var menu = null, atHome = false;
  function start() { /* where Kepler One begins: the assistant and its question */
    clearTimeout(swap);
    clearTimeout(settling);
    if (said) keep();
    clearAnswer();
    if (shown_ && !session) { say("show", { key: shown_.key, state: "gone" }); shows(null); } /* the assistant's own goes with its answer */
    shownText = story.ask;
    $("ask").textContent = story.ask;
    $("greet").textContent = story.greeting;
    $("ask").className = $("one").className = "";
  }
  function home() {
    start();
    atHome = true;
    asides = "";
    $("ask").textContent = story.menu;
    $("greet").textContent = "";
    stage.className += " home";
    $("text").innerHTML = menu || "";
    edges();
    clearTimeout(idler);
    idler = setTimeout(ask, READ_MS);
  }
  function lists() { /* it is different now, and stays where it is */
    var y = where(), goes = belt && belt.goes;
    if (belt) clearTimeout(belt.timer);
    $("text").innerHTML = menu || "";
    if (!belt) { to(at0); return; }
    if (height() <= 2) { belt = null; $("text").style.transition = ""; to(0); return; }
    lay();
    jump(Math.min(y, belt.length));
    if (goes) roll(); else hold(at0);
  }
  /* ── what one can say, over whatever stands there: that waits under it, as it was ── */
  var helping = false, helpTimer = 0;
  function help(html) {
    clearTimeout(helpTimer);
    if (!html && !helping) return;
    helping = !!html;
    if (html) {
      if (films()) filmTo("pause");
      if (shown_ && shown_.big) sized(false);
      $("help").innerHTML = html;
      helpTimer = setTimeout(function () { help(null); }, READ_MS);
    }
    stage.className = stage.className.replace(/ ?help\b/g, "") + (html ? " help" : "");
    say("help", { on: helping });
    stir();
  }
  $("tip").textContent = story.help;
  function ask() { if (lasts()) { idler = setTimeout(ask, 60000); return; } if (session) { news = true; settle(); return; } if (said) keep(); put(story.ask, story.greeting); }
  ask();
  /* what the talk is at: the wave shows it */
  var at = "idle";
  function turnTo(state) {
    at = state;
    stage.className = stage.className.replace(/ ?awake/, "") + (state === "idle" ? "" : " awake");
    softer();
    stir();
    clearTimeout(idler);
    settle();
    if (state === "idle") { if (whole && !playing.length) uncover(whole.length, true); idler = setTimeout(ask, said || atHome ? READ_MS : IDLE_MS); }
  }

  /* ── the assistant's voice, where this screen is the speaker: pieces of sound, one after the other ── */
  var out = null, volume = null, meter = null, levels = null, next = 0, playing = [], turns = {}, decoding = Promise.resolve();
  function sound() {
    if (out) return;
    out = new (window.AudioContext || window.webkitAudioContext)();
    meter = out.createAnalyser();
    meter.fftSize = 512;
    levels = new Uint8Array(meter.fftSize);
    volume = out.createGain();
    meter.connect(volume);
    volume.connect(out.destination);
  }
  function voice(x) {
    sound();
    if (out.state === "suspended") out.resume();
    var raw = atob(x.pcm || x.file), t = turns[x.turn] || (turns[x.turn] = { left: 0, whole: false }), i, v;
    t.left++;
    if (x.file) { /* decoded one after the other, so they stay in their order */
      var bytes = new Uint8Array(raw.length);
      for (i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
      decoding = decoding.then(function () { return new Promise(function (ok) { out.decodeAudioData(bytes.buffer, ok, function (e) { say("error", { message: "a piece of the voice cannot be played: " + (e && e.message) }); ok(null); }); }); })
        .then(function (buf) { if (turns[x.turn] !== t) return; if (buf) queue(buf, x.turn, t, x.words); else { t.left--; played(x.turn); } });
      return;
    }
    var n = raw.length >> 1, pcm = out.createBuffer(1, Math.max(1, n), x.rate), to = pcm.getChannelData(0);
    for (i = 0; i < n; i++) { v = raw.charCodeAt(2 * i) | (raw.charCodeAt(2 * i + 1) << 8); to[i] = (v > 32767 ? v - 65536 : v) / 32768; }
    queue(pcm, x.turn, t, x.words);
  }
  /* on the line, right behind the one before */
  function queue(buf, turn, t, words) {
    var src = out.createBufferSource();
    src.buffer = buf;
    src.connect(meter);
    if (next < out.currentTime + 0.06) next = out.currentTime + 0.12; /* it ran dry, or it is the first */
    src.start(next);
    if (words) t.words = (t.words || []).concat(setTimeout(function () { says(words, turn); }, Math.max(0, (next - out.currentTime) * 1000)));
    next += buf.duration;
    src.onended = function () { playing = playing.filter(function (p) { return p.src !== src; }); t.left--; played(turn); };
    playing.push({ src: src, turn: turn });
  }
  function played(turn) { var t = turns[turn]; if (t && t.whole && !t.left) { delete turns[turn]; say("played", { turn: turn }); if (!session) opened = false; if (whole) uncover(whole.length, true); } }
  function hush(turn) {
    ((turns[turn] || {}).words || []).forEach(clearTimeout); /* what was not said does not come */
    delete turns[turn];
    playing = playing.filter(function (p) { if (p.turn !== turn) return true; p.src.onended = null; try { p.src.stop(); } catch (e) { /* not begun */ } return false; });
    if (!playing.length) next = 0;
  }
  window.oneSpeaks = function () { return playing.length > 0; };
  window.oneVolume = function (v) { if (out) volume.gain.value = v; };
  /* how loud it is right now, 0 to 1 */
  function loud() {
    if (!playing.length) return 0;
    meter.getByteTimeDomainData(levels);
    for (var i = 0, s = 0; i < levels.length; i++) s += Math.pow((levels[i] - 128) / 128, 2);
    return Math.min(1, Math.sqrt(s / levels.length) * 4.5);
  }

  /* ── the voice's line: a breath while nobody speaks, awake while it listens, and the voice itself ── */
  var CALM = { idle: 0.45, listening: 0.85, thinking: 0.3, speaking: 0.35 };
  function wave() {
    var c = $("wave"), g = c.getContext("2d"), t0 = null, last = 0, high = 0, run = 0;
    (function draw(n) {
      requestAnimationFrame(draw);
      if (leaving || d.body.className.indexOf("rest") >= 0 || n - last < 30) return;
      var want = CALM[at] + loud() * 1.15;
      if (t0 === null) t0 = last = n;
      run += (n - last) / 1000 * (at === "idle" ? 1 : at === "thinking" ? 1.6 : 2.4); /* its own time: no jump where it gets faster */
      last = n;
      high += (want - high) * (want > high ? 0.45 : 0.14);
      var T = run, on = Math.min(1, (n - t0) / 1500) * high;
      g.clearRect(0, 0, 1536, 144);
      for (var k = 0; k < 4; k++) {
        g.beginPath();
        for (var x = 0; x <= 1536; x += 8) {
          var e = Math.exp(-Math.pow((x - 768) / 330, 2)) * on, y = 72 + e * Math.sin(x / (18 + k * 5) + T * (1.6 + k * 0.4)) * Math.sin(x / (96 + k * 17) + T * 0.8) * (46 - k * 8);
          if (x) g.lineTo(x, y); else g.moveTo(x, y);
        }
        g.strokeStyle = ["#8fd2ff", "rgba(124,200,255,.5)", "rgba(160,140,255,.5)", "rgba(255,190,120,.45)"][k];
        g.lineWidth = k ? 1.6 : 3;
        g.stroke();
      }
    })(performance.now());
  }

  function stir() { d.body.className = d.body.className.replace(/ ?rest/, ""); clearTimeout(restTimer); restTimer = setTimeout(function rests() { if (lasts()) restTimer = setTimeout(rests, 60000); else if (!leaving) { d.body.className += " rest"; tellCard(); } }, REST_MS); setTimeout(tellCard, 0); }
  function arrived() { wait.className = ""; stage.className += " on"; wave(); stir(); }

  /* ── the film, drawn here (media/boot.js) where the graphics can … ── */
  function calls() {
    var many = function (n, a, b) { return n === 1 ? a : b; }, list = [{ label: "memory", n: story.facts, unit: story.facts ? many(story.facts, "fact", "facts") : "nothing yet", side: "left", at: 1.25 }];
    if (story.voice) list.push({ label: "voice", text: story.voice.text, unit: story.voice.unit, side: "left" });
    list.push({ label: "mind", text: story.mind.text, unit: story.mind.unit, side: "right" });
    if (story.atlas) list.push({ label: "atlas", n: story.atlas, unit: many(story.atlas, "repository", "repositories"), side: "right" });
    return list;
  }
  var PLACE = { x: 78.5, y: 23.5, r: 15.5 }; /* where it stands (one.css #kepler), in rem */
  function live() {
    function plain() { shown = true; say("shown"); arrived(); bare(); }
    Promise.all([window.KeplerBoot.kepler(), d.fonts.load("500 40px D"), d.fonts.load("500 12px M"), d.fonts.load("400 20px S")]).then(function (got) {
      var bed = new Audio("boot.m4a"), film = window.KeplerBoot.play({
        host: d.body, shape: got[0], view: window.KeplerBoot.FRONT, facts: story.facts, cold: [0.43, 0.75, 1], warm: [0.81, 0.91, 1], fonts: { mono: "M", display: "D" },
        place: function () { var rem = parseFloat(d.documentElement.style.fontSize); return { x: PLACE.x * rem, y: PLACE.y * rem, r: PLACE.r * rem }; },
        story: { name: story.name, version: "", greeting: "", systems: story.systems, calls: calls() },
        sound: { play: function () { return bed.play().then(function () { return true; }, function () { return false; }); }, now: function () { return bed.currentTime; }, hold: function () { bed.pause(); }, on: function () { bed.play(); }, end: function () { bed.pause(); } }
      });
      shown = true;
      say("shown");
      arrived();
      if (film) film.done.then(function () { film = null; bare(); }); else bare();
    }).then(null, function (e) { say("error", { message: "the film does not play (" + e.message + ")" }); if (!shown) plain(); });
  }

  /* ── … and as a video where they cannot. A television needs seconds until a video runs: it starts at once, unseen and
     silent, and is shown when it moves and the screen is full. Its words are this page's own. ── */
  function video() {
    var box = $("film"), v = d.createElement("video"), moving = false, over = false, words = [], ring = null;
    v.preload = "auto";
    v.muted = true;
    v.setAttribute("playsinline", "");
    v.src = "film.mp4";
    box.appendChild(v);
    function el(cls, html) { var e = d.createElement("div"); e.className = "w " + cls; e.innerHTML = html || ""; box.appendChild(e); return e; }
    function text(t) { var e = d.createElement("i"); e.textContent = t; return e.innerHTML; }
    var name = el("w-name", text(story.name.toUpperCase()));
    words.push([0.5, function () { name.className += " on"; }], [2.4, function () { name.className = "w w-name off"; }]);
    var rows = { left: 0, right: 0 }, all = calls(), n = { left: 0, right: 0 };
    all.forEach(function (c) { n[c.side]++; });
    all.forEach(function (c, i) {
      var e = el("w-call " + c.side + " " + c.label, "<b></b><i>" + text(c.label.toUpperCase()) + "</i>" + text(c.unit || "")), b = e.firstChild, at = c.at || 3.4 + i * 0.2;
      e.style[c.side] = "4.4rem";
      e.style.top = 24.4 + (rows[c.side]++ - (n[c.side] - 1) / 2) * 12.2 + "rem";
      function put(k) { b.textContent = c.n === undefined ? c.text : Math.round(c.n * k).toLocaleString("en-US").replace(/,/g, "\u2009"); }
      put(0);
      words.push([at, function () { e.className += " on"; var t0 = Date.now(), ms = c.label === "memory" ? 2050 : 700, t = setInterval(function () { var k = Math.min(1, (Date.now() - t0) / ms); put(k); if (k === 1) clearInterval(t); }, 90); }], [5.1, function () { e.className += " off"; }]);
    });
    ring = el("w-ring");
    var count = story.systems.length, part = 360 / Math.max(1, count), every = Math.min(0.06, 1.35 / Math.max(1, count));
    ring.style.setProperty("--arc", 2 * Math.PI * 20.8 * (part - Math.min(1.8, part * 0.2)) / 360 + "rem");
    story.systems.forEach(function (s, i) {
      var e = d.createElement("div"), a = -90 + (i + 0.5) * part;
      e.className = "w-sys" + (Math.cos(a * Math.PI / 180) < 0 ? " back" : "");
      e.style.transform = "rotate(" + a + "deg)";
      e.innerHTML = "<span>" + text(s.toUpperCase()) + "</span>";
      ring.appendChild(e);
      words.push([3.15 + i * every, function () { e.className += " on"; }]);
    });
    words.push([5.1, function () { ring.className += " off"; }]);
    words.sort(function (a, b) { return a[0] - b[0]; });

    function finish() {
      if (over) return;
      over = true;
      arrived();
      v.style.transition = "opacity .6s";
      v.style.opacity = 0;
      setTimeout(function () { bare(); v.pause(); while (box.firstChild) box.removeChild(box.firstChild); }, 900);
    }
    function show() {
      if (shown || !full || !moving) return;
      shown = true;
      say("shown");
      if (v.currentTime > LEAD) v.currentTime = 0;
      v.muted = false;
      v.style.opacity = 1;
      wait.className = "";
      (function follow() {
        if (over) return;
        var T = v.currentTime - LEAD;
        while (words.length && words[0][0] <= T) words.shift()[1]();
        if (T >= FILM) finish(); else requestAnimationFrame(follow);
      })();
    }
    v.addEventListener("timeupdate", function () { if (!moving && v.currentTime > 0.03) { moving = true; show(); } });
    v.addEventListener("error", function () { say("error", { message: "the film does not play (" + (v.error ? v.error.code : "?") + ")" }); shown = true; say("shown"); over = true; arrived(); bare(); });
    function go() { var p = v.play(); if (p && p.catch) p.catch(function () { v.muted = true; }); }
    go();
    setInterval(function () { if (shown && !over && v.paused) go(); }, 250);
    setTimeout(function () { if (!shown) { shown = true; say("shown"); finish(); } }, 30000); /* it never moved: the page without its film */
    return show;
  }

  /* ── full screen: a browser fills it only after somebody pressed something; Kepler presses OK over the remote's line ── */
  var film = story.weak ? video() : null;
  function filled() { if (full) return; full = true; if (!shown) wait.className = "on"; if (film) film(); else setTimeout(live, 700); }
  function isFull() { return !!(d.fullscreenElement || d.webkitFullscreenElement || d.webkitIsFullScreen); }
  function changed() { if (isFull()) setTimeout(filled, 200); }
  d.addEventListener("fullscreenchange", changed);
  d.addEventListener("webkitfullscreenchange", changed);
  var pressed = false;
  function press(ev) {
    var k = ev.keyCode;
    if (k === 27 || k === 10009 || k === 461) { ev.preventDefault(); say("leave"); return; } /* Esc; Back on a Samsung, on an LG */
    stir();
    if (pressed || !story.press) return;
    ev.preventDefault();
    pressed = true;
    say("pressed");
    setTimeout(filled, 2500); /* a browser that never fills the screen shows it as it is */
    var e = d.documentElement, ask = e.requestFullscreen || e.webkitRequestFullscreen;
    if (isFull()) { filled(); return; }
    if (!ask) return;
    try { var p = ask.call(e); if (p && p.then) p.then(null, function () {}); } catch (x) { /* shown as it is */ }
  }
  addEventListener("click", press, true);
  addEventListener("keydown", press, true);
  if (!story.press) setTimeout(filled, 300);

  /* ── the line to Kepler ── */
  var line = new EventSource("events?page=" + story.page);
  function dark(then) { leaving = true; if (films()) filmTo("pause"); Object.keys(turns).forEach(function (k) { hush(+k); }); d.body.className = "leaving"; setTimeout(function () { d.body.className = "leaving gone"; }, 1450); setTimeout(then, 1950); }
  line.onmessage = function (m) {
    var x = JSON.parse(m.data);
    if (x.type === "close" && !leaving) dark(function () { say("left"); });
    if (x.type === "end") over();
    if (leaving) return;
    if (x.type === "at") turnTo(x.state);
    if (x.type === "help") help(x.html);
    else if (/^(?:heard|scroll|film|home|start)$/.test(x.type)) help(null); /* they go on */
    if (x.type === "heard" || x.type === "voice" || x.type === "answer") setTimeout(tellCard, 400); /* it may have given way */
    if (x.type === "show") shows(x.show);
    if (x.type === "film") filmTo(x.to);
    if (x.type === "heard") { if (films()) filmTo("pause"); opened = false; spokeUp = true; if (said) keep(); if (atHome) asides = x.text; else put(x.text); stir(); }
    if (x.type === "voice") voice(x);
    if (x.type === "voiceEnd") { if (turns[x.turn]) turns[x.turn].whole = true; else turns[x.turn] = { left: 0, whole: true }; played(x.turn); }
    if (x.type === "hush") { hush(x.turn); if (whole) uncover(whole.length, true); }
    if (x.type === "says") { says(x.words); stir(); }
    if (x.type === "answer") { if (!opened) answer(x.html, x.written); stir(); }
    if (x.type === "scroll") scroll(x.to);
    if (x.type === "home") { menu = x.html; if (session) meets(null); opened = true; home(); stir(); }
    if (x.type === "start") { if (!session) start(); stir(); }
    if (x.type === "menu") { menu = x.html; if (atHome) lists(); }
    if (x.type === "waiting") others(x.list, x.more);
    if (x.type === "session" && meets(x.session)) stir(); /* minutes passing by wake nobody */
  };
  /* Kepler ended or started again: this page is nobody's any more */
  function over() { line.close(); var v = d.querySelector("video"); if (v) v.muted = true; if (!leaving) dark(function () { if (!story.press) window.close(); }); } /* a television's browser would ask whether to quit, and wait for the answer */
  line.onerror = function () { if (line.readyState === 2) over(); };
  /* something else put over it on a television: no event tells, its browser just stands still, and this ends */
  if (story.press) setInterval(function () { if (!leaving) say("here"); }, 4000);
  say("open");
})();
