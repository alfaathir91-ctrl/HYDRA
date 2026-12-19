import type { Env } from '../types';
import { fetchProvider } from '../providers/http';

export type SecondarySource = 'twelvedata';

export interface SecondaryQuote {
  source: SecondarySource;
  price?: number;
  error?: string;
}

/** Parser respons Twelve Data `/price`: `{"price":"271.20"}` atau `{code,message,status:"error"}`. */
export function parseTwelveDataPrice(json: unknown): { price?: number; error?: string } {
  const body = json as { price?: unknown; message?: unknown; code?: unknown } | null;
  if (body && typeof body === 'object') {
    if (typeof body.message === 'string' && body.price === undefined) {
      return { error: String(body.code ?? 'api_error') };
    }
    const n = typeof body.price === 'string' ? Number(body.price) : body.price;
    if (typeof n === 'number' && Number.isFinite(n) && n > 0) return { price: n };
  }
  return { error: 'no_data' };
}

export interface FetchSecondaryOptions {
  /** TTL cache D1 (detik). Default 300. */
  cacheTtlSeconds?: number;
  timeoutMs?: number;
  maxAttempts?: number;
}

/**
 * Ambil harga dari sumber kedua untuk cross-check (best-effort, tidak pernah throw).
 * Membutuhkan `TWELVE_DATA_API_KEY`; tanpa key fitur nonaktif (`not_configured`)
 * tanpa panggilan jaringan. Gagal → `{ error }` dan pemanggil tetap memakai data primer.
 */
export async function fetchSecondaryQuote(
  env: Env,
  symbol: string,
  opts: FetchSecondaryOptions = {},
): Promise<SecondaryQuote> {
  const source: SecondarySource = 'twelvedata';
  if (!env.TWELVE_DATA_API_KEY) return { source, error: 'not_configured' };
  // exchange ikut masuk cache key agar respons IDX dan non-IDX tidak tertukar.
  const isIdx = symbol.trim().toUpperCase().endsWith('.JK');
  const res = await fetchProvider<unknown>(
    source,
    'quote',
    {
      symbol,
      assetClass: 'stock',
      param: isIdx ? 'IDX' : '',
      cacheTtlSeconds: opts.cacheTtlSeconds ?? 300,
      // Best-effort: jangan menambah latensi besar ke jalur utama.
      timeoutMs: opts.timeoutMs ?? 2500,
      maxAttempts: opts.maxAttempts ?? 1,
    },
    { env },
  );
  const envelope = res.envelope;
  if (envelope.note || envelope.data === undefined || envelope.data === null) {
    return { source, error: envelope.note ?? 'no_data' };
  }
  return { source, ...parseTwelveDataPrice(envelope.data) };
}
