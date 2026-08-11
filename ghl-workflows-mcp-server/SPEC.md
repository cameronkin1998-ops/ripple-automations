# GHL Workflows MCP Server — Build Specification

**Target implementer:** Claude Code
**Server name:** `ghl-workflows-mcp-server`
**Stack:** TypeScript, MCP TypeScript SDK, stdio transport
**Status:** Ready to build except §6 (Payload Compiler), which is blocked pending HAR captures.

---

## 1. Purpose

Give an LLM client the ability to author, deploy, clone, and manage GoHighLevel
workflows across many sub-accounts (locations) from natural language, by driving
GHL's internal application API.

### Why internal API

GHL's public v2 API exposes only:

- `GET /workflows/` — list workflows for a location (read-only)
- `POST /contacts/{contactId}/workflow/{workflowId}` — enroll a contact

There is no public create/update/delete for workflows. The GHL web application
performs those operations against undocumented internal endpoints. This server
replicates those calls.

### Explicit risk acknowledgement

The implementer must not paper over these. They shape the design.

1. **Undocumented and unstable.** Payload shapes can change without notice or
   versioning. The server must fail loudly and specifically, never silently.
2. **Terms of service.** Automated access to internal endpoints may conflict with
   the operator's GHL agreement. This is the operator's decision, already made.
3. **Account risk.** High request volume against internal endpoints can get an
   agency flagged. Rate limiting is mandatory, not optional (§8).
4. **Schema drift is the expected failure mode.** Build the response validator
   (§6.3) as a first-class component, not an afterthought.

---

## 2. Architecture

```
MCP client (Claude)
        │  stdio / JSON-RPC
        ▼
┌───────────────────────────────────────┐
│  ghl-workflows-mcp-server             │
│                                       │
│  tools/         MCP tool surface (§7) │
│  dsl/           Workflow DSL (§5)     │
│  compiler/      DSL → GHL payload (§6)│  ← BLOCKED on captures
│  services/                            │
│    auth.ts      Token manager (§3)    │
│    locations.ts Location resolver (§4)│
│    client.ts    HTTP client (§8)      │
│  safety/        Dry-run + guards (§9) │
└───────────────────────────────────────┘
        │  HTTPS
        ▼
  GHL internal API (backend.leadconnectorhq.com)
```

Design rule throughout: **the compiler is the only module that knows GHL's wire
format.** Everything else speaks the DSL or speaks generic HTTP. When GHL changes
their payload shape, exactly one module needs editing.

---

## 3. Token Manager (`services/auth.ts`)

The single hardest part. GHL's app session uses a short-lived bearer token
(typically under one hour). A statically pasted token is useless within the hour,
so the server must refresh headlessly.

### 3.1 Strategy interface

Implement behind an interface so the mechanism can be swapped once captures
confirm which one applies:

```typescript
interface TokenStrategy {
  readonly name: string;
  getAccessToken(): Promise<string>;   // returns valid token, refreshing if needed
  invalidate(): void;                  // force refresh on next call (after a 401)
}
```

### 3.2 Implementations to build

**A. `RefreshTokenStrategy` (preferred if captures show a refresh endpoint)**
- Stores a long-lived refresh credential in the OS keychain (`keytar`), never
  in a file, never in the repo.
- Exchanges for an access token; caches in memory with expiry.
- Refreshes proactively at 80% of token lifetime, not on expiry.

**B. `FirebaseTokenStrategy` (likely — GHL has historically used Firebase auth)**
- If captures show a Firebase-issued JWT, use the Firebase secure-token endpoint
  with a stored refresh token to mint new access tokens.
- Same caching and proactive-refresh rules as A.

**C. `HeadlessLoginStrategy` (fallback)**
- Playwright, headless, logs in with stored credentials, extracts the token from
  local storage or an intercepted request.
- Slow and fragile. Use only if A and B are unavailable.
- Must handle 2FA explicitly: if a 2FA challenge appears, fail with a clear
  actionable error rather than hanging.

### 3.3 Requirements

- Never log a token value. Redact in all error paths.
- Single-flight refresh: concurrent calls during a refresh await one promise; do
  not fire N refreshes.
- On any 401, call `invalidate()` and retry the request **exactly once**. A second
  401 is a hard error — do not loop.
- Credentials come from env vars or keychain only. Fail on startup with a clear
  message if absent.

---

## 4. Location Resolver (`services/locations.ts`)

Operators think in sub-account names, not 24-character IDs.

- `resolveLocation(nameOrId: string): Promise<Location>`
- Exact ID match short-circuits.
- Otherwise case-insensitive fuzzy name match across the agency's locations.
- **Ambiguity is an error, never a guess.** If two locations match, return an
  error listing the candidates with their IDs. Writing a workflow into the wrong
  client's sub-account is the worst realistic failure of this server.
- Cache the location list for 5 minutes.

---

## 5. Workflow DSL (`dsl/`)

A stable, human-authorable intermediate representation. The LLM writes DSL; the
compiler turns DSL into GHL payloads. This decoupling is what makes the server
survive GHL schema changes.

### 5.1 Shape

```typescript
type WorkflowDSL = {
  name: string;
  status: "draft" | "published";
  trigger: Trigger;
  steps: Step[];
};

type Trigger =
  | { type: "form_submitted"; formId?: string; formName?: string }
  | { type: "tag_added"; tag: string }
  | { type: "opportunity_stage_changed"; pipeline: string; stage: string }
  | { type: "appointment_booked"; calendarId?: string }
  | { type: "contact_created" }
  | { type: "inbound_webhook" }
  | { type: "birthday" };

type Step =
  | { type: "send_email"; subject: string; body: string; fromName?: string }
  | { type: "send_sms"; body: string }
  | { type: "wait"; duration: string }          // "2h", "3d", "15m"
  | { type: "add_tag"; tag: string }
  | { type: "remove_tag"; tag: string }
  | { type: "update_field"; field: string; value: string }
  | { type: "create_opportunity"; pipeline: string; stage: string; value?: number }
  | { type: "webhook"; url: string; method: "GET" | "POST"; body?: object }
  | { type: "if_else"; condition: Condition; then: Step[]; else: Step[] }
  | { type: "goal"; condition: Condition; then: Step[] };
```

### 5.2 Rules

- Zod schema for the whole DSL, `.strict()`, exported for reuse.
- Validation runs before any network call.
- Start with this step set. It covers the large majority of real agency
  workflows. Additional step types get added only after their payload shape is
  captured — do not invent them.
- Wait durations parse from a compact string; reject anything ambiguous.

---

## 6. Payload Compiler (`compiler/`) — ⛔ BLOCKED

**Do not implement this module speculatively. Do not guess GHL's payload shape.**
A plausible-looking guess that silently creates malformed workflows in live client
sub-accounts is far worse than an unimplemented module.

### 6.1 Required inputs (from the operator)

Five cURL captures from DevTools → Network → Fetch/XHR, token values scrubbed:

1. Save a minimal workflow (one trigger, one action)
2. Append a second action to an existing workflow
3. Add an if/else branch
4. Publish a workflow
5. Delete a workflow

These yield: the create call, the step-append shape, branch nesting structure,
the publish toggle, and the delete route. Also needed: the full request header
set (`Authorization`, `version`, `channel`, `source`, and any `token-id`-style
headers), plus the base host actually in use.

### 6.2 Build once captures land

- `compile(dsl: WorkflowDSL): GHLWorkflowPayload`
- `decompile(payload: GHLWorkflowPayload): WorkflowDSL` — needed for read, clone,
  and update. Round-trip test: `decompile(compile(x))` deep-equals `x`.
- Keep all GHL-specific field names, magic strings, and enum values in a single
  `compiler/ghl-schema.ts` constants file.

### 6.3 Response validator

Every response from a write parses through a Zod schema of the expected shape.
On mismatch, throw a `SchemaDriftError` naming the exact field that changed. This
is the early-warning system for GHL shipping a change — treat it as core, not
diagnostic.

---

## 7. MCP Tool Surface (`tools/`)

Register with `server.registerTool()`. Every tool: `title`, `description`,
Zod `inputSchema` with `.strict()`, and `annotations`. Every list tool supports
`limit` (default 25) and `offset`, and returns `has_more` / `next_offset`.
All tools support `response_format: "markdown" | "json"`, default markdown.

| Tool | Purpose | readOnly | destructive | idempotent |
|---|---|---|---|---|
| `ghl_auth_status` | Token validity, expiry, active strategy | ✅ | ❌ | ✅ |
| `ghl_list_locations` | Sub-accounts with names + IDs | ✅ | ❌ | ✅ |
| `ghl_list_workflows` | Workflows in a location | ✅ | ❌ | ✅ |
| `ghl_get_workflow` | Full workflow, returned as DSL | ✅ | ❌ | ✅ |
| `ghl_validate_workflow` | Lint DSL, no network call | ✅ | ❌ | ✅ |
| `ghl_create_workflow` | Create from DSL | ❌ | ❌ | ❌ |
| `ghl_update_workflow` | Replace existing from DSL | ❌ | ❌ | ❌ |
| `ghl_clone_workflow` | Copy workflow across locations | ❌ | ❌ | ❌ |
| `ghl_publish_workflow` | Draft → published | ❌ | ❌ | ✅ |
| `ghl_delete_workflow` | Delete | ❌ | ✅ | ✅ |

Notes:

- `ghl_get_workflow` returns **DSL, not raw GHL JSON**. Raw payloads are verbose
  and burn client context for no benefit.
- `ghl_clone_workflow` is the highest-value tool for a multi-sub-account agency:
  build once, deploy everywhere. Prioritize it right after create.
- Error messages must be actionable and name the next step. Not
  `Error: 400 Bad Request` but `Workflow rejected: trigger type 'tag_added'
  requires a 'tag' field. Add it and retry.`

---

## 8. HTTP Client (`services/client.ts`)

- Centralized. No tool makes a raw `fetch` call.
- Injects auth headers via the token strategy on every request.
- **Rate limit: max 5 requests/second, hard cap.** Token-bucket, queued.
- Exponential backoff on 429 and 5xx: 1s, 2s, 4s, then fail. Max 3 retries.
- 30-second timeout on all requests.
- Request-ID logging to stderr (never stdout — this is a stdio server).
- Redact `Authorization` and any credential-bearing header from all logs.

---

## 9. Safety Layer (`safety/`)

Non-negotiable given that this writes to live client sub-accounts.

1. **Dry-run on every write tool.** `dry_run: boolean`, **default `true`**.
   Returns the compiled payload and target location without sending. The caller
   must explicitly pass `dry_run: false` to execute. Default-safe, not
   default-live.
2. **Location allowlist.** Env var `GHL_ALLOWED_LOCATIONS` (comma-separated IDs).
   If set, writes to any location outside it are refused. Strongly recommended
   during initial rollout — point it at one test sub-account.
3. **Confirmation token on delete.** `ghl_delete_workflow` requires the exact
   workflow name passed in a `confirm_name` field matching the fetched name.
4. **Write audit log.** Append-only JSONL: timestamp, tool, location ID,
   workflow ID/name, dry-run flag, outcome. This is the recovery record when
   something goes wrong at 2am.

---

## 10. Project Structure

```
ghl-workflows-mcp-server/
├── package.json
├── tsconfig.json          # strict: true
├── .env.example
├── README.md
├── src/
│   ├── index.ts           # McpServer init, stdio transport
│   ├── constants.ts       # base URLs, CHARACTER_LIMIT, rate limits
│   ├── types.ts
│   ├── dsl/
│   │   ├── schema.ts      # Zod DSL schemas
│   │   └── validate.ts
│   ├── compiler/
│   │   ├── compile.ts     # ⛔ blocked
│   │   ├── decompile.ts   # ⛔ blocked
│   │   ├── ghl-schema.ts  # ⛔ blocked — all GHL magic strings
│   │   └── validate-response.ts
│   ├── services/
│   │   ├── auth.ts
│   │   ├── client.ts
│   │   └── locations.ts
│   ├── safety/
│   │   ├── dryrun.ts
│   │   ├── allowlist.ts
│   │   └── audit.ts
│   └── tools/
│       ├── read.ts
│       ├── write.ts
│       └── index.ts
└── dist/
```

Dependencies: `@modelcontextprotocol/sdk`, `zod`, `keytar`, `undici`.
Add `playwright` only if `HeadlessLoginStrategy` proves necessary.

---

## 11. Build Order

**Phase 1 — buildable now, no captures needed**
1. Project scaffold, tsconfig strict, package.json, build script
2. `constants.ts`, `types.ts`
3. DSL schemas + validator (§5)
4. HTTP client with rate limiting and backoff (§8)
5. Token manager interface + all three strategies behind it (§3)
6. Location resolver (§4)
7. Safety layer: dry-run, allowlist, audit log (§9)
8. `ghl_auth_status`, `ghl_list_locations`, `ghl_validate_workflow` — these three
   work with zero knowledge of the workflow payload format and prove auth end to
   end
9. `npm run build` green; verify in MCP Inspector

**Phase 2 — after captures land**
10. `compiler/ghl-schema.ts` from the captured payloads
11. `compile` / `decompile` + round-trip tests
12. Response validator
13. Remaining seven tools
14. End-to-end test against one throwaway sub-account with the allowlist set

Phase 1 is roughly 70% of the work and is entirely unblocked. Start there.

---

## 12. Definition of Done (Phase 1)

- [ ] `npm run build` completes with zero errors, strict mode on
- [ ] No `any` types anywhere
- [ ] Server starts over stdio and responds in MCP Inspector
- [ ] `ghl_auth_status` returns a valid token and correct expiry
- [ ] `ghl_list_locations` returns real sub-accounts by name
- [ ] `ghl_validate_workflow` accepts a valid DSL and rejects a malformed one
      with a field-specific message
- [ ] No token value appears in any log output
- [ ] Rate limiter verified: 20 rapid calls do not exceed 5/sec
- [ ] Audit log written on every write attempt including dry runs

---

## Appendix A — Capture Protocol

On a desktop browser, logged into GHL:

1. Open a sub-account. DevTools (`Cmd+Opt+I` / `F12`) → **Network** → filter **Fetch/XHR**
2. Clear the log
3. Build a deliberately minimal workflow: one trigger, one action. Save.
4. Find the POST/PUT that fires on save. Right-click → **Copy as cURL**
5. Repeat for: append action, add if/else branch, publish, delete
6. Check **Application → Local Storage** for anything refresh-token shaped —
   this determines which token strategy applies
7. **Scrub every token value before sharing.** Header names and request structure
   are what matter; live credentials must not leave the machine.
