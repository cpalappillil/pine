"use client";

import * as React from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { FileExplorer } from "@/components/pine/FileExplorer";
import { LatexEditor } from "@/components/pine/LatexEditor";
import { AISidebar } from "@/components/pine/AISidebar";

type PineProject = {
  id: string;
  name: string;
  lastCompileOk?: boolean;
};

type ChatMessage = {
  role: "user" | "assistant";
  message: string;
  at?: string;
  kind?: "message" | "status" | "commentary" | "tool" | "result";
  title?: string;
  status?: string;
  activityKey?: string;
};

type ChatSession = {
  id: string;
  title: string;
  updatedAt: string;
  lastMessagePreview?: string;
};

type Attachment = {
  id: string;
  originalName: string;
  selected?: boolean;
};

type CodexModel = {
  id: string;
  name: string;
};

type RuntimeIssue = { id: string; message: string; action: string };

type AgentFileChange = {
  operation: "write" | "delete" | "move";
  path: string;
  targetPath?: string;
};

type PendingSuggestion = {
  id: string;
  projectId: string;
  baseTex: string;
  proposedTex: string;
};

const API_BASE = process.env.NEXT_PUBLIC_API_BASE || "";
const DRAFT_PREFIX = "pine:draft:v1";

function draftKey(projectId: string, fileName: string) {
  return `${DRAFT_PREFIX}:${projectId}:${encodeURIComponent(fileName)}`;
}

function readDraft(projectId: string, fileName: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    const saved = JSON.parse(window.localStorage.getItem(draftKey(projectId, fileName)) || "null");
    return typeof saved?.content === "string" ? saved.content : null;
  } catch {
    return null;
  }
}

export default function Home() {
  const [projects, setProjects] = React.useState<PineProject[]>([]);
  const [currentProjectId, setCurrentProjectId] = React.useState<string>("");
  const [activeFile, setActiveFile] = React.useState<string>("main.tex");
  const [openTabs, setOpenTabs] = React.useState<string[]>(["main.tex"]);
  const [projectFiles, setProjectFiles] = React.useState<string[]>(["main.tex", "PINE.md", "compile.log"]);
  const [binaryFiles, setBinaryFiles] = React.useState<Record<string, true>>({});
  const [files, setFiles] = React.useState<Record<string, string>>({
    "main.tex": "",
    "PINE.md": "",
    "compile.log": "No compile log yet.",
  });
  const [chat, setChat] = React.useState<ChatMessage[]>([]);
  const [chatSessions, setChatSessions] = React.useState<ChatSession[]>([]);
  const [activeChatId, setActiveChatId] = React.useState<string>("");
  const [attachments, setAttachments] = React.useState<Attachment[]>([]);
  const [compileStatus, setCompileStatus] = React.useState("Not compiled");
  const [compileOk, setCompileOk] = React.useState<boolean | null>(null);
  const [pdfUrl, setPdfUrl] = React.useState("");
  const [model, setModel] = React.useState("");
  const [codexModels, setCodexModels] = React.useState<CodexModel[]>([]);
  const [codexAuthenticated, setCodexAuthenticated] = React.useState<boolean | null>(null);
  const [runtimeIssues, setRuntimeIssues] = React.useState<RuntimeIssue[]>([]);
  const [mode, setMode] = React.useState<"execute" | "suggest" | "plan">("execute");
  const [useWebSearch, setUseWebSearch] = React.useState(false);
  const [chatBusy, setChatBusy] = React.useState(false);
  const [showExplorer, setShowExplorer] = React.useState(true);
  const [showAssistant, setShowAssistant] = React.useState(true);
  const [compiledBaseline, setCompiledBaseline] = React.useState("");
  const [pendingSuggestion, setPendingSuggestion] = React.useState<PendingSuggestion | null>(null);
  const [suggestionBusy, setSuggestionBusy] = React.useState(false);
  const [dirtyFiles, setDirtyFiles] = React.useState<Set<string>>(new Set());

  const canEdit = activeFile !== "compile.log" && !binaryFiles[activeFile];
  const isCustomFile = activeFile !== "main.tex" && activeFile !== "PINE.md" && activeFile !== "compile.log";
  const activeChatTitle = chatSessions.find((session) => session.id === activeChatId)?.title || "New task";
  const panelSizes = { explorer: 16, editor: 54, assistant: 30 };
  const visiblePanelTotal = panelSizes.editor
    + (showExplorer ? panelSizes.explorer : 0)
    + (showAssistant ? panelSizes.assistant : 0);
  const normalizedPanelSizes = {
    explorer: (panelSizes.explorer / visiblePanelTotal) * 100,
    editor: (panelSizes.editor / visiblePanelTotal) * 100,
    assistant: (panelSizes.assistant / visiblePanelTotal) * 100,
  };

  const storeDraft = React.useCallback((fileName: string, content: string) => {
    if (!currentProjectId || typeof window === "undefined") return;
    window.localStorage.setItem(draftKey(currentProjectId, fileName), JSON.stringify({ content, updatedAt: Date.now() }));
    setDirtyFiles((previous) => new Set(previous).add(fileName));
  }, [currentProjectId]);

  const clearDraft = React.useCallback((projectId: string, fileName: string) => {
    if (typeof window !== "undefined") window.localStorage.removeItem(draftKey(projectId, fileName));
    setDirtyFiles((previous) => {
      const next = new Set(previous);
      next.delete(fileName);
      return next;
    });
  }, []);

  React.useEffect(() => {
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      if (dirtyFiles.size === 0) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeUnload);
    return () => window.removeEventListener("beforeunload", warnBeforeUnload);
  }, [dirtyFiles]);

  const openFileInEditor = React.useCallback((fileName: string) => {
    setActiveFile(fileName);
    setOpenTabs((prev) => (prev.includes(fileName) ? prev : [...prev, fileName]));
  }, []);

  const api = React.useCallback(async (path: string, options?: RequestInit) => {
    const headers = new Headers(options?.headers || {});
    if (!(options?.body instanceof FormData)) headers.set("Content-Type", "application/json");
    let res: Response;
    try {
      res = await fetch(`${API_BASE}${path}`, { ...options, headers });
    } catch {
      throw new Error(`Backend unreachable at ${API_BASE}. Start the API server and retry.`);
    }
    if (!res.ok) {
      let errorMessage = `${res.status}`;
      try {
        const body = await res.json();
        errorMessage = body.error || body.compile?.errorSummary || errorMessage;
      } catch {
        // keep status-based error
      }
      throw new Error(errorMessage);
    }
    const contentType = res.headers.get("content-type") || "";
    if (contentType.includes("application/json")) return res.json();
    return res.text();
  }, []);

  const loadCompileLog = React.useCallback(
    async (projectId: string) => {
      try {
        const log = await api(`/api/projects/${projectId}/compile-log`);
        setFiles((prev) => ({ ...prev, "compile.log": String(log) }));
      } catch {
        setFiles((prev) => ({ ...prev, "compile.log": "No compile log yet." }));
      }
    },
    [api]
  );

  const loadProject = React.useCallback(
    async (projectId: string) => {
      const data = await api(`/api/projects/${projectId}`);
      const fileList = await api(`/api/projects/${projectId}/files`);
      const restored = new Set<string>();
      const mainDraft = data.pendingSuggestion?.id ? null : readDraft(projectId, "main.tex");
      const memoryDraft = readDraft(projectId, "PINE.md");
      if (mainDraft !== null && mainDraft !== (data.tex || "")) restored.add("main.tex");
      if (memoryDraft !== null && memoryDraft !== (data.memory || "")) restored.add("PINE.md");
      setCurrentProjectId(projectId);
      setFiles({
        "main.tex": restored.has("main.tex") ? mainDraft || "" : data.tex || "",
        "PINE.md": restored.has("PINE.md") ? memoryDraft || "" : data.memory || "",
        "compile.log": "Loading compile log...",
      });
      setDirtyFiles(restored);
      setCompiledBaseline(data.tex || "");
      setPendingSuggestion(data.pendingSuggestion?.id ? {
        id: data.pendingSuggestion.id,
        projectId,
        baseTex: data.pendingSuggestion.baseTex || data.tex || "",
        proposedTex: data.pendingSuggestion.proposedTex || "",
      } : null);
      setBinaryFiles({});
      setProjectFiles(Array.isArray(fileList.files) ? fileList.files : ["main.tex", "PINE.md", "compile.log"]);
      setChat(Array.isArray(data.chat) ? data.chat : []);
      setChatSessions(Array.isArray(data.chatSessions) ? data.chatSessions : []);
      setActiveChatId(data.activeChatId || "");
      setAttachments(
        Array.isArray(data.attachments) ? data.attachments.map((a: Attachment) => ({ ...a, selected: false })) : []
      );
      setActiveFile("main.tex");
      setOpenTabs(["main.tex"]);
      const ok = Boolean(data.project?.lastCompileOk);
      setCompileOk(ok);
      setCompileStatus(restored.size > 0
        ? `Restored ${restored.size} local draft${restored.size === 1 ? "" : "s"}`
        : ok ? "Compiled" : "Not compiled");
      setPdfUrl(`${API_BASE}/api/projects/${projectId}/pdf?ts=${Date.now()}`);
      await loadCompileLog(projectId);
    },
    [api, loadCompileLog]
  );

  const refreshProjects = React.useCallback(async () => {
    const data = await api("/api/projects");
    let projectsList: PineProject[] = Array.isArray(data.projects) ? data.projects : [];
    if (projectsList.length === 0) {
      await api("/api/projects", {
        method: "POST",
        body: JSON.stringify({ name: "Starter Paper" }),
      });
      const again = await api("/api/projects");
      projectsList = Array.isArray(again.projects) ? again.projects : [];
    }
    setProjects(projectsList);
    if (!currentProjectId && projectsList.length) {
      await loadProject(projectsList[0].id);
    }
  }, [api, currentProjectId, loadProject]);

  React.useEffect(() => {
    refreshProjects().catch(() => {
      setChat([{ role: "assistant", message: "Startup failed. Run npm run doctor, then restart Pine." }]);
    });
  }, [refreshProjects]);

  React.useEffect(() => {
    api("/api/system/status")
      .then((status) => {
        setCodexAuthenticated(Boolean(status.codex?.authenticated));
        setCodexModels(Array.isArray(status.codex?.models) ? status.codex.models : []);
        setRuntimeIssues(Array.isArray(status.issues) ? status.issues : []);
      })
      .catch(() => {
        setCodexAuthenticated(false);
        setCodexModels([]);
        setRuntimeIssues([{ id: "api", message: "Pine's local API is unavailable.", action: "Run npm start or npm run doctor." }]);
      });
  }, [api]);

  React.useEffect(() => {
    if (!pendingSuggestion || pendingSuggestion.projectId !== currentProjectId) return;
    const timer = window.setTimeout(() => {
      api(`/api/projects/${currentProjectId}/suggestion`, {
        method: "PUT",
        body: JSON.stringify({
          id: pendingSuggestion.id,
          proposedTex: pendingSuggestion.proposedTex,
        }),
      }).catch(() => {
        // Acceptance still performs a conflict check; avoid interrupting editing for a transient autosave error.
      });
    }, 500);
    return () => window.clearTimeout(timer);
  }, [api, currentProjectId, pendingSuggestion]);

  const refreshChatSessions = React.useCallback(async (projectId: string) => {
    const data = await api(`/api/projects/${projectId}/chats`);
    const sessions = Array.isArray(data.chats) ? data.chats : [];
    setChatSessions(sessions);
    return sessions;
  }, [api]);

  const handleNewChat = React.useCallback(async () => {
    if (!currentProjectId) return;
    try {
      const created = await api(`/api/projects/${currentProjectId}/chats`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      const nextId = created.chat?.id;
      const sessions = await refreshChatSessions(currentProjectId);
      setChat([]);
      setActiveChatId(nextId || sessions[0]?.id || "");
    } catch (err) {
      setChat((prev) => [...prev, { role: "assistant", message: `New chat failed: ${(err as Error).message}` }]);
    }
  }, [api, currentProjectId, refreshChatSessions]);

  const handleSelectChat = React.useCallback(async (chatId: string) => {
    if (!currentProjectId) return;
    try {
      const data = await api(`/api/projects/${currentProjectId}/chats/${chatId}`);
      setActiveChatId(chatId);
      setChat(Array.isArray(data.messages) ? data.messages : []);
    } catch (err) {
      setChat((prev) => [...prev, { role: "assistant", message: `Load chat failed: ${(err as Error).message}` }]);
    }
  }, [api, currentProjectId]);

  const handleCreateProject = async (name: string) => {
    if (dirtyFiles.size > 0 && !window.confirm("This project has unsaved changes. Create a new project and keep local recovery drafts?")) return;
    try {
      const created = await api("/api/projects", {
        method: "POST",
        body: JSON.stringify({ name }),
      });
      await refreshProjects();
      await loadProject(created.project.id);
    } catch (err) {
      setChat((prev) => [...prev, { role: "assistant", message: `Create project failed: ${(err as Error).message}` }]);
      throw err;
    }
  };

  const handleExportProject = async () => {
    if (!currentProjectId) return;
    if (dirtyFiles.size > 0) {
      window.alert("Save the current project before exporting so the backup includes your latest changes.");
      return;
    }
    const response = await fetch(`${API_BASE}/api/projects/${currentProjectId}/export`);
    if (!response.ok) throw new Error("Project export failed");
    const blob = await response.blob();
    const disposition = response.headers.get("content-disposition") || "";
    const fileName = disposition.match(/filename="([^"]+)"/)?.[1] || "pine-project.pine.json";
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(href), 1000);
  };

  const handleCreateFile = async (name: string) => {
    if (!currentProjectId) return;
    try {
      const created = await api(`/api/projects/${currentProjectId}/files`, {
        method: "POST",
        body: JSON.stringify({ name, content: "" }),
      });
      const nextName = created.name || name;
      const fileList = await api(`/api/projects/${currentProjectId}/files`);
      setProjectFiles(Array.isArray(fileList.files) ? fileList.files : projectFiles);
      setFiles((prev) => ({ ...prev, [nextName]: "" }));
      openFileInEditor(nextName);
    } catch (err) {
      setChat((prev) => [...prev, { role: "assistant", message: `Create file failed: ${(err as Error).message}` }]);
      throw err;
    }
  };

  const handleUploadProjectFiles = async (selectedFiles: FileList) => {
    if (!currentProjectId || !selectedFiles.length) return;
    const form = new FormData();
    const paths: string[] = [];
    for (const f of Array.from(selectedFiles)) {
      form.append("files", f);
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath;
      paths.push(rel && rel.length ? rel : f.name);
    }
    form.append("paths", JSON.stringify(paths));
    try {
      const result = await api(`/api/projects/${currentProjectId}/files/upload`, {
        method: "POST",
        body: form,
      });
      const names: string[] = Array.isArray(result.files) ? result.files : [];
      const fileList = await api(`/api/projects/${currentProjectId}/files`);
      setProjectFiles(Array.isArray(fileList.files) ? fileList.files : projectFiles);
      if (names.length) {
        openFileInEditor(names[0]);
        setChat((prev) => [...prev, { role: "assistant", message: `Uploaded ${names.length} project file(s).` }]);
      }
    } catch (err) {
      setChat((prev) => [...prev, { role: "assistant", message: `Project upload failed: ${(err as Error).message}` }]);
    }
  };

  const handleDeleteFile = async (fileName: string) => {
    if (!currentProjectId) return;
    try {
      await api(`/api/projects/${currentProjectId}/file?path=${encodeURIComponent(fileName)}`, { method: "DELETE" });
      setProjectFiles((previous) => previous.filter((name) => name !== fileName));
      setFiles((previous) => {
        const next = { ...previous };
        delete next[fileName];
        return next;
      });
      setBinaryFiles((previous) => {
        const next = { ...previous };
        delete next[fileName];
        return next;
      });
      setOpenTabs((previous) => {
        const next = previous.filter((name) => name !== fileName);
        if (activeFile === fileName) setActiveFile(next[0] || "main.tex");
        return next.length ? next : ["main.tex"];
      });
      clearDraft(currentProjectId, fileName);
    } catch (err) {
      setChat((previous) => [...previous, { role: "assistant", message: `Delete failed: ${(err as Error).message}` }]);
    }
  };

  const handleSaveActiveFile = async (nextText: string) => {
    if (!currentProjectId) return;
    if (activeFile === "main.tex") {
      try {
        setCompileStatus("Compiling...");
        setCompileOk(null);
        await api(`/api/projects/${currentProjectId}/tex`, {
          method: "PUT",
          body: JSON.stringify({ tex: nextText }),
        });
        setFiles((prev) => ({ ...prev, "main.tex": nextText }));
        setCompiledBaseline(nextText);
        setCompileStatus("Compiled");
        setCompileOk(true);
        setPdfUrl(`${API_BASE}/api/projects/${currentProjectId}/pdf?ts=${Date.now()}`);
        clearDraft(currentProjectId, "main.tex");
      } catch (err) {
        setCompileStatus("Compile failed");
        setCompileOk(false);
        setChat((prev) => [...prev, { role: "assistant", message: `Compile error:\n${(err as Error).message}` }]);
      }
      await loadCompileLog(currentProjectId);
      return;
    }

    if (activeFile === "PINE.md") {
      await api(`/api/projects/${currentProjectId}/memory`, {
        method: "PUT",
        body: JSON.stringify({ memory: nextText }),
      });
      setFiles((prev) => ({ ...prev, "PINE.md": nextText }));
      clearDraft(currentProjectId, "PINE.md");
      setChat((prev) => [...prev, { role: "assistant", message: "Saved PINE.md" }]);
      return;
    }

    if (isCustomFile) {
      await api(`/api/projects/${currentProjectId}/file?path=${encodeURIComponent(activeFile)}`, {
        method: "PUT",
        body: JSON.stringify({ content: nextText }),
      });
      setFiles((prev) => ({ ...prev, [activeFile]: nextText }));
      clearDraft(currentProjectId, activeFile);
      setChat((prev) => [...prev, { role: "assistant", message: `Saved ${activeFile}` }]);
    }
  };

  const handleCompile = async () => {
    await handleSaveActiveFile(files["main.tex"]);
  };

  const handleAcceptSuggestion = async () => {
    if (!currentProjectId || !pendingSuggestion || pendingSuggestion.projectId !== currentProjectId) return;
    setSuggestionBusy(true);
    setCompileStatus("Compiling suggestion...");
    setCompileOk(null);
    try {
      await api(`/api/projects/${currentProjectId}/tex`, {
        method: "PUT",
        body: JSON.stringify({
          tex: pendingSuggestion.proposedTex,
          baseTex: pendingSuggestion.baseTex,
          suggestionId: pendingSuggestion.id,
        }),
      });
      const acceptedTex = pendingSuggestion.proposedTex;
      setFiles((previous) => ({ ...previous, "main.tex": acceptedTex }));
      setCompiledBaseline(acceptedTex);
      setPendingSuggestion(null);
      setCompileStatus("Suggestion accepted");
      setCompileOk(true);
      setPdfUrl(`${API_BASE}/api/projects/${currentProjectId}/pdf?ts=${Date.now()}`);
      clearDraft(currentProjectId, "main.tex");
      await loadCompileLog(currentProjectId);
    } catch (error) {
      setCompileStatus("Suggestion needs review");
      setCompileOk(false);
      setChat((previous) => [...previous, {
        role: "assistant",
        message: `Could not accept suggestion: ${(error as Error).message}`,
      }]);
    } finally {
      setSuggestionBusy(false);
    }
  };

  const handleRejectSuggestion = async () => {
    if (!currentProjectId || !pendingSuggestion) return;
    setSuggestionBusy(true);
    try {
      await api(`/api/projects/${currentProjectId}/suggestion?id=${encodeURIComponent(pendingSuggestion.id)}`, {
        method: "DELETE",
      });
      setPendingSuggestion(null);
      setCompileStatus(compileOk === false ? "Not compiled" : "Suggestion rejected");
    } catch (error) {
      setChat((previous) => [...previous, {
        role: "assistant",
        message: `Could not reject suggestion: ${(error as Error).message}`,
      }]);
    } finally {
      setSuggestionBusy(false);
    }
  };

  const handleUploadAttachments = async (selectedFiles: FileList) => {
    if (!currentProjectId || !selectedFiles.length) return;
    const form = new FormData();
    for (const f of Array.from(selectedFiles)) form.append("files", f);
    const data = await api(`/api/projects/${currentProjectId}/attachments`, {
      method: "POST",
      body: form,
    });
    setAttachments((prev) => [...prev, ...data.attachments.map((a: Attachment) => ({ ...a, selected: true }))]);
    setChat((prev) => [...prev, { role: "assistant", message: `Uploaded ${data.attachments.length} attachment(s).` }]);
  };

  const handleSendChat = async (message: string) => {
    if (!currentProjectId || !message.trim()) return;
    if (dirtyFiles.size > 0) {
      setChat((previous) => [...previous, { role: "assistant", message: "Save your local draft before asking Pine to modify this project." }]);
      return;
    }
    const selectedAttachmentIds = attachments.filter((a) => a.selected).map((a) => a.id);
    setChat((prev) => [...prev, { role: "user", message }]);
    setChatBusy(true);
    try {
      const response = await fetch(`${API_BASE}/api/projects/${currentProjectId}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify({
          message,
          chatId: activeChatId,
          mode,
          model,
          useWebSearch,
          attachmentIds: selectedAttachmentIds,
        }),
      });
      if (!response.ok || !response.body) throw new Error(`Assistant request failed (${response.status})`);

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let data: {
        chatId?: string;
        assistantMessage?: string;
        texChanged?: boolean;
        tex?: string;
        filesChanged?: boolean;
        fileChanges?: AgentFileChange[];
        compile?: { ok?: boolean };
        suggestion?: { id: string; baseTex: string; proposedTex: string } | null;
        error?: string;
      } | null = null;

      while (true) {
        const { value, done } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        const events = buffer.split("\n\n");
        buffer = events.pop() || "";
        for (const block of events) {
          const line = block.split("\n").find((entry) => entry.startsWith("data: "));
          if (!line) continue;
          const event = JSON.parse(line.slice(6));
          if (event.type === "activity") {
            const activity = event.data || {};
            const kind: ChatMessage["kind"] = activity.type === "commentary"
              ? "commentary"
              : activity.type === "tool_start"
                ? "tool"
                : activity.type === "tool_result"
                  ? "result"
                  : "status";
            setChat((previous) => {
              let next = previous;
              if (activity.type === "tool_start") {
                next = next.map((item) =>
                  item.kind === "status" && item.status === "running"
                    ? { ...item, status: "complete" }
                    : item
                );
              }
              if (activity.type === "tool_result") {
                let settled = false;
                const hasExactMatch = Boolean(activity.activityKey) && next.some((item) =>
                  item.kind === "tool" && item.status === "running" && item.activityKey === activity.activityKey
                );
                next = next.map((item) => {
                  const exactMatch = activity.activityKey && item.activityKey === activity.activityKey;
                  const fallbackMatch = !hasExactMatch && item.kind === "tool" && item.status === "running";
                  if (!settled && item.kind === "tool" && item.status === "running" && (exactMatch || fallbackMatch)) {
                    settled = true;
                    return { ...item, status: activity.status === "error" ? "error" : "complete" };
                  }
                  return item;
                });
              }
              if (activity.type === "status" && activity.status !== "running") {
                next = next.map((item) =>
                  item.status === "running" && (item.kind === "status" || item.kind === "tool")
                    ? { ...item, status: "complete" }
                    : item
                );
              }
              return [...next, {
                role: "assistant",
                kind,
                title: activity.title,
                message: activity.detail || "",
                status: activity.status,
                activityKey: activity.activityKey,
                at: `live-${Date.now()}-${Math.random()}`,
              }];
            });
          } else if (event.type === "result") {
            setChat((previous) => previous.map((item) =>
              item.status === "running" ? { ...item, status: "complete" } : item
            ));
            data = event.data;
          } else if (event.type === "error") {
            throw new Error(event.data?.error || event.data?.assistantMessage || "Assistant request failed");
          }
        }
        if (done) break;
      }
      if (!data) throw new Error("The assistant stream ended without a result.");
      if (data.chatId) setActiveChatId(data.chatId);
      await refreshChatSessions(currentProjectId);
      setChat((prev) => [...prev, { role: "assistant", kind: "message", message: data?.assistantMessage || "" }]);

      if (data.suggestion?.baseTex && data.suggestion.proposedTex) {
        setPendingSuggestion({
          id: data.suggestion.id,
          projectId: currentProjectId,
          baseTex: data.suggestion.baseTex,
          proposedTex: data.suggestion.proposedTex,
        });
        setActiveFile("main.tex");
        setOpenTabs((previous) => previous.includes("main.tex") ? previous : ["main.tex", ...previous]);
      }

      const fileChanges = Array.isArray(data.fileChanges) ? data.fileChanges : [];
      if (data.filesChanged && fileChanges.length) {
        const deleted = new Set(fileChanges.filter((change) => change.operation === "delete").map((change) => change.path));
        const moved = new Map(
          fileChanges
            .filter((change) => change.operation === "move" && change.targetPath)
            .map((change) => [change.path, change.targetPath as string])
        );
        const fileList = await api(`/api/projects/${currentProjectId}/files`);
        setProjectFiles(Array.isArray(fileList.files) ? fileList.files : projectFiles);
        setFiles((previous) => {
          const next = { ...previous };
          for (const name of deleted) delete next[name];
          for (const source of moved.keys()) delete next[source];
          return next;
        });
        setBinaryFiles((previous) => {
          const next = { ...previous };
          for (const name of deleted) delete next[name];
          for (const source of moved.keys()) delete next[source];
          return next;
        });
        setOpenTabs((previous) => {
          const next = previous
            .filter((name) => !deleted.has(name))
            .map((name) => moved.get(name) || name);
          return next.length ? Array.from(new Set(next)) : ["main.tex"];
        });

        let nextActiveFile = moved.get(activeFile) || activeFile;
        if (deleted.has(activeFile)) nextActiveFile = "main.tex";
        if (nextActiveFile !== activeFile) setActiveFile(nextActiveFile);

        const refreshTargets = new Set<string>();
        for (const change of fileChanges) {
          if (change.operation === "write" && (Object.prototype.hasOwnProperty.call(files, change.path) || openTabs.includes(change.path))) {
            refreshTargets.add(change.path);
          }
          if (change.operation === "move" && change.targetPath && (Object.prototype.hasOwnProperty.call(files, change.path) || openTabs.includes(change.path))) {
            refreshTargets.add(change.targetPath);
          }
        }
        if (nextActiveFile !== "main.tex" && nextActiveFile !== "PINE.md" && nextActiveFile !== "compile.log") {
          refreshTargets.add(nextActiveFile);
        }

        await Promise.all(Array.from(refreshTargets).map(async (fileName) => {
          const refreshed = await api(`/api/projects/${currentProjectId}/file?path=${encodeURIComponent(fileName)}`);
          if (refreshed.isBinary) {
            setBinaryFiles((previous) => ({ ...previous, [fileName]: true }));
            setFiles((previous) => ({
              ...previous,
              [fileName]: `[Binary file: ${fileName} (${refreshed.size || 0} bytes)]\nOpen this in an external viewer/editor.`,
            }));
          } else {
            setFiles((previous) => ({ ...previous, [fileName]: refreshed.content || "" }));
          }
        }));
      }

      if (data.texChanged && data.tex) {
        const nextTex = data.tex;
        setFiles((prev) => ({ ...prev, "main.tex": nextTex }));
      }
      if ((data.texChanged || data.filesChanged) && data.compile?.ok !== false) {
        setCompileStatus("Auto-compiled");
        setCompileOk(true);
        setPdfUrl(`${API_BASE}/api/projects/${currentProjectId}/pdf?ts=${Date.now()}`);
        await loadCompileLog(currentProjectId);
      }
    } catch (err) {
      setChat((prev) => [
        ...prev.map((item) => item.status === "running" ? { ...item, status: "error" } : item),
        { role: "assistant", message: `Request failed: ${(err as Error).message}` },
      ]);
      setCompileStatus("Compile failed");
      setCompileOk(false);
    } finally {
      setChatBusy(false);
    }
  };

  const handleOpenFile = async (fileName: string) => {
    openFileInEditor(fileName);
    if (!currentProjectId || !fileName || fileName === "main.tex" || fileName === "PINE.md" || fileName === "compile.log") {
      return;
    }
    if (Object.prototype.hasOwnProperty.call(files, fileName)) return;
    try {
      const data = await api(`/api/projects/${currentProjectId}/file?path=${encodeURIComponent(fileName)}`);
      if (data.isBinary) {
        setBinaryFiles((prev) => ({ ...prev, [fileName]: true }));
        setFiles((prev) => ({
          ...prev,
          [fileName]: `[Binary file: ${fileName} (${data.size || 0} bytes)]\nOpen this in an external viewer/editor.`,
        }));
      } else {
        const draft = readDraft(currentProjectId, fileName);
        const restored = draft !== null && draft !== (data.content || "");
        setFiles((prev) => ({ ...prev, [fileName]: restored ? draft : data.content || "" }));
        if (restored) setDirtyFiles((previous) => new Set(previous).add(fileName));
      }
    } catch (err) {
      setChat((prev) => [...prev, { role: "assistant", message: `Open file failed: ${(err as Error).message}` }]);
    }
  };

  const handleTabClose = (fileName: string) => {
    if (dirtyFiles.has(fileName) && !window.confirm(`${fileName} has unsaved changes. Close the tab and keep its local recovery draft?`)) return;
    setOpenTabs((prev) => {
      if (prev.length <= 1) return prev;
      const idx = prev.indexOf(fileName);
      const next = prev.filter((f) => f !== fileName);
      if (activeFile === fileName) {
        const fallback = next[Math.max(0, idx - 1)] || next[0] || "main.tex";
        setActiveFile(fallback);
      }
      return next;
    });
  };

  const handleProjectSelect = async (projectId: string) => {
    if (projectId === currentProjectId) return;
    if (dirtyFiles.size > 0 && !window.confirm("This project has unsaved changes. Switch projects and keep local recovery drafts?")) return;
    await loadProject(projectId);
  };

  return (
    <TooltipProvider>
      <div className="h-screen w-screen overflow-hidden bg-background">
        {!showExplorer && (
          <button
            className="absolute left-0 top-1/2 z-30 flex h-12 w-5 -translate-y-1/2 items-center justify-center rounded-r-lg border border-l-0 bg-sidebar text-muted-foreground shadow-sm transition-colors hover:w-6 hover:text-primary"
            onClick={() => setShowExplorer(true)}
            aria-label="Show explorer"
          >
            <ChevronRight className="size-3.5" />
          </button>
        )}
        {!showAssistant && (
          <button
            className="absolute right-0 top-1/2 z-30 flex h-12 w-5 -translate-y-1/2 items-center justify-center rounded-l-lg border border-r-0 bg-sidebar text-muted-foreground shadow-sm transition-colors hover:w-6 hover:text-primary"
            onClick={() => setShowAssistant(true)}
            aria-label="Show assistant"
          >
            <ChevronLeft className="size-3.5" />
          </button>
        )}
        <ResizablePanelGroup direction="horizontal" className="h-full">
          {showExplorer && (
            <ResizablePanel id="explorer-panel" order={1} defaultSize={normalizedPanelSizes.explorer} minSize={10} maxSize={26}>
              <FileExplorer
                projects={projects}
                currentProjectId={currentProjectId}
                onProjectSelect={handleProjectSelect}
                onProjectCreate={handleCreateProject}
                onProjectExport={handleExportProject}
                files={projectFiles}
                activeFile={activeFile}
                onFileSelect={handleOpenFile}
                onFileCreate={handleCreateFile}
                onFileUpload={handleUploadProjectFiles}
                onFileDelete={handleDeleteFile}
                chats={chatSessions}
                activeChatId={activeChatId}
                onNewChat={handleNewChat}
                onSelectChat={handleSelectChat}
              />
            </ResizablePanel>
          )}

          {showExplorer && (
            <ResizableHandle id="explorer-resize" className="group w-1 bg-border/60 hover:bg-primary/30">
              <button
                className="absolute top-1/2 z-20 flex h-10 w-4 -translate-y-1/2 items-center justify-center rounded-r-md border bg-sidebar text-muted-foreground opacity-40 shadow-sm transition-opacity hover:text-primary group-hover:opacity-100 focus:opacity-100"
                onPointerDown={(event) => event.stopPropagation()}
                onClick={() => setShowExplorer(false)}
                aria-label="Hide explorer"
              >
                <ChevronLeft className="size-3" />
              </button>
            </ResizableHandle>
          )}

          <ResizablePanel id="editor-panel" order={2} defaultSize={normalizedPanelSizes.editor} minSize={30}>
            <LatexEditor
              activeFile={activeFile}
              openTabs={openTabs.map((name) => ({ id: name, name }))}
              onTabSelect={handleOpenFile}
              onTabClose={handleTabClose}
              fileContent={activeFile === "main.tex" && pendingSuggestion ? pendingSuggestion.proposedTex : files[activeFile] || ""}
              comparisonContent={activeFile === "main.tex" && pendingSuggestion
                ? pendingSuggestion.baseTex
                : activeFile === "main.tex" ? compiledBaseline : files[activeFile] || ""}
              onChangeContent={(content) => {
                if (activeFile === "main.tex" && pendingSuggestion) {
                  setPendingSuggestion((previous) => previous ? { ...previous, proposedTex: content } : previous);
                } else {
                  setFiles((previous) => ({ ...previous, [activeFile]: content }));
                  storeDraft(activeFile, content);
                }
              }}
              canEdit={canEdit}
              onSave={() => handleSaveActiveFile(files[activeFile] || "")}
              onCompile={handleCompile}
              onDownload={() => {
                if (!currentProjectId) return;
                window.open(`${API_BASE}/api/projects/${currentProjectId}/pdf?download=1`, "_blank");
              }}
              compileStatus={compileStatus}
              compileOk={compileOk}
              previewUrl={pdfUrl}
              reviewingSuggestion={activeFile === "main.tex" && Boolean(pendingSuggestion)}
              suggestionBusy={suggestionBusy}
              onAcceptSuggestion={handleAcceptSuggestion}
              onRejectSuggestion={handleRejectSuggestion}
              isDirty={dirtyFiles.has(activeFile)}
            />
          </ResizablePanel>

          {showAssistant && (
            <ResizableHandle id="assistant-resize" className="group w-1 bg-border/60 hover:bg-primary/30">
              <button
                className="absolute top-1/2 z-20 flex h-10 w-4 -translate-y-1/2 items-center justify-center rounded-l-md border bg-sidebar text-muted-foreground opacity-40 shadow-sm transition-opacity hover:text-primary group-hover:opacity-100 focus:opacity-100"
                onPointerDown={(event) => event.stopPropagation()}
                onClick={() => setShowAssistant(false)}
                aria-label="Hide assistant"
              >
                <ChevronRight className="size-3" />
              </button>
            </ResizableHandle>
          )}

          {showAssistant && (
            <ResizablePanel id="assistant-panel" order={3} defaultSize={normalizedPanelSizes.assistant} minSize={16} maxSize={55}>
              <AISidebar
                messages={chat}
                onSend={handleSendChat}
                busy={chatBusy}
                model={model}
                onModelChange={setModel}
                models={codexModels}
                codexAuthenticated={codexAuthenticated}
                mode={mode}
                onModeChange={setMode}
                useWebSearch={useWebSearch}
                onUseWebSearchChange={setUseWebSearch}
                attachments={attachments}
                onAttachmentToggle={(id, selected) =>
                  setAttachments((prev) => prev.map((a) => (a.id === id ? { ...a, selected } : a)))
                }
                onAttachmentUpload={handleUploadAttachments}
                taskTitle={activeChatTitle}
                activeContext={activeFile}
                runtimeIssues={runtimeIssues}
              />
            </ResizablePanel>
          )}
        </ResizablePanelGroup>
      </div>
    </TooltipProvider>
  );
}
