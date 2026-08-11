# ghl-workflows-mcp-server

MCP server for authoring, deploying, cloning, and managing GoHighLevel
workflows across sub-accounts, by driving GHL's internal application API.
See `SPEC.md` (build specification) for full design rationale.

## Status: Phase 1 complete, Phase 2 blocked

Phase 1 (infrastructure — auth, HTTP client, DSL, location resolution, safety
layer, and three read-only tools) is implemented and builds clean.

**Phase 2 (the payload compiler and the seven write tools) is not
implemented.** It requires five cURL captures of GHL's internal workflow
endpoints (create, append-step, branch, publish, delete) — see Appendix A of
the spec. Guessing that payload shape would risk silently creating malformed
workflows in live client sub-accounts, so it's intentionally left undone
until those captures land.

## Setup

```bash
npm install
cp .env.example .env   # fill in credentials
npm run build
```

## Configuration

See `.env.example` for the full list. At minimum you need:

- `GHL_AGENCY_ID` — required at startup.
- `GHL_TOKEN_STRATEGY` — `refresh_token` (default), `firebase`, or `headless_login`.
- Credentials for whichever strategy you select (see §3 of the spec). Prefer
  the OS keychain over env vars where possible — the server reads
  `keytar`-backed secrets first, falling back to environment variables.
- `GHL_ALLOWED_LOCATIONS` — comma-separated location IDs. Strongly
  recommended during initial rollout; writes to any other location are
  refused once Phase 2 tools exist.

## Running

```bash
npm run build
npm start                 # runs dist/index.js over stdio
npm run inspector          # launch MCP Inspector against the built server
```

## Tools implemented (Phase 1)

| Tool | Purpose |
|---|---|
| `ghl_auth_status` | Token validity, expiry, active strategy |
| `ghl_list_locations` | Sub-accounts with names + IDs |
| `ghl_validate_workflow` | Lint a workflow DSL document, no network call |

The remaining seven tools (`ghl_get_workflow`, `ghl_create_workflow`,
`ghl_update_workflow`, `ghl_clone_workflow`, `ghl_publish_workflow`,
`ghl_delete_workflow`) depend on `compiler/` and are Phase 2.

## Project layout

```
src/
  index.ts           McpServer init, stdio transport
  constants.ts        base URLs, rate limits, timeouts
  types.ts             shared types and error classes
  dsl/                 Workflow DSL — Zod schema + validator
  compiler/            ⛔ not implemented (blocked on captures)
  services/
    auth.ts            TokenStrategy interface + 3 implementations
    client.ts           rate-limited, retrying HTTP client
    locations.ts         location resolver (fuzzy match + cache)
  safety/
    dryrun.ts            default-safe write wrapper
    allowlist.ts          location allowlist guard
    audit.ts               append-only JSONL write audit log
  tools/
    read.ts               the three Phase 1 tools
    index.ts               tool registration
```

## Notes on the auth strategies

The exact GHL token-refresh endpoint shape is unconfirmed (like the
compiler, it depends on captures — see Appendix A, step 6: check
Application → Local Storage for anything refresh-token shaped). All three
strategies are implemented behind the common `TokenStrategy` interface so
whichever one captures confirm can be selected via `GHL_TOKEN_STRATEGY`
without touching calling code:

- `RefreshTokenStrategy` — posts to a configurable `GHL_TOKEN_REFRESH_URL`
  (defaults to `<base>/oauth/token`, adjust once confirmed).
- `FirebaseTokenStrategy` — uses Firebase's public, documented
  `securetoken.googleapis.com` endpoint.
- `HeadlessLoginStrategy` — Playwright-based fallback. Playwright is not a
  hard dependency; install it (`npm install playwright`) only if this
  strategy is actually needed. Fails with a clear, actionable error on a
  2FA challenge rather than hanging.

## Safety layer

- Every future write tool defaults to `dry_run: true` — the caller must
  explicitly pass `dry_run: false` to execute.
- `GHL_ALLOWED_LOCATIONS`, if set, refuses writes outside the listed
  location IDs.
- Every write attempt (including dry runs) is appended to the JSONL audit
  log at `GHL_AUDIT_LOG_PATH` (default `./audit.jsonl`).
