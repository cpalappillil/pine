import express from "express";
import fs from "fs/promises";
import { createReadStream } from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { execFile, spawn } from "child_process";
import { promisify } from "util";
import multer from "multer";
import { nanoid } from "nanoid";
import dotenv from "dotenv";
import os from "os";
import { getLatexRuntimeConfig } from "./scripts/runtime-config.mjs";

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(process.cwd(), ".env.local"), override: false, quiet: true });
dotenv.config({ path: path.join(process.cwd(), ".env"), override: false, quiet: true });
dotenv.config({ path: path.join(__dirname, ".env.local"), override: false, quiet: true });
dotenv.config({ path: path.join(__dirname, ".env"), override: false, quiet: true });

const CHAT_TIMEOUT_MS = Number(process.env.PINE_CHAT_TIMEOUT_MS || 180000);
const CHAT_RETRY_COMPILE_MIN_BUDGET_MS = Number(process.env.PINE_CHAT_RETRY_COMPILE_MIN_BUDGET_MS || 60000);
const DEBUG_REQUESTS = process.env.PINE_DEBUG_REQUESTS !== "0";
const app = express();
const port = process.env.API_PORT || process.env.PORT || 3001;
const host = process.env.PINE_HOST || "127.0.0.1";
const dataRoot = path.resolve(process.env.PINE_DATA_ROOT || path.join(__dirname, "data"));
const projectsRoot = path.join(dataRoot, "projects");
const codexSchemaPath = path.join(__dirname, "codex-output-schema.json");
const frontendOut = path.join(__dirname, "Pine-AI-Latex-Editor-codebase", "out");
const CODEX_TIMEOUT_MS = Number(process.env.PINE_CODEX_TIMEOUT_MS || 180000);

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

app.use(express.json({ limit: "5mb" }));
app.use(express.static(frontendOut));
app.use((req, res, next) => {
  const reqId = nanoid(6);
  const startedAt = Date.now();
  req.reqId = reqId;
  req.startedAt = startedAt;
  trace(reqId, "request:start", `${req.method} ${req.originalUrl}`);
  res.on("finish", () => {
    trace(reqId, "request:end", `status=${res.statusCode} duration=${msSince(startedAt)}`);
  });
  next();
});
app.use((req, res, next) => {
  const allowedOrigins = new Set(["http://127.0.0.1:3000", "http://localhost:3000"]);
  const requestOrigin = req.headers.origin;
  if (requestOrigin && allowedOrigins.has(requestOrigin)) {
    res.setHeader("Access-Control-Allow-Origin", requestOrigin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, Accept");
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  next();
});

const defaultTex = `\\documentclass{article}
\\usepackage[utf8]{inputenc}
\\title{New Pine Project}
\\author{}
\\date{\\today}

\\begin{document}

\\maketitle

Hello from Pine.

\\end{document}
`;

const defaultMemory = `# PINE.md
- Prefer concise, technically precise responses.
- Keep LaTeX compilable at all times.
- If edits may break compilation, test and fix before returning.
`;

await fs.mkdir(projectsRoot, { recursive: true });

function projectPath(projectId) {
  const id = safeText(projectId);
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(id)) throw new Error("Invalid project ID");
  const target = path.resolve(projectsRoot, id);
  if (!target.startsWith(`${path.resolve(projectsRoot)}${path.sep}`)) throw new Error("Invalid project path");
  return target;
}

async function ensureProject(projectId) {
  const p = projectPath(projectId);
  await fs.access(p);
  return p;
}

async function readJsonSafe(file, fallback) {
  try {
    const raw = await fs.readFile(file, "utf8");
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

async function writeJson(file, value) {
  await fs.writeFile(file, JSON.stringify(value, null, 2));
}

function safeText(value) {
  return typeof value === "string" ? value : "";
}

function conciseChatTitle(value, fallback = "Chat") {
  const compact = safeText(value).replace(/\s+/g, " ").trim();
  if (!compact) return fallback;
  if (compact.length <= 26) return compact;
  const candidate = compact.slice(0, 26);
  const lastWordBreak = candidate.lastIndexOf(" ");
  return lastWordBreak >= 14 ? candidate.slice(0, lastWordBreak) : candidate;
}

function nowIso() {
  return new Date().toISOString();
}

function trace(reqId, event, extra = "") {
  if (!DEBUG_REQUESTS) return;
  const suffix = extra ? ` ${extra}` : "";
  console.log(`[pine][${nowIso()}][${reqId}] ${event}${suffix}`);
}

function msSince(startMs) {
  return `${Date.now() - startMs}ms`;
}

function safeProjectRelativePath(input) {
  const raw = safeText(input).trim().replace(/\\/g, "/");
  if (!raw) return "";
  if (raw.startsWith("/")) return "";
  const normalized = path.posix.normalize(raw);
  if (!normalized || normalized === "." || normalized === "..") return "";
  if (normalized.startsWith("../") || normalized.includes("\0")) return "";
  return normalized;
}

const AGENT_FILE_OPERATION_LIMIT = 50;
const AGENT_FILE_CONTENT_LIMIT_BYTES = 5 * 1024 * 1024;
const RESERVED_PROJECT_FILES = new Set(["main.tex", "PINE.md", "compile.log"]);

function confinedProjectFileTarget(rootDir, input) {
  const relativePath = safeProjectRelativePath(input);
  if (!relativePath || RESERVED_PROJECT_FILES.has(relativePath)) {
    throw new Error(`Invalid project file path: ${safeText(input) || "(empty)"}`);
  }
  const root = path.resolve(rootDir);
  const target = path.resolve(root, relativePath);
  if (target === root || !target.startsWith(`${root}${path.sep}`)) {
    throw new Error(`Project file path escapes its allowed directory: ${relativePath}`);
  }
  return { relativePath, target };
}

function normalizeAgentFileOperations(value) {
  if (!Array.isArray(value)) return [];
  if (value.length > AGENT_FILE_OPERATION_LIMIT) {
    throw new Error(`Agent requested too many file operations (maximum ${AGENT_FILE_OPERATION_LIMIT}).`);
  }

  let contentBytes = 0;
  return value.map((raw, index) => {
    const operation = safeText(raw?.operation);
    if (!["write", "delete", "move"].includes(operation)) {
      throw new Error(`Unsupported file operation at index ${index}.`);
    }
    const filePath = safeProjectRelativePath(raw?.path);
    if (!filePath || RESERVED_PROJECT_FILES.has(filePath)) {
      throw new Error(`Invalid file operation path at index ${index}.`);
    }
    const targetPath = operation === "move" ? safeProjectRelativePath(raw?.target_path) : "";
    if (operation === "move" && (!targetPath || RESERVED_PROJECT_FILES.has(targetPath))) {
      throw new Error(`Invalid move destination at index ${index}.`);
    }
    const content = operation === "write" ? safeText(raw?.content) : "";
    contentBytes += Buffer.byteLength(content, "utf8");
    if (contentBytes > AGENT_FILE_CONTENT_LIMIT_BYTES) {
      throw new Error("Agent file changes exceed the 5 MB content limit.");
    }
    return { operation, path: filePath, targetPath, content };
  });
}

function isProbablyBinary(buffer) {
  const sample = buffer.subarray(0, Math.min(buffer.length, 8192));
  if (sample.includes(0)) return true;
  let nonText = 0;
  for (const byte of sample) {
    const isTabOrNewline = byte === 9 || byte === 10 || byte === 13;
    const isPrintableAscii = byte >= 32 && byte <= 126;
    if (!isTabOrNewline && !isPrintableAscii) nonText += 1;
  }
  return sample.length > 0 && nonText / sample.length > 0.25;
}

async function listProjects() {
  const ids = await fs.readdir(projectsRoot).catch(() => []);
  const out = [];
  for (const id of ids) {
    const meta = await readJsonSafe(path.join(projectsRoot, id, "project.json"), null);
    if (meta) out.push(meta);
  }
  out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return out;
}

async function listProjectFilesRecursive(rootDir, base = "") {
  const entries = await fs.readdir(rootDir, { withFileTypes: true }).catch(() => []);
  const out = [];
  for (const entry of entries) {
    const rel = base ? path.posix.join(base, entry.name) : entry.name;
    const abs = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await listProjectFilesRecursive(abs, rel)));
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

async function copyRegularProjectFiles(sourceDir, destinationDir) {
  await fs.mkdir(destinationDir, { recursive: true });
  const files = await listProjectFilesRecursive(sourceDir);
  for (const relativePath of files) {
    const source = confinedProjectFileTarget(sourceDir, relativePath).target;
    const destination = confinedProjectFileTarget(destinationDir, relativePath).target;
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.copyFile(source, destination);
  }
}

async function stageAgentFileOperations(projectDir, operations) {
  const fileRoot = path.join(projectDir, "files");
  const stagingDir = path.join(projectDir, `.agent-files-stage-${nanoid(8)}`);
  await fs.mkdir(fileRoot, { recursive: true });
  await copyRegularProjectFiles(fileRoot, stagingDir);

  try {
    for (const operation of operations) {
      const source = confinedProjectFileTarget(stagingDir, operation.path);
      if (operation.operation === "write") {
        const existing = await fs.lstat(source.target).catch(() => null);
        if (existing && !existing.isFile()) throw new Error(`Cannot write over a directory: ${operation.path}`);
        await fs.mkdir(path.dirname(source.target), { recursive: true });
        await fs.writeFile(source.target, operation.content);
        continue;
      }

      const existing = await fs.lstat(source.target).catch(() => null);
      if (!existing || !existing.isFile()) {
        throw new Error(`Cannot ${operation.operation} missing project file: ${operation.path}`);
      }
      if (operation.operation === "delete") {
        await fs.rm(source.target);
        continue;
      }

      const destination = confinedProjectFileTarget(stagingDir, operation.targetPath);
      const destinationExisting = await fs.lstat(destination.target).catch(() => null);
      if (destinationExisting) throw new Error(`Move destination already exists: ${operation.targetPath}`);
      await fs.mkdir(path.dirname(destination.target), { recursive: true });
      await fs.rename(source.target, destination.target);
    }
    return { stagingDir, operations };
  } catch (error) {
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

async function commitStagedProjectFiles(projectDir, staged) {
  if (!staged) return;
  const fileRoot = path.join(projectDir, "files");
  const backupDir = path.join(projectDir, `.agent-files-backup-${nanoid(8)}`);
  await fs.rename(fileRoot, backupDir);
  try {
    await fs.rename(staged.stagingDir, fileRoot);
    await fs.rm(backupDir, { recursive: true, force: true });
  } catch (error) {
    await fs.rm(fileRoot, { recursive: true, force: true }).catch(() => {});
    await fs.rename(backupDir, fileRoot).catch(() => {});
    throw error;
  }
}

async function discardStagedProjectFiles(staged) {
  if (!staged) return;
  await fs.rm(staged.stagingDir, { recursive: true, force: true }).catch(() => {});
}

async function ensureChatStore(projectId) {
  const p = projectPath(projectId);
  const chatsDir = path.join(p, "chats");
  const sessionsFile = path.join(p, "chat-sessions.json");
  await fs.mkdir(chatsDir, { recursive: true });

  let sessions = await readJsonSafe(sessionsFile, null);
  if (!Array.isArray(sessions)) {
    const legacy = await readJsonSafe(path.join(p, "chat.json"), []);
    const initialId = nanoid(8);
    sessions = [{
      id: initialId,
      title: "Chat 1",
      createdAt: nowIso(),
      updatedAt: nowIso(),
      lastMessagePreview: "",
    }];
    await writeJson(path.join(chatsDir, `${initialId}.json`), Array.isArray(legacy) ? legacy : []);
    await writeJson(sessionsFile, sessions);
  }

  if (sessions.length === 0) {
    const initialId = nanoid(8);
    sessions = [{
      id: initialId,
      title: "Chat 1",
      createdAt: nowIso(),
      updatedAt: nowIso(),
      lastMessagePreview: "",
    }];
    await writeJson(path.join(chatsDir, `${initialId}.json`), []);
    await writeJson(sessionsFile, sessions);
  }

  let shortenedTitle = false;
  sessions = sessions.map((session, index) => {
    const nextTitle = conciseChatTitle(session.title, `Chat ${index + 1}`);
    if (nextTitle === session.title) return session;
    shortenedTitle = true;
    return { ...session, title: nextTitle };
  });
  if (shortenedTitle) await writeJson(sessionsFile, sessions);

  return { sessions, sessionsFile, chatsDir };
}

async function listChatSessions(projectId) {
  const { sessions } = await ensureChatStore(projectId);
  return [...sessions].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

async function createChatSession(projectId, title) {
  const { sessions, sessionsFile, chatsDir } = await ensureChatStore(projectId);
  const newSession = {
    id: nanoid(8),
    title: conciseChatTitle(title, `Chat ${sessions.length + 1}`),
    createdAt: nowIso(),
    updatedAt: nowIso(),
    lastMessagePreview: "",
  };
  const next = [newSession, ...sessions];
  await writeJson(sessionsFile, next);
  await writeJson(path.join(chatsDir, `${newSession.id}.json`), []);
  return newSession;
}

async function readChatMessages(projectId, chatId) {
  const p = projectPath(projectId);
  return readJsonSafe(path.join(p, "chats", `${chatId}.json`), []);
}

async function appendChat(projectId, chatId, entry) {
  const { sessions, sessionsFile, chatsDir } = await ensureChatStore(projectId);
  const session = sessions.find((s) => s.id === chatId);
  if (!session) throw new Error("Chat session not found");

  const file = path.join(chatsDir, `${chatId}.json`);
  const messages = await readJsonSafe(file, []);
  const nextEntry = { ...entry, at: nowIso() };
  messages.push(nextEntry);
  await writeJson(file, messages.slice(-300));

  session.updatedAt = nowIso();
  session.lastMessagePreview = safeText(entry.message).slice(0, 140);
  if (session.title.startsWith("Chat ") && entry.role === "user") {
    session.title = conciseChatTitle(entry.message, session.title);
  }
  await writeJson(sessionsFile, sessions);
}

async function buildProjectContext(projectId, tex, memory) {
  const p = projectPath(projectId);
  const filesDir = path.join(p, "files");
  const customFiles = await listProjectFilesRecursive(filesDir);

  const sections = [];
  let budget = 120000;

  const pushText = (label, content) => {
    if (budget <= 0) return;
    const text = safeText(content);
    const capped = text.slice(0, Math.min(text.length, budget));
    sections.push(`### ${label}\n${capped}`);
    budget -= capped.length;
  };

  pushText("main.tex", tex);
  pushText("PINE.md", memory);

  for (const rel of customFiles) {
    if (budget <= 0) break;
    const abs = path.join(filesDir, rel);
    const bytes = await fs.readFile(abs).catch(() => null);
    if (!bytes) continue;
    if (isProbablyBinary(bytes)) {
      sections.push(`### ${rel}\n[binary file omitted: ${bytes.length} bytes]`);
      continue;
    }
    pushText(rel, bytes.toString("utf8"));
  }

  return sections.join("\n\n");
}

async function createProject(name) {
  const id = nanoid(10);
  const p = projectPath(id);
  await fs.mkdir(path.join(p, "compiled"), { recursive: true });
  await fs.mkdir(path.join(p, "attachments"), { recursive: true });
  await fs.mkdir(path.join(p, "files"), { recursive: true });

  const meta = {
    id,
    name: safeText(name).trim() || "Untitled Project",
    createdAt: nowIso(),
    updatedAt: nowIso(),
    lastCompileOk: false,
  };

  await Promise.all([
    writeJson(path.join(p, "project.json"), meta),
    fs.writeFile(path.join(p, "main.tex"), defaultTex),
    fs.writeFile(path.join(p, "PINE.md"), defaultMemory),
    writeJson(path.join(p, "chat.json"), []),
    writeJson(path.join(p, "attachments.json"), []),
  ]);

  return meta;
}

async function loadProject(projectId) {
  const p = await ensureProject(projectId);
  const [meta, tex, memory, attachments, pendingSuggestion] = await Promise.all([
    readJsonSafe(path.join(p, "project.json"), null),
    fs.readFile(path.join(p, "main.tex"), "utf8"),
    fs.readFile(path.join(p, "PINE.md"), "utf8"),
    readJsonSafe(path.join(p, "attachments.json"), []),
    readJsonSafe(path.join(p, "pending-suggestion.json"), null),
  ]);
  if (!meta) throw new Error("Project metadata missing");
  const chatSessions = await listChatSessions(projectId);
  const activeChatId = chatSessions[0]?.id || "";
  const chat = activeChatId ? await readChatMessages(projectId, activeChatId) : [];
  return { path: p, meta, tex, memory, chat, chatSessions, activeChatId, attachments, pendingSuggestion };
}

async function saveMeta(projectId, updater) {
  const p = projectPath(projectId);
  const metaFile = path.join(p, "project.json");
  const meta = await readJsonSafe(metaFile, null);
  if (!meta) throw new Error("Project metadata missing");
  const next = updater(meta);
  await writeJson(metaFile, next);
  return next;
}

async function runLatexCompile(projectId, texContent, customFilesDir) {
  const compileStart = Date.now();
  const compileId = nanoid(6);
  const p = projectPath(projectId);
  const buildDir = path.join(p, "compiled", "build");
  const outputPdf = path.join(p, "compiled", "main.pdf");
  const outputLog = path.join(p, "compiled", "compile.log");
  const dockerConfigDir = path.join(dataRoot, "docker-config");
  const { image, engine, platform, timeoutMs, memoryLimit, cpuLimit } = getLatexRuntimeConfig();

  await fs.rm(buildDir, { recursive: true, force: true });
  await fs.mkdir(buildDir, { recursive: true });
  await fs.mkdir(dockerConfigDir, { recursive: true });
  await fs.writeFile(path.join(dockerConfigDir, "config.json"), "{}");
  await copyRegularProjectFiles(customFilesDir || path.join(p, "files"), buildDir);
  await fs.writeFile(path.join(buildDir, "main.tex"), texContent);

  const runArgs = [
    "run",
    "--rm",
    "--network",
    "none",
    "--memory",
    memoryLimit,
    "--cpus",
    cpuLimit,
    "-v",
    `${buildDir}:/work`,
    "-w",
    "/work",
  ];
  if (platform) {
    runArgs.push("--platform", platform);
  }
  if (engine === "tectonic") {
    runArgs.push("--entrypoint", "tectonic");
  }

  const compileArgs =
    engine === "tectonic"
      ? [
          image,
          "--keep-logs",
          "--keep-intermediates",
          "--outdir",
          "/work",
          "main.tex",
        ]
      : [
          image,
          "pdflatex",
          "-interaction=nonstopmode",
          "-halt-on-error",
          "-file-line-error",
          "-output-directory=/work",
          "main.tex",
        ];

  const args = [...runArgs, ...compileArgs];

  let logText = `Docker compile image: ${image}\nEngine: ${engine}\n`;
  trace(compileId, "compile:start", `project=${projectId} engine=${engine} image=${image}`);
  try {
    const { stdout, stderr } = await execFileAsync("docker", args, {
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, DOCKER_CONFIG: dockerConfigDir },
    });
    logText += `${stdout}\n${stderr}\n`;

    const maybeTectonicLog = path.join(buildDir, "main.log");
    const tectonicLogText = await fs.readFile(maybeTectonicLog, "utf8").catch(() => "");
    if (tectonicLogText) {
      logText += `\n--- main.log ---\n${tectonicLogText}\n`;
    }

    await fs.copyFile(path.join(buildDir, "main.pdf"), outputPdf);
    await fs.writeFile(outputLog, logText);
    trace(compileId, "compile:ok", `duration=${msSince(compileStart)}`);

    return { ok: true, log: logText, errorSummary: null };
  } catch (err) {
    const stdio = `${err.stdout || ""}\n${err.stderr || ""}`;
    const errMsg = safeText(err.message);
    logText += stdio;
    if (errMsg) logText += `\n${errMsg}\n`;
    if (err.code === "ENOENT") {
      logText +=
        "\nDocker is not installed on the server host. Install Docker and ensure the daemon is running.";
    } else if (err.killed || err.signal === "SIGTERM") {
      logText += `\nCompile timed out after ${timeoutMs}ms.`;
      logText += "\nThe Docker client stopped the timed-out compiler process.";
    }

    const maybeTectonicLog = path.join(buildDir, "main.log");
    const tectonicLogText = await fs.readFile(maybeTectonicLog, "utf8").catch(() => "");
    if (tectonicLogText) {
      logText += `\n--- main.log ---\n${tectonicLogText}\n`;
    }

    await fs.writeFile(outputLog, logText);
    const lines = stdio
      .split("\n")
      .filter((line) => line.includes("!") || line.includes("Error") || line.includes("l."))
      .slice(0, 30)
      .join("\n");
    const concise = `${stdio}\n${errMsg}`.trim().split("\n").slice(0, 8).join("\n");
    trace(
      compileId,
      "compile:fail",
      `duration=${msSince(compileStart)} summary=${safeText(lines || concise).slice(0, 160).replace(/\s+/g, " ")}`
    );

    return { ok: false, log: logText, errorSummary: lines || concise || "Docker LaTeX compilation failed." };
  }
}

function codexAttachmentContext(attachments) {
  if (!attachments.length) return "No attachments selected.";
  return attachments.map((attachment) => {
    const relativePath = `attachments/${attachment.fileName}`;
    const extracted = attachment.textExtract ? `\nExtracted text:\n${attachment.textExtract}` : "";
    return `- ${attachment.originalName} (${attachment.mimeType}) at ${relativePath}${extracted}`;
  }).join("\n\n");
}

async function runCodexProcess(args, input, timeoutMs = CODEX_TIMEOUT_MS, onStdoutLine) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    delete env.OPENAI_API_KEY;
    const child = spawn("codex", args, {
      cwd: __dirname,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let lineBuffer = "";
    let settled = false;
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      if (!settled) {
        settled = true;
        reject(new Error(`Codex timed out after ${timeoutMs}ms.`));
      }
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      const text = chunk.toString();
      stdout += text;
      if (!onStdoutLine) return;
      lineBuffer += text;
      const lines = lineBuffer.split("\n");
      lineBuffer = lines.pop() || "";
      for (const line of lines) {
        if (line.trim()) onStdoutLine(line);
      }
    });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    child.on("error", (error) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(error);
      }
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      if (onStdoutLine && lineBuffer.trim()) onStdoutLine(lineBuffer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(stderr.trim() || stdout.trim() || `Codex exited with code ${code}.`));
    });
    child.stdin.end(input);
  });
}

function mapCodexEvent(rawEvent) {
  const item = rawEvent?.item;
  const eventPhase = rawEvent?.type === "item.started" ? "tool_start" : "tool_result";
  const detailText = (value) => {
    if (typeof value === "string") return value.slice(0, 12000);
    try {
      return JSON.stringify(value ?? "", null, 2).slice(0, 12000);
    } catch {
      return safeText(value).slice(0, 12000);
    }
  };
  if (rawEvent?.type === "turn.started") {
    return { type: "status", title: "Thinking", status: "running", activityKey: "turn-thinking" };
  }
  if (rawEvent?.type === "item.started" && item?.type === "command_execution") {
    return {
      type: "tool_start",
      title: "Running command",
      detail: safeText(item.command),
      status: "running",
      activityKey: `command:${safeText(item.command)}`,
    };
  }
  if (rawEvent?.type === "item.completed" && item?.type === "command_execution") {
    return {
      type: "tool_result",
      title: item.exit_code === 0 ? "Command completed" : "Command failed",
      detail: safeText(item.aggregated_output).slice(0, 12000),
      status: item.exit_code === 0 ? "complete" : "error",
      activityKey: `command:${safeText(item.command)}`,
    };
  }
  if (rawEvent?.type === "item.completed" && item?.type === "reasoning") {
    const reasoning = safeText(item.text || item.summary).trim();
    return reasoning ? { type: "commentary", title: "Thinking", detail: reasoning, status: "complete" } : null;
  }
  if (["item.started", "item.completed"].includes(rawEvent?.type) && item?.type === "mcp_tool_call") {
    const toolName = [item.server, item.tool].filter(Boolean).join(" / ") || "Tool call";
    const detail = rawEvent.type === "item.started"
      ? detailText(item.arguments)
      : detailText(item.result || item.error);
    return {
      type: eventPhase,
      title: rawEvent.type === "item.started" ? `Calling ${toolName}` : `${toolName} completed`,
      detail,
      status: rawEvent.type === "item.started" ? "running" : (item.error ? "error" : "complete"),
      activityKey: `mcp:${item.id || toolName}`,
    };
  }
  if (["item.started", "item.completed"].includes(rawEvent?.type) && item?.type === "web_search") {
    return {
      type: eventPhase,
      title: rawEvent.type === "item.started" ? "Searching the web" : "Web search completed",
      detail: detailText(item.query || item.results),
      status: rawEvent.type === "item.started" ? "running" : "complete",
      activityKey: `web:${item.id || detailText(item.query)}`,
    };
  }
  if (["item.started", "item.completed"].includes(rawEvent?.type) && item?.type === "file_change") {
    return {
      type: eventPhase,
      title: rawEvent.type === "item.started" ? "Applying file changes" : "File changes applied",
      detail: detailText(item.changes || item),
      status: rawEvent.type === "item.started" ? "running" : (item.status === "failed" ? "error" : "complete"),
      activityKey: `file:${item.id || "changes"}`,
    };
  }
  if (rawEvent?.type === "item.completed" && item?.type === "error") {
    return { type: "tool_result", title: "Codex error", detail: detailText(item.message || item), status: "error" };
  }
  if (rawEvent?.type === "item.completed" && item?.type === "agent_message") {
    const text = safeText(item.text).trim();
    try {
      const parsed = JSON.parse(text);
      if (Object.prototype.hasOwnProperty.call(parsed, "assistant_message")) return null;
    } catch {
      // Intermediate Codex commentary is plain text.
    }
    return text ? { type: "commentary", title: "Codex", detail: text, status: "complete" } : null;
  }
  if (rawEvent?.type === "turn.completed") {
    return { type: "status", title: "Finishing", status: "complete", activityKey: "turn-finishing", usage: rawEvent.usage };
  }
  return null;
}

async function callCodex({ model, systemPrompt, userPrompt, useWebSearch, attachments, projectDir, structured = false, onEvent }) {
  const startMs = Date.now();
  const codexReqId = nanoid(6);
  const outputPath = path.join(dataRoot, `.codex-output-${codexReqId}.txt`);
  const imageArgs = attachments
    .filter((attachment) => attachment.mimeType.startsWith("image/"))
    .flatMap((attachment) => ["--image", path.join(projectDir, "attachments", attachment.fileName)]);
  const args = [
    "exec",
    "--ephemeral",
    "--skip-git-repo-check",
    "--sandbox", "read-only",
    "--cd", projectDir,
    "--color", "never",
    "--output-last-message", outputPath,
    ...imageArgs,
  ];
  if (model) args.push("--model", model);
  if (structured) args.push("--output-schema", codexSchemaPath);
  if (onEvent) args.push("--json");
  args.push("-");

  const prompt = [
    systemPrompt,
    "",
    useWebSearch
      ? "Web search is enabled for this request; use it when it materially improves the answer."
      : "Do not browse the web for this request.",
    "",
    "Selected attachments (paths are relative to the project directory):",
    codexAttachmentContext(attachments),
    "",
    userPrompt,
  ].join("\n");

  trace(
    codexReqId,
    "codex:start",
    `model=${model || "auto"} web=${useWebSearch} attachments=${attachments.length} promptChars=${prompt.length}`
  );
  try {
    await runCodexProcess(args, prompt, CODEX_TIMEOUT_MS, onEvent ? (line) => {
      try {
        const mapped = mapCodexEvent(JSON.parse(line));
        if (mapped) onEvent(mapped);
      } catch {
        // Ignore non-JSON diagnostic lines; Codex writes diagnostics to stderr.
      }
    } : undefined);
    const output = await fs.readFile(outputPath, "utf8");
    trace(codexReqId, "codex:ok", `duration=${msSince(startMs)}`);
    return output.trim();
  } finally {
    await fs.rm(outputPath, { force: true }).catch(() => {});
  }
}

function buildAiSystemPrompt(memory) {
  return [
    "You are Pine, an AI LaTeX copilot. Return ONLY valid JSON with keys: assistant_message, updated_tex, changed_tex, file_operations.",
    "Rules:",
    "1) Keep LaTeX compilable.",
    "2) If user asks for no tex changes, set changed_tex to false and updated_tex to empty string.",
    "3) If changing tex, return full file content in updated_tex.",
    "4) Be concise and technical in assistant_message.",
    "5) You can read markdown, PDF, and image attachments provided in the request.",
    "6) When useful, cite what attachment informed your edit.",
    "7) You have read access to project-wide files via the provided context.",
    "8) Use file_operations to manipulate custom project files. Supported operations are write, delete, and move.",
    "9) Every file_operations item must contain operation, path, target_path, and content. Use empty strings for unused fields.",
    "10) Paths are relative to the current Pine project's custom files directory. Never use absolute paths, .., main.tex, PINE.md, compile.log, attachments, compiled output, or paths outside that directory.",
    "11) write creates or replaces path using content. delete removes path. move renames path to target_path without overwriting.",
    "12) Return an empty file_operations array when no custom project files should change.",
    "13) Never attempt filesystem writes through shell commands. Pine validates and applies file_operations server-side.",
    "User memory from PINE.md:",
    memory,
  ].join("\n");
}

function buildSuggestionSystemPrompt(memory) {
  return [
    "You are Pine in SUGGEST MODE. Return ONLY valid JSON with keys: assistant_message, updated_tex, changed_tex, file_operations.",
    "Rules:",
    "1) Suggest changes only to main.tex. Never apply changes directly.",
    "2) When suggesting an edit, set changed_tex to true and return the complete proposed main.tex in updated_tex.",
    "3) Always return an empty file_operations array. Custom project files cannot be changed in Suggest mode.",
    "4) Keep proposed LaTeX compilable and use semantic LaTeX markup.",
    "5) Be concise and explain the intent of the suggestion in assistant_message.",
    "6) If no document change is appropriate, set changed_tex to false and updated_tex to an empty string.",
    "User memory from PINE.md:",
    memory,
  ].join("\n");
}

function buildPlanSystemPrompt(memory) {
  return [
    "You are Pine in PLAN MODE.",
    "Do not edit files. Do not propose direct file writes.",
    "Produce markdown with:",
    "- Clarifying Questions",
    "- Execution Plan",
    "- Risks",
    "- Acceptance Checks",
    "Ask high-leverage questions first, then a concrete step-by-step plan.",
    "Respect user memory:",
    memory,
  ].join("\n");
}

async function getCodexStatus() {
  let loginText = "";
  let version = "";
  try {
    const [loginResult, versionResult] = await Promise.all([
      execFileAsync("codex", ["login", "status"], { timeout: 10000 }),
      execFileAsync("codex", ["--version"], { timeout: 10000 }),
    ]);
    loginText = safeText(loginResult.stdout || loginResult.stderr).trim();
    version = safeText(versionResult.stdout).trim();
  } catch (error) {
    return { installed: false, authenticated: false, error: safeText(error.message), models: [] };
  }

  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  const cache = await readJsonSafe(path.join(codexHome, "models_cache.json"), { models: [] });
  const models = (Array.isArray(cache.models) ? cache.models : [])
    .filter((entry) => entry?.visibility === "list" && safeText(entry.slug))
    .sort((a, b) => Number(a.priority || 0) - Number(b.priority || 0))
    .map((entry) => ({
      id: safeText(entry.slug),
      name: safeText(entry.display_name) || safeText(entry.slug),
      description: safeText(entry.description),
    }));

  return {
    installed: true,
    authenticated: /logged in using chatgpt/i.test(loginText),
    authLabel: loginText,
    version,
    models,
    modelsFetchedAt: cache.fetched_at || null,
  };
}

async function getSystemStatus() {
  const runtime = getLatexRuntimeConfig();
  const [codex, dockerResult, imageResult] = await Promise.all([
    getCodexStatus(),
    execFileAsync("docker", ["info", "--format", "{{.ServerVersion}}"], { timeout: 10000 })
      .then((result) => ({ ok: true, detail: safeText(result.stdout).trim() }))
      .catch((error) => ({ ok: false, detail: safeText(error.message) })),
    execFileAsync("docker", ["image", "inspect", runtime.image], { timeout: 10000 })
      .then(() => ({ ok: true }))
      .catch((error) => ({ ok: false, detail: safeText(error.message) })),
  ]);

  const issues = [];
  if (!codex.installed) {
    issues.push({ id: "codex-missing", message: "Codex CLI is not installed.", action: "Install Codex, then run npm run doctor." });
  } else if (!codex.authenticated) {
    issues.push({ id: "codex-login", message: "Codex is not signed in with ChatGPT.", action: "Run codex login." });
  }
  if (!dockerResult.ok) {
    issues.push({ id: "docker", message: "Docker is not running.", action: "Start Docker Desktop or Docker Engine." });
  } else if (!imageResult.ok) {
    issues.push({ id: "latex-image", message: "The Pine LaTeX image is not installed.", action: "Run npm run setup." });
  }

  return {
    ok: issues.length === 0,
    codex,
    latex: { ...runtime, dockerReady: dockerResult.ok, imageReady: imageResult.ok },
    issues,
  };
}

app.get("/api/codex/status", async (_req, res) => {
  const status = await getCodexStatus();
  res.status(status.installed ? 200 : 503).json(status);
});

app.get("/api/system/status", async (_req, res) => {
  const status = await getSystemStatus();
  res.json(status);
});

app.get("/api/projects", async (_req, res) => {
  const projects = await listProjects();
  res.json({ projects });
});

app.post("/api/projects", async (req, res) => {
  try {
    const project = await createProject(req.body?.name);
    res.status(201).json({ project });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/projects/:id", async (req, res) => {
  try {
    const project = await loadProject(req.params.id);
    res.json({
      project: project.meta,
      tex: project.tex,
      memory: project.memory,
      chat: project.chat,
      chatSessions: project.chatSessions,
      activeChatId: project.activeChatId,
      pendingSuggestion: project.pendingSuggestion,
      attachments: project.attachments.map(({ dataBase64, ...rest }) => rest),
    });
  } catch (err) {
    res.status(404).json({ error: "Project not found" });
  }
});

app.get("/api/projects/:id/files", async (req, res) => {
  try {
    const p = await ensureProject(req.params.id);
    const fileDir = path.join(p, "files");
    await fs.mkdir(fileDir, { recursive: true });
    const customFiles = await listProjectFilesRecursive(fileDir);
    res.json({ files: ["main.tex", "PINE.md", ...customFiles, "compile.log"] });
  } catch {
    res.status(404).json({ error: "Project not found" });
  }
});

app.get("/api/projects/:id/export", async (req, res) => {
  try {
    const project = await loadProject(req.params.id);
    const customFiles = await listProjectFilesRecursive(path.join(project.path, "files"));
    const files = await Promise.all(customFiles.map(async (relativePath) => ({
      path: relativePath,
      contentBase64: (await fs.readFile(path.join(project.path, "files", relativePath))).toString("base64"),
    })));
    const chats = await Promise.all(project.chatSessions.map(async (session) => ({
      id: session.id,
      messages: await readChatMessages(project.meta.id, session.id),
    })));
    const attachments = await Promise.all(project.attachments.map(async ({ dataBase64, textExtract, ...attachment }) => ({
      ...attachment,
      textExtract,
      contentBase64: await fs.readFile(path.join(project.path, "attachments", attachment.fileName))
        .then((bytes) => bytes.toString("base64"))
        .catch(() => dataBase64 || ""),
    })));
    const safeName = safeText(project.meta.name).replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "pine-project";
    const bundle = {
      format: "pine-project",
      version: 1,
      exportedAt: nowIso(),
      project: project.meta,
      documents: { mainTex: project.tex, pineMemory: project.memory },
      files,
      chatSessions: project.chatSessions,
      chats,
      attachments,
      pendingSuggestion: project.pendingSuggestion,
    };
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${safeName}.pine.json"`);
    res.send(JSON.stringify(bundle, null, 2));
  } catch (error) {
    res.status(404).json({ error: error.message || "Project not found" });
  }
});

app.post("/api/projects/:id/files", async (req, res) => {
  try {
    const p = await ensureProject(req.params.id);
    const fileDir = path.join(p, "files");
    await fs.mkdir(fileDir, { recursive: true });
    const name = safeProjectRelativePath(req.body?.name);
    if (!name) return res.status(400).json({ error: "Invalid file name" });
    if (["main.tex", "PINE.md", "compile.log"].includes(name)) {
      return res.status(400).json({ error: "Reserved file name" });
    }
    const target = path.join(fileDir, name);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, safeText(req.body?.content || ""));
    await saveMeta(req.params.id, (m) => ({ ...m, updatedAt: nowIso() }));
    res.status(201).json({ ok: true, name });
  } catch (err) {
    res.status(404).json({ error: err.message || "Project not found" });
  }
});

app.get("/api/projects/:id/files/:name", async (req, res) => {
  try {
    const p = await ensureProject(req.params.id);
    const name = safeProjectRelativePath(decodeURIComponent(req.params.name));
    if (!name) return res.status(400).json({ error: "Invalid file name" });
    const filePath = path.join(p, "files", name);
    const bytes = await fs.readFile(filePath);
    if (isProbablyBinary(bytes)) {
      return res.json({ name, isBinary: true, size: bytes.length, content: "" });
    }
    res.json({ name, isBinary: false, size: bytes.length, content: bytes.toString("utf8") });
  } catch {
    res.status(404).json({ error: "File not found" });
  }
});

app.put("/api/projects/:id/files/:name", async (req, res) => {
  try {
    const p = await ensureProject(req.params.id);
    const name = safeProjectRelativePath(decodeURIComponent(req.params.name));
    if (!name) return res.status(400).json({ error: "Invalid file name" });
    const target = path.join(p, "files", name);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, safeText(req.body?.content));
    await saveMeta(req.params.id, (m) => ({ ...m, updatedAt: nowIso() }));
    res.json({ ok: true });
  } catch {
    res.status(404).json({ error: "File not found" });
  }
});

app.delete("/api/projects/:id/file", async (req, res) => {
  try {
    const p = await ensureProject(req.params.id);
    const name = safeProjectRelativePath(req.query.path);
    if (!name || ["main.tex", "PINE.md", "compile.log"].includes(name)) {
      return res.status(400).json({ error: "Only project files can be deleted" });
    }
    const fileRoot = path.join(p, "files");
    const target = path.join(fileRoot, name);
    await fs.rm(target, { force: true });

    let parent = path.dirname(target);
    while (parent !== fileRoot) {
      const entries = await fs.readdir(parent).catch(() => ["not-empty"]);
      if (entries.length) break;
      await fs.rmdir(parent).catch(() => {});
      parent = path.dirname(parent);
    }

    await saveMeta(req.params.id, (meta) => ({ ...meta, updatedAt: nowIso() }));
    res.json({ ok: true, name });
  } catch (error) {
    res.status(404).json({ error: error.message || "File not found" });
  }
});

app.get("/api/projects/:id/file", async (req, res) => {
  try {
    const p = await ensureProject(req.params.id);
    const rel = safeProjectRelativePath(req.query.path);
    if (!rel) return res.status(400).json({ error: "Invalid file path" });
    const filePath = path.join(p, "files", rel);
    const bytes = await fs.readFile(filePath);
    if (isProbablyBinary(bytes)) {
      return res.json({ name: rel, isBinary: true, size: bytes.length, content: "" });
    }
    res.json({ name: rel, isBinary: false, size: bytes.length, content: bytes.toString("utf8") });
  } catch {
    res.status(404).json({ error: "File not found" });
  }
});

app.put("/api/projects/:id/file", async (req, res) => {
  try {
    const p = await ensureProject(req.params.id);
    const rel = safeProjectRelativePath(req.query.path);
    if (!rel) return res.status(400).json({ error: "Invalid file path" });
    const target = path.join(p, "files", rel);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, safeText(req.body?.content));
    await saveMeta(req.params.id, (m) => ({ ...m, updatedAt: nowIso() }));
    res.json({ ok: true });
  } catch {
    res.status(404).json({ error: "File not found" });
  }
});

app.post("/api/projects/:id/files/upload", upload.array("files", 20), async (req, res) => {
  try {
    const p = await ensureProject(req.params.id);
    const fileDir = path.join(p, "files");
    await fs.mkdir(fileDir, { recursive: true });
    let uploadedPaths = [];
    try {
      uploadedPaths = JSON.parse(safeText(req.body?.paths || "[]"));
      if (!Array.isArray(uploadedPaths)) uploadedPaths = [];
    } catch {
      uploadedPaths = [];
    }
    const uploaded = [];
    for (let i = 0; i < (req.files || []).length; i += 1) {
      const file = req.files[i];
      const rel = safeText(uploadedPaths[i]) || file.originalname;
      const safeName = safeProjectRelativePath(rel);
      if (!safeName || ["main.tex", "PINE.md", "compile.log"].includes(safeName)) {
        continue;
      }
      const target = path.join(fileDir, safeName);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, file.buffer);
      uploaded.push(safeName);
    }
    await saveMeta(req.params.id, (m) => ({ ...m, updatedAt: nowIso() }));
    res.status(201).json({ ok: true, files: uploaded });
  } catch (err) {
    res.status(404).json({ error: err.message || "Project not found" });
  }
});

app.put("/api/projects/:id/tex", async (req, res) => {
  const reqId = req.reqId || nanoid(6);
  const startMs = Date.now();
  try {
    trace(reqId, "tex:update:start", `project=${req.params.id}`);
    const project = await loadProject(req.params.id);
    const nextTex = safeText(req.body?.tex);
    if (typeof req.body?.baseTex === "string" && project.tex !== req.body.baseTex) {
      trace(reqId, "tex:update:conflict", `duration=${msSince(startMs)}`);
      return res.status(409).json({ error: "The document changed after this suggestion was created. Review or regenerate the suggestion before accepting it." });
    }
    if (safeText(req.body?.suggestionId) && project.pendingSuggestion?.id !== req.body.suggestionId) {
      return res.status(409).json({ error: "This suggestion is no longer active." });
    }
    const compileStart = Date.now();
    const result = await runLatexCompile(project.meta.id, nextTex);
    trace(reqId, "tex:update:compile-done", `ok=${result.ok} duration=${msSince(compileStart)}`);

    if (result.ok) {
      await fs.writeFile(path.join(project.path, "main.tex"), nextTex);
      if (safeText(req.body?.suggestionId)) {
        const pendingFile = path.join(project.path, "pending-suggestion.json");
        const pending = await readJsonSafe(pendingFile, null);
        if (pending?.id === req.body.suggestionId) await fs.rm(pendingFile, { force: true });
      }
      await saveMeta(project.meta.id, (m) => ({ ...m, updatedAt: nowIso(), lastCompileOk: true }));
      trace(reqId, "tex:update:ok", `duration=${msSince(startMs)}`);
      return res.json({ ok: true, compile: result });
    }

    await saveMeta(project.meta.id, (m) => ({ ...m, updatedAt: nowIso(), lastCompileOk: false }));
    trace(reqId, "tex:update:failed", `duration=${msSince(startMs)}`);
    return res.status(400).json({ ok: false, compile: result });
  } catch (err) {
    trace(reqId, "tex:update:error", `duration=${msSince(startMs)} error=${safeText(err.message)}`);
    res.status(500).json({ error: err.message });
  }
});

app.put("/api/projects/:id/memory", async (req, res) => {
  try {
    const p = await ensureProject(req.params.id);
    await fs.writeFile(path.join(p, "PINE.md"), safeText(req.body?.memory));
    await saveMeta(req.params.id, (m) => ({ ...m, updatedAt: nowIso() }));
    res.json({ ok: true });
  } catch (err) {
    res.status(404).json({ error: "Project not found" });
  }
});

app.put("/api/projects/:id/suggestion", async (req, res) => {
  try {
    const p = await ensureProject(req.params.id);
    const file = path.join(p, "pending-suggestion.json");
    const pending = await readJsonSafe(file, null);
    if (!pending || pending.id !== safeText(req.body?.id)) {
      return res.status(409).json({ error: "This suggestion is no longer active." });
    }
    const next = {
      ...pending,
      proposedTex: safeText(req.body?.proposedTex),
      updatedAt: nowIso(),
    };
    await writeJson(file, next);
    res.json({ suggestion: next });
  } catch {
    res.status(404).json({ error: "Project not found" });
  }
});

app.delete("/api/projects/:id/suggestion", async (req, res) => {
  try {
    const p = await ensureProject(req.params.id);
    const file = path.join(p, "pending-suggestion.json");
    const pending = await readJsonSafe(file, null);
    if (!pending || pending.id !== safeText(req.query.id)) {
      return res.status(409).json({ error: "This suggestion is no longer active." });
    }
    await fs.rm(file, { force: true });
    res.json({ ok: true });
  } catch {
    res.status(404).json({ error: "Project not found" });
  }
});

app.post("/api/projects/:id/attachments", upload.array("files", 10), async (req, res) => {
  try {
    const p = await ensureProject(req.params.id);
    const fileList = req.files || [];
    const attachmentsFile = path.join(p, "attachments.json");
    const attachments = await readJsonSafe(attachmentsFile, []);
    const created = [];

    for (const file of fileList) {
      const id = nanoid(8);
      const localName = `${id}-${file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
      await fs.writeFile(path.join(p, "attachments", localName), file.buffer);

      let textExtract = "";
      const isText = file.mimetype.startsWith("text/") || file.originalname.endsWith(".md");
      if (isText) {
        textExtract = file.buffer.toString("utf8").slice(0, 20000);
      }

      const item = {
        id,
        originalName: file.originalname,
        fileName: localName,
        mimeType: file.mimetype,
        size: file.size,
        textExtract,
        dataBase64: file.buffer.toString("base64"),
        createdAt: nowIso(),
      };
      attachments.push(item);
      created.push({ ...item, dataBase64: undefined });
    }

    await writeJson(attachmentsFile, attachments);
    await saveMeta(req.params.id, (m) => ({ ...m, updatedAt: nowIso() }));
    res.status(201).json({ attachments: created });
  } catch (err) {
    res.status(404).json({ error: "Project not found" });
  }
});

app.get("/api/projects/:id/chats", async (req, res) => {
  try {
    const chats = await listChatSessions(req.params.id);
    res.json({ chats });
  } catch {
    res.status(404).json({ error: "Project not found" });
  }
});

app.post("/api/projects/:id/chats", async (req, res) => {
  try {
    await ensureProject(req.params.id);
    const chat = await createChatSession(req.params.id, req.body?.title);
    res.status(201).json({ chat });
  } catch {
    res.status(404).json({ error: "Project not found" });
  }
});

app.get("/api/projects/:id/chats/:chatId", async (req, res) => {
  try {
    await ensureProject(req.params.id);
    const chats = await listChatSessions(req.params.id);
    const chat = chats.find((c) => c.id === req.params.chatId);
    if (!chat) return res.status(404).json({ error: "Chat not found" });
    const messages = await readChatMessages(req.params.id, req.params.chatId);
    res.json({ chat, messages });
  } catch {
    res.status(404).json({ error: "Project not found" });
  }
});

app.post("/api/projects/:id/chat", async (req, res) => {
  const reqId = req.reqId || nanoid(6);
  const startMs = Date.now();
  const streaming = (req.headers.accept || "").includes("text/event-stream");
  if (streaming) {
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();
  }
  const emit = (type, data) => {
    if (streaming && !res.writableEnded) {
      res.write(`data: ${JSON.stringify({ type, data })}\n\n`);
    }
  };
  const finish = (status, payload) => {
    if (streaming) {
      emit(status >= 400 ? "error" : "result", payload);
      res.end();
      return;
    }
    res.status(status).json(payload);
  };
  const onCodexEvent = streaming ? (event) => emit("activity", event) : undefined;
  let stagedFiles = null;
  try {
    trace(reqId, "chat:start", `project=${req.params.id}`);
    const { path: p, meta, tex, memory, attachments } = await loadProject(req.params.id);
    trace(reqId, "chat:project-loaded", `duration=${msSince(startMs)}`);
    const message = safeText(req.body?.message);
    const requestedChatId = safeText(req.body?.chatId);
    const mode = req.body?.mode === "plan" ? "plan" : req.body?.mode === "suggest" ? "suggest" : "execute";
    const model = safeText(req.body?.model);
    const useWebSearch = Boolean(req.body?.useWebSearch);

    const chosenAttachmentIds = Array.isArray(req.body?.attachmentIds) ? req.body.attachmentIds : [];
    const selectedAttachments = attachments.filter((a) => chosenAttachmentIds.includes(a.id));
    const chats = await listChatSessions(meta.id);
    const targetChatId = requestedChatId && chats.some((c) => c.id === requestedChatId)
      ? requestedChatId
      : (chats[0]?.id || (await createChatSession(meta.id, "Chat 1")).id);
    const projectContext = await buildProjectContext(meta.id, tex, memory);
    trace(reqId, "chat:context-built", `chars=${projectContext.length} duration=${msSince(startMs)}`);

    await appendChat(meta.id, targetChatId, { role: "user", message, mode, model });
    trace(reqId, "chat:user-appended", `duration=${msSince(startMs)}`);

    if (mode === "plan") {
      const planStart = Date.now();
      const planText = await callCodex({
        model,
        useWebSearch,
        attachments: selectedAttachments,
        projectDir: p,
        systemPrompt: buildPlanSystemPrompt(memory),
        userPrompt: `Project files context:\n${projectContext}\n\nUser request:\n${message}`,
        onEvent: onCodexEvent,
      });
      trace(reqId, "chat:plan-codex-done", `duration=${msSince(planStart)}`);

      await appendChat(meta.id, targetChatId, { role: "assistant", message: planText, mode });
      trace(reqId, "chat:plan:done", `duration=${msSince(startMs)}`);
      return finish(200, { mode, chatId: targetChatId, assistantMessage: planText, texChanged: false });
    }

    const systemPrompt = mode === "suggest" ? buildSuggestionSystemPrompt(memory) : buildAiSystemPrompt(memory);
    const baseUserPrompt = [
      "Project files context:",
      projectContext,
      "",
      "User request:",
      message,
      "",
      "Return JSON only.",
    ].join("\n");

    const firstModelStart = Date.now();
    let aiText = await callCodex({
      model,
      useWebSearch,
      attachments: selectedAttachments,
      projectDir: p,
      structured: true,
      systemPrompt,
      userPrompt: baseUserPrompt,
      onEvent: onCodexEvent,
    });
    trace(reqId, "chat:codex-initial-done", `duration=${msSince(firstModelStart)}`);

    let parsed;
    try {
      parsed = JSON.parse(aiText);
    } catch {
      trace(reqId, "chat:json-repair:start");
      const repairStart = Date.now();
      const repaired = await callCodex({
        model,
        useWebSearch: false,
        attachments: [],
        projectDir: p,
        structured: true,
        systemPrompt: "Return valid JSON only with keys assistant_message, updated_tex, changed_tex, file_operations. file_operations must be an array.",
        userPrompt: `Fix this into valid JSON:\n${aiText}`,
        onEvent: onCodexEvent,
      });
      trace(reqId, "chat:json-repair:done", `duration=${msSince(repairStart)}`);
      parsed = JSON.parse(repaired);
    }

    let assistantMessage = safeText(parsed.assistant_message) || "Applied updates.";
    let changedTex = Boolean(parsed.changed_tex);
    let fileOperations = normalizeAgentFileOperations(parsed.file_operations);
    const candidateTex = safeText(parsed.updated_tex);

    if (mode === "suggest") {
      if (fileOperations.length) {
        assistantMessage = `${assistantMessage}\n\nCustom file operations were omitted because Suggest mode is limited to main.tex.`;
      }
      const proposedTex = changedTex && candidateTex ? candidateTex : "";
      const suggestion = proposedTex ? {
        id: nanoid(10),
        chatId: targetChatId,
        baseTex: tex,
        proposedTex,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      } : null;
      if (suggestion) await writeJson(path.join(p, "pending-suggestion.json"), suggestion);
      await appendChat(meta.id, targetChatId, { role: "assistant", message: assistantMessage, mode });
      trace(reqId, "chat:suggestion-ready", `changed=${Boolean(proposedTex)} duration=${msSince(startMs)}`);
      return finish(200, {
        mode,
        chatId: targetChatId,
        assistantMessage,
        texChanged: false,
        filesChanged: false,
        fileChanges: [],
        suggestion,
      });
    }

    if (!changedTex && fileOperations.length === 0) {
      await appendChat(meta.id, targetChatId, { role: "assistant", message: assistantMessage, mode });
      trace(reqId, "chat:no-project-change", `duration=${msSince(startMs)}`);
      return finish(200, {
        mode,
        chatId: targetChatId,
        assistantMessage,
        texChanged: false,
        filesChanged: false,
        fileChanges: [],
      });
    }

    let currentCandidate = candidateTex || tex;
    if (Date.now() - startMs > CHAT_TIMEOUT_MS) {
      throw new Error(`Chat timeout exceeded before compile (${CHAT_TIMEOUT_MS}ms).`);
    }
    if (fileOperations.length) {
      emit("activity", {
        type: "tool_start",
        title: "Applying project file changes",
        detail: fileOperations.map((operation) =>
          operation.operation === "move"
            ? `${operation.operation} ${operation.path} → ${operation.targetPath}`
            : `${operation.operation} ${operation.path}`
        ).join("\n"),
        status: "running",
        activityKey: "pine-project-files",
      });
      stagedFiles = await stageAgentFileOperations(p, fileOperations);
    }

    const firstCompileStart = Date.now();
    let compileResult = await runLatexCompile(meta.id, currentCandidate, stagedFiles?.stagingDir);
    trace(reqId, "chat:compile-initial-done", `ok=${compileResult.ok} duration=${msSince(firstCompileStart)}`);
    let attempts = 0;

    while (!compileResult.ok && attempts < 3) {
      if (Date.now() - startMs > CHAT_TIMEOUT_MS) {
        trace(reqId, "chat:timeout", `phase=retry attempts=${attempts} elapsed=${msSince(startMs)}`);
        break;
      }
      attempts += 1;
      trace(reqId, "chat:retry:start", `attempt=${attempts}`);
      const fixPrompt = [
        "Your last LaTeX output failed compilation.",
        "Compilation errors:",
        compileResult.errorSummary,
        "",
        "Return JSON only with keys assistant_message, updated_tex, changed_tex, file_operations.",
        "Provide a fully compilable full main.tex when changed_tex is true and a complete corrected file_operations array.",
        "Failed proposed file operations:",
        JSON.stringify(fileOperations),
        "Failed tex:",
        currentCandidate,
      ].join("\n");

      const retryModelStart = Date.now();
      const retryText = await callCodex({
        model,
        useWebSearch: false,
        attachments: selectedAttachments,
        projectDir: p,
        structured: true,
        systemPrompt,
        userPrompt: fixPrompt,
        onEvent: onCodexEvent,
      });
      trace(reqId, "chat:retry:codex-done", `attempt=${attempts} duration=${msSince(retryModelStart)}`);
      if (Date.now() - startMs > CHAT_TIMEOUT_MS) {
        trace(reqId, "chat:timeout", `phase=retry-codex attempts=${attempts} elapsed=${msSince(startMs)}`);
        break;
      }

      const retryJson = JSON.parse(retryText);
      assistantMessage = safeText(retryJson.assistant_message) || assistantMessage;
      changedTex = Boolean(retryJson.changed_tex) || changedTex;
      currentCandidate = safeText(retryJson.updated_tex) || currentCandidate;
      fileOperations = normalizeAgentFileOperations(retryJson.file_operations);
      const elapsed = Date.now() - startMs;
      const remaining = CHAT_TIMEOUT_MS - elapsed;
      if (remaining <= CHAT_RETRY_COMPILE_MIN_BUDGET_MS) {
        trace(
          reqId,
          "chat:timeout",
          `phase=retry-compile attempts=${attempts} elapsed=${msSince(startMs)} remaining=${remaining}ms`
        );
        break;
      }
      await discardStagedProjectFiles(stagedFiles);
      stagedFiles = fileOperations.length ? await stageAgentFileOperations(p, fileOperations) : null;
      const retryCompileStart = Date.now();
      compileResult = await runLatexCompile(meta.id, currentCandidate, stagedFiles?.stagingDir);
      trace(reqId, "chat:retry:compile-done", `attempt=${attempts} ok=${compileResult.ok} duration=${msSince(retryCompileStart)}`);
    }

    if (!compileResult.ok) {
      await discardStagedProjectFiles(stagedFiles);
      stagedFiles = null;
      const failMessage = `${assistantMessage}\n\nI could not produce compilable LaTeX after retries. Existing document unchanged.`;
      await appendChat(meta.id, targetChatId, { role: "assistant", message: failMessage, mode });
      await saveMeta(meta.id, (m) => ({ ...m, updatedAt: nowIso(), lastCompileOk: false }));
      trace(reqId, "chat:failed-after-retries", `attempts=${attempts} duration=${msSince(startMs)}`);
      return finish(400, {
        mode,
        chatId: targetChatId,
        assistantMessage: failMessage,
        texChanged: false,
        filesChanged: false,
        fileChanges: [],
        compile: compileResult,
      });
    }

    await commitStagedProjectFiles(p, stagedFiles);
    stagedFiles = null;
    if (changedTex) await fs.writeFile(path.join(p, "main.tex"), currentCandidate);
    await saveMeta(meta.id, (m) => ({ ...m, updatedAt: nowIso(), lastCompileOk: true }));
    await appendChat(meta.id, targetChatId, { role: "assistant", message: assistantMessage, mode });
    trace(reqId, "chat:success", `attempts=${attempts} duration=${msSince(startMs)}`);

    if (fileOperations.length) {
      emit("activity", {
        type: "tool_result",
        title: "Project files updated",
        detail: `${fileOperations.length} file operation${fileOperations.length === 1 ? "" : "s"} applied inside this Pine project.`,
        status: "complete",
        activityKey: "pine-project-files",
      });
    }

    return finish(200, {
      mode,
      chatId: targetChatId,
      assistantMessage,
      texChanged: changedTex,
      tex: changedTex ? currentCandidate : undefined,
      filesChanged: fileOperations.length > 0,
      fileChanges: fileOperations.map(({ operation, path: filePath, targetPath }) => ({
        operation,
        path: filePath,
        targetPath,
      })),
      compile: compileResult,
    });
  } catch (err) {
    await discardStagedProjectFiles(stagedFiles);
    trace(reqId, "chat:error", `duration=${msSince(startMs)} error=${safeText(err.message)}`);
    return finish(500, { error: err.message || "Chat failed" });
  }
});

app.get("/api/projects/:id/pdf", async (req, res) => {
  try {
    const p = await ensureProject(req.params.id);
    const pdf = path.join(p, "compiled", "main.pdf");
    await fs.access(pdf);

    res.setHeader("Content-Type", "application/pdf");
    if (req.query.download === "1") {
      res.setHeader("Content-Disposition", "attachment; filename=main.pdf");
    }
    createReadStream(pdf).pipe(res);
  } catch {
    res.status(404).json({ error: "No compiled PDF available yet" });
  }
});

app.get("/api/projects/:id/compile-log", async (req, res) => {
  try {
    const p = await ensureProject(req.params.id);
    const log = await fs.readFile(path.join(p, "compiled", "compile.log"), "utf8");
    res.type("text/plain").send(log);
  } catch {
    res.status(404).send("No compile log yet");
  }
});

app.get("*", (req, res, next) => {
  if (req.path.startsWith("/api/")) return next();
  res.sendFile(path.join(frontendOut, "index.html"), (error) => {
    if (error) next(error);
  });
});

if (process.env.PINE_NO_LISTEN !== "1") {
  const server = app.listen(port, host, () => {
    console.log(`Pine running at http://${host}:${port}`);
  });
  server.on("error", (error) => {
    if (error.code === "EADDRINUSE") {
      console.error(`[pine] Port ${port} is already in use. Close the other process or choose a different port.`);
    } else {
      console.error(`[pine] Server failed: ${error.message}`);
    }
    process.exitCode = 1;
  });
}

export {
  app,
  commitStagedProjectFiles,
  confinedProjectFileTarget,
  createProject,
  discardStagedProjectFiles,
  getSystemStatus,
  normalizeAgentFileOperations,
  projectPath,
  runLatexCompile,
  stageAgentFileOperations,
};
