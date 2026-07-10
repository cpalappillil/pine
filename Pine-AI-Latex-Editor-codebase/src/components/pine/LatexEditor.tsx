"use client";

import * as React from "react";
import {
  X,
  Check,
  Lightbulb,
  Play,
  Download,
  Undo,
  Redo,
  Bold,
  Italic,
  Subscript,
  Superscript,
  List,
  ListOrdered,
  Table,
  ImageIcon,
  Link,
  Code,
  Eye,
  SplitSquareVertical,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

interface EditorTab {
  id: string;
  name: string;
}

interface LatexEditorProps {
  activeFile: string;
  openTabs: EditorTab[];
  onTabSelect: (fileName: string) => void;
  onTabClose: (fileName: string) => void;
  fileContent: string;
  comparisonContent: string;
  onChangeContent: (content: string) => void;
  canEdit: boolean;
  onSave: () => void;
  onCompile: () => void;
  onDownload: () => void;
  compileStatus: string;
  compileOk: boolean | null;
  previewUrl: string;
  reviewingSuggestion?: boolean;
  suggestionBusy?: boolean;
  onAcceptSuggestion?: () => void;
  onRejectSuggestion?: () => void;
  isDirty: boolean;
}

type LineDiff = {
  added: Set<number>;
  removedAt: Map<number, number>;
  addedCount: number;
  removedCount: number;
};

function compareLines(beforeText: string, afterText: string): LineDiff {
  if (beforeText === afterText) {
    return { added: new Set(), removedAt: new Map(), addedCount: 0, removedCount: 0 };
  }
  const before = beforeText.split("\n").slice(0, 1200);
  const after = afterText.split("\n").slice(0, 1200);
  const rows = Array.from({ length: before.length + 1 }, () => new Uint16Array(after.length + 1));
  for (let i = 1; i <= before.length; i += 1) {
    for (let j = 1; j <= after.length; j += 1) {
      rows[i][j] = before[i - 1] === after[j - 1]
        ? rows[i - 1][j - 1] + 1
        : Math.max(rows[i - 1][j], rows[i][j - 1]);
    }
  }

  const added = new Set<number>();
  const removedAt = new Map<number, number>();
  let addedCount = 0;
  let removedCount = 0;
  let i = before.length;
  let j = after.length;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && before[i - 1] === after[j - 1]) {
      i -= 1;
      j -= 1;
    } else if (j > 0 && (i === 0 || rows[i][j - 1] >= rows[i - 1][j])) {
      added.add(j - 1);
      addedCount += 1;
      j -= 1;
    } else {
      const anchor = Math.max(0, Math.min(j, after.length - 1));
      removedAt.set(anchor, (removedAt.get(anchor) || 0) + 1);
      removedCount += 1;
      i -= 1;
    }
  }
  return { added, removedAt, addedCount, removedCount };
}

interface ToolbarButtonProps {
  icon: React.ReactNode;
  label: string;
  onClick?: () => void;
}

function ToolbarButton({ icon, label, onClick }: ToolbarButtonProps) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="size-7"
          onClick={onClick}
        >
          {icon}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

export function LatexEditor({
  activeFile,
  openTabs,
  onTabSelect,
  onTabClose,
  fileContent,
  comparisonContent,
  onChangeContent,
  canEdit,
  onSave,
  onCompile,
  onDownload,
  compileStatus,
  compileOk,
  previewUrl,
  reviewingSuggestion = false,
  suggestionBusy = false,
  onAcceptSuggestion,
  onRejectSuggestion,
  isDirty,
}: LatexEditorProps) {
  const [viewMode, setViewMode] = React.useState<"edit" | "preview" | "split">("split");
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);
  const gutterRef = React.useRef<HTMLDivElement>(null);
  const diffLayerRef = React.useRef<HTMLDivElement>(null);
  const historyRef = React.useRef<string[]>([fileContent]);
  const historyIndexRef = React.useRef(0);
  const previousActiveFileRef = React.useRef(activeFile);

  React.useEffect(() => {
    if (previousActiveFileRef.current === activeFile) return;
    previousActiveFileRef.current = activeFile;
    historyRef.current = [fileContent];
    historyIndexRef.current = 0;
  }, [activeFile, fileContent]);

  React.useEffect(() => {
    const current = historyRef.current[historyIndexRef.current];
    if (fileContent !== current && fileContent !== "") {
      historyRef.current = [fileContent];
      historyIndexRef.current = 0;
    }
  }, [fileContent]);

  const commitContent = React.useCallback(
    (next: string, record = true) => {
      onChangeContent(next);
      if (!record) return;
      const current = historyRef.current[historyIndexRef.current];
      if (current === next) return;
      const truncated = historyRef.current.slice(0, historyIndexRef.current + 1);
      truncated.push(next);
      historyRef.current = truncated;
      historyIndexRef.current = truncated.length - 1;
    },
    [onChangeContent]
  );

  const undo = React.useCallback(() => {
    if (historyIndexRef.current <= 0) return;
    historyIndexRef.current -= 1;
    onChangeContent(historyRef.current[historyIndexRef.current] || "");
  }, [onChangeContent]);

  const redo = React.useCallback(() => {
    if (historyIndexRef.current >= historyRef.current.length - 1) return;
    historyIndexRef.current += 1;
    onChangeContent(historyRef.current[historyIndexRef.current] || "");
  }, [onChangeContent]);

  const applyTemplate = React.useCallback(
    (before: string, after = "") => {
      if (!canEdit) return;
      const ta = textareaRef.current;
      if (!ta) return;
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const selected = fileContent.slice(start, end);
      const inserted = `${before}${selected}${after}`;
      const next = fileContent.slice(0, start) + inserted + fileContent.slice(end);
      commitContent(next);
      requestAnimationFrame(() => {
        ta.focus();
        const cursor = start + inserted.length;
        ta.setSelectionRange(cursor, cursor);
      });
    },
    [canEdit, commitContent, fileContent]
  );

  const lineCount = React.useMemo(() => fileContent.split("\n").length, [fileContent]);
  const displayedLineCount = Math.min(lineCount, 1200);
  const lineNumbers = React.useMemo(
    () => Array.from({ length: displayedLineCount }, (_, i) => i + 1),
    [displayedLineCount]
  );
  const lineDiff = React.useMemo(
    () => compareLines(comparisonContent, fileContent),
    [comparisonContent, fileContent]
  );

  return (
    <div className="flex h-full flex-col bg-background">
      {/* Tab Bar */}
      <div className="flex items-center border-b border-border bg-muted/30">
        <div className="flex flex-1 overflow-x-auto">
          {openTabs.map((tab) => (
            <button
              key={tab.id}
              onClick={() => onTabSelect(tab.name)}
              className={cn(
                "group flex items-center gap-2 border-r border-border px-3 py-2 text-sm transition-colors",
                tab.name === activeFile ? "bg-background text-foreground" : "bg-muted/40 text-muted-foreground"
              )}
            >
              <span>{tab.name}{tab.name === activeFile && isDirty ? " •" : ""}</span>
              {openTabs.length > 1 && (
                <span
                  className="rounded p-0.5 hover:bg-accent"
                  onClick={(e) => {
                    e.stopPropagation();
                    onTabClose(tab.name);
                  }}
                >
                  <X className="size-3" />
                </span>
              )}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1 px-2">
          <ToolbarButton
            icon={<Eye className="size-3.5" />}
            label="Preview"
            onClick={() => setViewMode("preview")}
          />
          <ToolbarButton
            icon={<SplitSquareVertical className="size-3.5" />}
            label="Split View"
            onClick={() => setViewMode("split")}
          />
        </div>
      </div>

      {reviewingSuggestion && (
        <div
          data-testid="suggestion-review"
          className="flex min-h-12 items-center gap-3 border-b border-amber-300/70 bg-amber-50 px-3 py-2 text-amber-950"
        >
          <Lightbulb className="size-4 shrink-0 text-amber-600" />
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold">Suggestion draft</div>
            <div className="truncate text-[11px] text-amber-800/80">
              Edit the highlighted LaTeX directly, then accept or reject the proposal.
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              variant="ghost"
              size="sm"
              className="h-7 gap-1 px-2 text-xs text-amber-900 hover:bg-amber-100"
              onClick={onRejectSuggestion}
              disabled={suggestionBusy}
              aria-label="Reject suggestion"
            >
              <X className="size-3.5" />
              Reject
            </Button>
            <Button
              size="sm"
              className="h-7 gap-1 px-2 text-xs"
              onClick={onAcceptSuggestion}
              disabled={suggestionBusy || (lineDiff.addedCount === 0 && lineDiff.removedCount === 0)}
              aria-label="Accept suggestion"
            >
              <Check className="size-3.5" />
              {suggestionBusy ? "Compiling…" : "Accept"}
            </Button>
          </div>
        </div>
      )}

      {/* Toolbar */}
      <div className="flex items-center gap-1 border-b border-border px-2 py-1 bg-muted/20">
        <div className="flex items-center gap-0.5">
          <ToolbarButton icon={<Undo className="size-3.5" />} label="Undo" onClick={undo} />
          <ToolbarButton icon={<Redo className="size-3.5" />} label="Redo" onClick={redo} />
        </div>
        <div className="mx-1 h-4 w-px bg-border" />
        <div className="flex items-center gap-0.5">
          <ToolbarButton icon={<Bold className="size-3.5" />} label="Bold (\\textbf)" onClick={() => applyTemplate("\\textbf{", "}")} />
          <ToolbarButton icon={<Italic className="size-3.5" />} label="Italic (\\textit)" onClick={() => applyTemplate("\\textit{", "}")} />
          <ToolbarButton icon={<Subscript className="size-3.5" />} label="Subscript" onClick={() => applyTemplate("_{", "}")} />
          <ToolbarButton icon={<Superscript className="size-3.5" />} label="Superscript" onClick={() => applyTemplate("^{", "}")} />
        </div>
        <div className="mx-1 h-4 w-px bg-border" />
        <div className="flex items-center gap-0.5">
          <ToolbarButton icon={<List className="size-3.5" />} label="Itemize" onClick={() => applyTemplate("\\begin{itemize}\n\\item ", "\n\\end{itemize}\n")} />
          <ToolbarButton icon={<ListOrdered className="size-3.5" />} label="Enumerate" onClick={() => applyTemplate("\\begin{enumerate}\n\\item ", "\n\\end{enumerate}\n")} />
        </div>
        <div className="mx-1 h-4 w-px bg-border" />
        <div className="flex items-center gap-0.5">
          <ToolbarButton icon={<Table className="size-3.5" />} label="Insert Table" onClick={() => applyTemplate("\\begin{table}[h]\n\\centering\n\\begin{tabular}{|c|c|}\n\\hline\nA & B \\\\\n\\hline\n\\end{tabular}\n\\caption{Caption}\n\\end{table}\n")} />
          <ToolbarButton icon={<ImageIcon className="size-3.5" />} label="Insert Figure" onClick={() => applyTemplate("\\begin{figure}[h]\n\\centering\n\\includegraphics[width=0.8\\linewidth]{image.png}\n\\caption{Caption}\n\\end{figure}\n")} />
          <ToolbarButton icon={<Link className="size-3.5" />} label="Insert Link" onClick={() => applyTemplate("\\href{https://example.com}{Link}")} />
          <ToolbarButton icon={<Code className="size-3.5" />} label="Code Block" onClick={() => applyTemplate("\\begin{verbatim}\n", "\n\\end{verbatim}\n")} />
        </div>
        <div className="flex-1" />
        <div className="flex items-center gap-1">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="default" size="sm" className="h-7 gap-1.5 text-xs" onClick={onCompile} disabled={reviewingSuggestion}>
                <Play className="size-3" />
                Compile
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">Compile PDF (Ctrl+Enter)</TooltipContent>
          </Tooltip>
          <ToolbarButton icon={<Download className="size-3.5" />} label="Download PDF" onClick={onDownload} />
          <Button variant="outline" size="sm" className="h-7 text-xs" onClick={onSave} disabled={!canEdit || reviewingSuggestion}>
            Save
          </Button>
        </div>
      </div>

      {/* Editor Area */}
      <div className="flex flex-1 overflow-hidden">
        {(viewMode === "edit" || viewMode === "split") && (
          <div className={cn("flex flex-1 overflow-hidden", viewMode === "split" && "border-r border-border")}>
            {/* Line Numbers */}
            <div ref={gutterRef} className="flex w-[68px] shrink-0 flex-col overflow-hidden bg-muted/35 py-2 text-right font-mono text-xs text-muted-foreground select-none">
              {lineNumbers.map((num) => (
                <div key={num} className="flex h-6 shrink-0 items-center leading-6">
                  <span className="w-7 text-center text-[10px] font-semibold">
                    {lineDiff.added.has(num - 1) && <span className="text-emerald-600">+</span>}
                    {lineDiff.removedAt.has(num - 1) && (
                      <span className="text-red-600">−{lineDiff.removedAt.get(num - 1)}</span>
                    )}
                  </span>
                  <span className="w-9 pr-2">{num}</span>
                </div>
              ))}
              {lineCount > displayedLineCount && (
                <div className="pt-1 text-[10px] text-muted-foreground/80">...</div>
              )}
            </div>
            {/* Text Editor */}
            <div className="relative flex-1 overflow-hidden">
              <div ref={diffLayerRef} className="pointer-events-none absolute inset-x-0 top-0 z-0 overflow-hidden pt-2" aria-hidden="true">
                {lineNumbers.map((num) => (
                  <div
                    key={num}
                    className={cn(
                      "h-6 border-l-2 border-transparent",
                      lineDiff.added.has(num - 1) && "border-emerald-500 bg-emerald-500/10",
                      lineDiff.removedAt.has(num - 1) && !lineDiff.added.has(num - 1) && "border-red-500 bg-red-500/8"
                    )}
                  />
                ))}
              </div>
              <textarea
                ref={textareaRef}
                value={fileContent}
                onChange={(e) => commitContent(e.target.value)}
                readOnly={!canEdit}
                onScroll={(event) => {
                  const scrollTop = event.currentTarget.scrollTop;
                  if (gutterRef.current) gutterRef.current.scrollTop = scrollTop;
                  if (diffLayerRef.current) diffLayerRef.current.style.transform = `translateY(${-scrollTop}px)`;
                }}
                className="relative z-10 h-full w-full resize-none bg-transparent p-2 font-mono text-sm leading-6 outline-none"
                spellCheck={false}
              />
            </div>
          </div>
        )}
        {(viewMode === "preview" || viewMode === "split") && (
          <div className={cn("flex flex-col overflow-hidden", viewMode === "split" ? "flex-1" : "flex-1")}>
            <div className="flex items-center justify-between border-b border-border px-3 py-2 bg-muted/20">
              <span className="text-xs font-medium text-muted-foreground">PDF Preview</span>
              <span
                className={cn(
                  "rounded-full border px-2 py-0.5 text-xs",
                  compileOk === true && "border-emerald-300 text-emerald-700",
                  compileOk === false && "border-red-300 text-red-700",
                  compileOk === null && "border-border text-muted-foreground"
                )}
              >
                {compileStatus}
              </span>
            </div>
            <iframe className="flex-1 bg-muted/10" src={previewUrl || undefined} title="PDF Preview" />
          </div>
        )}
      </div>

      {/* Status Bar */}
      <div className="flex items-center justify-between border-t border-border bg-muted/30 px-3 py-1 text-xs text-muted-foreground">
        <div className="flex items-center gap-4">
          <span>Ln 1, Col 1</span>
          <span>UTF-8</span>
          <span>{activeFile.endsWith(".tex") ? "LaTeX" : "Text"}</span>
        </div>
        <div className="flex items-center gap-4">
          {(lineDiff.addedCount > 0 || lineDiff.removedCount > 0) && activeFile === "main.tex" && (
            <span className="rounded bg-muted px-1.5 py-0.5" title="Changes since the last successful compile">
              <span className="text-emerald-600">+{lineDiff.addedCount}</span>{" "}
              <span className="text-red-600">−{lineDiff.removedCount}</span>
            </span>
          )}
          <span>{reviewingSuggestion ? "Suggestion draft" : isDirty ? `${activeFile} · Unsaved` : activeFile}</span>
          <span className={cn(compileOk === false ? "text-red-600" : "text-primary")}>{compileStatus}</span>
        </div>
      </div>
    </div>
  );
}
