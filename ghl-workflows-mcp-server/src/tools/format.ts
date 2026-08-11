import { CHARACTER_LIMIT } from "../constants.js";

export type McpToolContent = { type: "text"; text: string };
export type McpToolResult = {
  content: McpToolContent[];
  isError?: boolean;
};

function truncateMarkdown(text: string): string {
  if (text.length <= CHARACTER_LIMIT) {
    return text;
  }
  return `${text.slice(0, CHARACTER_LIMIT)}\n\n[truncated — output exceeded ${CHARACTER_LIMIT} characters]`;
}

/**
 * Slicing a stringified JSON payload mid-character (like the markdown
 * truncation above) would produce invalid JSON. When a JSON response is
 * over the limit, replace it with a small, still-valid JSON envelope
 * instead of a corrupted fragment of the original.
 */
function truncatedJsonNotice(actualLength: number): string {
  return JSON.stringify(
    {
      error: "response_too_large",
      character_limit: CHARACTER_LIMIT,
      actual_length: actualLength,
      hint: "Reduce the requested range (e.g. pass a smaller 'limit') or add filters, then retry.",
    },
    null,
    2,
  );
}

/** Renders a tool result as either pretty JSON or a markdown block, per response_format. */
export function renderResult(
  data: unknown,
  responseFormat: "markdown" | "json",
  toMarkdown: (data: unknown) => string,
): McpToolResult {
  if (responseFormat === "json") {
    const text = JSON.stringify(data, null, 2);
    return {
      content: [{ type: "text", text: text.length <= CHARACTER_LIMIT ? text : truncatedJsonNotice(text.length) }],
    };
  }
  return { content: [{ type: "text", text: truncateMarkdown(toMarkdown(data)) }] };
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
