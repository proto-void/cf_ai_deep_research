import { AgentWorkflow } from "agents/workflows";
import type { AgentWorkflowEvent, AgentWorkflowStep } from "agents/workflows";
import { createWorkersAI } from "workers-ai-provider";
import { generateText } from "ai";
import type { ResearchAgent } from "../agent";

export type DeepResearchParams = {
  question: string;
  sessionId: string;
};

export type DeepResearchProgress = {
  phase: "planning" | "researching" | "synthesizing" | "storing" | "complete";
  message: string;
  percent: number;
  currentSubQuestion?: string;
  subQuestionIndex?: number;
  subQuestionTotal?: number;
};

export type DeepResearchResult = {
  question: string;
  sessionId: string;
  instanceId: string;
  subQuestions: string[];
  findings: Array<{ question: string; answer: string }>;
  report: string;
  storedAt: string;
  kvKey: string;
};

const MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast" as const;

/**
 * Durable multi-step deep research:
 * 1) split the question into sub-questions
 * 2) research each sub-question with Llama 3.3
 * 3) synthesize a final report
 * 4) store the report in NOTES_KV
 */
export class DeepResearchWorkflow extends AgentWorkflow<
  ResearchAgent,
  DeepResearchParams,
  DeepResearchProgress
> {
  async run(
    event: AgentWorkflowEvent<DeepResearchParams>,
    step: AgentWorkflowStep,
  ) {
    const { question, sessionId } = event.payload;
    const instanceId = this.workflowId;

    await this.reportProgress({
      phase: "planning",
      message: "Breaking the question into researchable parts…",
      percent: 0.05,
    });
    this.broadcastToClients({
      type: "research-progress",
      instanceId,
      phase: "planning",
      message: "Planning sub-questions…",
      percent: 0.05,
    });

    const subQuestions = await step.do("plan-sub-questions", async () => {
      const ai = createWorkersAI({ binding: this.env.AI });
      const { text } = await generateText({
        model: ai(MODEL),
        system:
          "You are a research planner. Split the user's question into 3–5 focused sub-questions. " +
          "Return ONLY a JSON array of strings, no markdown fences.",
        prompt: question,
      });
      return parseStringArray(text, question);
    });

    await this.reportProgress({
      phase: "researching",
      message: `Researching ${subQuestions.length} sub-questions…`,
      percent: 0.15,
      subQuestionTotal: subQuestions.length,
    });

    const findings: Array<{ question: string; answer: string }> = [];

    for (let i = 0; i < subQuestions.length; i++) {
      const subQ = subQuestions[i];
      const progressBase = 0.15 + (i / subQuestions.length) * 0.55;

      await this.reportProgress({
        phase: "researching",
        message: `Researching: ${subQ}`,
        percent: progressBase,
        currentSubQuestion: subQ,
        subQuestionIndex: i + 1,
        subQuestionTotal: subQuestions.length,
      });
      this.broadcastToClients({
        type: "research-progress",
        instanceId,
        phase: "researching",
        message: `Researching (${i + 1}/${subQuestions.length}): ${subQ}`,
        percent: progressBase,
        currentSubQuestion: subQ,
      });

      const answer = await step.do(`research-${i}`, async () => {
        const ai = createWorkersAI({ binding: this.env.AI });
        const { text } = await generateText({
          model: ai(MODEL),
          system:
            "You are a careful researcher. Answer the sub-question thoroughly using well-known facts. " +
            "Be specific, cite concepts/standards where relevant, and note uncertainty when appropriate. " +
            "Do not invent sources.",
          prompt:
            `Overall research topic: ${question}\n\n` +
            `Sub-question (${i + 1}/${subQuestions.length}): ${subQ}\n\n` +
            "Write a concise but substantive research note (2–4 short paragraphs).",
        });
        return text.trim();
      });

      findings.push({ question: subQ, answer });
    }

    await this.reportProgress({
      phase: "synthesizing",
      message: "Synthesizing the final report…",
      percent: 0.75,
    });
    this.broadcastToClients({
      type: "research-progress",
      instanceId,
      phase: "synthesizing",
      message: "Synthesizing report…",
      percent: 0.75,
    });

    const report = await step.do("synthesize-report", async () => {
      const ai = createWorkersAI({ binding: this.env.AI });
      const findingsBlock = findings
        .map(
          (f, idx) =>
            `### ${idx + 1}. ${f.question}\n${f.answer}`,
        )
        .join("\n\n");

      const { text } = await generateText({
        model: ai(MODEL),
        system:
          "You are a senior research analyst. Produce a clear, well-structured deep-research report " +
          "with: Executive Summary, Key Findings, Detailed Analysis, Open Questions / Caveats, and Next Steps. " +
          "Use markdown headings. Be grounded in the provided findings — do not invent new facts.",
        prompt:
          `Original question:\n${question}\n\n` +
          `Research findings:\n${findingsBlock}\n\n` +
          "Write the synthesized report now.",
      });
      return text.trim();
    });

    await this.reportProgress({
      phase: "storing",
      message: "Saving report to edge KV…",
      percent: 0.9,
    });

    const result = await step.do("store-report", async () => {
      const storedAt = new Date().toISOString();
      const kvKey = `research:${sessionId}:${instanceId}`;
      const payload: DeepResearchResult = {
        question,
        sessionId,
        instanceId,
        subQuestions,
        findings,
        report,
        storedAt,
        kvKey,
      };

      await this.env.NOTES_KV.put(kvKey, JSON.stringify(payload));

      // Keep a small index of recent reports for this session
      const indexKey = `research-index:${sessionId}`;
      const existing = (await this.env.NOTES_KV.get(indexKey, "json")) as
        | string[]
        | null;
      const next = [kvKey, ...(existing ?? [])].slice(0, 50);
      await this.env.NOTES_KV.put(indexKey, JSON.stringify(next));

      // Notify the originating agent via RPC when available
      try {
        await this.agent.onResearchStored?.(payload);
      } catch {
        // Agent may be hibernating; KV is the source of truth
      }

      return payload;
    });

    await this.reportProgress({
      phase: "complete",
      message: "Deep research complete.",
      percent: 1,
    });
    this.broadcastToClients({
      type: "research-complete",
      instanceId,
      kvKey: result.kvKey,
      question: result.question,
    });

    await step.reportComplete(result);
    return result;
  }
}

function parseStringArray(raw: string, fallbackQuestion: string): string[] {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "");

  try {
    const parsed = JSON.parse(cleaned);
    if (Array.isArray(parsed)) {
      const items = parsed
        .map((x) => (typeof x === "string" ? x.trim() : String(x)))
        .filter(Boolean)
        .slice(0, 5);
      if (items.length > 0) return items;
    }
  } catch {
    // fall through to line parsing
  }

  const lines = cleaned
    .split("\n")
    .map((l) => l.replace(/^[\s*\-\d.)]+/, "").trim())
    .filter((l) => l.length > 8)
    .slice(0, 5);

  return lines.length > 0 ? lines : [fallbackQuestion];
}
