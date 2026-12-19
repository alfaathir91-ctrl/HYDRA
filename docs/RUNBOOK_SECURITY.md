# HYDRA — Runbook Keamanan

Dokumen ini menjelaskan model ancaman, kontrol keamanan yang sudah ada di kode,
dan prosedur respons/rotasi secret. Bot ini **privat**: hanya owner dan
pengguna yang di-allowlist.

## 1. Prinsip & batas lingkup

- Tidak ada registrasi publik, langganan, billing, dashboard publik, eksekusi
  trading, wallet, private key, penarikan, nasihat personal, atau janji untung.
- Semua angka dihitung deterministik; LLM hanya menarasikan fact sheet dan
  output divalidasi sebelum dikirim.
- Secret tidak pernah ditulis ke repo, log, pesan Telegram, atau output test.
- Semua output menyertakan timestamp, sumber, asumsi/batasan, dan disclaimer
  `Batas: riset informasi, bukan nasihat keuangan.`

## 2. Inventaris secret & konfigurasi

| Nama | Wajib | Fungsi | Cara set produksi |
|---|---|---|---|
| `TELEGRAM_BOT_TOKEN` | Ya | Kirim pesan & panggil API Telegram | `npx wrangler secret put TELEGRAM_BOT_TOKEN` |
| `TELEGRAM_WEBHOOK_SECRET` | Ya | Verifikasi header `x-telegram-bot-api-secret-token` | `npx wrangler secret put TELEGRAM_WEBHOOK_SECRET` |
| `OWNER_TELEGRAM_ID` | Ya | ID owner (satu-satunya role owner) | `npx wrangler secret put OWNER_TELEGRAM_ID` |
| `GEMINI_API_KEY` | Opsional | Fallback/narasi LLM Gemini | `npx wrangler secret put GEMINI_API_KEY` |
| `GROQ_API_KEY` | Opsional | LLM utama Groq | `npx wrangler secret put GROQ_API_KEY` |
| `TWELVE_DATA_API_KEY` | Opsional | Sumber harga pembanding kedua (tanpa key memakai Stooq) | `npx wrangler secret put TWELVE_DATA_API_KEY` |
| `CLOUDFLARE_API_TOKEN` | CI | Backup workflow (least privilege D1) | GitHub Actions secret |
| `CLOUDFLARE_ACCOUNT_ID` | CI | Backup workflow | GitHub Actions secret |

- Variabel non-secret (boleh di `vars`/env): `DEFAULT_LOCALE`, `GROQ_MODEL`,
  `GEMINI_MODEL`, `DISCUSS_DAILY_CAP`, `DEEP_DAILY_CAP`,
  `LLM_GLOBAL_DAILY_CALLS`.
- `ALLOW_INSECURE_WEBHOOK=1` **hanya untuk development lokal**; jangan pernah
  diset di produksi (melewati fail-closed webhook).
- `.dev.vars` lokal tidak boleh di-commit; gunakan `.dev.vars.example` (tanpa
  nilai asli) bila perlu dokumentasi. Jangan menempelkan isi `.dev.vars` ke chat.
- Validasi konfigurasi runtime (`src/lib/config.ts`) menolak webhook dengan 503
  bila token/secret/owner/DB belum lengkap (fail-closed), kecuali mode dev di atas.

## 3. Kontrol akses & otorisasi

- Role: `owner` (semua permission) dan `trusted` (permission default riset).
- Pengguna disimpan di `users` dengan status `active` / `suspended` / `revoked`.
  Hanya `active` yang dilayani; non-allowlist ditolak dengan pesan generik.
- Permission granular di `user_permissions` (`research.stock`,
  `research.fx`, `research.fund`, `research.crypto`, `analysis.technical`,
  `analysis.scenario`, `analysis.simulation`, `admin.users`, `admin.audit`).
- Perintah admin (`/users`, `/audit`, `/killswitch`, `/budget`):
  - `/users` butuh permission `admin.users` (owner selalu boleh).
  - `/audit` butuh permission `admin.audit`.
  - `/killswitch` dan `/budget` khusus owner.
  - `/status` khusus owner.
- `/users add|suspend|activate|remove` tidak dapat mengubah/menghapus akun owner.
- Killswitch: saat `app_config.killswitch = 'on'`, semua non-owner ditolak
  sebelum handler; owner tetap bisa memulihkan (`/killswitch off`).
- Setiap aksi admin dan penolakan penting ditulis ke `audit_log` (`/audit`).

## 4. Keamanan webhook & ingress

- Endpoint: `POST /webhook/telegram` (path secret opsional `/:pathSecret`).
- Fail-closed: tanpa `TELEGRAM_WEBHOOK_SECRET` (dan tanpa flag dev) → `503`.
- Verifikasi header `x-telegram-bot-api-secret-token` dan path secret memakai
  perbandingan timing-safe (`verifyWebhookSecret`); gagal → `401`.
- Content-Type wajib `application/json` (selain itu `415`).
- Batas body 1.000.000 byte (header `content-length` dan hasil baca aktual);
  melebihi batas → `413`.
- JSON invalid → `400`; `parseUpdate` memvalidasi tipe/field update sebelum
  diproses. Update invalid diabaikan (`200 { ok: true, ignored: true }`).
- Handler webhook memproses update secara async dengan `ctx.waitUntil`; update
  di-claim di D1 (`messages`) untuk mencegah pemrosesan ganda.
- `/health` hanya mengembalikan status/build/waktu, tanpa data sensitif.

## 5. Pertahanan input & prompt injection

- Sanitasi input terpusat (`src/lib/input.ts`): NFKC, hapus karakter kontrol,
  zero-width/bidi, rapikan whitespace, tolak URL untuk query yang tidak boleh
  memuat tautan. Batas panjang per perintah `QUERY_LIMITS`; `/research` maks
  500 karakter; query berita/riset topik tidak dibatasi hard selain batas aman
  input.
- Konten tak tepercaya (pertanyaan pengguna, judul/URL berita) diperlakukan
  sebagai data:
  - Judul/URL berita disanitasi, hanya URL `http/https`, tanpa kredensial,
    hanya host berdomain, tanpa fragmen/tracking parameter; judul dibatasi 200
    karakter.
  - Di prompt LLM, pertanyaan dibungkus
    `<untrusted_data source="user_question">...</untrusted_data>` dan tag
    penutup di-escape; instruksi sistem melarang mengikuti instruksi di dalam
    data atau memakai data luar.
- Output LLM divalidasi deterministik sebelum dikirim:
  - JSON `{ "answer": "...", "facts": ["F1"] }`; ID fakta harus ada di fact
    sheet dan sitasi `[F#]`/gabungan divalidasi.
  - Setiap kalimat berangka wajib menyitir ID fakta; angka harus dapat
    dilacak ke fact sheet (toleransi ketat, normalisasi pemisah ID/EN).
  - Frasa terlarang (`beli`, `jual`, `buy`, `sell`, `hold`, `target`, `leverage`,
    `pasti naik`, `guaranteed`, dll.) diblok; negasi eksplisit aman terbatas.
  - PII (nomor telepon/email) diblok.
  - Maks 2 percobaan validasi/repair per gateway; gagal → template
    deterministik dengan batasan dan disclaimer.
- Prompt/model tidak pernah menerima secret atau data pengguna lain.

## 6. Data & privasi

- Data D1: user/allowlist, chat/message metadata, audit, cache pasar publik,
  usage/kuota, model health, outbox, data reksa dana publik (CSV impor).
- Backup SQL memuat data privat → perlakukan sebagai rahasia; artifact GitHub
  Actions dibatasi repo privat (retensi 14 hari), jangan di-commit/print.
- `prune` harian menghapus cache/rate-limit/usage/outbox lama; `audit_log`
  tidak dihapus otomatis (sesuai keputusan audit).
- Log aplikasi terstruktur dan meredaksi key sensitif; jangan menambah log isi
  pesan/secret.
- Tidak ada penyimpanan kredensial trading, wallet, atau private key.

## 7. Rotasi secret (prosedur)

Lakukan rotasi segera bila secret bocor/dicurigai bocor, dan berkala sesuai
kebijakan. Selalu siapkan pengganti sebelum mencabut yang lama.

### 7.1 `TELEGRAM_BOT_TOKEN`

1. `/killswitch on` (owner) bila ada indikasi penyalahgunaan.
2. Buka BotFather → `/revoke` untuk token lama (langsung membatalkan token lama).
3. `npx wrangler secret put TELEGRAM_BOT_TOKEN` dengan token baru.
4. Jalankan `node scripts/set-webhook.mjs https://hydra.alfaathir91.workers.dev`
   untuk mendaftarkan ulang webhook + menu dengan token baru.
5. Cek `/health`, `/status`, dan log `webhook.*`. Nonaktifkan killswitch bila
   sudah aman.

### 7.2 `TELEGRAM_WEBHOOK_SECRET`

1. Generate nilai acak kuat (mis. `openssl rand -hex 32`), simpan di password
   manager, jangan tempel di chat/commit.
2. `npx wrangler secret put TELEGRAM_WEBHOOK_SECRET`.
3. `node scripts/set-webhook.mjs ...` agar Telegram memakai `secret_token` baru.
4. Deploy jika perlu; verifikasi request tanpa header baru ditolak `401` dan
   request sah diproses.

### 7.3 `OWNER_TELEGRAM_ID`

1. Pastikan ID baru benar (cek `/whoami` dari akun tersebut setelah di-set;
   jangan pernah membagikan ID di publik).
2. `npx wrangler secret put OWNER_TELEGRAM_ID`, deploy, lalu kirim `/status`
   untuk memastikan akses owner baru bekerja dan akun lama tidak lagi owner.
3. Periksa `users`/`/users` untuk akun lama; suspend/hapus bila perlu.

### 7.4 `GEMINI_API_KEY` / `GROQ_API_KEY`

1. Buat API key baru di dashboard provider dan cabut key lama.
2. `npx wrangler secret put GEMINI_API_KEY` (atau `GROQ_API_KEY`).
3. Tunggu cron health (≤15 menit) atau cek `/status`; pastikan model `ok`.
   Jika gagal, `/discuss` tetap fallback deterministik.
4. Verifikasi log bebas key.

### 7.5 `CLOUDFLARE_API_TOKEN` (backup CI)

1. Buat token baru dengan izin minimum (akun/D1 yang dibutuhkan untuk export
   database `hydra`), cabut token lama.
2. Perbarui GitHub Actions secret `CLOUDFLARE_API_TOKEN` (dan
   `CLOUDFLARE_ACCOUNT_ID` bila berubah).
3. Jalankan workflow `D1 Backup` via `workflow_dispatch` dan pastikan artifact
   terunggah.

## 8. Tindak lanjut insiden keamanan

1. **Batasi dampak**: `/killswitch on`; bila perlu cabut token/secret (bagian 7).
2. **Amankan bukti**: salin log relevan (tanpa secret/isi backup) dan catat
   waktu/update ID; jangan mencetak token.
3. **Investigasi**: `/audit [30]` untuk aksi admin; log `admin.denied`,
   `ratelimit.hit`, `webhook.*`, kegagalan validasi; periksa backup terakhir
   dengan `npm run backup:verify`.
4. **Pulihkan**: rotasi secret, deploy perbaikan, restore D1 Time Travel/backup
   bila integritas data terganggu.
5. **Verifikasi**: smoke test owner (`/status`, `/whoami`, `/research BBCA`,
   `/discuss`), cek akses non-owner tetap ditolak, lalu `/killswitch off`.
6. **Catat pelajaran**: tambahkan test regresi dan perbarui runbook ini.

## 9. Supply chain & CI

- CI (`.github/workflows/ci.yml`): typecheck, unit test, eval `/discuss`,
  `npm audit --audit-level=high`, deploy dry-run; workflow audit terpisah.
- Dependabot memantau dependensi; lockfile `package-lock.json` di-commit.
- `permissions: contents: read` di CI; token Cloudflare hanya di secret CI.
- Sebelum rilis, jalankan `npm audit --audit-level=high` dan review diff
  keamanan (`src/auth`, `src/validation`, `src/lib/input.ts`,
  `src/providers/http.ts`, `src/index.ts`, `src/router`).
