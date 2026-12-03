# Meeting notes

Your meetings as notes, without a bot in the call: Kepler records what your microphone hears and what the call plays,
transcribes it on this PC once the meeting ends, and writes the notes — a summary, the decisions, the action items, the
open questions. The facts that last (a decision, who owns what, an agreed date) go into the knowledge net, so the
assistant knows them later.

## How it works

- **Nothing is recorded without your click.** While Teams (or another app you list) uses the microphone, the orbit asks
  *Take notes?* — in the widget and in the top bar. The **Take notes** button starts a recording any time, and **Stop**
  ends it. A recording you started from the question stops a minute after the call lets go of the microphone; one you
  started by hand runs until you stop it (at most four hours).
- **Two tracks.** Your microphone and the call's sound are recorded apart, so the notes know what you said and what the
  others said.
- **On this PC.** [whisper.cpp](https://github.com/ggml-org/whisper.cpp) transcribes after the meeting, with a voice
  detector in front. The small model takes about a quarter of the meeting's length.
- **The notes** come from the model you pick (Claude's or Copilot's), in your language. The calendar event running at
  the start gives the title and the people's names, which also help the transcription spell them.

The widget shows the recording (its clock, both levels) and the latest meetings; the station shows every meeting's notes,
its transcript while it is kept, and a question about it to the assistant. The notes also reach the Wire, the morning
edition and the assistant's `meetingNotes` tool.

## What leaves the machine

- The audio never does. It is deleted as soon as it is transcribed (a recording whose transcription failed is kept two
  days for a retry).
- The transcript goes to the model that writes the notes, once a meeting. It is kept on this PC for 30 days (a setting),
  the notes stay.
- The setup downloads whisper.cpp from its GitHub release and the models from Hugging Face, checked against pinned
  SHA-256 checksums.

Tell the people in the meeting that you take notes. In many places recording a conversation needs everyone's consent.

## Requirements

Windows 10 or 11 (the recording uses WASAPI through PowerShell). About 510 MB on disk for the program and the small
model, about 750 MB of memory while a meeting is transcribed.
