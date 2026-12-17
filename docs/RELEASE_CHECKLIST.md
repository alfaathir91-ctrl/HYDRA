# HYDRA — Release Checklist

Gunakan checklist ini setiap rilis produksi. Jangan centang tanpa bukti
(output perintah/log yang relevan, tanpa secret).

## 1. Persiapan sebelum rilis

- [ ] Working tree bersih / perubahan yang akan dirilis sudah direview
      (`git status`, `git diff --stat`).
- [ ] Versi konsisten: `src/version.ts`, `package.json`, `README.md`
      (dan dokumen status bila relevan).
- [ ] Tidak ada secret/`.dev.vars`/backup SQL/artifact sensitif di diff
      (`git diff --cached`, cek `.gitignore`).
- [ ] `docs/MATURITY_15_STEPS.md` / dokumen desain diperbarui bila perilaku
      berubah.
- [ ] `npm run typecheck` lulus.
- [ ] `npm test` lulus seluruhnya.
- [ ] `npm run eval` lulus (golden eval `/discuss`).
- [ ] `npm audit --audit-level=high` tanpa temuan high/critical.
- [ ] `npm run deploy:dry` berhasil (bundle Worker valid).
- [ ] `node scripts/db-migrate.mjs --remote --dry-run` menunjukkan migrasi
      pending yang diharapkan (atau tidak ada).
- [ ] `wrangler.jsonc` cron triggers sinkron dengan `src/cron.ts`
      (`*/5`, `1-56/5`, `*/15`, `0 19`).
- [ ] Backup remote terbaru tersedia: `npm run backup:d1` (wajib bila ada
      migrasi) dan `npm run backup:verify -- <file.sql>` lulus.
- [ ] Jika ada perubahan webhook/secret/menu: siapkan langkah
      `node scripts/set-webhook.mjs <url>`.

## 2. Rilis

- [ ] Jika ada migrasi: `node scripts/db-migrate.mjs --remote`; pastikan output
      `Selesai: ... schema_migrations memuat N/N versi.`
- [ ] `npm run deploy`.
- [ ] Catat versi deployment Worker (`npx wrangler deployments list`).
- [ ] `curl -fsS https://hydra.alfaathir91.workers.dev/health` → `ok: true` dan
      `build` sesuai versi rilis.
- [ ] Jika URL/secret/menu berubah:
      `node scripts/set-webhook.mjs https://hydra.alfaathir91.workers.dev`.
- [ ] Smoke test owner di Telegram:
  - [ ] `/status` menampilkan build baru, killswitch, cron, circuit breaker.
  - [ ] `/whoami` menampilkan role/permission benar.
  - [ ] `/research BBCA` (atau aset relevan) menampilkan timestamp, sumber,
        batasan, dan disclaimer.
  - [ ] `/discuss <pertanyaan>` menjawab dengan sitasi `[F#]` atau fallback
        deterministik berlabel; diakhiri `Batas: riset informasi, bukan nasihat
        keuangan.`
  - [ ] `/fund <kode>` (bila vertikal dana berubah) menampilkan `DATA_MANUAL`
        dan `PAST_PERFORMANCE`.
  - [ ] Non-owner/allowlist tidak bocor: akun tak terdaftar tetap ditolak.
- [ ] Jika rilis menyentuh admin/keamanan: uji `/killswitch on` → non-owner
      ditolak → `/killswitch off`, dan cek `/audit` mencatat aksi.

## 3. Observasi pasca-rilis

- [ ] Pantau log `npx wrangler tail hydra --format json` minimal 15 menit:
      tidak ada lonjakan `webhook.handle_failed`, `cron.failed`,
      `discuss.validation_failed` tak wajar, atau kebocoran secret.
- [ ] `/status` setelah cron berjalan: `cron_last_*` terisi, model health `ok`,
      circuit breaker normal, outbox pending 0.
- [ ] Cek backup harian berikutnya (workflow `D1 Backup`) sukses dan artifact
      dapat diverifikasi dengan `npm run backup:verify -- <file.sql>`.
- [ ] Catat rilis/waktu/commit di catatan operasi.

## 4. Rollback & pemulihan

- [ ] Bug kode (tanpa perubahan skema): rollback Worker via
      `npx wrangler deployments list` lalu
      `npx wrangler rollback <deployment-id>` (atau redeploy commit sebelumnya).
- [ ] Masalah keamanan/perilaku berbahaya: `/killswitch on` lebih dulu, baru
      perbaiki/rollback.
- [ ] Masalah migrasi/data: jangan edit migrasi lama; buat migrasi perbaikan
      (forward-fix) atau restore D1 Time Travel (retensi 7 hari) dan jalankan
      ulang verifikasi migrasi. Ikuti `docs/RUNBOOK_OPERATIONS.md` bagian
      migrasi & backup.
- [ ] Masalah secret: rotasi sesuai `docs/RUNBOOK_SECURITY.md` bagian 7.

## 5. Khusus rilis keamanan

- [ ] Webhook tanpa secret tetap `503` (fail-closed), header salah `401`,
      body >1MB `413`, content-type salah `415`, JSON invalid `400`.
- [ ] Rate limit/kuota perintah dan global cap bekerja; cap dicek sebelum
      increment.
- [ ] Killswitch menolak non-owner sebelum handler; owner tetap bisa recovery.
- [ ] Validator memblok angka tak terlacak, sitasi tidak valid, frasa
      beli/jual, PII; fallback deterministik setelah 2 kegagalan.
- [ ] Tidak ada secret yang tercetak di test/log/error.
