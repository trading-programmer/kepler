// Whether the setup wizard has been completed (config `setup.completedAt`). Until then only the wizard runs: no
// background tasks, no chat prewarm.

import { getConfig } from "./config.js";

export function isSetUp() {
  return Boolean(getConfig().setup?.completedAt);
}
