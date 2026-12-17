import type { FactSheet, DataEnvelope, SourceRef } from '../types';
import { nowIso } from '../lib/time';
import { fetchProvider } from '../providers/http';
import { fetchYahooChart } from './yahoo-chart';
import type { Env } from '../types';

/**
 * Skill: fx-research
 * Kurs referensi harian (Frankfurter/ECB) untuk pasangan FX.
 * Jika Frankfurter tidak mendukung pasangan, fallback ke chart Yahoo (SYMBOL=X).
 */
export async function runFxResearch(
  env: Env,
  pair: string,
): Promise<DataEnvelope<FactSheet>> {
  let normalized = pair.toUpperCase().trim().replace(/[^A-Z]/g, '');
  if (/^[A-Z]{3}$/.test(normalized)) normalized = normalized === 'IDR' ? 'USDIDR' : `${normalized}IDR`;
  if (!/^[A-Z]{6}$/.test(normalized)) {
    throw new Error('PAIR_NOT_FOUND: pasangan FX tidak valid. Contoh: USDIDR, EURIDR');
  }

  const base = normalized.slice(0, 3);
  const quote = normalized.slice(3, 6);

  const factSheet: FactSheet = {
    request: {
      id: crypto.randomUUID(),
      command: 'research',
      locale: 'id',
      generatedAt: nowIso(),
    },
    asset: { symbol: normalized, name: `${base}/${quote}`, assetClass: 'fx', currency: quote },
    computed: {},
    sources: [] as SourceRef[],
    limitations: [],
    failedProviders: [],
  };

  const result = await fetchProvider<any>(
    'frankfurter',
    'quote',
    { symbol: normalized, assetClass: 'fx', param: normalized, cacheTtlSeconds: 3600 },
    { env },
  );
  const envelope = result.envelope;
  const raw = envelope.data as any;
  const row = Array.isArray(raw) ? raw[0] : raw;
  let rate = typeof row?.rate === 'number' ? row.rate : undefined;

  if (rate !== undefined && Number.isFinite(rate) && !envelope.note) {
    factSheet.computed.rate = rate;
    factSheet.computed.price = rate;
    const date = typeof row?.date === 'string' ? row.date : nowIso().slice(0, 10);
    const asOf = `${date}T00:00:00.000Z`;
    const fetchedAt = nowIso();
    const source: SourceRef = {
      id: 1,
      name: 'Frankfurter (ECB reference rates)',
      asOf,
      fetchedAt,
      freshness: 'eod',
      quality: [],
    };
    factSheet.sources.push(source);
    factSheet.limitations.push({
      code: 'FX_EOD',
      text: 'Kurs referensi harian (EOD) Frankfurter/ECB; bukan kurs transaksi bank.',
    });
    if (envelope.warning === 'STALE_CACHE') {
      factSheet.limitations.push({
        code: 'STALE_CACHE',
        text: `Provider gagal; memakai data cache terakhir (diambil ${envelope.fetchedAt}).`,
      });
      factSheet.failedProviders.push('frankfurter:quote');
    }
    return {
      data: factSheet,
      source: 'fx-research',
      asOf,
      fetchedAt,
      freshness: envelope.warning === 'STALE_CACHE' ? 'stale' : 'eod',
      quality: [],
    };
  }

  // Fallback: Yahoo chart untuk pasangan (mis. AEDIDR -> AEDIDR=X)
  const fallback = await fetchYahooChart(env, `${normalized}=X`, { range: '1mo', cacheTtlSeconds: 3600 });
  if (!fallback.data || typeof fallback.data.price !== 'number') {
    factSheet.failedProviders.push('frankfurter:quote', 'yahoo:chart');
    factSheet.limitations.push({
      code: 'FX_PROVIDER_ERROR',
      text: `Kurs ${base}/${quote} tidak tersedia (Frankfurter ${envelope.note ?? 'no data'}; Yahoo ${fallback.error ?? 'no data'}).`,
    });
    return {
      data: factSheet,
      source: 'fx-research',
      asOf: nowIso(),
      fetchedAt: nowIso(),
      freshness: 'stale',
      quality: ['unofficial'],
    };
  }

  if (typeof fallback.data.name === 'string') factSheet.asset.name = fallback.data.name;
  if (fallback.data.currency) factSheet.asset.currency = fallback.data.currency;
  factSheet.computed.rate = fallback.data.price;
  factSheet.computed.price = fallback.data.price;
  if (typeof fallback.data.changePct === 'number') factSheet.computed.changePct = fallback.data.changePct;
  if (typeof fallback.data.previousClose === 'number') factSheet.computed.previousClose = fallback.data.previousClose;

  const date = (fallback.data.asOf ?? '').slice(0, 10) || nowIso().slice(0, 10);
  const asOf = `${date}T00:00:00.000Z`;
  const source: SourceRef = {
    id: 1,
    name: 'Yahoo Finance (chart, tidak resmi)',
    asOf,
    fetchedAt: fallback.data.fetchedAt,
    freshness: 'delayed',
    quality: ['unofficial'],
  };
  factSheet.sources.push(source);
  factSheet.limitations.push({
    code: 'FX_FALLBACK',
    text: `Kurs dari chart Yahoo (Yahoo Finance, tidak resmi) untuk pasangan ${base}/${quote} yang tidak didukung Frankfurter.`,
  });
  if (fallback.warning === 'STALE_CACHE') {
    factSheet.limitations.push({
      code: 'STALE_CACHE',
      text: `Provider gagal; memakai data cache terakhir (diambil ${fallback.data.fetchedAt}).`,
    });
    factSheet.failedProviders.push('yahoo:chart');
  }

  return {
    data: factSheet,
    source: 'fx-research',
    asOf,
    fetchedAt: fallback.data.fetchedAt,
    freshness: fallback.warning === 'STALE_CACHE' ? 'stale' : 'delayed',
    quality: ['unofficial'],
  };
}
