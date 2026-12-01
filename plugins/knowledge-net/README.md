# Knowledge Net

Your knowledge net and the atlas of your code as a glowing particle net, a station of its own in the orbit.

## What it shows

- **The net**: the entities your facts are about (repositories, tickets, people, services, topics) and the atlas'
  code units, linked by the facts they share and by how the code changes together. Each fact is a grain of dust
  around the most specific node it is about; the atlas clusters are clouds. Drag to pan, scroll or pinch to zoom,
  double-click to see all of it again. Hover a node for what it is; click it for its facts and its code.
- **Linked code or the full atlas**: only the code units your facts are about, or every clustered unit.
- **Live pulses**: when one of your sessions searches the knowledge net (knowledge_search, knowledge_entity,
  atlas_lookup, atlas_changes_with, a session's start notes) or reads or edits a file, what it found or touched lights
  up for a moment, and a line at the bottom says what happened.
- **Trust**: confirmed facts (a fact check or you confirmed them, or one of your notes) bright, doubtful ones (the
  evaluator doubts them, a fact check is open, or it came back false) hollow, expired ones faded.
- **Swarm** (with the Swarm plugin): other Keplers' lessons as golden particles at the net's rim, by the topic they
  are about; a new one flies in.
- **Search**: entities, facts and code units, forgiving about spelling. Enter flies to the best hit, lights its
  neighbours and opens its facts.

## What it costs

Nothing while it is closed, and next to nothing while it shows: the net is laid out once per change of the graph on
the server and kept, and the page draws only while something moves — the camera, a hover, a pulse fading — never in a
loop. While a page shows the station, the server reads the knowledge calls and recalled facts every three seconds.

## What leaves your machine

Nothing. It reads Kepler's own database and makes no model calls.
