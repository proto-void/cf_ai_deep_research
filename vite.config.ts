import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), cloudflare()],
  // agents runWorkflow() / AgentWorkflow key off constructor.name. Without this,
  // ResearchAgent minifies to "R" and binding auto-detect fails in production.
  esbuild: {
    keepNames: true,
  },
});
