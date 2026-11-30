import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAgent } from "agents/react";
import { useAgentChat } from "@cloudflare/ai-chat/react";
import { getToolName, isToolUIPart, type UIMessage } from "ai";

type ResearchProgress = {
  instanceId?: string;
  phase?: string;
  message?: string;
  percent?: number;
  currentSubQuestion?: string;
};

const DEMO_PROMPTS = [
  "What is Cloudflare Durable Objects in one paragraph?",
  "Deep research: compare Cloudflare Workers AI vs running an open-source LLM yourself for a chat product",
  "Save a note titled 'Follow up' with: check Workers AI model availability for Llama 3.3",
  "List my saved notes",
];

function formatMarkdownLite(text: string) {
  // Lightweight markdown-ish rendering without a heavy dependency
  const escaped = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

  const withCode = escaped.replace(
    /```([\s\S]*?)```/g,
    (_m, code) => `<pre><code>${code}</code></pre>`,
  );

  const withInline = withCode
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/^### (.+)$/gm, "<h4>$1</h4>")
    .replace(/^## (.+)$/gm, "<h3>$1</h3>")
    .replace(/^# (.+)$/gm, "<h2>$1</h2>")
    .replace(/^\- (.+)$/gm, "<li>$1</li>")
    .replace(/(<li>[\s\S]*?<\/li>)/g, "<ul>$1</ul>")
    .replace(/\n\n/g, "</p><p>")
    .replace(/\n/g, "<br/>");

  return `<p>${withInline}</p>`;
}

function ToolPart({ part }: { part: UIMessage["parts"][number] }) {
  if (!isToolUIPart(part)) return null;
  const name = getToolName(part);

  if (part.state === "output-available") {
    const output = "output" in part ? part.output : undefined;
    const failed =
      output &&
      typeof output === "object" &&
      output !== null &&
      "ok" in output &&
      (output as { ok?: boolean }).ok === false;
    const detail =
      failed &&
      output &&
      typeof output === "object" &&
      "error" in output &&
      typeof (output as { error?: unknown }).error === "string"
        ? (output as { error: string }).error
        : null;

    return (
      <div className={`tool-chip ${failed ? "tool-error" : ""}`}>
        <strong>{name}</strong>
        <span>{failed ? "failed" : "done"}</span>
        {detail ? <span className="tool-detail">{detail}</span> : null}
      </div>
    );
  }

  if (part.state === "output-error") {
    const err =
      "errorText" in part && typeof part.errorText === "string"
        ? part.errorText
        : null;
    return (
      <div className="tool-chip tool-error">
        <strong>{name}</strong>
        <span>error</span>
        {err ? <span className="tool-detail">{err}</span> : null}
      </div>
    );
  }

  return (
    <div className="tool-chip">
      <strong>{name}</strong>
      <span>running…</span>
    </div>
  );
}

function Chat() {
  // Derive Connected from the live PartySocket readyState (and identity once
  // the cf_agent_identity frame arrives). Avoid sticky "Connecting…" when
  // onOpen is missed because reconnect() raced ahead of React listeners.
  const [readyState, setReadyState] = useState<number>(WebSocket.CONNECTING);
  const [identified, setIdentified] = useState(false);
  const [input, setInput] = useState("");
  const [research, setResearch] = useState<ResearchProgress | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const agent = useAgent({
    agent: "ResearchAgent",
    onOpen: useCallback(() => {
      setReadyState(WebSocket.OPEN);
    }, []),
    onClose: useCallback(() => {
      setReadyState(WebSocket.CLOSED);
      setIdentified(false);
    }, []),
    onIdentity: useCallback(() => {
      setIdentified(true);
      setReadyState(WebSocket.OPEN);
    }, []),
    onMessage: useCallback((message: MessageEvent) => {
      try {
        const data = JSON.parse(String(message.data));
        if (data.type === "research-progress") {
          setResearch({
            instanceId: data.instanceId,
            phase: data.phase,
            message: data.message,
            percent: data.percent,
            currentSubQuestion: data.currentSubQuestion,
          });
        }
        if (data.type === "research-complete") {
          setResearch({
            instanceId: data.instanceId,
            phase: "complete",
            message: "Deep research complete — ask me to summarize the report.",
            percent: 1,
          });
        }
        if (data.type === "note-saved") {
          setToast(`Note saved: ${data.note?.title ?? data.note?.id}`);
          setTimeout(() => setToast(null), 3500);
        }
      } catch {
        // ignore non-JSON broadcasts
      }
    }, []),
  });

  // Keep readyState in sync for the whole session. PartySocket may open before
  // onOpen listeners attach; identity may arrive after open; reconnect replaces
  // agent.ready — continuous polling covers all of those races.
  useEffect(() => {
    let cancelled = false;
    const sync = () => {
      if (cancelled) return;
      setReadyState(agent.readyState);
      if (agent.identified) setIdentified(true);
    };
    sync();
    agent.addEventListener("open", sync);
    agent.addEventListener("close", sync);
    void agent.ready.then(sync).catch(() => {});
    const poll = window.setInterval(sync, 400);
    return () => {
      cancelled = true;
      agent.removeEventListener("open", sync);
      agent.removeEventListener("close", sync);
      window.clearInterval(poll);
    };
  }, [agent]);

  const { messages, sendMessage, clearHistory, status, stop } = useAgentChat({
    agent,
    experimental_throttle: 80,
  });

  const isConnected =
    readyState === WebSocket.OPEN || identified || agent.identified;

  const isStreaming = status === "streaming" || status === "submitted";

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, research]);

  const percent = useMemo(() => {
    const p = research?.percent ?? 0;
    return Math.max(0, Math.min(100, Math.round(p * 100)));
  }, [research]);

  const send = useCallback(() => {
    const text = input.trim();
    if (!text || isStreaming) return;
    setInput("");
    sendMessage({ text });
    if (textareaRef.current) textareaRef.current.style.height = "auto";
  }, [input, isStreaming, sendMessage]);

  return (
    <div className="app">
      <header className="header">
        <div className="brand">
          <h1>Deep Research Assistant</h1>
          <p>
            Ask anything in chat. For complex topics, say “deep research: …” and
            a Cloudflare Workflow breaks it down, researches each part with Llama
            3.3, and returns a synthesized report.
          </p>
        </div>
        <div className="header-actions">
          <span className={`pill ${isConnected ? "online" : ""}`}>
            <span className="dot" />
            {isConnected ? "Connected" : "Connecting…"}
          </span>
          <button className="ghost-btn" type="button" onClick={clearHistory}>
            Clear
          </button>
        </div>
      </header>

      {research && (
        <div
          className={`status-bar ${research.phase === "complete" ? "complete" : ""}`}
        >
          <div className="status-top">
            <strong>
              {research.phase === "complete"
                ? "Research complete"
                : "Deep research in progress"}
            </strong>
            <span>{percent}%</span>
          </div>
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${percent}%` }} />
          </div>
          <div className="status-top">
            <span>{research.message}</span>
            {research.currentSubQuestion ? (
              <span>{research.currentSubQuestion}</span>
            ) : null}
          </div>
        </div>
      )}

      <div className="messages">
        {messages.length === 0 && (
          <div className="empty">
            <h2>Start researching</h2>
            <p>
              Conversations persist in a Durable Object. Notes and finished
              reports live in KV so you can pick up later.
            </p>
            <div className="prompts">
              {DEMO_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  className="prompt-btn"
                  onClick={() => sendMessage({ text: prompt })}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((message) => {
          const isUser = message.role === "user";
          return (
            <div
              key={message.id}
              className={`msg ${isUser ? "user" : "assistant"}`}
            >
              {message.parts.map((part, i) => {
                const key = `${message.id}-${i}`;
                if (isToolUIPart(part)) {
                  return <ToolPart key={key} part={part} />;
                }
                if (part.type === "text" && part.text) {
                  if (isUser) {
                    return (
                      <div key={key} className="bubble">
                        {part.text}
                      </div>
                    );
                  }
                  return (
                    <div
                      key={key}
                      className="bubble"
                      dangerouslySetInnerHTML={{
                        __html: formatMarkdownLite(part.text),
                      }}
                    />
                  );
                }
                return null;
              })}
            </div>
          );
        })}
        <div ref={endRef} />
      </div>

      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <textarea
          ref={textareaRef}
          value={input}
          placeholder='Try: Deep research: tradeoffs of edge AI agents vs centralized APIs'
          disabled={!isConnected}
          rows={2}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
          onInput={(e) => {
            const el = e.currentTarget;
            el.style.height = "auto";
            el.style.height = `${el.scrollHeight}px`;
          }}
        />
        <div className="composer-row">
          <span className="hint">Enter to send · Shift+Enter for newline</span>
          {isStreaming ? (
            <button className="ghost-btn" type="button" onClick={stop}>
              Stop
            </button>
          ) : (
            <button
              className="send-btn"
              type="submit"
              disabled={!isConnected || !input.trim()}
            >
              Send
            </button>
          )}
        </div>
      </form>

      {toast && <div className="notes-toast">{toast}</div>}
    </div>
  );
}

export default function App() {
  return <Chat />;
}
