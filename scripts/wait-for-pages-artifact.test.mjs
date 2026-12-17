import assert from "node:assert/strict";
import test from "node:test";
import { waitForPagesArtifact } from "./wait-for-pages-artifact.mjs";

const artifact = { id: 123, name: "github-pages", expired: false, size_in_bytes: 100 };
const options = { repository: "example/dashboard", runId: "456", token: "test-token", pause: async () => {} };
const response = (artifacts) => ({ ok: true, json: async () => ({ artifacts }) });

test("deployment waits for the uploaded artifact to become visible", async () => {
  let calls = 0;
  const id = await waitForPagesArtifact({ ...options,
    fetchImpl: async () => response(++calls < 3 ? [] : [artifact]) });
  assert.equal(id, 123);
  assert.equal(calls, 3);
});

test("expired and empty artifacts cannot unblock deployment", async () => {
  await assert.rejects(waitForPagesArtifact({ ...options, attempts: 2,
    fetchImpl: async () => response([{ ...artifact, expired: true }, { ...artifact, size_in_bytes: 0 }]) }),
  /not available/);
});

test("artifact access failures are reported without leaking credentials", async () => {
  await assert.rejects(waitForPagesArtifact({ ...options,
    fetchImpl: async () => ({ ok: false, status: 403 }) }),
  (error) => /HTTP 403/.test(error.message) && !error.message.includes(options.token));
});
