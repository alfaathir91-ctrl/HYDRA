import type { FactSheet, DataEnvelope, SourceRef } from '../types';
import { nowIso } from '../lib/time';
import { computeChartMetrics } from '../analytics/chart-metrics';
import { fetchYahooChart } from './yahoo-chart';
import { fetchSecondaryQuote } from './secondary-quote';
import type { SecondaryQuote } from './secondary-quote';
import type { Env } from '../types';

/** Format angka sederhana yang deterministik untuk teks batasan. */
function formatPlain(n: number): string {
  return String(Math.round(n * 100) / 100);
}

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

  // Cross-check sumber kedua (Stooq/Twelve Data): hanya menandai konflik,
  // angka utama tetap deterministik dari Yahoo.
  if (typeof data.price === 'number' && data.price > 0) {
    const secondary = await fetchSecondaryQuote(env, normalized).catch<SecondaryQuote>(() => ({
      source: 'twelvedata',
      error: 'unavailable',
    }));
    const label = 'Twelve Data';
    if (typeof secondary.price === 'number') {
      const fetchedAt = nowIso();
      factSheet.sources.push({
        id: factSheet.sources.length + 1,
        name: `${label} (pembanding, tidak resmi)`,
        asOf: fetchedAt,
        fetchedAt,
        freshness: 'delayed',
        quality: ['unofficial'],
      });
      const diffPct = (Math.abs(data.price - secondary.price) / data.price) * 100;
      if (diffPct > 2) {
        factSheet.limitations.push({
          code: 'DATA_CONFLICT',
          text: `Harga beda antar sumber: Yahoo ${formatPlain(data.price)} vs ${label} ${formatPlain(secondary.price)} (${formatPlain(diffPct)}%); verifikasi ke bursa.`,
        });
      }
    } else {
      // Tanpa API key sumber kedua, fitur memang nonaktif: jangan beri noise.
      if (secondary.error !== 'not_configured') {
        factSheet.failedProviders.push(`${secondary.source}:quote`);
        factSheet.limitations.push({
          code: 'SECONDARY_UNAVAILABLE',
          text: `Sumber pembanding (Twelve Data) tidak tersedia untuk ${normalized}; harga hanya dari Yahoo.`,
        });
      }
    }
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
