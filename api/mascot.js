// The mascot's sprite as the figure draws it now (media/avatar.js): a plugin's look (ctx.mascot), else the core sprite.
// The hosts that cannot ask the server themselves — the orbit's host for its pages, the phone app — read it here and
// hand it to the figure. X-Kepler-Mascot (and the ETag) name the look: "base" for the core one, which every host also
// has bundled; If-None-Match with it answers 304.

import express from "express";
import fs from "node:fs";
import path from "node:path";
import { contributions } from "../core/plugins.js";
import { CORE_SPRITE } from "../core/mascot.js";

const TYPES = { ".png": "image/png", ".webp": "image/webp" };

// looks(): the plugins' mascot contributions (a test's own).
export default function createMascotRouter({ looks = () => contributions("mascot"), coreSprite = CORE_SPRITE } = {}) {
  const router = express.Router();

  router.get("/mascot/sprite", (req, res) => {
    const given = looks();
    if (given.length > 1) throw new Error(`more than one plugin gives the mascot a look: ${given.map((g) => g.plugin).join(", ")} — switch all but one off`);
    const look = given[0]?.fn() ?? null;
    const name = look ? `${given[0].plugin}:${look.id}` : "base";
    const file = look ? look.file : coreSprite;
    const type = TYPES[path.extname(file).toLowerCase()];
    if (!type) throw new Error(`the mascot's sprite ${path.basename(file)} is neither PNG nor WebP`);
    res.set({ "X-Kepler-Mascot": name, ETag: `"${name}"`, "Cache-Control": "no-cache" });
    if (req.get("If-None-Match") === `"${name}"`) return res.status(304).end();
    res.type(type).send(fs.readFileSync(file));
  });

  return router;
}
