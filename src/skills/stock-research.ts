import type { FactSheet, DataEnvelope, SourceRef } from '../types';
import { nowIso } from '../lib/time';
import { computeChartMetrics } from '../analytics/chart-metrics';
import { fetchYahooChart } from './yahoo-chart';
import type { Env } from '../types';

/**
 * Skill: stock-research
 * Mengambil data chart Yahoo (6 bulan harian) untuk simbol apa pun yang
 * didukung Yahoo (IDX BBCA.JK, saham global AAPL, indeks ^JKSE, dll).
 * Tidak ada wallet, private key, atau eksekusi transaksi.
 */
export async function runStockResearch(
  env: Env,
  symbol: string,
): Promise<DataEnvelope<FactSheet>> {
  const normalized = symbol.toUpperCase().trim();
  if (!normalized || normalized.length > 24) {
    throw new Error('PARAM_REQUIRED: simbol Yahoo (mis. BBCA.JK, AAPL, ^JKSE)');
  }

  const factSheet: FactSheet = {
    request: {
      id: crypto.randomUUID(),
      command: 'research',
      locale: 'id',
      generatedAt: nowIso(),
    },
    asset: { symbol: normalized, assetClass: 'stock', currency: 'USD' },
    computed: {},
    sources: [] as SourceRef[],
    limitations: [],
    failedProviders: [],
  };

  const { data, error, warning } = await fetchYahooChart(env, normalized, { range: '6mo' });
  if (!data) {
    factSheet.failedProviders.push('yahoo:chart');
    factSheet.limitations.push({
      code: 'PROVIDER_ERROR',
      text: `Data Yahoo Finance tidak tersedia untuk ${normalized} (${error ?? 'no data'}).`,
    });
    return {
      data: factSheet,
      source: 'stock-research',
      asOf: nowIso(),
      fetchedAt: nowIso(),
      freshness: 'stale',
      quality: ['unofficial'],
    };
  }

  if (typeof data.name === 'string') factSheet.asset.name = data.name;
  if (data.currency) factSheet.asset.currency = data.currency;
  if (typeof data.price === 'number') factSheet.computed.price = data.price;
  if (typeof data.previousClose === 'number') factSheet.computed.previousClose = data.previousClose;
  if (typeof data.changePct === 'number') factSheet.computed.changePct = data.changePct;
  if (typeof data.volume === 'number') factSheet.computed.volume = data.volume;

  // Indikator memakai adjusted close agar split/dividen tidak mendistorsi sinyal.
  const metrics = computeChartMetrics(data);
  const computedKeys = ['sma20', 'sma50', 'rsi14', 'macd', 'macdSignal', 'macdHist', 'high20', 'low20'] as const;
  for (const key of computedKeys) {
    const value = metrics[key];
    if (typeof value === 'number' && Number.isFinite(value)) factSheet.computed[key] = value;
  }
  factSheet.indicators = { bars: metrics.bars };
  if (metrics.sma20 !== undefined) factSheet.indicators.sma20 = metrics.sma20;
  if (metrics.rsi14 !== undefined) factSheet.indicators.rsi14 = metrics.rsi14;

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
    text: data.symbol.endsWith('.JK')
      ? 'Harga harian dari Yahoo Finance untuk saham IDX (tidak resmi) — dapat tertunda; SMA/RSI memakai adjusted close; verifikasi ke IDX/emiten.'
      : 'Harga harian dari Yahoo Finance (tidak resmi) — dapat tertunda; SMA/RSI memakai adjusted close; verifikasi ke bursa/sumber resmi.',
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
    source: 'stock-research',
    asOf: source.asOf,
    fetchedAt: source.fetchedAt,
    freshness: warning === 'STALE_CACHE' ? 'stale' : source.freshness,
    quality: source.quality,
  };
}
