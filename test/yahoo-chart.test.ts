import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseYahooChart } from '../src/skills/yahoo-chart';

const fixture = JSON.parse(
  readFileSync('test/fixtures/yahoo-chart-bbca.json', 'utf8'),
);

describe('parseYahooChart', () => {
  it('parses real fixture including adjclose and meta', () => {
    const parsed = parseYahooChart('BBCA.JK', fixture, '2026-12-17T00:00:00.000Z');
    expect(parsed.error).toBeUndefined();
    const data = parsed.data!;
    expect(data.symbol).toBe('BBCA.JK');
    expect(data.currency).toBe('IDR');
    expect(data.price).toBe(5625);
    expect(data.bars).toHaveLength(66);
    const last = data.bars[data.bars.length - 1]!;
    expect(last.adjClose).toBeCloseTo(5625, 6);
    expect(typeof data.fetchedAt).toBe('string');
  });

  it('falls back to close when adjclose is missing and skips null closes', () => {
    const raw = {
      chart: {
        result: [
          {
            meta: { regularMarketPrice: 150, currency: 'USD' },
            timestamp: [1700000000, 1700086400, 1700172800],
            indicators: {
              quote: [{ open: [148, null, 151], high: [152, null, 153], low: [147, null, 149], close: [150, null, 152], volume: [100, null, 200] }],
            },
          },
        ],
      },
    };
    const parsed = parseYahooChart('TEST', raw, '2026-01-01T00:00:00.000Z');
    expect(parsed.error).toBeUndefined();
    expect(parsed.data!.bars).toHaveLength(2);
    expect(parsed.data!.bars[0]!.adjClose).toBe(150);
    expect(parsed.data!.bars[0]!.o).toBe(148);
  });

  it('returns provider error description when result is missing', () => {
    const parsed = parseYahooChart('NOPE', {
      chart: { result: [], error: { description: 'No data found' } },
    });
    expect(parsed.data).toBeUndefined();
    expect(parsed.error).toBe('No data found');
  });
});
