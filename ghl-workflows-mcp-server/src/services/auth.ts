import { request as undiciRequest } from "undici";
import { GHL_API_BASE_URL, TOKEN_REFRESH_THRESHOLD } from "../constants.js";
import type { AuthStatus } from "../types.js";

const KEYCHAIN_SERVICE = "ghl-workflows-mcp-server";

export interface TokenStrategy {
  readonly name: string;
  /** Returns a valid access token, refreshing if needed. */
  getAccessToken(): Promise<string>;
  /** Forces a refresh on the next call. Invoked after a 401. */
  invalidate(): void;
  /** Reports cached-token state without forcing a network call unless never fetched. */
  getStatus(): Promise<AuthStatus>;
}

interface FetchedToken {
  readonly accessToken: string;
  readonly expiresInSeconds: number;
}

interface CachedAccessToken {
  readonly token: string;
  /** Absolute expiry, used only for status reporting. */
  readonly expiresAtMs: number;
  /** 80%-of-lifetime mark; once passed, the next getAccessToken() call refreshes proactively. */
  readonly refreshAtMs: number;
}

/** Strips anything token-shaped out of an error message before it can be logged. */
function redactError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.replace(/[A-Za-z0-9_-]{20,}/g, "[REDACTED]");
}

/**
 * Shared caching/proactive-refresh/single-flight logic for every strategy.
 * Concrete strategies only need to implement `fetchToken()`.
 */
abstract class BaseTokenStrategy implements TokenStrategy {
  abstract readonly name: string;

  private cached: CachedAccessToken | null = null;
  private inFlightRefresh: Promise<string> | null = null;
  private lastError: string | null = null;

  protected abstract fetchToken(): Promise<FetchedToken>;

  async getAccessToken(): Promise<string> {
    const cached = this.cached;
    if (cached && Date.now() < cached.refreshAtMs) {
      return cached.token;
    }
    return this.refresh();
  }

  invalidate(): void {
    this.cached = null;
  }

  async getStatus(): Promise<AuthStatus> {
    if (!this.cached) {
      try {
        await this.refresh();
      } catch (err) {
        this.lastError = redactError(err);
        return {
          strategyName: this.name,
          valid: false,
          expiresAt: null,
          secondsUntilExpiry: null,
        };
      }
    }
    const cached = this.cached;
    if (!cached) {
      return { strategyName: this.name, valid: false, expiresAt: null, secondsUntilExpiry: null };
    }
    const secondsUntilExpiry = Math.max(0, Math.round((cached.expiresAtMs - Date.now()) / 1000));
    return {
      strategyName: this.name,
      valid: secondsUntilExpiry > 0,
      expiresAt: new Date(cached.expiresAtMs).toISOString(),
      secondsUntilExpiry,
    };
  }

  private async refresh(): Promise<string> {
    if (this.inFlightRefresh) {
      return this.inFlightRefresh;
    }
    const promise = this.doRefresh();
    this.inFlightRefresh = promise;
    try {
      return await promise;
    } finally {
      this.inFlightRefresh = null;
    }
  }

  private async doRefresh(): Promise<string> {
    let fetched: FetchedToken;
    try {
      fetched = await this.fetchToken();
    } catch (err) {
      this.lastError = redactError(err);
      throw new Error(`[${this.name}] token refresh failed: ${this.lastError}`);
    }
    const now = Date.now();
    const lifetimeMs = fetched.expiresInSeconds * 1000;
    this.cached = {
      token: fetched.accessToken,
      expiresAtMs: now + lifetimeMs,
      refreshAtMs: now + lifetimeMs * TOKEN_REFRESH_THRESHOLD,
    };
    this.lastError = null;
    return fetched.accessToken;
  }
}

async function readKeychainSecret(account: string): Promise<string | null> {
  try {
    const keytar = (await import("keytar")).default;
    return await keytar.getPassword(KEYCHAIN_SERVICE, account);
  } catch (err) {
    process.stderr.write(
      `[auth] keychain unavailable (${redactError(err)}); falling back to environment variables.\n`,
    );
    return null;
  }
}

async function resolveSecret(account: string, envVar: string): Promise<string> {
  const fromKeychain = await readKeychainSecret(account);
  if (fromKeychain) {
    return fromKeychain;
  }
  const fromEnv = process.env[envVar];
  if (fromEnv) {
    return fromEnv;
  }
  throw new Error(
    `Missing credential "${account}". Set it in the OS keychain (service "${KEYCHAIN_SERVICE}") ` +
      `or via the ${envVar} environment variable.`,
  );
}

/**
 * A. Preferred strategy if captures confirm GHL exposes a refresh-token
 * exchange endpoint. The endpoint path is not yet confirmed (blocked on
 * captures, §6) so it is configurable via GHL_TOKEN_REFRESH_URL.
 */
export class RefreshTokenStrategy extends BaseTokenStrategy {
  readonly name = "refresh_token";

  constructor(
    private readonly tokenUrl: string = process.env["GHL_TOKEN_REFRESH_URL"] ??
      `${GHL_API_BASE_URL}/oauth/token`,
  ) {
    super();
  }

  protected async fetchToken(): Promise<FetchedToken> {
    const refreshToken = await resolveSecret("refresh_token", "GHL_REFRESH_TOKEN");
    const res = await undiciRequest(this.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ grant_type: "refresh_token", refresh_token: refreshToken }),
    });
    const body = (await res.body.json()) as {
      access_token?: string;
      expires_in?: number;
    };
    if (res.statusCode >= 400 || !body.access_token || !body.expires_in) {
      throw new Error(`refresh token exchange returned HTTP ${res.statusCode}`);
    }
    return { accessToken: body.access_token, expiresInSeconds: body.expires_in };
  }
}

/**
 * B. Likely strategy — GHL has historically used Firebase auth. Uses
 * Firebase's public, documented securetoken.googleapis.com endpoint (not a
 * reverse-engineered GHL endpoint) to mint a fresh access token from a
 * stored Firebase refresh token.
 */
export class FirebaseTokenStrategy extends BaseTokenStrategy {
  readonly name = "firebase";

  private static readonly SECURE_TOKEN_URL = "https://securetoken.googleapis.com/v1/token";

  protected async fetchToken(): Promise<FetchedToken> {
    const apiKey = await resolveSecret("firebase_api_key", "GHL_FIREBASE_API_KEY");
    const refreshToken = await resolveSecret("firebase_refresh_token", "GHL_FIREBASE_REFRESH_TOKEN");

    const url = new URL(FirebaseTokenStrategy.SECURE_TOKEN_URL);
    url.searchParams.set("key", apiKey);

    const res = await undiciRequest(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      }).toString(),
    });
    const body = (await res.body.json()) as {
      access_token?: string;
      expires_in?: string;
    };
    if (res.statusCode >= 400 || !body.access_token || !body.expires_in) {
      throw new Error(`Firebase secure-token exchange returned HTTP ${res.statusCode}`);
    }
    return { accessToken: body.access_token, expiresInSeconds: Number(body.expires_in) };
  }
}

// Playwright is not a project dependency yet (added only once this strategy
// proves necessary, per the spec). These are narrow structural types for just
// the surface this strategy calls, so the dynamic import below never needs
// playwright's own type declarations to be present at compile time.
interface PlaywrightRequest {
  headers(): Record<string, string>;
}
interface PlaywrightPage {
  on(event: "request", listener: (request: PlaywrightRequest) => void): void;
  goto(url: string): Promise<unknown>;
  fill(selector: string, value: string): Promise<void>;
  click(selector: string): Promise<void>;
  waitForSelector(selector: string, options?: { timeout?: number }): Promise<unknown>;
  waitForFunction(fn: () => boolean, options?: { timeout?: number }): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
  evaluate<T>(fn: () => T): Promise<T>;
}
interface PlaywrightContext {
  newPage(): Promise<PlaywrightPage>;
}
interface PlaywrightBrowser {
  newContext(): Promise<PlaywrightContext>;
  close(): Promise<void>;
}
interface PlaywrightModule {
  chromium: {
    launch(options: { headless: boolean }): Promise<PlaywrightBrowser>;
  };
}

/**
 * C. Fallback. Slow and fragile — only used when A and B are unavailable.
 * Playwright is an optional dependency: it is dynamically imported so the
 * server doesn't pay for it unless this strategy is actually selected.
 */
export class HeadlessLoginStrategy extends BaseTokenStrategy {
  readonly name = "headless_login";

  protected async fetchToken(): Promise<FetchedToken> {
    const email = process.env["GHL_LOGIN_EMAIL"];
    const password = process.env["GHL_LOGIN_PASSWORD"];
    if (!email || !password) {
      throw new Error(
        "HeadlessLoginStrategy requires GHL_LOGIN_EMAIL and GHL_LOGIN_PASSWORD to be set.",
      );
    }

    const playwrightModuleName = "playwright";
    let playwright: PlaywrightModule;
    try {
      playwright = (await import(playwrightModuleName)) as PlaywrightModule;
    } catch {
      throw new Error(
        "HeadlessLoginStrategy requires the optional 'playwright' package. " +
          "Install it with: npm install playwright",
      );
    }

    const browser = await playwright.chromium.launch({ headless: true });
    try {
      const context = await browser.newContext();
      const page = await context.newPage();

      let capturedToken: string | null = null;
      page.on("request", (req) => {
        const auth = req.headers()["authorization"];
        if (auth?.startsWith("Bearer ")) {
          capturedToken = auth.slice("Bearer ".length);
        }
      });

      await page.goto("https://app.gohighlevel.com/");
      await page.fill('input[type="email"]', email);
      await page.fill('input[type="password"]', password);
      await page.click('button[type="submit"]');

      const twoFactorSelector = 'input[name="code"], [data-testid="2fa-input"]';
      const result = await Promise.race([
        page.waitForSelector(twoFactorSelector, { timeout: 10_000 }).then(() => "2fa" as const),
        page
          .waitForFunction(() => window.localStorage.length > 0, { timeout: 20_000 })
          .then(() => "loaded" as const)
          .catch(() => "timeout" as const),
      ]);

      if (result === "2fa") {
        throw new Error(
          "GHL login requires a 2FA code. HeadlessLoginStrategy cannot complete an " +
            "interactive 2FA challenge — configure RefreshTokenStrategy or FirebaseTokenStrategy instead, " +
            "or complete login manually and use a captured refresh credential.",
        );
      }

      await page.waitForTimeout(2_000);

      const localStorageToken = await page.evaluate(() => {
        for (let i = 0; i < window.localStorage.length; i++) {
          const key = window.localStorage.key(i);
          if (!key) continue;
          if (/token/i.test(key)) {
            return window.localStorage.getItem(key);
          }
        }
        return null;
      });

      const token = capturedToken ?? localStorageToken;
      if (!token) {
        throw new Error(
          "Login appeared to succeed but no bearer token could be extracted from " +
            "intercepted requests or local storage. GHL's app shape may have changed.",
        );
      }

      // GHL's app tokens are short-lived (§3). Without a captured expiry claim,
      // assume the conservative documented lower bound so proactive refresh stays safe.
      return { accessToken: token, expiresInSeconds: 55 * 60 };
    } finally {
      await browser.close();
    }
  }
}

export type TokenStrategyName = "refresh_token" | "firebase" | "headless_login";

export function createTokenStrategy(
  name: string = process.env["GHL_TOKEN_STRATEGY"] ?? "refresh_token",
): TokenStrategy {
  switch (name as TokenStrategyName) {
    case "refresh_token":
      return new RefreshTokenStrategy();
    case "firebase":
      return new FirebaseTokenStrategy();
    case "headless_login":
      return new HeadlessLoginStrategy();
    default:
      throw new Error(
        `Unknown GHL_TOKEN_STRATEGY "${name}". Expected one of: refresh_token, firebase, headless_login.`,
      );
  }
}
