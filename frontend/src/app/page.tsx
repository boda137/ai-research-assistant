"use client";

import { RotateCcw, Sparkles, Trash2, TriangleAlert, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import ChatInput from "@/components/ChatInput";
import ChatMessage from "@/components/ChatMessage";
import ModeSelector, { MODES } from "@/components/ModeSelector";
import {
  ApiError,
  buildHistory,
  fetchHealth,
  streamChat,
  type FinishReason,
  type MessageStatus,
  type ResearchMode,
  type UIMessage,
} from "@/lib/api";

const FLUSH_INTERVAL_MS = 50;

const FINISH_STATUS: Record<FinishReason, MessageStatus> = {
  stop: "complete",
  length: "truncated",
  content_filter: "filtered",
};

interface ChatError {
  message: string;
  retryAt?: number;
  retry?: { questionId: string; text: string; mode: ResearchMode };
}

let idCounter = 0;
// crypto.randomUUID is unavailable on insecure origins, and these ids are only React keys.
const nextId = () => `m${Date.now().toString(36)}-${(idCounter += 1)}`;

function ErrorAlert({
  error,
  onRetry,
  onDismiss,
}: {
  error: ChatError;
  onRetry?: () => void;
  onDismiss: () => void;
}) {
  const secondsLeft = () => Math.max(0, Math.ceil(((error.retryAt ?? 0) - Date.now()) / 1000));
  const [wait, setWait] = useState(secondsLeft);

  useEffect(() => {
    if (!error.retryAt) return;
    const interval = setInterval(() => setWait(secondsLeft()), 500);
    return () => clearInterval(interval);
    // The component is keyed by error, so retryAt is stable for its lifetime.
  }, [error.retryAt]);

  return (
    <div
      role="alert"
      className="mb-3 flex items-start gap-3 rounded-xl border border-red-500/50 bg-red-950/60 px-4 py-3 text-sm text-red-100"
    >
      <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-red-300" />
      <p className="flex-1">
        {error.retryAt ? "Too many requests. " : error.message}
        {error.retryAt && (wait > 0 ? `You can retry in ${wait}s.` : "You can retry now.")}
      </p>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          disabled={wait > 0}
          className="flex items-center gap-1 font-semibold hover:text-white disabled:opacity-50"
        >
          <RotateCcw aria-hidden className="size-3.5" />
          Retry
        </button>
      )}
      <button type="button" onClick={onDismiss} aria-label="Dismiss error" className="hover:text-white">
        <X aria-hidden className="size-4" />
      </button>
    </div>
  );
}

export default function HomePage() {
  const [messages, setMessages] = useState<UIMessage[]>([]);
  const [mode, setMode] = useState<ResearchMode>("concise");
  const [input, setInput] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState<ChatError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const activeRequest = useRef<AbortController | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const followOutput = useRef(true);

  useEffect(() => {
    const controller = new AbortController();
    fetchHealth(controller.signal)
      .then((health) => {
        setNotice(
          health.llm_configured
            ? null
            : "The backend is running but has no OPENAI_API_KEY. Add it to backend/.env and restart.",
        );
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setNotice("Cannot reach the backend. Start it, then reload this page.");
        }
      });
    return () => {
      controller.abort();
      activeRequest.current?.abort();
    };
  }, []);

  useEffect(() => {
    const element = scroller.current;
    if (element && followOutput.current) element.scrollTop = element.scrollHeight;
  }, [messages, error]);

  const handleScroll = () => {
    const element = scroller.current;
    if (!element) return;
    // Stop auto-scrolling once the reader scrolls up.
    followOutput.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
  };

  const send = async (text: string, requestMode: ResearchMode, base: UIMessage[]) => {
    if (activeRequest.current) return; // one reply at a time
    const controller = new AbortController();
    activeRequest.current = controller;
    followOutput.current = true;

    const question: UIMessage = {
      id: nextId(),
      role: "user",
      content: text,
      mode: requestMode,
      status: "complete",
    };
    const answer: UIMessage = {
      id: nextId(),
      role: "assistant",
      content: "",
      mode: requestMode,
      status: "streaming",
    };
    setMessages([...base, question, answer]);
    setError(null);
    setIsStreaming(true);

    // Batch tokens so Markdown is not re-parsed for every single one.
    let content = "";
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    const update = (status: MessageStatus) => {
      clearTimeout(flushTimer);
      flushTimer = undefined;
      setMessages((current) =>
        current.map((item) => (item.id === answer.id ? { ...item, content, status } : item)),
      );
    };
    const finalize = (status: MessageStatus) => {
      if (content) update(status);
      else {
        clearTimeout(flushTimer);
        setMessages((current) => current.filter((item) => item.id !== answer.id));
      }
    };

    try {
      const reason = await streamChat({
        message: text,
        mode: requestMode,
        history: buildHistory(base),
        signal: controller.signal,
        onToken: (token) => {
          content += token;
          flushTimer ??= setTimeout(() => update("streaming"), FLUSH_INTERVAL_MS);
        },
      });
      finalize(FINISH_STATUS[reason] ?? "complete");
    } catch (caught) {
      if (controller.signal.aborted) {
        finalize("stopped");
      } else {
        finalize("failed");
        const failure =
          caught instanceof ApiError
            ? caught
            : new ApiError("Something unexpected went wrong.", "unknown");
        setError({
          message: failure.message,
          retryAt: failure.retryAfter ? Date.now() + failure.retryAfter * 1000 : undefined,
          retry: failure.retryable
            ? { questionId: question.id, text, mode: requestMode }
            : undefined,
        });
      }
    } finally {
      // "Clear chat" may already have replaced this request with a newer one.
      if (activeRequest.current === controller) {
        activeRequest.current = null;
        setIsStreaming(false);
      }
    }
  };

  const handleSubmit = () => {
    const text = input.trim();
    if (!text || activeRequest.current) return;
    setInput("");
    void send(text, mode, messages);
  };

  const handleRetry = () => {
    const retry = error?.retry;
    if (!retry) return;
    const index = messages.findIndex((item) => item.id === retry.questionId);
    void send(retry.text, retry.mode, index === -1 ? messages : messages.slice(0, index));
  };

  const handleClear = () => {
    activeRequest.current?.abort();
    activeRequest.current = null;
    setIsStreaming(false);
    setMessages([]);
    setError(null);
    setInput("");
  };

  const activeMode = MODES.find((option) => option.id === mode) ?? MODES[0];

  return (
    <div className="flex h-dvh flex-col">
      <header className="border-b border-edge">
        <div className="mx-auto flex w-full max-w-3xl items-center gap-2 px-4 py-3 sm:gap-3">
          <Sparkles aria-hidden className="size-5 shrink-0 text-accent" />
          <h1 className="truncate text-base font-semibold text-white sm:text-lg">AI Research Assistant</h1>
          <button
            type="button"
            onClick={handleClear}
            disabled={messages.length === 0 && !error}
            className="ml-auto flex shrink-0 items-center gap-1.5 rounded-lg border border-edge px-3 py-1.5 text-sm text-slate-300 hover:border-slate-500 hover:text-white focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Trash2 aria-hidden className="size-4" />
            Clear Chat
          </button>
        </div>
      </header>

      <main ref={scroller} onScroll={handleScroll} className="flex-1 overflow-y-auto">
        <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col gap-4 px-4 py-6">
          {notice && (
            <div
              role="status"
              className="rounded-xl border border-amber-500/50 bg-amber-950/50 px-4 py-3 text-sm text-amber-100"
            >
              {notice}
            </div>
          )}
          {messages.length === 0 ? (
            <section className="m-auto max-w-md text-center">
              <h2 className="text-2xl font-semibold text-white">What are you researching?</h2>
              <p className="mt-2 text-slate-400">
                {activeMode.label} mode: {activeMode.hint.toLowerCase()}.
              </p>
              <button
                type="button"
                onClick={() => void send(activeMode.example, mode, [])}
                className="mt-6 rounded-xl border border-edge bg-card px-4 py-3 text-left text-sm text-slate-200 hover:border-accent focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
              >
                {activeMode.example}
              </button>
            </section>
          ) : (
            messages.map((message) => <ChatMessage key={message.id} message={message} />)
          )}
        </div>
      </main>

      <footer className="border-t border-edge">
        <div className="mx-auto w-full max-w-3xl px-4 pt-3 pb-4">
          {error && (
            <ErrorAlert
              key={`${error.message}-${error.retry?.questionId}`}
              error={error}
              onRetry={error.retry ? handleRetry : undefined}
              onDismiss={() => setError(null)}
            />
          )}
          <div className="mb-3">
            <ModeSelector value={mode} onChange={setMode} disabled={isStreaming} />
          </div>
          <ChatInput
            value={input}
            onChange={setInput}
            onSubmit={handleSubmit}
            onStop={() => activeRequest.current?.abort()}
            isStreaming={isStreaming}
          />
        </div>
      </footer>
    </div>
  );
}
