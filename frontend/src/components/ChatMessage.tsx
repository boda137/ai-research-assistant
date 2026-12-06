"use client";

import { Check, Copy, X } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import { MODES } from "@/components/ModeSelector";
import type { MessageStatus, UIMessage } from "@/lib/api";

const REMARK_PLUGINS = [remarkGfm];

const MARKDOWN_COMPONENTS: Components = {
  a: ({ node: _node, children, ...props }) => (
    <a {...props} target="_blank" rel="noopener noreferrer nofollow">
      {children}
    </a>
  ),
  // Remote images could leak conversation data through their URL, so never load them.
  img: ({ alt }) => <span className="text-slate-400">[image omitted{alt ? `: ${alt}` : ""}]</span>,
  table: ({ node: _node, children, ...props }) => (
    <div className="overflow-x-auto rounded-lg border border-edge">
      <table {...props} className="my-0! w-full">
        {children}
      </table>
    </div>
  ),
};

const STATUS_NOTES: Partial<Record<MessageStatus, string>> = {
  stopped: "Stopped by you.",
  truncated: "Cut off at the length limit. Ask “continue” for the rest.",
  filtered: "Ended early by the AI provider's content filter.",
  failed: "Incomplete reply. It will not be used as context.",
};

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // The Clipboard API is unavailable on plain-HTTP, non-localhost origins.
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const copied = document.execCommand("copy");
    area.remove();
    return copied;
  }
}

function CopyButton({ text }: { text: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  const handleCopy = async () => {
    setState((await copyText(text)) ? "copied" : "failed");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 2000);
  };

  const Icon = state === "copied" ? Check : state === "failed" ? X : Copy;
  const label = state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : "Copy response";

  return (
    <button
      type="button"
      onClick={handleCopy}
      className="ml-auto flex items-center gap-1.5 rounded-md border border-edge px-2.5 py-1 text-xs font-medium text-slate-300 transition-colors hover:border-slate-500 hover:text-white focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
    >
      <Icon aria-hidden className="size-3.5" />
      <span aria-live="polite">{label}</span>
    </button>
  );
}

function ChatMessage({ message }: { message: UIMessage }) {
  if (message.role === "user") {
    return (
      <article aria-label="You" className="flex justify-end">
        <div
          dir="auto"
          className="max-w-[85%] rounded-2xl rounded-br-sm border border-accent/40 bg-accent/15 px-4 py-2.5 wrap-anywhere whitespace-pre-wrap text-slate-50"
        >
          {message.content}
        </div>
      </article>
    );
  }

  const streaming = message.status === "streaming";
  const mode = MODES.find((option) => option.id === message.mode);
  const note = STATUS_NOTES[message.status];

  return (
    <article
      aria-label="Assistant"
      aria-busy={streaming}
      className="rounded-2xl rounded-bl-sm border border-edge bg-card"
    >
      <header className="flex items-center gap-2 border-b border-edge px-4 py-2 text-xs font-semibold tracking-wide text-slate-400 uppercase">
        {mode && <mode.icon aria-hidden className="size-3.5 text-accent" />}
        {mode?.label}
      </header>

      <div className="px-4 py-3">
        {message.content ? (
          <div
            dir="auto"
            className={`prose prose-invert prose-slate max-w-none wrap-break-word prose-pre:border prose-pre:border-edge prose-pre:bg-canvas prose-th:px-3 prose-th:py-2 prose-td:px-3 prose-td:py-2 ${streaming ? "streaming" : ""}`}
          >
            <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={MARKDOWN_COMPONENTS}>
              {message.content}
            </ReactMarkdown>
          </div>
        ) : (
          <div role="status" className="flex items-center gap-2 text-sm text-slate-400">
            <span aria-hidden className="flex gap-1">
              {[0, 150, 300].map((delay) => (
                <span
                  key={delay}
                  className="size-1.5 animate-bounce rounded-full bg-accent"
                  style={{ animationDelay: `${delay}ms` }}
                />
              ))}
            </span>
            Researching…
          </div>
        )}
      </div>

      {!streaming && message.content && (
        <footer className="flex flex-wrap items-center gap-2 border-t border-edge px-4 py-2">
          {note && <span className="text-xs text-amber-300">{note}</span>}
          <CopyButton text={message.content} />
        </footer>
      )}
    </article>
  );
}

// Memoised so that only the message being streamed re-renders on each update.
export default memo(ChatMessage);
