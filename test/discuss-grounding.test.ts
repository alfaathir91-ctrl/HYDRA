import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import type { Env } from '../src/types';
import { buildCryptoMarketFactSheet } from '../src/skills/discuss-grounding';
import { createCacheDb } from './helpers/fake-d1';

const tickerFixture = JSON.parse(
  readFileSync('test/fixtures/coinpaprika-tickers.json', 'utf8'),
);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('buildCryptoMarketFactSheet', () => {
  it('filters ranks 1-50, builds deterministic facts F1..Fn, and flags breadth correctly', async () => {
    const { db } = createCacheDb();
    const env = { DB: db } as unknown as Env;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify(tickerFixture), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );

    const sheet = await buildCryptoMarketFactSheet(env);

    expect(sheet.facts).toHaveLength(8);
    expect(sheet.facts.map((f) => f.id)).toEqual(['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8']);

    const byLabel = Object.fromEntries(sheet.facts.map((f) => [f.label, f]));
    expect(byLabel['Perubahan 24 jam tinggi: SOL']?.text).toContain('$123,45');
    expect(byLabel['Perubahan 24 jam tinggi: SOL']?.text).toContain('+5,67%');
    expect(byLabel['Perubahan 24 jam tinggi: SOL']?.numerics).toEqual([123.45, 5.67]);
    expect(byLabel['Perubahan 24 jam lemah: DOGE']?.text).toContain('-4,75%');
    expect(byLabel['Breadth 24 jam']?.text).toContain('Dari 7 koin teratas, 4 koin');
    expect(byLabel['Breadth 24 jam']?.text).toContain('3 koin negatif');
    expect(byLabel['Breadth 24 jam']?.numerics).toEqual([7, 4, 3]);
    // Rank 99 tidak boleh masuk universe.
    expect(sheet.facts.some((f) => f.text.includes('OUT'))).toBe(false);
    expect(sheet.sources[0]).toContain('CoinPaprika');
  });
});
