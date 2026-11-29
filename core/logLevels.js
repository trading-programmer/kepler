// core/logLevels.js — a warning is no error:
// console.warn writes to stdout as "WARN …"; only console.error goes to stderr, which the supervisor tags ERR. The logs
// show WARN yellow, ERR red (runner.js, scripts/tray.ps1). Imported first by the processes that log: server.js and
// assistant/voiceCompanion.js.
const log = console.log.bind(console);
console.warn = (first, ...rest) => (typeof first === "string" ? log(`WARN ${first}`, ...rest) : log("WARN", first, ...rest));
