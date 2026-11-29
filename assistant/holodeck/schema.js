// assistant/holodeck/schema.js — the Holodeck's stream: one JSON object per line (NDJSON), checked line by line, so a bad
// line costs one part, not the hologram. The header (obj) first, then groups and parts, links between them, info last.
// media/holodeck.js draws what passes here.

import { z } from "zod";

export const COLORS = ["ice", "white", "amber", "red", "green", "violet"];
export const LOOKS = ["holo", "glass", "wire"];
export const FX = ["spin", "pulse", "float"];
export const SHAPES = ["box", "cylinder", "cone", "sphere", "torus", "capsule", "lathe", "extrude", "tube", "hull", "poly", "cloud", "glyph"];
const AXES = ["x", "y", "z", "-x", "-y", "-z"];
// The fields a shape cannot be drawn without.
const NEEDS = {
  box: ["size"], cylinder: ["r", "h"], cone: ["r", "h"], sphere: ["r"], torus: ["r", "tube"], capsule: ["r", "h"],
  lathe: ["profile"], extrude: ["outline", "depth"], tube: ["path", "r"], hull: ["points"],
  poly: ["r", "faces"], cloud: ["r"], glyph: ["text"],
};
// A hologram's budget: what the orbit draws without stuttering (copies: every placed copy, a group's included).
export const LIMITS = { parts: 80, links: 30, copies: 4000 };

const coord = z.number().min(-1000).max(1000);
const len = z.number().positive().max(1000);
const radius = z.number().min(0).max(1000);
const Vec3 = z.tuple([coord, coord, coord]);
const Vec2 = z.tuple([coord, coord]);
const Id = z.string().regex(/^[a-z0-9_-]{1,40}$/, "use lowercase letters, digits, _ or -");
// Words are cut, not refused: a line refused for its length takes what hangs on it along (a refused header costs the
// whole hologram, a refused group every part in it). The cut leaves room beyond what the prompt asks for (a name 40, a
// glyph 24, a summary 200), ends on a whole word and says so with "…".
const cut = (max) => (s) => (s.length <= max ? s : `${s.slice(0, max - 1).replace(/\s+\S*$/, "")}…`);
const Words = (max, { min = 1 } = {}) => z.string().min(min).transform(cut(max));
const Name = Words(80);
const Fx = z.union([z.enum(FX), z.array(z.enum(FX)).max(3)]);
const Repeat = z.union([
  z.object({ n: z.number().int().min(2).max(72), axis: z.enum(["x", "y", "z"]), arc: z.number().positive().max(360).optional() }),
  z.object({ n: z.number().int().min(2).max(72), step: Vec3 }),
]);
const placement = {
  in: Id.optional(), pos: Vec3.optional(), rot: Vec3.optional(), scale: z.tuple([len, len, len]).optional(),
  explode: Vec3.optional(), repeat: Repeat.optional(), mirror: z.enum(["x", "y", "z"]).optional(), fx: Fx.optional(),
};

const SCHEMAS = {
  obj: z.object({
    t: z.literal("obj"), lens: z.enum(["object", "system"]).optional(), title: Words(60),
    summary: Words(240, { min: 0 }).optional(), size: z.tuple([len, len, len]),
  }),
  grp: z.object({ t: z.literal("grp"), id: Id, name: Name, ...placement }),
  part: z.object({
    t: z.literal("part"), id: Id, name: Name, shape: z.enum(SHAPES), ...placement,
    axis: z.enum(AXES).optional(), color: z.enum(COLORS).optional(), look: z.enum(LOOKS).optional(),
    size: z.tuple([len, len, len]).optional(), round: len.optional(),
    r: z.union([len, z.tuple([radius, radius])]).optional(), h: len.optional(), open: z.boolean().optional(), tube: len.optional(),
    sides: z.number().int().min(3).max(64).optional(),
    faces: z.union([z.literal(4), z.literal(8), z.literal(12), z.literal(20)]).optional(),
    count: z.number().int().min(10).max(800).optional(),
    text: Words(48).optional(), width: len.optional(),
    profile: z.array(z.tuple([radius, coord])).min(2).max(48).optional(),
    outline: z.array(Vec2).min(3).max(48).optional(),
    holes: z.array(z.array(Vec2).min(3).max(32)).max(8).optional(),
    depth: len.optional(),
    path: z.array(Vec3).min(2).max(32).optional(),
    points: z.array(Vec3).min(4).max(48).optional(),
  }).superRefine((p, ctx) => {
    for (const k of NEEDS[p.shape]) if (p[k] === undefined) ctx.addIssue({ code: "custom", path: [k], message: `${p.shape} needs "${k}"` });
    if (Array.isArray(p.r) && p.shape !== "cylinder") ctx.addIssue({ code: "custom", path: ["r"], message: "only a cylinder takes r as [top, bottom]" });
  }),
  link: z.object({
    t: z.literal("link"), from: Id, to: Id, label: Words(40, { min: 0 }).optional(), color: z.enum(COLORS).optional(), style: z.enum(["flow", "solid"]).optional(),
    each: z.boolean().optional(), both: z.boolean().optional(),
  }),
  info: z.object({ t: z.literal("info"), id: Id, text: Words(200) }),
  // A group or part taken away again (a change, or Remove on its card): with all that sits in it and the links to it.
  del: z.object({ t: z.literal("del"), id: Id }),
};

// One stream's checker. Each line alone (its schema), then against what came before it: the header first and once, a
// group before what sits in it, a link's and an info's ids known, an id once, the budgets. → { line } (what the
// schema keeps of it), { error, raw } or { skip } (a blank line, a code fence).
export function createLineParser() {
  let header = null, parts = 0, links = 0, copies = 0;
  const parentOf = new Map(); // id → the group it sits in, or null
  let linkEnds = [];          // [from, to] of every link standing
  const ids = new Map(); // id → { kind, copies }: how many times it stands in the hologram
  return function parse(raw) {
    const text = String(raw).trim();
    if (!text || text.startsWith("```")) return { skip: true };
    const fail = (error) => ({ error, raw: text });
    let obj;
    try { obj = JSON.parse(text); } catch { return fail("not JSON"); }
    const schema = obj && typeof obj === "object" && Object.hasOwn(SCHEMAS, obj.t) ? SCHEMAS[obj.t] : null;
    if (!schema) return fail(`unknown line type "${obj?.t}"`);
    const parsed = schema.safeParse(obj);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return fail(`${issue.path.join(".") || obj.t}: ${issue.message}`);
    }
    const line = parsed.data;
    if (line.t === "obj") {
      if (header) return fail("a second header line");
      header = line;
      return { line };
    }
    if (!header) return fail("the header line has not come yet");
    if (line.t === "info") return ids.has(line.id) ? { line } : fail(`info for unknown id "${line.id}"`);
    if (line.t === "del") {
      if (!ids.has(line.id)) return fail(`del of unknown id "${line.id}"`);
      const gone = new Set([line.id]);
      for (let grew = true; grew;) {
        grew = false;
        for (const [id, p] of parentOf) if (!gone.has(id) && gone.has(p)) { gone.add(id); grew = true; }
      }
      for (const id of gone) {
        const e = ids.get(id);
        if (e.kind === "part") parts--;
        copies -= e.copies;
        ids.delete(id);
        parentOf.delete(id);
      }
      const standing = linkEnds.filter(([a, b]) => !gone.has(a) && !gone.has(b));
      links -= linkEnds.length - standing.length;
      linkEnds = standing;
      return { line, removed: [...gone] };
    }
    if (line.t === "link") {
      if (!ids.has(line.from)) return fail(`link from unknown id "${line.from}"`);
      if (!ids.has(line.to)) return fail(`link to unknown id "${line.to}"`);
      if (line.from === line.to) return fail("a link needs two different ends");
      if (links >= LIMITS.links) return fail(`more than ${LIMITS.links} links`);
      links++;
      linkEnds.push([line.from, line.to]);
      return { line };
    }
    if (ids.has(line.id)) return fail(`id "${line.id}" is taken`);
    let within = 1;
    if (line.in) {
      const parent = ids.get(line.in);
      if (!parent || parent.kind !== "grp") return fail(`"in": no group "${line.in}" yet`);
      within = parent.copies;
    }
    if (line.t === "part" && parts >= LIMITS.parts) return fail(`more than ${LIMITS.parts} parts`);
    const placed = within * (line.repeat?.n ?? 1) * (line.mirror ? 2 : 1);
    if (copies + placed > LIMITS.copies) return fail(`too many copies (${copies + placed} > ${LIMITS.copies})`);
    copies += placed;
    if (line.t === "part") parts++;
    ids.set(line.id, { kind: line.t, copies: placed });
    parentOf.set(line.id, line.in ?? null);
    return { line };
  };
}

// A hologram's lines as it stands: what a "del" took away is gone — the group or part, all that sat in it, the links
// and infos to any of it. What a change's designer and a session's holodeck_look read of a hologram.
export function standingLines(lines) {
  let out = [];
  for (const l of lines) {
    if (l.t !== "del") { out.push(l); continue; }
    const gone = new Set([l.id]);
    for (let grew = true; grew;) {
      grew = false;
      for (const x of out) if ((x.t === "grp" || x.t === "part") && x.in && gone.has(x.in) && !gone.has(x.id)) { gone.add(x.id); grew = true; }
    }
    out = out.filter((x) => (x.t === "link" ? !gone.has(x.from) && !gone.has(x.to) : !(x.id && gone.has(x.id))));
  }
  return out;
}
