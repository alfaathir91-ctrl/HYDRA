import type { TelegramClient, SendOptions, SendResult } from '../../src/telegram/client';

export interface SentMessage {
  chatId: number;
  text: string;
  options?: SendOptions;
}

/**
 * Fake TelegramClient minimal untuk test router tanpa jaringan.
 * Hanya mengimplementasikan sendMessage yang dipakai handler.
 */
export function createFakeTelegram(initial: SendResult = { ok: true }): {
  client: TelegramClient;
  messages: SentMessage[];
  setResult: (next: SendResult) => void;
} {
  let result: SendResult = { ...initial };
  const messages: SentMessage[] = [];
  const client = {
    async sendMessage(chatId: number, text: string, options: SendOptions = {}): Promise<SendResult> {
      messages.push({ chatId, text, options });
      return { ...result };
    },
  } as unknown as TelegramClient;

  return {
    client,
    messages,
    setResult(next: SendResult) {
      result = { ...next };
    },
  };
}
