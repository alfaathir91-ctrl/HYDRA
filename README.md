# HYDRA

Private multi-asset financial research bot for Telegram, built on Cloudflare Workers + D1.

**Status:** build 0.5.0 — maturity pass: grounded `/discuss` & `/deep`, deterministic validators, D1 cache with stale-if-error, provider circuit breaker, per-command rate limits & daily budgets, owner killswitch, reksa dana `/fund` (CSV import), cron observability, migration runner, backup restore drill, integration tests, and operational runbooks.

## Docs

All design and planning documents live in [`docs/`](docs/):

- `PRD.md`, `PRODUCT_SCOPE.md`, `COMPETITIVE_ANALYSIS.md`
- `SKILL_CATALOG.md`, `SKILL_SPECIFICATION.md`
- `REPOSITORY_AUDIT.md`
- `TECHNICAL_ARCHITECTURE.md`, `DATABASE_SCHEMA.md`, `DATA_PROVIDER_RESEARCH.md`
- `SECURITY_AND_ACCESS_CONTROL.md`, `AGENT_ORCHESTRATION.md`
- `IMPLEMENTATION_ROADMAP.md`, `TESTING_STRATEGY.md`
- `MATURITY_15_STEPS.md`, `RUNBOOK_OPERATIONS.md`, `RUNBOOK_SECURITY.md`, `RELEASE_CHECKLIST.md`

## Commands

```bash
npm install          # install dependencies
npm run dev          # local Worker (wrangler dev)
npm test             # vitest (unit + integration)
npm run typecheck    # tsc --noEmit
npm run eval         # golden eval /discuss
npm run deploy       # wrangler deploy
npm run deploy:dry   # dry-run build Worker
npm run db:migrate -- --remote --dry-run   # lihat migrasi pending
npm run backup:d1    # export D1 remote ke backups/*.sql
npm run backup:verify -- backups/<file>.sql # restore drill in-memory
npm run funds:import -- <file.csv> --remote # impor NAV reksa dana
```

## Telegram commands

`/start`, `/help`, `/whoami`, `/research <aset>`, `/news <topik>`, `/ta <aset>`, `/fund <kode>`, `/discuss <pertanyaan>` (cepat, ≤1 detik saat cache hangat), `/deep <pertanyaan>` (analisis async, ACK dulu), `/status` (owner).

Admin (owner): `/users`, `/audit [n]`, `/killswitch on|off|status`, `/budget [status|set|reset]`.

- `/discuss` dan `/deep` memakai fact sheet ber-ID; LLM hanya menarasikan JSON tervalidasi, angka dilacak deterministik, sitasi `[F#]` wajib, dan fallback ke ringkasan otomatis bila validasi gagal 2×.
- Cache provider & fact sheet di D1 (`market_cache`), stale-if-error berlabel `STALE_CACHE`; circuit breaker per provider (in-memory) menahan panggilan saat provider down.
- Rate limit per perintah + kuota harian per pengguna + cap LLM global; killswitch owner untuk menghentikan akses non-owner seketika.
- Cron: cache+outbox tiap 5 menit, aset populer tiap 5 menit (offset 1 menit), health check model tiap 15 menit, prune harian 02:00 WIB. Status terakhir tiap job tampil di `/status`.
- Backup D1 harian via GitHub Actions (`.github/workflows/backup.yml`, butuh secrets `CLOUDFLARE_API_TOKEN` dan `CLOUDFLARE_ACCOUNT_ID`).

## Not in scope, ever

Trading execution, broker orders, wallets/private keys, withdrawals, personalized buy/sell advice, guaranteed-profit predictions.
