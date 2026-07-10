import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import { spawnSync } from "child_process";
import dotenv from "dotenv";
import { getLatexRuntimeConfig } from "./runtime-config.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const dataRoot = path.join(root, "data");
const dockerConfigDir = path.join(dataRoot, "docker-config");

dotenv.config({ path: path.join(root, ".env.local"), override: false, quiet: true });
dotenv.config({ path: path.join(root, ".env"), override: false, quiet: true });

const { image, engine, platform } = getLatexRuntimeConfig();
const shouldSkip = process.env.PINE_SKIP_DOCKER_PREFLIGHT === "1";

function run(command, args, options = {}) {
  const timeoutMs = Number(options.timeoutMs || 30000);
  const start = Date.now();
  const result = spawnSync(command, args, {
    stdio: "inherit",
    env: { ...process.env, DOCKER_CONFIG: dockerConfigDir },
    timeout: timeoutMs,
    ...options,
  });
  const ms = Date.now() - start;
  if (result.error?.code === "ETIMEDOUT") {
    throw new Error(`${command} ${args.join(" ")} timed out after ${timeoutMs}ms`);
  }
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed after ${ms}ms`);
  }
}

async function ensureDockerConfig() {
  await fs.mkdir(dockerConfigDir, { recursive: true });
  const configFile = path.join(dockerConfigDir, "config.json");
  await fs.writeFile(configFile, "{}");
}

async function main() {
  if (shouldSkip) {
    console.log("[preflight] skipping Docker readiness check (PINE_SKIP_DOCKER_PREFLIGHT=1)");
    return;
  }

  await ensureDockerConfig();

  console.log("[preflight] checking Docker daemon...");
  run("docker", ["info", "--format", "{{.ServerVersion}}"], { timeoutMs: 20000 });

  console.log(`[preflight] ensuring image is available: ${image}`);
  try {
    run("docker", ["image", "inspect", image], { timeoutMs: 20000, stdio: "ignore" });
  } catch {
    console.log(`[preflight] pulling image: ${image}`);
    run("docker", ["pull", image], { timeoutMs: 900000 });
  }

  console.log(`[preflight] warming runtime (${engine})...`);
  const platformArgs = platform ? ["--platform", platform] : [];
  if (engine === "tectonic") {
    run("docker", ["run", "--rm", "--network", "none", ...platformArgs, "--entrypoint", "tectonic", image, "--version"], { timeoutMs: 30000 });
  } else {
    run("docker", ["run", "--rm", "--network", "none", ...platformArgs, image, "pdflatex", "--version"], { timeoutMs: 30000 });
  }

  console.log("[preflight] Docker LaTeX runtime is ready.");
}

main().catch((err) => {
  console.error(`[preflight] failed: ${err.message}`);
  process.exit(1);
});
