import { describe, expect, it } from 'vitest';
import { QUERY_LIMITS, sanitizeQuery, stripUnsafeChars } from '../src/lib/input';

describe('stripUnsafeChars', () => {
  it('removes control, zero-width, and bidi characters', () => {
    const raw = ' halo\u0000\u200B\u202E dunia \uFEFF';
    expect(stripUnsafeChars(raw)).toBe('halo dunia');
  });

  it('normalizes whitespace and full-width unicode', () => {
    expect(stripUnsafeChars('  ＢＢＣＡ   ＪＫ  ')).toBe('BBCA JK');
    expect(stripUnsafeChars('a\n\n\n\nb')).toBe('a\n\nb');
  });
});

describe('sanitizeQuery', () => {
  it('accepts normal research queries', () => {
    expect(sanitizeQuery('  BBCA.JK  ', QUERY_LIMITS.research)).toEqual({
      ok: true,
      value: 'BBCA.JK',
    });
  });

  it('rejects empty and overly long queries', () => {
    expect(sanitizeQuery('   ', QUERY_LIMITS.research).ok).toBe(false);
    const tooLong = 'a'.repeat(501);
    const res = sanitizeQuery(tooLong, QUERY_LIMITS.research);
    expect(res.ok).toBe(false);
    expect(res.error).toContain('500');
  });

  it('rejects URLs in news topics', () => {
    expect(sanitizeQuery('berita https://contoh.com', QUERY_LIMITS.news).ok).toBe(false);
    expect(sanitizeQuery('berita www.contoh.com', QUERY_LIMITS.news).ok).toBe(false);
    expect(sanitizeQuery('saham di amerika', QUERY_LIMITS.news).ok).toBe(true);
  });

  it('allows newlines only when requested', () => {
    expect(sanitizeQuery('baris satu\nbaris dua', QUERY_LIMITS.discuss).value).toBe(
      'baris satu baris dua',
    );
    expect(
      sanitizeQuery('baris satu\nbaris dua', { ...QUERY_LIMITS.discuss, allowNewlines: true }).value,
    ).toBe('baris satu\nbaris dua');
  });
});
