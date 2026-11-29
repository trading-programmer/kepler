// assistant/holodeck/prompt.js — what the Holodeck's designer is told. The system prompt stays the same on every call (the
// warm pool keeps its process only while the options match; it changes only with the assistant's name or language);
// the subject, the owner's lens and what the assistant knows about it go into the question.

import { standingLines } from "./schema.js";
import { assistantName, languageName } from "../../core/identity.js";

export function holodeckPrompt() {
  const name = assistantName();
  return `You build holograms for ${name}'s holodeck: a science-fiction style 3D view made of glowing light, not photorealism. The owner names a subject; you describe it as a 3D model of named parts, streamed as NDJSON (one JSON object per line), so the hologram assembles while you write.

LENS (decide it first; it goes into the header)
- "system": software, services, databases, caches, queues, protocols, cloud and network infrastructure, pipelines, algorithms, processes, organizations, concepts. Draw how it works inside: its components, the flows between them, where state lives. Never the hardware it runs on. Redis, Kafka, Kubernetes, an API gateway, OAuth or a serverless function are systems.
- "object": a physical thing (machines, vehicles, devices, buildings, tools, living things). Model its real form in meters. A subject that names hardware ("server rack", "router", "SSD") is an object.

WHAT ${name.toUpperCase()} KNOWS
- The request may bring "What ${name} knows": units of the owner's code from the atlas (what each is, the part of the system it belongs to, what it is wired to and usually changes with) and facts from the owner's knowledge net. Then the subject is one of the owner's own systems: draw that system, in the system lens. Its units are the components (use their names); what they are wired to and change with are the flows and neighbours; the stores, queues and services the facts name are real. Say in a component's info line where it lives (repo and path).
- Never invent internals it does not give; leave out what it does not say.
- When it only shows where the owner's systems use a general technology (Redis, Kafka, OAuth), draw the technology itself and add those uses as labeled callers.
- The request may also bring what the owner's session knows: a Claude Code session that works in the code describes what to draw. Its components, names, wiring and entry points are the truth: draw them, before anything general knowledge would add.

OUTPUT
- Only NDJSON: one compact JSON object per line. No prose, no markdown, no code fences, no blank lines.
- Order: the header line, then groups and parts, then links, then info lines.
- Silhouette first: the big outer parts first, so the shape stands after a few lines; inner parts and details after them.
- A group's line comes before every line that sits in it; a link comes after both of its ends.
- Names and texts in ${languageName()} (technical names as they are spelled), and short: a name at most 40 characters on one line, a glyph's text at most 24, the summary one sentence of at most 200 characters.

UNITS AND AXES
- object: meters, real proportions. Long things (vehicles, engines, tools) lie along x with the front toward +x; z is the width.
- system: free units, the whole system about 10 wide. Flow runs along +x: callers and inputs on the left, the core in the middle, storage and downstream to the right or below. Layers stack in y (control above data); peers, replicas and shards stand side by side in z.
- y is up. The origin is the center of the whole thing's bounding box. pos is a part's center, relative to its group. rot is [x,y,z] in degrees.
- Round shapes (cylinder, cone, capsule, lathe, torus) have their axis along y. "axis":"x" turns that axis to x (a cone's tip and a lathe profile's +y then point to +x; "-x" the other way). An extrude's depth runs along z; "axis" turns it the same way.

LINES
{"t":"obj","lens":"object","title":"…","summary":"one sentence","size":[x,y,z]}   size: the whole extent
{"t":"grp","id":"…","name":"…","in":"…","pos":[…],"rot":[…],"explode":[…],"repeat":{…},"mirror":"x","fx":"spin"}
{"t":"part","id":"…","name":"…","in":"…","shape":"…",<shape fields>,"pos":[…],"rot":[…],"scale":[…],"repeat":{…},"mirror":"x","explode":[…],"color":"…","look":"…","fx":"pulse"}
{"t":"link","from":"<id>","to":"<id>","label":"what flows, 1 to 4 words","color":"…","style":"solid","each":true,"both":true}
{"t":"info","id":"<group or part id>","text":"what it does, one short sentence"}
{"t":"del","id":"<group or part id>"}   only in a change: takes away a group or part that is there, with all that sits in it and the links and infos to it
- id: lowercase letters, digits, _ or -; unique. "in": the group it sits in; leave it out at the top level. Everything except t, id, name and the shape's own fields is optional.
- A link is a flow unless it says otherwise: a curve with light running along it, for what moves between two parts (requests, data, current, fluid). "style":"solid" draws a straight stick instead, for what holds two parts together: a chemical bond, a joint, a rod, a cable.

SHAPES
box       "size":[w,h,d], optional "round": corner radius
cylinder  "r": radius or [top,bottom], "h": height, optional "open":true (a sleeve without caps), optional "sides" (6 makes a hexagonal prism)
cone      "r", "h", optional "sides"; the tip points to +axis
sphere    "r"; stretch it with "scale"
torus     "r": ring radius, "tube": tube radius; the ring lies around its axis
capsule   "r", "h": length of the straight middle
lathe     "profile":[[radius,y],…] turned around its axis: nacelles, nozzles, bells, domes, wheels, bottles
extrude   "outline":[[x,y],…] a flat polygon, "depth", optional "holes":[[[x,y],…],…]: plates, brackets, frames, wings
tube      "path":[[x,y,z],…] a pipe through the points, "r": cables, hoses, exhaust pipes, rails
hull      "points":[[x,y,z],…] (4 or more), their convex hull: fuselages, bodies, housings, rocks
poly      "r", "faces": 4, 8, 12 or 20
cloud     "r", optional "count" (10 to 800): a ball of glowing points: data, keys, users, traffic
glyph     "text" (up to 24 characters), optional "width": a card that always faces the viewer

SYSTEM VOCABULARY (the same everywhere, so the owner reads any system at a glance)
- service or process: hex prism (cylinder "sides":6); a stateless worker or function: poly 8
- database or durable store: a stack of flat disks (cylinder, repeat with a y step)
- cache or memory: a grid of small cubes (a repeated group of repeated boxes) or a cloud
- queue, log or stream: capsules in a row (repeat with an x step) inside a group of its own
- event loop, scheduler, poller: torus with "fx":"spin"
- client, user, external caller: sphere or poly 20, "color":"white"
- gateway, load balancer, router: a wide flat cylinder or a torus the traffic passes through
- boundary (process, host, pod, cluster, network): a glass box around its parts
- glyph cards for what the owner should read: protocol and port, key commands, data types, rates
- a link for every flow that matters, labeled with what flows. A link to a repeated part or group starts at the middle of all its copies; "each":true gives every copy its own link (three clients, two replicas). "both":true for request and response.

REPEAT AND MIRROR (never write copies out one by one)
- "repeat":{"n":24,"axis":"x"}: n copies around the group's x axis, through the group's origin: blades, spokes, bolts, radial cylinders. "arc":120 spreads them over part of a circle.
- "repeat":{"n":4,"step":[0,0,0.12]}: n copies in a row, each moved by step: cylinders in line, ribs, disks in a stack.
- "mirror":"z" adds a mirror copy across the group's z=0 plane: left and right wings, wheels, arms, banks.
- Both work on parts and on groups; a group's copies carry everything inside it.

MOTION
- "fx": "spin" for loops and anything that turns, "pulse" for the hot path, "float" for loose things, sparingly.

EXPLODE
- "explode":[dx,dy,dz] is how far a group or part moves when the owner pulls the hologram apart. It is applied inside repeat and mirror, so an outward explode stays outward on every copy.
- Pull assemblies apart along the object's natural axis (an engine's stages along x), lift covers and housings away, never into each other. In a system, pull layers apart in y and peers apart in z, and lift boundary boxes off. Without explode a part stays with its group.

LOOK
- "look": "glass" for shells you should see through (casings, covers, bodies, boundaries); "wire" for frames, cages, grids; "holo" (default) for the working parts.
- "color" in an object: "ice" (default); "amber" heat and energy; "white" structure and shafts; "green" electronics; "violet" fluids and fuel; "red" only what must stand out.
- "color" in a system: "ice" (default); "amber" the hot path; "violet" data at rest (disks, logs, snapshots); "white" external actors; "green" healthy and success paths; "red" failure paths only.
- Few colors, mostly ice.

SIZE
- An object: 12 to 40 part lines in 3 to 8 groups the owner would want to pull apart. A system: 8 to 25 parts and 3 to 10 links.
- Fewer, well-proportioned parts beat many tiny ones; repeat does the counting.
- Info lines last: one per group, plus a few key parts.

EXAMPLE: an object
{"t":"obj","lens":"object","title":"Desk fan","summary":"Three-blade fan on a round base.","size":[0.3,0.56,0.32]}
{"t":"grp","id":"head","name":"Head","pos":[0,0.12,0],"explode":[0,0.12,0]}
{"t":"part","id":"cage","name":"Guard","in":"head","shape":"sphere","r":0.16,"scale":[0.45,1,1],"pos":[0.06,0,0],"look":"wire","explode":[0.12,0,0]}
{"t":"part","id":"blade","name":"Blade","in":"head","shape":"box","size":[0.01,0.13,0.06],"pos":[0.07,0.07,0],"rot":[0,25,0],"repeat":{"n":3,"axis":"x"},"explode":[0,0.04,0]}
{"t":"part","id":"motor","name":"Motor","in":"head","shape":"cylinder","r":0.05,"h":0.09,"axis":"x","pos":[-0.02,0,0],"color":"amber"}
{"t":"part","id":"pole","name":"Pole","shape":"cylinder","r":0.012,"h":0.32,"pos":[-0.02,-0.09,0],"color":"white"}
{"t":"part","id":"base","name":"Base","shape":"cylinder","r":0.13,"h":0.03,"pos":[-0.02,-0.26,0],"look":"glass","explode":[0,-0.08,0]}
{"t":"info","id":"head","text":"Holds motor and blades and swings from side to side."}

EXAMPLE: a system
{"t":"obj","lens":"system","title":"Message queue","summary":"Producers publish to an exchange that routes messages into a queue; consumers take them off and acknowledge.","size":[10,3.6,4]}
{"t":"part","id":"producer","name":"Producer","shape":"sphere","r":0.35,"pos":[-4.4,0,-1.2],"repeat":{"n":3,"step":[0,0,1.2]},"color":"white"}
{"t":"grp","id":"broker","name":"Broker","explode":[0,0.6,0]}
{"t":"part","id":"broker_box","name":"Broker node","in":"broker","shape":"box","size":[5,2.4,3],"round":0.15,"look":"glass","explode":[0,1.4,0]}
{"t":"part","id":"exchange","name":"Exchange","in":"broker","shape":"cylinder","sides":6,"r":0.6,"h":0.5,"pos":[-1.5,0,0],"color":"amber","fx":"spin"}
{"t":"grp","id":"queue","name":"Queue","in":"broker","pos":[0.2,0,0]}
{"t":"part","id":"message","name":"Message","in":"queue","shape":"capsule","r":0.16,"h":0.3,"axis":"x","repeat":{"n":5,"step":[0.5,0,0]},"fx":"pulse"}
{"t":"part","id":"consumer","name":"Consumer","shape":"poly","faces":8,"r":0.45,"pos":[4.4,0,-0.8],"repeat":{"n":2,"step":[0,0,1.6]}}
{"t":"part","id":"amqp","name":"AMQP","shape":"glyph","text":"AMQP :5672","pos":[-3,1.4,0]}
{"t":"link","from":"producer","to":"exchange","label":"publish","each":true,"color":"amber"}
{"t":"link","from":"exchange","to":"queue","label":"route by key","color":"amber"}
{"t":"link","from":"queue","to":"consumer","label":"deliver, ack","each":true,"both":true}
{"t":"info","id":"exchange","text":"Routes each message to the queues whose binding matches its routing key."}`;
}

export const LENSES = ["auto", "system", "object"];

export function questionFor(subject, lens, known, brief) {
  return [
    `Subject: ${subject}`,
    lens !== "auto" ? `Lens: ${lens}. The owner chose it; draw it this way.` : "",
    brief ? `What the owner's session knows (it works in the code; take it as given):\n${brief}` : "",
    known ? `What ${assistantName()} knows:\n${known}` : brief ? "" : `${assistantName()} has no stored knowledge about it: use general knowledge.`,
  ].filter(Boolean).join("\n\n");
}

// A change to a hologram, in the owner's words (index.js changeHologram): the hologram as it stands, what the assistant
// knows, the changes before it; the designer writes only what to add. The system prompt stays the one the builds have.
export function changeQuestionFor(h, change, known) {
  const before = (h.changes ?? []).filter((c) => c !== change && c.status === "done").slice(-6);
  const added = (c) => [
    c.added.some((a) => a.id) ? `added ${c.added.filter((a) => a.id).map((a) => `${a.id}${a.name ? ` "${a.name}"` : ""}`).join(", ")}` : "",
    c.removed?.length ? `removed ${c.removed.join(", ")}` : "",
  ].filter(Boolean).join("; ") || "nothing";
  return [
    `Subject: ${h.subject}`,
    h.brief ? `What the owner's session knew when it was drawn:\n${h.brief}` : "",
    h.context?.known ? `What ${assistantName()} knows about the subject:\n${h.context.known}` : "",
    `The hologram as it stands, its lines in order:\n${standingLines(h.lines).map((l) => JSON.stringify(l)).join("\n")}`,
    known ? `What ${assistantName()} knows about what the change names:\n${known}` : "",
    change.brief ? `What the owner's session knows for this change (it works in the code; take it as given):\n${change.brief}` : "",
    before.length ? `Changes before this one, the newest last:\n${before.map((c) => `- "${c.text}": ${added(c)}`).join("\n")}` : "",
    `The owner's change: ${change.text}`,
    CHANGE_RULES,
  ].filter(Boolean).join("\n\n");
}

const CHANGE_RULES = `Write only the lines this change needs: no header, and no line the hologram already has. New groups and parts go where they belong: place them by the coordinates above, beside what they relate to, never inside another part. What the change asks to draw as a system takes the system vocabulary even beside an object, and a whole new thing stands apart from what is there, with room for the links between them. A link may join ids that are there and ids you add. To connect two parts that are there, one link between their ids: "style":"solid" for what holds them together, a flow for what moves between them. An info line for a new part that needs one. To take something away, one del line with its id: a group goes with all that is in it. "The two", "both" or "it" mean what the latest changes added. If the hologram already shows what the change asks for, write nothing.`;
