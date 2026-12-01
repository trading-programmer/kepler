# Timers

The assistant can wake itself: "look at the dashboard again every hour until midnight", "remind me in 20 minutes", "check
the build at 15:00". It sets the timer itself with `timerSet` — a time, some minutes from now, or every some minutes
until a time or for a number of times — and writes down the task for later.

When a timer rings, the assistant runs a turn of its own in your thread with all its tools, does the task, and tells you
in a sentence or two: spoken at the PC, pushed to the phone when you are away, quiet in the mute window. When there is
nothing worth telling, it stays quiet.

- `timerList` shows its timers, `timerCancel` ends one; your turns carry a line with the timers set.
- Timers live in the database and outlast a restart. A ring missed while Kepler was down is made up within an hour and
  skipped after that.
- Limits: at least half a minute ahead, at most a week; repeating at most every 5 minutes and always with an end; 20
  timers at a time.
