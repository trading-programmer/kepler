// Kepler's server. The order matters: the log levels and the slow-call watch first, then the secrets into the
// environment and the data folder, then the plugins (activated before the rest is imported, so their tools, routes
// and tasks are in every registry), then the app itself (app.js).
import "./core/logLevels.js"; // first: console.warn is a WARN line, not an ERR one
import "./core/slowCalls.js"; // next, before core/db.js migrates: a synchronous call of 1 s or more is said with its caller
import { loadSecrets } from "./core/secrets.js";
import { prepareDataDir } from "./core/firstRun.js";
import { offerOwnNode } from "./core/ownNode.js";

loadSecrets();
offerOwnNode();
prepareDataDir();
const { startedAgain, speakersSoon } = await import("./assistant/bootSound.js");
startedAgain();
speakersSoon();

const { discoverPlugins, activatePlugins } = await import("./core/plugins.js");
discoverPlugins();
await activatePlugins();

await import("./app.js");
