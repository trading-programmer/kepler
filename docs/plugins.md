# Writing a Kepler plugin

Everything optional in Kepler is a plugin: Jira, Teams, Spotify, the watchdog, the morning edition, the Live Earth at
the orbit's centre. A plugin can add background tasks, HTTP routes, chat tools, context for the assistant's turns,
sources for research and the morning edition, and widgets or whole stations to the orbit.

The smallest working plugin is in [`examples/plugins/hello-widget`](../examples/plugins/hello-widget). Copy it to
`data/plugins/hello-widget`, switch it on in the Marketplace, restart Kepler, and it shows a widget in the orbit.

## Layout

```
my-plugin/
  plugin.json     the manifest (required)
  server.js       export default async function activate(ctx) { … }   (optional)
  ui.js, ui.css   loaded into the orbit page                           (optional)
  icon.svg        its icon in the Marketplace (.svg or .png, ≤ 100 kB)   (optional)
  README.md       its page in the Marketplace                          (optional)
  package.json    the plugin's own npm dependencies                     (optional)
```

The folder is named after the plugin's id. Built-in plugins live in `plugins/`, installed ones in `data/plugins/`.
Plugins of your own that should stay out of Kepler's repository live in a folder of your choosing: list it under
Settings › System › Plugins (config `pluginDirs`), and every subfolder there with a `plugin.json` is a plugin, shown as
*local*. A local plugin is trusted like a built-in one: it may mount routes at `/api/` (`apiRouter`).

## plugin.json

```json
{
  "id": "my-plugin",
  "name": "My plugin",
  "version": "0.1.0",
  "description": "One sentence: what it does for the owner.",
  "author": "Your name",
  "license": "Apache-2.0",
  "homepage": "https://github.com/you/my-plugin",
  "kepler": ">=0.1.0",
  "category": "productivity",
  "icon": "icon.svg",
  "readme": "README.md",
  "screenshots": [{ "file": "screenshots/widget.png", "caption": "The widget in the orbit" }],
  "platforms": ["win32", "darwin", "linux"],
  "defaultEnabled": false,
  "server": "server.js",
  "ui": { "scripts": ["ui.js"], "styles": ["ui.css"] },
  "themes": [{ "id": "night", "title": "Night" }],
  "settings": [
    { "key": "baseUrl", "label": "Server address", "help": "Where your instance runs.", "type": "text", "default": "" },
    { "key": "intervalMinutes", "label": "Check every", "type": "number", "default": 15, "min": 5, "advanced": true }
  ],
  "secrets": [
    { "env": "MY_PLUGIN_TOKEN", "label": "API token", "help": "Create one under Profile › Tokens.", "url": "https://example.com/tokens", "required": true }
  ],
  "setup": {
    "summary": "Connects Kepler to Example so it can …",
    "cost": "Free with an Example account",
    "docsUrl": "https://example.com/docs/api-tokens",
    "steps": ["Create an API token in Example.", "Paste it below and press **Test connection**."]
  }
}
```

| Field | Meaning |
|---|---|
| `id` | lowercase letters, digits and dashes, 2–40 characters; the folder's name |
| `kepler` | the Kepler versions it runs on: `">=0.1.0"`, optionally `"<0.3.0"` after it |
| `category` | `work`, `code`, `communication`, `productivity`, `media`, `system` or `fun` |
| `platforms` | leave out when it runs everywhere |
| `icon`, `readme`, `screenshots` | its page in the Marketplace: an icon (.svg or .png), a README (markdown: headings, lists, code, bold, links; its first heading is dropped, the page shows the name), up to 8 screenshots (.png, .jpg, .webp, .svg) with a caption each. Files of the plugin's own; only these are served |
| `settings[].type` | `bool`, `number`, `text`, `textarea`, `select` (with `options`), `list` (strings) or `model` |
| `settings[].copilot` | `true` on a `model`: Copilot's own models are offered beside Claude's, saved as `"copilot:<id>"` (`core/providers.js` `modelChoice` tells them apart; the plugin runs it there) |
| `settings[].shownFor` | `{ "model": "<key of a model setting with copilot: true>", "provider": "claude" \| "copilot" }`: the setting shows only while that model runs on the provider — one of Copilot's, or a Claude model while background work runs on Copilot — a budget in dollars for Claude, in premium requests for Copilot |
| `settings[].choices` | a `list` the owner picks from: `true` loads them on a click, `"auto"` as soon as the setting shows. `server.js` exports `choices(key)` → `[{ value, label?, group?, first? }]`, or `{ unavailable: "why", plugin: "<id>" }` when what they need is not there yet (another plugin not connected) |
| `secrets[].env` | an environment variable name; stored in `data/secrets.env`, never shown again |
| `setup` | what the setup wizard and Settings show: a summary, what it costs, a docs link, markdown steps; `{{origin}}` in them is this Kepler's own address (`http://127.0.0.1:<port>`), for a redirect URI |
| `themes` | up to 8 themes for the orbit's centre and background instead of the Earth: `[{ "id", "title", "screensaver"? }]` — see [Themes](#themes) |

Settings are kept in `data/config.json` under `plugins.<id>`. Switching a plugin on or off, and installing one, takes
effect at the next start (the Marketplace has a restart button).

## server.js

```js
export default async function activate(ctx) {
  ctx.task({
    name: "sync",
    every: () => ctx.settings().intervalMinutes * 60,   // seconds, or a function read at each restart of the task
    delay: 60,                                          // first run after this many seconds
    requiresWorkNetwork: false,                         // wait while the work network (VPN) is down
    requiresClaude: false,                              // wait while background work is held; or () => model: that model's provider's hold
    run: async () => { /* … */ },
  });

  ctx.router((r) => r.get("/status", (req, res) => res.json({ ok: true })));  // GET /api/plugins/my-plugin/status

  ctx.tool({
    name: "lookUpThing",
    description: "Looks up a thing in Example. Use it when the owner asks about …",
    schema: { query: z.string() },     // a zod raw shape (import { z } from "zod")
    handler: async ({ query }) => "…a short text answer…",
    outward: false,                    // true for tools that do something: send, create, trigger, set a timer
    ownerOnly: false,                  // true for tools only the owner's own channels may use
    seen: undefined,                   // (args) => true where the owner sees what it did (a light): a room says nothing then
  });

  // A few lines for the assistant's turn, or null. readOnly: the owner's other Kepler asks, the answer leaves this computer.
  ctx.chatContext(async ({ chatId, question, readOnly }) => null);
  // A player, for a bare "pause": the one that plays is paused, and the owner is asked when two do.
  ctx.playing({ key: "example", label: () => "Example", playing: async () => true /* false; null: cannot tell */, pause: async () => {}, resume: async () => {} });
  ctx.researchSource({ key: "example", label: "Example", search: async (query) => [{ title, text, url }] });
  ctx.briefingSource({ key: "example", title: "Example", read: async ({ sinceIso }) => "what happened since" });
  ctx.proactiveSignals(async () => [{ text: "The nightly import failed", severity: "med" }]);
  // A source for the live feed (the Wire plugin): what changed since the last read, one plain line an item.
  ctx.feed({
    key: "example", label: "Example", how: "its changes · one request a read",
    network: () => false,                                     // true: it waits while the work network (VPN) is down
    read: async ({ since, state, call, free }) => {           // since: the last read's start (ISO), null the first time
      call();                                                 // count each request; free() one that cost nothing (a 304)
      return [{ id: "example:42:closed", at: "2026-12-02T10:15:00Z", text: "PROJ-42 closed: Login page", actor: "Dana",
        place: "web-app", url: "https://…", refs: ["PROJ-42"], mine: false, level: "normal" }];
    },
  });
  ctx.testConnection(async () => ({ ok: true, detail: "signed in as …" }));
  // An account the owner signs in to (OAuth): Settings shows whether they did and offers connectUrl. Cheap, no network.
  ctx.account(() => ({ connected: false, detail: "account not connected", connectUrl: "/api/my-plugin/connect" }));
  // The mascot's look: the sprite the figure draws instead of the core one (1024 px PNG or WebP, eyes painted out,
  // background cut out — core/mascot.js spriteOf), its id changing with it; null for the core look. Cheap, no network; one plugin at a time.
  ctx.mascot(() => ({ id: "3", file: "/path/to/3-sprite.png" }));

  // Answers KeplerOrbit.send("my-plugin", "refresh", data). origin: the page is at the "pc" or on the "phone" — pass it to
  // work the owner orders there (assistant/operator.js assign), which is then reported there.
  ctx.orbit.on("refresh", async (data, { origin }) => ({ items: [] }));
  // ctx.orbit.broadcast("changed", { … }) reaches every open orbit page

  ctx.onStart(async () => { /* after the server listens */ });
  ctx.onStop(() => { /* on shutdown */ });
}
```

What a plugin can use:

| | |
|---|---|
| `ctx.settings()` / `ctx.saveSettings(patch)` | its settings, defaults from the manifest |
| `ctx.secret("MY_PLUGIN_TOKEN")` | a declared secret, or null |
| `await ctx.db()` / `await ctx.migrate(1, "CREATE TABLE my_plugin_items (…)")` | the SQLite database; prefix your tables with your id |
| `await ctx.llm({ prompt, systemInstruction, model })` | one Claude call on the owner's account, within their daily budget |
| `await ctx.memory.add(text, { entities })` / `ctx.memory.search(query)` | the knowledge net |
| `await ctx.notify({ text, severity, pictures?, origin?, place? })` | tell the owner (spoken at the PC, on the phone when away); `origin: "phone"`: the end of something they began there, so it goes to the phone alone, and a tap on it opens the plugin's station `place` (its `id`); `pictures`: `[{ url, caption? }]` kept by `assistant/chatPictures.js` `keepPicture`, shown with the message in the conversation |
| `await ctx.import("work/jira.js")` | one of Kepler's own modules by its path in Kepler, wherever the plugin lives (a plugin outside `plugins/` cannot reach them by a relative path) |
| `ctx.identity` | `ownerName()`, `assistantName()`, `languageName()`, `timezone()` … |
| `ctx.log.info/warn/error` | prefixed with the plugin's id |

Activation runs once at start, before the rest of Kepler is loaded: declare there, do the work in tasks, routes and
handlers. Import Kepler's heavier modules lazily inside them. A plugin whose `activate` throws is marked as failed and
the others go on.

A feed source (`ctx.feed`) is read by the Wire plugin every few minutes while it is on. Items that name the same
ticket (a key of the projects Kepler knows: Settings › Knowledge › Ticket projects and the Jira plugin's), the same pull
request (`refs: ["pr:owner/repo#12"]`) or the same `group` become one story. Keep `id` stable: an item already kept is
skipped, so a read's window may overlap the last one. For a rate limit throw an error with `status: 429` (and
`retryAfter` in seconds): the source waits that long; any other error waits 5, 10, 20 … minutes, at most an hour.

## ui.js

The orbit page loads the plugin's scripts and styles inline. Register widgets (small sections in the orbit's column)
and stations (a full pane with a button in the rail):

```js
KeplerOrbit.registerWidget({
  plugin: "my-plugin",
  id: "status",
  title: "Example",
  render: (state) => `<div class="k">Example</div><button type="button" data-act="refresh">Refresh</button>`,
  events: { click: (target) => { if (target.dataset.act === "refresh") KeplerOrbit.send("my-plugin", "refresh", {}); } },
});

KeplerOrbit.registerStation({
  plugin: "my-plugin",
  id: "main",
  title: "Example",
  icon: '<svg viewBox="0 0 24 24">…</svg>',
  mount: (root, api) => ({ render() { root.innerHTML = "…"; }, escape() { return false; } }),
});

KeplerOrbit.on("my-plugin", "changed", (data) => { /* a broadcast */ });

// A line of its own in the orbit's top bar, shown while render gives some HTML.
const line = KeplerOrbit.registerBar({ plugin: "my-plugin", id: "line", render: (state) => state.text ?? "", events: { click: () => {} } });
line.set({ text: "Deploy running" });

KeplerOrbit.ask("What failed in the last deploy?");                          // the assistant's bar: written in and sent
KeplerOrbit.startSession({ cwd: "C:/code/web-app", prompt: "Look into …", title: "Deploy failure" });
KeplerOrbit.open("https://example.com/build/42");                           // the owner's browser
```

Keep styles under a class of your own (`.my-plugin …`) so they don't touch the orbit's, and give your elements class
names of your own too (`my-plugin-…`): the orbit styles some short names on the whole page (`.ghost`, `.hd`), and
those rules reach a plugin's elements as well. A widget whose plugin registers a station gets the station's `open` in
its head, as the built-in widgets have. A station is at most 1100 px wide and scrolls; `wide: true` gives it the
pane's whole width and leaves the scrolling to it (a canvas, a map).

In the phone's app (`window.keplerApp` is there then) a station has no button by itself. With `touch: () => ({ title, note,
button, busy })` it gets a line in the Kepler's sheet; `busy`, a few words, shows under the Kepler's name in the list while
there is something at work, and a tap there renders the station with `render("busy")`. `null`: no line. `registerStation`
returns `refresh()` to ask again. The station then has the whole screen, and Back asks its `escape()` first.

## Themes

A theme replaces what the orbit shows at its centre and behind it; the built-in one is the Earth. The manifest lists
a plugin's themes, its `ui.js` gives each its look:

```json
"ui": { "scripts": ["theme.js"], "styles": ["theme.css"] },
"themes": [{ "id": "night", "title": "Night", "screensaver": "theme.js" }]
```

```js
KeplerOrbit.registerTheme({
  plugin: "my-plugin",
  id: "night",
  apply: ({ stage, globe }) => {          // the stage, and the round box at its centre where the Earth was
    const el = Object.assign(document.createElement("i"), { className: "my-plugin-moon" });
    globe.append(el);
    return () => el.remove();             // taking it off again: leave the page as it was
  },
  start: { colors: ["#7cc8ff", "#ffbe78"], points: () => [[0, 0, 1]] },  // optional: how Kepler comes up with this theme
});
```

While a theme stands, the stage carries `data-theme="<plugin>/<id>"` (scope the styles to it), the Earth's pictures
and its Sun are hidden and the globe is not drawn. Settings › General › Look lists the Earth and every
running plugin's themes to pick from. The pick is one for every client — the PC, the phone, the tablet — and kept
while the plugin is off (the Earth shows then). `screensaver` is a script the screensaver loads instead of drawing the
Earth: it has the black page to itself (put what it draws before `#warm`, the night filter), `KeplerOrbit` is not there.

Before the first orbit after a start, Kepler comes up: what it remembers gathers as points of light and becomes the
Earth, or with a theme a plain ball in the orbit's blue. `start` makes that the theme's own: `colors` for the light and for
the memories, `points` for a shape of up to a few thousand `[x, y, z]` within 1 of the centre (seen from +x, z up).

## Publishing to the marketplace

The short way: put the folder into `plugins/` of a fork and open a pull request ([CONTRIBUTING.md](../CONTRIBUTING.md)). Merged,
it comes with Kepler for everyone.

To keep the plugin in a repository of your own, list it in the registry instead: `registry/index.json` in this repository (or
the URL in config `plugins.registryUrl`). An entry pins your plugin to a commit:

```json
{ "id": "my-plugin", "name": "My plugin", "description": "…", "author": "You", "repo": "https://github.com/you/my-plugin",
  "commit": "<40-character commit hash>", "path": null, "version": "0.1.0", "kepler": ">=0.1.0", "category": "productivity" }
```

Open a pull request that adds your entry. Reviewers read the code at that commit; a new version is a new commit hash.
Kepler installs it with `git clone`, checks the manifest, and installs npm dependencies with `--ignore-scripts`.

A plugin runs with Kepler's rights. Ask only for the secrets you need, send data only where the owner expects it, and
say in your README what leaves the machine.
