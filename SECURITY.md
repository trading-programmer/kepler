# Security

Kepler runs on your own machine with your own credentials: your Anthropic API key, the tokens of the tools you connect
(Jira, GitHub, Microsoft 365, …) and read access to your code. Please treat it like any tool that holds those.

## Reporting a vulnerability

Report vulnerabilities privately through GitHub's **private vulnerability reporting** on this repository
(Security → Report a vulnerability). Please do not open a public issue for a security problem. You will get an answer
within a week; fixes are released as soon as they are ready, and you are credited unless you prefer not to be.

## How Kepler protects what it holds

- **Loopback by default.** The server listens on your machine; requests from other devices are refused unless you turn
  on remote access, and then they need the remote-access token (`KEPLER_LAN_TOKEN`) as a bearer header or as the
  cookie the orbit page receives once. Use a private network or Tailscale; do not expose the port to the internet.
- **No cross-site use.** Requests carrying a foreign `Origin`, or marked cross-site by the browser, are refused, so a
  web page you visit cannot drive Kepler through your browser. Loopback requests must name Kepler's own host (DNS
  rebinding).
- **Secrets stay local.** API keys and tokens live in `data/secrets.env` (or your environment). No API returns them;
  Settings and the setup wizard only show whether each one is set. Log lines and anything an integration answers are
  scrubbed of known secrets before they are written or shown to a model.
- **Other Keplers of yours come in by a key of their own.** Off by default. Two Keplers are paired by hand, while
  both have these settings open, with a number that both show, and have a key only they know; the line between them is encrypted with it, and nothing that comes in
  without it is acted on. What each may use this one for (voice, questions, messages, tasks) is checked here on every
  request; tasks are off until you allow them, a question can only read. While the feature is on, devices in your network
  can learn this Kepler's name.
- **The setup is local.** The setup wizard's API only answers on loopback.
- **Outward actions are gated.** Chat tools that act outside Kepler (sending a message, triggering a build, writing to
  Jira) are only available on the owner's own channels, never to people who message you (for example colleagues in
  Teams when auto-reply is on). Writing tools of the shared MCP servers need an explicit confirmation phrase.
- **Unattended runs are fenced.** The runs Kepler starts on its own (research, fact checks, watchdog rounds) go through
  a guard: they may push only `agent/*` branches and cannot merge, release, deploy or call cloud CLIs; the reading ones
  change no file and call only the MCP tools listed as reading.

## Plugins

A plugin runs inside Kepler with Kepler's rights: it can read what Kepler reads and act as Kepler acts. Install
plugins only from authors you trust. Entries in the plugin registry are pinned to a commit, so what was reviewed is
what installs; installing from your own URL is your call. Plugin dependencies are installed with `--ignore-scripts`.

## Your data and third parties

Kepler sends text to the providers you configure: Anthropic (Claude), and optionally an embeddings provider (Voyage,
OpenAI or a local Ollama), a voice provider (OpenAI, ElevenLabs; an offline voice sends nothing) and the services your plugins connect to. The Live
Earth plugin downloads public satellite images; it sends nothing about you.

Once a day Kepler fetches `kepler-version.json` of the newest release from GitHub, to tell you when there is a new version
(`core/updates.js`). The request carries no identifier, no version and nothing about you; GitHub sees your address, as with any
download. GitHub shows the number of downloads, and that is all the people behind Kepler learn: roughly how many are in use.
It is on by default: the setup says so on its last page, a Kepler set up before says it once in the orbit and fetches nothing
until then. Settings › System › *Look for new versions* (`updates.check`) switches it off.

Two days after the setup, at the earliest, the orbit asks once for a star on GitHub (`core/star.js`). Where GitHub's program `gh` is
signed in, Kepler has it look just before that whether that login has starred this repository, and what it is called: two
requests to GitHub with the login `gh` keeps, which Kepler itself never reads. The card names the login, and only a click on it
gives the star. Without `gh` nothing is asked of GitHub, and the card has a link.
