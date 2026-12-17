import type { Candle } from '../types';
import { fetchProvider } from '../providers/http';
import type { Env } from '../types';

export interface YahooChartResult {
  symbol: string;
  name?: string;
  currency?: string;
  price?: number;
  previousClose?: number;
  changePct?: number;
  volume?: number;
  asOf?: string;
  bars: Candle[];
  fetchedAt: string;
}

function toNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Parser murni (diekspor untuk unit test dengan fixture). */
export function parseYahooChart(
  symbol: string,
  raw: unknown,
  fetchedAt: string = new Date().toISOString(),
): { data?: YahooChartResult; error?: string } {
  const body = raw as { chart?: { result?: any[]; error?: { description?: string } } } | null;
  const chart = body?.chart;
  const node = Array.isArray(chart?.result) ? chart.result[0] : undefined;
  if (!node) {
    return { error: chart?.error?.description ?? 'no data' };
  }

  const meta = node.meta ?? {};
  const quote = node.indicators?.quote?.[0] ?? {};
  const adjCloseArr: Array<number | null> = Array.isArray(node.indicators?.adjclose?.[0]?.adjclose)
    ? node.indicators.adjclose[0].adjclose
    : [];
  const timestamps: number[] = Array.isArray(node.timestamp) ? node.timestamp : [];
  const closes: Array<number | null> = Array.isArray(quote.close) ? quote.close : [];
  const opens: Array<number | null> = Array.isArray(quote.open) ? quote.open : [];
  const highs: Array<number | null> = Array.isArray(quote.high) ? quote.high : [];
  const lows: Array<number | null> = Array.isArray(quote.low) ? quote.low : [];
  const volumes: Array<number | null> = Array.isArray(quote.volume) ? quote.volume : [];

  const bars: Candle[] = [];
  for (let i = 0; i < timestamps.length; i += 1) {
    const c = closes[i];
    if (!toNumber(c)) continue;
    const adj = adjCloseArr[i];
    bars.push({
      t: new Date((timestamps[i] ?? 0) * 1000).toISOString(),
      o: toNumber(opens[i]) ? (opens[i] as number) : c,
      h: toNumber(highs[i]) ? (highs[i] as number) : c,
      l: toNumber(lows[i]) ? (lows[i] as number) : c,
      c,
      v: toNumber(volumes[i]) ? (volumes[i] as number) : 0,
      adjClose: toNumber(adj) ? adj : c,
    });
  }

  const lastCandle = bars.length > 0 ? bars[bars.length - 1] : undefined;
  const prevCandle = bars.length > 1 ? bars[bars.length - 2] : undefined;
  const price = toNumber(meta.regularMarketPrice) ? meta.regularMarketPrice : lastCandle?.c;
  const previousClose = toNumber(meta.chartPreviousClose)
    ? meta.chartPreviousClose
    : prevCandle?.c;
  let changePct = toNumber(meta.regularMarketChangePercent)
    ? meta.regularMarketChangePercent
    : undefined;
  if (changePct === undefined && toNumber(price) && toNumber(previousClose) && previousClose! > 0) {
    changePct = ((price - previousClose) / previousClose) * 100;
  }
  const volume = toNumber(meta.regularMarketVolume) ? meta.regularMarketVolume : undefined;

  const asOf = toNumber(meta.regularMarketTime)
    ? new Date(meta.regularMarketTime * 1000).toISOString()
    : lastCandle?.t ?? fetchedAt;

  return {
    data: {
      symbol,
      name:
        (typeof meta.longName === 'string' && meta.longName) ||
        (typeof meta.shortName === 'string' && meta.shortName) ||
        undefined,
      currency: typeof meta.currency === 'string' ? meta.currency : undefined,
      price,
      previousClose,
      changePct,
      volume,
      asOf,
      bars,
      fetchedAt,
    },
  };
}

export interface FetchYahooChartOptions {
  range?: string;
  timeframe?: '1d' | '1w' | '1m';
  /** TTL cache D1 (detik). Default 180. */
  cacheTtlSeconds?: number;
  timeoutMs?: number;
}

/**
 * Ambil chart Yahoo secara shared untuk stock / FX / crypto / TA.
 * Symbol adalah Yahoo symbol (mis. BBCA.JK, AAPL, USDIDR=X, ^JKSE, BTC-USD).
 */
export async function fetchYahooChart(
  env: Env,
  symbol: string,
  opts: FetchYahooChartOptions = {},
): Promise<{ data?: YahooChartResult; error?: string; warning?: string }> {
  const range = opts.range ?? '6mo';
  const timeframe = opts.timeframe ?? '1d';
  const res = await fetchProvider<any>(
    'yahoo',
    'chart',
    {
      symbol,
      assetClass: 'stock',
      range,
      timeframe,
      cacheTtlSeconds: opts.cacheTtlSeconds ?? 180,
      timeoutMs: opts.timeoutMs ?? 5000,
    },
    { env },
  );
  const envelope = res.envelope;
  if (envelope.note || !envelope.data) {
    return { error: envelope.note ?? 'no data' };
  }
  const parsed = parseYahooChart(symbol, envelope.data, envelope.fetchedAt);
  return { ...parsed, warning: envelope.warning };
}
