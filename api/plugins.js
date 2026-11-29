// Plugins (the Marketplace station, Settings › Plugins and the setup wizard): the list with each one's state, settings and which of its secrets
// are set (never their values); switching one on or off, its settings and secrets saved, its connection tested; the
// marketplace's registry, an install and an uninstall; and a restart, which applies all of it.

import express from "express";
import { patchConfig } from "../core/config.js";
import { pluginSummaries, getPlugin, pluginChoices, settingPatch, pluginMediaFile, pluginReadme } from "../core/plugins.js";
import { depsState, installDeps } from "../core/pluginDeps.js";
import { setSecret, deleteSecret } from "../core/secrets.js";
import { readRegistry, installPlugin, uninstallPlugin } from "../core/marketplace.js";

const fail = (res, e) => res.status(e.status ?? 500).json({ error: e.message });

export default function createPluginsRouter() {
  const router = express.Router();

  router.get("/plugins", (req, res) => res.json({ plugins: pluginSummaries() }));

  // Its page in the Marketplace: the screenshots its manifest names (no other file; the icon comes in the list), and its
  // README. An SVG runs no script here: opened on its own it is a page of this site.
  router.get("/plugins/:id/media", (req, res) => {
    const file = pluginMediaFile(req.params.id, String(req.query.file ?? ""));
    if (!file) return res.status(404).json({ error: "no such picture" });
    res.set({ "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-cache" });
    res.sendFile(file, (err) => { if (err && !res.headersSent) res.status(404).json({ error: "no such picture" }); });
  });
  router.get("/plugins/:id/readme", (req, res) => {
    try { res.json({ markdown: pluginReadme(req.params.id) }); } catch (e) { fail(res, e); }
  });

  // { enabled?, settings?: { key: value }, secrets?: { ENV: value | null } } — takes effect at the next start.
  router.patch("/plugins/:id", (req, res) => {
    const p = getPlugin(req.params.id);
    if (!p) return res.status(404).json({ error: `no plugin ${req.params.id}` });
    const { enabled, settings, secrets } = req.body ?? {};
    const m = p.manifest;
    try {
      const patch = {};
      const elsewhere = []; // settings that live at a config path of their own
      if (enabled !== undefined) {
        if (typeof enabled !== "boolean") throw Object.assign(new Error("enabled must be true or false"), { status: 400 });
        patch.enabled = enabled;
      }
      for (const [key, value] of Object.entries(settings ?? {})) {
        const s = (m.settings ?? []).find((x) => x.key === key);
        if (!s) throw Object.assign(new Error(`${m.id} has no setting ${key}`), { status: 400 });
        if (s.path) elsewhere.push(settingPatch(m.id, s, value));
        else patch[key] = value;
      }
      for (const [env, value] of Object.entries(secrets ?? {})) {
        if (!(m.secrets ?? []).some((x) => x.env === env)) throw Object.assign(new Error(`${m.id} declares no secret ${env}`), { status: 400 });
        if (value === null || value === "") deleteSecret(env);
        else setSecret(env, value);
      }
      if (Object.keys(patch).length) patchConfig({ plugins: { [m.id]: patch } });
      for (const p2 of elsewhere) patchConfig(p2);
      // Switched on: its own components (npm dependencies) are installed now, in the background.
      if (patch.enabled === true && depsState(p) === "missing") installDeps(p);
      res.json({ plugins: pluginSummaries(), restart: true });
    } catch (e) { fail(res, e); }
  });

  // The plugin's own check of its connection (only an active plugin can run one).
  router.post("/plugins/:id/test", async (req, res) => {
    const p = getPlugin(req.params.id);
    if (!p) return res.status(404).json({ error: `no plugin ${req.params.id}` });
    const test = p.contributions?.testConnection?.[0];
    if (!test) return res.status(409).json({ error: p.state === "active" ? `${p.manifest.id} has no connection test` : `${p.manifest.id} is not active: restart Kepler after switching it on` });
    try {
      const r = await test.fn();
      res.json({ ok: r?.ok === true, detail: String(r?.detail ?? "") });
    } catch (e) {
      res.json({ ok: false, detail: e.message });
    }
  });

  // A list setting's choices, read from the plugin's service with its saved settings (plugin.json choices: true or
  // "auto"): { choices } or, when what they need is missing, { choices: [], unavailable: why, plugin: where to fix it }.
  router.post("/plugins/:id/choices/:key", async (req, res) => {
    try { res.json(await pluginChoices(req.params.id, req.params.key)); } catch (e) { fail(res, e); }
  });

  router.get("/plugins/registry", async (req, res) => {
    try { res.json({ plugins: await readRegistry() }); } catch (e) { fail(res, e); }
  });

  // From the registry by id, or (the owner's own call) { id, repo, commit, path } directly.
  router.post("/plugins/install", async (req, res) => {
    try {
      const { id, repo, commit, path } = req.body ?? {};
      const entry = repo ? { id, repo, commit, path } : (await readRegistry()).find((e) => e.id === id);
      if (!entry) return res.status(404).json({ error: `no plugin ${id} in the registry` });
      res.json(await installPlugin(entry));
    } catch (e) { fail(res, e); }
  });

  router.delete("/plugins/:id", (req, res) => {
    try { res.json(uninstallPlugin(req.params.id)); } catch (e) { fail(res, e); }
  });

  // A restart applies plugin changes: exit code 42 asks the runner or the supervisor to start Kepler again.
  router.post("/system/restart", (req, res) => {
    res.json({ ok: true });
    console.log("[kepler] restart requested");
    setTimeout(() => process.exit(42), 300);
  });

  return router;
}
