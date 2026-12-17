# HYDRA — 15 Langkah Pematangan (0.5.0)

Dokumen kerja pematangan setelah P0 (build 0.4.0). Fokus: keamanan fail-closed,
kontrol admin, kuota, keandalan provider, vertikal reksa dana, kualitas
grounding, observability, backup/restore, dan test coverage.

| # | Langkah | Status | Bukti / catatan |
|---|---|---|---|
| 1 | CI/CD: typecheck, test, dry-run deploy, audit + Dependabot | ☑ | `.github/workflows/ci.yml` (typecheck, test, eval, audit, deploy:dry), `.github/dependabot.yml` |
| 2 | Webhook fail-closed, batas body/content-type, validasi config | ☑ | `src/index.ts` (503 tanpa secret, 401 header salah, 415, 413, 400), `src/lib/config.ts`, `test/health.test.ts` |
| 3 | Sanitasi input & validasi panjang query per perintah | ☑ | `src/lib/input.ts` (`sanitizeQuery`, `QUERY_LIMITS`), dipakai router; `test/input.test.ts` |
| 4 | Rate limit semua perintah + kuota harian + cap LLM global | ☑ | `src/lib/limits.ts`, `tryConsumeUserDailyQuota`, `src/lib/budget.ts` (override `app_config` > env > default, max 10000), `test/integration.test.ts` |
| 5 | Admin owner: `/users`, `/audit`, `/killswitch`, `/budget` | ☑ | `src/router/admin.ts`, audit `admin.*`, owner-only `/status`, killswitch menolak non-owner sebelum handler |
| 6 | Reksa dana: skema D1, impor CSV, metrik NAV, `/fund` | ☑ | `migrations/0003_funds.sql`, `src/lib/fund-csv.ts`, `src/analytics/fund-metrics.ts`, `src/skills/fund-research.ts`, `scripts/import-funds.mjs`, `test/fund.test.ts` |
| 7 | News: dedupe, urutan recency, sanitasi URL/judul, diversitas sumber | ☑ | `src/skills/news-intelligence.ts` (`rankNewsItems`, `sanitizeNewsUrl`, max 2/sumber, tracking params dibuang), `test/news.test.ts` |
| 8 | Provider: circuit breaker, stale metadata, contract test | ☑ | `src/providers/http.ts` (retry 429/5xx, circuit 3×/60 dtk, `staleReason`/`ageSeconds`/`cached`), `test/http.test.ts`, `test/providers-contract.test.ts` |
| 9 | Golden eval `/discuss` (`npm run eval`) | ☑ | `test/eval.test.ts` (grounded JSON, repair, fallback 2×, banned phrase, global cap, no-LLM) |
| 10 | Validator: edge case angka/sitasi + repair hints | ☑ | `src/validation/research-validation.ts` (`expandCitationGroups`, normalisasi `F01`, `buildRepairHint`), `test/validation.test.ts` |
| 11 | Observability: log terstruktur, last cron, `/status` | ☑ | `src/cron.ts` (`recordCronRun`/`getCronRuns`, key `cron_last_<job>`), `src/status/status.ts` (killswitch, kuota, cron, circuit), `test/cron.test.ts`, `test/status.test.ts` |
| 12 | Migration runner + verifikasi backup/restore drill | ☑ | `scripts/db-migrate.mjs` (`--local/--remote/--dry-run`, verifikasi `schema_migrations`), `scripts/verify-backup.mjs` (SQLite in-memory, 14 tabel wajib, integrity/FK check) |
| 13 | Runbook operasional, keamanan, release checklist | ☑ | `docs/RUNBOOK_OPERATIONS.md`, `docs/RUNBOOK_SECURITY.md`, `docs/RELEASE_CHECKLIST.md` |
| 14 | Test router/webhook/admin/limits dengan fake D1 + Telegram | ☑ | `test/integration.test.ts` (11 test: parseUpdate, auth/audit, admin/killswitch/budget, kuota, `/fund`, outbox, webhook end-to-end), helper `test/helpers/sqlite-d1.ts` + `fake-telegram.ts` |
| 15 | Bersihkan kode mati/duplikat, konsistensi format, bump 0.5.0 | ☑ | `src/providers/registry.ts` dihapus (duplikat tak terpakai), `src/providers/types.ts` dirapikan, versi `0.5.0` di `src/version.ts`/`package.json`/`package-lock.json`/README |

## Prinsip

- Tidak ada eksekusi trading, wallet, private key, atau nasihat personal.
- Semua angka dihitung deterministik; LLM hanya menarasikan fact sheet.
- Secret tidak pernah dicetak/di-log/commit.
- Semua perubahan diverifikasi dengan `tsc`, `vitest`, dan dry-run deploy.

## Gerbang verifikasi rilis

```bash
npm run typecheck
npm test
npm run eval
npm run deploy:dry
node scripts/db-migrate.mjs --remote --dry-run
npm run backup:verify -- <file.sql>
npm audit --audit-level=high
```

Detail langkah rilis, rollback, dan rotasi secret ada di
`docs/RELEASE_CHECKLIST.md`, `docs/RUNBOOK_OPERATIONS.md`, dan
`docs/RUNBOOK_SECURITY.md`.
