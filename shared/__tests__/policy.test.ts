import assert from "node:assert/strict";
import { test } from "node:test";
import { extractRoleIdFromTitle } from "../policy.ts";

test("extracts the canonical role from parallel and qualified titles", () => {
  for (const title of ["[backend] #2 task", "[backend #2] task", "[backend/rpc] task", "  [BACKEND#2] task", "[BACKEND|rpc] task", "[BACKEND:rpc] task"]) {
    assert.equal(extractRoleIdFromTitle(title), "backend", title);
  }
  assert.equal(extractRoleIdFromTitle("[backend.rpc] task"), null);
});
