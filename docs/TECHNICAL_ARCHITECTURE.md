# HYDRA — Technical Architecture

| Field | Value |
|---|---|
| Document version | 1.0 |
| Date | 2026-12-15 |
| Status | Draft |
| Runtime | Cloudflare Workers (TypeScript) |
| Related | `DATABASE_SCHEMA.md`, `AGENT_ORCHESTRATION.md`, `SECURITY_AND_ACCESS_CONTROL.md` |

---

## 1. Overview

HYDRA is a single Cloudflare Worker that receives Telegram webhook updates, runs a deterministic research pipeline, optionally calls one LLM for narrative synthesis, validates the result, and replies via the Telegram Bot API. State lives in Cloudflare D1. Cron Triggers run daily maintenance jobs.

**MVP runs on the Workers Free plan** ($0 budget). The architecture avoids paid-only primitives (Queues, Durable Objects) until budget exists. See §13 for the scale-up path.

### Design goals

1. Cheap: free tier by default.
2. Private: allowlist-only.
3. Deterministic where it matters: all numbers computed in code.
4. Provider-agnostic: adapters behind stable interfaces.
5. Replayable: every run can be reconstructed from stored metadata.

### Non-goals

- Public website or dashboard.
- Trading/broker integration.
- Real-time streaming market data.
- Multi-region stateful sessions.

---

## 2. Stack

| Layer | Choice | Notes |
|---|---|---|
| Runtime | Cloudflare Workers | Free plan first; Paid ($5/mo) for Queues/CPU headroom |
| Language | TypeScript (strict) | Workers-compatible, no Node built-ins |
| Router | Hono (lightweight) | Webhook endpoint + health check |
| Storage | Cloudflare D1 (SQLite) | Users, runs, snapshots, audit, fund NAV |
| Cache | Cache API | Provider HTTP responses |
| Scheduling | Cron Triggers | Daily fund ingest, retention cleanup |
| Queue | **None in MVP** | `ctx.waitUntil` inline processing; Queues on Paid plan later |
| LLM | OpenRouter (primary), optional Gemini | Free-tier models, hard caps |
| Bot | Telegram Bot API | Webhook with secret token |
| Config | `wrangler.jsonc` vars + secrets | No secrets in source |
| Testing | Vitest + `@cloudflare/vitest-pool-workers` (Miniflare) | See `TESTING_STRATEGY.md` |

---

## 3. High-level diagram

```
                    ┌─────────────────────────────┐
Telegram ──HTTPS──▶ │  Cloudflare Worker (Hono)    │
  webhook           │  POST /webhook/telegram      │
                    │                             │
                    │ 1 verify secret header      │
                    │ 2 parse update / dedupe     │
                    │ 3 auth allowlist (D1)       │
                    │ 4 rate limit (D1)           │
                    │ 5 command router            │
                    │ 6 skill planner             │
                    │ 7 providers (parallel)      │
                    │ 8 deterministic analytics   │
                    │ 9 LLM synthesis (optional)  │
                    │10 validation / lint         │
                    │11 render + send reply       │
                    └──────┬───────┬───────┬──────┘
                           │       │       │
                 D1 ◀──────┘       │       └──────▶ Cache API
             (state, audit,        │              (provider responses)
              NAV, usage)          ▼
                          Provider APIs
                Yahoo · Frankfurter · CoinGecko · GDELT · OJK CSV
                           │
                           ▼
                   OpenRouter / Gemini
```

---

## 4. Request lifecycle

1. **Webhook auth** — reject unless `X-Telegram-Bot-Api-Secret-Token` matches `TELEGRAM_WEBHOOK_SECRET` (constant-time compare) and path contains the webhook secret segment.
2. **Ack fast** — validate update shape, return `200 OK` immediately, process in `ctx.waitUntil()` to stay inside Telegram's retry window.
3. **Dedupe** — insert `update_id` into `messages` unique index; ignore duplicates.
4. **Allowlist** — resolve `telegram_id` in `users`; unknown → generic denial + audit; `killswitch` on and not owner → refusal.
5. **Rate limit** — per-user sliding window (default 20 requests/hour, 100/day) via `usage_daily` + in-memory D1 counter.
6. **Router** — deterministic command parsing (`/research`, `/ta`, ...). Free-text → optional cheap intent classification (LLM call #1) with a strict JSON schema; fallback rule-based keyword matching when budget is exhausted.
7. **Skill planner** — map intent + asset class → skill(s) and providers (pure function).
8. **Data collection** — run providers in parallel (`Promise.allSettled`), each with timeout (8s), retry (1×), and cache.
9. **Analytics** — compute the fact sheet with pure functions (`indicators`, `returns`, `fund`, `fx`).
10. **Synthesis** — one LLM call (optional) with the fact sheet + strict output instructions; if unavailable, render the deterministic template.
11. **Validation** — banned phrases, numeric trace, citation check, length check. One repair attempt max; otherwise fall back to template.
12. **Render** — Telegram HTML, chunk ≤ 4096 chars, send via Bot API.
13. **Record** — `analysis_runs`, `skill_runs`, `provider_calls`, `usage_daily`, `audit_log`.

Target: ≤ 2 LLM calls per request in MVP.

---

## 5. Module layout

```
src/
├── index.ts                 # Worker entry, routes
├── config.ts                # env parsing, model routing
├── telegram/
│   ├── webhook.ts           # update parsing, dedupe
│   ├── client.ts            # sendMessage, chunking, retry
│   └── format.ts            # HTML escaping, message templates
├── auth/
│   ├── allowlist.ts
│   ├── permissions.ts
│   └── ratelimit.ts
├── router/
│   ├── commands.ts          # deterministic /commands
│   └── intent.ts            # optional LLM classifier + fallback
├── skills/
│   ├── stock-research.ts
│   ├── fx-research.ts
│   ├── fund-research.ts
│   ├── crypto-research.ts
│   ├── technical-analysis.ts
│   ├── news-intelligence.ts
│   └── research-validation.ts
├── providers/
│   ├── types.ts             # DataEnvelope, Provider interface
│   ├── registry.ts          # asset → ordered providers
│   ├── http.ts              # fetch w/ timeout, retry, cache, allowlist
│   ├── yahoo.ts
│   ├── frankfurter.ts
│   ├── coingecko.ts
│   ├── gdelt.ts
│   └── fund-csv.ts          # importer, not a live API
├── analytics/
│   ├── indicators.ts        # SMA, EMA, RSI, MACD, BB, ATR, S/R
│   ├── returns.ts
│   ├── fx.ts
│   └── fund.ts
├── llm/
│   ├── gateway.ts           # OpenRouter + Gemini, routing, retries
│   ├── prompts.ts           # versioned prompt templates
│   └── budget.ts            # cost ledger, caps
├── validation/
│   ├── linter.ts            # banned phrases
│   ├── numeric-trace.ts
│   └── citations.ts
├── db/
│   ├── client.ts
│   └── repositories/        # users, runs, snapshots, usage, audit
├── jobs/
│   ├── fund-ingest.ts       # cron
│   └── retention.ts         # cron
└── lib/
    ├── time.ts
    ├── result.ts
    └── logger.ts
```

Rules: `analytics/*` and `validation/*` are pure and cannot import `providers/*` or `llm/*`. Skills may import providers, analytics, validation, and db repositories.

---

## 6. Provider adapter framework

```ts
interface Provider<T> {
  id: string;                       // 'yahoo', 'frankfurter', ...
  assets: AssetClass[];
  capabilities: Capability[];       // 'quote' | 'ohlcv' | 'news' | 'macro' | 'fund-nav'
  baseUrls: string[];              // hard allowlist for SSRF protection
  fetch(req: ProviderRequest, ctx: ProviderContext): Promise<DataEnvelope<T>>;
}
```

- **Registry** maps `(assetClass, capability)` → ordered providers (primary, fallbacks).
- **HTTP layer** enforces: URL host must be in `baseUrls`; timeout 8s; retry once on 5xx/429 with jitter; Cache API keyed by URL + params (TTL per capability: quote 5 min, OHLCV 15 min, news 10 min, FX daily 6h, fund NAV 24h).
- **Normalization** happens inside each adapter; skills never see raw provider JSON.
- **Failure policy**: a failed provider returns an `ErrorEnvelope`; the skill continues with remaining data and records a limitation.

Freshness rules:

| Capability | live | delayed | stale |
|---|---|---|---|
| Quote | ≤ 5 min | ≤ 20 min | > 20 min |
| EOD OHLCV | last trading close | – | older than 3 trading days |
| FX reference | today | – | > 1 day |
| News | ≤ 24 h | – | > 3 days |
| Fund NAV | ≤ 3 business days | – | > 3 business days |

---

## 7. Skills runtime

Skills are TypeScript modules plus versioned prompt fragments stored in `llm/prompts.ts`. They are **not** OpenCode skills. OpenCode's `SKILL.md` mechanism is used only during development (e.g., a `hydra-dev` skill explaining repo conventions). This separation is deliberate: Worker runtime code cannot load files from `.opencode/skills`, and OpenCode discovery is not available inside Cloudflare Workers.

Execution: planner returns `SkillPlan { skills: SkillId[], providers: ProviderId[] }`; the executor runs data collection once and passes a shared `FactSheetBuilder` to each skill to avoid duplicate fetches.

---

## 8. LLM gateway

```ts
interface LlmGateway {
  route(task: 'intent' | 'synthesis' | 'repair'): ModelRoute;   // from env
  complete(route: ModelRoute, req: LlmRequest): Promise<LlmResult>;
}
```

- **Providers**: `openrouter` (default) and `gemini` (optional fallback). Both use the OpenAI-compatible chat completions shape where possible; Gemini uses its own adapter.
- **Model routing via env** (no code change):
  - `LLM_INTENT_MODEL` (cheap/fast)
  - `LLM_SYNTH_MODEL` (stronger)
  - `LLM_FALLBACK_MODEL`
- **Free-tier defaults**: an OpenRouter `:free` model or a Gemini free-tier model, selected at deploy time after checking current availability. Model IDs are configuration, never hardcoded in skills.
- **Structured outputs**: JSON schema for intent; for synthesis prefer plain text with a required block structure validated after generation (not all free models support strict structured outputs).
- **Budget**: before each call, `budget.check(user, task)` reads `usage_daily`; after, writes token counts and estimated cost. Caps: per-user daily and global daily (env `LLM_DAILY_CAP_USD`, `LLM_USER_DAILY_CAP_USD`, default 0 when free-only). Exceeding → skip LLM and use template.
- **Timeouts/retries**: 25s timeout, no retry on 4xx, one retry on 429/5xx.
- **Prompt versioning**: `prompts.ts` exports `PROMPT_VERSION`; stored with each run.

---

## 9. Fact sheet and data contracts

The fact sheet (§`SKILL_SPECIFICATION.md` §0) is the only input to synthesis. It is built deterministically and serialized to `data_snapshots` (compressed JSON) for replay. The LLM never receives raw provider payloads, only the fact sheet + news titles (as untrusted, delimited data).

---

## 10. Storage

- **D1**: all durable state (see `DATABASE_SCHEMA.md`). Every query is parameterized. No message content by default.
- **Cache API**: provider HTTP responses only; keyed by canonical URL; TTL per capability.
- **No KV/R2 in MVP.** Add R2 only for large datasets (fund NAV history backups) later.

---

## 11. Cron jobs

| Cron (UTC) | Job | Notes |
|---|---|---|
| `0 15 * * *` (22:00 WIB) | `fund-ingest` | Reads bundled/uploaded CSV, upserts `fund_nav`; no-op if no new data |
| `0 18 * * *` | `retention` | Deletes audit/log rows older than `RETENTION_DAYS` (default 90) |
| `0 1 * * *` | `usage-rollup` | Aggregates usage, resets daily counters if needed |

Cron runs in the same Worker; scheduled handler dispatches by `event.cron`.

---

## 12. Configuration and secrets

`wrangler.jsonc` (vars, non-secret):

```jsonc
{
  "name": "hydra",
  "main": "src/index.ts",
  "compatibility_date": "2026-12-01",
  "d1_databases": [{ "binding": "DB", "database_name": "hydra", "database_id": "<id>" }],
  "triggers": { "crons": ["0 15 * * *", "0 18 * * *", "0 1 * * *"] },
  "vars": {
    "DEFAULT_LOCALE": "id",
    "RETENTION_DAYS": "90",
    "LLM_PROVIDER": "openrouter",
    "LLM_INTENT_MODEL": "<model-id>",
    "LLM_SYNTH_MODEL": "<model-id>",
    "FEATURE_SCENARIO": "false",
    "FEATURE_SIMULATION": "false"
  }
}
```

Secrets (`wrangler secret put`):

`TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `OWNER_TELEGRAM_ID`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY` (optional), `COINGECKO_API_KEY` (optional), `FRED_API_KEY` (optional), `CALLBACK_HMAC_SECRET`.

Never in source: tokens, IDs, keys. `.dev.vars` is gitignored.

---

## 13. Scaling path

| Trigger | Action |
|---|---|
| Telegram retries / slow replies (> 10s processing) | Move work to **Queues** (requires Workers Paid $5) |
| 10ms CPU limit hit | Upgrade to Paid (30s default CPU) |
| Concurrent duplicate requests | Add Durable Object per chat (Paid) |
| Data volume > free D1 | Paid D1 or R2 archive |
| More symbols/sources | Add provider adapters; registry unchanged |

The MVP deliberately keeps processing within Free limits: small payloads, no heavy parsing, LLM latency is I/O wait (not CPU).

---

## 14. Observability

- Structured JSON logs (Workers Logs): `requestId`, `userId` hash, `command`, `skill`, `provider`, `status`, `durationMs`, `llmTokens`, `errorCode`.
- PII redaction: no message text, no raw Telegram username.
- `audit_log` in D1 for security-relevant events (denied, admin action, killswitch, validation block).
- `/status` reports build version, configured providers, cache freshness, remaining budget.

---

## 15. Error handling

- Every external call wrapped in `Result<T, HydraError>`; no thrown strings.
- User-facing messages come from a fixed table (`PRD.md` §11).
- Provider errors degrade to partial answers with explicit limitations.
- LLM errors degrade to deterministic template output.
- Validation failures fall back to template; never send an unvalidated draft.

---

## 16. Architecture decision records (summary)

| ID | Decision | Rationale |
|---|---|---|
| ADR-01 | Single Worker, Hono | Simplest deployable unit; free tier compatible |
| ADR-02 | No Queues in MVP | Paid-only; inline + `waitUntil` suffices at 3–5 users |
| ADR-03 | D1 only (no KV/R2) | One storage system; SQL for audit/NAV |
| ADR-04 | Deterministic analytics, LLM for narrative | Accuracy and testability |
| ADR-05 | Provider registry with fallbacks | Free APIs are volatile |
| ADR-06 | Fact sheet as the LLM contract | Prevents hallucinated numbers |
| ADR-07 | Indonesian-first locale | Target users |
| ADR-08 | Skills as app modules, not OpenCode skills | Runtime is Workers, not OpenCode |
| ADR-09 | CSV owner-maintained fund dataset | No licensed Indonesian fund API |
| ADR-10 | No broker integrations, ever | Product boundary |
