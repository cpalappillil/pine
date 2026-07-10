"use client";

import * as React from "react";
import {
  Brain,
  CheckCircle2,
  Ellipsis,
  FileText,
  Globe2,
  Mic,
  MicOff,
  Paperclip,
  Send,
  Terminal,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

interface Message {
  role: "user" | "assistant";
  message: string;
  at?: string;
  kind?: "message" | "status" | "commentary" | "tool" | "result";
  title?: string;
  status?: string;
  activityKey?: string;
}

interface Attachment {
  id: string;
  originalName: string;
  selected?: boolean;
}

interface CodexModel {
  id: string;
  name: string;
}

interface AISidebarProps {
  messages: Message[];
  onSend: (message: string) => Promise<void>;
  busy: boolean;
  model: string;
  onModelChange: (model: string) => void;
  models: CodexModel[];
  codexAuthenticated: boolean | null;
  mode: "execute" | "suggest" | "plan";
  onModeChange: (mode: "execute" | "suggest" | "plan") => void;
  useWebSearch: boolean;
  onUseWebSearchChange: (enabled: boolean) => void;
  attachments: Attachment[];
  onAttachmentToggle: (attachmentId: string, selected: boolean) => void;
  onAttachmentUpload: (files: FileList) => Promise<void>;
  taskTitle: string;
  activeContext: string;
  runtimeIssues: Array<{ id: string; message: string; action: string }>;
}

type SpeechRecognitionInstance = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start: () => void;
  stop: () => void;
  onresult: ((event: { results: ArrayLike<{ 0: { transcript: string }; isFinal: boolean }> }) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
};

type SpeechRecognitionConstructor = new () => SpeechRecognitionInstance;

function ActivityMessage({ message }: { message: Message }) {
  const isTool = message.kind === "tool" || message.kind === "result";
  const Icon = message.status === "complete"
    ? CheckCircle2
    : message.kind === "status"
      ? Brain
      : message.kind === "result"
        ? CheckCircle2
        : Terminal;

  if (message.kind === "commentary") {
    return (
      <div className="border-l-2 border-primary/35 pl-3 text-[13px] leading-relaxed text-muted-foreground">
        {message.message}
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-border/80 bg-muted/35 text-xs">
      <div className="flex items-center gap-2 px-2.5 py-2 text-muted-foreground">
        <Icon className={cn("size-3.5 shrink-0", message.status === "running" && "text-primary")} />
        <span className="truncate font-medium text-foreground/80">{message.title || "Activity"}</span>
        {message.status && <span className="ml-auto text-[10px] uppercase tracking-wide">{message.status}</span>}
      </div>
      {message.message && isTool && (
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words border-t border-border/70 px-2.5 py-2 font-mono text-[11px] leading-relaxed text-foreground/75">
          {message.message}
        </pre>
      )}
    </div>
  );
}

export function AISidebar({
  messages,
  onSend,
  busy,
  model,
  onModelChange,
  models,
  codexAuthenticated,
  mode,
  onModeChange,
  useWebSearch,
  onUseWebSearchChange,
  attachments,
  onAttachmentToggle,
  onAttachmentUpload,
  taskTitle,
  activeContext,
  runtimeIssues,
}: AISidebarProps) {
  const [input, setInput] = React.useState("");
  const [listening, setListening] = React.useState(false);
  const [dictationError, setDictationError] = React.useState("");
  const messagesEndRef = React.useRef<HTMLDivElement>(null);
  const uploadInputRef = React.useRef<HTMLInputElement>(null);
  const recognitionRef = React.useRef<SpeechRecognitionInstance | null>(null);
  const shouldStickToBottomRef = React.useRef(true);

  React.useEffect(() => {
    if (shouldStickToBottomRef.current) messagesEndRef.current?.scrollIntoView({ behavior: "auto" });
  }, [messages]);

  React.useEffect(() => () => recognitionRef.current?.stop(), []);

  const handleSend = async () => {
    if (!input.trim() || busy) return;
    const toSend = input;
    setInput("");
    await onSend(toSend);
  };

  const toggleDictation = () => {
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }
    const speechWindow = window as typeof window & {
      SpeechRecognition?: SpeechRecognitionConstructor;
      webkitSpeechRecognition?: SpeechRecognitionConstructor;
    };
    const Recognition = speechWindow.SpeechRecognition || speechWindow.webkitSpeechRecognition;
    if (!Recognition) {
      setDictationError("Dictation is not supported by this browser.");
      return;
    }
    const recognition = new Recognition();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = navigator.language || "en-US";
    let committed = "";
    const startingText = input.trimEnd();
    recognition.onresult = (event) => {
      let interim = "";
      let finalText = "";
      for (let i = 0; i < event.results.length; i += 1) {
        const transcript = event.results[i][0]?.transcript || "";
        if (event.results[i].isFinal) finalText += transcript;
        else interim += transcript;
      }
      if (finalText) committed = `${committed} ${finalText}`.trim();
      setInput([startingText, committed, interim].filter(Boolean).join(" "));
    };
    recognition.onend = () => setListening(false);
    recognition.onerror = () => {
      setListening(false);
      setDictationError("Microphone access was unavailable.");
    };
    recognitionRef.current = recognition;
    setDictationError("");
    setListening(true);
    recognition.start();
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground">
      <div className="flex min-h-12 items-center border-b border-sidebar-border/80 px-3 py-1.5">
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold">{taskTitle || "New task"}</div>
          <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-muted-foreground">
            <span className={cn("size-1.5 rounded-full", codexAuthenticated === false ? "bg-amber-500" : busy ? "bg-primary" : "bg-emerald-500")} />
            <span>{codexAuthenticated === false ? "Codex sign-in required" : busy ? "Working" : "Codex ready"}</span>
          </div>
        </div>
      </div>

      {runtimeIssues.length > 0 && (
        <div className="border-b border-amber-300/70 bg-amber-50 px-3 py-2 text-[11px] leading-relaxed text-amber-950">
          {runtimeIssues.map((issue) => (
            <div key={issue.id}>
              <span className="font-medium">{issue.message}</span>{" "}
              <span className="text-amber-800">{issue.action}</span>
            </div>
          ))}
        </div>
      )}

      <div
        className="min-h-0 flex-1 overflow-y-auto"
        onScroll={(event) => {
          const element = event.currentTarget;
          shouldStickToBottomRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
        }}
      >
        <div className="flex flex-col gap-3 p-3">
            {messages.length === 0 && (
              <div className="mx-auto max-w-56 py-16 text-center text-sm leading-relaxed text-muted-foreground">
                Ask Pine to write, revise, explain, or compile your document.
              </div>
            )}
            {messages.map((message, index) => {
              if (message.kind && message.kind !== "message") {
                return <ActivityMessage key={`${index}-${message.at || ""}`} message={message} />;
              }
              return (
                <div
                  key={`${index}-${message.at || ""}`}
                  className={cn(
                    "max-w-[92%] whitespace-pre-wrap text-sm leading-relaxed",
                    message.role === "user"
                      ? "ml-auto rounded-2xl rounded-br-md bg-primary px-3 py-2 text-primary-foreground"
                      : "pr-2 text-foreground"
                  )}
                >
                  {message.message}
                </div>
              );
            })}
            <div ref={messagesEndRef} />
        </div>
      </div>

      <div className="border-t border-sidebar-border/80 p-2.5">
        <div className="rounded-xl border border-input bg-background/95 p-2 shadow-sm focus-within:ring-2 focus-within:ring-ring/20">
          <div className="flex min-w-0 items-center gap-1.5 px-1 pb-1.5 text-[10px] text-muted-foreground">
            <FileText className="size-3 shrink-0" />
            <span className="truncate">Context: {activeContext || "No file selected"}</span>
          </div>
          <textarea
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void handleSend();
              }
            }}
            placeholder={codexAuthenticated === false ? "Sign in to Codex to continue" : "Ask Pine…"}
            className="min-h-[72px] w-full resize-none border-0 bg-transparent px-1 py-1 text-sm outline-none"
            rows={3}
            disabled={busy || codexAuthenticated === false}
          />

          {dictationError && <div className="px-1 pb-1 text-[11px] text-destructive">{dictationError}</div>}

          <div className="flex items-center justify-between gap-2 border-t border-border/70 pt-2">
            <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto">
              <select
                value={mode}
                onChange={(event) => onModeChange(event.target.value as "execute" | "suggest" | "plan")}
                className={cn(
                  "h-7 shrink-0 rounded-md border-0 bg-muted/70 px-2 text-[11px] outline-none",
                  mode === "suggest" && "bg-amber-100 text-amber-900"
                )}
                aria-label="Assistant mode"
              >
                <option value="execute">Agent</option>
                <option value="suggest">Suggest</option>
                <option value="plan">Plan</option>
              </select>

              <select
                value={model}
                onChange={(event) => onModelChange(event.target.value)}
                className="h-7 max-w-36 shrink-0 rounded-md border-0 bg-muted/70 px-2 text-[11px] outline-none"
                aria-label="Codex model"
              >
                <option value="">Auto model</option>
                {models.map((availableModel) => (
                  <option key={availableModel.id} value={availableModel.id}>{availableModel.name}</option>
                ))}
              </select>

              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant={useWebSearch ? "secondary" : "ghost"}
                    size="icon"
                    className="size-7 shrink-0"
                    onClick={() => onUseWebSearchChange(!useWebSearch)}
                    aria-label="Toggle web search"
                  >
                    <Globe2 className="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Web search {useWebSearch ? "on" : "off"}</TooltipContent>
              </Tooltip>

              <input
                ref={uploadInputRef}
                type="file"
                multiple
                accept=".pdf,.md,image/*"
                className="hidden"
                onChange={(event) => {
                  if (event.target.files?.length) {
                    void onAttachmentUpload(event.target.files);
                    event.target.value = "";
                  }
                }}
              />
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button type="button" variant="ghost" size="icon" className="size-7 shrink-0" onClick={() => uploadInputRef.current?.click()} aria-label="Attach files">
                    <Paperclip className="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Attach reference files</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant={listening ? "secondary" : "ghost"}
                    size="icon"
                    className={cn("size-7 shrink-0", listening && "text-primary")}
                    onClick={toggleDictation}
                    aria-label={listening ? "Stop dictation" : "Start dictation"}
                  >
                    {listening ? <MicOff className="size-3.5" /> : <Mic className="size-3.5" />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{listening ? "Stop dictation" : "Dictate message"}</TooltipContent>
              </Tooltip>
            </div>

            <Button size="icon" className="size-8 shrink-0 rounded-lg" onClick={() => void handleSend()} disabled={!input.trim() || busy} aria-label="Send message">
              {busy ? <Ellipsis className="size-4" /> : <Send className="size-3.5" />}
            </Button>
          </div>

          {attachments.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1 border-t border-border/70 pt-2">
              {attachments.map((file) => (
                <label key={file.id} className="inline-flex items-center gap-1 rounded-md bg-accent/45 px-2 py-1 text-[11px]">
                  <input type="checkbox" checked={Boolean(file.selected)} onChange={(event) => onAttachmentToggle(file.id, event.target.checked)} />
                  <FileText className="size-3" />
                  <span className="max-w-28 truncate">{file.originalName}</span>
                </label>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
