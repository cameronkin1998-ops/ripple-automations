import { CHARACTER_LIMIT } from "../constants.js";

export type McpToolContent = { type: "text"; text: string };
export type McpToolResult = {
  content: McpToolContent[];
  isError?: boolean;
};

function truncate(text: string): string {
  if (text.length <= CHARACTER_LIMIT) {
    return text;
  }
  return `${text.slice(0, CHARACTER_LIMIT)}\n\n[truncated — output exceeded ${CHARACTER_LIMIT} characters]`;
}

/** Renders a tool result as either pretty JSON or a markdown block, per response_format. */
export function renderResult(
  data: unknown,
  responseFormat: "markdown" | "json",
  toMarkdown: (data: unknown) => string,
): McpToolResult {
  const text = responseFormat === "json" ? JSON.stringify(data, null, 2) : toMarkdown(data);
  return { content: [{ type: "text", text: truncate(text) }] };
}

export function errorResult(message: string): McpToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

export function paginate<T>(
  items: readonly T[],
  limit: number,
  offset: number,
): { readonly page: readonly T[]; readonly has_more: boolean; readonly next_offset: number | null } {
  const page = items.slice(offset, offset + limit);
  const hasMore = offset + limit < items.length;
  return { page, has_more: hasMore, next_offset: hasMore ? offset + limit : null };
}
