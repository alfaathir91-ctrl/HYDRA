import type { Role, UserStatus } from '../../types';
import { nowIso } from '../../lib/time';
import { DEFAULT_TRUSTED_PERMISSIONS, type Permission } from '../../auth/permissions';

export interface DbUser {
  id: string;
  telegram_id: number;
  username: string | null;
  display_name: string | null;
  role: Role;
  status: UserStatus;
  locale: string;
  created_at: string;
  updated_at: string;
  last_seen_at: string | null;
}

const USER_COLUMNS =
  'id, telegram_id, username, display_name, role, status, locale, created_at, updated_at, last_seen_at';

export async function getUserByTelegramId(
  db: D1Database,
  telegramId: number,
): Promise<DbUser | null> {
  return db
    .prepare(`SELECT ${USER_COLUMNS} FROM users WHERE telegram_id = ?1`)
    .bind(telegramId)
    .first<DbUser>();
}

export async function upsertOwner(
  db: D1Database,
  telegramId: number,
  username?: string,
  displayName?: string,
): Promise<DbUser> {
  const now = nowIso();
  const user = await db
    .prepare(
      `INSERT INTO users (id, telegram_id, username, display_name, role, status, locale, created_at, updated_at, last_seen_at)
       VALUES (?1, ?2, ?3, ?4, 'owner', 'active', 'id', ?5, ?5, ?5)
       ON CONFLICT(telegram_id) DO UPDATE SET
         role = 'owner', status = 'active',
         username = excluded.username, display_name = excluded.display_name,
         updated_at = excluded.updated_at, last_seen_at = excluded.last_seen_at
       RETURNING ${USER_COLUMNS}`,
    )
    .bind(crypto.randomUUID(), telegramId, username ?? null, displayName ?? null, now)
    .first<DbUser>();

  if (!user) throw new Error('owner upsert failed');
  return user;
}

export async function touchLastSeen(db: D1Database, userId: string): Promise<void> {
  const now = nowIso();
  await db
    .prepare('UPDATE users SET last_seen_at = ?1, updated_at = ?1 WHERE id = ?2')
    .bind(now, userId)
    .run();
}

export async function listPermissions(db: D1Database, userId: string): Promise<Permission[]> {
  const rows = await db
    .prepare('SELECT permission FROM user_permissions WHERE user_id = ?1')
    .bind(userId)
    .all<{ permission: Permission }>();
  return rows.results.map((row) => row.permission);
}

export async function listUsers(db: D1Database, limit = 30): Promise<DbUser[]> {
  const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 100);
  const rows = await db
    .prepare(
      `SELECT ${USER_COLUMNS} FROM users
       ORDER BY CASE WHEN role = 'owner' THEN 0 ELSE 1 END, created_at ASC
       LIMIT ?1`,
    )
    .bind(safeLimit)
    .all<DbUser>();
  return rows.results ?? [];
}

export async function grantPermissions(
  db: D1Database,
  userId: string,
  permissions: readonly Permission[],
  grantedBy?: string,
): Promise<void> {
  if (permissions.length === 0) return;
  const now = nowIso();
  const statements = permissions.map((permission) =>
    db
      .prepare(
        `INSERT OR IGNORE INTO user_permissions (user_id, permission, granted_by, granted_at)
         VALUES (?1, ?2, ?3, ?4)`,
      )
      .bind(userId, permission, grantedBy ?? null, now),
  );
  await db.batch(statements);
}

export async function createTrustedUser(
  db: D1Database,
  telegramId: number,
  username?: string,
  displayName?: string,
  permissions?: readonly Permission[],
): Promise<DbUser> {
  const now = nowIso();
  const user = await db
    .prepare(
      `INSERT INTO users (id, telegram_id, username, display_name, role, status, locale, created_at, updated_at, last_seen_at)
       VALUES (?1, ?2, ?3, ?4, 'trusted', 'active', 'id', ?5, ?5, NULL)
       RETURNING ${USER_COLUMNS}`,
    )
    .bind(crypto.randomUUID(), telegramId, username ?? null, displayName ?? null, now)
    .first<DbUser>();
  if (!user) throw new Error('user_create_failed');
  await grantPermissions(db, user.id, permissions ?? DEFAULT_TRUSTED_PERMISSIONS);
  return user;
}

export async function updateUserStatus(
  db: D1Database,
  telegramId: number,
  status: UserStatus,
): Promise<boolean> {
  const result = await db
    .prepare('UPDATE users SET status = ?1, updated_at = ?2 WHERE telegram_id = ?3')
    .bind(status, nowIso(), telegramId)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

export async function deleteUserByTelegramId(db: D1Database, telegramId: number): Promise<boolean> {
  const user = await getUserByTelegramId(db, telegramId);
  if (!user) return false;
  await db.batch([
    db.prepare('DELETE FROM user_permissions WHERE user_id = ?1').bind(user.id),
    db.prepare('DELETE FROM users WHERE telegram_id = ?1').bind(telegramId),
  ]);
  return true;
}
