import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { DEFAULT_LIST_LIMIT } from "../constants.js";
import { formatValidationError, validateWorkflowDSL } from "../dsl/validate.js";
import type { TokenStrategy } from "../services/auth.js";
import type { LocationResolver } from "../services/locations.js";
import { AmbiguousLocationError, LocationNotFoundError } from "../types.js";
import { errorResult, paginate, renderResult, type McpToolResult } from "./format.js";

const responseFormatField = z
  .enum(["markdown", "json"])
  .default("markdown")
  .describe("Output format for the tool result.");

export interface ReadToolsDeps {
  readonly authStrategy: TokenStrategy;
  readonly locationResolver: LocationResolver;
}

const authStatusInputSchema = z
  .object({
    response_format: responseFormatField,
  })
  .strict();

const listLocationsInputSchema = z
  .object({
    limit: z.number().int().positive().max(200).default(DEFAULT_LIST_LIMIT),
    offset: z.number().int().nonnegative().default(0),
    response_format: responseFormatField,
  })
  .strict();

const validateWorkflowInputSchema = z
  .object({
    dsl: z.unknown().describe("A WorkflowDSL object (see the workflow DSL schema) to validate."),
    response_format: responseFormatField,
  })
  .strict();

export function registerReadTools(server: McpServer, deps: ReadToolsDeps): void {
  server.registerTool(
    "ghl_auth_status",
    {
      title: "GHL auth status",
      description:
        "Reports whether the active token strategy currently holds a valid access token, " +
        "and its expiry. Makes no writes.",
      inputSchema: authStatusInputSchema,
      annotations: {
        title: "GHL auth status",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ response_format }): Promise<McpToolResult> => {
      const status = await deps.authStrategy.getStatus();
      return renderResult(status, response_format, (data) => {
        const s = data as typeof status;
        const lines = [
          `**Strategy:** ${s.strategyName}`,
          `**Valid:** ${s.valid ? "yes" : "no"}`,
          `**Expires at:** ${s.expiresAt ?? "n/a"}`,
          `**Seconds until expiry:** ${s.secondsUntilExpiry ?? "n/a"}`,
        ];
        return lines.join("\n");
      });
    },
  );

  server.registerTool(
    "ghl_list_locations",
    {
      title: "List GHL sub-accounts",
      description:
        "Lists the agency's GHL sub-accounts (locations) with their names and IDs. " +
        "Use this to resolve a human-readable location name before any write tool.",
      inputSchema: listLocationsInputSchema,
      annotations: {
        title: "List GHL sub-accounts",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ limit, offset, response_format }): Promise<McpToolResult> => {
      const all = await deps.locationResolver.listLocations();
      const { page, has_more, next_offset } = paginate(all, limit, offset);
      const data = { locations: page, has_more, next_offset, total: all.length };
      return renderResult(data, response_format, (d) => {
        const payload = d as typeof data;
        if (payload.locations.length === 0) {
          return "No locations found.";
        }
        const rows = payload.locations.map((l) => `- ${l.name} (${l.id})`).join("\n");
        return `${rows}\n\n${payload.locations.length} of ${payload.total} shown. has_more: ${payload.has_more}${
          payload.next_offset !== null ? `, next_offset: ${payload.next_offset}` : ""
        }`;
      });
    },
  );

  server.registerTool(
    "ghl_validate_workflow",
    {
      title: "Validate a workflow DSL document",
      description:
        "Lints a WorkflowDSL document against the schema (§5) with no network call. " +
        "Returns field-specific errors on failure. Always run this before create/update.",
      inputSchema: validateWorkflowInputSchema,
      annotations: {
        title: "Validate a workflow DSL document",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ dsl, response_format }): Promise<McpToolResult> => {
      const result = validateWorkflowDSL(dsl);
      return renderResult(result, response_format, (d) => {
        const r = d as typeof result;
        if (r.valid) {
          return `Valid. Workflow "${r.dsl.name}" has ${r.dsl.steps.length} step(s).`;
        }
        return `Invalid workflow DSL:\n${formatValidationError(r.issues)}`;
      });
    },
  );
}

/** Renders resolver-specific errors (ambiguous/not-found location) as actionable tool errors. */
export function toToolError(err: unknown): McpToolResult {
  if (err instanceof AmbiguousLocationError || err instanceof LocationNotFoundError) {
    return errorResult(err.message);
  }
  if (err instanceof Error) {
    return errorResult(err.message);
  }
  return errorResult(String(err));
}
