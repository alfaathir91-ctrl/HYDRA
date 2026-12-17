import type { Env } from '../types';
import type { TelegramClient } from './client';
import { getUserByTelegramId, listPermissions, touchLastSeen, upsertOwner } from '../db/repositories/users';
import { ensureChat, claimUpdate, markMessage } from '../db/repositories/messages';
import { audit } from '../db/repositories/audit';
import { isKillswitchOn } from '../db/repositories/config';
import { helpText, parseCommand, startText, whoamiText } from '../router/commands';
import { log } from '../lib/logger';

export interface TelegramUser {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  username?: string;
}

export interface TelegramMessage {
  message_id: number;
  date: number;
  text?: string;
  chat: { id: number; type: string };
  from?: TelegramUser;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
}

export interface UpdateDeps {
  telegram: TelegramClient;
}

export const DENIED_TEXT = 'Bot ini privat dan hanya bisa dipakai pengguna yang diizinkan.';
export const KILLSWITCH_TEXT = 'Layanan sedang dihentikan sementara oleh admin.';

/** Constant-time string comparison for secrets. */
export function verifyWebhookSecret(provided: string | undefined, expected: string | undefined): boolean {
  if (!expected) return true; // no secret configured → allow in dev/env-optional mode
  if (!provided || !expected) return false;
  const a = new TextEncoder().encode(provided);
  const b = new TextEncoder().encode(expected);
  let diff = a.length ^ b.length;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

export function parseUpdate(raw: unknown): TelegramUpdate | null {
  if (!raw || typeof raw !== 'object') return null;
  const update = raw as Record<string, unknown>;
  if (
    typeof update.update_id !== 'number' ||
    !Number.isSafeInteger(update.update_id) ||
    update.update_id < 0
  ) {
    return null;
  }

  const message = update.message;
  if (!message || typeof message !== 'object') return { update_id: update.update_id };

  const m = message as Record<string, unknown>;
  const chat = m.chat as Record<string, unknown> | undefined;
  if (
    !chat ||
    typeof chat.id !== 'number' ||
    !Number.isSafeInteger(chat.id) ||
    typeof chat.type !== 'string' ||
    !['private', 'group', 'supergroup', 'channel'].includes(chat.type)
  ) {
    return null;
  }

  const from = m.from as Record<string, unknown> | undefined;
  const fromId = from?.id;
  const telegramUser: TelegramUser | undefined =
    typeof fromId === 'number' && Number.isSafeInteger(fromId) && fromId > 0
      ? {
          id: fromId,
          is_bot: from?.is_bot === true,
          first_name: typeof from?.first_name === 'string' ? from.first_name.slice(0, 128) : undefined,
          username: typeof from?.username === 'string' ? from.username.slice(0, 64) : undefined,
        }
      : undefined;

  const messageId = typeof m.message_id === 'number' && Number.isSafeInteger(m.message_id) ? m.message_id : 0;
  const date = typeof m.date === 'number' && Number.isFinite(m.date) ? m.date : 0;

  return {
    update_id: update.update_id,
    message: {
      message_id: messageId,
      date,
      text: typeof m.text === 'string' ? m.text : undefined,
      chat: { id: chat.id, type: chat.type },
      from: telegramUser,
    },
  };
}

export async function handleUpdate(env: Env, update: TelegramUpdate, deps: UpdateDeps): Promise<void> {
  const msg = update.message;
  if (!msg || !msg.from || msg.from.is_bot) return;
  const from = msg.from;
  if (msg.chat.type !== 'private') return; // MVP: private chats only

  const text = (msg.text ?? '').slice(0, 2000).trim();
  if (!text) return;

  const parsed = parseCommand(text);
  const chatRowId = await ensureChat(env.DB, msg.chat.id, 'private', null);
  const claimed = await claimUpdate(env.DB, {
    updateId: update.update_id,
    chatId: chatRowId,
    userId: null,
    command: parsed ? `/${parsed.raw}` : null,
  });
  if (!claimed) return; // duplicate delivery

  const ownerId = Number(env.OWNER_TELEGRAM_ID);
  const isOwner = Number.isFinite(ownerId) && ownerId > 0 && from.id === ownerId;

  let user = await getUserByTelegramId(env.DB, from.id);
  if (isOwner) user = await upsertOwner(env.DB, from.id, from.username, from.first_name);

  if (!user || user.status !== 'active') {
    await deps.telegram.sendMessage(msg.chat.id, DENIED_TEXT);
    await audit(env.DB, {
      actorId: user?.id,
      action: 'auth.denied',
      target: String(from.id),
      detail: { reason: user ? user.status : 'not_allowlisted' },
    });
    await markMessage(env.DB, update.update_id, 'denied', 'NOT_ALLOWED');
    return;
  }

  await touchLastSeen(env.DB, user.id);
  await audit(env.DB, { actorId: user.id, action: 'auth.allowed' });

  if (await isKillswitchOn(env.DB) && user.role !== 'owner') {
    await deps.telegram.sendMessage(msg.chat.id, KILLSWITCH_TEXT);
    await markMessage(env.DB, update.update_id, 'denied', 'KILLSWITCH');
    return;
  }

  const permissions = await listPermissions(env.DB, user.id);
  let reply: string;
  if (!parsed) {
    reply = 'Percakapan bebas belum tersedia di build ini. Ketik /help untuk daftar perintah.';
  } else {
    switch (parsed.name) {
      case 'start':
        reply = startText(user.display_name ?? user.username ?? 'kamu');
        break;
      case 'help':
        reply = helpText(user.role);
        break;
      case 'whoami':
        reply = whoamiText(user, permissions);
        break;
      default:
        reply = `Perintah /${parsed.raw} belum tersedia. Ketik /help.`;
    }
  }

  const sent = await deps.telegram.sendMessage(msg.chat.id, reply, { parseMode: 'HTML' });
  if (!sent.ok) log('warn', 'reply.failed', { error: sent.error });
  await markMessage(env.DB, update.update_id, sent.ok ? 'processed' : 'failed', sent.ok ? undefined : sent.error);
}
