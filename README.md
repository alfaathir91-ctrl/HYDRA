# HYDRA

Private multi-asset financial research bot for Telegram, built on Cloudflare Workers + D1.

**Status:** build 0.4.0 — grounded `/discuss` & `/deep`, deterministic validators, D1 cache, model health checks, rate limits, outbox, and D1 backup.

## Docs

All design and planning documents live in [`docs/`](docs/):

- `PRD.md`, `PRODUCT_SCOPE.md`, `COMPETITIVE_ANALYSIS.md`
- `SKILL_CATALOG.md`, `SKILL_SPECIFICATION.md`
- `REPOSITORY_AUDIT.md`
- `TECHNICAL_ARCHITECTURE.md`, `DATABASE_SCHEMA.md`, `DATA_PROVIDER_RESEARCH.md`
- `SECURITY_AND_ACCESS_CONTROL.md`, `AGENT_ORCHESTRATION.md`
- `IMPLEMENTATION_ROADMAP.md`, `TESTING_STRATEGY.md`

## Commands

```bash
npm install       # install dependencies
npm run dev       # local Worker (wrangler dev)
npm test          # vitest
npm run typecheck # tsc --noEmit
npm run deploy    # wrangler deploy
npm run backup:d1 # export D1 remote ke backups/*.sql
```

## Telegram commands

`/start`, `/help`, `/whoami`, `/research <aset>`, `/news <topik>`, `/ta <aset>`, `/discuss <pertanyaan>` (cepat, ≤1 detik saat cache hangat), `/deep <pertanyaan>` (analisis async, ACK dulu), `/status` (owner).

- `/discuss` dan `/deep` memakai fact sheet ber-ID; LLM hanya menarasikan JSON tervalidasi, angka dilacak deterministik, sitasi `[F#]` wajib, dan fallback ke ringkasan otomatis bila validasi gagal 2×.
- Cache provider & fact sheet di D1 (`market_cache`), stale-if-error berlabel `STALE_CACHE`.
- Cron: cache+outbox tiap 5 menit, aset populer tiap 5 menit (offset 1 menit), health check model tiap 15 menit, prune harian 02:00 WIB.
- Backup D1 harian via GitHub Actions (`.github/workflows/backup.yml`, butuh secrets `CLOUDFLARE_API_TOKEN` dan `CLOUDFLARE_ACCOUNT_ID`).

## Not in scope, ever

Trading execution, broker orders, wallets/private keys, withdrawals, personalized buy/sell advice, guaranteed-profit predictions.
