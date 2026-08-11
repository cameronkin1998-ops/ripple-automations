#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createTokenStrategy } from "./services/auth.js";
import { GHLHttpClient } from "./services/client.js";
import { LocationResolver } from "./services/locations.js";
import { registerTools } from "./tools/index.js";

async function main(): Promise<void> {
  const agencyId = process.env["GHL_AGENCY_ID"];
  if (!agencyId) {
    process.stderr.write(
      "Fatal: GHL_AGENCY_ID is not set. Configure it in the environment before starting the server.\n",
    );
    process.exit(1);
  }

  const authStrategy = createTokenStrategy();
  const client = new GHLHttpClient(authStrategy);
  const locationResolver = new LocationResolver(client, agencyId);

  const server = new McpServer({ name: "ghl-workflows-mcp-server", version: "0.1.0" });
  registerTools(server, { authStrategy, locationResolver });

  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write("ghl-workflows-mcp-server started (stdio)\n");
}

main().catch((err: unknown) => {
  process.stderr.write(`Fatal: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
