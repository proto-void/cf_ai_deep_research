import { AIChatAgent } from "@cloudflare/ai-chat";
import { createWorkersAI } from "workers-ai-provider";
import {
  convertToModelMessages,
  pruneMessages,
  stepCountIs,
  streamText,
  tool,
} from "ai";
import { z } from "zod";
import type {
  DeepResearchProgress,
  DeepResearchResult,
} from "./workflows/deep-research";

const MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast" as const;

/** Explicit DO binding — required when constructor.name is minified away. */
const AGENT_BINDING = "ResearchAgent" as const;
const WORKFLOW_BINDING = "DEEP_RESEARCH_WORKFLOW" as const;

export type AgentState = {
  researchStatus?: {
    instanceId: string;
    phase: string;
    message: string;
    percent: number;
    updatedAt: string;
  } | null;
  lastResearchKey?: string | null;
};

type NoteRecord = {
  id: string;
  sessionId: string;
  title: string;
  content: string;
  createdAt: string;
};

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/**
 * ResearchAgent — streaming chat on Llama 3.3 with tools that start
 * durable deep-research Workflows and read/write notes in KV.
 */
export class ResearchAgent extends AIChatAgent<Env, AgentState> {
  maxPersistedMessages = 120;
  chatRecovery = true;

  initialState: AgentState = {
    researchStatus: null,
    lastResearchKey: null,
  };

  async onChatMessage(
    _onFinish: unknown,
    options?: { abortSignal?: AbortSignal },
  ) {
    const workersai = createWorkersAI({ binding: this.env.AI });
    const sessionId = this.name;

    const result = streamText({
      model: workersai(MODEL),
      system: `You are Deep Research Assistant on Cloudflare Workers.

Default behavior: answer directly from your knowledge in normal chat. Do NOT call tools for simple factual or definitional questions (e.g. "what is X in one paragraph?", short explanations, yes/no).

ONLY call deepResearch when BOTH are true:
1) The user explicitly asks for deep research (phrases like "deep research:", "research this:", "thorough report", "investigate in depth"), OR the question clearly needs a multi-step investigation with several facets.
2) A single-paragraph answer would be insufficient.

Never call deepResearch more than once for the same user message. If deepResearch returns ok:false or an error, explain the failure briefly and answer from knowledge instead — do not retry the tool.

After a workflow finishes, use getResearchResults to pull the synthesized report and summarize it.
You can saveNote / listNotes so the user can keep findings across sessions.

Be concise in chat replies. Prefer markdown for structure when sharing research results.
Current session id: ${sessionId}.`,
      messages: pruneMessages({
        messages: await convertToModelMessages(this.messages),
        toolCalls: "before-last-2-messages",
      }),
      tools: {
        deepResearch: tool({
          description:
            "Start a durable Cloudflare Workflow for EXPLICIT deep-research requests only " +
            '(user said "deep research:" / "research this:" / asked for a thorough multi-part report). ' +
            "Do NOT use for simple one-paragraph explanations or short factual questions. " +
            "Call at most once per user turn; on failure, do not retry.",
          inputSchema: z.object({
            question: z
              .string()
              .describe("The full research question to investigate"),
          }),
          execute: async ({ question }) => {
            try {
              const instanceId = await this.runWorkflow(
                WORKFLOW_BINDING,
                {
                  question,
                  sessionId,
                },
                { agentBinding: AGENT_BINDING },
              );

              this.setState({
                ...this.state,
                researchStatus: {
                  instanceId,
                  phase: "started",
                  message: "Deep research workflow started",
                  percent: 0,
                  updatedAt: new Date().toISOString(),
                },
              });

              this.broadcast(
                JSON.stringify({
                  type: "research-progress",
                  instanceId,
                  phase: "started",
                  message: "Deep research workflow started",
                  percent: 0,
                }),
              );

              return {
                ok: true,
                instanceId,
                message:
                  "Deep research started. Progress will stream to the UI; " +
                  "call getResearchResults when it completes (or with the instanceId). " +
                  "Do not call deepResearch again for this request.",
              };
            } catch (err) {
              const message = errorMessage(err);
              console.error("[deepResearch] failed:", message, err);
              return {
                ok: false,
                error: message,
                message: `Failed to start deep research: ${message}. Answer the user from your knowledge instead; do not retry deepResearch.`,
              };
            }
          },
        }),

        getResearchResults: tool({
          description:
            "Fetch a completed deep-research report from KV by instanceId, " +
            "or the latest report for this session if instanceId is omitted.",
          inputSchema: z.object({
            instanceId: z
              .string()
              .optional()
              .describe("Workflow instance id from deepResearch"),
          }),
          execute: async ({ instanceId }) => {
            try {
              if (instanceId) {
                const key = `research:${sessionId}:${instanceId}`;
                const report = await this.env.NOTES_KV.get(key, "json");
                if (!report) {
                  return {
                    found: false,
                    message: `No report yet for instance ${instanceId}. It may still be running.`,
                  };
                }
                return { found: true, report };
              }

              if (this.state.lastResearchKey) {
                const report = await this.env.NOTES_KV.get(
                  this.state.lastResearchKey,
                  "json",
                );
                if (report) return { found: true, report };
              }

              const index = (await this.env.NOTES_KV.get(
                `research-index:${sessionId}`,
                "json",
              )) as string[] | null;

              if (!index?.length) {
                return {
                  found: false,
                  message: "No completed research reports for this session yet.",
                };
              }

              const report = await this.env.NOTES_KV.get(index[0], "json");
              return report
                ? { found: true, report }
                : {
                    found: false,
                    message: "Index found but report missing from KV.",
                  };
            } catch (err) {
              return {
                found: false,
                error: errorMessage(err),
                message: `Failed to read research results: ${errorMessage(err)}`,
              };
            }
          },
        }),

        saveNote: tool({
          description:
            "Save a short note (finding, reminder, or follow-up) for this session in KV.",
          inputSchema: z.object({
            title: z.string().describe("Short note title"),
            content: z.string().describe("Note body"),
          }),
          execute: async ({ title, content }) => {
            try {
              const id = crypto.randomUUID().slice(0, 8);
              const createdAt = new Date().toISOString();
              const note: NoteRecord = {
                id,
                sessionId,
                title,
                content,
                createdAt,
              };
              const key = `note:${sessionId}:${id}`;
              await this.env.NOTES_KV.put(key, JSON.stringify(note));

              const indexKey = `notes-index:${sessionId}`;
              const existing = (await this.env.NOTES_KV.get(indexKey, "json")) as
                | string[]
                | null;
              const next = [key, ...(existing ?? [])].slice(0, 100);
              await this.env.NOTES_KV.put(indexKey, JSON.stringify(next));

              this.broadcast(
                JSON.stringify({
                  type: "note-saved",
                  note: { id, title, createdAt },
                }),
              );

              return { ok: true, id, key, title };
            } catch (err) {
              return {
                ok: false,
                error: errorMessage(err),
                message: `Failed to save note: ${errorMessage(err)}`,
              };
            }
          },
        }),

        listNotes: tool({
          description: "List saved notes for this chat session from KV.",
          inputSchema: z.object({}),
          execute: async () => {
            try {
              const index = (await this.env.NOTES_KV.get(
                `notes-index:${sessionId}`,
                "json",
              )) as string[] | null;

              if (!index?.length) {
                return { notes: [], message: "No notes saved yet." };
              }

              const notes: NoteRecord[] = [];
              for (const key of index.slice(0, 30)) {
                const note = (await this.env.NOTES_KV.get(
                  key,
                  "json",
                )) as NoteRecord | null;
                if (note) notes.push(note);
              }
              return { notes };
            } catch (err) {
              return {
                notes: [],
                error: errorMessage(err),
                message: `Failed to list notes: ${errorMessage(err)}`,
              };
            }
          },
        }),
      },
      // Keep tool loops short so a bad tool call cannot spam 8 identical errors.
      stopWhen: stepCountIs(4),
      abortSignal: options?.abortSignal,
    });

    return result.toUIMessageStreamResponse();
  }

  /** Called by DeepResearchWorkflow when a report is stored. */
  async onResearchStored(result: DeepResearchResult) {
    this.setState({
      ...this.state,
      lastResearchKey: result.kvKey,
      researchStatus: {
        instanceId: result.instanceId,
        phase: "complete",
        message: "Deep research complete",
        percent: 1,
        updatedAt: result.storedAt,
      },
    });
  }

  async onWorkflowProgress(
    _workflowName: string,
    instanceId: string,
    progress: DeepResearchProgress,
  ) {
    this.setState({
      ...this.state,
      researchStatus: {
        instanceId,
        phase: progress.phase,
        message: progress.message,
        percent: progress.percent,
        updatedAt: new Date().toISOString(),
      },
    });

    this.broadcast(
      JSON.stringify({
        type: "research-progress",
        instanceId,
        ...progress,
      }),
    );
  }

  async onWorkflowComplete(
    _workflowName: string,
    instanceId: string,
    result?: DeepResearchResult,
  ) {
    if (result?.kvKey) {
      this.setState({
        ...this.state,
        lastResearchKey: result.kvKey,
        researchStatus: {
          instanceId,
          phase: "complete",
          message: "Deep research complete",
          percent: 1,
          updatedAt: new Date().toISOString(),
        },
      });
    }

    this.broadcast(
      JSON.stringify({
        type: "research-complete",
        instanceId,
        kvKey: result?.kvKey,
        question: result?.question,
      }),
    );
  }
}
