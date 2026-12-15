# HYDRA — Product Scope

| Field | Value |
|---|---|
| Document version | 1.0 |
| Date | 15 Desember 2026 |
| Status | Draft |
| Companion docs | `PRD.md`, `SKILL_CATALOG.md`, `SECURITY_AND_ACCESS_CONTROL.md` |

Dokumen ini menetapkan **apa yang HYDRA kerjakan, apa yang tidak**, dan di mana batasnya. Bila ada konflik dengan dokumen lain, `PRODUCT_SCOPE.md` menang untuk pertanyaan cakupan.

---

## 1. Tujuan dokumen

- Menjaga fokus MVP.
- Mencegah scope creep (trading, alerts, dashboard, portfolio).
- Menjadi acuan untuk menolak fitur yang tidak diminta.
- Menjelaskan batas antara "riset" dan "nasihat keuangan personal".

---

## 2. In scope

### 2.1 Kelas aset

| Kelas | Cakupan MVP | Sumber data utama |
|---|---|---|
| **Saham IDX** | Ticker IDX (BBCA, TLKM, dll.) | Yahoo Finance `.JK` (tidak resmi), IDX publik bila bisa diakses |
| **Forex** | Pair IDR (USDIDR, SGDIDR, JPYIDR) + mayor (EURUSD, USDJPY, GBPUSD) | Frankfurter/ECB, Yahoo Finance |
| **Reksa dana Indonesia** | Katalog + NAB dari dataset owner | CSV owner yang diimpor ke D1 (OJK/fund manager/Bareksa dengan kepatuhan ToS) |
| **Kripto** | Aset global yang sudah listing (BTC, ETH, SOL, dll.) | CoinGecko Demo, Yahoo Finance |
| **Makro ringan** | BI rate, inflasi, kurs referensi bila tersedia | FRED (opsional), Bank Indonesia manual |

### 2.2 Kemampuan

- Percakapan privat Telegram berbasis perintah + bahasa bebas terbatas.
- Riset ringkas per aset: harga/snapshot, TA inti, berita, sumber, batasan.
- Technical analysis deterministik yang dijelaskan netral.
- News intelligence: agregasi, dedupe, atribusi.
- Validasi output dan traceability angka.
- Memori riset pribadi (catatan yang bisa dirujuk).
- Administrasi user, budget, audit, killswitch.

### 2.3 Konteks broker (hanya informasi)

Pengguna menyebut Pintu, Ajaib, atau Bibit sebagai tempat mereka bertransaksi. HYDRA:

- Boleh menyebut konteks tersebut di percakapan.
- **Tidak** menghubungkan akun, tidak membaca saldo, tidak membuat order, tidak menyimpan kredensial broker.

---

## 3. Out of scope (permanen)

Dilarang di semua versi, bukan hanya MVP:

1. Eksekusi trading, order, atau routing ke broker mana pun.
2. Dompet kripto, private key, seed phrase, withdrawal, atau transfer.
3. Rekomendasi beli/jual/hold personal, target harga personal, ukuran posisi, atau strategi leverage.
4. Prediksi profit terjamin atau klaim hasil pasti.
5. Manajemen aset atau kuasa transaksi.
6. Penyimpanan kredensial akun broker/exchange.

## 4. Out of scope (MVP, mungkin post-MVP)

1. Alert harga dan notifikasi otomatis.
2. Watchlist dan portfolio tracking.
3. Simulasi historis dan skenario (ditunda sesuai keputusan produk).
4. Screener lebih dari filter dasar.
5. Chart image/PDF export.
6. Saham US dan reksa dana US sebagai vertikal penuh.
7. Mode grup Telegram.
8. Web dashboard publik atau akun publik.
9. Billing/subscription.
10. Multi-bahasa penuh (default Indonesia).

---

## 5. Batas "riset" vs "nasihat"

| HYDRA boleh | HYDRA tidak boleh |
|---|---|
| Menjelaskan apa itu RSI dan berapa nilainya | "RSI rendah, sekarang saatnya beli" |
| Menampilkan return historis | "Tahun depan naik 20%" |
| Menampilkan risiko/volatilitas terukur | "Risiko rendah, aman untuk kamu" |
| Membandingkan dua aset secara faktual | "Pilih BBCA daripada TLKM untuk kamu" |
| Menjelaskan skenario ("jika suku bunga turun, secara historis …") | "Skenario ini pasti terjadi" |
| Menyebut berita | Menyimpulkan berita sebagai sinyal trading |
| Menjelaskan cara kerja leverage | Menyarankan leverage atau ukuran posisi |

Aturan bahasa wajib ada di setiap output:

> "Ini riset informasi, bukan nasihat keuangan."

---

## 6. Prioritas MVP (urutan build)

1. Infrastruktur: Worker, webhook, D1, allowlist.
2. Adapter data: saham IDX, FX, kripto, berita.
3. Skill riset + TA + berita + validasi.
4. Dataset reksa dana (CSV → D1) + skill fund research.
5. Memori riset, admin, audit, killswitch.
6. Uji keamanan dan beta bersama 3–5 user.

---

## 7. Asumsi

- Pengguna memiliki Telegram dan akun Cloudflare.
- Data gratis boleh dipakai untuk penggunaan pribadi/internal.
- IDX dan reksa dana diprioritaskan karena pengguna berada di Indonesia.
- Volume pemakaian rendah dan tidak merata (3–5 user, bursty).
- Budget awal $0; penambahan fitur berbayar menunggu modal.

## 8. Dependensi

- Telegram Bot API dan webhook HTTPS.
- Cloudflare Workers + D1 + Cron.
- OpenRouter (primary) dan/atau Gemini free tier.
- Yahoo Finance, Frankfurter, CoinGecko, GDELT.
- File CSV NAB reksa dana dari owner.

## 9. Risiko produk

| Risiko | Dampak | Mitigasi |
|---|---|---|
| Provider gratis berubah/diblokir | Data berhenti | Adapter terisolasi + multi-sumber |
| Data IDX tidak resmi | Akurasi/legal | Tandai "tidak resmi", tampilkan sumber, cegah klaim resmi |
| Dataset NAB usang | Info menyesatkan | Tampilkan tanggal NAB + status stale |
| LLM halusinasi | Kepercayaan rusak | Fact sheet deterministik + validator |
| Prompt injection via berita | Perilaku menyimpang | Konten untrusted, output schema ketat |
| Persepsi "nasihat" | Risiko hukum/reputasi | Lint bahasa + disclaimer + desain netral |

## 10. Keputusan yang sudah dikunci

- Telegram sebagai satu-satunya surface MVP.
- Indonesia-first; kripto global only-listed.
- Tanpa eksekusi trading, tanpa wallet.
- Deterministik untuk angka; LLM hanya narasi.
- Privat via allowlist.
- Biaya mendekati nol sampai ada modal.
