// The screensaver (assistant/screensaver.js; its windows: window/main.js, an Electron app). Electron is this plugin's own
// dependency: without it the plugin does not activate, and says how to install it. Its routes are served with the
// orbit's (api/orbit.js) while this plugin is active.

export default async function activate() {
  (await import("../../assistant/screensaver.js")).electronPath();
}
