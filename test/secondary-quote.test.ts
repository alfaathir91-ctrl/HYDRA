import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import type { Env } from '../src/types';
import { resetCircuitBreakers, toTwelveDataSymbol } from '../src/providers/http';
import { fetchSecondaryQuote, parseTwelveDataPrice } from '../src/skills/secondary-quote';
import { runStockResearch } from '../src/skills/stock-research';

const yahooFixture = readFileSync('test/fixtures/yahoo-chart-bbca.json', 'utf8');
const KEY = 'test-key';
const envWithKey = { TWELVE_DATA_API_KEY: KEY } as Env;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetCircuitBreakers();
});

describe('secondary quote (Twelve Data)', () => {
  it('maps Yahoo symbols to Twelve Data', () => {
    expect(toTwelveDataSymbol('BBCA.JK')).toBe('BBCA');
    expect(toTwelveDataSymbol('AAPL')).toBe('AAPL');
    expect(toTwelveDataSymbol('^JKSE')).toBe('^JKSE');
  });

  it('parses Twelve Data price payloads', () => {
    expect(parseTwelveDataPrice({ price: '271.20' })).toEqual({ price: 271.2 });
    expect(parseTwelveDataPrice({ price: 100 })).toEqual({ price: 100 });
    expect(parseTwelveDataPrice({ code: 401, message: 'invalid key', status: 'error' })).toEqual({
      error: '401',
    });
    expect(parseTwelveDataPrice({}).error).toBe('no_data');
    expect(parseTwelveDataPrice(null).error).toBe('no_data');
  });

  it('is inactive without an API key and makes no network call', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchSecondaryQuote({} as Env, 'AAPL');
    expect(result).toEqual({ source: 'twelvedata', error: 'not_configured' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fetches through the allowlisted Twelve Data URL when a key is set', async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        urls.push(String(input));
        return new Response(JSON.stringify({ price: '5700.5' }), { status: 200 });
      }),
    );
    const result = await fetchSecondaryQuote(envWithKey, 'BBCA.JK');
    expect(result).toEqual({ source: 'twelvedata', price: 5700.5 });
    const url = new URL(urls[0]!);
    expect(url.hostname).toBe('api.twelvedata.com');
    expect(url.searchParams.get('symbol')).toBe('BBCA');
    expect(url.searchParams.get('exchange')).toBe('IDX');
    expect(url.searchParams.get('apikey')).toBe(KEY);
  });

  it('returns an error (never throws) when the provider fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('err', { status: 500 })));
    const result = await fetchSecondaryQuote(envWithKey, 'BBCA.JK');
    expect(result.source).toBe('twelvedata');
    expect(result.price).toBeUndefined();
    expect(result.error).toBe('http_500:quote');
  });
});

describe('stock research cross-check', () => {
  function stubSources(twelve: () => Response): void {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('query1.finance.yahoo.com')) return new Response(yahooFixture, { status: 200 });
        if (url.includes('api.twelvedata.com')) return twelve();
        throw new Error(`unexpected url ${url}`);
      }),
    );
  }

  const priceResponse = (price: string): (() => Response) =>
    () => new Response(JSON.stringify({ price }), { status: 200 });

  it('adds the second source without flagging a conflict when prices agree', async () => {
    stubSources(priceResponse('5630'));
    const result = await runStockResearch(envWithKey, 'BBCA.JK');
    expect(result.data.sources).toHaveLength(2);
    expect(result.data.sources[1]?.name).toContain('Twelve Data');
    expect(result.data.limitations.map((l) => l.code)).not.toContain('DATA_CONFLICT');
    expect(result.data.failedProviders).toEqual([]);
  });

  it('flags DATA_CONFLICT with both numbers when sources diverge >2%', async () => {
    stubSources(priceResponse('6000'));
    const result = await runStockResearch(envWithKey, 'BBCA.JK');
    const conflict = result.data.limitations.find((l) => l.code === 'DATA_CONFLICT');
    expect(conflict?.text).toContain('Yahoo 5625');
    expect(conflict?.text).toContain('Twelve Data 6000');
    // Angka utama tetap dari Yahoo (deterministik).
    expect(result.data.computed.price).toBe(5625);
  });

  it('degrades to Yahoo-only with SECONDARY_UNAVAILABLE when the second source fails', async () => {
    stubSources(() => new Response('err', { status: 500 }));
    const result = await runStockResearch(envWithKey, 'BBCA.JK');
    expect(result.data.sources).toHaveLength(1);
    expect(result.data.limitations.map((l) => l.code)).toContain('SECONDARY_UNAVAILABLE');
    expect(result.data.failedProviders).toContain('twelvedata:quote');
    expect(result.data.computed.price).toBe(5625);
  });

  it('stays quiet (Yahoo only, no noise) when no secondary key is configured', async () => {
    stubSources(() => {
      throw new Error('secondary should not be called without a key');
    });
    const result = await runStockResearch({} as Env, 'BBCA.JK');
    expect(result.data.sources).toHaveLength(1);
    expect(result.data.limitations.map((l) => l.code)).not.toContain('SECONDARY_UNAVAILABLE');
    expect(result.data.failedProviders).toEqual([]);
  });
});
