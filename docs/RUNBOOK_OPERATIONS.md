# HYDRA — Runbook Operasional

Panduan operasi harian untuk bot privat HYDRA (Cloudflare Workers + D1).
Semua perintah dijalankan dari root repo. **Jangan pernah mencetak, menyalin ke
chat, atau meng-commit nilai secret** (`TELEGRAM_BOT_TOKEN`,
`TELEGRAM_WEBHOOK_SECRET`, `GEMINI_API_KEY`, `GROQ_API_KEY`,
`CLOUDFLARE_API_TOKEN`).

## 1. Ringkasan arsitektur operasional

- Worker `hydra` (`wrangler.jsonc`) melayani `/health` dan `POST /webhook/telegram`.
- D1 binding `DB` (`hydra`) menyimpan user/allowlist, pesan, audit, cache
  (`market_cache`), kuota (`usage_daily`, `rate_limits`), config (`app_config`),
  health model, outbox, dan data reksa dana (`funds`, `fund_navs`).
- Tidak memakai KV, Queues, atau layanan berbayar; semua state operasional di D1.
- Batas free tier yang perlu dijaga: CPU per invocation, subrequest, dan 5 cron
  trigger. Hindari menambah cron baru tanpa menghapus/menggabungkan yang ada.
- Angka dihitung deterministik; LLM hanya menarasikan fact sheet. Tidak ada
  eksekusi trading, wallet, private key, atau nasihat personal.

## 2. Perintah rutin

```bash
npm ci                          # instal dependensi (lockfile)
npm run typecheck               # tsc --noEmit
npm test                        # seluruh unit/integration test (vitest)
npm run eval                    # golden eval /discuss
npm run deploy:dry              # dry-run build Worker
npm audit --audit-level=high    # audit dependensi high+
```

### Deploy

```bash
npm run check                                      # typecheck + test + deploy:dry
node scripts/db-migrate.mjs --remote --dry-run     # lihat migrasi pending
npm run backup:d1                                  # backup sebelum migrasi (wajib saat ada migrasi)
node scripts/db-migrate.mjs --remote               # terapkan migrasi pending
npm run deploy
curl -fsS https://hydra.alfaathir91.workers.dev/health
```

Health check harus mengembalikan `{ "ok": true, "build": "<versi>" }`.
Daftar `BUILD` ada di `src/version.ts`.

### Webhook & menu Telegram (hanya bila URL/secret/menu berubah)

```bash
node scripts/set-webhook.mjs https://hydra.alfaathir91.workers.dev
```

Script membaca `TELEGRAM_BOT_TOKEN` dan `TELEGRAM_WEBHOOK_SECRET` dari env atau
`.dev.vars` lokal, mendaftarkan webhook dengan `secret_token`, dan memasang menu
perintah. Jangan menjalankan `setWebhook` dengan `drop_pending_updates` saat ada
update penting yang belum diproses.

## 3. Cron

Jadwal UTC di `wrangler.jsonc` harus sama dengan konstanta di `src/cron.ts`.

| Job | Cron (UTC) | WIB | Fungsi |
|---|---|---|---|
| `refresh` | `*/5 * * * *` | tiap 5 menit | Segarkan cache fact sheet market + kirim ulang outbox |
| `assets` | `1-56/5 * * * *` | offset 1 menit | Segarkan cache aset populer (BTC, ETH, BBCA, USDIDR) |
| `health` | `*/15 * * * *` | tiap 15 menit | Cek Groq/Gemini, simpan `model_health`, notifikasi owner saat status berubah |
| `prune` | `0 19 * * *` | 02:00 WIB | Bersihkan cache/rate-limit/usage/outbox lama (idempotent) |

Setiap eksekusi menulis status terakhir ke `app_config` dengan key
`cron_last_<job>` (`{ at, ok, ms, error? }`). Kegagalan pencatatan tidak
menggagalkan cron. Status terlihat di `/status` (owner) baris `⏱ Cron terakhir`.

Jika cron tampak tidak jalan:

1. Periksa `/status` bagian cron dan model health.
2. Periksa log Worker (`npx wrangler tail hydra --format json`) untuk event
   `cron.*`, `provider.*`, `discuss.fallback`.
3. Pastikan `triggers.crons` di `wrangler.jsonc` masih ada setelah deploy.
4. Untuk `refresh`/`assets`, cek apakah provider sedang error → data memakai
   `STALE_CACHE` dan `failedProviders` terisi; cron tetap `ok` selama tidak throw.

## 4. Observability & status

- `/status` (khusus owner) menampilkan build, health model, cache, pemakaian
  harian vs kuota efektif, outbox pending, killswitch ON/OFF, jadwal cron,
  status terakhir tiap job, dan circuit breaker provider.
- Log terstruktur JSON (`src/lib/logger.ts`) dengan redaksi key sensitif:
  `webhook.*`, `discuss.*`, `cron.*`, `provider.circuit_open`,
  `ratelimit.hit`, `admin.denied`.
- Jangan menambahkan log yang memuat token, API key, isi pesan pengguna, atau
  isi backup.

## 5. Kuota, rate limit, dan killswitch

- Kuota efektif: override `app_config` (via `/budget set`) > env vars
  (`DISCUSS_DAILY_CAP`, `DEEP_DAILY_CAP`, `LLM_GLOBAL_DAILY_CALLS`) > default
  (`100`, `20`, `100`). Batas maksimum `10000`.
- Owner dapat melihat/mengubah:
  - `/budget` atau `/budget status`
  - `/budget set discuss 200` (jenis: `discuss`, `deep`, `global`)
  - `/budget reset [discuss|deep|global]`
- `/budget` menampilkan pemakaian hari ini (UTC) dan sumber kuota. Perubahan
  berlaku tanpa redeploy.
- Saat kuota LLM global habis, `/discuss` dan `/deep` memakai fallback
  deterministik (ringkasan otomatis) dan menandai `globalCapReached`; pengguna
  tetap mendapat jawaban berlabel batas.
- Rate limit per perintah ada di `src/lib/limits.ts` (fixed window D1, fail-open
  bila D1 error) dan dicek sebelum handler mahal dijalankan.
- Killswitch:
  - `/killswitch status` — lihat status.
  - `/killswitch on` — semua non-owner ditolak; owner tetap bisa memakai bot
    untuk mematikan kembali.
  - `/killswitch off` — pulihkan akses.
  - Setiap perubahan killswitch/kuota/user tercatat di `audit_log` (lihat
    `/audit [1-30]`).
- Kapan memakai killswitch: indikasi kebocoran secret, penyalahgunaan biaya/LLM,
  bug keamanan, atau insiden data. Matikan dulu, selidiki kemudian.

## 6. Provider, cache, dan circuit breaker

- Provider: Yahoo chart, Frankfurter FX, CoinPaprika, Google News RSS, GDELT.
  Allowlist host di `src/providers/http.ts` (perlindungan SSRF); provider tak
  dikenal langsung gagal `provider_not_configured`.
- Retry default 2 percobaan dengan timeout 5000ms; retry hanya untuk 429/5xx/
  jaringan. 4xx lain tidak di-retry dan tidak men-trip circuit breaker.
- Circuit breaker in-memory per isolate: 3 kegagalan berturut → terbuka 60 detik
  (tidak memanggil jaringan). `/status` menampilkan circuit yang terbuka/tercatat.
  Pemulihan otomatis setelah jendela berakhir atau saat ada panggilan sukses.
- Cache D1 (`market_cache`): TTL per kemampuan; saat provider gagal dan cache
  kedaluwarsa tersedia, dikembalikan dengan `freshness: 'stale'`,
  `warning: 'STALE_CACHE'`, `staleReason` (`provider_error`/`circuit_open`),
  `staleSince`, `ageSeconds`. Fact sheet menampilkan batasan `STALE_CACHE`.
- Tindakan saat provider bermasalah:
  1. Cek `/status` dan log `provider.*`.
  2. Biarkan circuit menutup sendiri; jangan restart paksa hanya karena circuit.
  3. Jika satu provider down lama, bot tetap jalan dengan stale cache atau
     fallback provider lain; catat di laporan insiden.

## 7. Migrasi D1 & rollback

- File migrasi ada di `migrations/NNNN_nama.sql`, idempotent
  (`CREATE TABLE IF NOT EXISTS`, `INSERT OR IGNORE INTO schema_migrations`).
- Runner `scripts/db-migrate.mjs`:
  - `--local` atau `--remote` (wajib eksplisit)
  - `--dry-run` — hanya membaca `schema_migrations` dan menampilkan pending
  - `--database <nama>` (default `D1_DATABASE_NAME` atau `hydra`)
  - Menerapkan hanya versi yang belum tercatat, lalu memverifikasi
    `schema_migrations` memuat semua versi.
- Alur aman:
  1. `npm run backup:d1` (lihat bagian backup).
  2. `node scripts/db-migrate.mjs --remote --dry-run`.
  3. `node scripts/db-migrate.mjs --remote`.
  4. Verifikasi baris `Selesai: ... schema_migrations memuat N/N versi.`
- Prinsip rollback: **migrasi hanya maju (forward-fix)**. Jangan mengedit file
  migrasi yang sudah diterapkan; buat migrasi baru untuk memperbaiki.
- Jika migrasi merusak data dan perlu rollback darurat, gunakan D1 Time Travel
  (retensi 7 hari di paket yang dipakai):
  - Lihat bookmark: `npx wrangler d1 time-travel info hydra --remote`
  - Restore: `npx wrangler d1 time-travel restore hydra --remote --timestamp "<ISO-8601>"` (atau `--bookmark <id>`)
  - Restore membuat bookmark baru; catat bookmark sebelum/sesudah restore.
  - Setelah restore, jalankan `node scripts/db-migrate.mjs --remote --dry-run`
    untuk memastikan tidak ada migrasi pending.

## 8. Backup & restore drill

- Backup otomatis harian via `.github/workflows/backup.yml` (18:00 UTC / 01:00
  WIB) saat ini **nonaktif** sampai GitHub secrets `CLOUDFLARE_API_TOKEN` dan
  `CLOUDFLARE_ACCOUNT_ID` dipasang; workflow tetap bisa dijalankan manual
  (`workflow_dispatch`). Selama itu, backup dilakukan manual dengan
  `npm run backup:d1` (jadwalkan sendiri bila perlu). Saat aktif, workflow
  meng-export D1 remote ke `backups/*.sql` lalu upload artifact dengan retensi
  14 hari. Token cukup izin D1 read/export untuk akun tersebut.
- Backup manual: `npm run backup:d1` (opsional argumen path output). File backup
  berisi data privat (user, audit, pesan) — jangan commit, jangan cetak isinya,
  simpan terenkripsi sesuai kebijakan penyimpanan.
- Verifikasi restore (drill in-memory via `node:sqlite`, tidak menyentuh
  produksi, tidak mencetak isi data):

  ```bash
  npm run backup:verify -- backups/hydra-YYYYMMDDTHHMMSSZ.sql
  # atau tanpa argumen: file .sql terbaru di backups/
  npm run backup:verify
  ```

  Script memeriksa `integrity_check=ok`, `foreign_key_check=0`, 14 tabel wajib
  (`schema_migrations`, `users`, `user_permissions`, `chats`, `messages`,
  `audit_log`, `app_config`, `market_cache`, `model_health`, `usage_daily`,
  `rate_limits`, `outbox`, `funds`, `fund_navs`), dan semua versi migrasi
  tercatat di `schema_migrations`.
- Restore ke database baru (jika D1 hilang/korup):
  1. Buat D1 baru: `npx wrangler d1 create hydra-restore` (catat `database_id`).
  2. Terapkan file backup: `npx wrangler d1 execute hydra-restore --remote --file <backup.sql> --yes`.
  3. Verifikasi dengan `node scripts/verify-backup.mjs <backup.sql>` sebagai
     pre-check lokal, lalu cek `/health` dan `/status` setelah binding diarahkan.
  4. Update `database_id` di `wrangler.jsonc` (atau arahkan binding), deploy,
     lalu jalankan smoke test owner.
- Uji restore drill minimal tiap bulan dan setelah migrasi besar; simpan bukti
  waktu eksekusi di catatan operasi (bukan isi data).

## 9. Impor data reksa dana (`/fund`)

```bash
node scripts/import-funds.mjs <file.csv> --remote [--dry-run] [--skip-invalid]
```

- Format CSV panjang (`code,name,fund_type,manager,date,nav`) atau lebar
  (kolom tanggal `YYYY-MM-DD`). Delimiter koma atau `;`, desimal Indonesia, tanggal
  `DD/MM/YYYY` atau `YYYY-MM-DD` didukung parser.
- `--dry-run` memvalidasi tanpa menyentuh D1. Tanpa `--skip-invalid`, satu baris
  invalid membatalkan impor.
- Setelah impor, cek `/fund <kode/nama>`: wajib menampilkan `DATA_MANUAL` dan
  `PAST_PERFORMANCE`; `NAV_STALE` muncul jika NAV terakhir > 7 hari;
  `MULTI_MATCH` jika lebih dari satu dana cocok.
- Data NAV hanya fakta historis deterministik; tidak ada prediksi atau nasihat.

## 10. Insiden umum — respons cepat

| Gejala | Langkah awal |
|---|---|
| Bot tidak membalas | Cek `/health`, `wrangler tail`, status webhook (`getWebhookInfo` via `set-webhook` atau API), pastikan secret webhook cocok |
| Biaya/kuota LLM melonjak | `/killswitch on`, `/budget set discuss ...`/`global`, cek `/audit` dan log `discuss.*` |
| Provider error berulang | `/status` (circuit, cache), log `provider.*`; biarkan stale cache/circuit bekerja |
| Migrasi gagal di tengah | Baca output error, perbaiki dengan migrasi baru; jika data rusak gunakan Time Travel; jangan edit migrasi lama |
| Data reksa dana salah | Impor ulang CSV yang benar dengan `--remote`; data di-upsert per `(code, nav_date)` |
| Curiga secret bocor | Ikuti `docs/RUNBOOK_SECURITY.md` bagian rotasi secret; aktifkan killswitch lebih dulu |

## 11. Batasan yang diketahui

- Circuit breaker in-memory per isolate; nilai bisa berbeda antar isolate dan
  hilang saat isolate didaur ulang (by design, hemat D1/KV).
- Fixed-window rate limit dan kuota memakai UTC hari; fail-open bila D1 error
  agar bot privat tidak mati total, jadi tetap andalkan killswitch/allowlist.
- D1 Time Travel 7 hari; backup harian 14 hari di artifact GitHub Actions.
- LLM eksternal (Groq/Gemini) dapat gagal/lambat; fallback deterministik selalu
  tersedia dan berlabel batas.
