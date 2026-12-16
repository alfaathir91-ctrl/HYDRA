import type {
  ProviderRequest,
  ProviderResponse,
  Freshness,
  QualityFlag,
} from './types';
import type { DataEnvelope } from '../types';

// Base URL allowlist per provider (SSRF protection)
const PROVIDER_BASE_URLS: Record<string, string[]> = {
  'yahoo': ['query1.finance.yahoo.com'],
  'frankfurter': ['api.frankfurter.dev'],
  'coingecko': ['api.coingecko.com'],
  'coinpaprika': ['api.coinpaprika.com'],
  'gdelt': ['api.gdeltproject.org'],
  'googlenews': ['news.google.com'],
};

export async function fetchProvider<T = unknown>(
  providerId: string,
  capability: string,
  req: ProviderRequest,
  ctx: { waitUntil?: (p: Promise<void>) => void; env: any },
): Promise<ProviderResponse<T>> {
  const provider = providerId ?? 'yahoo'; // default
  const allowed = PROVIDER_BASE_URLS[provider] ?? [];
  const baseUrl = allowed[0] ?? '';

  if (!baseUrl) {
    return { envelope: createErrorEnvelope(provider, capability, 'provider_not_configured') };
  }

  // Build URL dari symbol + params (hanya konstan + symbol yang sudah divalidasi)
  let url: string;
  switch (provider) {
    case 'yahoo': {
      if (capability === 'search') {
        const q = encodeURIComponent(req.param ?? req.symbol ?? '');
        url = `https://${baseUrl}/v1/finance/search?q=${q}&quotesCount=10&newsCount=0`;
      } else {
        const range = req.range ?? '6mo';
        const interval = req.timeframe ?? '1d';
        url = `https://${baseUrl}/v8/finance/chart/${encodeURIComponent(req.symbol)}?range=${encodeURIComponent(range)}&interval=${encodeURIComponent(interval)}`;
      }
      break;
    }
    case 'frankfurter': {
      // Frankfurter v2: /v2/rates?base=USD&quotes=IDR
      const pair = (req.param ?? req.symbol).toUpperCase();
      const base = pair.slice(0, 3);
      const quote = pair.slice(3, 6);
      url = `https://${baseUrl}/v2/rates?base=${encodeURIComponent(base)}&quotes=${encodeURIComponent(quote)}`;
      break;
    }
    case 'coingecko': {
      const id = (req.param ?? req.symbol).toLowerCase();
      url = `https://${baseUrl}/api/v3/coins/markets?vs_currency=usd&ids=${encodeURIComponent(id)}&price_change_percentage=24h`;
      break;
    }
    case 'coinpaprika': {
      if (capability === 'search') {
        const q = encodeURIComponent(req.param ?? req.symbol ?? '');
        url = `https://${baseUrl}/v1/search?q=${q}&c=currencies&limit=10`;
      } else {
        const id = encodeURIComponent(req.param ?? req.symbol ?? '');
        url = `https://${baseUrl}/v1/tickers/${id}?quotes=USD`;
      }
      break;
    }
    case 'gdelt': {
      // GDELT DOC 2.0 artlist: /v2/doc/doc?query=...&mode=artlist&format=json
      const query = encodeURIComponent(req.param ?? req.symbol ?? '');
      url = `https://${baseUrl}/api/v2/doc/doc?query=${query}&mode=artlist&maxrecords=10&format=json&timespan=14d&sort=hybridrel`;
      break;
    }
    case 'googlenews': {
      const query = encodeURIComponent(req.param ?? req.symbol ?? '');
      url = `https://${baseUrl}/rss/search?q=${query}&hl=id&gl=ID&ceid=ID:id`;
      break;
    }
    default:
      return { envelope: createErrorEnvelope(provider, capability, 'unsupported_provider') };
  }

  // Fetch dengan timeout 8s
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8000);
  const isXml = provider === 'googlenews';

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        'User-Agent': 'HYDRA/1.0 (private-research-bot)',
        'Accept': isXml
          ? 'application/rss+xml, application/xml;q=0.9, text/xml;q=0.8'
          : 'application/json',
      },
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (!res.ok) {
      return { envelope: createErrorEnvelope(provider, capability, `http_${res.status}`) };
    }

    const data = (isXml ? await res.text() : await res.json()) as T;

    // Normalisasi ke DataEnvelope
    const now = new Date().toISOString();
    const envelope: DataEnvelope<T> = {
      data,
      source: provider,
      asOf: now,
      fetchedAt: now,
      freshness: 'live',
      quality: ['unofficial'],
    };

    return { envelope, raw: data };
  } catch (err: any) {
    clearTimeout(timeoutId);
    const message = err.name === 'AbortError' ? 'timeout_8s' : err.message ?? 'network_error';
    return { envelope: createErrorEnvelope(provider, capability, message) };
  }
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
    note: error,
  };
}

// Export untuk test
export { createErrorEnvelope };
