import type { Role, UserStatus } from '../../types';
import { nowIso } from '../../lib/time';
import type { Permission } from '../../auth/permissions';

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
  await db
    .prepare(
      `INSERT INTO users (id, telegram_id, username, display_name, role, status, locale, created_at, updated_at, last_seen_at)
       VALUES (?1, ?2, ?3, ?4, 'owner', 'active', 'id', ?5, ?5, ?5)
       ON CONFLICT(telegram_id) DO UPDATE SET
         role = 'owner', status = 'active',
         username = excluded.username, display_name = excluded.display_name,
         updated_at = excluded.updated_at, last_seen_at = excluded.last_seen_at`,
    )
    .bind(crypto.randomUUID(), telegramId, username ?? null, displayName ?? null, now)
    .run();

  const user = await getUserByTelegramId(db, telegramId);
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
