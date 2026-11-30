#!/usr/bin/env python3
# strfry's write policy for a Kepler relay: it keeps the swarm's events and nothing else — lessons (kind 30078),
# reactions (7) and revocations (5) under a Kepler label, of a sane size. Everything else Nostr sends is refused, so the
# relay stays a Kepler relay and not a free store for the whole network.
#
# strfry starts it once and sends one JSON line per event it receives; it answers one line each: accept or reject.
# KEPLER_RELAY_LABELS: the labels this relay keeps, comma-separated — "kepler.swarm" for a public relay,
# "kepler.swarm.team" for a team's.
import json
import os
import sys

LABELS = {x.strip() for x in os.environ.get("KEPLER_RELAY_LABELS", "kepler.swarm").split(",") if x.strip()}
KINDS = {30078, 7, 5}
MAX_CONTENT = 2400  # a team lesson's text with its topics, as Kepler writes it
MAX_TAGS = 24


def verdict(event):
    tags = event.get("tags") or []
    label = next((t[1] for t in tags if isinstance(t, list) and len(t) > 1 and t[0] == "L"), None)
    if event.get("kind") not in KINDS:
        return "this relay keeps only Kepler swarm events"
    if label not in LABELS:
        return "this relay keeps only the labels " + ", ".join(sorted(LABELS))
    if len(event.get("content") or "") > MAX_CONTENT or len(tags) > MAX_TAGS:
        return "too large for a Kepler lesson"
    return None


for line in sys.stdin:
    try:
        request = json.loads(line)
        event = request.get("event") or {}
        why = verdict(event)
    except Exception as e:  # a line strfry sent that this script cannot read: refused, and said why
        event, why = {}, "the write policy could not read the event: %s" % e
    answer = {"id": event.get("id", ""), "action": "reject" if why else "accept"}
    if why:
        answer["msg"] = "blocked: " + why
    print(json.dumps(answer), flush=True)
