# AI Research Assistant

![Python](https://img.shields.io/badge/Python-3.11+-3776AB?style=flat&logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-0.115+-009688?style=flat&logo=fastapi&logoColor=white)
![Next.js](https://img.shields.io/badge/Next.js-14+-000000?style=flat&logo=next.js&logoColor=white)
![LLM](https://img.shields.io/badge/LLM-Groq%20%2F%20OpenAI-F55036?style=flat)

A fast, streaming **AI Research Assistant** built with **FastAPI** and **Next.js**. It delivers structured, token-by-token research answers over Server-Sent Events (SSE) with anti-hallucination prompting and sliding-window memory.

---

## Features

- **3 Research Modes:** `Concise` (quick summary), `Deep Dive` (detailed breakdown), and `Comparative` (structured pros/cons & use cases).
- **Real-Time Streaming:** Instant token-by-token rendering via SSE with stream cancellation support.
- **Smart Memory:** Stateless sliding-window context (system prompt + last 10 messages).
- **Production Hardened:** Server-side API key protection, per-IP rate limiting, strict CORS, and Pydantic input validation.

---

## Architecture

```mermaid
flowchart LR
    UI["Next.js Frontend<br/>(Chat UI + SSE Consumer)"] -- "POST /api/chat/stream" --> API["FastAPI Backend<br/>(Rate Limit + Validation + Prompts)"]
    API -- "Stream Request" --> LLM["Groq / OpenAI API"]
    LLM -- "Token Deltas" --> API
    API -- "SSE Stream" --> UI
```

---

## Quick Start

### 1. Backend

```bash
cd backend
python -m venv .venv
source .venv/bin/activate  # Windows: .venv\Scripts\Activate.ps1
pip install -r requirements.txt
cp .env.example .env
```

Add your **Groq** (or OpenAI) credentials in `backend/.env`:

```env
OPENAI_API_KEY=gsk_your_api_key_here
OPENAI_BASE_URL=https://api.groq.com/openai/v1
OPENAI_MODEL=llama-3.3-70b-versatile
```

Run the server:

```bash
uvicorn app.main:app --reload --port 8000
```

### 2. Frontend

```bash
cd frontend
npm install
cp .env.local.example .env.local
npm run dev
```

Open **http://localhost:3000** in your browser.

---

## Project Structure

```text
ai-research-assistant/
├── backend/app/
│   ├── main.py          # FastAPI routes, CORS & rate limiting
│   ├── prompts.py       # Anti-hallucination system prompts & modes
│   ├── llm_service.py   # Async streaming & sliding-window memory
│   ├── schemas.py       # Pydantic request/response validation
│   └── config.py        # Environment settings
└── frontend/src/
    ├── app/page.tsx     # Main chat interface
    ├── components/      # ChatInput, ChatMessage, ModeSelector
    └── lib/api.ts       # SSE stream reader
```
