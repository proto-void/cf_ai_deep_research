# Prompt History

AI-assisted coding prompts and directives used to build **Deep Research Assistant** (`cf_ai_deep_research`) in Cursor. Curated for the Cloudflare Workers / Agents fast-track application requirement.

---

## Session goal

> Implement the Cloudflare fast-track Deep Research Assistant end-to-end under `F:\JobBots\cf_ai_deep_research`, push to https://github.com/proto-void/cf_ai_deep_research, and ship README + prompt history. Map 1:1 to Workers AI (Llama 3.3), Workflows, chat UI over WebSockets, and Durable Object + KV memory. Do not touch JobBots LinkedIn/ATS pipelines or PII.

---

## Product / requirements prompts

1. **Product framing**
   > Deep Research Assistant — chat agent on Cloudflare that answers in conversation; for harder topics runs a durable multi-step research workflow (split → research each → synthesize → store). Remembers notes/results across sessions.

2. **One-liner**
   > Chat with Llama 3.3 on Workers AI; trigger durable deep-research Workflows; keep conversation memory and saved notes on the edge.

3. **README hero**
   > Ask anything in chat. For complex topics, say “deep research: …” and the agent starts a Cloudflare Workflow that breaks the question down, researches each part with Llama 3.3, and returns a synthesized report. Conversations persist in a Durable Object; notes and finished reports live in KV so you can pick up later.

4. **Requirement mapping**
   > 1) LLM: Workers AI `@cf/meta/llama-3.3-70b-instruct-fp8-fast` via AI binding  
   > 2) Workflow/coordination: Cloudflare Workflows — prefer Agents SDK `AgentWorkflow` + `this.runWorkflow(...)`  
   > 3) User input: Chat UI (React + useAgent / useAgentChat) over WebSockets — NOT voice  
   > 4) Memory/state: AIChatAgent SQLite in Durable Object for chat history; KV for notes + completed research reports

---

## Implementation prompts

5. **Scaffold**
   > Scaffold `F:\JobBots\cf_ai_deep_research` with modern Agents chat stack (AIChatAgent, routeAgentRequest, Workers AI). Prefer create-cloudflare / agents-starter patterns adapted for this product — do not blindly clone third-party repos.

6. **Wrangler bindings**
   > wrangler.jsonc named consistently with Cloudflare project (`cf-ai-deep-research`): AI binding, Durable Object ResearchAgent with new_sqlite_classes, DeepResearchWorkflow binding, NOTES_KV, assets/frontend, nodejs_compat, current compatibility_date.

7. **ResearchAgent**
   > Implement ResearchAgent: streaming chat with Llama 3.3; tools deepResearch, getResearchResults, saveNote, listNotes; workflow progress/complete hooks broadcast to clients when available.

8. **DeepResearchWorkflow**
   > Implement DeepResearchWorkflow: durable steps (1) sub-questions (2) research each (3) synthesize (4) store in KV; report progress.

9. **Chat UI**
   > Build a clean React chat UI: messages, deep-research status, note actions. Not a cluttered dashboard.

10. **Docs**
    > Write README.md with product description, architecture, requirement→component table, setup (wrangler login, npm i, npm run dev, deploy), demo prompts. Write PROMPT_HISTORY.md documenting AI-assisted coding prompts from this Cursor session.

11. **Verify & ship**
    > npm install; generate types; try to build/typecheck. Fix errors. Push to https://github.com/proto-void/cf_ai_deep_research. Deploy with wrangler if Cloudflare auth is available locally.

---

## Docs followed during build

- https://developers.cloudflare.com/agents/
- https://developers.cloudflare.com/agents/examples/chat-agent/
- https://developers.cloudflare.com/agents/agent-class/run-workflows/
- https://agents.cloudflare.com/
- agents-starter patterns (adapted, not cloned wholesale): Vite + `@cloudflare/vite-plugin`, `AIChatAgent`, `useAgent` / `useAgentChat`

---

## Operator constraints (observed)

- Isolated folder under JobBots; no LinkedInBot / ATSPilot / `.env` / CNIC / resume / `facts.json` changes
- Prefer `AgentWorkflow` over ad-hoc polling
- Chat input only (no Realtime / voice)
- Public GitHub target: `proto-void/cf_ai_deep_research`; Cloudflare Worker project name: `cf-ai-deep-research`
