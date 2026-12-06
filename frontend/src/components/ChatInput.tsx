"use client";

import { SendHorizontal, Square } from "lucide-react";
import { useEffect, useRef, type FormEvent, type KeyboardEvent } from "react";

import { MAX_MESSAGE_CHARS } from "@/lib/api";

interface ChatInputProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onStop: () => void;
  isStreaming: boolean;
}

export default function ChatInput({
  value,
  onChange,
  onSubmit,
  onStop,
  isStreaming,
}: ChatInputProps) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const canSend = value.trim().length > 0 && !isStreaming;

  // Grow with the content, up to the CSS max height.
  useEffect(() => {
    const element = textarea.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight + 2}px`;
  }, [value]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (canSend) onSubmit();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // isComposing: Enter confirms an IME candidate and must not send.
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (canSend) onSubmit();
  };

  return (
    <form onSubmit={handleSubmit}>
      <div className="flex items-end gap-2 rounded-2xl border border-edge bg-card p-2 focus-within:border-accent">
        <label htmlFor="chat-input" className="sr-only">
          Research question
        </label>
        <textarea
          id="chat-input"
          ref={textarea}
          rows={1}
          dir="auto"
          value={value}
          maxLength={MAX_MESSAGE_CHARS}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Ask a research question…"
          className="max-h-48 min-h-10 flex-1 resize-none bg-transparent px-2 py-2 text-slate-50 placeholder:text-slate-500 focus:outline-none"
        />
        {isStreaming ? (
          <button
            type="button"
            onClick={onStop}
            aria-label="Stop generating"
            className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-edge bg-canvas text-slate-100 hover:border-slate-500 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
          >
            <Square aria-hidden className="size-4 fill-current" />
          </button>
        ) : (
          <button
            type="submit"
            disabled={!canSend}
            aria-label="Send message"
            className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent text-slate-950 transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-sky-200 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-40"
          >
            <SendHorizontal aria-hidden className="size-5" />
          </button>
        )}
      </div>
      <div className="mt-1.5 flex justify-between gap-4 px-1 text-xs text-slate-500">
        <span>Enter to send, Shift+Enter for a new line. Verify important claims.</span>
        <span className={value.length >= MAX_MESSAGE_CHARS ? "text-amber-300" : undefined}>
          {value.length}/{MAX_MESSAGE_CHARS}
        </span>
      </div>
    </form>
  );
}
