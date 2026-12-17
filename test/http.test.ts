import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/types';
import {
  CIRCUIT_FAILURE_THRESHOLD,
  fetchProvider,
  getCircuitState,
  listCircuitBreakers,
  resetCircuitBreakers,
} from '../src/providers/http';
import { createCacheDb } from './helpers/fake-d1';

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
    expect(stale.envelope.staleReason).toBe('provider_error');
    expect(stale.envelope.staleSince).toBeTypeOf('string');
    expect(stale.envelope.ageSeconds).toBeGreaterThanOrEqual(0);
  });

  it('returns age metadata for fresh cache hits', async () => {
    const { db } = createCacheDb();
    const env = { DB: db } as unknown as Env;
    const fetchMock = vi.fn(async () => jsonResponse({ currencies: [] }));
    vi.stubGlobal('fetch', fetchMock);
    const options = { ...req, cacheTtlSeconds: 60 };
    await fetchProvider('coinpaprika', 'search', options, { env });
    const second = await fetchProvider('coinpaprika', 'search', options, { env });
    expect(second.envelope.cached).toBe(true);
    expect(second.envelope.ageSeconds).toBeGreaterThanOrEqual(0);
    expect(second.envelope.staleReason).toBeUndefined();
  });

  it('opens the circuit after consecutive failures and stops network calls', async () => {
    const fetchMock = vi.fn(async () => new Response('down', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);
    const env = {} as Env;
    const fastReq = { ...req, maxAttempts: 1 };

    for (let i = 0; i < CIRCUIT_FAILURE_THRESHOLD; i += 1) {
      const res = await fetchProvider('coinpaprika', 'search', fastReq, { env });
      expect(res.envelope.note).toBe('http_503:search');
    }
    expect(fetchMock).toHaveBeenCalledTimes(CIRCUIT_FAILURE_THRESHOLD);
    expect(getCircuitState('coinpaprika')?.open).toBe(true);
    expect(listCircuitBreakers().map((c) => c.provider)).toContain('coinpaprika');

    const blocked = await fetchProvider('coinpaprika', 'search', fastReq, { env });
    expect(fetchMock).toHaveBeenCalledTimes(CIRCUIT_FAILURE_THRESHOLD);
    expect(blocked.envelope.note).toBe('circuit_open:search');
  });

  it('serves stale cache with circuit_open metadata while circuit is open', async () => {
    const { db, store } = createCacheDb();
    const env = { DB: db } as unknown as Env;
    let mode: 'ok' | 'fail' = 'ok';
    const fetchMock = vi.fn(async () => {
      if (mode === 'fail') return new Response('down', { status: 503 });
      return jsonResponse({ currencies: [{ id: 'btc-bitcoin' }] });
    });
    vi.stubGlobal('fetch', fetchMock);
    const options = { ...req, cacheTtlSeconds: 60, maxAttempts: 1 };
    await fetchProvider('coinpaprika', 'search', options, { env });

    const key = [...store.keys()][0]!;
    store.get(key)!.expires_at = new Date(Date.now() - 1000).toISOString();
    mode = 'fail';
    for (let i = 0; i < CIRCUIT_FAILURE_THRESHOLD; i += 1) {
      const res = await fetchProvider('coinpaprika', 'search', options, { env });
      expect(res.envelope.warning).toBe('STALE_CACHE');
    }
    expect(getCircuitState('coinpaprika')?.open).toBe(true);
    const callsBefore = fetchMock.mock.calls.length;
    const cached = await fetchProvider('coinpaprika', 'search', options, { env });
    expect(fetchMock).toHaveBeenCalledTimes(callsBefore);
    expect(cached.envelope.warning).toBe('STALE_CACHE');
    expect(cached.envelope.staleReason).toBe('circuit_open');
    expect(cached.envelope.freshness).toBe('stale');
  });

  it('does not trip the circuit on non-retryable 4xx', async () => {
    const fetchMock = vi.fn(async () => new Response('not found', { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);
    const env = {} as Env;
    for (let i = 0; i < CIRCUIT_FAILURE_THRESHOLD + 1; i += 1) {
      await fetchProvider('coinpaprika', 'quote', { ...req, maxAttempts: 1 }, { env });
    }
    expect(getCircuitState('coinpaprika')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(CIRCUIT_FAILURE_THRESHOLD + 1);
  });

  it('recovers after circuit window expires', async () => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    let fail = true;
    const fetchMock = vi.fn(async () =>
      fail ? new Response('down', { status: 503 }) : jsonResponse({ currencies: [] }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const env = {} as Env;
    const fastReq = { ...req, maxAttempts: 1 };
    for (let i = 0; i < CIRCUIT_FAILURE_THRESHOLD; i += 1) {
      await fetchProvider('coinpaprika', 'search', fastReq, { env });
    }
    await fetchProvider('coinpaprika', 'search', fastReq, { env });
    expect(fetchMock).toHaveBeenCalledTimes(CIRCUIT_FAILURE_THRESHOLD);

    now += 61_000;
    fail = false;
    const recovered = await fetchProvider('coinpaprika', 'search', fastReq, { env });
    expect(recovered.envelope.note).toBeUndefined();
    expect(getCircuitState('coinpaprika')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(CIRCUIT_FAILURE_THRESHOLD + 1);
  });
});
