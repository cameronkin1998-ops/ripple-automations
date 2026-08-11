export const GHL_API_BASE_URL =
  process.env["GHL_API_BASE_URL"] ?? "https://backend.leadconnectorhq.com";

/** Max characters returned in a single tool response before truncation. */
export const CHARACTER_LIMIT = 25_000;

/** Default page size for list tools. */
export const DEFAULT_LIST_LIMIT = 25;

/** Hard cap: requests per second against the GHL internal API. */
export const RATE_LIMIT_REQUESTS_PER_SECOND = 5;

/** Backoff schedule (ms) applied to 429 / 5xx responses. */
export const RETRY_BACKOFF_MS = [1_000, 2_000, 4_000] as const;

export const MAX_RETRIES = RETRY_BACKOFF_MS.length;

/** Per-request timeout. */
export const REQUEST_TIMEOUT_MS = 30_000;

/** Proactively refresh tokens once this fraction of their lifetime has elapsed. */
export const TOKEN_REFRESH_THRESHOLD = 0.8;

/** How long a fetched location list stays fresh before re-fetching. */
export const LOCATION_CACHE_TTL_MS = 5 * 60 * 1000;

export const AUDIT_LOG_PATH = process.env["GHL_AUDIT_LOG_PATH"] ?? "./audit.jsonl";

export const ALLOWED_LOCATIONS_ENV = "GHL_ALLOWED_LOCATIONS";

/** HTTP header names that must never be logged verbatim. */
export const SENSITIVE_HEADERS = new Set([
  "authorization",
  "token-id",
  "cookie",
  "set-cookie",
]);
