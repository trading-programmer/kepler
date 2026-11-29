// The stored secrets (core/secrets.js): a variable set in the environment or .env wins over the stored one — an empty
// one does not (a line copied from .env.example, "OPENAI_API_KEY=", is no value).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeStored } from "../../core/secrets.js";

test("the stored value fills what is unset or empty; a value set by hand wins", () => {
  const env = { EMPTY_KEY: "", SPACES_KEY: "  ", OWN_KEY: "set-by-hand" };
  mergeStored({ EMPTY_KEY: "stored-1", SPACES_KEY: "stored-2", OWN_KEY: "stored-3", NEW_KEY: "stored-4" }, env);
  assert.deepEqual(env, { EMPTY_KEY: "stored-1", SPACES_KEY: "stored-2", OWN_KEY: "set-by-hand", NEW_KEY: "stored-4" });
});
