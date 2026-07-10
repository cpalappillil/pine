import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const frontend = path.join(root, "Pine-AI-Latex-Editor-codebase");
const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
const mode = process.argv[2] === "dev" ? "dev" : "start";
const children = new Set();
let stopping = false;

function start(command, args, options = {}) {
  const child = spawn(command, args, {
    cwd: options.cwd || root,
    env: { ...process.env, ...options.env },
    stdio: "inherit",
    shell: false,
  });
  children.add(child);
  child.on("error", (error) => {
    console.error(`[pine] Could not start ${command}: ${error.message}`);
    stop(1);
  });
  child.on("exit", (code, signal) => {
    children.delete(child);
    if (!stopping) {
      console.error(`[pine] ${command} stopped${signal ? ` (${signal})` : ` with code ${code ?? 1}`}.`);
      stop(code || 1);
    }
  });
  return child;
}

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill();
  setTimeout(() => process.exit(code), 100).unref();
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => stop(0));
}

if (mode === "dev") {
  console.log("[pine] Development UI: http://127.0.0.1:3000");
  start(process.execPath, ["server.js"], {
    env: { API_PORT: "3001", PINE_HOST: "127.0.0.1" },
  });
  start(npmCommand, ["run", "dev", "--", "--hostname", "127.0.0.1", "--port", "3000"], {
    cwd: frontend,
    env: { NEXT_PUBLIC_API_BASE: "http://127.0.0.1:3001" },
  });
} else {
  const indexFile = path.join(frontend, "out", "index.html");
  if (!fs.existsSync(indexFile)) {
    console.error("[pine] The production UI has not been built. Run `npm run setup` first.");
    process.exit(1);
  }
  console.log("[pine] Pine is available at http://127.0.0.1:3000");
  start(process.execPath, ["server.js"], {
    env: { PORT: "3000", PINE_HOST: "127.0.0.1" },
  });
}
