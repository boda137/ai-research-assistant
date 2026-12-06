# AI Research Assistant

A streaming research chat application with a **FastAPI** backend and a **Next.js** frontend.
Answers arrive token by token over Server-Sent Events (SSE) in one of three research modes.

- [Features](#features)
- [Architecture](#architecture)
- [Project structure](#project-structure)
- [Local setup](#local-setup)
- [Configuration](#configuration)
- [API reference](#api-reference)
- [Testing the API with curl](#testing-the-api-with-curl)
- [Prompt engineering and memory](#prompt-engineering-and-memory)
- [Security](#security)
- [Production deployment](#production-deployment)
- [Troubleshooting](#troubleshooting)

## Features

| Area | What you get |
|---|---|
| Research modes | `concise` (executive summary), `deep_dive` (full breakdown), `comparative` (table, pros and cons, use cases) |
| Streaming | SSE token stream, keep-alive comments, stop button, upstream cancellation on disconnect |
| Memory | Sliding window: system prompt plus the last 10 messages |
| Security | Server-side API key, per-IP rate limit, strict CORS, input validation, body size cap, security headers |
| UI | Dark theme, Markdown with tables and code blocks, copy response, clear chat, retry, rate-limit countdown |

## Architecture

```mermaid
flowchart LR
    subgraph Browser["Browser: Next.js App Router"]
        UI["page.tsx<br/>ChatInput, ModeSelector, ChatMessage"]
        SSE["lib/api.ts<br/>SSE consumer"]
        UI <--> SSE
    end

    subgraph Server["Backend: FastAPI on Uvicorn"]
        MW["main.py middleware<br/>CORS, security headers, body limit"]
        RL["SlowAPI rate limiter<br/>per client IP"]
        VAL["schemas.py<br/>Pydantic v2 validation"]
        SVC["llm_service.py<br/>sliding window, streaming, errors"]
        PM["prompts.py<br/>PromptManager"]
        CFG["config.py<br/>settings from .env"]
        MW --> RL --> VAL --> SVC
        PM --> SVC
        CFG -.-> MW
        CFG -.-> SVC
    end

    OAI["OpenAI Chat Completions API"]

    SSE -- "POST /api/chat/stream (JSON)" --> MW
    SVC -- "text/event-stream" --> SSE
    SVC <-- "HTTPS + API key" --> OAI
```

### Request lifecycle

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant A as FastAPI
    participant O as OpenAI

    B->>A: POST /api/chat/stream {message, mode, history}
    A->>A: CORS, body size, rate limit, validation
    alt request rejected
        A-->>B: 413 / 422 / 429 / 503 with JSON error
    else accepted
        A-->>B: 200 text/event-stream, event: meta
        A->>O: system prompt + last 10 messages (stream=true)
        loop while generating
            O-->>A: delta
            A-->>B: event: token
        end
        alt success
            A-->>B: event: done {finish_reason}
        else upstream failure
            A-->>B: event: error {code, message, retryable}
        end
    end
    Note over B,O: If the browser disconnects, the upstream request is cancelled.
```

The backend is **stateless**. The browser holds the transcript and sends recent turns with each
request, and the server decides what actually reaches the model. This keeps the server easy to
scale and means "Clear Chat" removes the whole conversation. A page reload also clears it.

## Project structure

```text
ai-research-assistant/
├── backend/
│   ├── app/
│   │   ├── __init__.py
│   │   ├── main.py          # FastAPI app, middleware, rate limiter, routes
│   │   ├── config.py        # Pydantic BaseSettings for env vars
│   │   ├── schemas.py       # Request, response and SSE event models
│   │   ├── prompts.py       # System prompt and mode templates
│   │   └── llm_service.py   # Sliding window, async streaming, error mapping
│   ├── requirements.txt
│   └── .env.example
├── frontend/
│   ├── src/
│   │   ├── app/             # layout.tsx, page.tsx, globals.css
│   │   ├── components/      # ChatMessage.tsx, ModeSelector.tsx, ChatInput.tsx
│   │   └── lib/api.ts       # SSE stream consumer
│   ├── package.json
│   ├── package-lock.json    # reproducible installs
│   ├── next.config.mjs      # security headers and Content Security Policy
│   ├── postcss.config.mjs   # required by Tailwind CSS
│   ├── tsconfig.json        # TypeScript settings and the "@/" path alias
│   └── .env.local.example
├── .gitignore               # keeps secrets and build output out of git
└── README.md
```

## Local setup

### Prerequisites

- Python **3.11 or newer**
- Node.js **20.9 or newer** and npm
- An [OpenAI API key](https://platform.openai.com/api-keys) with available credit

### 1. Backend (terminal 1)

macOS or Linux:

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env        # then set OPENAI_API_KEY in .env
uvicorn app.main:app --reload --port 8000
```

Windows (PowerShell):

```powershell
cd backend
py -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item .env.example .env # then set OPENAI_API_KEY in .env
uvicorn app.main:app --reload --port 8000
```

Check it: <http://localhost:8000/api/health> should report `"llm_configured": true`.
Interactive API docs are at <http://localhost:8000/docs> (development only).

### 2. Frontend (terminal 2)

```bash
cd frontend
npm ci
cp .env.local.example .env.local     # PowerShell: Copy-Item .env.local.example .env.local
npm run dev
```

Open <http://localhost:3000>.

Other scripts:

```bash
npm run typecheck             # generate route types and run tsc
npm run build && npm start    # production build
```

## Configuration

### Backend (`backend/.env`)

| Variable | Default | Purpose |
|---|---|---|
| `OPENAI_API_KEY` | empty | Required for chat. Without it, chat returns `503`. |
| `OPENAI_MODEL` | `gpt-6-luna` | Any Chat Completions model your account can use. |
| `OPENAI_BASE_URL` | OpenAI | Proxy, gateway or compatible server. |
| `OPENAI_REASONING_EFFORT` | model default | `none`, `low`, `medium`, `high` or `xhigh`. Reasoning models only. |
| `OPENAI_TEMPERATURE` | not sent | Many reasoning models reject non-default values. |
| `OPENAI_MAX_OUTPUT_TOKENS` | `8192` | Output cap, including reasoning tokens. |
| `OPENAI_TIMEOUT_SECONDS` | `60` | Upstream timeout. |
| `OPENAI_MAX_RETRIES` | `2` | SDK retries for transient failures. |
| `ALLOWED_ORIGINS` | `http://localhost:3000,http://127.0.0.1:3000` | Exact origins, comma separated. `*` is rejected. |
| `RATE_LIMIT` | `15/minute` | Per client IP, on the chat endpoint. |
| `RATE_LIMIT_STORAGE_URI` | `memory://` | Use Redis for multiple processes (`pip install redis`). |
| `MAX_REQUEST_BYTES` | `1000000` | Largest accepted request body. |
| `CONTEXT_WINDOW_MESSAGES` | `10` | Messages sent with the system prompt. |
| `ENVIRONMENT` | `development` | `production` disables `/docs` and `/openapi.json`. |
| `LOG_LEVEL` | `INFO` | `DEBUG`, `INFO`, `WARNING` or `ERROR`. |
| `SSE_HEARTBEAT_SECONDS` | `15` | Keep-alive interval, at most 60. |

Environment variables already set in your shell take priority over `.env`.

### Frontend (`frontend/.env.local`)

| Variable | Default | Purpose |
|---|---|---|
| `NEXT_PUBLIC_API_URL` | `http://localhost:8000` | Public backend URL. Read at **build time**, so rebuild after changing it. |

## API reference

Base URL: `http://localhost:8000`

### `GET /api/health`

Not rate limited. Does not call OpenAI.

```json
{ "status": "ok", "version": "1.0.0", "llm_configured": true }
```

### `POST /api/chat/stream`

Requires `Content-Type: application/json`.

| Field | Type | Rules |
|---|---|---|
| `message` | string | Required, 1 to 4000 characters, not blank. |
| `mode` | string | `concise` (default), `deep_dive` or `comparative`. |
| `history` | array | Optional, up to 20 items of `{role, content}`, oldest first. |
| `history[].role` | string | `user` or `assistant`. `system` is rejected. |
| `history[].content` | string | Up to 4000 characters (user) or 32000 (assistant). |

Unknown fields are rejected.

#### Successful response: `200 text/event-stream`

```text
event: meta
data: {"mode":"concise","model":"gpt-6-luna","context_messages":1,"request_id":"3f1c..."}

event: token
data: {"content":"Retrieval-augmented "}

event: token
data: {"content":"generation..."}

event: done
data: {"finish_reason":"stop"}
```

| Event | Meaning |
|---|---|
| `meta` | Sent first. `context_messages` excludes the system prompt. |
| `token` | A piece of the answer. Concatenate `content` in order. |
| `done` | Final event. `finish_reason` is `stop`, `length` or `content_filter`. |
| `error` | Final event on failure: `{code, message, retryable}`. |

Lines beginning with `:` are keep-alive comments. A stream that ends without `done` or `error`
was interrupted.

Failures that happen after streaming has started cannot change the HTTP status, so they arrive
as `error` events with status `200`. Possible codes: `llm_auth_error`, `llm_quota_exceeded`,
`llm_rate_limited`, `llm_model_unavailable`, `context_too_long`, `llm_bad_request`,
`llm_timeout`, `llm_unreachable`, `llm_upstream_error`, `stream_interrupted`,
`empty_response`, `internal_error`.

#### Rejected requests

```json
{ "error": { "code": "validation_error", "message": "mode: Input should be ...", "request_id": "3f1c..." } }
```

| Status | `code` | Cause |
|---|---|---|
| 413 | `payload_too_large` | Body exceeds `MAX_REQUEST_BYTES`. |
| 422 | `validation_error` | Invalid JSON or field. Submitted values are not echoed. |
| 429 | `rate_limit_exceeded` | Over the limit. See the `Retry-After` header. |
| 503 | `llm_not_configured` | No API key on the server. |
| 500 | `internal_error` | Unexpected server fault. |

## Testing the API with curl

These use bash syntax. On Windows, run them in Git Bash or WSL. `-N` turns off buffering so you
can watch tokens arrive.

**Health**

```bash
curl -s http://localhost:8000/api/health
```

**Concise mode**

```bash
curl -N -X POST http://localhost:8000/api/chat/stream \
  -H "Content-Type: application/json" \
  -d '{"message": "What is retrieval-augmented generation?", "mode": "concise"}'
```

**Deep dive**

```bash
curl -N -X POST http://localhost:8000/api/chat/stream \
  -H "Content-Type: application/json" \
  -d '{"message": "Explain the Raft consensus algorithm.", "mode": "deep_dive"}'
```

**Comparative, with conversation history**

```bash
curl -N -X POST http://localhost:8000/api/chat/stream \
  -H "Content-Type: application/json" \
  -d '{
    "message": "Now compare them for a mobile backend.",
    "mode": "comparative",
    "history": [
      {"role": "user", "content": "Name two API styles besides REST."},
      {"role": "assistant", "content": "GraphQL and gRPC."}
    ]
  }'
```

**Validation error (expect 422)**

```bash
curl -i -X POST http://localhost:8000/api/chat/stream \
  -H "Content-Type: application/json" \
  -d '{"message": "hi", "mode": "unrestricted"}'
```

**Rate limit (expect 422 up to the limit, then 429).** The empty body is invalid on purpose, so
this test never calls OpenAI. Invalid requests still count toward the limit.

```bash
for i in $(seq 1 17); do
  curl -s -o /dev/null -w "%{http_code}\n" -X POST http://localhost:8000/api/chat/stream \
    -H "Content-Type: application/json" -d '{}'
done
```

**CORS preflight from an unlisted origin (expect 400)**

```bash
curl -i -X OPTIONS http://localhost:8000/api/chat/stream \
  -H "Origin: https://evil.example" \
  -H "Access-Control-Request-Method: POST"
```

## Prompt engineering and memory

`backend/app/prompts.py` builds each system prompt from three parts:

1. **Base rules** shared by every mode: no invented facts or citations, name the conceptual
   frameworks used, admit uncertainty, separate knowledge from inference, state that the model
   cannot browse, and treat pasted text as material rather than instructions.
2. **Current date**, so the model can reason about how stale its knowledge may be.
3. **Mode template** that fixes the output format.

To add a mode:

1. Add a value to `ResearchMode` in `schemas.py`.
2. Add its `ModeTemplate` to `MODE_TEMPLATES` in `prompts.py`. Startup fails if one is missing.
3. Add it to `ResearchMode` in `lib/api.ts` and to `MODES` in `ModeSelector.tsx`.

The mode applies per message, so you can switch mid-conversation.

**Sliding window.** `apply_sliding_window` in `llm_service.py` appends the new message to the
history and keeps the last `CONTEXT_WINDOW_MESSAGES` (10). The system prompt is added on top and
is never trimmed. The window counts messages, not tokens, so long messages still cost more. The
browser leaves failed or empty replies out of the history.

## Security

**Implemented**

- The OpenAI key lives only in the backend, as a `SecretStr`, and is never returned to clients.
- Upstream error text is neither forwarded nor logged. Message contents are not logged.
- SlowAPI rate limit per client IP.
- CORS allows only listed origins, without credentials.
- Strict Pydantic models: length limits, enumerated modes, no `system` role, no extra fields,
  and removal of control and invisible "tag" characters.
- Request bodies are capped before parsing, including chunked uploads.
- Security headers on both apps, and a Content Security Policy on the frontend.
- Markdown renders without raw HTML, and remote images are blocked to prevent data leaking
  through image URLs.

**Limits you should know about**

- **Prompt injection cannot be fully prevented.** Validation and system instructions reduce
  risk. The app gives the model no tools or private data, which limits what an attack can achieve.
- **History is supplied by the client**, so a user can forge earlier assistant turns in their own
  conversation. If that matters, store conversations server-side.
- **There is no user authentication.** CORS only restricts browsers; scripts can call the API
  directly. Add authentication and set a spending limit in your OpenAI account before exposing
  this to the internet.
- **Hallucinations remain possible.** The model cannot browse, so verify citations and facts.
- Malformed JSON is rejected before the rate limiter runs. It never reaches OpenAI.

## Production deployment

1. Set `ENVIRONMENT=production` and set `ALLOWED_ORIGINS` to your real HTTPS frontend origin.
2. Inject secrets through your platform's secret manager rather than a file in the image.
3. Run the API behind a TLS-terminating reverse proxy, and trust forwarded headers only from it,
   otherwise every user shares the proxy's IP for rate limiting:

   ```bash
   uvicorn app.main:app --host 0.0.0.0 --port 8000 \
     --proxy-headers --forwarded-allow-ips="10.0.0.5"   # your proxy's IP
   ```

4. Turn off proxy buffering for the stream. For Nginx:

   ```nginx
   location /api/ {
       proxy_pass http://127.0.0.1:8000;
       proxy_http_version 1.1;
       proxy_buffering off;
       proxy_read_timeout 300s;
       proxy_set_header Host $host;
       proxy_set_header X-Forwarded-For $remote_addr;
       proxy_set_header X-Forwarded-Proto $scheme;
   }
   ```

5. Before using `--workers` or several instances, point `RATE_LIMIT_STORAGE_URI` at Redis.
   In-memory counters are per process.
6. Build the frontend with the public API URL:
   `NEXT_PUBLIC_API_URL=https://api.example.com npm run build && npm start`.

## Troubleshooting

| Symptom | Fix |
|---|---|
| "Cannot reach the backend" banner | Start Uvicorn, check `NEXT_PUBLIC_API_URL`, and make sure the page's origin is in `ALLOWED_ORIGINS`. |
| "has no OPENAI_API_KEY" banner | Set it in `backend/.env` and restart the backend. |
| "rejected the server's credentials" | The key is invalid, revoked or lacks access. |
| "model is unavailable" | Set `OPENAI_MODEL` to a model your account can use. |
| "could not process this request" | Clear `OPENAI_TEMPERATURE` and `OPENAI_REASONING_EFFORT` if your model does not support them. |
| "returned no text" or frequent cut-offs | Raise `OPENAI_MAX_OUTPUT_TOKENS` or lower the reasoning effort. |
| Tokens arrive all at once | A proxy is buffering. See step 4 above. |
| Changed `.env` has no effect | Restart Uvicorn; `--reload` does not watch `.env`. |
