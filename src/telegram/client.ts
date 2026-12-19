import type { Env } from '../types';
import { log } from '../lib/logger';
import { chunkMessage, htmlToPlainText } from './format';

export interface SendOptions {
  parseMode?: 'HTML';
  disableWebPagePreview?: boolean;
}

export interface SendResult {
  ok: boolean;
  error?: string;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
type Sleep = (ms: number) => Promise<void>;

const defaultSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class TelegramClient {
  constructor(
    private readonly env: Env,
    private readonly fetchImpl: FetchLike = (input, init) => fetch(input, init),
    private readonly sleep: Sleep = defaultSleep,
  ) {}

  async sendMessage(chatId: number, text: string, options: SendOptions = {}): Promise<SendResult> {
    const chunks = chunkMessage(text);
    for (let i = 0; i < chunks.length; i += 1) {
      if (i > 0) await this.sleep(1000); // Telegram: ~1 message/sec per chat
      const result = await this.sendChunk(chatId, chunks[i] ?? '', options);
      if (!result.ok) return result;
    }
    return { ok: true };
  }

  private async sendChunk(chatId: number, text: string, options: SendOptions): Promise<SendResult> {
    const url = `https://api.telegram.org/bot${this.env.TELEGRAM_BOT_TOKEN}/sendMessage`;
    const body = JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: options.parseMode,
      disable_web_page_preview: options.disableWebPagePreview ?? true,
    });

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const res = await this.fetchImpl(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body,
          signal: AbortSignal.timeout(8000),
        });
        if (res.ok) return { ok: true };
        if ((res.status === 429 || res.status >= 500) && attempt === 0) {
          await this.sleep(1000);
          continue;
        }
        if (res.status === 400 && options.parseMode) {
          // Telegram menolak HTML (mis. entitas rusak): kirim ulang sebagai teks
          // biasa sekali, supaya pesan tidak hilang ke outbox.
          log('warn', 'telegram.html_rejected', { status: res.status });
          return this.sendChunk(chatId, htmlToPlainText(text), {
            ...options,
            parseMode: undefined,
          });
        }
        log('warn', 'telegram.send_failed', { status: res.status });
        return { ok: false, error: `http_${res.status}` };
      } catch (err) {
        const detail = err instanceof Error ? `${err.name}: ${err.message}` : 'unknown';
        log('warn', 'telegram.send_error', { attempt, detail });
        if (attempt === 0) {
          await this.sleep(1000);
          continue;
        }
        return { ok: false, error: `network:${detail}`.slice(0, 180) };
      }
    }
    return { ok: false, error: 'unknown' };
  }
}
