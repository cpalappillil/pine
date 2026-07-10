import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { getLatexRuntimeConfig } from "./runtime-config.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
dotenv.config({ path: path.join(root, ".env.local"), override: false, quiet: true });
dotenv.config({ path: path.join(root, ".env"), override: false, quiet: true });
const runtime = getLatexRuntimeConfig();
const checks = [];

function check(name, action, help) {
  try {
    const detail = action();
    checks.push({ ok: true, name, detail });
  } catch (error) {
    checks.push({ ok: false, name, detail: error.message, help });
  }
}

check("Node.js", () => {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 20 || (major === 20 && minor < 9)) throw new Error(`Found ${process.versions.node}`);
  return process.versions.node;
}, "Install Node.js 20.9 or newer.");

check("Docker", () => execFileSync("docker", ["info", "--format", "{{.ServerVersion}}"], { encoding: "utf8", timeout: 20000 }).trim(), "Install and start Docker Desktop or Docker Engine.");
check("LaTeX image", () => {
  execFileSync("docker", ["image", "inspect", runtime.image], { stdio: "ignore", timeout: 20000 });
  return `${runtime.image} (${runtime.engine})`;
}, "Run `npm run setup` to download the compiler image.");
check("Codex CLI", () => execFileSync("codex", ["--version"], { encoding: "utf8", timeout: 10000 }).trim(), "Install the Codex CLI.");
check("Codex login", () => {
  const result = spawnSync("codex", ["login", "status"], { encoding: "utf8", timeout: 10000, shell: false });
  if (result.error) throw result.error;
  const status = `${result.stdout || ""}\n${result.stderr || ""}`.trim();
  if (!/logged in using chatgpt/i.test(status)) throw new Error(status || "Not signed in");
  return status;
}, "Run `codex login` and sign in with ChatGPT.");
check("Codex model cache", () => {
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  const cache = path.join(codexHome, "models_cache.json");
  if (!fs.existsSync(cache)) throw new Error(`Not found at ${cache}`);
  return cache;
}, "Run Codex once to refresh its available-model cache.");

for (const item of checks) {
  console.log(`${item.ok ? "✓" : "✗"} ${item.name}: ${item.detail}`);
  if (!item.ok) console.log(`  ${item.help}`);
}

if (checks.some((item) => !item.ok)) process.exitCode = 1;
