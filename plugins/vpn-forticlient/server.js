// FortiClient VPN (Windows): logged back in when the gateway ends the session at its timeout (assistant/vpn.js). The
// orbit's VPN chip and its routes (GET /api/orbit/vpn, POST /api/orbit/vpn/login) are served with the orbit's
// (api/orbit.js) while this plugin is active.

export default async function activate(ctx) {
  ctx.onStart(async () => (await import("../../assistant/vpn.js")).sharedVpn().start());
}
