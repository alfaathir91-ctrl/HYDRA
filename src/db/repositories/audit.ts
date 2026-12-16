import { nowIso } from '../../lib/time';

export interface AuditEntry {
  actorId?: string;
  action: string;
  target?: string;
  detail?: Record<string, unknown>;
}

const MAX_DETAIL = 1000;

export async function audit(db: D1Database, entry: AuditEntry): Promise<void> {
  const detail = entry.detail ? JSON.stringify(entry.detail).slice(0, MAX_DETAIL) : null;
  await db
    .prepare(
      `INSERT INTO audit_log (id, actor_id, action, target, detail, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
    )
    .bind(
      crypto.randomUUID(),
      entry.actorId ?? null,
      entry.action,
      entry.target ?? null,
      detail,
      nowIso(),
    )
    .run();
}
