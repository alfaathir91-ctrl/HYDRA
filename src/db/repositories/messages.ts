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
