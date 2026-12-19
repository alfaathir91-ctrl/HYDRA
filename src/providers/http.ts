import type { ProviderRequest, ProviderResponse } from './types';
import type { DataEnvelope, Env, Freshness, QualityFlag } from '../types';
import { getCache, setCache } from '../cache/store';
import { log } from '../lib/logger';

// Base URL allowlist per provider (SSRF protection)
const PROVIDER_BASE_URLS: Record<string, string[]> = {
  'yahoo': ['query1.finance.yahoo.com'],
  'frankfurter': ['api.frankfurter.dev'],
  'coingecko': ['api.coingecko.com'],
  'coinpaprika': ['api.coinpaprika.com'],
  'gdelt': ['api.gdeltproject.org'],
  'googlenews': ['news.google.com'],
  'twelvedata': ['api.twelvedata.com'],
};

interface CachedProvider {
  data: unknown;
  asOf: string;
  fetchedAt: string;
  freshness: Freshness;
  quality: QualityFlag[];
  warning?: string;
}

// ---------- Circuit breaker (in-memory per isolate, tanpa biaya D1) ----------

export const CIRCUIT_FAILURE_THRESHOLD = 3;
export const CIRCUIT_OPEN_MS = 60_000;
const MAX_CIRCUITS = 64;

interface BreakerState {
  failures: number;
  openUntil: number;
  lastFailureAt: string;
}

const circuits = new Map<string, BreakerState>();

export interface CircuitSnapshot {
  provider: string;
  failures: number;
  open: boolean;
  retryAfterSeconds: number;
  openUntil?: string;
  lastFailureAt?: string;
}

/** Reset breaker (untuk unit test). */
export function resetCircuitBreakers(): void {
  circuits.clear();
}

function circuitSnapshot(provider: string, state: BreakerState, nowMs: number): CircuitSnapshot {
  const open = state.openUntil > nowMs;
  return {
    provider,
    failures: state.failures,
    open,
    retryAfterSeconds: open ? Math.max(1, Math.ceil((state.openUntil - nowMs) / 1000)) : 0,
    ...(open ? { openUntil: new Date(state.openUntil).toISOString() } : {}),
    ...(state.lastFailureAt ? { lastFailureAt: state.lastFailureAt } : {}),
  };
}

export function getCircuitState(provider: string, nowMs = Date.now()): CircuitSnapshot | null {
  const state = circuits.get(provider);
  return state ? circuitSnapshot(provider, state, nowMs) : null;
}

/** Daftar circuit yang sedang terbuka/tercatat (untuk /status). */
export function listCircuitBreakers(nowMs = Date.now()): CircuitSnapshot[] {
  return [...circuits.entries()]
    .map(([provider, state]) => circuitSnapshot(provider, state, nowMs))
    .sort((a, b) => a.provider.localeCompare(b.provider));
}

function recordProviderSuccess(provider: string): void {
  const previous = circuits.get(provider);
  if (previous) {
    circuits.delete(provider);
    if (previous.failures >= CIRCUIT_FAILURE_THRESHOLD) {
      log('info', 'provider.circuit_closed', { provider, failures: previous.failures });
    }
  }
}

function recordProviderFailure(provider: string, error: string): void {
  if (!shouldTripBreaker(error)) return;
  const now = Date.now();
  const previous = circuits.get(provider) ?? { failures: 0, openUntil: 0, lastFailureAt: '' };
  const failures = previous.failures + 1;
  const shouldOpen = failures >= CIRCUIT_FAILURE_THRESHOLD;
  const state: BreakerState = {
    failures,
    openUntil: shouldOpen ? now + CIRCUIT_OPEN_MS : previous.openUntil,
    lastFailureAt: new Date(now).toISOString(),
  };
  circuits.delete(provider);
  circuits.set(provider, state);
  while (circuits.size > MAX_CIRCUITS) {
    const oldest = circuits.keys().next().value;
    if (oldest === undefined) break;
    circuits.delete(oldest);
  }
  if (shouldOpen && previous.openUntil <= now) {
    log('warn', 'provider.circuit_open', {
      provider,
      failures,
      openMs: CIRCUIT_OPEN_MS,
      error: error.slice(0, 80),
    });
  }
}

function shouldTripBreaker(error: string): boolean {
  const match = /^http_(\d{3})$/.exec(error);
  if (match) {
    const status = Number(match[1]);
    return status === 429 || status >= 500;
  }
  return true; // timeout / network / unknown
}

/** Symbol Yahoo → Twelve Data (mis. BBCA.JK → BBCA karena IDX memakai ticker polos). */
export function toTwelveDataSymbol(symbol: string): string {
  const s = symbol.trim().toUpperCase();
  return s.endsWith('.JK') ? s.slice(0, -3) : s;
}

function buildUrl(
  provider: string,
  capability: string,
  req: ProviderRequest,
  environment?: Env,
): string | undefined {
  const baseUrl = PROVIDER_BASE_URLS[provider]?.[0];
  if (!baseUrl) return undefined;

  switch (provider) {
    case 'yahoo': {
      if (capability === 'search') {
        const q = encodeURIComponent(req.param ?? req.symbol ?? '');
        return `https://${baseUrl}/v1/finance/search?q=${q}&quotesCount=10&newsCount=0`;
      }
      const range = req.range ?? '6mo';
      const interval = req.timeframe ?? '1d';
      return `https://${baseUrl}/v8/finance/chart/${encodeURIComponent(req.symbol)}?range=${encodeURIComponent(range)}&interval=${encodeURIComponent(interval)}`;
    }
    case 'frankfurter': {
      // Frankfurter v2: /v2/rates?base=USD&quotes=IDR
      const pair = (req.param ?? req.symbol).toUpperCase();
      const base = pair.slice(0, 3);
      const quote = pair.slice(3, 6);
      return `https://${baseUrl}/v2/rates?base=${encodeURIComponent(base)}&quotes=${encodeURIComponent(quote)}`;
    }
    case 'coingecko': {
      const id = (req.param ?? req.symbol).toLowerCase();
      return `https://${baseUrl}/api/v3/coins/markets?vs_currency=usd&ids=${encodeURIComponent(id)}&price_change_percentage=24h`;
    }
    case 'coinpaprika': {
      if (capability === 'search') {
        const q = encodeURIComponent(req.param ?? req.symbol ?? '');
        return `https://${baseUrl}/v1/search?q=${q}&c=currencies&limit=10`;
      }
      if (capability === 'tickers') {
        const limit = Math.min(Math.max(Math.trunc(req.limit ?? 100), 1), 250);
        return `https://${baseUrl}/v1/tickers?quotes=USD&limit=${limit}`;
      }
      const id = encodeURIComponent(req.param ?? req.symbol ?? '');
      return `https://${baseUrl}/v1/tickers/${id}?quotes=USD`;
    }
    case 'gdelt': {
      // GDELT DOC 2.0 artlist: /v2/doc/doc?query=...&mode=artlist&format=json
      const query = encodeURIComponent(req.param ?? req.symbol ?? '');
      return `https://${baseUrl}/api/v2/doc/doc?query=${query}&mode=artlist&maxrecords=10&format=json&timespan=14d&sort=hybridrel`;
    }
    case 'googlenews': {
      const query = encodeURIComponent(req.param ?? req.symbol ?? '');
      return `https://${baseUrl}/rss/search?q=${query}&hl=id&gl=ID&ceid=ID:id`;
    }
    case 'twelvedata': {
      const key = typeof environment?.TWELVE_DATA_API_KEY === 'string' ? environment.TWELVE_DATA_API_KEY : '';
      if (!key) return undefined;
      const isIdx = req.symbol.trim().toUpperCase().endsWith('.JK');
      const symbol = toTwelveDataSymbol(req.symbol);
      const exchange = isIdx ? '&exchange=IDX' : '';
      return `https://${baseUrl}/price?symbol=${encodeURIComponent(symbol)}${exchange}&apikey=${encodeURIComponent(key)}`;
    }
    default:
      return undefined;
  }
}

function cacheKeyFor(provider: string, capability: string, req: ProviderRequest): string {
  if (req.cacheKey) return req.cacheKey;
  return [
    'provider',
    provider,
    capability,
    req.symbol,
    req.param ?? '',
    req.range ?? '',
    req.timeframe ?? '',
    req.limit ?? '',
  ].join(':');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function ageSecondsSince(fetchedAt: string, nowMs: number): number {
  const t = Date.parse(fetchedAt);
  if (!Number.isFinite(t)) return 0;
  return Math.max(0, Math.floor((nowMs - t) / 1000));
}

function buildStaleResponse<T>(
  provider: string,
  staleRecord: CachedProvider,
  reason: 'provider_error' | 'circuit_open',
  nowMs: number,
): ProviderResponse<T> {
  return {
    envelope: {
      ...(staleRecord as unknown as Omit<DataEnvelope<T>, 'source'>),
      data: staleRecord.data as T,
      source: provider,
      freshness: 'stale',
      warning: 'STALE_CACHE',
      staleReason: reason,
      staleSince: staleRecord.fetchedAt,
      ageSeconds: ageSecondsSince(staleRecord.fetchedAt, nowMs),
      cached: true,
    },
    raw: staleRecord.data as T,
  };
}

/**
 * Fetch provider dengan retry/backoff singkat, circuit breaker per provider,
 * cache D1 (fresh), dan stale-if-error bermetadata.
 * Tidak pernah melempar exception; kegagalan dikembalikan sebagai envelope.note.
 */
export async function fetchProvider<T = unknown>(
  providerId: string,
  capability: string,
  req: ProviderRequest,
  ctx: { waitUntil?: (p: Promise<void>) => void; env: any },
): Promise<ProviderResponse<T>> {
  const provider = providerId || 'yahoo';
  const db = (ctx?.env?.DB ?? ctx?.env?.env?.DB) as D1Database | undefined;
  const url = buildUrl(provider, capability, req, ctx?.env as Env | undefined);
  if (!url) {
    return { envelope: createErrorEnvelope(provider, capability, 'provider_not_configured') };
  }

  const ttl = Math.max(0, req.cacheTtlSeconds ?? 0);
  const cacheKey = ttl > 0 ? cacheKeyFor(provider, capability, req) : '';
  let staleRecord: CachedProvider | undefined;
  const nowMs = Date.now();

  if (ttl > 0 && db) {
    const cached = await getCache<CachedProvider>(db, cacheKey);
    if (cached) {
      if (cached.fresh) {
        const fetchedAt = cached.value.fetchedAt ?? cached.fetchedAt;
        return {
          envelope: {
            ...(cached.value as Omit<DataEnvelope<T>, 'source'>),
            data: cached.value.data as T,
            source: provider,
            cached: true,
            ageSeconds: ageSecondsSince(fetchedAt, Date.now()),
          },
          raw: cached.value.data as T,
        };
      }
      staleRecord = cached.value;
    }
  }

  // Circuit terbuka: jangan panggil jaringan; pakai stale cache jika ada.
  const breaker = circuits.get(provider);
  if (breaker && breaker.openUntil > nowMs) {
    if (staleRecord) {
      return buildStaleResponse<T>(provider, staleRecord, 'circuit_open', nowMs);
    }
    return { envelope: createErrorEnvelope(provider, capability, 'circuit_open') };
  }

  const timeoutMs = Math.min(Math.max(req.timeoutMs ?? 5000, 500), 12000);
  const maxAttempts = Math.min(Math.max(req.maxAttempts ?? 2, 1), 3);
  const textResponse = provider === 'googlenews';
  let lastError = 'network_error';

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: {
          'User-Agent': 'HYDRA/1.0 (private-research-bot)',
          'Accept': textResponse
            ? 'application/rss+xml, application/xml;q=0.9, text/xml;q=0.8'
            : 'application/json',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res.ok) {
        lastError = `http_${res.status}`;
        if (isRetryableStatus(res.status) && attempt < maxAttempts) {
          await sleep(200 * attempt + Math.floor(Math.random() * 150));
          continue;
        }
        break;
      }

      const data = (textResponse ? await res.text() : await res.json()) as T;
      const now = new Date().toISOString();
      const envelope: DataEnvelope<T> = {
        data,
        source: provider,
        asOf: now,
        fetchedAt: now,
        freshness: provider === 'yahoo' || provider === 'coinpaprika' || provider === 'googlenews' ? 'live' : 'eod',
        quality: ['unofficial'],
      };

      recordProviderSuccess(provider);

      if (ttl > 0 && db) {
        const toStore: CachedProvider = {
          data,
          asOf: envelope.asOf,
          fetchedAt: envelope.fetchedAt,
          freshness: envelope.freshness,
          quality: envelope.quality,
        };
        await setCache(db, cacheKey, toStore, ttl);
      }
      return { envelope, raw: data };
    } catch (err: unknown) {
      lastError = err instanceof Error && err.name === 'TimeoutError' ? `timeout_${timeoutMs}ms` : 'network_error';
      if (attempt < maxAttempts) {
        await sleep(200 * attempt + Math.floor(Math.random() * 150));
      }
    }
  }

  recordProviderFailure(provider, lastError);

  // Stale-if-error: data cache terakhir masih lebih baik daripada error kosong,
  // asalkan diberi label & metadata jelas.
  if (staleRecord) {
    return buildStaleResponse<T>(provider, staleRecord, 'provider_error', Date.now());
  }

  return { envelope: createErrorEnvelope(provider, capability, lastError) };
}

function createErrorEnvelope(provider: string, capability: string, error: string): DataEnvelope<never> {
  const now = new Date().toISOString();
  return {
    data: {} as never,
    source: provider,
    asOf: now,
    fetchedAt: now,
    freshness: 'stale',
    quality: ['unofficial'],
    note: `${error}:${capability}`,
  };
}

export { createErrorEnvelope };
