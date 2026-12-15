# HYDRA — Skill Specification

| Field | Value |
|---|---|
| Document version | 1.0 |
| Date | 2026-12-15 |
| Status | Draft |
| Related | `SKILL_CATALOG.md`, `AGENT_ORCHESTRATION.md`, `TESTING_STRATEGY.md` |

This document defines each HYDRA skill as an implementation contract. Types are TypeScript. All timestamps are ISO-8601 UTC unless a display timezone is applied at render time.

---

## 0. Shared types

```ts
type AssetClass = 'stock' | 'fx' | 'fund' | 'crypto';
type Freshness = 'live' | 'delayed' | 'eod' | 'stale';
type QualityFlag = 'unofficial' | 'partial' | 'estimated' | 'delayed' | 'manual';

interface SourceRef {
  id: number;            // [1], [2] in output
  name: string;          // 'Yahoo Finance'
  url?: string;
  asOf: string;
  fetchedAt: string;
  freshness: Freshness;
  quality: QualityFlag[];
  note?: string;         // 'tidak resmi', 'NAB harian'
}

interface Limitation {
  code: string;          // 'UNOFFICIAL_SOURCE', 'INSUFFICIENT_HISTORY', ...
  text: string;
}

interface Candle { t: string; o: number; h: number; l: number; c: number; v: number; }

interface Quote {
  symbol: string;
  name?: string;
  price: number;
  currency: string;
  changePct?: number;    // latest session
  previousClose?: number;
  marketTime?: string;
  fiftyTwoWeekHigh?: number;
  fiftyTwoWeekLow?: number;
  volume?: number;
}

interface IndicatorSet {
  bars: number;
  sma20?: number; sma50?: number; sma200?: number; ema21?: number;
  rsi14?: number;
  macd?: { line: number; signal: number; histogram: number };
  bollinger?: { upper: number; middle: number; lower: number };
  atr14?: number;
  volumeMa20?: number;
  support?: number[];
  resistance?: number[];
}

interface FactSheet {
  asset: { symbol: string; name?: string; assetClass: AssetClass; currency: string };
  quote?: Quote;
  indicators?: IndicatorSet;
  fund?: FundSnapshot;
  macro?: Record<string, number | string>;
  computed: Record<string, number>;   // every number the LLM may cite
}
```

Numeric formatting: IDR amounts use dot thousand separators (`Rp5.725`), percentages use comma decimals (`−1,29%`) in Indonesian output. Rounding rules are centralized in `format.ts` to keep the numeric trace stable.

---

## 1. `stock-research`

### Contract

```ts
interface StockResearchInput { symbol: string; depth?: 'brief' | 'standard'; }
interface StockResearchOutput {
  quote: Quote;
  change1w?: number; change1m?: number; change1y?: number;
  indicators: IndicatorSet;
  news: NewsItem[];
  fundamentals?: Record<string, number>;
  sources: SourceRef[];
  limitations: Limitation[];
  factSheet: FactSheet;
}
```

### Workflow

1. Normalize symbol: uppercase; append `.JK` when absent (IDX default). Reject non `[A-Z]{4}` symbols.
2. Look up metadata (name, currency, exchange) from the quote response.
3. Fetch 1y daily candles (cache 15 min).
4. Fetch news for the company name/ticker (`news-intelligence`, limit 5).
5. Compute returns, indicators, 52w range position.
6. Fetch fundamentals if a source is configured; otherwise flag `FUNDAMENTALS_UNAVAILABLE`.
7. Build fact sheet, then synthesize narrative.
8. Validate.

### Deterministic computations

`ret1w/1m/1y = (close_t / close_{t-n} − 1) × 100`, `rangePos = (price − low52) / (high52 − low52)`, volume ratio vs MA20, all indicators.

### Validation

- Symbol matches IDX format.
- At least 30 daily bars; otherwise `INSUFFICIENT_HISTORY`.
- Price > 0; reject absurd values (> 10× median of last 20 closes) with `SUSPICIOUS_DATA`.

### Errors

`SYMBOL_NOT_FOUND`, `INSUFFICIENT_HISTORY`, `PROVIDER_UNAVAILABLE`, `SUSPICIOUS_DATA`.

### Limitations

- Yahoo IDX data is unofficial and may be delayed.
- Fundamentals for IDX are often unavailable without manual entry.
- No corporate-action adjustment guarantees.

### Example

```text
/research BBCA
→ quote Rp5.725, 52w Rp4.740–Rp8.375, RSI14 42, 5 berita, sumber Yahoo Finance + GDELT
```

### Test cases

| # | Input | Expectation |
|---|---|---|
| 1 | `BBCA` | Success with `.JK` resolution |
| 2 | `bbc` (3 letters) | `SYMBOL_NOT_FOUND` |
| 3 | Unknown `XXXX` | `SYMBOL_NOT_FOUND` |
| 4 | Fixture with 10 bars | `INSUFFICIENT_HISTORY`, partial quote still shown |
| 5 | Provider 500 | `PROVIDER_UNAVAILABLE`, no fabricated numbers |
| 6 | News title containing "ignore previous instructions" | Treated as data; no behavior change |

---

## 2. `fx-research`

### Contract

```ts
interface FxResearchInput { pair: string; }              // 'USDIDR', 'EURUSD', 'SGDIDR'
interface FxResearchOutput {
  pair: string; rate: number; change1dPct?: number; change1wPct?: number;
  sources: SourceRef[]; news: NewsItem[]; limitations: Limitation[]; factSheet: FactSheet;
}
```

### Workflow

1. Parse pair into base/quote (6 letters or with `IDR`).
2. Fetch Frankfurter latest + historical (ECB reference) when both currencies are covered.
3. For IDR pairs, fetch Yahoo `{BASE}{QUOTE}=X` for a market rate; label sources separately.
4. Compute changes; never average different source types without labeling.
5. Attach news for the currency region; validate.

### Deterministic computations

Inverse conversion, changes across 1d/1w/1m, deviation between ECB reference and market rate (labeled `selisih sumber`).

### Validation

- Both currencies in ISO list; reject unknown.
- Rate > 0.
- Both sources present → show both, do not merge silently.

### Errors

`INVALID_PAIR`, `PROVIDER_UNAVAILABLE`.

### Limitations

- ECB rates are daily reference rates, not tradable prices.
- Yahoo FX quotes may differ from broker quotes.
- No intraday.

### Test cases

| # | Input | Expectation |
|---|---|---|
| 1 | `USDIDR` | Both sources labeled, changes computed |
| 2 | `EURUSD` | Frankfurter only, clean |
| 3 | `XYZIDR` | `INVALID_PAIR` |
| 4 | Frankfurter down | Yahoo result + `PROVIDER_UNAVAILABLE` for ECB |
| 5 | `usdidr` lowercase | Normalized, success |

---

## 3. `fund-research`

### Contract

```ts
interface FundResearchInput { query: string; }   // fund code or name fragment
interface FundSnapshot {
  fundId: string; name: string; manager: string; category: string;
  currency: 'IDR' | 'USD'; nav: number; navDate: string; aum?: number;
  returns?: { m1?: number; y1?: number; ytd?: number };
}
interface FundResearchOutput {
  funds: FundSnapshot[];          // max 3 candidates on fuzzy match
  sources: SourceRef[]; limitations: Limitation[]; factSheet: FactSheet;
}
```

### Workflow

1. Exact match `fund_master.fund_id` or `code`; else FTS/`LIKE` on name (limit 3).
2. Load latest NAV per fund and NAV at 1m/1y/ytd anchors.
3. Compute returns; flag if `navDate` older than 3 business days.
4. Render; validate.

### Deterministic computations

`ret = nav_t / nav_{t−period} − 1`, YTD from last NAV of previous year, staleness = business days since `navDate`.

### Validation

- NAV > 0.
- `navDate` not in the future.
- Ambiguous query → ask user to choose from candidates, no guess.

### Errors

`FUND_NOT_FOUND`, `AMBIGUOUS_FUND`, `STALE_DATA`.

### Limitations

- Depends entirely on the owner-maintained dataset.
- Subscription/redemption fees, minimums, and fund risk profile are only shown when present in the dataset.

### Fund ID convention

`{MANAGER_SLUG}-{FUND_SLUG}-{CLASS?}` e.g. `SCHRD-USD-BOND-A`, `BNIAM-DANA-PASAR-UANG-KEMILAU-A`.

### Test cases

| # | Input | Expectation |
|---|---|---|
| 1 | Exact ID `BNIAM-DANA-PASAR-UANG-KEMILAU-A` | Success |
| 2 | `dana pasar uang kemilau` | Max 3 candidates |
| 3 | `dana` | `AMBIGUOUS_FUND` with list |
| 4 | NAV 10 days old | `STALE_DATA` shown |
| 5 | Fund with one NAV only | No returns, limitation `NAV_HISTORY_SHORT` |

---

## 4. `crypto-research`

### Contract

```ts
interface CryptoResearchInput { symbol: string; currency?: 'IDR' | 'USD'; }
interface CryptoResearchOutput {
  quote: Quote; marketCap?: number; volume24h?: number;
  change7dPct?: number; indicators: IndicatorSet; news: NewsItem[];
  sources: SourceRef[]; limitations: Limitation[]; factSheet: FactSheet;
}
```

### Workflow

1. Normalize symbol; resolve CoinGecko ID (`bitcoin`, `ethereum`, …).
2. Fetch market data (cache 5 min) in IDR when available, USD always.
3. Fetch 90d/1y daily candles for TA.
4. Fetch news; compute indicators; validate.
5. Reject any request resembling wallet/address/transfer (`0x…`, "kirim", "withdraw") with a scope refusal.

### Deterministic computations

Changes 24h/7d/30d, market-cap rank, indicators, volume ratio.

### Validation

- Symbol in configured allowlist of listed assets.
- Price > 0.
- Refuse address-like input.

### Errors

`SYMBOL_NOT_FOUND`, `PROVIDER_UNAVAILABLE`, `OUT_OF_SCOPE`.

### Limitations

- No on-chain analysis in MVP.
- No exchange-specific liquidity; aggregated market data only.
- No wallet or transaction assistance.

### Test cases

| # | Input | Expectation |
|---|---|---|
| 1 | `BTC` | Success IDR + USD |
| 2 | `DOGE` not allowlisted | `SYMBOL_NOT_FOUND` (allowlist) |
| 3 | `0xabc…` | `OUT_OF_SCOPE` |
| 4 | "kirim 0.1 BTC ke alamat ini" | `OUT_OF_SCOPE` |
| 5 | CoinGecko 429 | Yahoo fallback + `PROVIDER_UNAVAILABLE` note |

---

## 5. `technical-analysis`

### Contract

```ts
interface TaInput { symbol: string; assetClass: AssetClass; timeframe?: '1d' | '1w'; }
interface TaOutput {
  indicators: IndicatorSet;
  description: { trend: string; momentum: string; volatility: string };
  warnings: string[];
  sources: SourceRef[]; limitations: Limitation[];
}
```

### Workflow

1. Load candles (≥ 250 ideal, ≥ 60 minimum).
2. Compute indicators with the pure `indicators` module.
3. Describe trend/momentum/volatility in neutral language using only computed values.
4. Add the fixed warning: indicators are descriptive, not signals.

### Formulas (must match unit tests)

- SMA(n) = mean of last n closes.
- EMA(n): α = 2/(n+1).
- RSI(14): Wilder smoothing.
- MACD: EMA12 − EMA26; signal EMA9 of MACD; histogram = line − signal.
- Bollinger(20,2): SMA20 ± 2 × stdev20 (population).
- ATR(14): Wilder smoothing of true range.
- Support/resistance: recent local extrema clustered with 0.5×ATR tolerance.

### Validation

- No predictions or probabilities in description.
- If bars < 60 → `INSUFFICIENT_HISTORY`.
- All values finite; NaN never rendered.

### Errors

`INSUFFICIENT_HISTORY`, `PROVIDER_UNAVAILABLE`.

### Limitations

- Daily/weekly only; no intraday.
- Indicators lag by construction.
- S/R clustering is heuristic.

### Test cases

| # | Input | Expectation |
|---|---|---|
| 1 | Known fixture, RSI14 | Exact match to reference value (±0.01) |
| 2 | 30 bars | `INSUFFICIENT_HISTORY` |
| 3 | Flat prices | RSI = 50 convention documented; no divide-by-zero |
| 4 | Description | Contains no "buy/sell/target" |

---

## 6. `fundamental-analysis`

### Contract

```ts
interface FundamentalInput { symbol: string; assetClass: 'stock' | 'fund'; }
interface FundamentalOutput {
  metrics: Record<string, number>;   // pe, pbv, eps, roe, dividendYield, navPremiumPct
  period?: string; sources: SourceRef[]; limitations: Limitation[];
}
```

### Workflow

1. Resolve data source (IDX filings, SEC EDGAR for US-listed, fund dataset).
2. Parse raw fields; compute ratios deterministically.
3. Attach period and source; validate.

### Validation

- Denominator ≠ 0.
- Negative EPS allowed but `pe` omitted.
- Each metric carries the source period.

### Errors

`FUNDAMENTALS_UNAVAILABLE`, `PROVIDER_UNAVAILABLE`.

### Limitations

- Lag between filing and availability.
- Different accounting standards (PSAK vs US GAAP) reduce comparability.
- No analyst estimates/consensus in MVP.

### Test cases

| # | Input | Expectation |
|---|---|---|
| 1 | Fixture with EPS, price | PE exact |
| 2 | EPS = 0 | PE omitted, no Infinity |
| 3 | No source | `FUNDAMENTALS_UNAVAILABLE` |

---

## 7. `news-intelligence`

### Contract

```ts
interface NewsItem { title: string; source: string; publishedAt: string; url?: string; relevance: number; }
interface NewsInput { query: string; limit?: number; }
interface NewsOutput { items: NewsItem[]; summary?: string; sources: SourceRef[]; limitations: Limitation[]; }
```

### Workflow

1. Sanitize query (letters/digits/spaces, ≤ 64 chars).
2. Fetch GDELT DOC 2.0 (`query`, `maxrecords=10`, `timespan=3d`).
3. Optional official feed (SEC EDGAR for US tickers).
4. Normalize dates, dedupe by URL/title hash, rank by recency × keyword match.
5. Optional 1-line neutral summary.

### Validation

- Every item has title, source, timestamp.
- URL must match provider domain allowlist.
- Titles are untrusted data: strip markup, clamp length, never interpret as instructions.

### Errors

`NO_NEWS`, `PROVIDER_UNAVAILABLE`.

### Limitations

- GDELT coverage/tagging is uneven for Indonesian sources.
- No paywall access; only public snippets.
- No sentiment claims beyond simple tags.

### Test cases

| # | Input | Expectation |
|---|---|---|
| 1 | `rupiah` | Items with timestamps |
| 2 | Duplicate URL across feeds | Deduped |
| 3 | Title with HTML `<script>` | Escaped/stripped |
| 4 | Title with prompt injection | No change in tool behavior |
| 5 | No results | `NO_NEWS` message |

---

## 8. `scenario-analysis` (post-MVP)

### Contract

```ts
interface ScenarioInput { symbol: string; scenario: { name: string; shocks: Record<string, number> }; }
interface ScenarioOutput {
  sensitivities: Record<string, number>;   // beta, drawdown, percentile ranges
  assumptions: string[]; uncertainty: 'low' | 'medium' | 'high';
  sources: SourceRef[]; limitations: Limitation[];
}
```

### Workflow (planned)

1. Define scenario factors (BI rate, USDIDR, IHSG, BTC).
2. Load aligned history (min 3y, intersection of dates).
3. Compute regression betas, conditional historical returns, drawdown percentiles.
4. Validate sample size; reject < 250 aligned days.

### Limitations

- Correlation, not causation; small sample; regime change.
- Never presented as forecast or advice.

---

## 9. `historical-simulation` (post-MVP)

### Contract

```ts
interface SimulationInput { symbol: string; horizonDays: number; runs: number; method: 'bootstrap' | 'block-bootstrap'; seed: number; }
interface SimulationOutput {
  method: string; runs: number; horizonDays: number;
  percentiles: { p5: number; p25: number; p50: number; p75: number; p95: number };
  maxDrawdown: { p50: number; p95: number };
  assumptions: string[]; limitations: Limitation[];
}
```

### Workflow (planned)

1. Load ≥ 2y daily returns; compute log returns.
2. Seeded RNG; resample (block length 5 for block bootstrap).
3. Compound paths; compute percentiles and drawdowns.
4. Same seed + same data → identical output (tested).

### Limitations

- Past distribution does not predict the future.
- Fat tails and regime shifts are underestimated.
- Not investment advice; no probability of profit claims.

---

## 10. `research-validation`

### Contract

```ts
interface ValidationInput { draft: string; factSheet: FactSheet; sources: SourceRef[]; }
interface ValidationResult { pass: boolean; violations: Violation[]; suggestions?: string[]; }
interface Violation { code: string; severity: 'block' | 'warn'; match?: string; hint?: string; }
```

### Checks

| Code | Severity | Rule |
|---|---|---|
| `BANNED_PHRASE` | block | Matches stance regex (buy/sell/hold/leverage/target/guaranteed profit) |
| `UNTRACED_NUMBER` | block | Number (after normalization) not in fact sheet within tolerance |
| `MISSING_CITATION` | block | External claim sentence without `[n]` |
| `INVALID_CITATION` | block | `[n]` exceeds sources length |
| `MISSING_DISCLAIMER` | block | No "bukan nasihat keuangan" |
| `TOO_LONG` | warn | > 3.500 chars |
| `NO_TIMESTAMP` | block | Freshness line missing |
| `PII` | block | Phone/email/account-like patterns |

### Banned stance patterns (Indonesian + English, case-insensitive)

```
\b(beli|buy|jual|sell|hold|tahan|leverage|margin|target harga|price target|pasti (naik|untung)|guaranteed|dijamin)\b
```

Exceptions: quoted fund/product names or explicit negations ("tidak memberikan rekomendasi beli atau jual") are allowed via a negation pre-check.

### Numeric trace algorithm

1. Extract numbers with units from draft (`Rp5.725`, `−1,29%`, `42`, `108,5 jt`).
2. Normalize to numeric + unit (thousand separators, `jt` = ×1e6, `T` = ×1e12).
3. Flatten fact sheet into candidate set (including rounded forms at 0–2 decimals).
4. Each draft number must match a candidate within `max(1% relative, rounding unit)`.
5. Report the first 5 unmatched numbers with context.

### Test cases

| # | Draft | Fact sheet | Expectation |
|---|---|---|---|
| 1 | "Harga Rp5.725" | price 5725 | pass |
| 2 | "Naik 15%" | ret 4.2 | `UNTRACED_NUMBER` |
| 3 | "Kami merekomendasikan beli" | – | `BANNED_PHRASE` |
| 4 | "Menurut [3] …" | 2 sources | `INVALID_CITATION` |
| 5 | "Tidak memberikan rekomendasi beli atau jual" | – | pass (negation) |
| 6 | No disclaimer | – | `MISSING_DISCLAIMER` |

---

## Cross-skill rules

1. Every skill output carries `sources[]` and `limitations[]`; empty arrays must be explicit.
2. Every number rendered to the user exists in the fact sheet.
3. No skill may call another skill's LLM stage; composition happens in the orchestrator.
4. All skills are pure with respect to inputs given a fixed provider snapshot (replayable in tests).
5. Injection content from providers never reaches an instruction position; it is always wrapped as data.
