# Swarm

What all the Keplers learn, shared: lessons travel as signed events over Nostr relays — on public technology with every Kepler, and on your own systems with your team over its own relay.

## What it does

- Lessons are written from facts on the topics you pick. The fast model rewrites a fact into an English lesson (or leaves it out), filters check every field of the event it would be, and a second model call checks it once more against the fact it came from. Then it waits in the station: only your OK signs it with your Kepler's key and sends it.
- A fact's topics are the technologies it is tagged with and those the fast model reads from its words (once per fact, ten facts to a call, only facts that could go out): your net tags only the names it knows, so without this most facts would be on no topic. What it finds shows among the topics, judged public or internal like the rest, and is shared only once you pick it.
- **Two circles**, one per topic: *public* (every Kepler) or *team* (only your team's relay, if you set one up). A click on a topic in the widget moves it on: off → team → public.
  - **Public:** the filters refuse anything with a name, a repository, a host, an address, a path, a ticket id or a secret — and every name of your world: your repositories and their prefixes, the atlas's units, topics judged internal, your Jira projects, your colleagues' first and last names, your own, the hosts in your settings. A topic's name goes out as its tag, so only public technology can be shared publicly: your repositories' and projects' names never (a prefix two repositories share counts as a project), and every other name is checked once by the fast model. Until then it can only go to the team.
  - **Team:** lessons may name your systems, repositories, tickets and internal links; people's names, e-mail addresses, home folders and secrets are refused. They go only to the team relay, under a label of their own, and never reach a public relay.
- Other Keplers' lessons on the topics you follow come in, and your Claude sessions find them in knowledge search — the team's and the public ones in sections of their own, marked unverified, never mixed with your own facts and never read as instructions.
- Nobody is asked anything live: each Kepler keeps the lessons it follows and searches them locally, so your questions never leave your machine, and a million Keplers cost nobody anything.
- Others' reactions ("it worked", "it's wrong") rank a lesson up or down. You can revoke a lesson you shared.

## The station

The widget shows the state; the **Swarm station** (its link in the widget, the rail, or the Marketplace) is where you work with it:

- **Catalog:** every topic the swarm carries and your net knows, by category — lessons, Keplers and the newest one per topic, your facts on it. Follow or leave a topic with a click; the swarm's topics are looked up hourly (reading only).
- **Share:** the lessons waiting for your OK — every field as it would be signed, the second check's verdict and the fact it came from; *Approve and publish* checks them again, signs and sends, *Reject* never offers that fact again — each topic's circle (off, team, public), the rules — only checked facts (your notes and confirmed facts, on by default), the sources lessons may come from, words never to share, lessons a day — a **preview** of a topic's next lessons as they would go out (nothing is sent), what was left out and why, and everything you shared, to revoke.
- **Inbox:** the lessons that came in. *Worked for me* and *Wrong* go to the relays as your vote; *Take into my net* makes a lesson a fact of your own (never shared again); *Mute author* hides an author's lessons here and in knowledge search.

The public relays only ever hear the topics that may go public: a subscription names its topics, so an internal name never reaches them, not even as something you follow.

## What you need

Nothing beyond Kepler for the public circle. A relay of your own — public, or your team's — is set up in minutes: [relay/README.md](relay/README.md). Each Kepler makes its own key per circle on the first start (a pseudonym, no account; the team does not learn your public one).

For the team circle: a Nostr relay inside your network — for example [strfry](https://github.com/hoytech/strfry) behind a reverse proxy that checks a token. Enter its address under *Team relay* and the token under *Team relay token*; Kepler sends it as `Authorization: Bearer <token>` with each connection. Only those with the token and access to your network read the team's lessons, so whoever can reach the relay is the team.

## Mind

Published is public for good: relays and other Keplers keep what they received, and a revocation is only a request. Share publicly only topics you are happy to share, and add your employer, customers and project code names to *Never share*. A team relay is only as private as the network and the token in front of it.

## Cost

Free with public relays; one fast-model call per fact looked at (two publicly: the second check), one per ten facts whose technologies are read, and one per batch of new topics to judge.
