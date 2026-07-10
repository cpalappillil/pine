export const DEFAULT_LATEX_IMAGE = "texlive/texlive:latest";
export const DEFAULT_LATEX_ENGINE = "pdflatex";

export function getLatexRuntimeConfig(env = process.env) {
  const engine = (env.PINE_LATEX_ENGINE || DEFAULT_LATEX_ENGINE).toLowerCase();
  if (!new Set(["tectonic", "pdflatex"]).has(engine)) {
    throw new Error(`Unsupported LaTeX engine: ${engine}. Use tectonic or pdflatex.`);
  }

  return {
    engine,
    image: env.PINE_LATEX_DOCKER_IMAGE || DEFAULT_LATEX_IMAGE,
    platform: env.PINE_LATEX_DOCKER_PLATFORM || (engine === "tectonic" ? "linux/amd64" : ""),
    timeoutMs: Number(env.PINE_LATEX_TIMEOUT_MS || 120000),
    memoryLimit: env.PINE_LATEX_DOCKER_MEMORY || "768m",
    cpuLimit: env.PINE_LATEX_DOCKER_CPUS || "1.0",
  };
}
