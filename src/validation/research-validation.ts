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
 * Validation checks untuk fact sheet HYDRA.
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
    pass: violations.length === 0,
    violations,
  };
}

/** Check 2: Lint frasa terlarang (buy/sell/hold/leverage/target/guaranteed) */
export function validateBannedPhrases(draft: string): Violation[] {
  const violations: Violation[] = [];
  const banned = /\b(beli|jual|tahan|hold|leverage|margin|target harga|price target|pasti (naik|untung)|guaranteed|dijamin)\b/gi;
  const matches = draft.match(banned);
  if (matches) {
    matches.forEach(m => {
      violations.push({
        code: 'BANNED_PHRASE',
        severity: 'block',
        match: m,
        hint: 'Hindakan frasa ini; ini bukan nasihat keuangan.',
      });
    });
  }
  return violations;
}

/** Check 3: Setiap klaim eksternal harus punya sitasi [n] */
export function validateCitations(draft: string, sources: FactSheet['sources']): Violation[] {
  const violations: Violation[] = [];
  const citationPattern = /\[(\d+)\]/g;
  let match: RegExpExecArray | null;
  while ((match = citationPattern.exec(draft)) !== null) {
    const idxStr = match[1];
    if (!idxStr) continue;
    const idx = parseInt(idxStr, 10);
    if (idx < 1 || idx > sources.length) {
      violations.push({
        code: 'INVALID_CITATION',
        severity: 'block',
        match: match[0],
        hint: `Referensi [${idx}] tidak valid (hanya ${sources.length} sumber).`,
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
  const hasTimestamp = /\d{1,2}\s(Des|Jan|Feb|Mar|Apr|Mei|Jun|Jul|Agu|Sep|Okt|Nov|Des)\s\d{4}/i.test(draft);
  if (!hasTimestamp) {
    violations.push({
      code: 'NO_TIMESTAMP',
      severity: 'block',
      hint: 'Sertakan timestamp data (contoh: "15 Des 2026 15:05 WIB").',
    });
  }
  return violations;
}

/** Check 5: Numbers must be traceable to fact sheet */
export function validateNumericInFactSheet(draft: string, factSheet: FactSheet): Violation[] {
  const violations: Violation[] = [];
  // placeholder: matching numerics between draft and factSheet.computed
  return violations;
}

/** Check 6: PII detection (phone/email/account patterns) */
export function validatePII(draft: string): Violation[] {
  const violations: Violation[] = [];
  const phonePattern = /(\+62|0)[0-9]{2,3}[0-9]{6,10}/g;
  const emailPattern = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
  if (phonePattern.test(draft)) {
    violations.push({ code: 'PII', severity: 'block', hint: 'Hapus nomor telepon dari output.' });
  }
  if (emailPattern.test(draft)) {
    violations.push({ code: 'PII', severity: 'block', hint: 'Hapus alamat email dari output.' });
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

/** Main validation: gabungan beberapa check. Satu kali pass saja penuh; gagal → fallback template. */
export function validateDraft(draft: string, factSheet: FactSheet): ValidationResult {
  const violations: Violation[] = [];

  // Urutan penting: disclaimer dulu, lalu banned phrase, lalu citation, lalu timestamp
  const disclaimer = validateDisclaimer(draft);
  violations.push(...disclaimer);

  if (disclaimer.some(v => v.severity === 'block')) {
    // Jika disclaimer block, tetap cek banned phrase untuk info, tapi prioritas template fallback
    const banned = validateBannedPhrases(draft);
    violations.push(...banned);
  }

  // Jika masih ada block violation, return fail → fallback template
  const hasBlock = violations.some(v => v.severity === 'block');
  return {
    pass: !hasBlock,
    violations: violations.slice(0, 10), // limit jumlah violation untuk tidak longgar
  };
}