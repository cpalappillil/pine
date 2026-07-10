import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const frontend = path.join(root, "Pine-AI-Latex-Editor-codebase");
const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
const [nodeMajor, nodeMinor] = process.versions.node.split(".").map(Number);

function run(command, args, options = {}) {
  console.log(`\n[setup] ${options.label || `${command} ${args.join(" ")}`}`);
  const result = spawnSync(command, args, {
    cwd: options.cwd || root,
    env: { ...process.env, ...options.env },
    stdio: "inherit",
    shell: false,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${options.label || command} failed with code ${result.status}.`);
}

try {
  if (nodeMajor < 20 || (nodeMajor === 20 && nodeMinor < 9)) {
    throw new Error(`Node.js 20.9 or newer is required; found ${process.versions.node}.`);
  }
  run(npmCommand, ["ci", "--ignore-scripts"], { label: "Installing API dependencies" });
  run(npmCommand, ["ci", "--ignore-scripts"], { cwd: frontend, label: "Installing UI dependencies" });
  run(process.execPath, ["scripts/ensure-latex-runtime.mjs"], { label: "Preparing the LaTeX runtime" });
  run(npmCommand, ["run", "build"], {
    label: "Building Pine",
    env: { NEXT_PUBLIC_API_BASE: "" },
  });
  console.log("\n[setup] Pine is ready. Run `npm start`.");
} catch (error) {
  console.error(`\n[setup] Failed: ${error.message}`);
  console.error("[setup] Run `npm run doctor` for prerequisite diagnostics.");
  process.exit(1);
}
