import { describe, expect, it } from 'vitest';
import { helpText, parseCommand, startText, whoamiText } from '../src/router/commands';
import type { DbUser } from '../src/db/repositories/users';

/**
 * Telegram menolak (400) pesan parse_mode HTML yang memuat tag tak dikenal
 * atau "<" mentah. Kembalikan daftar pelanggaran agar bisa di-assert kosong.
 */
function telegramHtmlViolations(text: string): string[] {
  const allowed = new Set(['b', 'i', 'u', 's', 'code', 'pre', 'a', 'tg-spoiler', 'blockquote']);
  const violations: string[] = [];
  const tagRe = /<\/?([a-z][a-z0-9-]*)(?:\s[^>]*)?>/gi;
  for (const match of text.matchAll(tagRe)) {
    if (!allowed.has(match[1]!.toLowerCase())) violations.push(match[0]);
  }
  const stripped = text.replace(tagRe, '');
  if (stripped.includes('<') || stripped.includes('>')) violations.push('raw angle bracket');
  return violations;
}

const fakeUser = (role: 'owner' | 'trusted'): DbUser => ({
  id: 'u1',
  telegram_id: 1001,
  username: 'rez',
  display_name: 'Rez',
  role,
  status: 'active',
  locale: 'id',
  created_at: '',
  updated_at: '',
  last_seen_at: null,
});

describe('Telegram HTML safety', () => {
  it('startText/helpText/whoamiText contain only tags Telegram accepts', () => {
    for (const role of ['owner', 'trusted'] as const) {
      expect(telegramHtmlViolations(startText('Rez'))).toEqual([]);
      expect(telegramHtmlViolations(helpText(role))).toEqual([]);
      expect(telegramHtmlViolations(whoamiText(fakeUser(role), []))).toEqual([]);
    }
    // Placeholder perintah harus terlihat sebagai teks, bukan tag.
    expect(helpText('owner')).toContain('&lt;aset&gt;');
    expect(startText('Rez')).toContain('&lt;topik&gt;');
  });
});


describe('parseCommand', () => {
  it('parses research with arguments', () => {
    const parsed = parseCommand('/research BBCA.JK');
    expect(parsed).toMatchObject({ name: 'research', raw: 'research', args: 'BBCA.JK' });
  });

  it('parses news with arguments', () => {
    const parsed = parseCommand('/news perbankan');
    expect(parsed).toMatchObject({ name: 'news', raw: 'news', args: 'perbankan' });
  });

  it('parses discuss with question', () => {
    const parsed = parseCommand('/discuss di kondisi market koin apa yang naik');
    expect(parsed).toMatchObject({ name: 'discuss', raw: 'discuss', args: 'di kondisi market koin apa yang naik' });
  });

  it('strips @bot mention and keeps args', () => {
    const parsed = parseCommand('/research@hydra_trade_with_bot BTC');
    expect(parsed).toMatchObject({ name: 'research', args: 'BTC' });
  });

  it('returns unknown for unregistered commands', () => {
    expect(parseCommand('/foo bar')).toMatchObject({ name: 'unknown', raw: 'foo', args: 'bar' });
  });

  it('returns null for plain text', () => {
    expect(parseCommand('halo')).toBeNull();
  });
});
