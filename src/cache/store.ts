import { nowIso } from '../lib/time';

export interface CacheRecord<T = unknown> {
  value: T;
  fetchedAt: string;
  expiresAt: string;
  fresh: boolean;
}

function parseRecord<T>(row: { payload: string; fetched_at: string; expires_at: string }): CacheRecord<T> | null {
  try {
    return {
      value: JSON.parse(row.payload) as T,
      fetchedAt: row.fetched_at,
      expiresAt: row.expires_at,
      fresh: Date.parse(row.expires_at) > Date.now(),
    };
  } catch {
    return null;
  }
}

/**
 * Baca cache D1. Mengembalikan record walau sudah kedaluwarsa (`fresh=false`)
 * supaya pemanggil bisa memakai stale-if-error.
 */
export async function getCache<T>(db: D1Database | undefined, key: string): Promise<CacheRecord<T> | null> {
  if (!db) return null;
  try {
    const row = await db
      .prepare('SELECT payload, fetched_at, expires_at FROM market_cache WHERE key = ?1')
      .bind(key)
      .first<{ payload: string; fetched_at: string; expires_at: string }>();
    if (!row) return null;
    return parseRecord<T>(row);
  } catch {
    return null;
  }
}

export async function setCache(
  db: D1Database | undefined,
  key: string,
  value: unknown,
  ttlSeconds: number,
): Promise<void> {
  if (!db) return;
  try {
    const now = nowIso();
    const expiresAt = new Date(Date.now() + Math.max(1, ttlSeconds) * 1000).toISOString();
    await db
      .prepare(
        `INSERT INTO market_cache (key, payload, fetched_at, expires_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(key) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at, expires_at = excluded.expires_at`,
      )
      .bind(key, JSON.stringify(value), now, expiresAt)
      .run();
  } catch {
    // Cache tidak boleh menggagalkan permintaan pengguna.
  }
}

export async function deleteCache(db: D1Database | undefined, key: string): Promise<void> {
  if (!db) return;
  try {
    await db.prepare('DELETE FROM market_cache WHERE key = ?1').bind(key).run();
  } catch {
    // ignore
  }
}

export interface CacheStats {
  total: number;
  fresh: number;
  lastFetchedAt: string | null;
}

/** Ringkasan isi cache D1 untuk /status. */
export async function getCacheStats(db: D1Database | undefined): Promise<CacheStats> {
  if (!db) return { total: 0, fresh: 0, lastFetchedAt: null };
  try {
    const row = await db
      .prepare(
        `SELECT COUNT(*) AS total,
                COALESCE(SUM(CASE WHEN expires_at > ?1 THEN 1 ELSE 0 END), 0) AS fresh,
                MAX(fetched_at) AS last_fetched_at
         FROM market_cache`,
      )
      .bind(nowIso())
      .first<{ total: number; fresh: number; last_fetched_at: string | null }>();
    return {
      total: row?.total ?? 0,
      fresh: row?.fresh ?? 0,
      lastFetchedAt: row?.last_fetched_at ?? null,
    };
  } catch {
    return { total: 0, fresh: 0, lastFetchedAt: null };
  }
}
