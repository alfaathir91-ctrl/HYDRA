# HYDRA — Implementation Roadmap

| Field | Value |
|---|---|
| Document version | 1.0 |
| Date | 2026-12-15 |
| Status | Draft |
| Assumption | Solo developer, part-time, $0 infrastructure budget initially |

Sequencing rule: **every milestone ends with a working, deployable system.** No milestone depends on future code being written.

---

## 1. Milestone overview

```
M0 Docs ─▶ M1 Skeleton ─▶ M2 Telegram/Auth/D1 ─▶ M3 LLM Gateway
                                                     │
                                                     ▼
                                              M4 Providers ─▶ M5 Analytics/TA
                                                     │
                                                     ▼
                                              M6 Research Skills end-to-end
                                                     │
                                                     ▼
                                              M7 Fund Dataset ─▶ M8 Hardening
                                                     │
                                                     ▼
                                              M9 Testing/Beta ─▶ M10 Launch + Backlog
```

---

## 2. Milestones

### M0 — Documentation (current)

**Goal:** 13 implementation-ready documents approved before code.

**Deliverables:** PRD, PRODUCT_SCOPE, SKILL_CATALOG, SKILL_SPECIFICATION, REPOSITORY_AUDIT, COMPETITIVE_ANALYSIS, TECHNICAL_ARCHITECTURE, DATABASE_SCHEMA, DATA_PROVIDER_RESEARCH, SECURITY_AND_ACCESS_CONTROL, AGENT_ORCHESTRATION, IMPLEMENTATION_ROADMAP, TESTING_STRATEGY, THIRD_PARTY_NOTICES.

**Exit criteria:** owner approves scope and MVP list.

**Effort:** done.

---

### M1 — Repository skeleton

**Goal:** deployable "hello" Worker with CI.

**Deliverables:**
- `git init`, `.gitignore` (node_modules, .dev.vars, .wrangler, dist).
- `package.json`, `tsconfig.json` (strict), `wrangler.jsonc`.
- Hono app: `GET /health`, `POST /webhook/telegram` stub returning 200.
- Vitest + `@cloudflare/vitest-pool-workers` configured.
- GitHub Actions: typecheck, lint, test, `wrangler deploy --dry-run`.
- README with local dev commands.

**Exit criteria:** `npm run check` green; dry-run deploy succeeds; no secrets committed.

**Effort:** 1–2 days.

**Risks:** Workers toolchain version drift → pin `wrangler` and `compatibility_date`.

---

### M2 — Telegram, auth, D1

**Goal:** private bot that only allowlisted users can talk to.

**Deliverables:**
- D1 `0001_init.sql` (users, permissions, chats, messages, audit, app_config).
- Webhook secret verification + `update_id` dedupe.
- Allowlist + roles; `/start`, `/help`, `/whoami`; generic denial.
- Telegram client with HTML escaping and message chunking.
- Audit log for allowed/denied.
- Owner bootstrap from `OWNER_TELEGRAM_ID`.

**Exit criteria:** owner and a test trusted user get replies; unknown ID gets denial; duplicate updates are ignored; audit rows exist.

**Effort:** 3–4 days.

**Risks:** webhook registration/secret mismatch → script `npm run telegram:set-webhook`.

---

### M3 — LLM gateway

**Goal:** provider-agnostic, budget-capped LLM layer.

**Deliverables:**
- `llm/gateway.ts` with OpenRouter adapter (OpenAI-compatible) and optional Gemini adapter.
- Env-based routing (`LLM_INTENT_MODEL`, `LLM_SYNTH_MODEL`).
- `usage_daily` + `usage_global_daily` ledger; `budget.check/record`.
- Intent classifier with JSON schema + keyword fallback.
- Fake LLM server for tests.

**Exit criteria:** max 2 calls enforced; cap exhaustion falls back without error; model swap is env-only.

**Effort:** 2–3 days.

**Risks:** free-model availability changes → deploy-time model check in `/status`.

---

### M4 — Provider framework + first adapters

**Goal:** normalized market data behind one interface.

**Deliverables:**
- `providers/types.ts`, `registry.ts`, `http.ts` (allowlist, timeout, retry, Cache API).
- Adapters: Yahoo (quote/OHLCV for IDX, FX, crypto), Frankfurter (FX), CoinGecko (crypto), GDELT (news).
- Recorded fixtures + contract tests for each adapter.
- `provider_calls` logging.

**Exit criteria:** `BBCA.JK`, `USDIDR`, `BTC`, and a news query return `DataEnvelope`s in integration tests; provider failure degrades gracefully.

**Effort:** 4–6 days.

**Risks:** unofficial endpoints change → fixtures alert early; fallback provider order.

---

### M5 — Deterministic analytics

**Goal:** pure, tested indicator library.

**Deliverables:**
- `indicators.ts`: SMA, EMA, RSI (Wilder), MACD, Bollinger, ATR, volume MA, S/R clustering.
- `returns.ts`, `fx.ts`, `fund.ts` (returns from NAV series).
- Unit tests with reference values and edge cases (flat series, short series, NaN guards).

**Exit criteria:** coverage ≥ 90% on `analytics/*`; no NaN can reach output.

**Effort:** 2–3 days.

---

### M6 — Research skills end-to-end

**Goal:** `/research`, `/ta`, `/news` fully validated for stock, FX, crypto.

**Deliverables:**
- Skills: stock-research, fx-research, crypto-research, technical-analysis, news-intelligence.
- Fact sheet builder + `data_snapshots` persistence.
- Prompt `SYNTH_V1` + OpenRouter synthesis.
- Validators: banned phrases, numeric trace, citations, length, disclaimer.
- Renderer with the PRD template.
- Template fallback path.

**Exit criteria:** golden tests pass; no draft bypasses validation; partial answers list failures; p95 < 30 s in local tests.

**Effort:** 5–7 days.

**Risks:** free-model output quality → strict validation + template fallback is the safety net.

---

### M7 — Fund dataset (reksa dana Indonesia)

**Goal:** Indonesian mutual fund research from owner-maintained NAV data.

**Deliverables:**
- `0002_fund_dataset.sql` (fund_master, fund_nav, import log).
- CSV schema + validator + import script (CLI or owner command).
- Cron `fund-ingest` + `/users`-adjacent admin trigger.
- `fund-research` skill (exact/fuzzy lookup, returns, staleness).
- Sample anonymized dataset + tests.

**Exit criteria:** importing 100 funds × 250 NAV rows works; staleness warnings correct; fuzzy ambiguity asks for choice; no scraping.

**Effort:** 3–4 days.

**Risks:** owner dataset unavailable → ship with a small sample and clear "dataset kosong" message.

---

### M8 — Hardening, admin, security

**Goal:** safe to let 3–5 people use it.

**Deliverables:**
- `/users`, `/budget`, `/audit`, `/killswitch`, `/remember`, `/memory`, `/feedback`.
- Rate limits + quotas enforced.
- Retention cron.
- Injection fixtures, SSRF tests, webhook forgery tests.
- Structured logging with redaction.

**Exit criteria:** security checklist (`SECURITY_AND_ACCESS_CONTROL.md` §16) complete except external pentest; killswitch verified < 60 s.

**Effort:** 2–3 days.

---

### M9 — Testing, QA, beta

**Goal:** confidence with real users.

**Deliverables:**
- Full test suite per `TESTING_STRATEGY.md`.
- Manual QA checklist (Indonesian messages, 20+ symbols, stale provider, bad input).
- Beta with 3–5 users for 2 weeks.
- Bug triage + fixes.

**Exit criteria:** no blocker bugs; safety suite green; cost stays $0; users can complete the main journeys.

**Effort:** 3–5 days.

---

### M10 — Launch and post-MVP backlog

**Goal:** stable private release + roadmap.

**Deliverables:**
- Tag v0.1.0, release notes, ops runbook.
- Backlog prioritized: scenario-analysis, historical-simulation, alerts, watchlist, US stocks, chart images, paid data upgrade.

**Exit criteria:** owner declares MVP live.

**Effort:** 1–2 days.

---

## 3. Estimate summary

| Milestone | Days (part-time) |
|---|---|
| M0 | done |
| M1 | 1–2 |
| M2 | 3–4 |
| M3 | 2–3 |
| M4 | 4–6 |
| M5 | 2–3 |
| M6 | 5–7 |
| M7 | 3–4 |
| M8 | 2–3 |
| M9 | 3–5 |
| M10 | 1–2 |
| **Total** | **~26–39 dev-days** |

---

## 4. Definition of done (every milestone)

- Code: typed, linted, tested.
- Docs: relevant doc updated in the same change.
- Deploy: dry-run passes; staging deploy where applicable.
- Security: no new secret, no new unvalidated input path.
- Evidence: commands and output recorded in the PR/commit message.

---

## 5. Release process

1. Branch `feat/<milestone>`.
2. Tests + review checklist.
3. Merge to `main`.
4. `wrangler deploy` (owner).
5. Smoke test in Telegram (`/status`, one research query).
6. Tag `vX.Y.Z`.

---

## 6. Out of scope for this roadmap

Trading execution, broker integrations, wallets, public dashboards, billing, marketing site, native apps.

---

## 7. Post-MVP backlog

| Item | Priority | Notes |
|---|---|---|
| Scenario analysis (rate/FX/commodity) | P1 | Depends on historical data quality |
| Historical simulation (bootstrap) | P1 | Seeded, reproducible |
| Price alerts (neutral) | P2 | Cron + notification |
| Watchlist | P2 | D1 table reserved |
| Saham US via SEC/Yahoo | P2 | Free data |
| Chart images | P3 | Rendering service needed |
| Paid data upgrade (EODHD) | P3 | When budget exists |
| Cloudflare Paid plan + Queues | P3 | When traffic grows |
| Web dashboard | P4 | Explicitly out of product scope for now |
