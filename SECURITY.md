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
OpenAI or a local Ollama), a voice provider (OpenAI, ElevenLabs) and the services your plugins connect to. The Live
Earth plugin downloads public satellite images; it sends nothing about you.
