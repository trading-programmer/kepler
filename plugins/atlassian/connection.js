// How Kepler reaches the owner's Jira and Confluence: the plugin's settings (plugin.json's defaults overlaid with config
// `plugins.atlassian`) and the auth each product takes. Read here rather than through ctx.settings(): the Jira and
// Confluence clients also run in the MCP hub's own process, where no plugin is activated.
//
// Jira Cloud and Confluence Cloud (https://<site>.atlassian.net) take the Atlassian account's e-mail and an API token
// as Basic auth; Server and Data Center take a personal access token as a Bearer token.

import fs from "node:fs";
import { getConfig } from "../../core/config.js";

const manifest = JSON.parse(fs.readFileSync(new URL("./plugin.json", import.meta.url), "utf-8"));
const DEFAULTS = Object.fromEntries((manifest.settings ?? []).map((s) => [s.key, s.default ?? null]));

export const atlassianSettings = () => ({ ...DEFAULTS, ...(getConfig().plugins?.atlassian ?? {}) });

export const trimUrl = (u) => String(u ?? "").trim().replace(/\/+$/, "");

// A list setting as entered: an array, or text separated by commas or spaces.
export const listSetting = (v) => (Array.isArray(v) ? v : String(v ?? "").split(/[,\s]+/)).map((x) => String(x).trim()).filter(Boolean);

// Cloud or Server/Data Center for a product at `url`: the auth setting, or for "auto" the host (atlassian.net is Cloud).
export function isCloud(url, s = atlassianSettings()) {
  if (s.auth === "cloud") return true;
  if (s.auth === "server") return false;
  return /\.atlassian\.net$/i.test(new URL(url).hostname);
}

// The Authorization header for a product at `url` with `token`.
export function authHeader(url, token, s = atlassianSettings()) {
  if (!isCloud(url, s)) return `Bearer ${token}`;
  const email = String(s.email ?? "").trim();
  if (!email) throw new Error("Atlassian Cloud needs the account's e-mail with the API token (Settings › Plugins › Jira & Confluence)");
  return `Basic ${Buffer.from(`${email}:${token}`).toString("base64")}`;
}

export const secretValue = (name) => process.env[name]?.trim() || null;
