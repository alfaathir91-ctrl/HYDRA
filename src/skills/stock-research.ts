import type { FactSheet, DataEnvelope, SourceRef } from '../types';
import { nowIso } from '../lib/time';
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

  const { data, error } = await fetchYahooChart(env, normalized, { range: '6mo' });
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

  const closes = data.bars.map((b) => b.c);
  if (closes.length >= 20) {
    const sma20 = closes.slice(-20).reduce((a, b) => a + b, 0) / 20;
    factSheet.computed.sma20 = sma20;
  }
  if (closes.length >= 15) {
    // RSI sederhana (rata-rata perubahan 14 hari terakhir)
    const rsi14 = computeRsi(closes, 14);
    factSheet.computed.rsi14 = rsi14;
  }

  if (!factSheet.indicators) {
    factSheet.indicators = { bars: data.bars.length };
  }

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
      ? 'Harga harian dari Yahoo Finance untuk saham IDX (tidak resmi) — dapat tertunda; verifikasi ke IDX/emiten.'
      : 'Harga harian dari Yahoo Finance (tidak resmi) — dapat tertunda; verifikasi ke bursa/sumber resmi.',
  });

  return {
    data: factSheet,
    source: 'stock-research',
    asOf: source.asOf,
    fetchedAt: source.fetchedAt,
    freshness: source.freshness,
    quality: source.quality,
  };
}

/** RSI sederhana (rata-rata perubahan 14 hari terakhir). */
function computeRsi(prices: number[], period: number): number {
  if (prices.length < period + 1) return 50;
  const changes: number[] = [];
  for (let i = 1; i < prices.length; i += 1) changes.push(prices[i]! - prices[i - 1]!);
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
