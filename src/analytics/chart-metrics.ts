import type { Candle } from '../types';
import { macd, rsiWilder, sma } from './indicators';

export interface ChartMetrics {
  bars: number;
  price?: number;
  changePct?: number;
  volume?: number;
  sma20?: number;
  sma50?: number;
  rsi14?: number;
  macd?: number;
  macdSignal?: number;
  macdHist?: number;
  high20?: number;
  low20?: number;
  /** 1 = price > SMA20 > SMA50, -1 = price < SMA20 < SMA50, 0 = campuran */
  trend?: number;
}

interface ChartInput {
  price?: number;
  changePct?: number;
  volume?: number;
  bars: Candle[];
}

/**
 * Hitung metrik teknikal deterministik dari chart.
 * Indikator memakai adjusted close agar split/dividen tidak mendistorsi sinyal.
 */
export function computeChartMetrics(input: ChartInput): ChartMetrics {
  const bars = input.bars;
  const closes = bars.map((b) => b.adjClose ?? b.c);
  const metrics: ChartMetrics = { bars: bars.length };

  const sma20 = sma(closes, 20);
  const sma50 = sma(closes, 50);
  const rsi14 = rsiWilder(closes, 14);
  if (sma20 !== undefined) metrics.sma20 = sma20;
  if (sma50 !== undefined) metrics.sma50 = sma50;
  if (rsi14 !== undefined) metrics.rsi14 = rsi14;

  const last20 = bars.slice(-20);
  if (last20.length === 20) {
    metrics.high20 = Math.max(...last20.map((b) => b.h));
    metrics.low20 = Math.min(...last20.map((b) => b.l));
  }

  const macdResult = macd(closes);
  if (macdResult) {
    metrics.macd = macdResult.macd;
    metrics.macdSignal = macdResult.signal;
    metrics.macdHist = macdResult.hist;
  }

  if (typeof input.price === 'number') metrics.price = input.price;
  if (typeof input.changePct === 'number') metrics.changePct = input.changePct;
  if (typeof input.volume === 'number') metrics.volume = input.volume;

  if (typeof metrics.price === 'number' && sma20 !== undefined && sma50 !== undefined) {
    if (metrics.price > sma20 && sma20 > sma50) metrics.trend = 1;
    else if (metrics.price < sma20 && sma20 < sma50) metrics.trend = -1;
    else metrics.trend = 0;
  }

  return metrics;
}
