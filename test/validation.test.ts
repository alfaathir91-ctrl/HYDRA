import { describe, expect, it } from 'vitest';
import type { FactSheet } from '../src/types';
import {
  buildRepairHint,
  expandCitationGroups,
  extractNumericTokens,
  parseNumberVariants,
  validateBannedPhrases,
  validateCitations,
  validateDisclaimer,
  validateDraft,
  validateNumericInFactSheet,
  validatePII,
  validateTimestamp,
} from '../src/validation/research-validation';

function sheet(overrides: Partial<FactSheet> = {}): FactSheet {
  return {
    request: { id: 'r1', command: 'ta', locale: 'id', generatedAt: '2026-12-15T08:05:00.000Z' },
    asset: { symbol: 'BBCA.JK', assetClass: 'stock', currency: 'IDR' },
    computed: { price: 5725, changePct: -1.29, rsi14: 42, sma20: 5800, macd: -12.4, sma50: 5900 },
    indicators: { bars: 66, sma20: 5800, rsi14: 42 },
    sources: [
      { id: 1, name: 'Yahoo', asOf: '2026-12-15T08:00:00.000Z', fetchedAt: '2026-12-15T08:00:00.000Z', freshness: 'delayed', quality: ['unofficial'] },
      { id: 2, name: 'Kontan', asOf: '2026-12-15T08:00:00.000Z', fetchedAt: '2026-12-15T08:00:00.000Z', freshness: 'live', quality: ['unofficial'] },
    ],
    limitations: [],
    failedProviders: [],
    facts: [
      { id: 'F1', label: 'Harga', text: 'Harga BBCA.JK Rp5.725', numerics: [5725] },
      { id: 'F2', label: 'RSI', text: 'RSI 14 hari: 42', numerics: [42, 14] },
    ],
    ...overrides,
  };
}

describe('number normalization', () => {
  it('handles Indonesian and English separators', () => {
    expect(parseNumberVariants('5.725')).toEqual([5725, 5.725]);
    expect(parseNumberVariants('44,81')).toEqual([44.81]);
    expect(parseNumberVariants('45.051,23')).toEqual([45051.23]);
    expect(parseNumberVariants('-1,29')).toEqual([-1.29]);
    expect(parseNumberVariants('1.234.567')).toEqual([1234567]);
  });
});

describe('validateBannedPhrases', () => {
  it('blocks recommendation phrases', () => {
    expect(validateBannedPhrases('Kami merekomendasikan beli saham ini').some((v) => v.code === 'BANNED_PHRASE')).toBe(true);
    expect(validateBannedPhrases('Target harga Rp6.000').some((v) => v.code === 'BANNED_PHRASE')).toBe(true);
    expect(validateBannedPhrases('pasti naik minggu depan').some((v) => v.code === 'BANNED_PHRASE')).toBe(true);
  });

  it('allows explicit negations', () => {
    expect(validateBannedPhrases('Tidak memberikan rekomendasi beli atau jual.')).toHaveLength(0);
    expect(validateBannedPhrases('Analisis ini tanpa target harga dan bukan ajakan beli.')).toHaveLength(0);
  });

  it('does not treat "tidak perlu ragu beli" as safe negation', () => {
    expect(validateBannedPhrases('tidak perlu ragu beli sekarang').some((v) => v.code === 'BANNED_PHRASE')).toBe(true);
  });
});

describe('citations, disclaimer, timestamp, PII', () => {
  it('validates numeric and fact citations', () => {
    const s = sheet();
    expect(validateCitations('Menurut [1] dan [2] serta [F1].', s.sources, ['F1'])).toHaveLength(0);
    expect(validateCitations('Menurut [3].', s.sources).some((v) => v.code === 'INVALID_CITATION')).toBe(true);
    expect(validateCitations('Lihat [F9].', s.sources, ['F1']).some((v) => v.code === 'INVALID_CITATION')).toBe(true);
  });

  it('requires disclaimer and timestamp', () => {
    expect(validateDisclaimer('Hello')).toHaveLength(1);
    expect(validateDisclaimer('Batas: riset informasi, bukan nasihat keuangan.')).toHaveLength(0);
    expect(validateTimestamp('15 Des 2026 15:05 WIB')).toHaveLength(0);
    expect(validateTimestamp('2026-12-15')).toHaveLength(1);
  });

  it('detects phone and email PII', () => {
    expect(validatePII('Hubungi 081234567890').some((v) => v.code === 'PII')).toBe(true);
    expect(validatePII('email saya a@b.co').some((v) => v.code === 'PII')).toBe(true);
    expect(validatePII('Harga Rp5.725').some((v) => v.code === 'PII')).toBe(false);
  });

  it('does not flag long numbers or decimals as phone numbers', () => {
    // Angka panjang tanpa pemisah (mis. kapitalisasi/volume) bukan nomor telepon.
    expect(validatePII('Kapitalisasi 1700000000000').some((v) => v.code === 'PII')).toBe(false);
    expect(validatePII('Rasio 0,12345678').some((v) => v.code === 'PII')).toBe(false);
    expect(validatePII('+62 812-3456-7890').some((v) => v.code === 'PII')).toBe(false);
    // Nominal/harga panjang setelah koma juga bukan PII.
    expect(validatePII('diperdagangkan pada harga $1,0000000000').some((v) => v.code === 'PII')).toBe(false);
    expect(validatePII('kapitalisasi $1,700000000000').some((v) => v.code === 'PII')).toBe(false);
    // Nomor Indonesia yang wajar tetap terdeteksi.
    expect(validatePII('tel 081234567890').some((v) => v.code === 'PII')).toBe(true);
    expect(validatePII('tel 0211234567').some((v) => v.code === 'PII')).toBe(true);
  });
});

describe('validateNumericInFactSheet', () => {
  it('passes numbers that exist in the fact sheet', () => {
    const s = sheet();
    expect(validateNumericInFactSheet('Harga Rp5.725 [F1], RSI 42 [F2], turun 1,29% dan SMA20 5.800.', s)).toHaveLength(0);
  });

  it('blocks numbers that are not traceable', () => {
    const s = sheet();
    const violations = validateNumericInFactSheet('Naik 15% tahun depan.', s);
    expect(violations.some((v) => v.code === 'UNTRACED_NUMBER' && v.match === '15')).toBe(true);
  });

  it('ignores citation IDs, footer dates, and times', () => {
    const s = sheet();
    const draft = 'Harga Rp5.725 [F1] pada 15 Des 2026 15:05 WIB.';
    expect(validateNumericInFactSheet(draft, s)).toHaveLength(0);
  });

  it('accepts hundreds separators and rounded values within tolerance', () => {
    const s = sheet({ computed: { price: 45051.23, changePct: 0.71667 }, facts: [] });
    expect(validateNumericInFactSheet('Harga $45.051,23 dan naik 0,72%.', s)).toHaveLength(0);
    expect(validateNumericInFactSheet('Harga $45.051', s)).toHaveLength(0);
  });
});

describe('validateDraft', () => {
  const footer = '\n🕒 15 Des 2026 15:05 WIB\nBatas: riset informasi, bukan nasihat keuangan.';

  it('passes a grounded, timestamped draft', () => {
    const draft = `Harga BBCA.JK Rp5.725 [F1], RSI 42 [F2], perubahan -1,29%.${footer}`;
    expect(validateDraft(draft, sheet())).toMatchObject({ pass: true });
  });

  it('fails on missing disclaimer, untraced number, or banned phrase', () => {
    expect(validateDraft('Harga Rp5.725 [F1]', sheet()).pass).toBe(false);
    expect(validateDraft(`Harga Rp9.999 [F1].${footer}`, sheet()).pass).toBe(false);
    expect(validateDraft(`Sebaiknya beli BBCA [F1].${footer}`, sheet()).pass).toBe(false);
  });
});

describe('validator edge cases', () => {
  it('validates grouped citations after expansion and rejects leading-zero misses', () => {
    expect(expandCitationGroups('Lihat [F1,F2] dan [1; 2].')).toBe(
      'Lihat [F1] [F2] dan [1] [2].',
    );
    const s = sheet();
    expect(validateCitations('Lihat [F1, F2] dan [1; 2].', s.sources, ['F1', 'F2'])).toHaveLength(0);
    expect(
      validateCitations('Lihat [F1, F9].', s.sources, ['F1']).some(
        (v) => v.code === 'INVALID_CITATION' && v.match === '[F9]',
      ),
    ).toBe(true);
    expect(validateCitations('Lihat [F01] [F1] [F1].', s.sources, ['F1'])).toHaveLength(0);
    expect(validateCitations('Lihat [F0] dan [3].', s.sources, ['F1'])).toHaveLength(2);
  });

  it('handles numeric separator and sign edge cases', () => {
    expect(parseNumberVariants('0,5')).toEqual([0.5]);
    expect(parseNumberVariants('+1,25')).toEqual([1.25]);
    expect(parseNumberVariants('−3,4')).toEqual([-3.4]);
    expect(parseNumberVariants('12')).toEqual([12]);
    const s = sheet({ computed: { price: 5725, changePct: -1.29, rsi14: 42 }, facts: [] });
    expect(extractNumericTokens('Rp 5.725; RSI 42; turun -1,29% pada 15 Des 2026 15:05 WIB [F1].').map((t) => t.raw)).toEqual([
      '5.725',
      '42',
      '-1,29',
    ]);
    expect(validateNumericInFactSheet('Harga Rp 5.725 dan RSI 42, turun -1,29%.', s)).toHaveLength(0);
    expect(validateNumericInFactSheet('Proyeksi 9.999 dalam 2 tahun.', s).map((v) => v.code)).toContain(
      'UNTRACED_NUMBER',
    );
  });

  it('strips Indonesian/ISO timestamps before numeric traceability and still requires a timestamp line', () => {
    const s = sheet();
    expect(validateTimestamp('Per 15 Des 2026 15:05 WIB').length).toBe(0);
    expect(validateTimestamp('Per 2026-12-15T08:05:00.000Z').length).toBe(1);
    expect(
      validateNumericInFactSheet('Harga Rp5.725 per 2026-12-15T08:05:00.000Z.', s),
    ).toHaveLength(0);
  });

  it('builds deduped repair hints from block violations only', () => {
    const hints = buildRepairHint([
      { code: 'MISSING_DISCLAIMER', severity: 'block', hint: 'x' },
      { code: 'UNTRACED_NUMBER', severity: 'block', match: '9999', hint: 'x' },
      { code: 'UNTRACED_NUMBER', severity: 'block', match: '9999', hint: 'x' },
      { code: 'TOO_LONG', severity: 'warn', match: '120', hint: 'x' },
      { code: 'INVALID_CITATION', severity: 'block', match: '[F9]', hint: 'x' },
      { code: 'BANNED_PHRASE', severity: 'block', match: 'beli', hint: 'x' },
    ]);
    expect(hints).toEqual(['MISSING_DISCLAIMER', 'UNTRACED_NUMBER: "9999"', 'INVALID_CITATION: "[F9]"']);
    expect(buildRepairHint([])).toEqual([]);
  });
});
