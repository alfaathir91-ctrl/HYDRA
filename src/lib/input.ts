/**
 * Sanitasi input pengguna sebelum menyentuh resolver, provider, atau LLM.
 * Menghapus karakter kontrol/zero-width/bidi, menormalkan Unicode, dan
 * menolak URL untuk query yang tidak boleh memuat tautan.
 */

export interface SanitizedInput {
  ok: boolean;
  value: string;
  error?: string;
}

export interface QueryLimits {
  min?: number;
  max: number;
  label: string;
  allowNewlines?: boolean;
  rejectUrls?: boolean;
}

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const ZERO_WIDTH_AND_BIDI = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;
const URL_PATTERN = /(?:https?:\/\/|www\.)\S+/i;

export function stripUnsafeChars(input: string): string {
  const normalized = input.normalize('NFKC').replace(CONTROL_CHARS, ' ').replace(ZERO_WIDTH_AND_BIDI, '');
  const lines = normalized.split(/\r?\n/).map((line) => line.replace(/[ \t]+/g, ' ').trim());
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function sanitizeQuery(raw: string, limits: QueryLimits): SanitizedInput {
  let value = stripUnsafeChars(raw ?? '');
  if (!limits.allowNewlines) value = value.replace(/\s+/g, ' ').trim();

  const min = limits.min ?? 1;
  if (value.length < min) {
    return { ok: false, value, error: `${limits.label} minimal ${min} karakter.` };
  }
  if (value.length > limits.max) {
    return {
      ok: false,
      value,
      error: `${limits.label} terlalu panjang (maks ${limits.max} karakter).`,
    };
  }
  if (limits.rejectUrls && URL_PATTERN.test(value)) {
    return {
      ok: false,
      value,
      error: `${limits.label} tidak boleh berisi URL. Tulis topik atau nama aset saja.`,
    };
  }
  return { ok: true, value };
}

export const QUERY_LIMITS = {
  research: { min: 1, max: 500, label: 'Query riset' },
  news: { min: 2, max: 200, label: 'Topik berita', rejectUrls: true },
  ta: { min: 1, max: 64, label: 'Simbol analisis teknikal' },
  discuss: { min: 1, max: 1000, label: 'Pertanyaan diskusi' },
  deep: { min: 1, max: 1000, label: 'Pertanyaan analisis mendalam' },
  fund: { min: 2, max: 120, label: 'Nama/kode reksa dana' },
  admin: { min: 1, max: 200, label: 'Argumen admin' },
} as const satisfies Record<string, QueryLimits>;
