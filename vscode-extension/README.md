# Kepler for VS Code

The orbit and the session tabs of [Kepler](../README.md), your self-hosted assistant, inside VS Code.

- **Orbit** (`Kepler: Orbit`, Ctrl+Alt+O): every Claude session at a glance, each a light around Kepler; what needs you
  comes forward as one card, and a click opens a session's chat. Behind Everything are the stations — Backlog, Knowledge,
  Research, Repositories, Settings — and those of the plugins you switched on (Teams, Spotify, the morning edition, …);
  the widgets stand where you put them.
- **Session tabs** (`Kepler: New Session`, `Kepler: Open Session…`): a full Claude session per editor tab, run by the
  Kepler server, so it survives a window reload. Edits open in VS Code's diff editor; the session can read the
  Problems panel.
- **Knowledge net and HUD**: the assistant's knowledge as a graph in the side bar, a status orb in the status bar.
- **Ask, analyze, draft**: `Kepler: Ask`, `Kepler: Analyze Selection`, `Kepler: Draft Ticket from Selection`.

## Requirements

A running Kepler server (`npm start` in the Kepler folder). On its first start it asks for its setup in the browser;
until that is done, the orbit shows a card that leads there.

## Settings

| Setting | Default | What |
|---|---|---|
| `kepler.serverUrl` | `http://127.0.0.1:8081` | Where the Kepler server answers. Another machine: its address, and the remote-access token (`Kepler: Set Remote Access Token`). |
| `kepler.attachSelection` | on | A message from a session tab carries the editor's selection. |
| `kepler.attachOpenFile` | on | A message carries the file open in the editor. |
| `kepler.escapeStopsClaude` | off | Esc in a chat stops the running turn. |
| `kepler.graphRefreshMinutes` | 5 | How often the knowledge net is read again. |

## Pairing the phone app

`Kepler: Pair Phone` shows a QR code with the server's address and its remote-access token; the Kepler app scans it.
Settings › Phone & remote in the orbit shows the same code.

## Privacy

The extension talks only to your Kepler server at `kepler.serverUrl`. It sends no telemetry.

## License

Apache-2.0.
