import { nowIso } from '../../lib/time';
import type { SendResult } from '../../telegram/client';

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  retryAfterSeconds: number;
}

/** Fixed-window rate limit di D1. Fail-open jika D1 error (bot privat). */
export async function checkRateLimit(
  db: D1Database,
  userId: string,
  bucket: string,
  limit: number,
  windowSeconds = 60,
): Promise<RateLimitResult> {
  const windowMs = windowSeconds * 1000;
  const windowStartMs = Math.floor(Date.now() / windowMs) * windowMs;
  const windowStart = new Date(windowStartMs).toISOString();
  const retryAfterSeconds = Math.max(1, Math.ceil((windowStartMs + windowMs - Date.now()) / 1000));
  try {
    const row = await db
      .prepare(
        `INSERT INTO rate_limits (user_id, bucket, window_start, count)
         VALUES (?1, ?2, ?3, 1)
         ON CONFLICT(user_id, bucket, window_start) DO UPDATE SET count = count + 1
         RETURNING count`,
      )
      .bind(userId, bucket, windowStart)
      .first<{ count: number }>();
    const count = row?.count ?? 1;
    return { allowed: count <= limit, count, retryAfterSeconds };
  } catch {
    return { allowed: true, count: 1, retryAfterSeconds };
  }
}

function utcDay(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Tambah counter harian (usage_daily) dan kembalikan nilai terbaru. */
export async function incrementUsage(db: D1Database, userId: string, kind: string): Promise<number> {
  try {
    const row = await db
      .prepare(
        `INSERT INTO usage_daily (day, user_id, kind, count)
         VALUES (?1, ?2, ?3, 1)
         ON CONFLICT(day, user_id, kind) DO UPDATE SET count = count + 1
         RETURNING count`,
      )
      .bind(utcDay(), userId, kind)
      .first<{ count: number }>();
    return row?.count ?? 1;
  } catch {
    return 0;
  }
}

export async function getUsageToday(db: D1Database, userId: string, kind: string): Promise<number> {
  try {
    const row = await db
      .prepare('SELECT count FROM usage_daily WHERE day = ?1 AND user_id = ?2 AND kind = ?3')
      .bind(utcDay(), userId, kind)
      .first<{ count: number }>();
    return row?.count ?? 0;
  } catch {
    return 0;
  }
}

/**
 * Cek lalu pakai satu jatah kuota harian per pengguna.
 * Urutan wajib: baca pemakaian dulu, baru tambah — supaya kuota tidak
 * terpakai saat sudah habis. Fail-open jika D1 error (bot privat).
 */
export async function tryConsumeUserDailyQuota(
  db: D1Database | undefined,
  userId: string,
  kind: string,
  cap: number,
): Promise<{ allowed: boolean; count: number }> {
  if (!db) return { allowed: true, count: 0 };
  try {
    const current = await getUsageToday(db, userId, kind);
    if (current >= cap) return { allowed: false, count: current };
    const next = await incrementUsage(db, userId, kind);
    return { allowed: true, count: next > 0 ? next : current + 1 };
  } catch {
    return { allowed: true, count: 0 };
  }
}

/**
 * Cek dan pakai satu jatah panggilan LLM global hari ini.
 * Fail-open jika D1 error supaya bot privat tidak mati total; kuota per pengguna
 * dan rate limit tetap membatasi pemakaian.
 */
export async function tryConsumeGlobalLlmCall(
  db: D1Database | undefined,
  cap: number,
): Promise<{ allowed: boolean; count: number }> {
  if (!db) return { allowed: true, count: 0 };
  try {
    const row = await db
      .prepare(
        "SELECT count FROM usage_daily WHERE day = ?1 AND user_id = 'global' AND kind = 'llm_call'",
      )
      .bind(utcDay())
      .first<{ count: number }>();
    const current = row?.count ?? 0;
    if (current >= cap) return { allowed: false, count: current };
    const next = await incrementUsage(db, 'global', 'llm_call');
    return { allowed: true, count: next > 0 ? next : current + 1 };
  } catch {
    return { allowed: true, count: 0 };
  }
}

/** Ringkasan pemakaian LLM hari ini (UTC) untuk /status. */
export async function getUsageSummary(
  db: D1Database,
  userId?: string,
): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  try {
    const rows = userId
      ? (
          await db
            .prepare(
              'SELECT kind, SUM(count) AS total FROM usage_daily WHERE day = ?1 AND user_id = ?2 GROUP BY kind',
            )
            .bind(utcDay(), userId)
            .all<{ kind: string; total: number }>()
        ).results ?? []
      : (
          await db
            .prepare(
              'SELECT kind, SUM(count) AS total FROM usage_daily WHERE day = ?1 GROUP BY kind',
            )
            .bind(utcDay())
            .all<{ kind: string; total: number }>()
        ).results ?? [];
    for (const row of rows) out[row.kind] = row.total ?? 0;
  } catch {
    // ignore
  }
  return out;
}

/** Jumlah pesan outbox yang masih menunggu kirim ulang. */
export async function countOutboxPending(db: D1Database): Promise<number> {
  try {
    const row = await db
      .prepare("SELECT COUNT(*) AS pending FROM outbox WHERE status = 'pending'")
      .first<{ pending: number }>();
    return row?.pending ?? 0;
  } catch {
    return 0;
  }
}

/** Masukkan pesan yang gagal dikirim ke outbox untuk dicoba ulang oleh Cron. */
export async function enqueueOutbox(db: D1Database, chatId: number, payload: string): Promise<void> {
  try {
    const now = nowIso();
    await db
      .prepare(
        `INSERT INTO outbox (id, chat_id, payload, attempts, next_try_at, status, created_at)
         VALUES (?1, ?2, ?3, 0, ?4, 'pending', ?4)`,
      )
      .bind(crypto.randomUUID(), chatId, payload, now)
      .run();
  } catch {
    // Outbox tidak boleh menggagalkan handler utama.
  }
}

interface OutboxRow {
  id: string;
  chat_id: number;
  payload: string;
  attempts: number;
}

/** Coba kirim ulang pesan di outbox. Dipanggil Cron. */
export async function drainOutbox(
  db: D1Database,
  send: (chatId: number, payload: string) => Promise<SendResult>,
  limit = 10,
): Promise<{ sent: number; retried: number; failed: number }> {
  const stats = { sent: 0, retried: 0, failed: 0 };
  try {
    const now = nowIso();
    const rows =
      (
        await db
          .prepare(
            `SELECT id, chat_id, payload, attempts FROM outbox
             WHERE status = 'pending' AND next_try_at <= ?1
             ORDER BY next_try_at ASC LIMIT ?2`,
          )
          .bind(now, limit)
          .all<OutboxRow>()
      ).results ?? [];

    for (const row of rows) {
      let result: SendResult;
      try {
        result = await send(row.chat_id, row.payload);
      } catch (err) {
        result = { ok: false, error: err instanceof Error ? err.message : 'send_error' };
      }
      if (result.ok) {
        stats.sent += 1;
        await db.prepare("UPDATE outbox SET status = 'sent', attempts = attempts + 1, last_error = NULL WHERE id = ?1").bind(row.id).run();
      } else {
        const attempts = row.attempts + 1;
        if (attempts >= 5) {
          stats.failed += 1;
          await db
            .prepare("UPDATE outbox SET status = 'failed', attempts = ?1, last_error = ?2 WHERE id = ?3")
            .bind(attempts, result.error ?? 'send_failed', row.id)
            .run();
        } else {
          stats.retried += 1;
          const delayMs = Math.min(30 * 60_000, 60_000 * 2 ** (attempts - 1));
          const nextTry = new Date(Date.now() + delayMs).toISOString();
          await db
            .prepare("UPDATE outbox SET attempts = ?1, next_try_at = ?2, last_error = ?3 WHERE id = ?4")
            .bind(attempts, nextTry, result.error ?? 'send_failed', row.id)
            .run();
        }
      }
    }
  } catch {
    // Cron akan mencoba lagi di siklus berikutnya.
  }
  return stats;
}

/** Bersihkan cache/rate-limit/usage lama. Dipanggil Cron harian (idempotent). */
export async function pruneOperationalData(db: D1Database): Promise<void> {
  try {
    const now = Date.now();
    const cacheCutoff = new Date(now - 7 * 86400_000).toISOString();
    const rateCutoff = new Date(now - 2 * 86400_000).toISOString();
    const usageCutoff = new Date(now - 30 * 86400_000).toISOString().slice(0, 10);
    const outboxCutoff = new Date(now - 7 * 86400_000).toISOString();
    await db.batch([
      db.prepare('DELETE FROM market_cache WHERE expires_at < ?1').bind(cacheCutoff),
      db.prepare('DELETE FROM rate_limits WHERE window_start < ?1').bind(rateCutoff),
      db.prepare('DELETE FROM usage_daily WHERE day < ?1').bind(usageCutoff),
      db.prepare("DELETE FROM outbox WHERE status IN ('sent','failed') AND created_at < ?1").bind(outboxCutoff),
    ]);
  } catch {
    // ignore
  }
}
