import { nowIso } from '../../lib/time';

export interface ModelHealthRow {
  provider: string;
  model: string;
  status: 'ok' | 'failed';
  latency_ms: number | null;
  error: string | null;
  checked_at: string;
}

export async function getModelHealth(
  db: D1Database,
  provider: string,
  model: string,
): Promise<ModelHealthRow | null> {
  try {
    return await db
      .prepare('SELECT provider, model, status, latency_ms, error, checked_at FROM model_health WHERE provider = ?1 AND model = ?2')
      .bind(provider, model)
      .first<ModelHealthRow>();
  } catch {
    return null;
  }
}

export async function listModelHealth(db: D1Database): Promise<ModelHealthRow[]> {
  try {
    const res = await db
      .prepare('SELECT provider, model, status, latency_ms, error, checked_at FROM model_health ORDER BY provider, model')
      .all<ModelHealthRow>();
    return res.results ?? [];
  } catch {
    return [];
  }
}

/** Simpan status kesehatan model; kembalikan status sebelumnya (jika ada). */
export async function recordModelHealth(
  db: D1Database,
  row: Omit<ModelHealthRow, 'checked_at'>,
): Promise<ModelHealthRow | null> {
  const previous = await getModelHealth(db, row.provider, row.model);
  const checkedAt = nowIso();
  try {
    await db
      .prepare(
        `INSERT INTO model_health (provider, model, status, latency_ms, error, checked_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(provider, model) DO UPDATE SET
           status = excluded.status,
           latency_ms = excluded.latency_ms,
           error = excluded.error,
           checked_at = excluded.checked_at`,
      )
      .bind(row.provider, row.model, row.status, row.latency_ms, row.error, checkedAt)
      .run();
  } catch {
    // ignore
  }
  return previous;
}
