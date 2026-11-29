// Secrets never in plaintext: what an integration answers, an error or a log line carries goes through scrubSecrets
// before it reaches a model, a log or a page. runner.js and the supervisor scrub every line of the server log with it.

const SCRUB_PATTERNS = [
  // Azure-style connection strings
  /DefaultEndpointsProtocol=https?;[^"'\s\]}]+/gi,
  // Key=value patterns for known secret keys
  /(?:AccountKey|SharedAccessKey|SharedAccessSignature|Password|Secret|AccessToken)=[^;\s"'\]},]+/gi,
  // Bearer tokens
  /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
  // SAS tokens and function keys in URLs
  /[?&](?:sig|sv|se|sp|spr|srt|ss|code)=[^&\s"']+/gi,
];

// JSON string values of any key that names a secret (primaryMasterKey, accessToken, clientSecret, key1, …) plus the
// generic "value" of key/secret listings. The key is kept so the output stays parseable JSON.
const JSON_SECRET_VALUE = /("(?:[^"\\]*(?:key|password|secret|token|connectionstring)[^"\\]*|value)"\s*:\s*)"(?:[^"\\]|\\.)*"/gi;

// Exact secret values: every environment variable whose name says it holds a secret, plus whatever a caller hands
// over with rememberSecret (core/secrets.js does for every stored secret).
const SECRET_ENV_NAME = /(?:KEY|TOKEN|SECRET|PASSWORD|PASS)$/;
const secrets = new Set();
let fromEnv = false;

export function rememberSecret(value) {
  if (value && value.length >= 8) secrets.add(value);
}

function knownSecrets() {
  if (!fromEnv) {
    fromEnv = true;
    for (const [name, value] of Object.entries(process.env)) if (SECRET_ENV_NAME.test(name)) rememberSecret(value);
  }
  return secrets;
}

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function scrubSecrets(text) {
  if (!text) return text;
  let result = text.replace(JSON_SECRET_VALUE, '$1"[REDACTED]"');
  for (const pattern of SCRUB_PATTERNS) {
    pattern.lastIndex = 0;
    result = result.replace(pattern, "[REDACTED]");
  }
  for (const secret of knownSecrets()) result = result.replace(new RegExp(escapeRegex(secret), "g"), "[REDACTED]");
  return result;
}
