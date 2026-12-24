# WiZ lights

Say "light off in the living room", "bedroom to 30 percent", "make it warmer" or "everything off", to the assistant by voice
or in the chat, or tap a room in the **Lights** widget. Kepler talks to the lamps directly, over your home network.

- **Voice and chat.** On and off, brightness, one step brighter, darker, warmer or cooler, a white in Kelvin, a colour, a
  scene, for a room, one lamp or the whole home. Said through an Echo of the Rooms plugin without a room, it is the room you
  speak in, once both have the same name.
- **The widget.** Each room with a switch; a click on its name opens brightness, white, colour, scenes and its lamps.
- **What others switch shows here too.** The lamps are asked once a minute what they do, so the WiZ app, Alexa or a wall
  switch and Kepler get along. Nothing is changed in your WiZ account, and nothing else loses its access.

## Setting it up

1. In the WiZ app, allow **local communication** (Settings › Security).
2. Switch the plugin on and restart Kepler, on a computer in the same home network as the lamps. **Test connection** says how
   many answer.
3. Name the rooms in the widget. A lamp only knows a number for its room in the WiZ app, not its name. **Show me** switches a
   lamp for a second and a half, so you see which one it is.

**A lamp is missing?** One that is off at its wall switch has no power and cannot be found. It shows up within a minute once
it has. Networks that keep their devices apart (a guest network, "client isolation") hide the lamps as well.

## Daily rhythm

A lamp that follows a rhythm of the WiZ app's, where the light changes with the time of day, shows as *rhythm*. It stops
following once you set its brightness or white by hand. "Light back on automatic", or **Back to its rhythm** in the widget,
lets it follow again; so does switching it off and on. The rhythm itself is set in the WiZ app.

## What it does not do

- No timetables of its own: ask the assistant to set itself a timer.
- Some newer lamps want signed commands (the app's export for local integrations holds the key). They show what they do, but
  refuse to be switched from here: *Invalid params*.
- Tried with white lamps (modules `SHTW`) with firmware 1.35 and 1.39. Colour lamps, dimmable ones and plugs are only tested
  against a made-up lamp.

## Privacy

Everything stays in your home network: UDP port 38899, unencrypted, as WiZ's own app does it there. Whoever is in that
network can switch the lamps, with or without Kepler. No request goes to WiZ. The names and addresses of your lamps are kept
in Kepler's own database.
