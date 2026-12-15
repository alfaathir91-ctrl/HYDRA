# HYDRA — Skill Catalog

| Field | Value |
|---|---|
| Document version | 1.0 |
| Date | 2026-12-15 |
| Status | Draft |
| Related | `SKILL_SPECIFICATION.md`, `AGENT_ORCHESTRATION.md` |

HYDRA skills are **application-level prompt/contract modules** loaded by the Worker (see `TECHNICAL_ARCHITECTURE.md` §7). They are not OpenCode skills; OpenCode's skill mechanism is only a development aid.

Every skill follows the same contract shape:

```ts
interface Skill<I, O> {
  id: SkillId;
  version: string;
  permission: Permission | null;
  assets: AssetClass[];
  inputSchema: Schema<I>;
  run(ctx: SkillContext, input: I): Promise<O>; // deterministic steps + optional LLM step
  validate(output: O): ValidationResult;
}
```

Common envelope returned by every data adapter:

```ts
interface DataEnvelope<T> {
  data: T;
  source: string;          // provider name
  sourceUrl?: string;
  asOf: string;            // ISO timestamp of the data point
  fetchedAt: string;       // ISO timestamp of fetch
  freshness: 'live' | 'delayed' | 'eod' | 'stale';
  quality: QualityFlag[];  // ['unofficial', 'partial', 'estimated']
  license?: string;
  attribution?: string;
}
```

---

## 1. `stock-research`

| Field | Value |
|---|---|
| Purpose | Ringkasan riset saham IDX dalam satu jawaban |
| Permission | `research.stock` |
| MVP | ✅ |
| Inputs | `{ symbol: 'BBCA' \| 'BBCA.JK', depth?: 'brief' \| 'standard' }` |
| Outputs | `StockResearchResult`: quote, 52w range, volume, technical summary, news items, fundamentals (if available), sources, limitations |
| Data needs | OHLCV daily (Yahoo `.JK`), symbol metadata, news (GDELT), fundamentals (optional: IDX/emiten reports) |
| Dependencies | `market-data` adapter, `technical-analysis` lib, `news-intelligence` |
| Deterministic | returns, ranges, volume ratios, indicators |
| LLM use | Narrative synthesis over fact sheet only |

## 2. `fx-research`

| Field | Value |
|---|---|
| Purpose | Ringkasan kurs dan konteks pair |
| Permission | `research.fx` |
| MVP | ✅ |
| Inputs | `{ pair: 'USDIDR' \| 'EURUSD' \| ... }` |
| Outputs | `FxResearchResult`: rate, daily/period change, source, central-bank context if available, news, limitations |
| Data needs | Frankfurter daily reference rates; Yahoo for IDR pairs; optional FRED macro |
| Dependencies | `fx` adapter |
| Deterministic | conversion, changes, spread of sources |
| LLM use | Context narration only |

## 3. `fund-research`

| Field | Value |
|---|---|
| Purpose | Riset reksa dana Indonesia dari katalog/NAB owner-maintained |
| Permission | `research.fund` |
| MVP | ✅ |
| Inputs | `{ query: 'kode atau nama reksa dana' }` |
| Outputs | `FundResearchResult`: fund identity, manager, category, latest NAV + date, returns 1m/1y/ytd, AUM if available, sources, staleness flag |
| Data needs | `fund_master`, `fund_nav` in D1 (imported from CSV) |
| Dependencies | D1 queries, `fund-csv-import` job |
| Deterministic | NAV returns, annualization, staleness check |
| LLM use | Explanation of metrics only |

## 4. `crypto-research`

| Field | Value |
|---|---|
| Purpose | Riset aset kripto global yang sudah listing |
| Permission | `research.crypto` |
| MVP | ✅ |
| Inputs | `{ symbol: 'BTC' \| 'ETH' \| ... , currency?: 'IDR' \| 'USD' }` |
| Outputs | `CryptoResearchResult`: price, market cap, volume, 24h/7d change, TA summary, news, limitations |
| Data needs | CoinGecko Demo, Yahoo fallback |
| Dependencies | `crypto` adapter, `technical-analysis` |
| Deterministic | changes, market cap ratios, indicators |
| LLM use | Narrative synthesis |

## 5. `technical-analysis`

| Field | Value |
|---|---|
| Purpose | Menghitung dan menjelaskan indikator secara netral |
| Permission | `analysis.technical` |
| MVP | ✅ |
| Inputs | `{ symbol, assetClass, timeframe: '1d' \| '1w', indicators?: string[] }` |
| Outputs | `TechnicalAnalysisResult`: indicator values, trend description, volatility, support/resistance, bars used, warnings |
| Data needs | OHLCV ≥ 200 bar ideal |
| Dependencies | `indicators` pure module |
| Deterministic | 100% (SMA, EMA, RSI, MACD, Bollinger, ATR, S/R, volume MA) |
| LLM use | Plain-language explanation, no predictions |

## 6. `fundamental-analysis`

| Field | Value |
|---|---|
| Purpose | Metrik fundamental untuk saham/fund bila data tersedia |
| Permission | `research.stock` or `research.fund` |
| MVP | ⚠️ Partial (embedded in stock/fund research) |
| Inputs | `{ symbol, assetClass }` |
| Outputs | `FundamentalResult`: PE, PBV, EPS, dividend yield, NAV vs price (funds), data source + asOf |
| Data needs | Emiten reports (IDX/SEC), Yahoo quoteSummary if available, fund dataset |
| Dependencies | `fundamentals` adapter |
| Deterministic | Ratios computed from raw fields |
| LLM use | Explanation only |

## 7. `news-intelligence`

| Field | Value |
|---|---|
| Purpose | Agregasi berita, dedupe, atribusi |
| Permission | none (subset of research) |
| MVP | ✅ |
| Inputs | `{ query: 'BBCA' \| 'rupiah' \| 'bitcoin', limit?: 5 }` |
| Outputs | `NewsResult`: items [{title, source, publishedAt, url, relevance}], summary label |
| Data needs | GDELT DOC 2.0, official feeds (SEC RSS when US, IDX announcements when reachable) |
| Dependencies | `news` adapter |
| Deterministic | dedupe (URL/title hash), ranking, date parsing |
| LLM use | Optional 1-line neutral summary |

## 8. `scenario-analysis`

| Field | Value |
|---|---|
| Purpose | Dampak kualitatif/kuantitatif skenario (rate ±, IDR ±, commodity) |
| Permission | `analysis.scenario` |
| MVP | ❌ Post-MVP |
| Inputs | `{ symbol, scenario: { name, shocks: Record<string, number> } }` |
| Outputs | `ScenarioResult`: historical sensitivities, ranges, assumptions, uncertainty |
| Data needs | Historical OHLCV, macro series |
| Dependencies | `historical-stats` module |
| Deterministic | Betas, drawdowns, percentile ranges |
| LLM use | Explanation + explicit uncertainty |

## 9. `historical-simulation`

| Field | Value |
|---|---|
| Purpose | Replay/bootstrap historis untuk distribusi hasil |
| Permission | `analysis.simulation` |
| MVP | ❌ Post-MVP |
| Inputs | `{ symbol, horizonDays, method: 'bootstrap' \| 'block-bootstrap', runs: 1000 }` |
| Outputs | `SimulationResult`: percentiles, drawdown distribution, assumptions, disclaimers |
| Data needs | ≥ 2 years daily data |
| Dependencies | `simulation` module (seeded RNG) |
| Deterministic | Seeded and reproducible |
| LLM use | Interpretation only; must not invent numbers |

## 10. `research-validation`

| Field | Value |
|---|---|
| Purpose | Gerbang akhir: lint bahasa, trace angka, sitasi, panjang |
| Permission | none (internal) |
| MVP | ✅ |
| Inputs | `{ draft: string, factSheet: FactSheet, sources: Source[] }` |
| Outputs | `ValidationResult`: { pass, violations[], correctedText? } |
| Data needs | None |
| Dependencies | `output-linter`, `numeric-trace` |
| Deterministic | 100% |
| LLM use | None (retry of synthesis only if violations actionable) |

---

## Skill → MVP matrix

| Skill | MVP | Post-MVP |
|---|---|---|
| stock-research | ✅ | fundamental penuh |
| fx-research | ✅ | multi-source spread analysis |
| fund-research | ✅ | US funds, allocation analysis |
| crypto-research | ✅ | on-chain metrics |
| technical-analysis | ✅ | pattern detection |
| fundamental-analysis | ⚠️ partial | full |
| news-intelligence | ✅ | topic clustering |
| scenario-analysis | ❌ | ✅ |
| historical-simulation | ❌ | ✅ |
| research-validation | ✅ | model-assisted checks |

## Naming and versioning

- Skill IDs are lowercase kebab-case.
- Each skill has `version` (semver) recorded in `skill_runs`.
- Behavior changes to prompts or validation require a version bump and a golden-test update.
