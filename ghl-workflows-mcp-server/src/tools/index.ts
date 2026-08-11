import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerReadTools, type ReadToolsDeps } from "./read.js";

/**
 * Registers the Phase 1 tool surface. The seven write tools
 * (ghl_create_workflow, ghl_update_workflow, ghl_clone_workflow,
 * ghl_publish_workflow, ghl_delete_workflow, and friends) are Phase 2 —
 * blocked on the payload compiler (§6), which requires HAR captures.
 */
export function registerTools(server: McpServer, deps: ReadToolsDeps): void {
  registerReadTools(server, deps);
}
