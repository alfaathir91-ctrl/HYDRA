# HYDRA — Competitive Analysis

| Field | Value |
|---|---|
| Document version | 1.0 |
| Date | 15 Desember 2026 |
| Status | Draft |
| References | Koyfin, OpenBB, Fiscal.ai, TradingView, Perplexity |

Tujuan: mengambil **konsep terbaik** dari lima produk referensi tanpa menjiplak kode, merek, teks, atau desain antarmuka mereka.

> Catatan verifikasi: Koyfin, OpenBB, dan TradingView diperiksa langsung dari situs/repo resmi. Fiscal.ai mengembalikan HTTP 429 saat diambil dan halaman Perplexity minim konten, sehingga bagian keduanya ditandai [terbatas] dan harus diverifikasi ulang sebelum dijadikan dasar keputusan.

---

## 1. Koyfin

**Positioning.** Platform investasi untuk advisor dan investor individu; alternatif terminal Bloomberg/FactSet yang lebih ringan.

**Core capabilities.**
- Dashboard multi-aset dan watchlist.
- Equity screener (klaim situs: 100K+ sekuritas, 5.900+ filter).
- Macro dashboards, grafik lanjutan, pencarian transkrip earnings.
- Laporan siap-klien.

**Cakupan data (dari halaman resmi).** Saham, ETF, reksa dana, government yields, indeks, mata uang, komoditas, ekonomi global, transkrip, kripto, berita.

**Information architecture.** Workspace → dashboard → widget (chart/tabel/news/screener) → halaman detail ticker. Navigasi berbasis kelas aset dan alat.

**User workflow.** Cari ticker → tambah ke dashboard/watchlist → bandingkan dengan aset lain → saring dengan screener → susun laporan.

**Data presentation.** Tabel padat, charting kuat, komparasi lintas aset, tema terang/gelap, layout kustom.

**Research experience.** Analitis dan visual; bukan conversational.

**Strengths.** Cakupan multi-aset luas; kustomisasi; screener dalam; ada tier gratis.

**Limitations.** Web-first; kurva belajar; data real-time penuh berbayar.

**Relevan untuk HYDRA.** Format snapshot multi-aset yang padat namun terbaca, konsep watchlist sebagai konteks, dan disiplin "data coverage adalah peta produk". HYDRA tidak meniru dashboard-nya.

---

## 2. OpenBB

**Positioning.** "Open Data Platform for analysts, quants and AI agents" — infrastruktur data keuangan terbuka dengan model *connect once, consume everywhere*.

**Status penting (2026).** OpenBB mengumumkan seluruh suite (Workspace, ODP, Copilot, Excel Add-in) dilepas sebagai open source dengan lisensi permisif; Open Data Platform di GitHub berlisensi **Apache-2.0**, dan Workspace distewardkan ke FINOS (Linux Foundation) serta OpenBQ.

**Core capabilities.**
- Integrasi provider data → satu antarmuka Python/REST/MCP.
- Standardisasi output antar provider.
- Workspace UI untuk analis, Copilot AI, Excel add-in.
- Ekosistem backend/agent pihak ketiga.

**Information architecture.** Provider extension → router/namespace command (equity, crypto, economy, …) → serializer output → konsumen (CLI, API, Workspace, agent).

**User workflow.** Install SDK → `pip install openbb` → panggil `obb.equity.price.historical("AAPL")` → konsumsi sebagai dataframe/JSON, atau hubungkan backend ke Workspace.

**Data presentation.** Dataframe/tabel, widget, chart di Workspace.

**Strengths.** Arsitektur adapter justru yang ingin ditiru HYDRA; lisensi permisif memungkinkan reuse dengan atribusi; fokus AI-agent/MCP.

**Limitations.** Python-heavy, tidak berjalan di Cloudflare Workers; kualitas data bergantung provider; UI enterprise berat.

**Relevan untuk HYDRA.** Pola **provider → normalisasi → konsumen** adalah fondasi arsitektur HYDRA. Bila ada kode yang diadaptasi (mis. konsep normalisasi), wajib memuat atribusi Apache-2.0 dan NOTICE bila ada.

---

## 3. Fiscal.ai [terbatas]

**Positioning.** Riset keuangan berbasis AI untuk investor profesional, berorientasi fundamental dan *source-grounded*.

**Core capabilities (sebagian terverifikasi).** Analisis laporan keuangan, transkrip earnings, model finansial, pencarian dokumen SEC dengan sitasi.

**Strengths.** Jawaban yang mengutip sumber asli; fokus pada data fundamental terstruktur.

**Limitations.** Situs tidak dapat diverifikasi penuh saat audit (HTTP 429); cakupan Indonesia kemungkinan nol.

**Relevan untuk HYDRA.** Prinsip **setiap angka harus dapat dilacak ke sumber** (fact sheet + sitasi bernomor) dan larangan narasi yang mengarang angka. HYDRA menerapkan ini sebagai validator deterministik, bukan sekadar gaya penulisan.

---

## 4. TradingView

**Positioning.** "Where the world does markets" — komunitas 100 juta trader dan investor, charting, ideas, screener, broker.

**Core capabilities.**
- Supercharts dan ratusan indikator (Pine Script).
- Ideas komunitas, berita pasar, kalender earnings/IPO.
- Yield curve, bond screener, integrasi broker.

**Information architecture.** Halaman simbol (chart-first) → ideas/scripts → hub pasar → komunitas → broker.

**User workflow.** Buka simbol → analisis chart dengan indikator → baca ideas → menuju broker untuk eksekusi.

**Data presentation.** Chart-first dengan overlay indikator, timeframe switch, tabel movers (gainers/losers/volume).

**Strengths.** Charting terbaik di kelasnya; ekosistem indikator; familiar bagi pengguna Indonesia.

**Limitations.** Berorientasi trading; ideas komunitas penuh sinyal beli/jual dan target harga; widget proprietary terbatas untuk web.

**Relevan untuk HYDRA.** Kosakata indikator standar (SMA/EMA, RSI, MACD, Bollinger, ATR) dan tabel movers per aset. HYDRA menghindari framing "setup entry/exit", bias long/short, dan ideas bergaya sinyal.

---

## 5. Perplexity [terbatas]

**Positioning.** Answer engine conversational dengan sitasi inline dan pertanyaan lanjutan.

**Core capabilities (umum).** Jawaban dengan sumber bernomor, follow-up, mode fokus, deep research.

**Information architecture.** Query → jawaban sintesis + daftar sumber → thread follow-up.

**Strengths.** Kepercayaan lewat sitasi; UX ringan; follow-up natural.

**Limitations.** Kualitas sumber bervariasi; tidak ada validasi angka deterministik; bukan alat khusus pasar.

**Relevan untuk HYDRA.** Format jawaban ber-sitasi dengan timestamp sumber, konteks follow-up per chat, dan transparansi "apa yang diketahui vs tidak".

---

## 6. Feature comparison matrix

| Kapabilitas | Koyfin | OpenBB | Fiscal.ai | TradingView | Perplexity | **HYDRA (target)** |
|---|---|---|---|---|---|---|
| Multi-aset (saham/FX/fund/kripto) | ✅ | ✅ | ⚠️ fundamental | ✅ | ⚠️ umum | ✅ (IDX, FX, reksa dana ID, kripto global) |
| Conversational AI | ➖ | ✅ Copilot | ✅ | ➖ | ✅ | ✅ Telegram-first |
| Sitasi sumber per klaim | ➖ | ➖ | ✅ | ➖ | ✅ | ✅ wajib |
| Kalkulasi deterministik | ✅ | ✅ | ⚠️ | ✅ | ❌ | ✅ kode, bukan LLM |
| Charting/visualisasi | ✅ | ✅ | ⚠️ | ✅✅ | ➖ | ⚠️ tabel + sparkline teks di MVP |
| Screener | ✅ | ✅ | ➖ | ✅ | ➖ | ⚠️ sederhana, post-MVP |
| Watchlist/portofolio | ✅ | ✅ | ⚠️ | ✅ | ➖ | ⚠️ watchlist post-MVP, tanpa eksekusi |
| Plugin/skrip komunitas | ➖ | ✅ | ➖ | ✅ Pine | ➖ | ✅ skills modular internal |
| Memori riset persisten | ➖ | ⚠️ | ⚠️ | ➖ | ⚠️ thread | ✅ diferensiasi inti |
| Skenario historis | ⚠️ chart | ⚠️ data | ➖ | ⚠️ | ➖ | ✅ post-MVP beta |
| Data Indonesia native | ⚠️ | ⚠️ | ❌ | ✅ chart IDX | ❌ | ✅ diferensiasi inti |
| Self-hostable / murah | ❌ SaaS | ✅ | ❌ | ❌ | ❌ | ✅ Workers + D1 |
| Privat (bukan publik) | ❌ | ⚠️ | ❌ | ❌ | ❌ | ✅ allowlist Telegram |
| Eksekusi trading | ❌ | ❌ | ❌ | ✅ broker | ❌ | ❌ **selalu tidak** |

Keterangan: ✅ didukung; ⚠️ sebagian/terbatas; ➖ tidak relevan atau tidak ada.

---

## 7. Adopt / Simplify / Avoid

### Adopt (konsep)

1. **OpenBB** — arsitektur adapter provider dengan envelope output ternormalisasi.
2. **Koyfin** — snapshot multi-aset dan tabel padat; data coverage sebagai peta produk.
3. **Fiscal.ai** — source-grounding dan traceability setiap angka.
4. **TradingView** — kosakata indikator standar dan tabel movers.
5. **Perplexity** — sitasi bernomor, follow-up per thread, transparansi ketidakpastian.

### Simplify

1. Screener Koyfin (5.900 filter) → HYDRA: filter dasar post-MVP.
2. Ratusan indikator TradingView → 8–12 indikator inti yang teruji unit.
3. Multi-mode Perplexity → satu pipeline disiplin dengan validasi.
4. Multi-surface OpenBB (Python/CLI/Excel/Workspace/MCP) → satu surface: Telegram.

### Avoid

1. Sinyal trading, target harga, ideas bergaya beli/jual.
2. Dashboard web publik, registrasi publik, billing, langganan.
3. Eksekusi broker atau integrasi order (Pintu/Ajaib/Bibit hanya konteks, bukan aksi).
4. Klaim real-time saat data tertunda; menyembunyikan asumsi.
5. Menyalin UI, branding, teks, atau kode proprietary.

---

## 8. Diferensiasi HYDRA

1. **Telegram-first, privat, multi-aset dalam satu percakapan** — kombinasi IDX + FX + reksa dana Indonesia + kripto yang tidak ditawarkan kompetitor dalam chat privat.
2. **Memori riset persisten** per user/chat: tesis, pertanyaan terbuka, sumber yang pernah dipakai.
3. **Modular research skills** dengan kontrak input/output yang dapat diuji satu per satu.
4. **Source-grounded + angka deterministik** — LLM menarasikan, kode menghitung.
5. **Hampir nol biaya** (free tier Workers/D1, provider gratis) dan dapat di-self-host.

---

## 9. Prioritas MVP

1. Saham IDX (Yahoo `.JK`) + forex (Frankfurter/Yahoo) + kripto global (CoinGecko/Yahoo).
2. Reksa dana Indonesia via dataset NAV CSV terkurasi → D1.
3. Skill: stock/fx/fund/crypto research, technical analysis, news intelligence, research validation.
4. Output ber-sitasi dengan timestamp dan disclaimer singkat.
5. Allowlist, audit log, killswitch.
6. Ditunda: alert, watchlist, portfolio, simulasi, screener, chart image.

---

## 10. Catatan lisensi & etika

| Referensi | Lisensi/kode | Boleh reuse kode? |
|---|---|---|
| Koyfin | Proprietary SaaS | ❌ Tidak ada kode publik |
| OpenBB ODP | Apache-2.0 | ✅ Dengan atribusi + NOTICE |
| Fiscal.ai | Proprietary | ❌ |
| TradingView | Proprietary; Pine community scripts bermacam lisensi | ❌ Jangan salin UI/indikator proprietary |
| Perplexity | Proprietary | ❌ |

Sebelum mengadaptasi kode open source mana pun, verifikasi file LICENSE dan NOTICE spesifik pada commit yang dipakai, lalu catat di `THIRD_PARTY_NOTICES.md`.
