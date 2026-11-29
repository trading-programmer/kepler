// API keys and tokens. The setup wizard and Settings › Connections write them to data/secrets.env (dotenv format,
// never committed); at start they are loaded into process.env, where every integration reads them. A variable set in
// the real environment or in a .env file at the repo root wins over the stored one (loaded first, never overridden) —
// unless it is empty: `OPENAI_API_KEY=` copied from .env.example is no value, and the stored key counts.
// No API ever returns a value: only whether it is set.

import fs from "fs";
import path from "path";
import dotenv from "dotenv";
import { rememberSecret } from "./scrub.js";

export const SECRETS_FILE = path.resolve("data", "secrets.env");
const NAME = /^[A-Z][A-Z0-9_]{1,63}$/;

let loaded = false;

export function loadSecrets() {
  if (loaded) return;
  loaded = true;
  dotenv.config({ quiet: true });
  mergeStored(readFile());
}

// The stored values into the environment, where a variable is unset or empty.
export function mergeStored(stored, env = process.env) {
  for (const [name, value] of Object.entries(stored)) {
    if (!env[name]?.trim()) env[name] = value;
    rememberSecret(value);
  }
}

function readFile() {
  if (!fs.existsSync(SECRETS_FILE)) return {};
  return dotenv.parse(fs.readFileSync(SECRETS_FILE, "utf-8"));
}

function quote(value) {
  if (/[\r\n]/.test(value)) throw new Error("A secret cannot span lines");
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function writeFile(values) {
  if (process.env.NODE_TEST_CONTEXT) return;
  fs.mkdirSync(path.dirname(SECRETS_FILE), { recursive: true });
  const text = Object.entries(values).map(([k, v]) => `${k}=${quote(v)}`).join("\n") + "\n";
  fs.writeFileSync(SECRETS_FILE, text, { mode: 0o600 });
}

export function isSecretSet(name) {
  return Boolean(process.env[name]?.trim());
}

// { NAME: true | false } for the names asked about.
export function secretStatus(names) {
  return Object.fromEntries(names.map((n) => [n, isSecretSet(n)]));
}

export function setSecret(name, value) {
  if (!NAME.test(name)) throw new Error(`Not a valid variable name: ${name}`);
  const v = String(value ?? "").trim();
  if (!v) throw new Error(`${name}: empty value`);
  const values = readFile();
  values[name] = v;
  writeFile(values);
  process.env[name] = v;
  rememberSecret(v);
}

export function deleteSecret(name) {
  if (!NAME.test(name)) throw new Error(`Not a valid variable name: ${name}`);
  const values = readFile();
  delete values[name];
  writeFile(values);
  delete process.env[name];
}
