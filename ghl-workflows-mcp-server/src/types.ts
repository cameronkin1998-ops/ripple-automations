/** A GHL sub-account ("location"). */
export interface Location {
  readonly id: string;
  readonly name: string;
}

/** Supported output formats for tool responses. */
export type ResponseFormat = "markdown" | "json";

/** Pagination input shared by every list tool. */
export interface PaginationInput {
  readonly limit: number;
  readonly offset: number;
}

/** Pagination metadata shared by every list tool's output. */
export interface PaginationOutput {
  readonly has_more: boolean;
  readonly next_offset: number | null;
}

export interface AuthStatus {
  readonly strategyName: string;
  readonly valid: boolean;
  readonly expiresAt: string | null;
  readonly secondsUntilExpiry: number | null;
}

/** One entry in the append-only write audit log. */
export interface AuditLogEntry {
  readonly timestamp: string;
  readonly tool: string;
  readonly locationId: string | null;
  readonly workflowId: string | null;
  readonly workflowName: string | null;
  readonly dryRun: boolean;
  readonly outcome: "success" | "failure" | "refused";
  readonly detail?: string;
}

/** Raised when a location name/ID given by the caller matches more than one location. */
export class AmbiguousLocationError extends Error {
  constructor(
    public readonly query: string,
    public readonly candidates: readonly Location[],
  ) {
    const list = candidates.map((c) => `  - ${c.name} (${c.id})`).join("\n");
    super(
      `Location query "${query}" matched ${candidates.length} locations. ` +
        `Specify the exact ID instead:\n${list}`,
    );
    this.name = "AmbiguousLocationError";
  }
}

/** Raised when a location name/ID given by the caller matches nothing. */
export class LocationNotFoundError extends Error {
  constructor(public readonly query: string) {
    super(`No location found matching "${query}". Run ghl_list_locations to see valid names/IDs.`);
    this.name = "LocationNotFoundError";
  }
}

/** Raised when a write targets a location outside GHL_ALLOWED_LOCATIONS. */
export class LocationNotAllowedError extends Error {
  constructor(
    public readonly locationId: string,
    public readonly allowed: readonly string[],
  ) {
    super(
      `Location "${locationId}" is not in the allowlist (GHL_ALLOWED_LOCATIONS). ` +
        `Allowed: ${allowed.join(", ") || "(none configured)"}.`,
    );
    this.name = "LocationNotAllowedError";
  }
}

/** Raised when an HTTP call to the GHL API fails after retries. */
export class GHLRequestError extends Error {
  constructor(
    message: string,
    public readonly status: number | null,
    public readonly requestId: string,
  ) {
    super(message);
    this.name = "GHLRequestError";
  }
}
