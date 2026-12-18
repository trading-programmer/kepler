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

## The assistant live

While a meeting is recorded, the **live** switch (named after your assistant; off by default, per meeting) lets the
assistant follow it as it runs — in writing only, it never speaks:

- **A live transcript** on this PC: whisper.cpp hears pieces of the recording as it grows, each ending at a speech pause
  after about 8 seconds (at the latest by 20), so it runs 10 to 25 seconds behind. Its model stays loaded while live is
  on (about 700 MB of memory), its pieces run ahead of the PC's other work, and another meeting's notes wait until it is
  over.
- **Cards** when it has something to add — a fact checked against a source, something from your knowledge (Jira,
  earlier meetings, notes), an open point or a risk, an idea of its own. At most about one a minute. A quick model reads
  each new piece; only a card that needs checking goes to the chat agent, which only reads.
- **Your commands**: say your assistant's name and what to do ("…, create a story for this") into your microphone (the
  call's sound never commands anything; muted in Teams your microphone still records), or type it. It runs in the background with your tools and
  its result lands on a card. A message or mail to a person is never sent on its own: it comes back as a draft, and
  only your tap on **Send** sends it.
- **Pin** a card and it goes into the notes after the meeting; dismiss what you don't need.

The widget shows the recording (its clock, both levels) and the latest meetings; the station shows every meeting's notes,
its transcript while it is kept, and a question about it to the assistant. The notes also reach the Wire, the morning
edition and the assistant's `meetingNotes` tool.

## What leaves the machine

- The audio never does. It is deleted as soon as it is transcribed (a recording whose transcription failed is kept two
  days for a retry).
- While the assistant is live, the transcript of the last minutes goes to the live model with each new piece, and to the
  chat agent for a check or a command. Off, nothing leaves during the meeting.
- The transcript goes to the model that writes the notes, once a meeting. It is kept on this PC for 30 days (a setting),
  the notes stay.
- The setup downloads whisper.cpp from its GitHub release and the models from Hugging Face, checked against pinned
  SHA-256 checksums.

Tell the people in the meeting that you take notes. In many places recording a conversation needs everyone's consent.

## Requirements

Windows 10 or 11 (the recording uses WASAPI through PowerShell). About 510 MB on disk for the program and the small
model, about 750 MB of memory while a meeting is transcribed.
