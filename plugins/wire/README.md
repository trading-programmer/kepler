# Wire

What changes in your work tools, as a calm live feed: one story per thing that happened, with a headline and a line of
context.

## What it does

- Every few minutes reads what changed: Jira issues and Confluence pages of the projects and spaces you follow, commits,
  pull requests and reviews, pipeline runs, Teams messages to you, meetings that moved, mail that needs you, and the
  watchdog's alerts — as far as those plugins are on.
- Bundles what belongs together into one story: a ticket's status change, its commits, its pull request and the build
  that followed are one line that unfolds.
- Writes a headline, an importance and, where the items allow it, a sentence of context for each story that changed —
  one model call for all of them, never a fact the tools did not give.
- Shows the stream in a widget in the orbit's column and one headline at a time in its top bar; important stories light
  up once, nothing pops up. The station lists every source with its requests today, the stream of the last week and a
  story's items, with Open, a question to the assistant and a session for it.

## What you need

The plugins of the tools you want in the feed, set up: Jira & Confluence (its projects), GitHub, Jenkins, Teams, Mail &
calendar, Watchdog. Git needs nothing: Kepler's own sync gives the commits. Which Confluence spaces and whether Teams
group chats count is set here, under this plugin's settings.

## Cost

Reading is cheap on the tools' APIs: Jira and Confluence one request each per read, Jenkins one per folder, GitHub one per
repository with its ETag (an unchanged answer costs nothing against its rate limit); Teams, git, Actions runs, the
calendar, mail and the watchdog cost no request at all. A source that is rate-limited waits as long as it was told.

The headlines cost one model call per read in which something changed, ten stories each, capped at 150 a day by
default. On the fast model that is a few cents a day; on one of Copilot's models a premium request times the model's
multiplier each. Without a model (0 calls) the feed shows the tools' own lines.
