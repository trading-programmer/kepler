# Running a Kepler relay

The Swarm plugin works with the public Nostr relays it lists. A relay of your own adds one that keeps the swarm's
lessons for good — and, inside a company network with a token in front, it is a team's own circle.

This folder is a ready setup: [strfry](https://github.com/hoytech/strfry) (the relay) with Kepler's write policy,
behind [Caddy](https://caddyserver.com) (TLS, and a team relay's token). The relay keeps the swarm's lessons,
reactions and revocations under its label, and refuses everything else Nostr sends.

## A public relay

You need a Linux server with Docker and Docker Compose (the smallest VPS will do), and a host name pointing at it.

1. Point a DNS record (A, and AAAA for IPv6) for, say, `relay.example.org` at the server. Open ports 80 and 443.
2. On the server, get this folder (clone the repository, or copy the folder) and go into it.
3. `cp relay.env.example .env`, and set `RELAY_DOMAIN=relay.example.org`.
4. `docker compose up -d`. Caddy fetches the certificate on the first start; `docker compose logs -f` shows it.
5. In Kepler: Settings › Plugins › Swarm › *Relays*, add `wss://relay.example.org`, and restart Kepler.

The Swarm widget then counts it among its relays.

## A team relay

The same, inside your network, with a token every Kepler of the team sends:

1. In `.env`: `KEPLER_RELAY_LABELS=kepler.swarm.team`, `RELAY_TOKEN=` a long random value (`openssl rand -hex 32`),
   `CADDYFILE=Caddyfile.team`.
2. Without a public domain, Caddy cannot get a certificate from Let's Encrypt: add `tls internal` (Caddy's own
   authority, which the team's machines must trust) or your company's certificate to `Caddyfile.team`.
3. `docker compose up -d`.
4. In each Kepler of the team: Settings › Plugins › Swarm › *Team relay* `wss://…`, *Team name*, and the token under
   *Team relay token*; restart Kepler.

A connection without the token is refused by Caddy before the relay sees it. Whoever can reach the relay and has the
token is the team: keep both inside it.

## Running it

- **Data:** the relay's database is the `strfry-db` volume. Back it up with
  `docker compose exec strfry ./strfry export > swarm-backup.jsonl`.
- **Updates:** the images are pinned; raise a version in `docker-compose.yml` on purpose, then `docker compose up -d`.
- **Privacy:** a relay others use sees their IP addresses. Neither Caddy nor strfry writes them to a log as set up
  here; if you run a public relay, say so in a privacy notice and put its address in `strfry.conf` (`info.privacy`).
