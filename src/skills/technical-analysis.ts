import type { FactSheet, DataEnvelope, SourceRef } from '../types';
import { nowIso } from '../lib/time';
import { computeChartMetrics } from '../analytics/chart-metrics';
import { resolveResearchTarget } from './research-resolver';
import { fetchYahooChart } from './yahoo-chart';
import type { Env } from '../types';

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

  const { data, error, warning } = await fetchYahooChart(env, yahooSymbol, {
    range: '1y',
    cacheTtlSeconds: 300,
  });
  if (!data || data.bars.length === 0) {
    throw new Error(`Data chart tidak tersedia untuk "${query}" (${error ?? 'no data'}).`);
  }

  const metrics = computeChartMetrics(data);
  const computed: Record<string, number> = {};
  const numericKeys: Array<keyof typeof metrics> = [
    'sma20', 'sma50', 'rsi14', 'macd', 'macdSignal', 'macdHist',
    'high20', 'low20', 'price', 'changePct', 'volume', 'trend',
  ];
  for (const key of numericKeys) {
    const value = metrics[key];
    if (typeof value === 'number' && Number.isFinite(value)) computed[key] = value;
  }

  const indicators: NonNullable<FactSheet['indicators']> = { bars: metrics.bars };
  if (metrics.sma20 !== undefined) indicators.sma20 = metrics.sma20;
  if (metrics.rsi14 !== undefined) indicators.rsi14 = metrics.rsi14;

  const factSheet: FactSheet = {
    request: {
      id: crypto.randomUUID(),
      command: 'ta',
      locale: 'id',
      generatedAt: nowIso(),
    },
    asset: {
      symbol: target.symbol,
      name: typeof data.name === 'string' ? data.name : target.name,
      assetClass: target.assetClass,
      currency: data.currency ?? 'USD',
    },
    indicators,
    computed,
    sources: [] as SourceRef[],
    limitations: [],
    failedProviders: [],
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
    text: 'Indikator (SMA/RSI Wilder/MACD) dihitung dari adjusted close Yahoo (tidak resmi); high/low 20 hari dari OHLC; verifikasi ke sumber resmi.',
  });
  if (warning === 'STALE_CACHE') {
    factSheet.limitations.push({
      code: 'STALE_CACHE',
      text: `Provider gagal; memakai data cache terakhir (diambil ${data.fetchedAt}).`,
    });
    factSheet.failedProviders.push('yahoo:chart');
  }

  return {
    data: factSheet,
    source: 'technical-analysis',
    asOf: source.asOf,
    fetchedAt: source.fetchedAt,
    freshness: warning === 'STALE_CACHE' ? 'stale' : 'delayed',
    quality: source.quality,
  };
}
