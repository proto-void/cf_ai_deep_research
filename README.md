# Deep Research Assistant

Ask anything in chat. For complex topics, say **“deep research: …”** and the agent starts a Cloudflare Workflow that breaks the question down, researches each part with **Llama 3.3**, and returns a synthesized report. Conversations persist in a Durable Object; notes and finished reports live in KV so you can pick up later.

**One-liner:** Chat with Llama 3.3 on Workers AI; trigger durable deep-research Workflows; keep conversation memory and saved notes on the edge.

## Product

Deep Research Assistant is a chat agent on Cloudflare that:

- Answers in normal conversation (streaming Llama 3.3 via Workers AI)
- Runs a durable multi-step research workflow for harder topics: **split → research each → synthesize → store**
- Remembers chat history (Durable Object SQLite) and saved notes/reports (KV) across sessions

## Architecture

```mermaid
flowchart LR
  Browser["Chat UI"] -->|WebSocket| Agent["ResearchAgent DO"]
  Agent -->|Workers AI| Llama["Llama 3.3"]
  Agent -->|runWorkflow| WF["DeepResearchWorkflow"]
  WF -->|step.do| Llama
  WF -->|store| KV["NOTES_KV"]
  Agent -->|chat memory| SQLite["DO SQLite"]
  Agent -->|notes tools| KV
```

| Layer | Role |
| --- | --- |
| `ResearchAgent` (`AIChatAgent`) | Streaming chat, tools, workflow orchestration, SQLite message history |
| `DeepResearchWorkflow` (`AgentWorkflow`) | Durable research pipeline with progress + completion hooks |
| React chat UI (`useAgent` / `useAgentChat`) | WebSocket chat, research status bar, note toasts |
| `NOTES_KV` | Saved notes + completed research reports |

## Requirement → component mapping

| Cloudflare fast-track requirement | This project |
| --- | --- |
| **LLM** | Workers AI `@cf/meta/llama-3.3-70b-instruct-fp8-fast` via `AI` binding (`workers-ai-provider`) |
| **Workflow / coordination** | Cloudflare Workflows — durable `AgentWorkflow` orchestration (`this.runWorkflow("DEEP_RESEARCH_WORKFLOW", …)` with progress/completion hooks back into the Agent). Relevant pattern for long-running Billing/Fintech-style pipelines that must survive retries. |
| **User input** | Chat UI (React + `useAgent` / `useAgentChat`) over WebSockets — not voice |
| **Memory / state** | `AIChatAgent` SQLite in Durable Object for chat; KV (`NOTES_KV`) for notes + finished reports |

## Project layout

```
cf_ai_deep_research/
  src/
    server.ts                  # fetch router + exports
    agent.ts                   # ResearchAgent (AIChatAgent + tools)
    workflows/deep-research.ts # DeepResearchWorkflow
    client/                    # React chat UI
  wrangler.jsonc
  PROMPT_HISTORY.md
  README.md
```

## Setup

Prerequisites: Node.js 18+, a Cloudflare account, and Wrangler auth.

```bash
# 1. Login (once)
npx wrangler login

# 2. Install
npm install

# 3. Create a real KV namespace and paste the id into wrangler.jsonc → kv_namespaces[0].id
npx wrangler kv namespace create NOTES_KV

# 4. Generate types
npm run types

# 5. Local dev (Workers AI uses remote binding — needs auth)
npm run dev
```

Open the Vite URL (usually http://localhost:5173).

### Deploy

```bash
npx wrangler login
# Create KV and paste the returned id into wrangler.jsonc → kv_namespaces[0].id (and preview_id)
npx wrangler kv namespace create NOTES_KV
npm run deploy
```

After the first successful deploy:

1. In the Cloudflare dashboard for **cf-ai-deep-research**, enable **workers.dev** (or attach a custom domain) so reviewers can open the demo.
2. Confirm bindings from `wrangler.jsonc` (`AI`, `ResearchAgent`, `DEEP_RESEARCH_WORKFLOW`, `NOTES_KV`) appear on the Worker.
3. Optional: turn on Workers Logs for the review session.

This repo is Git-connected to the Cloudflare project **cf-ai-deep-research**. Pushing to `main` can also trigger a Git deploy once source is present — still create a real `NOTES_KV` id before expecting the Worker to serve research storage correctly.

## Demo prompts

1. **Normal chat:** `What is Cloudflare Durable Objects in one paragraph?`
2. **Deep research:** `Deep research: compare Cloudflare Workers AI vs running an open-source LLM yourself for a chat product`
3. **Fetch report:** after the status bar hits complete — `Summarize the research report`
4. **Notes:** `Save a note titled "Follow up" with: re-check Llama 3.3 availability next week`
5. **List notes:** `List my saved notes`

## Tools

| Tool | Behavior |
| --- | --- |
| `deepResearch` | Starts `DeepResearchWorkflow` with `{ question, sessionId }` |
| `getResearchResults` | Loads a completed report from KV |
| `saveNote` | Writes a note to KV for this session |
| `listNotes` | Lists notes for this session |

Workflow progress is reported via `onWorkflowProgress` / `onWorkflowComplete` and broadcast to connected clients for the in-chat status bar.

## Prompt history

See [`PROMPT_HISTORY.md`](./PROMPT_HISTORY.md) for the AI-assisted coding prompts used to build this project (required for the Cloudflare application).

## License

MIT
