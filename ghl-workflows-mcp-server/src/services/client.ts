import { randomUUID } from "node:crypto";
import { request as undiciRequest } from "undici";
import {
  GHL_API_BASE_URL,
  MAX_RETRIES,
  RATE_LIMIT_REQUESTS_PER_SECOND,
  REQUEST_TIMEOUT_MS,
  RETRY_BACKOFF_MS,
  SENSITIVE_HEADERS,
} from "../constants.js";
import { GHLRequestError } from "../types.js";
import type { TokenStrategy } from "./auth.js";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Fixed-window-of-N rate limiter. Keeps the timestamps of the last N
 * admitted requests; the (K)th request is gated on the (K-N)th having
 * happened at least 1000ms ago. Because that pair is always >=1000ms
 * apart, no rolling 1000ms window can ever contain more than N requests —
 * this holds regardless of clock jitter, since setTimeout never fires
 * early. Callers are serialized through a promise chain so concurrent
 * bursts (e.g. 20 rapid tool calls) queue in order instead of racing each
 * other for the same slot.
 */
class RateLimiter {
  private readonly timestamps: number[] = [];
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly maxPerSecond: number) {}

  acquire(): Promise<void> {
    const next = this.queue.then(() => this.waitForSlot());
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async waitForSlot(): Promise<void> {
    if (this.timestamps.length >= this.maxPerSecond) {
      const oldest = this.timestamps[0]!;
      const waitMs = oldest + 1000 - Date.now();
      if (waitMs > 0) {
        await sleep(waitMs);
      }
      this.timestamps.shift();
    }
    this.timestamps.push(Date.now());
  }
}

/** Redacts sensitive headers before anything touches a log line. */
function redactHeaders(headers: Record<string, string>): Record<string, string> {
  const redacted: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    redacted[key] = SENSITIVE_HEADERS.has(key.toLowerCase()) ? "[REDACTED]" : value;
  }
  return redacted;
}

/** All server logging goes to stderr — stdout is reserved for MCP JSON-RPC. */
function logToStderr(entry: Record<string, unknown>): void {
  process.stderr.write(`${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`);
}

export interface GHLRequestOptions {
  readonly method: "GET" | "POST" | "PUT" | "DELETE" | "PATCH";
  /** Path relative to the API base URL, e.g. "/workflows/abc123". */
  readonly path: string;
  readonly headers?: Record<string, string>;
  readonly body?: unknown;
}

export class GHLHttpClient {
  private readonly limiter = new RateLimiter(RATE_LIMIT_REQUESTS_PER_SECOND);

  constructor(
    private readonly tokenStrategy: TokenStrategy,
    private readonly baseUrl: string = GHL_API_BASE_URL,
  ) {}

  async request<T>(options: GHLRequestOptions): Promise<T> {
    let retryCount = 0;
    let usedUnauthorizedRetry = false;

    for (;;) {
      await this.limiter.acquire();

      const requestId = randomUUID();
      const token = await this.tokenStrategy.getAccessToken();
      const headers: Record<string, string> = {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
        "x-request-id": requestId,
        ...options.headers,
      };

      let statusCode: number;
      let bodyText: string;
      try {
        const res = await undiciRequest(new URL(options.path, this.baseUrl), {
          method: options.method,
          headers,
          ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        statusCode = res.statusCode;
        bodyText = await res.body.text();
      } catch (err) {
        logToStderr({
          requestId,
          method: options.method,
          path: options.path,
          headers: redactHeaders(headers),
          error: err instanceof Error ? err.message : String(err),
        });
        throw new GHLRequestError(
          `Request to ${options.path} failed: ${err instanceof Error ? err.message : String(err)}`,
          null,
          requestId,
        );
      }

      logToStderr({
        requestId,
        method: options.method,
        path: options.path,
        headers: redactHeaders(headers),
        status: statusCode,
      });

      if (statusCode === 401 && !usedUnauthorizedRetry) {
        usedUnauthorizedRetry = true;
        this.tokenStrategy.invalidate();
        continue;
      }
      if (statusCode === 401) {
        throw new GHLRequestError(
          `Unauthorized after token refresh retry on ${options.path}. Credentials may be invalid or revoked.`,
          401,
          requestId,
        );
      }

      if ((statusCode === 429 || statusCode >= 500) && retryCount < MAX_RETRIES) {
        await sleep(RETRY_BACKOFF_MS[retryCount]!);
        retryCount++;
        continue;
      }

      if (statusCode >= 400) {
        throw new GHLRequestError(
          `GHL API returned ${statusCode} for ${options.method} ${options.path}: ${bodyText.slice(0, 500)}`,
          statusCode,
          requestId,
        );
      }

      if (bodyText.length === 0) {
        return undefined as T;
      }
      return JSON.parse(bodyText) as T;
    }
  }
}
