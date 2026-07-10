import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), "pine-api-test-"));
process.env.PINE_DATA_ROOT = dataRoot;
process.env.PINE_NO_LISTEN = "1";
process.env.PINE_DEBUG_REQUESTS = "0";

const { app, projectPath } = await import("./server.js");
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve, reject) => {
  server.once("listening", resolve);
  server.once("error", reject);
});
const address = server.address();
const base = `http://127.0.0.1:${address.port}`;

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await fs.rm(dataRoot, { recursive: true, force: true });
});

test("project IDs cannot escape the Pine data directory", () => {
  assert.throws(() => projectPath("../../outside"), /Invalid project ID/);
  assert.throws(() => projectPath(".."), /Invalid project ID/);
});

test("project creation, custom files, and portable export work together", async () => {
  const createResponse = await fetch(`${base}/api/projects`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Release Test" }),
  });
  assert.equal(createResponse.status, 201);
  const created = await createResponse.json();
  const projectId = created.project.id;

  const fileResponse = await fetch(`${base}/api/projects/${projectId}/files`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "sections/intro.tex", content: "Release fixture" }),
  });
  assert.equal(fileResponse.status, 201);

  const exportResponse = await fetch(`${base}/api/projects/${projectId}/export`);
  assert.equal(exportResponse.status, 200);
  assert.match(exportResponse.headers.get("content-disposition") || "", /Release-Test\.pine\.json/);
  const bundle = await exportResponse.json();
  assert.equal(bundle.format, "pine-project");
  assert.equal(bundle.version, 1);
  assert.equal(bundle.project.id, projectId);
  assert.equal(bundle.files[0].path, "sections/intro.tex");
  assert.equal(Buffer.from(bundle.files[0].contentBase64, "base64").toString("utf8"), "Release fixture");
});
