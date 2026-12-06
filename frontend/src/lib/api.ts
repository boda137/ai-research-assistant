/** Typed client for the FastAPI backend, including the Server-Sent Events consumer. */

export const API_URL = (process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000").replace(
  /\/+$/,
  "",
);

// Keep these in step with backend/app/schemas.py.
export const MAX_MESSAGE_CHARS = 4_000;
const MAX_ASSISTANT_CHARS = 32_000;
const MAX_HISTORY_SENT = 10;

// The server sends a keep-alive at least every 60 s, so longer silence means a dead link.
const IDLE_TIMEOUT_MS = 75_000;

export type ResearchMode = "concise" | "deep_dive" | "comparative";
export type FinishReason = "stop" | "length" | "content_filter";
export type MessageStatus =
  | "streaming"
  | "complete"
  | "stopped"
  | "truncated"
  | "filtered"
  | "failed";

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface UIMessage extends ChatTurn {
  id: string;
  mode: ResearchMode;
  status: MessageStatus;
}

export interface Health {
  status: "ok";
  version: string;
  llm_configured: boolean;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly retryable: boolean = true,
    readonly retryAfter?: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

function clip(text: string, limit: number): string {
  if (text.length <= limit) return text;
  // Do not leave half of a surrogate pair at the cut.
  return text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "");
}

/** Build the history to send: only exchanges that actually received a usable reply. */
export function buildHistory(messages: UIMessage[]): ChatTurn[] {
  const turns: ChatTurn[] = [];
  for (let i = 0; i < messages.length - 1; i += 1) {
    const question = messages[i];
    const answer = messages[i + 1];
    if (question.role !== "user" || answer.role !== "assistant") continue;
    if (!answer.content.trim() || answer.status === "failed" || answer.status === "streaming") {
      continue;
    }
    turns.push(
      { role: "user", content: clip(question.content, MAX_MESSAGE_CHARS) },
      { role: "assistant", content: clip(answer.content, MAX_ASSISTANT_CHARS) },
    );
  }
  // The server applies the authoritative sliding window; this only limits upload size.
  return turns.slice(-MAX_HISTORY_SENT);
}

export async function fetchHealth(signal?: AbortSignal): Promise<Health> {
  const response = await fetch(`${API_URL}/api/health`, { signal, cache: "no-store" });
  if (!response.ok) throw new ApiError("The backend health check failed.", "unhealthy");
  return (await response.json()) as Health;
}

async function toApiError(response: Response): Promise<ApiError> {
  const header = Number(response.headers.get("Retry-After"));
  const retryAfter = Number.isFinite(header) && header > 0 ? header : undefined;
  let code = "http_error";
  let message = `The server responded with status ${response.status}.`;
  try {
    const body = (await response.json()) as { error?: { code?: string; message?: string } };
    code = body.error?.code ?? code;
    message = body.error?.message ?? message;
  } catch {
    // The body was not JSON (for example a proxy error page); keep the generic message.
  }
  const retryable = response.status === 429 || response.status >= 500;
  return new ApiError(message, code, retryable && code !== "llm_not_configured", retryAfter);
}

interface ServerEvent {
  event: string;
  data: string;
}

function parseEvent(block: string): ServerEvent | null {
  let event = "message";
  const data: string[] = [];
  for (const line of block.split("\n")) {
    if (line.startsWith(":")) continue; // comment, used as a keep-alive
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
  }
  return data.length ? { event, data: data.join("\n") } : null;
}

function parsePayload<T>(data: string): T {
  try {
    return JSON.parse(data) as T;
  } catch {
    throw new ApiError("The server sent a malformed response.", "bad_stream");
  }
}

export interface StreamParams {
  message: string;
  mode: ResearchMode;
  history: ChatTurn[];
  signal: AbortSignal;
  onToken: (text: string) => void;
}

/**
 * POST a chat request and consume the SSE reply. (EventSource only supports GET.)
 * Resolves on `done`, rejects with ApiError on failure, or AbortError if `signal` fires.
 */
export async function streamChat({
  message,
  mode,
  history,
  signal,
  onToken,
}: StreamParams): Promise<FinishReason> {
  const controller = new AbortController();
  const forwardAbort = () => controller.abort();
  signal.addEventListener("abort", forwardAbort, { once: true });
  if (signal.aborted) controller.abort();

  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const resetIdleTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, IDLE_TIMEOUT_MS);
  };

  try {
    resetIdleTimer();
    const response = await fetch(`${API_URL}/api/chat/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify({ message, mode, history }),
      signal: controller.signal,
      cache: "no-store",
    });
    if (!response.ok) throw await toApiError(response);
    if (!response.body) throw new ApiError("The server sent an empty response.", "bad_stream");

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      resetIdleTimer();
      buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, "\n");

      const blocks = buffer.split("\n\n");
      buffer = blocks.pop() ?? ""; // the last piece may be incomplete

      for (const block of blocks) {
        const parsed = parseEvent(block);
        if (!parsed) continue;
        if (parsed.event === "token") {
          onToken(parsePayload<{ content: string }>(parsed.data).content);
        } else if (parsed.event === "done") {
          void reader.cancel().catch(() => undefined);
          return parsePayload<{ finish_reason: FinishReason }>(parsed.data).finish_reason;
        } else if (parsed.event === "error") {
          const failure = parsePayload<{ code: string; message: string; retryable: boolean }>(
            parsed.data,
          );
          throw new ApiError(failure.message, failure.code, failure.retryable);
        }
      }
    }
    throw new ApiError("The connection closed before the reply finished.", "stream_interrupted");
  } catch (error) {
    if (signal.aborted) throw new DOMException("Request cancelled", "AbortError");
    if (timedOut) throw new ApiError("The server stopped responding.", "timeout");
    if (error instanceof ApiError) throw error;
    throw new ApiError(
      "Could not reach the server. Check your connection and that the backend is running.",
      "network_error",
    );
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", forwardAbort);
    controller.abort(); // releases the connection on every exit path
  }
}
