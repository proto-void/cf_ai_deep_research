/**
 * Production smoke test over WebSocket (no browser).
 * Usage: node scripts/verify-prod.mjs
 */
const BASE = "cf-ai-deep-research.hamza-khan-669.workers.dev";
const room = `verify-${Date.now().toString(36)}`;

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function connect(pathRoom) {
  const url = `wss://${BASE}/agents/research-agent/${pathRoom}`;
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const timer = setTimeout(() => reject(new Error("WS connect timeout")), 15000);
    const pending = [];
    ws.onmessage = (e) => pending.push(String(e.data));
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error("WS error"));
    };
    ws.onopen = async () => {
      // Wait for identity
      const start = Date.now();
      while (Date.now() - start < 8000) {
        const hit = pending.find((m) => m.includes("cf_agent_identity"));
        if (hit) {
          clearTimeout(timer);
          resolve({ ws, pending, url });
          return;
        }
        await wait(50);
      }
      clearTimeout(timer);
      reject(new Error("No identity frame"));
    };
  });
}

async function chat(ws, pending, text, timeoutMs = 90000) {
  const id = `req-${Math.random().toString(36).slice(2, 10)}`;
  const msg = {
    id: crypto.randomUUID(),
    role: "user",
    parts: [{ type: "text", text }],
  };
  ws.send(
    JSON.stringify({
      type: "cf_agent_use_chat_request",
      id,
      init: {
        method: "POST",
        body: JSON.stringify({
          messages: [msg],
          trigger: "submit-message",
        }),
      },
    }),
  );

  const chunks = [];
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    while (pending.length) {
      const raw = pending.shift();
      let data;
      try {
        data = JSON.parse(raw);
      } catch {
        continue;
      }
      if (data.type !== "cf_agent_use_chat_response" || data.id !== id) {
        // keep research-progress / other frames for later inspection
        if (
          data.type === "research-progress" ||
          data.type === "research-complete"
        ) {
          chunks.push({ kind: "broadcast", data });
        }
        continue;
      }
      if (data.error) {
        return { ok: false, error: data.body || "stream error", chunks };
      }
      if (data.body?.trim()) {
        try {
          chunks.push(JSON.parse(data.body));
        } catch {
          chunks.push({ raw: data.body });
        }
      }
      if (data.done) {
        return { ok: true, chunks };
      }
    }
    await wait(40);
  }
  return { ok: false, error: "chat timeout", chunks };
}

function summarize(chunks) {
  const toolNames = [];
  const texts = [];
  let toolErrors = 0;
  let deepResearchOk = false;
  let deepResearchFail = false;
  for (const c of chunks) {
    if (c?.kind === "broadcast") continue;
    const t = c?.type;
    if (typeof t === "string" && t.startsWith("tool-")) {
      const name = t.replace(/^tool-/, "").split("-")[0] === "input"
        ? null
        : null;
      // AI SDK UI chunks: tool-input-start / tool-input-available / tool-output-available / tool-output-error
    }
    if (c?.type === "tool-input-start" || c?.type === "tool-input-available") {
      if (c.toolName) toolNames.push(c.toolName);
    }
    if (c?.type === "tool-output-error") {
      toolErrors += 1;
      if (c.toolName === "deepResearch") deepResearchFail = true;
    }
    if (c?.type === "tool-output-available" && c.toolName === "deepResearch") {
      const out = c.output;
      if (out && out.ok === true) deepResearchOk = true;
      if (out && out.ok === false) deepResearchFail = true;
    }
    if (c?.type === "text-delta" && c.delta) texts.push(c.delta);
    if (c?.type === "text" && c.text) texts.push(c.text);
  }
  return {
    toolNames: [...new Set(toolNames)],
    toolErrors,
    deepResearchOk,
    deepResearchFail,
    text: texts.join("").slice(0, 400),
    broadcasts: chunks.filter((c) => c?.kind === "broadcast").map((c) => c.data.type),
  };
}

async function main() {
  console.log("asset check…");
  const html = await fetch(`https://${BASE}/`, {
    headers: { "Cache-Control": "no-cache" },
  }).then((r) => r.text());
  const asset = html.match(/index-([A-Za-z0-9_-]+)\.js/)?.[1] ?? "unknown";
  console.log("asset=", asset);

  console.log("ws connect room=", room);
  const { ws, pending, url } = await connect(room);
  console.log("connected", url);

  ws.send(JSON.stringify({ type: "cf_agent_chat_clear" }));
  await wait(300);

  console.log("\n=== TEST 1: simple question (must NOT call deepResearch) ===");
  const simple = await chat(
    ws,
    pending,
    "What is Cloudflare Durable Objects in one paragraph?",
    120000,
  );
  const s1 = summarize(simple.chunks);
  console.log(JSON.stringify({ ok: simple.ok, error: simple.error, ...s1 }, null, 2));

  const pass1 =
    simple.ok &&
    !s1.toolNames.includes("deepResearch") &&
    s1.toolErrors === 0 &&
    s1.text.length > 40;

  console.log("\n=== TEST 2: explicit deep research (must start workflow once) ===");
  // Drain leftover frames
  pending.length = 0;
  const deep = await chat(
    ws,
    pending,
    "Deep research: tradeoffs of edge AI agents vs centralized APIs — keep it short",
    180000,
  );
  const s2 = summarize(deep.chunks);
  console.log(JSON.stringify({ ok: deep.ok, error: deep.error, ...s2 }, null, 2));

  const pass2 =
    deep.ok &&
    s2.toolErrors < 3 &&
    (s2.deepResearchOk || s2.broadcasts.includes("research-progress")) &&
    !(!s2.deepResearchOk && s2.toolErrors >= 4);

  ws.close();

  console.log("\n=== RESULTS ===");
  console.log("simple_pass=", pass1, "deep_pass=", pass2);
  if (!pass1 || !pass2) {
    process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
