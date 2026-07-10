import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";

process.env.PINE_NO_LISTEN = "1";

const {
  commitStagedProjectFiles,
  confinedProjectFileTarget,
  normalizeAgentFileOperations,
  stageAgentFileOperations,
} = await import("./server.js");

test("agent file operations stay inside the active Pine project", async () => {
  const projectDir = await fs.mkdtemp(path.join(process.cwd(), "data", ".agent-files-test-"));
  const filesDir = path.join(projectDir, "files");
  const outsideFile = path.join(projectDir, "outside.txt");
  await fs.mkdir(filesDir, { recursive: true });
  await fs.writeFile(outsideFile, "untouched");

  try {
    assert.throws(() => confinedProjectFileTarget(filesDir, "../outside.txt"), /Invalid project file path|escapes/);
    assert.throws(() => normalizeAgentFileOperations([{
      operation: "write",
      path: "../outside.txt",
      target_path: "",
      content: "blocked",
    }]), /Invalid file operation path/);
    assert.throws(() => normalizeAgentFileOperations([{
      operation: "write",
      path: "/tmp/outside.txt",
      target_path: "",
      content: "blocked",
    }]), /Invalid file operation path/);

    const create = normalizeAgentFileOperations([{
      operation: "write",
      path: "notes/agent.txt",
      target_path: "",
      content: "created inside Pine",
    }]);
    const createStage = await stageAgentFileOperations(projectDir, create);
    await commitStagedProjectFiles(projectDir, createStage);
    assert.equal(await fs.readFile(path.join(filesDir, "notes", "agent.txt"), "utf8"), "created inside Pine");

    const moveAndUpdate = normalizeAgentFileOperations([
      {
        operation: "move",
        path: "notes/agent.txt",
        target_path: "notes/renamed.txt",
        content: "",
      },
      {
        operation: "write",
        path: "notes/renamed.txt",
        target_path: "",
        content: "updated inside Pine",
      },
    ]);
    const moveStage = await stageAgentFileOperations(projectDir, moveAndUpdate);
    await commitStagedProjectFiles(projectDir, moveStage);
    assert.equal(await fs.readFile(path.join(filesDir, "notes", "renamed.txt"), "utf8"), "updated inside Pine");

    const remove = normalizeAgentFileOperations([{
      operation: "delete",
      path: "notes/renamed.txt",
      target_path: "",
      content: "",
    }]);
    const removeStage = await stageAgentFileOperations(projectDir, remove);
    await commitStagedProjectFiles(projectDir, removeStage);
    await assert.rejects(fs.access(path.join(filesDir, "notes", "renamed.txt")));
    assert.equal(await fs.readFile(outsideFile, "utf8"), "untouched");
  } finally {
    await fs.rm(projectDir, { recursive: true, force: true });
  }
});
