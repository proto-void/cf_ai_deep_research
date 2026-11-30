import { routeAgentRequest } from "agents";
import { ResearchAgent } from "./agent";
import { DeepResearchWorkflow } from "./workflows/deep-research";

export { ResearchAgent, DeepResearchWorkflow };

export default {
  async fetch(request: Request, env: Env) {
    return (
      (await routeAgentRequest(request, env)) ||
      new Response("Not found", { status: 404 })
    );
  },
} satisfies ExportedHandler<Env>;
