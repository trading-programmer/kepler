// What a WiZ lamp is, says and takes: its kind out of its module's name, its state out of getPilot, and the parameters of
// setPilot for what the owner wants. Nothing here talks to a lamp.

// The ready-made lights, by WiZ's own numbers: [id, name, which lamps show it besides the ones with colour].
export const SCENES = [
  [1, "Ocean"], [2, "Romance"], [3, "Sunset"], [4, "Party"], [5, "Fireplace"], [6, "Cozy", "white"], [7, "Forest"], [8, "Pastel colors"], [9, "Wake-up", "white dim"],
  [10, "Bedtime", "white dim"], [11, "Warm white", "white"], [12, "Daylight", "white"], [13, "Cool white", "white"], [14, "Night light", "white dim"], [15, "Focus", "white"],
  [16, "Relax", "white"], [17, "True colors"], [18, "TV time", "white"], [19, "Plant growth"], [20, "Spring"], [21, "Summer"], [22, "Fall"], [23, "Deep dive"], [24, "Jungle"],
  [25, "Mojito"], [26, "Club"], [27, "Christmas"], [28, "Halloween"], [29, "Candlelight", "white dim"], [30, "Golden white", "white"], [31, "Pulse", "white dim"], [32, "Steampunk", "white dim"],
].map(([id, name, on = ""]) => ({ id, name, on: ["colour", ...on.split(" ").filter(Boolean)] }));
export const scenesOf = (kind) => SCENES.filter((s) => s.on.includes(kind)).map((s) => s.name);

const RANGE = [2700, 6500], MIN = 10; // where a lamp does not say its own
const DIM_STEP = 25, WARM_STEP = 600;
const clamp = (x, [a, b]) => Math.min(b, Math.max(a, x));

// module: "ESP14_SHTW1C_01"; model: its getModelConfig, null where its firmware has none.
export function kindOf(module, model = null) {
  const m = module ?? "", kind = m.includes("RGB") ? "colour" : m.includes("TW") ? "white" : m.includes("SOCKET") ? "plug" : "dim";
  const cct = (model?.cctRange ?? model?.extRange ?? []).filter((k) => k > 0);
  return { kind, range: kind === "colour" || kind === "white" ? (cct.length ? [Math.min(...cct), Math.max(...cct)] : RANGE) : null, min: model?.minDimLevel || MIN };
}

const hex = (...c) => `#${c.map((x) => Math.round(x ?? 0).toString(16).padStart(2, "0")).join("")}`;
// getPilot → what is shown. auto: it follows a rhythm of the WiZ app's, its light changes with the time of day.
export function stateOf(p) {
  const auto = p.schdPsetId !== undefined, scene = !auto && p.sceneId > 0 ? SCENES.find((s) => s.id === p.sceneId)?.name ?? `scene ${p.sceneId}` : null;
  const colour = !scene && p.temp === undefined && p.r + p.g + p.b > 0 ? hex(p.r, p.g, p.b) : null;
  return { on: !!p.state, brightness: p.dimming ?? null, kelvin: p.temp ?? null, colour, scene, auto };
}

// getPilot → the parameters of setPilot that bring just that back. "On" alone would start its rhythm.
export function backTo(p) {
  if (!p.state || p.schdPsetId !== undefined) return { state: !!p.state };
  const kept = [...(p.sceneId > 0 ? ["sceneId", "speed"] : ["temp", "r", "g", "b", "c", "w"]), "dimming"];
  return { state: true, ...Object.fromEntries(kept.filter((k) => p[k] !== undefined).map((k) => [k, p[k]])) };
}

// want: { on, brightness (percent, 0 is off), kelvin, colour ("#rrggbb"), scene (a name), auto: back to its rhythm,
// change: "brighter" | "darker" | "warmer" | "cooler" }; pilot: what it does now → the parameters of setPilot.
export function pilotFor({ kind, range, min }, pilot, want) {
  if (want.on === false || want.brightness === 0) return { state: false };
  const only = Object.keys(want).filter((k) => want[k] !== undefined && k !== "on");
  if (kind === "plug" && only.length) throw new Error("it is a plug: on or off is all it knows");
  const p = { state: true }, now = stateOf(pilot);
  if (want.auto) return p; // told nothing but "on", it takes up its rhythm again
  if (want.scene !== undefined) {
    const s = SCENES.find((x) => x.name.toLowerCase() === want.scene.toLowerCase());
    if (!s) throw new Error(`there is no scene "${want.scene}"`);
    if (!s.on.includes(kind)) throw new Error(`it cannot show "${s.name}"; it knows ${scenesOf(kind).join(", ")}`);
    p.sceneId = s.id;
  } else if (want.colour !== undefined) {
    if (kind !== "colour") throw new Error("it has no colours");
    if (!/^#[0-9a-f]{6}$/i.test(want.colour)) throw new Error(`"${want.colour}" is no colour: it takes #rrggbb`);
    [p.r, p.g, p.b] = [1, 3, 5].map((i) => parseInt(want.colour.slice(i, i + 2), 16));
  } else if (want.kelvin !== undefined || want.change === "warmer" || want.change === "cooler") {
    if (!range) throw new Error("it has one white only: neither warmer nor cooler");
    p.temp = Math.round(clamp(want.kelvin ?? (now.kelvin ?? (range[0] + range[1]) / 2) + (want.change === "cooler" ? WARM_STEP : -WARM_STEP), range));
  }
  const dim = want.brightness ?? (want.change === "brighter" || want.change === "darker" ? (now.brightness ?? 100) + (want.change === "brighter" ? DIM_STEP : -DIM_STEP) : null);
  if (dim !== null) p.dimming = Math.round(clamp(dim, [min, 100]));
  return p;
}
