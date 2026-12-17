import { nowIso } from '../../lib/time';

export type ChatType = 'private' | 'group' | 'channel';
export type MessageStatus = 'received' | 'processed' | 'denied' | 'failed';

export async function ensureChat(
  db: D1Database,
  telegramChatId: number,
  type: ChatType,
  userId: string | null,
): Promise<string> {
  const existing = await db
    .prepare('SELECT id FROM chats WHERE telegram_chat_id = ?1')
    .bind(telegramChatId)
    .first<{ id: string }>();
  if (existing) return existing.id;

  const id = crypto.randomUUID();
  await db
    .prepare(
      'INSERT INTO chats (id, telegram_chat_id, type, user_id, created_at) VALUES (?1, ?2, ?3, ?4, ?5)',
    )
    .bind(id, telegramChatId, type, userId, nowIso())
    .run();
  return id;
}

export interface ClaimWithChatInput {
  updateId: number;
  telegramChatId: number;
  type: ChatType;
  command: string | null;
}

/**
 * Pastikan chat ada dan klaim update dalam satu round trip D1.
 * Returns false when the update is a duplicate.
 */
export async function claimUpdateWithChat(
  db: D1Database,
  input: ClaimWithChatInput,
): Promise<boolean> {
  const now = nowIso();
  const results = await db.batch([
    db
      .prepare(
        `INSERT INTO chats (id, telegram_chat_id, type, user_id, created_at)
         VALUES (?1, ?2, ?3, NULL, ?4)
         ON CONFLICT(telegram_chat_id) DO NOTHING`,
      )
      .bind(crypto.randomUUID(), input.telegramChatId, input.type, now),
    db
      .prepare(
        `INSERT OR IGNORE INTO messages (id, update_id, chat_id, user_id, direction, command, status, created_at)
         SELECT ?1, ?2, id, NULL, 'in', ?3, 'received', ?4
         FROM chats WHERE telegram_chat_id = ?5`,
      )
      .bind(crypto.randomUUID(), input.updateId, input.command, now, input.telegramChatId),
  ]);
  return (results[1]?.meta.changes ?? 0) > 0;
}

export interface ClaimUpdateInput {
  updateId: number;
  chatId: string;
  userId: string | null;
  command: string | null;
}

/** Insert the update once. Returns false when it is a duplicate. */
export async function claimUpdate(db: D1Database, input: ClaimUpdateInput): Promise<boolean> {
  const result = await db
    .prepare(
      `INSERT OR IGNORE INTO messages (id, update_id, chat_id, user_id, direction, command, status, created_at)
       VALUES (?1, ?2, ?3, ?4, 'in', ?5, 'received', ?6)`,
    )
    .bind(crypto.randomUUID(), input.updateId, input.chatId, input.userId, input.command, nowIso())
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export async function markMessage(
  db: D1Database,
  updateId: number,
  status: MessageStatus,
  errorCode?: string,
): Promise<void> {
  await db
    .prepare('UPDATE messages SET status = ?1, error_code = ?2 WHERE update_id = ?3')
    .bind(status, errorCode ?? null, updateId)
    .run();
}
