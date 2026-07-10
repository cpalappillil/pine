import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_LATEX_ENGINE, DEFAULT_LATEX_IMAGE, getLatexRuntimeConfig } from "./scripts/runtime-config.mjs";

test("LaTeX preflight and compilation share one default runtime", () => {
  const config = getLatexRuntimeConfig({});
  assert.equal(config.engine, DEFAULT_LATEX_ENGINE);
  assert.equal(config.image, DEFAULT_LATEX_IMAGE);
  assert.equal(config.engine, "pdflatex");
  assert.equal(config.image, "texlive/texlive:latest");
});

test("LaTeX runtime overrides are validated", () => {
  const config = getLatexRuntimeConfig({
    PINE_LATEX_ENGINE: "tectonic",
    PINE_LATEX_DOCKER_IMAGE: "rekka/tectonic:latest",
    PINE_LATEX_TIMEOUT_MS: "45000",
  });
  assert.equal(config.engine, "tectonic");
  assert.equal(config.image, "rekka/tectonic:latest");
  assert.equal(config.timeoutMs, 45000);
  assert.throws(() => getLatexRuntimeConfig({ PINE_LATEX_ENGINE: "shell" }), /Unsupported LaTeX engine/);
});
