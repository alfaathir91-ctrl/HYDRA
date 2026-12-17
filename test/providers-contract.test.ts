import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import type { Env } from '../src/types';
import { fetchProvider, resetCircuitBreakers } from '../src/providers/http';
import { parseYahooChart, fetchYahooChart } from '../src/skills/yahoo-chart';
import { runFxResearch } from '../src/skills/fx-research';
import { runCryptoResearch } from '../src/skills/crypto-research';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetCircuitBreakers();
});

const yahooFixture = readFileSync('test/fixtures/yahoo-chart-bbca.json', 'utf8');

describe('provider contracts', () => {
  it('builds allowlisted provider URLs and rejects unknown providers', async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        urls.push(String(input));
        return jsonResponse({ currencies: [], rates: [], articles: [] });
      }),
    );
    const env = {} as Env;
    const base = { symbol: 'btc-bitcoin', assetClass: 'crypto' as const, param: 'btc-bitcoin' };

    await fetchProvider('yahoo', 'chart', { symbol: 'BBCA.JK', assetClass: 'stock', range: '3mo', timeframe: '1d' }, { env });
    await fetchProvider('frankfurter', 'quote', { symbol: 'USDIDR', assetClass: 'fx', param: 'USDIDR' }, { env });
    await fetchProvider('coinpaprika', 'search', { ...base, param: 'bitcoin' }, { env });
    await fetchProvider('coinpaprika', 'quote', base, { env });
    await fetchProvider('coinpaprika', 'tickers', { ...base, limit: 50 }, { env });
    await fetchProvider('coingecko', 'quote', { ...base, param: 'bitcoin' }, { env });
    await fetchProvider('gdelt', 'news', { symbol: 'saham', assetClass: 'stock', param: 'saham' }, { env });
    await fetchProvider('googlenews', 'news', { symbol: 'saham', assetClass: 'stock', param: 'saham' }, { env });

    expect(urls[0]).toBe(
      'https://query1.finance.yahoo.com/v8/finance/chart/BBCA.JK?range=3mo&interval=1d',
    );
    expect(urls[1]).toBe('https://api.frankfurter.dev/v2/rates?base=USD&quotes=IDR');
    expect(urls[2]).toBe('https://api.coinpaprika.com/v1/search?q=bitcoin&c=currencies&limit=10');
    expect(urls[3]).toBe('https://api.coinpaprika.com/v1/tickers/btc-bitcoin?quotes=USD');
    expect(urls[4]).toBe('https://api.coinpaprika.com/v1/tickers?quotes=USD&limit=50');
    expect(urls[5]).toContain('https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd');
    expect(urls[6]).toContain('https://api.gdeltproject.org/api/v2/doc/doc?query=saham');
    expect(urls[7]).toBe(
      'https://news.google.com/rss/search?q=saham&hl=id&gl=ID&ceid=ID:id',
    );
    for (const url of urls) {
      const host = new URL(url).hostname;
      expect([
        'query1.finance.yahoo.com',
        'api.frankfurter.dev',
        'api.coinpaprika.com',
        'api.coingecko.com',
        'api.gdeltproject.org',
        'news.google.com',
      ]).toContain(host);
    }

    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const unknown = await fetchProvider('evil', 'quote', base, { env });
    expect(unknown.envelope.note).toBe('provider_not_configured:quote');
    expect(fetchMock).not.toHaveBeenCalled();

    // Path traversal pada simbol tetap di-encode dan tidak mengganti host.
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ chart: { result: [] } })));
    await fetchProvider('yahoo', 'chart', {
      symbol: '../../evil.example/x?y=1',
      assetClass: 'stock',
    }, { env });
    const lastUrl = String(vi.mocked(fetch).mock.calls.at(-1)?.[0]);
    expect(new URL(lastUrl).hostname).toBe('query1.finance.yahoo.com');
    expect(new URL(lastUrl).pathname).toContain('%2F');
  });

  it('parses Yahoo chart fixture deterministically and fetches via contract URL', async () => {
    const raw = JSON.parse(yahooFixture);
    const parsed = parseYahooChart('BBCA.JK', raw, '2026-12-17T00:00:00.000Z');
    expect(parsed.error).toBeUndefined();
    expect(parsed.data).toMatchObject({
      symbol: 'BBCA.JK',
      name: 'PT Bank Central Asia Tbk',
      currency: 'IDR',
      price: 5625,
      previousClose: 6350,
    });
    expect(parsed.data!.bars.length).toBeGreaterThan(50);
    const last = parsed.data!.bars.at(-1)!;
    expect(last.c).toBeGreaterThan(0);
    expect(last.adjClose).toBeTypeOf('number');
    expect(Number.isNaN(Date.parse(last.t))).toBe(false);

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('query1.finance.yahoo.com/v8/finance/chart/BBCA.JK');
      return new Response(yahooFixture, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const chart = await fetchYahooChart({} as Env, 'BBCA.JK', { range: '3mo' });
    expect(chart.error).toBeUndefined();
    expect(chart.data?.price).toBe(5625);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('maps Frankfurter v2 rate payload to FX fact sheet', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('api.frankfurter.dev/v2/rates?base=USD&quotes=IDR');
      return jsonResponse([{ date: '2026-12-16', base: 'USD', quote: 'IDR', rate: 15850.5 }]);
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = await runFxResearch({} as Env, 'usdidr');
    expect(result.data.asset).toMatchObject({ symbol: 'USDIDR', assetClass: 'fx', currency: 'IDR' });
    expect(result.data.computed.rate).toBe(15850.5);
    expect(result.data.computed.price).toBe(15850.5);
    expect(result.data.sources[0]?.name).toContain('Frankfurter');
    expect(result.data.limitations.map((l) => l.code)).toContain('FX_EOD');
    expect(result.data.failedProviders).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('falls back to Yahoo chart when Frankfurter has no rate', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('api.frankfurter.dev')) return jsonResponse([]);
      if (url.includes('query1.finance.yahoo.com')) {
        return new Response(yahooFixture, { status: 200 });
      }
      throw new Error(`unexpected url ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = await runFxResearch({} as Env, 'USDIDR');
    expect(result.data.computed.rate).toBe(5625);
    expect(result.data.computed.previousClose).toBe(6350);
    expect(result.data.limitations.map((l) => l.code)).toContain('FX_FALLBACK');
    expect(result.data.failedProviders).toEqual([]);
  });

  it('maps CoinPaprika search + ticker payloads to crypto fact sheet', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/v1/search')) {
        return jsonResponse({
          currencies: [
            { id: 'low-rank', symbol: 'LOW', rank: 50, is_active: true },
            { id: 'btc-bitcoin', symbol: 'BTC', name: 'Bitcoin', rank: 1, is_active: true },
          ],
        });
      }
      if (url.includes('/v1/tickers/btc-bitcoin')) {
        return jsonResponse({
          id: 'btc-bitcoin',
          symbol: 'BTC',
          name: 'Bitcoin',
          last_updated: '2026-12-17T03:54:53.000Z',
          quotes: {
            USD: { price: 87000.5, percent_change_24h: 1.25, market_cap: 1_700_000_000_000, volume_24h: 35_000_000_000 },
          },
        });
      }
      throw new Error(`unexpected url ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = await runCryptoResearch({} as Env, 'btc');
    expect(result.data.asset).toMatchObject({ symbol: 'BTC', name: 'Bitcoin', assetClass: 'crypto', currency: 'USD' });
    expect(result.data.computed).toMatchObject({
      price: 87000.5,
      changePct: 1.25,
      marketCap: 1_700_000_000_000,
      volume24h: 35_000_000_000,
    });
    expect(result.data.sources[0]?.name).toContain('CoinPaprika');
    expect(result.data.limitations.map((l) => l.code)).toContain('CRYPTO_USD');
    expect(result.data.failedProviders).toEqual([]);
  });

  it('fails clearly when provider returns non-JSON or error payload without adding fake data', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('<html>oops</html>', { status: 200 })),
    );
    await expect(runCryptoResearch({} as Env, 'nonexistentcoin')).rejects.toThrow(/SYMBOL_NOT_FOUND/);
  });
});
