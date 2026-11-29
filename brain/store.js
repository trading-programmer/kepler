// Thin re-export facade so module code doesn't reach into core/db.js directly
// for brain tables. Keeps the brain subsystem self-contained.

export {
  insertBrainRun,
  listBrainRuns,
  getBrainRun,
  pruneBrainRuns,
  brainCostSince,
  brainTokensSince,
  lastBrainStartedAt,
} from "../core/db.js";
