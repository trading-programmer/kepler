import express from "express";
import { buildAuthorizeUrl, consumeState, exchangeCodeForTokens, getConnectionStatus, disconnect } from "../integrations/google/oauth.js";

// The Google account connection (Gmail, Calendar, Drive): status for the
// Settings page, the consent round trip, and disconnect.
export default function createGoogleRouter() {
  const router = express.Router();

  router.get("/google/status", (req, res) => {
    res.json(getConnectionStatus());
  });

  // Browser entry point — redirects to Google's consent screen.
  router.get("/google/connect", (req, res) => {
    try {
      res.redirect(buildAuthorizeUrl());
    } catch (e) {
      res.status(500).send(renderResult(false, e.message));
    }
  });

  // Google redirects here with ?code=...&state=...
  router.get("/google/callback", async (req, res) => {
    const { code, state, error } = req.query;
    if (error) return res.status(400).send(renderResult(false, `Google denied: ${error}`));
    if (!code || !state) return res.status(400).send(renderResult(false, "Missing code or state"));
    if (!consumeState(String(state))) return res.status(400).send(renderResult(false, "Invalid or expired state"));
    try {
      await exchangeCodeForTokens(String(code));
      res.send(renderResult(true, "Google account connected. You can close this tab."));
    } catch (e) {
      res.status(500).send(renderResult(false, e.message));
    }
  });

  router.post("/google/disconnect", async (req, res) => {
    try {
      await disconnect();
      res.json(getConnectionStatus());
    } catch (e) {
      res.status(502).json({ error: e.message });
    }
  });

  return router;
}

function renderResult(ok, msg) {
  const color = ok ? "#4caf50" : "#e53935";
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>Google ${ok ? "Connected" : "Error"}</title>
<style>body{font-family:system-ui,sans-serif;background:#0f1115;color:#e6e6e6;display:flex;align-items:center;justify-content:center;height:100vh;margin:0}
.card{background:#1a1d23;padding:32px 40px;border-radius:12px;border-left:4px solid ${color};max-width:460px}
h1{margin:0 0 12px;font-size:20px}p{margin:0;color:#b0b0b0;line-height:1.5}</style></head>
<body><div class="card"><h1>${ok ? "✅ Connected" : "❌ Failed"}</h1><p>${escapeHtml(msg)}</p></div>
<script>setTimeout(()=>window.close(),${ok ? 1500 : 5000});</script></body></html>`;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
