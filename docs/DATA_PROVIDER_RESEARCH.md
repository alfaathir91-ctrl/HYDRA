# HYDRA — Data Provider Research

| Field | Value |
|---|---|
| Document version | 1.0 |
| Date | 2026-12-15 |
| Status | Draft |
| Related | `TECHNICAL_ARCHITECTURE.md` §6, `PRODUCT_SCOPE.md` |

**Method.** Provider facts below were checked against official pages on 2026-12-15 unless marked otherwise. Pricing and limits change frequently; every row carries a *verification* status. "Unverified" means the page could not be read or the detail was not published at audit time. Adapters must re-check limits at runtime and fail gracefully.

**Design rule.** No provider is hardcoded in skills. The registry (`providers/registry.ts`) maps asset class + capability to an ordered list; swapping a provider is a config change.

---

## 1. Recommended stack (MVP, $0)

| Asset class | Primary | Fallback | Notes |
|---|---|---|---|
| Saham IDX | Yahoo Finance (`.JK`) | – | Unofficial; delay possible; label clearly |
| Forex | Frankfurter (ECB reference) | Yahoo (`USDIDR=X`) | Show both sources separately for IDR pairs |
| Kripto | CoinGecko Demo | Yahoo | IDR supported (verify at runtime) |
| Reksa dana ID | Owner-maintained CSV (OJK / fund manager / broker export) | – | No licensed public API exists |
| Berita | GDELT DOC 2.0 | Marketaux free (25/day) | GDELT uneven for Indonesian sources |
| Makro | FRED (free key) | Bank Indonesia manual config | Optional in MVP |
| LLM | OpenRouter free models | Gemini free tier | Hard caps; template fallback |
| Bot | Telegram Bot API | – | Free |
| Hosting | Cloudflare Workers/D1 Free | – | Upgrade when budget exists |

---

## 2. Saham Indonesia (IDX)

### 2.1 Yahoo Finance chart API

| Field | Value |
|---|---|
| Endpoint | `https://query1.finance.yahoo.com/v8/finance/chart/BBCA.JK?range=5d&interval=1d` |
| Free tier | Fully free, no key |
| Rate limit | Not published; be polite (≤ 1 req/s, cache aggressively) |
| History | Long daily history available |
| Real-time | Delayed/real-time varies by exchange; treat as delayed |
| Geography | IDX supported via `.JK` suffix |
| Quality | Unofficial; can break without notice |
| License | No public API license; ToS restricts redistribution/commercial use |
| Verdict | **Primary MVP source** with mandatory "tidak resmi" label |
| Verification | ✅ Verified 2026-12-15 (BBCA.JK returned IDR quote, OHLCV, 52w range) |

### 2.2 IDX official website / API

| Field | Value |
|---|---|
| Free tier | Free website data |
| Access | Blocks automated clients (403 on API endpoints and pages during audit) |
| Quality | Authoritative when accessible |
| Verdict | **Not usable automatically in MVP**; keep as an adapter slot for later |
| Verification | ✅ 403 observed 2026-12-15; official API docs unverified |

### 2.3 EODHD (paid fallback)

| Field | Value |
|---|---|
| Free tier | Sandbox: 20 API calls/day, 1-year history |
| Paid | Historian $19.99/mo (100,000 calls/day, 30+ y, all-world EOD); Fundamentals $59.99/mo; All-in-One $99.99/mo |
| Rate limit | 1,000 req/min on paid |
| Geography | Global incl. Indonesia exchanges |
| License | Personal plan for personal use; commercial plans exist |
| Verdict | Best paid upgrade path for IDX history when budget exists |
| Verification | ✅ Pricing page read 2026-12-15 |

### 2.4 Other stock providers (summary)

| Provider | Free tier | Paid | Verdict |
|---|---|---|---|
| Alpha Vantage | 25 req/day | from $49.99/mo | Too small for prod; keep as optional |
| Twelve Data | 8 credits/min, 800/day; Indonesia exchange listed | Grow $29–79/mo; Pro $99+/mo | Good FX/crypto free; IDX plan level needs re-check |
| FMP | 250 calls/day | Starter ~$19/mo (annual) | US-centric; not IDX-first |
| Polygon | – | Individual/Business plans | Not IDX-focused; unverified details |
| Tiingo | Free signup (details unverified) | $30/mo individual, $50/mo internal commercial | Not IDX-first |
| Finnhub | Unverified (pricing page failed) | – | Do not depend on it |
| Stooq CSV | Free | – | Historical daily CSV; useful fallback for US/global |

---

## 3. Forex

### 3.1 Frankfurter

| Field | Value |
|---|---|
| Endpoint | `https://api.frankfurter.dev/v2/rates` |
| Free tier | Fully free, no key |
| Sources | 132 central banks/official sources, 219 currencies |
| History | Daily since 1948 |
| Real-time | Reference rates, published once or a few times a day |
| License | Open source project, self-hostable |
| Verdict | **Primary reference-rate source**; label as "kurs referensi" not tradable price |
| Verification | ✅ Verified 2026-12-15 |

### 3.2 Yahoo Finance FX

`USDIDR=X` style symbols give market-style quotes. Unofficial, delayed. Use as a second, clearly labeled source for IDR pairs (do not average with ECB silently).

### 3.3 Bank Indonesia (JISDOR)

Bank Indonesia publishes the JISDOR reference rate. **Unverified** in this audit (no API endpoint checked). Adapter slot reserved; manual config as interim.

---

## 4. Kripto

### 4.1 CoinGecko

| Field | Value |
|---|---|
| Free tier | Demo: 10,000 calls/month, 100 calls/min |
| Paid | Basic $35/mo (100k credits, 300/min, 2y history) |
| History | 1 year daily on free |
| Real-time | Near-real-time aggregated prices |
| Geography | Global; vs_currency includes IDR (verify at runtime) |
| License | Attribution required; no redistribution/resale |
| Verdict | **Primary crypto source** with attribution |
| Verification | ✅ Pricing verified; IDR support documentation page returned 404 during audit |

### 4.2 Other crypto sources

| Provider | Notes | Verdict |
|---|---|---|
| Yahoo Finance | `BTC-USD`, `ETH-IDR` style symbols | Fallback |
| Binance public market API | Free, no key (not verified this session) | Candidate fallback; verify |
| Pintu market pages | Public prices in Rupiah; **no documented public API** | Context only; no scraping without ToS review |
| OJK crypto statistics | Aggregate industry data on ojk.go.id | Macro context only |

**Listed-only rule:** HYDRA's crypto allowlist is a curated config of assets listed on major global exchanges (and ideally available on Indonesian exchanges users mention). Unknown symbols are rejected, not guessed.

---

## 5. Reksa Dana Indonesia

This is the hardest data gap. There is **no licensed, free, public API** for Indonesian mutual fund NAV that was found in this audit.

| Source | Data | Access | ToS / issues | Verdict |
|---|---|---|---|---|
| OJK `reksadana.ojk.go.id` | Fund registry / NAV portal | Public web portal | Official; scraping/automation terms must be checked | **Primary candidate** for owner-maintained data |
| OJK `data.ojk.go.id` | Market statistics | Public data portal | Official aggregate stats | Macro context |
| Bareksa | Full fund list, NAV, returns | Public pages; "Download Data Reksa Dana" locked behind paid subscription | Commercial ToS; do not scrape | Reference for list; no redistribution |
| Bibit / Pintu / Ajaib | Broker app data | **No public API found** | Account-only | Context only |
| Fund manager websites | Fund fact sheets, NAV | Public PDFs/pages | Per-manager ToS | Secondary source |
| Bareksa-indicators / index pages | Index series | Public | Commercial ToS | Not for redistribution |

**MVP approach.** The owner curates a CSV (`fund_master` + `fund_nav`) from sources they are allowed to use, and uploads it. The Worker imports it via cron or an owner command. HYDRA always shows `nav_date` and a staleness warning. No automated scraping of Bareksa/Bibit/Ajaib.

**Legal note.** Redistributing NAV data outside the private bot needs review; inside a private bot for personal use the risk is lower but not zero. Consult the source's terms.

---

## 6. Berita

| Provider | Free tier | Paid | Coverage | Verdict |
|---|---|---|---|---|
| GDELT DOC 2.0 | Free, no key | – | Global, 100+ languages, uneven Indonesian tagging | **Primary** |
| SEC EDGAR filings RSS | Free | – | US issuers only | Official fallback |
| Marketaux | 25 requests/day, 3 articles/request | Basic $29/mo (2,500/day) | 5,000+ sources, 30+ languages | Optional enrichment |
| NewsAPI | Developer: 100 req/day, 24h delay, **development only** | Business $449/mo | Broad | **Not usable in production** |
| IDX announcements | Official disclosures | Free web | Authoritative for IDX | Adapter slot; access uncertain |

---

## 7. Makro

| Provider | Free tier | Notes | Verdict |
|---|---|---|---|
| FRED | Free API key (32-char) | US-centric; some Indonesia series | Optional MVP |
| Bank Indonesia | Manual/publications | BI rate, JISDOR | Manual config MVP |
| BPS (Statistik Indonesia) | Public web | CPI, growth | Manual config later |
| World Bank API | Free | Long-run annual | Optional |

---

## 8. On-chain (post-MVP)

| Provider | Free tier | Notes |
|---|---|---|
| Blockchair | Limited free | Multi-chain explorer API |
| Etherscan/BscScan | Free key, low rate | Ethereum/BSC only |
| Glassnode / Nansen | Trial only | Too expensive for MVP |

---

## 9. LLM

| Provider | Free tier | Notes | Verdict |
|---|---|---|---|
| OpenRouter | Free model variants: 20 req/min, 50 req/day under $10 lifetime credits; 1,000/day at ≥ $10. Zero-price models available (e.g., `:free` variants) | Single API for many models; paid models available | **Primary** |
| Gemini API | Free tier exists with per-model RPM/TPM/RPD limits | Google; structured outputs; Indonesian capable | **Fallback / alternate** |
| Local models | Not applicable on Workers | – | Out of scope |

Cost control: two calls max per request, per-user and global daily caps, template fallback.

---

## 10. Telegram Bot API

| Field | Value |
|---|---|
| Cost | Free |
| Limits | ~1 msg/s per chat; ~20/min per group; 4,096 chars per message |
| Security | Webhook secret token header; HTTPS only |
| Verdict | Sufficient for 3–5 users |

---

## 11. Cloudflare

| Product | Free | Paid | Notes |
|---|---|---|---|
| Workers | 100k requests/day, 10 ms CPU | $5/mo: 30s default CPU, no daily request cap | Free first |
| D1 | 500 MB/database, 5 GB/account | 10 GB/database, 1 TB/account | Enough for MVP |
| Cron Triggers | Included | Included | Daily jobs |
| Queues | ❌ Paid only | Included in Paid | Avoid in MVP |
| Cache API | Included | Included | Provider caching |

---

## 12. Broker context (Pintu, Ajaib, Bibit)

The user may invest through these brokers. HYDRA:

- Never links accounts, reads balances, or places orders.
- Never stores broker credentials.
- May mention them only as factual context.
- Does not scrape their apps; any future data use requires written terms and owner consent.

---

## 13. Master matrix

| Provider | Asset | Free | Paid | Rate limit | History | Realtime | Geography | Quality | Redistribution | Verdict | Verified |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Yahoo Finance | Stock/FX/Crypto | ✅ | – | Unpublished | Long | Delayed | IDX via .JK | Unofficial | Restricted | Primary MVP | ✅ |
| IDX official | Stock | ✅ web | – | Blocks bots | – | Yes | IDX | Authoritative | Official | Blocked now | ✅ 403 |
| EODHD | All | 20/day | $19.99+ | 1,000/min paid | 30+y | Paid | Global | Commercial | Per plan | Paid upgrade | ✅ |
| Alpha Vantage | Stock/FX/Crypto | 25/day | $49.99+ | 75/min paid | Yes | US | US-centric | Commercial | Per ToS | Optional | ✅ |
| Twelve Data | All | 800/day | $29+ | 8/min free | Yes | Yes | 84 exchanges | Commercial | Personal only | Optional | ✅/partial |
| FMP | Stock | 250/day | $19+ | 300/min | 5–30y | Yes | US-first | Commercial | Per plan | Optional | ✅ |
| Finnhub | Stock | ? | ? | ? | ? | ? | ? | Commercial | ? | Unverified | ❌ |
| Frankfurter | FX | ✅ | – | Polite use | 1948+ | Daily ref | Global | Official refs | Open source | **Primary FX** | ✅ |
| CoinGecko | Crypto | 10k/mo | $35+ | 100/min free | 1y free | Near-RT | Global | Aggregator | Attribution, no resale | **Primary crypto** | ✅ pricing |
| GDELT | News | ✅ | – | Polite use | – | Yes | Global | Open | Open | **Primary news** | ✅ |
| Marketaux | News | 25/day | $29+ | Daily cap | – | Yes | Global | Commercial | Per plan | Optional | ✅ |
| NewsAPI | News | 100/day dev | $449+ | Daily | 5y paid | No free | Global | Commercial | Per plan | Avoid | ✅ |
| SEC EDGAR | US stock/fund | ✅ | – | 10 req/s | Full | Filings | US | Authoritative | Public domain | Official US | ✅ |
| FRED | Macro | ✅ key | – | Generous | Long | – | Mostly US | Official | Citation | Optional | ✅ |
| OJK portals | Fund/macro | ✅ web | – | – | – | – | Indonesia | Official | Check terms | Owner CSV | ✅ portal |
| Bareksa | Fund | ✅ web | Subscription for downloads | – | Long | Daily NAV | Indonesia | Commercial | Restricted | Reference only | ✅ |
| Telegram | Bot | ✅ | – | 1/s per chat | – | Yes | Global | – | – | MVP | ✅ |
| Cloudflare | Hosting | ✅ | $5/mo | – | – | – | Global | – | – | MVP | ✅ |
| OpenRouter | LLM | Free variants | Per model | 20/min, 50/day free | – | – | Global | Mixed | Per model | Primary LLM | ✅ |
| Gemini | LLM | Free tier | Paid | Per model | – | – | Global | High | Per terms | Fallback LLM | ✅ limits page |

---

## 14. Adapter strategy

1. Every provider implements `Provider<T>` with `baseUrls` allowlist and `capabilities`.
2. Every response normalized to `DataEnvelope<T>` with `asOf`, `fetchedAt`, `freshness`, `quality`.
3. Registry order per asset+capability; fallback only on error/timeouts, never silently mixing sources.
4. Source names are user-visible in every answer.
5. Add a provider by: implement adapter → fixture test against real payload → register → update this document.

## 15. Licensing summary

- **Personal/internal use** is the default assumption (small private bot).
- Commercial redistribution requires paid plans for most providers (CoinGecko, Twelve Data, NewsAPI, Marketaux).
- SEC data is public domain; attribution is good practice.
- Yahoo Finance and IDX data must never be presented as official.
- Fund NAV data must come from sources whose terms the owner has checked.

## 16. Open items to verify later

1. CoinGecko IDR support and exact Demo-plan terms.
2. Bank Indonesia JISDOR endpoint availability.
3. OJK reksadana portal automation terms.
4. Binance public API availability from Workers.
5. OpenRouter/Gemini current free model IDs at deploy time.
6. IDX official API access (if any documented endpoint becomes available).
