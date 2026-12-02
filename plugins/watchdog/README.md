# Watchdog

Watches what matters to you, and alerts you only when something is really off.

## What it does

- Surveys the tools this machine can reach (the MCP servers of your Claude setup and Kepler's active plugins) and keeps a watch plan of health and change signals.
- Reads them every few minutes without any AI and judges each against its own history.
- Sends a read-only investigation round only when something stands out or changed, and every morning.
- Alerts you only when a round is confident; your answers teach it what matters.

## What you need

A few words on what to watch (its first setting), and the tools it should look at connected.

## Cost

The watching itself costs nothing. At the default cadence, about three rounds a day and a survey a week: about $0.21 a day on the default fast model, more on a larger one. The daily budget (default $2) caps it either way. On one of Copilot's models a round costs premium requests instead, about one to three times the model's multiplier, capped at 10 a day by default.
