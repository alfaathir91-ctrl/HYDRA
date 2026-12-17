import type { ProviderRequest, ProviderResponse } from './types';
import type { DataEnvelope, Freshness, QualityFlag } from '../types';
import { getCache, setCache } from '../cache/store';

// Base URL allowlist per provider (SSRF protection)
const PROVIDER_BASE_URLS: Record<string, string[]> = {
  'yahoo': ['query1.finance.yahoo.com'],
  'frankfurter': ['api.frankfurter.dev'],
  'coingecko': ['api.coingecko.com'],
  'coinpaprika': ['api.coinpaprika.com'],
  'gdelt': ['api.gdeltproject.org'],
  'googlenews': ['news.google.com'],
};

interface CachedProvider {
  data: unknown;
  asOf: string;
  fetchedAt: string;
  freshness: Freshness;
  quality: QualityFlag[];
  warning?: string;
}

function buildUrl(provider: string, capability: string, req: ProviderRequest): string | undefined {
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

/**
 * Fetch provider dengan retry/backoff singkat, cache D1 (fresh), dan stale-if-error.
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
  const url = buildUrl(provider, capability, req);
  if (!url) {
    return { envelope: createErrorEnvelope(provider, capability, 'provider_not_configured') };
  }

  const ttl = Math.max(0, req.cacheTtlSeconds ?? 0);
  const cacheKey = ttl > 0 ? cacheKeyFor(provider, capability, req) : '';
  let staleRecord: CachedProvider | undefined;

  if (ttl > 0 && db) {
    const cached = await getCache<CachedProvider>(db, cacheKey);
    if (cached) {
      if (cached.fresh) {
        return {
          envelope: {
            ...(cached.value as Omit<DataEnvelope<T>, 'source'>),
            data: cached.value.data as T,
            source: provider,
            cached: true,
          },
          raw: cached.value.data as T,
        };
      }
      staleRecord = cached.value;
    }
  }

  const timeoutMs = Math.min(Math.max(req.timeoutMs ?? 5000, 500), 12000);
  const maxAttempts = Math.min(Math.max(req.maxAttempts ?? 2, 1), 3);
  const isXml = provider === 'googlenews';
  let lastError = 'network_error';

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: {
          'User-Agent': 'HYDRA/1.0 (private-research-bot)',
          'Accept': isXml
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

      const data = (isXml ? await res.text() : await res.json()) as T;
      const now = new Date().toISOString();
      const envelope: DataEnvelope<T> = {
        data,
        source: provider,
        asOf: now,
        fetchedAt: now,
        freshness: provider === 'yahoo' || provider === 'coinpaprika' || provider === 'googlenews' ? 'live' : 'eod',
        quality: ['unofficial'],
      };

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

  // Stale-if-error: data cache terakhir masih lebih baik daripada error kosong,
  // asalkan diberi label jelas.
  if (staleRecord) {
    return {
      envelope: {
        ...(staleRecord as unknown as Omit<DataEnvelope<T>, 'source'>),
        data: staleRecord.data as T,
        source: provider,
        freshness: 'stale',
        warning: 'STALE_CACHE',
        cached: true,
      },
      raw: staleRecord.data as T,
    };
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
