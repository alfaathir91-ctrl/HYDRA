import type { DataEnvelope, FactSheet, SourceRef, Candle, Quote, IndicatorSet, Limitation, AssetClass } from '../types';

export type Freshness = 'live' | 'delayed' | 'eod' | 'stale';

export type QualityFlag =
  | 'unofficial'
  | 'partial'
  | 'estimated'
  | 'delayed'
  | 'manual';

export interface ProviderRequest {
  symbol: string;
  assetClass: AssetClass;
  /** Optional: pair for FX, query for fund, etc. */
  param?: string;
  /** Timeframe for OHLCV */
  timeframe?: '1d' | '1w' | '1m';
  /** Yahoo chart range (mis. 6mo) */
  range?: string;
  /** Cache D1 (market_cache) TTL dalam detik; 0 = tanpa cache. */
  cacheTtlSeconds?: number;
  /** Kunci cache eksplisit. */
  cacheKey?: string;
  /** Batas waktu satu percobaan fetch (ms). Default 5000. */
  timeoutMs?: number;
  /** Jumlah percobaan maksimum. Default 2. */
  maxAttempts?: number;
  /** Limit untuk endpoint daftar (mis. tickers). */
  limit?: number;
}

export interface ProviderResponse<T = unknown> {
  envelope: DataEnvelope<T>;
  /** Raw provider payload, for debugging only */
  raw?: T;
}