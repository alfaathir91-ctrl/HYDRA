import { describe, expect, it } from 'vitest';
import type { Env } from '../src/types';
import { TelegramClient } from '../src/telegram/client';
import { htmlToPlainText } from '../src/telegram/format';

const env = { TELEGRAM_BOT_TOKEN: 'test-token' } as Env;
const noSleep = async () => undefined;

function fakeFetch(responses: Array<{ status: number }>): {
  fetchImpl: (input: string, init?: RequestInit) => Promise<Response>;
  calls: Array<{ url: string; body: Record<string, unknown> }>;
} {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  let i = 0;
  return {
    calls,
    async fetchImpl(input: string, init?: RequestInit) {
      calls.push({ url: input, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
      const next = responses[Math.min(i, responses.length - 1)]!;
      i += 1;
      return new Response(JSON.stringify({ ok: next.status < 400 }), { status: next.status });
    },
  };
}

describe('htmlToPlainText', () => {
  it('strips tags and decodes entities (amp last, no double decode)', () => {
    expect(htmlToPlainText('<b>Hai</b><br>baris &lt;x&gt; &amp; &#39;y&#39;')).toBe(
      "Hai\nbaris <x> & 'y'",
    );
    expect(htmlToPlainText('&amp;lt;b&amp;gt;')).toBe('&lt;b&gt;');
  });
});

describe('TelegramClient HTML fallback', () => {
  it('retries once as plain text when Telegram rejects HTML (400)', async () => {
    const { fetchImpl, calls } = fakeFetch([{ status: 400 }, { status: 200 }]);
    const client = new TelegramClient(env, fetchImpl, noSleep);

    const result = await client.sendMessage(123, '<b>Halo</b> &amp; dunia', {
      parseMode: 'HTML',
    });

    expect(result).toEqual({ ok: true });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.body.parse_mode).toBe('HTML');
    expect(calls[1]!.body.parse_mode).toBeUndefined();
    expect(calls[1]!.body.text).toBe('Halo & dunia');
    expect(new URL(calls[1]!.url).hostname).toBe('api.telegram.org');
  });

  it('does not retry plain-text sends and reports the http error', async () => {
    const { fetchImpl, calls } = fakeFetch([{ status: 400 }]);
    const client = new TelegramClient(env, fetchImpl, noSleep);

    const result = await client.sendMessage(123, 'halo', {});

    expect(result).toEqual({ ok: false, error: 'http_400' });
    expect(calls).toHaveLength(1);
  });
});
