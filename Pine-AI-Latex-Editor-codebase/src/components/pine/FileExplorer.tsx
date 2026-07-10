"use client";

import * as React from "react";
import { Check, ChevronRight, Download, FilePlus2, FileText, Folder, FolderOpen, FolderUp, MessageSquarePlus, MessagesSquare, Plus, Trash2, Upload } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

type TreeNode = {
  id: string;
  name: string;
  type: "file" | "folder";
  path: string;
  children?: TreeNode[];
};

interface FileExplorerProps {
  projects: Array<{ id: string; name: string }>;
  currentProjectId?: string;
  onProjectSelect: (projectId: string) => void;
  onProjectCreate: (name: string) => Promise<void>;
  onProjectExport: () => Promise<void>;
  files: string[];
  activeFile: string;
  onFileSelect: (fileName: string) => void;
  onFileCreate: (name: string) => Promise<void>;
  onFileUpload: (files: FileList) => Promise<void>;
  onFileDelete: (name: string) => Promise<void>;
  chats: Array<{ id: string; title: string; updatedAt: string }>;
  activeChatId: string;
  onNewChat: () => Promise<void>;
  onSelectChat: (chatId: string) => Promise<void>;
}

function buildTree(filePaths: string[]): TreeNode[] {
  const root: TreeNode = { id: "root", name: "root", type: "folder", path: "", children: [] };

  for (const filePath of filePaths) {
    const parts = filePath.split("/").filter(Boolean);
    let cursor = root;
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i];
      const nextPath = parts.slice(0, i + 1).join("/");
      const isLeaf = i === parts.length - 1;

      if (!cursor.children) cursor.children = [];
      let next = cursor.children.find((c) => c.name === part && c.type === (isLeaf ? "file" : "folder"));
      if (!next) {
        next = {
          id: nextPath,
          name: part,
          type: isLeaf ? "file" : "folder",
          path: nextPath,
          children: isLeaf ? undefined : [],
        };
        cursor.children.push(next);
        cursor.children.sort((a, b) => {
          if (a.type !== b.type) return a.type === "folder" ? -1 : 1;
          return a.name.localeCompare(b.name);
        });
      }
      cursor = next;
    }
  }

  return root.children || [];
}

function collectFolderIds(node: TreeNode): string[] {
  if (node.type !== "folder") return [];
  const out = [node.id];
  for (const child of node.children || []) {
    out.push(...collectFolderIds(child));
  }
  return out;
}

function filterTree(nodes: TreeNode[], q: string): TreeNode[] {
  if (!q.trim()) return nodes;
  const query = q.toLowerCase();
  const walk = (node: TreeNode): TreeNode | null => {
    if (node.type === "file") {
      return node.path.toLowerCase().includes(query) ? node : null;
    }
    const nextChildren = (node.children || []).map(walk).filter(Boolean) as TreeNode[];
    if (node.name.toLowerCase().includes(query) || nextChildren.length > 0) {
      return { ...node, children: nextChildren };
    }
    return null;
  };
  return nodes.map(walk).filter(Boolean) as TreeNode[];
}

interface TreeItemProps {
  node: TreeNode;
  activeFile: string;
  expandedFolders: Set<string>;
  onFileSelect: (path: string) => void;
  onToggleFolder: (path: string) => void;
  onExpandFolderDeep: (path: string) => void;
  onFileDelete: (path: string) => Promise<void>;
  pendingDelete: string;
  onDeleteIntent: (path: string) => void;
  level: number;
}

function TreeItem({
  node,
  activeFile,
  expandedFolders,
  onFileSelect,
  onToggleFolder,
  onExpandFolderDeep,
  onFileDelete,
  pendingDelete,
  onDeleteIntent,
  level,
}: TreeItemProps) {
  const clickTimerRef = React.useRef<number | null>(null);

  if (node.type === "file") {
    const protectedFile = ["main.tex", "PINE.md", "compile.log"].includes(node.path);
    const confirmingDelete = pendingDelete === node.path;
    return (
      <div
        className={cn(
          "group flex w-full items-center rounded-md text-sm transition-colors hover:bg-accent/50",
          activeFile === node.path && "bg-accent text-accent-foreground"
        )}
        style={{ paddingLeft: `${8 + level * 14}px` }}
      >
        <button className="flex min-w-0 flex-1 items-center gap-2 py-1 pr-1 text-left" onClick={() => onFileSelect(node.path)}>
          <FileText className="size-4 shrink-0 text-primary" />
          <span className="truncate">{node.name}</span>
        </button>
        {!protectedFile && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                className={cn(
                  "mr-1 rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-destructive/10 hover:text-destructive focus:opacity-100 group-hover:opacity-100",
                  confirmingDelete && "bg-destructive text-white opacity-100 hover:bg-destructive hover:text-white"
                )}
                aria-label={confirmingDelete ? `Confirm delete ${node.path}` : `Delete ${node.path}`}
                onClick={async () => {
                  if (confirmingDelete) {
                    await onFileDelete(node.path);
                    onDeleteIntent("");
                  } else {
                    onDeleteIntent(node.path);
                  }
                }}
              >
                {confirmingDelete ? <Check className="size-3.5" /> : <Trash2 className="size-3.5" />}
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">{confirmingDelete ? "Click again to delete" : "Delete file"}</TooltipContent>
          </Tooltip>
        )}
      </div>
    );
  }

  const expanded = expandedFolders.has(node.path);
  return (
    <div>
      <button
        onClick={() => {
          if (clickTimerRef.current) window.clearTimeout(clickTimerRef.current);
          clickTimerRef.current = window.setTimeout(() => {
            onToggleFolder(node.path);
            clickTimerRef.current = null;
          }, 170);
        }}
        onDoubleClick={() => {
          if (clickTimerRef.current) {
            window.clearTimeout(clickTimerRef.current);
            clickTimerRef.current = null;
          }
          onExpandFolderDeep(node.path);
        }}
        className="flex w-full items-center gap-2 rounded-sm px-2 py-1 text-sm hover:bg-accent/50 transition-colors"
        style={{ paddingLeft: `${8 + level * 14}px` }}
      >
        <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", expanded && "rotate-90")} />
        {expanded ? <FolderOpen className="size-4 text-primary shrink-0" /> : <Folder className="size-4 text-primary shrink-0" />}
        <span className="truncate">{node.name}</span>
      </button>
      {expanded && (node.children || []).map((child) => (
        <TreeItem
          key={child.id}
          node={child}
          activeFile={activeFile}
          expandedFolders={expandedFolders}
          onFileSelect={onFileSelect}
          onToggleFolder={onToggleFolder}
          onExpandFolderDeep={onExpandFolderDeep}
          onFileDelete={onFileDelete}
          pendingDelete={pendingDelete}
          onDeleteIntent={onDeleteIntent}
          level={level + 1}
        />
      ))}
    </div>
  );
}

export function FileExplorer({
  projects,
  currentProjectId,
  onProjectSelect,
  onProjectCreate,
  onProjectExport,
  files,
  activeFile,
  onFileSelect,
  onFileCreate,
  onFileUpload,
  onFileDelete,
  chats,
  activeChatId,
  onNewChat,
  onSelectChat,
}: FileExplorerProps) {
  const [projectQuery, setProjectQuery] = React.useState("");
  const [fileQuery, setFileQuery] = React.useState("");
  const [newProjectName, setNewProjectName] = React.useState("");
  const [newFileName, setNewFileName] = React.useState("");
  const [creatingProject, setCreatingProject] = React.useState(false);
  const [creatingFile, setCreatingFile] = React.useState(false);
  const [showNewProject, setShowNewProject] = React.useState(false);
  const [showNewFile, setShowNewFile] = React.useState(false);
  const [pendingDelete, setPendingDelete] = React.useState("");
  const [expandedFolders, setExpandedFolders] = React.useState<Set<string>>(new Set());
  const [workspaceView, setWorkspaceView] = React.useState<"files" | "threads">("files");
  const uploadInputRef = React.useRef<HTMLInputElement>(null);
  const uploadFolderInputRef = React.useRef<HTMLInputElement>(null);

  const fileTree = React.useMemo(() => buildTree(files), [files]);
  const visibleTree = React.useMemo(() => filterTree(fileTree, fileQuery), [fileTree, fileQuery]);

  React.useEffect(() => {
    const next = new Set<string>();
    const pathParts = activeFile.split("/");
    for (let i = 1; i < pathParts.length; i += 1) {
      next.add(pathParts.slice(0, i).join("/"));
    }
    setExpandedFolders((prev) => {
      const merged = new Set(prev);
      for (const item of next) merged.add(item);
      return merged;
    });
  }, [activeFile]);

  const filteredProjects = projects.filter((p) => p.name.toLowerCase().includes(projectQuery.toLowerCase()));

  const handleCreateProject = async () => {
    if (creatingProject) return;
    setCreatingProject(true);
    try {
      await onProjectCreate(newProjectName.trim() || "Untitled Project");
      setNewProjectName("");
      setShowNewProject(false);
    } finally {
      setCreatingProject(false);
    }
  };

  const handleCreateFile = async () => {
    const name = newFileName.trim();
    if (!name || creatingFile) return;
    setCreatingFile(true);
    try {
      await onFileCreate(name);
      setNewFileName("");
      setShowNewFile(false);
    } finally {
      setCreatingFile(false);
    }
  };

  const toggleFolder = (folderPath: string) => {
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(folderPath)) next.delete(folderPath);
      else next.add(folderPath);
      return next;
    });
  };

  const expandFolderDeep = (folderPath: string) => {
    const findNode = (nodes: TreeNode[]): TreeNode | null => {
      for (const n of nodes) {
        if (n.path === folderPath) return n;
        if (n.type === "folder") {
          const found = findNode(n.children || []);
          if (found) return found;
        }
      }
      return null;
    };

    const node = findNode(fileTree);
    if (!node) return;

    const all = collectFolderIds(node);
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      for (const id of all) next.add(id);
      return next;
    });
  };

  return (
    <div className="flex h-full flex-col bg-sidebar text-sidebar-foreground">
      <div className="flex items-center justify-between border-b border-sidebar-border px-3 py-2">
        <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Workspace</span>
        <div className="flex items-center gap-0.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon" className="size-7" onClick={() => void onProjectExport()} disabled={!currentProjectId} aria-label="Export project backup">
                <Download className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">Export project backup</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant={showNewProject ? "secondary" : "ghost"} size="icon" className="size-7" onClick={() => setShowNewProject((value) => !value)} aria-label="New project">
                <Plus className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">New Project</TooltipContent>
          </Tooltip>
        </div>
      </div>

      <div className="space-y-2 border-b border-sidebar-border p-2">
        {showNewProject && (
          <div className="flex gap-1">
            <Input
              autoFocus
              placeholder="Project name"
              value={newProjectName}
              onChange={(e) => setNewProjectName(e.target.value)}
              className="h-7 bg-background text-xs"
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleCreateProject();
                if (e.key === "Escape") setShowNewProject(false);
              }}
            />
            <Button size="sm" className="h-7 px-2 text-xs" onClick={() => void handleCreateProject()} disabled={creatingProject}>Create</Button>
          </div>
        )}
        <Input
          placeholder="Search projects..."
          value={projectQuery}
          onChange={(e) => setProjectQuery(e.target.value)}
          className="h-7 bg-background text-xs"
        />
      </div>

      <ScrollArea className="h-[28%] border-b border-sidebar-border">
        <div className="py-1 px-1">
          {filteredProjects.map((project) => (
            <button
              key={project.id}
              onClick={() => onProjectSelect(project.id)}
              className={cn(
                "flex w-full items-center gap-2 rounded-sm px-2 py-1 text-sm hover:bg-accent/50 transition-colors",
                currentProjectId === project.id && "bg-accent text-accent-foreground"
              )}
            >
              <Folder className="size-4 text-primary shrink-0" />
              <span className="truncate">{project.name}</span>
            </button>
          ))}
        </div>
      </ScrollArea>

      <div className="grid grid-cols-2 gap-1 border-b border-sidebar-border p-1.5">
        <button
          className={cn(
            "flex h-7 items-center justify-center gap-1.5 rounded-md text-xs transition-colors",
            workspaceView === "files" ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-accent/50"
          )}
          onClick={() => setWorkspaceView("files")}
          aria-label="Show project files"
        >
          <FileText className="size-3.5" />
          Files
        </button>
        <button
          className={cn(
            "flex h-7 items-center justify-center gap-1.5 rounded-md text-xs transition-colors",
            workspaceView === "threads" ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-accent/50"
          )}
          onClick={() => setWorkspaceView("threads")}
          aria-label="Show project threads"
        >
          <MessagesSquare className="size-3.5" />
          Threads
        </button>
      </div>

      {workspaceView === "files" ? (
        <>
      <div className="px-2 pt-2">
        <div className="flex items-center justify-between pb-1">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Files</span>
          <div className="flex items-center gap-0.5">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant={showNewFile ? "secondary" : "ghost"} size="icon" className="size-7" onClick={() => setShowNewFile((value) => !value)} disabled={!currentProjectId} aria-label="Create project file">
                  <FilePlus2 className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Create a new project file</TooltipContent>
            </Tooltip>
          <input
            ref={uploadInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              if (!e.target.files?.length) return;
              void onFileUpload(e.target.files);
              e.target.value = "";
            }}
          />
            <Tooltip>
              <TooltipTrigger asChild>
                <Button size="icon" variant="ghost" className="size-7" onClick={() => uploadInputRef.current?.click()} disabled={!currentProjectId} aria-label="Upload project files">
                  <Upload className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Upload files from your computer</TooltipContent>
            </Tooltip>
          <input
            ref={(element) => {
              uploadFolderInputRef.current = element;
              element?.setAttribute("webkitdirectory", "");
              element?.setAttribute("directory", "");
            }}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              if (!e.target.files?.length) return;
              void onFileUpload(e.target.files);
              e.target.value = "";
            }}
          />
            <Tooltip>
              <TooltipTrigger asChild>
                <Button size="icon" variant="ghost" className="size-7" onClick={() => uploadFolderInputRef.current?.click()} disabled={!currentProjectId} aria-label="Upload folder">
                  <FolderUp className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Upload a folder from your computer</TooltipContent>
            </Tooltip>
          </div>
        </div>
        {showNewFile && (
          <div className="mb-2 flex gap-1">
            <Input
              autoFocus
              placeholder="File path, e.g. sections/intro.tex"
              value={newFileName}
              onChange={(e) => setNewFileName(e.target.value)}
              className="h-7 bg-background text-xs"
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleCreateFile();
                if (e.key === "Escape") setShowNewFile(false);
              }}
            />
            <Button size="sm" className="h-7 px-2 text-xs" onClick={() => void handleCreateFile()} disabled={creatingFile || !newFileName.trim()}>Create</Button>
          </div>
        )}
        <Input
          placeholder="Search files..."
          value={fileQuery}
          onChange={(e) => setFileQuery(e.target.value)}
          className="h-7 bg-background text-xs mt-2"
        />
      </div>

      <ScrollArea className="flex-1 mt-2">
        <div className="py-1 px-1">
          {visibleTree.map((node) => (
            <TreeItem
              key={node.id}
              node={node}
              activeFile={activeFile}
              expandedFolders={expandedFolders}
              onFileSelect={onFileSelect}
              onToggleFolder={toggleFolder}
              onExpandFolderDeep={expandFolderDeep}
              onFileDelete={onFileDelete}
              pendingDelete={pendingDelete}
              onDeleteIntent={setPendingDelete}
              level={0}
            />
          ))}
        </div>
      </ScrollArea>
        </>
      ) : (
        <>
          <div className="flex items-center justify-between px-2 py-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Project threads</span>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-7"
                  onClick={() => void onNewChat()}
                  disabled={!currentProjectId}
                  aria-label="New thread"
                >
                  <MessageSquarePlus className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>New project thread</TooltipContent>
            </Tooltip>
          </div>
          <ScrollArea className="min-h-0 flex-1">
            <div className="space-y-1 px-1 pb-2">
              {chats.length === 0 && (
                <p className="px-2 py-4 text-xs leading-relaxed text-muted-foreground">No threads in this project yet.</p>
              )}
              {chats.map((chat) => (
                <button
                  key={chat.id}
                  className={cn(
                    "w-full rounded-md px-2 py-2 text-left transition-colors hover:bg-accent/50",
                    chat.id === activeChatId && "bg-accent text-accent-foreground"
                  )}
                  onClick={() => void onSelectChat(chat.id)}
                >
                  <div className="text-xs font-medium">{chat.title || "Untitled thread"}</div>
                  <div className="mt-0.5 truncate text-[10px] text-muted-foreground">
                    {new Date(chat.updatedAt).toLocaleString()}
                  </div>
                </button>
              ))}
            </div>
          </ScrollArea>
        </>
      )}

      <div className="border-t border-sidebar-border px-3 py-2">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Folder className="size-3.5" />
          <span className="truncate">{currentProjectId || "No project loaded"}</span>
        </div>
      </div>
    </div>
  );
}
