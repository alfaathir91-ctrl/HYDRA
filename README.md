# HYDRA

Private multi-asset financial research bot for Telegram, built on Cloudflare Workers + D1.

**Status:** M1 (repository skeleton). No production features yet.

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
```

## Not in scope, ever

Trading execution, broker orders, wallets/private keys, withdrawals, personalized buy/sell advice, guaranteed-profit predictions.
