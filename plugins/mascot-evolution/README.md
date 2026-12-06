# Mascot evolution

The mascot — the figure the assistant is drawn as in the orbit, on the desk display and in the app — grows with what
you work on. Every so often the model reads what the knowledge net says and picks **one** change: a surface marking, a
ring, a moon for a milestone, an accessory, the glow's tint. The base body, its colours, the visor, the eyes and the pose
never change. You get the new look in the conversation with a sentence on why ("A skipper's cap: sailing season.").

- **Cadence**: at most once a week by default (every two weeks, once a month, or only when you ask). The first change
  comes some minutes after the start.
- **Now**: ask the assistant for a new look (`mascotEvolve`).
- **Back**: every look is kept. `mascotLooks` lists them and why each came; `mascotUseLook` shows one again, `0` the
  base mascot. The next change builds on the look shown.
- **Eyes**: the figure draws its eyes itself, so they can blink and look. A new look whose eyes moved is not kept.

Without an OpenAI key nothing changes and the base mascot stays.

## What leaves the machine

To OpenAI (gpt-image-2, `POST /v1/images/edits`): the current look's picture and a description of the change — only
what to draw, no names. The knowledge net's digest (topic names, recent facts) goes only to your chat model.

## Data

Under `data/mascot-evolution/`: `looks/<n>.png` (each look), `looks/<n>-sprite.png` (what the figure draws),
`history.json` (each change, why, from which look, the image model's token usage), `state.json` (the look shown).
