import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const runDockerTest = process.env.PINE_TEST_DOCKER === "1";

test("pdflatex compiles a representative LaTeX document", { skip: !runDockerTest }, async () => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), "pine-latex-test-"));
  process.env.PINE_DATA_ROOT = dataRoot;
  process.env.PINE_NO_LISTEN = "1";
  process.env.PINE_DEBUG_REQUESTS = "0";
  process.env.PINE_LATEX_ENGINE ||= "pdflatex";
  process.env.PINE_LATEX_DOCKER_IMAGE ||= "texlive/texlive:latest";

  try {
    const { createProject, runLatexCompile } = await import(`./server.js?latex-smoke=${Date.now()}`);
    const project = await createProject("LaTeX Smoke Test");
    const source = String.raw`\documentclass{article}
\usepackage[utf8]{inputenc}
\usepackage{amsmath}
\usepackage{graphicx}
\begin{document}
Pine compile smoke test: $a^2+b^2=c^2$.
\end{document}
`;
    const result = await runLatexCompile(project.id, source);
    assert.equal(result.ok, true, result.errorSummary || result.log);
    const pdf = await fs.readFile(path.join(dataRoot, "projects", project.id, "compiled", "main.pdf"));
    assert.equal(pdf.subarray(0, 4).toString("ascii"), "%PDF");
  } finally {
    await fs.rm(dataRoot, { recursive: true, force: true });
  }
});
