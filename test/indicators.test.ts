import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { ema, macd, rsiWilder, sma } from '../src/analytics/indicators';
import { parseYahooChart } from '../src/skills/yahoo-chart';

// Dataset klasik StockCharts untuk verifikasi Wilder RSI(14).
const CLASSIC_CLOSES = [
  44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.10, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61,
  46.28, 46.28, 46.00, 46.03, 46.41, 46.22, 45.64, 46.21, 46.25, 45.71, 46.45, 45.78, 45.35,
  44.03, 44.18, 44.22, 44.57, 43.42, 42.66, 43.13,
];

function loadFixtureBars() {
  const raw = JSON.parse(
    readFileSync('test/fixtures/yahoo-chart-bbca.json', 'utf8'),
  );
  const parsed = parseYahooChart('BBCA.JK', raw, '2026-12-17T00:00:00.000Z');
  if (!parsed.data) throw new Error(parsed.error);
  return parsed.data;
}

describe('analytics/indicators', () => {
  it('SMA and EMA are seeded correctly', () => {
    expect(sma([1, 2, 3, 4, 5], 3)).toBe(4);
    expect(sma([1, 2], 3)).toBeUndefined();
    // SMA(3) = 2 at index 2; k = 0.5; next = 4*0.5 + 2*0.5 = 3; next = 5*0.5 + 3*0.5 = 4
    expect(ema([1, 2, 3, 4, 5], 3)).toBeCloseTo(4, 10);
    expect(ema([1, 2], 3)).toBeUndefined();
  });

  it('Wilder RSI matches the classic reference dataset', () => {
    const first = rsiWilder(CLASSIC_CLOSES.slice(0, 15), 14);
    const last = rsiWilder(CLASSIC_CLOSES, 14);
    expect(first).toBeCloseTo(70.46, 1);
    expect(last).toBeCloseTo(37.79, 1);
  });

  it('RSI handles flat, all-up, and short series', () => {
    expect(rsiWilder(new Array(20).fill(100), 14)).toBe(50);
    expect(rsiWilder(Array.from({ length: 20 }, (_, i) => i + 1), 14)).toBe(100);
    expect(rsiWilder([1, 2, 3], 14)).toBeUndefined();
  });

  it('MACD on real BBCA.JK adjusted-close fixture matches reference library', () => {
    const data = loadFixtureBars();
    expect(data.bars).toHaveLength(66);
    const closes = data.bars.map((b) => b.adjClose ?? b.c);
    const result = macd(closes);
    expect(result).toBeDefined();
    expect(result!.macd).toBeCloseTo(41.5468297301, 8);
    expect(result!.signal).toBeCloseTo(95.3432029713, 8);
    expect(result!.hist).toBeCloseTo(-53.7963732411, 8);
    expect(sma(closes, 20)).toBeCloseTo(5874.864599609375, 8);
    expect(rsiWilder(closes, 14)).toBeCloseTo(44.81, 1);
  });

  it('MACD returns undefined on short series', () => {
    expect(macd(Array.from({ length: 20 }, (_, i) => i + 1))).toBeUndefined();
  });
});
