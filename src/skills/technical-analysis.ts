import type { FactSheet, DataEnvelope, SourceRef } from '../types';
import { nowIso } from '../lib/time';
import { resolveResearchTarget } from './research-resolver';
import { fetchYahooChart } from './yahoo-chart';
import type { Env } from '../types';

/** Ekspansi nilai untuk EMA. */
function ema(values: number[], period: number): number[] {
  if (values.length < period) return [];
  const k = 2 / (period + 1);
  const result: number[] = [];
  let prev = values[0]!;
  for (let i = 1; i < values.length; i += 1) {
    const val = values[i]!;
    prev = val * k + prev * (1 - k);
    if (i >= period - 1) result.push(prev);
  }
  return result;
}

function sma(values: number[], period: number): number | undefined {
  if (values.length < period) return undefined;
  return values.slice(-period).reduce((a, b) => a + b, 0) / period;
}

function rsi14Of(values: number[], period = 14): number | undefined {
  if (values.length < period + 1) return undefined;
  const changes: number[] = [];
  for (let i = 1; i < values.length; i += 1) changes.push(values[i]! - values[i - 1]!);
  const recent = changes.slice(-period);
  let gains = 0;
  let losses = 0;
  for (const ch of recent) {
    if (ch > 0) gains += ch;
    else losses -= ch;
  }
  if (losses === 0) return gains === 0 ? 50 : 100;
  const rs = gains / losses;
  return 100 - 100 / (1 + rs);
}

/** Skill: /ta <aset>. Menggunakan chart Yahoo (1 tahun harian) + indikator deterministik. */
export async function runTechnicalAnalysis(
  env: Env,
  query: string,
): Promise<DataEnvelope<FactSheet>> {
  const target = await resolveResearchTarget(env, query);
  if ('error' in target) {
    throw new Error(target.error);
  }

  let yahooSymbol = target.yahooSymbol;
  if (!yahooSymbol) {
    if (target.skill === 'fx-research') {
      yahooSymbol = `${target.symbol}=X`;
    } else if (target.skill === 'crypto-research') {
      yahooSymbol = `${target.symbol.toUpperCase()}-USD`;
    } else {
      yahooSymbol = target.symbol;
    }
  }

  const { data, error } = await fetchYahooChart(env, yahooSymbol, { range: '1y' });
  if (!data || data.bars.length === 0) {
    throw new Error(`Data chart tidak tersedia untuk "${query}" (${error ?? 'no data'}).`);
  }

  const closes = data.bars.map((b) => b.c);
  const computed: Record<string, number> = {};
  const sma20 = sma(closes, 20);
  const sma50 = sma(closes, 50);
  const rsi14 = rsi14Of(closes, 14);
  const last20 = closes.slice(-20);
  if (sma20 !== undefined) computed.sma20 = sma20;
  if (sma50 !== undefined) computed.sma50 = sma50;
  if (rsi14 !== undefined) computed.rsi14 = rsi14;

  if (last20.length === 20) {
    computed.high20 = Math.max(...last20);
    computed.low20 = Math.min(...last20);
  }

  // MACD (12, 26, 9)
  const ema12 = ema(closes, 12);
  const ema26 = ema(closes, 26);
  const macdValues: number[] = [];
  for (let i = 0; i < Math.min(ema12.length, ema26.length); i += 1) {
    macdValues.push(ema12[i]! - ema26[i]!);
  }
  if (macdValues.length >= 9) {
    const ema9 = ema(macdValues, 9);
    if (ema9.length > 0) {
      const signal = ema9[ema9.length - 1]!;
      computed.macd = macdValues[macdValues.length - 1]!;
      computed.macdSignal = signal;
      computed.macdHist = macdValues[macdValues.length - 1]! - signal;
    }
  }

  if (typeof data.price === 'number') computed.price = data.price;
  if (typeof data.changePct === 'number') computed.changePct = data.changePct;
  if (typeof data.volume === 'number') computed.volume = data.volume;

  // Tren dasar dari SMA20 vs SMA50 (jika tersedia)
  if (typeof computed.price === 'number' && sma20 !== undefined && sma50 !== undefined) {
    if (computed.price > sma20 && sma20 > sma50) computed.trend = 1;
    else if (computed.price < sma20 && sma20 < sma50) computed.trend = -1;
    else computed.trend = 0;
  }

  const factSheet: FactSheet = {
    request: {
      id: crypto.randomUUID(),
      command: 'ta',
      locale: 'id',
      generatedAt: nowIso(),
    },
    asset: {
      symbol: target.symbol,
      name: typeof data.name === 'string' ? data.name : undefined,
      assetClass: target.assetClass,
      currency: data.currency ?? 'USD',
    },
    indicators: { bars: data.bars.length },
    computed,
    sources: [] as SourceRef[],
    limitations: [],
    failedProviders: [],
  };

  if (typeof computed.rsi14 === 'number') factSheet.indicators = {
    bars: data.bars.length,
    sma20,
    rsi14: computed.rsi14,
  };

  const source: SourceRef = {
    id: 1,
    name: 'Yahoo Finance (chart, tidak resmi)',
    asOf: data.asOf ?? nowIso(),
    fetchedAt: data.fetchedAt,
    freshness: 'delayed',
    quality: ['unofficial'],
  };
  factSheet.sources.push(source);
  factSheet.limitations.push({
    code: 'UNOFFICIAL_SOURCE',
    text: 'Indikator dihitung dari data harian Yahoo Finance (tidak resmi); verifikasi ke sumber resmi.',
  });

  return {
    data: factSheet,
    source: 'technical-analysis',
    asOf: source.asOf,
    fetchedAt: source.fetchedAt,
    freshness: 'delayed',
    quality: source.quality,
  };
}
