# Voice studio

Makes a voice for Kepler out of a recording. No training, no knowledge of sound: you choose by ear.

1. **Give it a recording**, a video or a minute of yourself talking. When several people talk, it asks whom you want.
2. **Pick the version you like.** It finds the best places by itself, up to six, writes down what is said in them, and lets
   each one say the same sentence. Where music lies under the voice you hear the place twice: as it is, and with the music
   taken out.
3. **Polish it**, if you like: slower or quicker, freer or stricter, with or without the hiss, a sentence of your own.
4. **Give it a name.** It is a live voice of Kepler's from then on: every session can speak with it.

It opens in the orbit, under Everything, at the computer, and from the setup's voice step.

## On the phone

In the phone's app it is behind the Kepler's name: tap it, then **Voice**. There you hear the voices, choose who speaks, and
make one of your own: talk for a minute, or take a file. The recording goes to your computer, which does the work. Put the
phone away meanwhile; it tells you when the versions are ready to hear (within seconds with *Messages at once* on in the
app's settings, else within a quarter of an hour). A recording that cannot be sent waits on the phone until the studio is
open and the computer answers. Taking a voice out again is done at the computer.

## What works well

- One person, about a minute, in a quiet room.
- Someone just talking, as if to a friend. A voice made from reading aloud always sounds like reading.
- For a video up to 400 MB; it listens to the first 20 minutes.

## What it needs

- An Nvidia card with 6 GB, on Windows or Linux: the voice is spoken by Kepler's live voices.
- `ffmpeg`, which opens the recordings.
- The first time it downloads its tools (81 MB), and what of Kepler's own is not there yet: the voice print model (29 MB),
  the offline speech recognition (about 670 MB) and the live voices (about 9 GB).

## Whose voice it is

Only make a voice of your own, or of somebody who agreed; it asks before every recording and notes your answer with the
voice. Everything happens on this computer, nothing is sent anywhere. A recording and its versions are deleted when you start
over, else after three days. The finished voice stays in `data/voices/<name>-studio/` until you delete that folder.
