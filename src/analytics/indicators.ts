/**
 * Indikator teknikal deterministik.
 * Rumus mengikuti standar umum:
 * - SMA: rata-rata sederhana.
 * - EMA: di-seed dengan SMA pada periode pertama.
 * - RSI: Wilder smoothing (14 periode default).
 * - MACD: EMA(fast) - EMA(slow), signal = EMA(signalPeriod) dari garis MACD.
 */

export function sma(values: number[], period: number): number | undefined {
  if (period <= 0 || values.length < period) return undefined;
  const slice = values.slice(-period);
  let sum = 0;
  for (const value of slice) sum += value;
  return sum / period;
}

/** EMA sejajar indeks input; indeks sebelum `period - 1` bernilai undefined. */
export function emaSeries(values: number[], period: number): Array<number | undefined> {
  const out: Array<number | undefined> = new Array(values.length).fill(undefined);
  if (period <= 0 || values.length < period) return out;

  let sum = 0;
  for (let i = 0; i < period; i += 1) sum += values[i]!;
  let prev = sum / period;
  out[period - 1] = prev;

  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i += 1) {
    prev = values[i]! * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function ema(values: number[], period: number): number | undefined {
  const series = emaSeries(values, period);
  for (let i = series.length - 1; i >= 0; i -= 1) {
    const value = series[i];
    if (value !== undefined) return value;
  }
  return undefined;
}

export function rsiWilder(values: number[], period = 14): number | undefined {
  if (period <= 0 || values.length < period + 1) return undefined;

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i += 1) {
    const change = values[i]! - values[i - 1]!;
    if (change > 0) gainSum += change;
    else lossSum -= change;
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;

  for (let i = period + 1; i < values.length; i += 1) {
    const change = values[i]! - values[i - 1]!;
    const gain = change > 0 ? change : 0;
    const loss = change < 0 ? -change : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }

  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

export interface MacdResult {
  macd: number;
  signal: number;
  hist: number;
}

export function macd(
  values: number[],
  fastPeriod = 12,
  slowPeriod = 26,
  signalPeriod = 9,
): MacdResult | undefined {
  if (values.length < slowPeriod + signalPeriod - 1) return undefined;

  const fast = emaSeries(values, fastPeriod);
  const slow = emaSeries(values, slowPeriod);
  const macdLine: number[] = [];
  for (let i = 0; i < values.length; i += 1) {
    const f = fast[i];
    const s = slow[i];
    if (f !== undefined && s !== undefined) macdLine.push(f - s);
  }
  if (macdLine.length < signalPeriod) return undefined;

  const signalSeries = emaSeries(macdLine, signalPeriod);
  let signal: number | undefined;
  for (let i = signalSeries.length - 1; i >= 0; i -= 1) {
    const value = signalSeries[i];
    if (value !== undefined) {
      signal = value;
      break;
    }
  }
  if (signal === undefined) return undefined;

  const lastMacd = macdLine[macdLine.length - 1]!;
  return { macd: lastMacd, signal, hist: lastMacd - signal };
}
