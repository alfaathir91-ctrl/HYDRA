import type { Env } from '../types';
import { fetchProvider } from '../providers/http';

export type ResearchTarget =
  | {
      skill: 'stock-research' | 'fx-research' | 'crypto-research';
      symbol: string;
      assetClass: 'stock' | 'fx' | 'crypto';
      yahooSymbol?: string;
      name?: string;
    }
  | { error: string };

const FIAT_CODES = new Set([
  'USD', 'IDR', 'EUR', 'GBP', 'JPY', 'SGD', 'AUD', 'CAD', 'CHF', 'CNY', 'HKD',
  'MYR', 'THB', 'PHP', 'INR', 'KRW', 'NZD', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK',
  'HUF', 'RON', 'BRL', 'MXN', 'ZAR', 'TRY', 'ILS', 'ISK', 'AED', 'SAR', 'QAR',
  'KWD', 'BHD', 'OMR', 'PKR', 'BDT', 'LKR', 'VND', 'TWD', 'NGN', 'EGP', 'KES',
]);

/** Alias nama/indeks umum → Yahoo symbol. */
const SYMBOL_ALIASES: Record<string, string> = {
  'ihsg': '^JKSE',
  'idx': '^JKSE',
  'idx composite': '^JKSE',
  's&p 500': '^GSPC',
  's&p500': '^GSPC',
  'sp 500': '^GSPC',
  'sp500': '^GSPC',
  'nasdaq': '^IXIC',
  'dow jones': '^DJI',
  'dji': '^DJI',
  'nikkei': '^N225',
  'hang seng': '^HSI',
  'emas': 'GC=F',
  'gold': 'GC=F',
  'harga emas': 'GC=F',
  'minyak': 'CL=F',
  'minyak mentah': 'CL=F',
};

const ALLOWED_QUOTE_TYPES = new Set([
  'EQUITY', 'ETF', 'INDEX', 'FUTURE', 'MUTUALFUND', 'CRYPTOCURRENCY', 'CURRENCY',
]);

/** Pilih kandidat Yahoo yang masuk akal. */
export function pickYahooQuote(quotes: any[], raw: string) {
  if (!Array.isArray(quotes)) return undefined;
  // Untuk ticker 4 huruf (mis. BBCA, ASII), prioritaskan hasil .JK.
  if (/^[A-Z]{4}$/.test(raw)) {
    const exact = quotes.find(
      (q) => typeof q.symbol === 'string' && q.symbol === `${raw}.JK` && ALLOWED_QUOTE_TYPES.has(String(q.quoteType ?? '').toUpperCase()),
    );
    if (exact) return exact;
  }
  for (const q of quotes) {
    if (!q || !ALLOWED_QUOTE_TYPES.has(String(q.quoteType ?? '').toUpperCase())) continue;
    return q;
  }
  return undefined;
}

function pairFromYahooCurrency(cand: any, query?: string): string | undefined {
  const sym = typeof cand?.symbol === 'string' ? cand.symbol : '';
  let m = /^([A-Z]{3})([A-Z]{3})=X$/.exec(sym);
  if (m) return m[1]! + m[2]!;
  m = /^([A-Z]{3})=X$/.exec(sym);
  if (m) return `USD${m[1]}`;
  const label = String(cand?.shortName ?? cand?.longName ?? '');
  if (label.includes('/')) {
    const parts = label.split('/');
    if (parts.length >= 2 && /^[A-Z]{3}$/.test(parts[0] ?? '') && /^[A-Z]{3}$/.test(parts[1] ?? '')) {
      return parts[0]! + parts[1]!;
    }
  }
  if (query && /^[A-Z]{6}$/.test(query)) return query;
  return undefined;
}

/**
 * Resolve input pengguna (/research BBCA.JK, kaspa, USDIDR, bank mandiri, dsb)
 * menjadi target skill + symbol Yahoo. Tidak lagi membatasi kripto pada daftar.
 */
export async function resolveResearchTarget(
  env: Env,
  rawQuery: string,
): Promise<ResearchTarget> {
  const query = rawQuery.trim().replace(/\s+/g, ' ');
  if (!query) {
    return {
      error: 'Format: /research <aset>. Contoh: /research BBCA.JK, /research USDIDR, /research kaspa, /research AAPL',
    };
  }
  if (query.length > 500) {
    return { error: 'Query terlalu panjang (maks 500 karakter).' };
  }
  const upper = query.toUpperCase();
  const lower = query.toLowerCase();

  const alias = SYMBOL_ALIASES[lower];
  if (alias) {
    return { skill: 'stock-research', symbol: alias, assetClass: 'stock', yahooSymbol: alias };
  }

  // Simbol Yahoo eksplisit tanpa spasi: BBCA.JK, ^JKSE, GC=F, USDIDR=X, BTC-USD
  if (!/\s/.test(query) && /-USD$/.test(upper)) {
    const base = upper.slice(0, -4);
    return { skill: 'crypto-research', symbol: base, assetClass: 'crypto', yahooSymbol: upper };
  }
  if (!/\s/.test(query) && /[=.\^]/.test(upper)) {
    if (/=X$/.test(upper)) {
      const pair = upper.slice(0, -2);
      if (/^[A-Z]{6}$/.test(pair)) {
        return { skill: 'fx-research', symbol: pair, assetClass: 'fx', yahooSymbol: upper };
      }
    }
    return { skill: 'stock-research', symbol: upper, assetClass: 'stock', yahooSymbol: upper };
  }

  // Pasangan FX penuh (mis. USDIDR, EURUSD)
  if (/^[A-Z]{6}$/.test(upper)) {
    const base = upper.slice(0, 3);
    const quote = upper.slice(3, 6);
    if (FIAT_CODES.has(base) && FIAT_CODES.has(quote)) {
      return { skill: 'fx-research', symbol: upper, assetClass: 'fx', yahooSymbol: `${upper}=X` };
    }
  }

  // Satu kode mata uang saja (mis. USD, IDR) → vs IDR
  if (/^[A-Z]{3}$/.test(upper) && FIAT_CODES.has(upper)) {
    const pair = upper === 'IDR' ? 'USDIDR' : `${upper}IDR`;
    return { skill: 'fx-research', symbol: pair, assetClass: 'fx', yahooSymbol: `${pair}=X` };
  }

  // Resolver dinamis via Yahoo search
  const searchRes = await fetchProvider<any>(
    'yahoo',
    'search',
    { symbol: upper, assetClass: 'stock', param: query, cacheTtlSeconds: 3600, timeoutMs: 4000 },
    { env },
  );
  if (searchRes.envelope.note) {
    return { error: `Resolusi "${query}" gagal (${searchRes.envelope.note}).` };
  }
  const quotes = ((searchRes.envelope.data as any)?.quotes) ?? [];
  const cand = pickYahooQuote(quotes, upper);
  if (!cand) {
    // Tanpa hasil: kalau satu token, coba route ke kripto (CoinPaprika bisa lanjut)
    if (!/\s/.test(query)) {
      let sym = upper;
      if (/USD$/.test(upper) && upper.length > 3) sym = upper.slice(0, -3);
      return { skill: 'crypto-research', symbol: sym, assetClass: 'crypto', yahooSymbol: `${sym}-USD` };
    }
    return { error: `Aset "${query}" tidak ditemukan.` };
  }

  const qt = String(cand.quoteType ?? '').toUpperCase();
  if (qt === 'CRYPTOCURRENCY') {
    return {
      skill: 'crypto-research',
      symbol: String(cand.symbol ?? '').replace(/-USD$/, ''),
      assetClass: 'crypto',
      yahooSymbol: typeof cand.symbol === 'string' ? cand.symbol : undefined,
      name: String(cand.shortName ?? cand.longName ?? '') || undefined,
    };
  }
  if (qt === 'CURRENCY') {
    const pair = pairFromYahooCurrency(cand, upper);
    if (pair) {
      return { skill: 'fx-research', symbol: pair, assetClass: 'fx', yahooSymbol: typeof cand.symbol === 'string' ? cand.symbol : undefined };
    }
    return { skill: 'stock-research', symbol: String(cand.symbol ?? ''), assetClass: 'stock', yahooSymbol: typeof cand.symbol === 'string' ? cand.symbol : undefined };
  }
  return {
    skill: 'stock-research',
    symbol: String(cand.symbol ?? ''),
    assetClass: 'stock',
    yahooSymbol: typeof cand.symbol === 'string' ? cand.symbol : undefined,
    name: String(cand.shortName ?? cand.longName ?? '') || undefined,
  };
}
