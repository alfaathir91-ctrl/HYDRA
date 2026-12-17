import type { FactSheet, DataEnvelope, SourceRef } from '../types';
import { nowIso } from '../lib/time';
import { fetchProvider } from '../providers/http';
import { fetchYahooChart } from './yahoo-chart';
import type { Env } from '../types';

interface PaprikaCurrency {
  id: string;
  symbol?: string;
  name?: string;
  rank?: number;
  is_active?: boolean;
}

interface PaprikaTicker {
  id?: string;
  symbol?: string;
  name?: string;
  last_updated?: string;
  quotes?: { USD?: { price?: number; percent_change_24h?: number; market_cap?: number; volume_24h?: number } };
}

/**
 * Skill: crypto-research
 * Riset kripto global via CoinPaprika (search + ticker, kuantitas USD).
 * Jika CoinPaprika gagal, fallback ke chart Yahoo (mis. kaspa -> KAS-USD).
 * Tidak ada wallet, private key, atau eksekusi transaksi.
 */
export async function runCryptoResearch(
  env: Env,
  symbol: string,
  yahooSymbol?: string,
): Promise<DataEnvelope<FactSheet>> {
  const query = symbol.trim();
  if (!query) throw new Error('PARAM_REQUIRED: symbol kripto (mis. BTC, kaspa)');

  const factSheet: FactSheet = {
    request: {
      id: crypto.randomUUID(),
      command: 'research',
      locale: 'id',
      generatedAt: nowIso(),
    },
    asset: { symbol: query.toUpperCase(), assetClass: 'crypto', currency: 'USD' },
    computed: {},
    sources: [] as SourceRef[],
    limitations: [],
    failedProviders: [],
  };

  // 1) Resolve identitas kripto via CoinPaprika search
  let resolved: PaprikaCurrency | undefined;
  const searchRes = await fetchProvider<any>(
    'coinpaprika',
    'search',
    { symbol: query, assetClass: 'crypto', param: query, cacheTtlSeconds: 3600 },
    { env },
  );
  if (!searchRes.envelope.note) {
    const j = searchRes.envelope.data as any;
    const currencies: PaprikaCurrency[] = Array.isArray(j?.currencies) ? j.currencies : [];
    if (currencies.length > 0) {
      const ranked = currencies
        .filter((c) => c.is_active !== false)
        .map((c, i) => ({ c, i }))
        .sort((a, b) => (a.c.rank ?? Number.MAX_SAFE_INTEGER) - (b.c.rank ?? Number.MAX_SAFE_INTEGER) || a.i - b.i);
      resolved = ranked[0]?.c ?? currencies[0];
    }
  }

  if (!resolved) {
    // 2) Fallback: chart Yahoo (resolver bisa memberi yahooSymbol; mis. KAS-USD)
    const yahooSym = yahooSymbol ?? `${query.toUpperCase()}-USD`;
    const chart = await fetchYahooChart(env, yahooSym, { range: '6mo', cacheTtlSeconds: 120 });
    if (!chart.data || typeof chart.data.price !== 'number') {
      throw new Error(`SYMBOL_NOT_FOUND: aset kripto "${query}" tidak ditemukan di CoinPaprika/Yahoo.`);
    }
    if (typeof chart.data.name === 'string') factSheet.asset.name = chart.data.name;
    if (typeof chart.data.price === 'number') factSheet.computed.price = chart.data.price;
    if (typeof chart.data.changePct === 'number') factSheet.computed.changePct = chart.data.changePct;
    if (typeof chart.data.volume === 'number') factSheet.computed.volume24h = chart.data.volume;
    factSheet.sources.push({
      id: 1,
      name: 'Yahoo Finance (chart, tidak resmi)',
      asOf: chart.data.asOf ?? nowIso(),
      fetchedAt: chart.data.fetchedAt,
      freshness: 'delayed',
      quality: ['unofficial'],
    });
    factSheet.limitations.push({
      code: 'CRYPTO_YAHOO_FALLBACK',
      text: 'Data kripto dari chart Yahoo (Yahoo Finance, tidak resmi); kapitalisasi pasar tidak tersedia pada fallback ini.',
    });
    if (chart.warning === 'STALE_CACHE') {
      factSheet.limitations.push({
        code: 'STALE_CACHE',
        text: `Provider gagal; memakai data cache terakhir (diambil ${chart.data.fetchedAt}).`,
      });
      factSheet.failedProviders.push('yahoo:chart');
    }
    return {
      data: factSheet,
      source: 'crypto-research',
      asOf: chart.data.asOf ?? nowIso(),
      fetchedAt: chart.data.fetchedAt,
      freshness: 'delayed',
      quality: ['unofficial'],
    };
  }

  // 3) Ambil ticker (price, 24h change, market cap, volume)
  const id = resolved.id;
  const tickRes = await fetchProvider<any>(
    'coinpaprika',
    'quote',
    { symbol: id, assetClass: 'crypto', param: id, cacheTtlSeconds: 120 },
    { env },
  );
  if (tickRes.envelope.note) {
    throw new Error(`SYMBOL_NOT_FOUND: data kripto "${query}" tidak tersedia (CoinPaprika ${tickRes.envelope.note}).`);
  }
  const t = tickRes.envelope.data as PaprikaTicker;
  const q = t?.quotes?.USD ?? {};
  if (typeof q.price !== 'number') {
    throw new Error(`SYMBOL_NOT_FOUND: data kripto "${query}" tidak tersedia (respon harga missing).`);
  }

  const symbolLabel = typeof t.symbol === 'string' ? t.symbol : resolved.symbol ?? query.toUpperCase();
  if (typeof t.name === 'string') factSheet.asset.name = t.name;
  factSheet.asset.symbol = symbolLabel;
  factSheet.computed.price = q.price;
  if (typeof q.percent_change_24h === 'number') factSheet.computed.changePct = q.percent_change_24h;
  if (typeof q.market_cap === 'number') factSheet.computed.marketCap = q.market_cap;
  if (typeof q.volume_24h === 'number') factSheet.computed.volume24h = q.volume_24h;

  const asOf = typeof t.last_updated === 'string' ? t.last_updated : nowIso();
  const fetchedAt = nowIso();
  factSheet.sources.push({
    id: 1,
    name: 'CoinPaprika (public API, tidak resmi)',
    asOf,
    fetchedAt,
    freshness: 'live',
    quality: ['unofficial'],
  });
  factSheet.limitations.push({
    code: 'CRYPTO_USD',
    text: 'Harga spot dalam USD dari CoinPaprika; kripto berisiko tinggi dan bukan nasihat keuangan.',
  });
  if (tickRes.envelope.warning === 'STALE_CACHE') {
    factSheet.limitations.push({
      code: 'STALE_CACHE',
      text: `Provider gagal; memakai data cache terakhir (diambil ${tickRes.envelope.fetchedAt}).`,
    });
    factSheet.failedProviders.push('coinpaprika:quote');
  }

  return {
    data: factSheet,
    source: 'crypto-research',
    asOf,
    fetchedAt,
    freshness: tickRes.envelope.warning === 'STALE_CACHE' ? 'stale' : 'live',
    quality: ['unofficial'],
  };
}
