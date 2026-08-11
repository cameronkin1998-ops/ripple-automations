import type { z } from "zod";
import { workflowDSLSchema, type WorkflowDSL } from "./schema.js";

export interface ValidationIssue {
  readonly path: string;
  readonly message: string;
}

export type ValidationResult =
  | { readonly valid: true; readonly dsl: WorkflowDSL }
  | { readonly valid: false; readonly issues: readonly ValidationIssue[] };

function formatIssues(error: z.ZodError): ValidationIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.length > 0 ? issue.path.join(".") : "(root)",
    message: issue.message,
  }));
}

/** Validates a raw (untyped) value as a WorkflowDSL. Runs before any network call. */
export function validateWorkflowDSL(input: unknown): ValidationResult {
  const result = workflowDSLSchema.safeParse(input);
  if (result.success) {
    return { valid: true, dsl: result.data };
  }
  return { valid: false, issues: formatIssues(result.error) };
}

/** Renders validation issues as a single actionable, field-specific message. */
export function formatValidationError(issues: readonly ValidationIssue[]): string {
  return issues.map((issue) => `${issue.path}: ${issue.message}`).join("\n");
}
