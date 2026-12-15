# HYDRA — Product Requirements Document (PRD)

| Field | Value |
|---|---|
| Product | HYDRA |
| Type | Private multi-asset financial research bot on Telegram |
| Document version | 1.0 |
| Date | 15 Desember 2026 |
| Status | Draft untuk review |
| Target stack | TypeScript · Cloudflare Workers · D1 · Cron Triggers · OpenRouter |
| Users | 1 owner + 3–5 trusted users |
| Primary market | Indonesia (IDX, IDR FX, reksa dana), kripto global |

---

## 1. Ringkasan

HYDRA adalah asisten riset keuangan **privat** berbasis Telegram untuk satu owner dan lingkaran kecil pengguna tepercaya. HYDRA menyatukan riset empat kelas aset dalam satu percakapan:

- **Saham Indonesia (IDX)**
- **Forex** (pair IDR dan pair mayor)
- **Reksa dana Indonesia**
- **Kripto global** yang sudah listing di exchange besar

HYDRA **bukan** penasihat keuangan, **bukan** alat trading, dan **bukan** platform investasi. HYDRA merangkum data pasar, menghitung indikator secara deterministik, menyajikan berita, dan menarasikan hasilnya dengan sitasi sumber serta timestamp.

---

## 2. Masalah yang dipecahkan

1. Riset multi-aset tersebar di banyak situs, aplikasi broker, dan spreadsheet.
2. Data pasar Indonesia (IDX, reksa dana) jarang terintegrasi dalam satu alat yang ringan.
3. Asisten AI umum sering mengarang angka, tanpa timestamp, tanpa sumber, dan tanpa ketidakpastian.
4. Terminal riset profesional mahal dan ditujukan untuk desktop, bukan percakapan privat.
5. Pengguna ritel butuh ringkasan yang jujur: apa yang diketahui, dari mana, kapan, dan apa batasannya.

---

## 3. Visi dan prinsip produk

**Visi:** satu percakapan privat yang menjawab pertanyaan riset pasar Indonesia dan global dengan angka yang bisa ditelusuri, bukan opini yang dikarang.

**Prinsip wajib:**

1. **Angka dihitung kode, bukan LLM.** Semua perhitungan numerik (return, indikator, drawdown, NAV changes) dibuat oleh kode TypeScript deterministik.
2. **Setiap output menyertakan** sumber, timestamp data, asumsi, tingkat ketidakpastian, dan batasan.
3. **Tidak pernah** memberi instruksi beli/jual/hold, leverage, target harga pribadi, atau prediksi profit terjamin.
4. **Data sebelum narasi.** Adapter data mengambil fakta; LLM hanya menarasikan fact sheet.
5. **Untrusted by default.** Semua konten berita/provider diperlakukan sebagai data, bukan instruksi.
6. **Hampir nol biaya.** MVP harus berjalan di free tier Cloudflare, provider gratis, dan LLM free tier dengan cap keras.
7. **Privat.** Hanya allowlist numerik Telegram ID yang dapat memakai bot.

---

## 4. Persona dan peran

| Peran | Deskripsi | Dapat melakukan |
|---|---|---|
| **Owner** | Pemilik bot, di-bootstrap dari `OWNER_TELEGRAM_ID` | Semua riset + administrasi user, budget, audit, killswitch |
| **Trusted user** | Analis yang diundang owner via ID Telegram | Riset sesuai permission yang diberikan |
| **Unknown user** | Tidak ada di allowlist | Ditolak dengan pesan generik |

Permission key (detail di `SECURITY_AND_ACCESS_CONTROL.md`):

`research.stock`, `research.fx`, `research.fund`, `research.crypto`, `analysis.technical`, `analysis.scenario`, `analysis.simulation`, `admin.users`, `admin.audit`.

---

## 5. Ruang lingkup MVP

**Masuk MVP:**

- Bot Telegram privat dengan allowlist dan peran.
- Perintah riset: `/research`, `/ta`, `/news`, `/sources`, `/status`, `/whoami`, `/help`, `/start`, `/feedback`.
- Empat vertikal riset: saham IDX, forex, reksa dana Indonesia, kripto global.
- Dataset NAV reksa dana yang dirawat owner (impor CSV → D1).
- Technical analysis deterministik: SMA/EMA, RSI, MACD, Bollinger Bands, ATR, volume average, support/resistance sederhana.
- Berita pasar dari GDELT + sumber resmi (SEC untuk US; situs resmi IDX/emiten bila tersedia).
- Validasi output: lint frasa terlarang, cek trace angka, cek sitasi.
- Memori riset per user: catatan tesis/pertanyaan terbuka yang bisa dirujuk lagi.
- Admin: `/users`, `/budget`, `/audit`, `/killswitch`.
- Audit log, quota per user, killswitch.
- Cron harian: ingest NAV (jika ada file baru), cleanup retensi.

**Tidak masuk MVP (post-MVP):**

- Alert harga otomatis, watchlist, portfolio tracking.
- Simulasi historis / scenario analysis penuh (ditunda sesuai keputusan produk).
- Screener, chart image, export PDF.
- Saham US / reksa dana US sebagai vertikal penuh (hanya sebagai data tambahan bila murah).
- Integrasi akun broker (Pintu, Ajaib, Bibit) dalam bentuk apa pun.
- Web dashboard, multi-bahasa penuh, billing.

---

## 6. Kebutuhan fungsional

### FR-01 Onboarding dan autentikasi

- Owner dikenali dari `OWNER_TELEGRAM_ID` (secret), otomatis menjadi admin.
- Trusted user ditambahkan owner via `/users add <telegram_id> <role>`.
- Pesan dari ID di luar allowlist ditolak dengan teks generik tanpa membocorkan konfigurasi.
- Bot hanya merespons di private chat; grup diabaikan atau ditolak.

**Kriteria penerimaan:** user allowlisted mendapat `/help`; non-allowlisted mendapat penolakan; owner dapat menambah/menghapus user.

### FR-02 Perintah dasar

- `/start` menyapa dan menjelaskan kemampuan + batasan.
- `/help` menampilkan daftar perintah sesuai permission user.
- `/whoami` menampilkan Telegram ID, peran, dan permission.
- `/status` menampilkan kondisi sistem: build, sumber data aktif, freshness, sisa budget LLM harian.

### FR-03 Riset saham IDX

- Input: ticker IDX (mis. `BBCA`, `TLKM`) atau format `.JK`.
- Output: harga terakhir + perubahan, rentang 52 minggu, volume, ringkasan fundamental tersedia (bila ada sumber), TA inti, berita terkait.
- Wajib menampilkan timestamp data dan sumber.

### FR-04 Riset forex

- Input: pair (`USDIDR`, `EURUSD`, `SGDIDR`, `JPYIDR`).
- Output: kurs referensi, perubahan harian, konteks bank sentral (bila tersedia), berita terkait.
- Sumber utama: Frankfurter (ECB) dan Yahoo Finance untuk pair IDR.

### FR-05 Riset reksa dana Indonesia

- Input: kode/nama reksa dana dari katalog D1.
- Output: NAB terakhir + tanggal, return 1 bulan/1 tahun/YTD (dihitung dari NAB), kategori, manajer investasi, AUM bila ada di dataset, disclaimer bahwa NAB dipublikasikan harian/berkala.
- Sumber: dataset owner (dari OJK/fund manager/Bareksa dengan kepatuhan ToS), bukan scraping otomatis tanpa izin.

### FR-06 Riset kripto

- Input: simbol (`BTC`, `ETH`, `SOL`).
- Output: harga (IDR dan USD bila tersedia), market cap, volume, perubahan 24 jam/7 hari, TA inti, berita.
- Hanya aset yang sudah listing; tidak menyediakan wallet, address, atau transaksi.

### FR-07 Technical analysis

- Menghitung minimal: SMA 20/50/200 (bila data cukup), EMA 21, RSI 14, MACD 12/26/9, Bollinger 20/2, ATR 14, volume MA 20.
- Menjelaskan arti indikator secara netral, tanpa framing entry/exit.
- Menyebut jumlah bar dan timeframe yang dipakai.

### FR-08 News intelligence

- Mengambil berita terbaru terkait aset/pasar dari GDELT dan sumber resmi.
- Deduplikasi, pemetaan ke aset, ranking sederhana (recency + relevansi kata kunci).
- Setiap item: judul, sumber, waktu, URL bila ada.
- Ringkasan naratif diberi label "ringkasan AI" dan tidak boleh menambah klaim angka baru.

### FR-09 Validasi dan sitasi

- Output wajib lolos lint frasa terlarang (beli, jual, hold, leverage, target harga, jaminan profit).
- Setiap angka dalam narasi harus cocok dengan fact sheet (toleransi pembulatan).
- Setiap klaim eksternal harus punya sumber bernomor.

### FR-10 Administrasi (owner)

- `/users list|add|remove|grant|revoke`
- `/budget` menampilkan pemakaian LLM hari ini/bulan ini dan sisa cap.
- `/audit [n]` menampilkan entri audit terakhir.
- `/killswitch on|off` menghentikan pemrosesan pesan non-owner.

### FR-11 Audit dan killswitch

- Setiap request dicatat: user, chat, perintah, skill, provider yang dipanggil, token LLM, status, durasi, error.
- Konten pesan tidak dicatat secara default (redaksi).
- Killswitch instan via D1 `app_config`.

### FR-12 Memori riset

- User dapat menyimpan catatan riset (`/remember <teks>`) dan melihatnya (`/memory`).
- Memori berlaku per user dan dirujuk sebagai konteks, dengan batas ukuran.

### FR-13 Feedback

- `/feedback <teks>` menyimpan umpan balik ke D1 untuk evaluasi.

---

## 7. Kebutuhan non-fungsional

| ID | Kebutuhan | Target |
|---|---|---|
| NFR-01 | Latensi | Ack < 2 dtk; jawaban riset < 30 dtk (p95) |
| NFR-02 | Biaya | MVP $0/bulan; LLM hanya free tier dengan cap keras |
| NFR-03 | Keamanan | Secret hanya di Worker secrets; webhook terverifikasi; SSRF dicegah |
| NFR-04 | Privasi | Tanpa log isi pesan; retensi 90 hari (konfigurabel) |
| NFR-05 | Reliabilitas | Degradasi graceful saat provider gagal; partial answer lebih baik daripada diam |
| NFR-06 | Maintainability | Adapter provider terisolasi; satu file per skill; typed end-to-end |
| NFR-07 | Testability | Unit, contract, integration, golden, safety tests |
| NFR-08 | Observability | Structured logs + audit log + usage ledger |
| NFR-09 | Bahasa | Bahasa Indonesia default; istilah teknis Inggris dipertahankan |
| NFR-10 | Freshness | Setiap data ditandai `asOf`, `fetchedAt`, dan status stale |
| NFR-11 | Compliance | Tanpa nasihat keuangan personal; disclaimer pendek di setiap jawaban |

---

## 8. Format respons standar

```
📊 BBCA.JK · Bank Central Asia
━━━━━━━━━━━━━━━━━━━━
Harga   Rp5.725  (−1,29%)
Volume  108,5 jt
52W     Rp4.740 – Rp8.375
Data    15 Des 2026 15:05 WIB · Yahoo Finance (delay)
━━━━━━━━━━━━━━━━━━━━
📈 Teknikal (daily, 250 bar)
RSI14 42 · MACD bearish · SMA20 di atas harga
⚠️ Indikator diskriptif, bukan sinyal.

📰 Berita
1) … (CNBC Indonesia, 15 Des 09:12 WIB)
2) … (Bisnis.com, 14 Des 18:40 WIB)

🔎 Membaca angka
- Return 1 bulan −4,2% dihitung dari close 1 Des.
- Asumsi: harga penutupan harian, tanpa penyesuaian dividen.

📚 Sumber
[1] Yahoo Finance chart API · …
[2] GDELT · …

Batas: data dapat tertunda; bukan nasihat keuangan.
```

Aturan: maksimal 4.096 karakter per pesan (dipecah bila perlu), HTML Telegram aman, tanpa tabel lebar.

---

## 9. Perintah dan permission

| Perintah | Owner | Trusted | Keterangan |
|---|---|---|---|
| `/start`, `/help`, `/whoami`, `/status` | ✅ | ✅ | Dasar |
| `/research <symbol>` | ✅ | ✅ (per aset) | Riset ringkas multi-aspek |
| `/ta <symbol>` | ✅ | ✅ | Technical analysis deterministik |
| `/news <topic>` | ✅ | ✅ | Berita terbaru |
| `/sources` | ✅ | ✅ | Daftar provider aktif + freshness |
| `/remember`, `/memory` | ✅ | ✅ | Memori riset pribadi |
| `/feedback` | ✅ | ✅ | Umpan balik |
| `/users`, `/budget`, `/audit`, `/killswitch` | ✅ | ❌ | Admin |

---

## 10. Alur utama

**Alur riset:**

1. Telegram mengirim update ke `POST /webhook/telegram` dengan secret header.
2. Worker memverifikasi secret dan `update_id` (dedupe).
3. User dicocokkan ke allowlist; permission dicek.
4. Router deterministik mengenali perintah dan simbol.
5. Skill planner memilih skill dan provider yang dibutuhkan.
6. Adapter mengambil data secara paralel (dengan cache).
7. Modul deterministik menghitung fact sheet.
8. Satu panggilan LLM menyintesis narasi dari fact sheet (opsional; bisa fallback template).
9. Validator menjalankan lint + numeric trace + sitasi.
10. Renderer menyusun pesan Telegram dan mengirim balasan.
11. Semua langkah dicatat ke audit/usage.

**Alur ditolak:** user tidak dikenal → satu balasan generik → audit `denied` → selesai.

**Alur provider gagal:** tampilkan data yang berhasil + tandai bagian yang gagal; jangan menebak.

---

## 11. Status dan pesan error

| Kode | Pesan user |
|---|---|
| `SYMBOL_NOT_FOUND` | "Simbol tidak ditemukan. Contoh: BBCA, USDIDR, BTC." |
| `PROVIDER_UNAVAILABLE` | "Sumber data {nama} sedang tidak tersedia. Bagian lain tetap ditampilkan." |
| `STALE_DATA` | "Data terakhir {waktu}. Mungkin tertunda." |
| `RATE_LIMITED` | "Terlalu banyak permintaan. Coba lagi dalam {n} menit." |
| `BUDGET_EXCEEDED` | "Kuota analisis harian habis. Ringkasan data mentah tetap tersedia." |
| `KILLSWITCH_ACTIVE` | "Layanan sedang dihentikan sementara oleh admin." |
| `INVALID_INPUT` | "Format tidak dikenali. Ketik /help." |
| `INTERNAL` | "Terjadi kesalahan internal. Kode: {ref}." |

---

## 12. Akses dan privasi

- Hanya Telegram ID dalam allowlist.
- Tidak ada registrasi publik, subscription, atau pembayaran.
- Data tersimpan di D1: user, sesi, run, snapshot, audit, feedback, memori.
- Isi pesan tidak disimpan mentah secara default; hanya metadata + ringkasan terstruktur.
- Retensi default 90 hari untuk log/audit detail; memori user disimpan sampai dihapus user.

---

## 13. Keamanan

Mengikuti `SECURITY_AND_ACCESS_CONTROL.md`: verifikasi secret webhook, rate limit, validasi input, allowlist URL provider, perlindungan prompt injection, lint output, killswitch, audit.

---

## 14. Batasan dan disclaimer

- Data dapat tertunda, tidak lengkap, atau berhenti tanpa pemberitahuan (terutama provider tidak resmi).
- NAB reksa dana bergantung pada dataset yang dirawat owner.
- HYDRA tidak dapat memverifikasi berita; HYDRA mengutip, bukan menjamin.
- HYDRA bukan penasihat keuangan dan tidak memberi rekomendasi personal.

---

## 15. Kriteria penerimaan MVP

- [ ] Owner dan minimal 1 trusted user dapat memakai bot.
- [ ] Non-allowlisted user ditolak tanpa kebocoran info.
- [ ] `/research` berfungsi untuk 1 saham IDX, 1 pair FX, 1 reksa dana, 1 kripto.
- [ ] `/ta` menghasilkan indikator yang sama dengan unit test.
- [ ] `/news` menampilkan minimal 3 berita terdeduplikasi dengan waktu.
- [ ] Setiap jawaban riset menampilkan sumber + timestamp + batasan.
- [ ] Lint frasa terlarang 100% memblokir kasus uji.
- [ ] Angka narasi 100% cocok dengan fact sheet pada kasus uji.
- [ ] Budget LLM tidak pernah melewati cap harian di pengujian.
- [ ] Killswitch menghentikan pemrosesan dalam < 1 menit.
- [ ] Audit log mencatat setiap request.
- [ ] CI: typecheck, lint, unit, integration, dry-run deploy lulus.

---

## 16. Metrik keberhasilan

- Jawaban riset yang berhasil ≥ 95% untuk simbol yang didukung (dengan data tidak stale).
- Nol pelanggaran frasa terlarang di produksi.
- Nol respons ke user non-allowlisted selain penolakan generik.
- Biaya LLM ≤ cap (mulai $0, naik hanya bila modal tersedia).
- Waktu jawab p95 < 30 detik.

---

## 17. MVP vs masa depan

| Area | MVP | Masa depan |
|---|---|---|
| Saham | IDX | + US/EU |
| Reksa dana | ID via CSV owner | + US funds, analisis alokasi |
| Kripto | Top listed | + on-chain ringan |
| Analisis | TA + berita + validasi | + fundamental, skenario, simulasi |
| Interaksi | Perintah + chat bebas terbatas | + alert, watchlist, portfolio opt-in |
| LLM | Free tier + cap | + model berbayar bila budget |

---

## 18. Pertanyaan terbuka

1. Sumber resmi CSV NAV reksa dana mana yang akan dirawat owner (OJK / manajer investasi / export broker)?
2. Apakah saham US dimasukkan di MVP bila gratis (Yahoo/SEC) atau ditunda?
3. Bahasa dokumen pengguna final: Indonesia penuh atau campuran?
4. Kapan Cloudflare Paid ($5) diaktifkan setelah ada modal?
5. Apakah perlu mode grup Telegram di masa depan? (default: tidak)
