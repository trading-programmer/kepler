// The Node.js Kepler runs on (core/ownNode.js): npm gets it first, the owner's sessions last.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { offerOwnNode, withOwnNode } from "../../core/ownNode.js";

const own = path.join(path.sep, "kepler", "node"), exe = path.join(own, "node"), join = (...d) => d.join(path.delimiter);

test("npm finds Kepler's own Node.js first, and the environment it came from stays as it was", () => {
  const env = { PATH: join("a", "b"), HOME: "h" };
  assert.deepEqual(withOwnNode(env, exe), { PATH: join(own, "a", "b"), HOME: "h" });
  assert.equal(env.PATH, join("a", "b"));
  assert.equal(withOwnNode({}, exe).PATH, own, "no PATH at all");
});

test("the sessions find it last, once", () => {
  const env = { PATH: join("a", "b") };
  offerOwnNode(env, exe);
  offerOwnNode(env, exe);
  assert.equal(env.PATH, join("a", "b", own));
});
