import { z } from "zod";

/** Shared input field for every write tool. Default-safe, not default-live (§9.1). */
export const dryRunField = z
  .boolean()
  .default(true)
  .describe(
    "If true (default), returns the compiled payload and target location without sending " +
      "the request. Pass false explicitly to execute the write.",
  );

export interface DryRunPreview<TPayload> {
  readonly dry_run: true;
  readonly would_execute: true;
  readonly target_location_id: string;
  readonly payload: TPayload;
}

export interface DryRunOutcome<TResult> {
  readonly dry_run: false;
  readonly result: TResult;
}

export type DryRunAware<TPayload, TResult> = DryRunPreview<TPayload> | DryRunOutcome<TResult>;

export interface WithDryRunParams<TPayload, TResult> {
  readonly dryRun: boolean;
  readonly locationId: string;
  readonly buildPayload: () => TPayload | Promise<TPayload>;
  readonly execute: (payload: TPayload) => Promise<TResult>;
}

/**
 * Wraps a write operation so the payload is always built, but only sent
 * when the caller explicitly passes dry_run: false. Every write tool in
 * Phase 2 routes through this rather than reimplementing the guard.
 */
export async function withDryRun<TPayload, TResult>(
  params: WithDryRunParams<TPayload, TResult>,
): Promise<DryRunAware<TPayload, TResult>> {
  const payload = await params.buildPayload();

  if (params.dryRun) {
    return {
      dry_run: true,
      would_execute: true,
      target_location_id: params.locationId,
      payload,
    };
  }

  const result = await params.execute(payload);
  return { dry_run: false, result };
}
