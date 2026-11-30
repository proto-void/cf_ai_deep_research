const BASE = "cf-ai-deep-research.hamza-khan-669.workers.dev";
const room = `debug-${Date.now().toString(36)}`;
const ws = new WebSocket(`wss://${BASE}/agents/research-agent/${room}`);
const pending = [];
ws.onmessage = (e) => pending.push(String(e.data));

await new Promise((res, rej) => {
  ws.onopen = res;
  ws.onerror = () => rej(new Error("err"));
  setTimeout(() => rej(new Error("to")), 15000);
});
await new Promise((r) => setTimeout(r, 800));

const id = "req1";
ws.send(
  JSON.stringify({
    type: "cf_agent_use_chat_request",
    id,
    init: {
      method: "POST",
      body: JSON.stringify({
        messages: [
          {
            id: crypto.randomUUID(),
            role: "user",
            parts: [
              {
                type: "text",
                text: "Deep research: briefly compare Workers AI vs self-hosted Llama for a chat bot",
              },
            ],
          },
        ],
        trigger: "submit-message",
      }),
    },
  }),
);

const chunks = [];
const start = Date.now();
while (Date.now() - start < 90000) {
  while (pending.length) {
    const raw = pending.shift();
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      continue;
    }
    if (data.type === "cf_agent_use_chat_response" && data.id === id) {
      if (data.body?.trim()) {
        try {
          chunks.push(JSON.parse(data.body));
        } catch {
          chunks.push({ raw: data.body });
        }
      }
      if (data.done || data.error) {
        const interesting = chunks.filter(
          (c) =>
            String(c.type || "").includes("tool") ||
            c.errorText ||
            c.raw ||
            c.type === "error",
        );
        console.log(JSON.stringify(interesting, null, 2));
        console.log("TOTAL_CHUNKS", chunks.length, "streamError", data.error);
        ws.close();
        process.exit(0);
      }
    } else if (
      data.type === "research-progress" ||
      data.type === "research-complete"
    ) {
      console.log("BROADCAST", JSON.stringify(data).slice(0, 300));
    }
  }
  await new Promise((r) => setTimeout(r, 40));
}
console.log("timeout sample", JSON.stringify(chunks.slice(0, 40), null, 2));
ws.close();
process.exit(1);
