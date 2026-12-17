import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/types';
import { fetchProvider } from '../src/providers/http';
import { createCacheDb } from './helpers/fake-d1';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const req = { symbol: 'btc', assetClass: 'crypto' as const, param: 'btc' };

describe('providers/http', () => {
  it('retries 5xx then succeeds', async () => {
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls += 1;
      return calls === 1
        ? new Response('upstream error', { status: 503 })
        : jsonResponse({ currencies: [{ id: 'btc-bitcoin' }] });
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await fetchProvider('coinpaprika', 'search', req, {
      env: {} as Env,
    });

    expect(calls).toBe(2);
    expect(res.envelope.note).toBeUndefined();
    expect((res.envelope.data as { currencies: Array<{ id: string }> }).currencies[0]?.id).toBe(
      'btc-bitcoin',
    );
  });

  it('does not retry non-retryable 4xx', async () => {
    const fetchMock = vi.fn(async () => new Response('not found', { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await fetchProvider('coinpaprika', 'quote', req, { env: {} as Env });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res.envelope.note).toBe('http_404:quote');
  });

  it('serves fresh D1 cache without calling the network twice', async () => {
    const { db } = createCacheDb();
    const env = { DB: db } as unknown as Env;
    const fetchMock = vi.fn(async () => jsonResponse({ currencies: [{ id: 'btc-bitcoin' }] }));
    vi.stubGlobal('fetch', fetchMock);

    const options = { ...req, cacheTtlSeconds: 60 };
    const first = await fetchProvider('coinpaprika', 'search', options, { env });
    const second = await fetchProvider('coinpaprika', 'search', options, { env });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(first.envelope.cached).toBeUndefined();
    expect(second.envelope.cached).toBe(true);
    expect(second.envelope.warning).toBeUndefined();
    expect((second.envelope.data as { currencies: Array<{ id: string }> }).currencies[0]?.id).toBe(
      'btc-bitcoin',
    );
  });

  it('falls back to stale cache with a clear warning when provider fails', async () => {
    const { db, store } = createCacheDb();
    const env = { DB: db } as unknown as Env;
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls += 1;
      if (calls === 1) return jsonResponse({ currencies: [{ id: 'btc-bitcoin' }] });
      throw new Error('network down');
    });
    vi.stubGlobal('fetch', fetchMock);

    const options = { ...req, cacheTtlSeconds: 60 };
    await fetchProvider('coinpaprika', 'search', options, { env });

    // Paksa cache kedaluwarsa, lalu provider gagal.
    const key = [...store.keys()][0]!;
    const record = store.get(key)!;
    record.expires_at = new Date(Date.now() - 1000).toISOString();

    const stale = await fetchProvider('coinpaprika', 'search', { ...options, maxAttempts: 1 }, { env });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(stale.envelope.note).toBeUndefined();
    expect(stale.envelope.warning).toBe('STALE_CACHE');
    expect(stale.envelope.freshness).toBe('stale');
    expect(stale.envelope.cached).toBe(true);
    expect((stale.envelope.data as { currencies: Array<{ id: string }> }).currencies[0]?.id).toBe(
      'btc-bitcoin',
    );
  });
});
