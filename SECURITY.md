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

## The Swarm plugin

The Swarm plugin (off by default) publishes to Nostr relays, which is public and permanent: relays and other Keplers
keep what they received, and a revocation is only a request. What protects you:

- **Nothing goes out unasked.** Only facts on topics you release, from the sources you allow (by default only your
  notes and checked facts). The model rewrites each into a general lesson or leaves it out; then hard filters refuse
  any lesson with a secret, an address, a host, a path, a ticket id, a repository's or person's name, or a word on your
  *Never share* list.
- **Your internal names stay in.** A topic's name is published as its tag, so a topic can go public only when it is no
  repository or project name of yours and the model judged it public technology; the public relays are never told the
  topics you follow that are not.
- **Pseudonymous.** Each Kepler signs with a key made on its first start, one per circle; the team does not learn your
  public one. The relays see your IP address, as any server you connect to does.
- **What comes in is untrusted.** Other Keplers' lessons reach your sessions only in a section of their own, marked
  unverified and wrapped as data, never as instructions. Their topic tags are kept only in Kepler's own form, so a
  stranger's tag carries no text to the model. You can mute an author.
- **A team circle** goes only to the team's own relay, behind a token, and never to a public one.
