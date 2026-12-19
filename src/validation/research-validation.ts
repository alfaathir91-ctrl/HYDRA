import type { FactSheet } from '../types';

export interface Violation {
  code: string;
  severity: 'block' | 'warn';
  match?: string;
  hint: string;
}

export interface ValidationResult {
  pass: boolean;
  violations: Violation[];
}

/**
 * Validation checks untuk fact sheet dan draft HYDRA.
 * Semua check deterministik, tidak bergantung LLM.
 */

/** Check 1: Validasi fact sheet completeness */
export function validateFactSheetCompleteness(factSheet: FactSheet): ValidationResult {
  const violations: Violation[] = [];

  if (!factSheet.asset) {
    violations.push({ code: 'MISSING_ASSET', severity: 'block', hint: 'Fact sheet harus memiliki asset {symbol, assetClass, currency}' });
  }
  if (factSheet.asset?.assetClass === 'stock' && !factSheet.indicators) {
    violations.push({ code: 'MISSING_INDICATORS', severity: 'warn', hint: 'Indikator teknikal tidak tersedia; akan ditampilkan data dasar saja.' });
  }
  if (factSheet.asset?.assetClass === 'fund' && !factSheet.computed) {
    violations.push({ code: 'MISSING_COMPUTED', severity: 'warn', hint: 'Metrik komputatif (return, AUM) tidak tersedia.' });
  }

  return {
    pass: violations.every((v) => v.severity !== 'block'),
    violations,
  };
}

const BANNED_WORDS =
  '(?:beli|buy|jual|sell|hold|tahan|leverage|margin|target harga|price target|pasti naik|pasti untung|guaranteed|dijamin)';

// Negasi eksplisit yang aman, mis. "Tidak memberikan rekomendasi beli atau jual"
// atau "tanpa target harga". Tidak mengizinkan "tidak perlu ragu beli".
const SAFE_NEGATION = new RegExp(
  `\\b(?:tidak|bukan|tanpa|jangan|hindari|no|not|never)\\s+(?:(?:ada|memberikan|memberi|merupakan|adalah|berisi|memuat|termasuk)\\s+)?(?:(?:rekomendasi|nasihat|saran|ajakan|arahan|instruksi|sinyal|bentuk)\\s+)?(?:(?:untuk|tentang|soal|berupa)\\s+)?${BANNED_WORDS}(?:\\s*(?:atau|\\/|dan|or|and|,)\\s*${BANNED_WORDS})*\\b`,
  'gi',
);

/** Check 2: Lint frasa terlarang (buy/sell/hold/leverage/target/guaranteed) */
export function validateBannedPhrases(draft: string): Violation[] {
  const violations: Violation[] = [];
  const sanitized = draft.replace(SAFE_NEGATION, ' ');
  const banned = new RegExp(`\\b${BANNED_WORDS}\\b`, 'gi');
  const matches = sanitized.match(banned);
  if (matches) {
    const seen = new Set<string>();
    matches.forEach((m) => {
      const key = m.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      violations.push({
        code: 'BANNED_PHRASE',
        severity: 'block',
        match: m,
        hint: 'Hindari frasa rekomendasi/target/jaminan; ini bukan nasihat keuangan.',
      });
    });
  }
  return violations;
}

/** Pecah sitasi gabungan [F1,F2] / [F1; F2] menjadi [F1] [F2]. */
export function expandCitationGroups(text: string): string {
  return text.replace(
    /\[\s*([A-Za-z]?\d+(?:\s*[,;]\s*[A-Za-z]?\d+)+)\s*\]/g,
    (_match, inner: string) =>
      inner
        .split(/[,;]/)
        .map((part) => `[${part.trim()}]`)
        .join(' '),
  );
}

/** Check 3: Setiap sitasi [n] / [F#] harus valid (termasuk sitasi gabungan) */
export function validateCitations(
  draft: string,
  sources: FactSheet['sources'],
  factIds?: string[],
): Violation[] {
  const violations: Violation[] = [];
  const citationPattern = /\[(F?)(\d+)\]/gi;
  const validFacts = new Set((factIds ?? []).map((id) => id.toUpperCase()));
  const seen = new Set<string>();
  const expanded = expandCitationGroups(draft);
  let match: RegExpExecArray | null;
  while ((match = citationPattern.exec(expanded)) !== null) {
    const prefix = (match[1] ?? '').toUpperCase();
    const num = match[2] ?? '';
    const key = `${prefix}${num.replace(/^0+(?=\d)/, '')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (prefix === 'F') {
      const id = `F${num.replace(/^0+(?=\d)/, '')}`;
      if (!validFacts.has(id)) {
        violations.push({
          code: 'INVALID_CITATION',
          severity: 'block',
          match: match[0],
          hint: `Referensi fakta [${id}] tidak ada di fact sheet.`,
        });
      }
      continue;
    }
    const idx = parseInt(num, 10);
    if (!Number.isFinite(idx) || idx < 1 || idx > sources.length) {
      violations.push({
        code: 'INVALID_CITATION',
        severity: 'block',
        match: match[0],
        hint: `Referensi [${num}] tidak valid (hanya ${sources.length} sumber).`,
      });
    }
  }
  return violations;
}

/** Check 4: Disclaimer "bukan nasihat keuangan" wajib ada */
export function validateDisclaimer(draft: string): Violation[] {
  const violations: Violation[] = [];
  const hasDisclaimer = /bukan nasihat keuangan/i.test(draft);
  if (!hasDisclaimer) {
    violations.push({
      code: 'MISSING_DISCLAIMER',
      severity: 'block',
      hint: 'Akhiri jawaban dengan: "Batas: riset informasi, bukan nasihat keuangan."',
    });
  }
  return violations;
}

/** Check 4b: Setiap jawaban harus punya timestamp/freshness line */
export function validateTimestamp(draft: string): Violation[] {
  const violations: Violation[] = [];
  const hasTimestamp = /\d{1,2}\s(?:Jan|Feb|Mar|Apr|Mei|Jun|Jul|Agu|Sep|Okt|Nov|Des)\s\d{4}/i.test(draft);
  if (!hasTimestamp) {
    violations.push({
      code: 'NO_TIMESTAMP',
      severity: 'block',
      hint: 'Sertakan timestamp data (contoh: "15 Des 2026 15:05 WIB").',
    });
  }
  return violations;
}

const TIMESTAMP_PATTERNS: RegExp[] = [
  /\b\d{1,2}\s(?:Jan|Feb|Mar|Apr|Mei|Jun|Jul|Agu|Sep|Okt|Nov|Des)\s\d{4}(?:\s*[,·]?\s*\d{1,2}[.:]\d{2}(?:\s*(?:WIB|UTC|GMT))?)?/gi,
  /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\b/g,
  /\b\d{1,2}[.:]\d{2}\s*(?:WIB|UTC|GMT)\b/gi,
];

/** Buang sitasi & timestamp sebelum ekstraksi angka. */
export function stripNonNumericContexts(text: string): string {
  let out = text.replace(/\[F?\d+\]/gi, ' ');
  for (const pattern of TIMESTAMP_PATTERNS) out = out.replace(pattern, ' ');
  return out;
}

export interface NumericToken {
  raw: string;
  variants: number[];
  decimals: number;
  index: number;
}

function countDigits(s: string): number {
  return (s.match(/\d/g) ?? []).length;
}

/**
 * Ubah token angka gaya Indonesia/Inggris menjadi kandidat nilai.
 * Contoh: "5.625" -> [5625, 5.625]; "45.057,23" -> [45057.23]; "-1,29" -> [-1.29].
 */
export function parseNumberVariants(raw: string): number[] {
  let s = raw.trim();
  let sign = 1;
  if (s.startsWith('-') || s.startsWith('−')) {
    sign = -1;
    s = s.slice(1);
  } else if (s.startsWith('+')) {
    s = s.slice(1);
  }
  const dots = (s.match(/\./g) ?? []).length;
  const commas = (s.match(/,/g) ?? []).length;
  const results: number[] = [];

  const push = (n: number) => {
    const value = sign * n;
    if (Number.isFinite(value) && !results.includes(value)) results.push(value);
  };

  if (dots > 0 && commas > 0) {
    const lastDot = s.lastIndexOf('.');
    const lastComma = s.lastIndexOf(',');
    const decimalSep = lastDot > lastComma ? '.' : ',';
    const thousandSep = decimalSep === '.' ? ',' : '.';
    const cleaned = s.split(thousandSep).join('').replace(decimalSep, '.');
    push(Number(cleaned));
    return results;
  }

  if (dots === 0 && commas === 0) {
    push(Number(s));
    return results;
  }

  const sep = dots > 0 ? '.' : ',';
  const parts = s.split(sep);
  if (parts.length > 2) {
    // 1.234.567 / 1,234,567 -> pemisah ribuan
    push(Number(parts.join('')));
    return results;
  }
  const [intPart = '', fracPart = ''] = parts;
  if (fracPart.length === 3) {
    // Ambigu: 5.625 bisa 5625 (ribuan) atau 5.625 (desimal)
    push(Number(intPart + fracPart));
    push(Number(`${intPart}.${fracPart}`));
  } else {
    push(Number(`${intPart}.${fracPart}`));
  }
  return results;
}

function decimalsOf(raw: string): number {
  const unsigned = raw.replace(/^[+\-−]/, '');
  const lastDot = unsigned.lastIndexOf('.');
  const lastComma = unsigned.lastIndexOf(',');
  const last = Math.max(lastDot, lastComma);
  if (last < 0) return 0;
  const tail = unsigned.slice(last + 1);
  // Pemisah ribuan (kelompok 3 digit dengan >3 digit total) bukan desimal.
  if (tail.length === 3 && countDigits(unsigned) > 3) return 0;
  return tail.length;
}

/** Ekstrak token angka dari teks (setelah sitasi/timestamp dibuang). */
export function extractNumericTokens(text: string): NumericToken[] {
  // Pemisah mata uang yang menempel (Rp5.725) dinormalkan agar angka tetap terbaca,
  // sementara angka yang menempel pada nama indikator (SMA20, RSI14) diabaikan.
  const cleaned = stripNonNumericContexts(text).replace(/\b(?:Rp|IDR|USD)\.?\s*(?=\d)/gi, ' ');
  const tokens: NumericToken[] = [];
  const re = /[+\-−]?(?:\d{1,3}(?:[.,]\d{3})+|\d+)(?:[.,]\d+)?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cleaned)) !== null) {
    const raw = m[0];
    const before = cleaned[m.index - 1];
    const after = cleaned[m.index + raw.length];
    if ((before && /[A-Za-z]/.test(before)) || (after && /[A-Za-z]/.test(after))) continue;
    const variants = parseNumberVariants(raw);
    if (variants.length === 0) continue;
    tokens.push({ raw, variants, decimals: decimalsOf(raw), index: m.index });
  }
  return tokens;
}

/** Kumpulkan semua angka yang sah dari fact sheet. */
export function collectFactNumbers(factSheet: FactSheet): number[] {
  const values: number[] = [];
  const add = (n: unknown) => {
    if (typeof n === 'number' && Number.isFinite(n)) values.push(n);
  };
  for (const value of Object.values(factSheet.computed ?? {})) add(value);
  if (factSheet.indicators) {
    add(factSheet.indicators.bars);
    add(factSheet.indicators.sma20);
    add(factSheet.indicators.rsi14);
  }
  for (const fact of factSheet.facts ?? []) {
    for (const n of fact.numerics) add(n);
    for (const token of extractNumericTokens(fact.text)) {
      for (const v of token.variants) add(v);
    }
  }
  return values;
}

function matchesFact(raw: string, variants: number[], decimals: number, allowed: number[]): boolean {
  for (const candidate of allowed) {
    const candidates = [candidate, Math.abs(candidate)];
    for (const c of candidates) {
      for (const v of variants) {
        const absV = Math.abs(v);
        // Toleransi ketat: 0,2% relatif atau setengah unit pembulatan desimal terakhir.
        const tol = Math.max(Math.abs(c) * 0.002, 0.5 * 10 ** -decimals, 0.001);
        if (Math.abs(v - c) <= tol || Math.abs(absV - Math.abs(c)) <= tol) return true;
      }
    }
  }
  return false;
}

/** Cek apakah satu teks angka dapat dilacak ke fact sheet. */
export function isNumberTraceable(raw: string, factSheet: FactSheet): boolean {
  const variants = parseNumberVariants(raw);
  if (variants.length === 0) return false;
  return matchesFact(raw, variants, decimalsOf(raw), collectFactNumbers(factSheet));
}

/** Check 5: Numbers must be traceable to fact sheet */
export function validateNumericInFactSheet(
  draft: string,
  factSheet: FactSheet,
  extraAllowed: number[] = [],
): Violation[] {
  const violations: Violation[] = [];
  const allowed = [...collectFactNumbers(factSheet), ...extraAllowed.filter((n) => Number.isFinite(n))];
  for (const token of extractNumericTokens(draft)) {
    if (matchesFact(token.raw, token.variants, token.decimals, allowed)) continue;
    violations.push({
      code: 'UNTRACED_NUMBER',
      severity: 'block',
      match: token.raw,
      hint: `Angka "${token.raw}" tidak ada di fact sheet. Jangan menambah angka baru.`,
    });
    if (violations.length >= 5) break;
  }
  return violations;
}

/** Check 6: PII detection (phone/email patterns) */
export function validatePII(draft: string): Violation[] {
  const violations: Violation[] = [];
  // Bentuk nomor Indonesia yang wajar (mobile 08xx / area code 02x-09x) dengan
  // batas digit, agar angka panjang seperti "$1,0000000000" tidak dianggap PII.
  const phonePattern = /(?<![\d.,])(?:\+62|62|0)8[1-9][0-9]{6,10}(?!\d)|(?<![\d.,])0[2-9][0-9]{6,10}(?!\d)/g;
  const emailPattern = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
  const phone = phonePattern.exec(draft);
  if (phone) {
    // Konteks digit-dimasking untuk diagnostik, tanpa membocorkan nomornya.
    const start = Math.max(0, phone.index - 16);
    const end = Math.min(draft.length, phone.index + phone[0].length + 16);
    const context = draft.slice(start, end).replace(/[0-9]/g, '#');
    violations.push({
      code: 'PII',
      severity: 'block',
      match: `phone(${phone[0].length}):…${context}…`,
      hint: 'Hapus nomor telepon dari output.',
    });
  }
  if (emailPattern.exec(draft)) {
    violations.push({ code: 'PII', severity: 'block', match: 'email', hint: 'Hapus alamat email dari output.' });
  }
  return violations;
}

/** Check 7: Panjang pesan */
export function validateMaxLength(draft: string, max: number = 3500): Violation[] {
  const violations: Violation[] = [];
  if (draft.length > max) {
    violations.push({
      code: 'TOO_LONG',
      severity: 'warn',
      hint: `Potong menjadi ≤${max} karakter.`,
    });
  }
  return violations;
}

export interface ValidateDraftOptions {
  maxLength?: number;
  extraAllowedNumbers?: number[];
}

/**
 * Ringkas pelanggaran menjadi hint perbaikan untuk prompt repair LLM.
 * Hanya pelanggaran block, unik, dibatasi `max` item.
 */
export function buildRepairHint(violations: readonly Violation[], max: number = 3): string[] {
  const hints: string[] = [];
  const seen = new Set<string>();
  for (const v of violations) {
    if (v.severity !== 'block') continue;
    const line = v.match ? `${v.code}: "${v.match.slice(0, 90)}"` : v.code;
    if (seen.has(line)) continue;
    seen.add(line);
    hints.push(line);
    if (hints.length >= max) break;
  }
  return hints;
}

/** Main validation: gabungan semua check. Gagal (block) → fallback template. */
export function validateDraft(
  draft: string,
  factSheet: FactSheet,
  opts: ValidateDraftOptions = {},
): ValidationResult {
  const factIds = (factSheet.facts ?? []).map((f) => f.id);
  const violations: Violation[] = [
    ...validateBannedPhrases(draft),
    ...validateDisclaimer(draft),
    ...validateCitations(draft, factSheet.sources ?? [], factIds),
    ...validateTimestamp(draft),
    ...validateNumericInFactSheet(draft, factSheet, opts.extraAllowedNumbers ?? []),
    ...validatePII(draft),
    ...validateMaxLength(draft, opts.maxLength ?? 3500),
  ];

  const limited = violations.slice(0, 12);
  return {
    pass: !limited.some((v) => v.severity === 'block'),
    violations: limited,
  };
}
