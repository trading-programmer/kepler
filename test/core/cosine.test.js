// cosine (core/embeddings.js): one pass since 2026-11-25 — the same value as the definition, for vectors of any length
// and in either form the net keeps them (arrays from Voyage, Float32Arrays from the store), 0 for a zero vector.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cosine } from "../../core/embeddings.js";

const byDefinition = (a, b) => {
  const dot = a.reduce((s, x, i) => s + x * b[i], 0);
  const n = (v) => Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return dot / (n(a) * n(b));
};

test("cosine is the definition's value for vectors not of unit length, arrays and Float32Arrays alike", () => {
  const a = Array.from({ length: 512 }, (_, i) => Math.sin(i) * 3);
  const b = Array.from({ length: 512 }, (_, i) => Math.cos(i * 0.7) + 0.2);
  assert.ok(Math.abs(cosine(a, b) - byDefinition(a, b)) < 1e-12);
  assert.ok(Math.abs(cosine(Float32Array.from(a), Float32Array.from(b)) - byDefinition(a, b)) < 1e-6);
  assert.ok(Math.abs(cosine(a, a.map((x) => x * 5)) - 1) < 1e-12, "scale does not matter");
  assert.equal(cosine([0, 0, 0], [1, 2, 3]), 0);
});
