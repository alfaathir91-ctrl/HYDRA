import { stripUnsafeChars } from './input';

export interface ParsedFundNav {
  date: string;
  nav: number;
}

export interface ParsedFundCsvRow {
  code: string;
  name?: string;
  fundType?: string;
  manager?: string;
  currency?: string;
  source?: string;
  navs: ParsedFundNav[];
}

export interface FundCsvParseResult {
  rows: ParsedFundCsvRow[];
  errors: string[];
}

const DATE_COLUMN = /^\d{4}-\d{2}-\d{2}$/;
const CODE_RE = /^[A-Z0-9._-]{2,24}$/;

/** Parse CSV sederhana dengan dukungan kutip ganda, newline di kutip, BOM, delimiter ; atau , */
export function parseCsv(text: string, delimiter?: ',' | ';'): string[][] {
  const input = text.replace(/^\uFEFF/, '');
  let sep: ',' | ';' = delimiter ?? ',';
  if (!delimiter) {
    const firstLine = input.split(/\r?\n/, 1)[0] ?? '';
    const commas = (firstLine.match(/,/g) ?? []).length;
    const semis = (firstLine.match(/;/g) ?? []).length;
    sep = semis > commas ? ';' : ',';
  }

  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === sep) {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && input[i + 1] === '\n') i += 1;
      row.push(field);
      field = '';
      if (row.some((cell) => cell.trim() !== '')) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  row.push(field);
  if (row.some((cell) => cell.trim() !== '')) rows.push(row);
  return rows;
}

function normalizeHeader(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, '_');
}

const HEADER_ALIASES: Record<string, string> = {
  code: 'code',
  kode: 'code',
  fund_code: 'code',
  name: 'name',
  nama: 'name',
  fund_name: 'name',
  nama_fund: 'name',
  fund_type: 'fund_type',
  type: 'fund_type',
  jenis: 'fund_type',
  jenis_reksa_dana: 'fund_type',
  kategori: 'fund_type',
  manager: 'manager',
  manajer: 'manager',
  manajer_investasi: 'manager',
  mi: 'manager',
  currency: 'currency',
  mata_uang: 'currency',
  source: 'source',
  sumber: 'source',
  date: 'date',
  tanggal: 'date',
  nav_date: 'date',
  nav: 'nav',
  nilai: 'nav',
  nilai_aktiva_bersih: 'nav',
  nab: 'nav',
};

function parseNavNumber(raw: string): number | null {
  let s = raw.trim().replace(/[\s\u00A0]/g, '').replace(/^Rp/i, '').replace(/^IDR/i, '');
  if (!s) return null;
  // Format Indonesia: 1.234,56 → 1234.56; format Inggris: 1,234.56 → 1234.56.
  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  if (lastDot >= 0 && lastComma >= 0) {
    if (lastComma > lastDot) {
      s = s.replace(/\./g, '').replace(',', '.');
    } else {
      s = s.replace(/,/g, '');
    }
  } else if (lastComma >= 0) {
    s = (s.match(/,/g) ?? []).length > 1 ? s.replace(/,/g, '') : s.replace(',', '.');
  }
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parseDateCell(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  let y: number, m: number, d: number;
  let match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(value);
  if (match) {
    y = Number(match[1]);
    m = Number(match[2]);
    d = Number(match[3]);
  } else {
    match = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(value);
    if (!match) return null;
    d = Number(match[1]);
    m = Number(match[2]);
    y = Number(match[3]);
  }
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const iso = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const check = new Date(`${iso}T00:00:00.000Z`);
  if (Number.isNaN(check.getTime()) || check.toISOString().slice(0, 10) !== iso) return null;
  return iso;
}

function cleanText(raw: string | undefined, max: number): string | undefined {
  if (raw === undefined) return undefined;
  const value = stripUnsafeChars(raw).replace(/\s+/g, ' ').slice(0, max);
  return value || undefined;
}

/**
 * Parser CSV NAV reksa dana. Mendukung dua bentuk:
 * 1. Panjang: kolom code,name,fund_type,manager,date,nav (satu baris per tanggal).
 * 2. Lebar: kolom code,name,fund_type,manager lalu kolom tanggal YYYY-MM-DD.
 */
export function parseFundCsv(text: string): FundCsvParseResult {
  const errors: string[] = [];
  const table = parseCsv(text);
  if (table.length < 2) {
    return { rows: [], errors: ['CSV kosong atau hanya berisi header.'] };
  }
  const headers = (table[0] ?? []).map(normalizeHeader);
  const mapped = headers.map((h) => HEADER_ALIASES[h] ?? (DATE_COLUMN.test(h) ? h : ''));
  const codeIdx = mapped.indexOf('code');
  if (codeIdx < 0) {
    return { rows: [], errors: ['Kolom "code" wajib ada di header CSV.'] };
  }
  const nameIdx = mapped.indexOf('name');
  const typeIdx = mapped.indexOf('fund_type');
  const managerIdx = mapped.indexOf('manager');
  const currencyIdx = mapped.indexOf('currency');
  const sourceIdx = mapped.indexOf('source');
  const dateIdx = mapped.indexOf('date');
  const navIdx = mapped.indexOf('nav');
  const dateColumns: Array<{ idx: number; date: string }> = mapped
    .map((value, idx) => ({ value, idx }))
    .filter((entry) => DATE_COLUMN.test(entry.value))
    .map((entry) => ({ idx: entry.idx, date: entry.value }));
  const isLong = dateIdx >= 0 && navIdx >= 0;
  if (!isLong && dateColumns.length === 0) {
    return {
      rows: [],
      errors: ['CSV harus punya kolom date+nav (format panjang) atau kolom tanggal YYYY-MM-DD (format lebar).'],
    };
  }

  const funds = new Map<string, ParsedFundCsvRow>();
  const seenNav = new Set<string>();

  for (let r = 1; r < table.length; r += 1) {
    const line = r + 1;
    const cells = table[r] ?? [];
    const cell = (idx: number): string => (idx >= 0 ? (cells[idx] ?? '') : '');
    const code = cleanText(cell(codeIdx), 24)?.toUpperCase() ?? '';
    if (!CODE_RE.test(code)) {
      errors.push(`Baris ${line}: kode reksa dana tidak valid.`);
      continue;
    }
    let fund = funds.get(code);
    if (!fund) {
      const name = cleanText(cell(nameIdx), 120);
      fund = { code, navs: [] };
      const fundType = cleanText(cell(typeIdx), 40);
      const manager = cleanText(cell(managerIdx), 80);
      const currency = cleanText(cell(currencyIdx), 8)?.toUpperCase();
      const source = cleanText(cell(sourceIdx), 80);
      if (name) fund.name = name;
      if (fundType) fund.fundType = fundType;
      if (manager) fund.manager = manager;
      if (currency) fund.currency = currency;
      if (source) fund.source = source;
      funds.set(code, fund);
    } else {
      // Lengkapi metadata jika baris berikutnya membawa nama/jenis/manajer.
      if (!fund.name) {
        const name = cleanText(cell(nameIdx), 120);
        if (name) fund.name = name;
      }
      if (!fund.fundType) {
        const fundType = cleanText(cell(typeIdx), 40);
        if (fundType) fund.fundType = fundType;
      }
      if (!fund.manager) {
        const manager = cleanText(cell(managerIdx), 80);
        if (manager) fund.manager = manager;
      }
      if (!fund.source) {
        const source = cleanText(cell(sourceIdx), 80);
        if (source) fund.source = source;
      }
    }

    if (isLong) {
      const date = parseDateCell(cell(dateIdx));
      const nav = parseNavNumber(cell(navIdx));
      if (!date) {
        errors.push(`Baris ${line}: tanggal NAV tidak valid (pakai YYYY-MM-DD atau DD/MM/YYYY).`);
        continue;
      }
      if (nav === null) {
        errors.push(`Baris ${line}: nilai NAV harus angka positif.`);
        continue;
      }
      const key = `${code}|${date}`;
      if (seenNav.has(key)) continue;
      seenNav.add(key);
      fund.navs.push({ date, nav });
    } else {
      let added = 0;
      for (const col of dateColumns) {
        const raw = cell(col.idx).trim();
        if (!raw || raw === '-' || raw === '0') continue;
        const nav = parseNavNumber(raw);
        if (nav === null) {
          errors.push(`Baris ${line}: NAV tanggal ${col.date} tidak valid.`);
          continue;
        }
        const key = `${code}|${col.date}`;
        if (seenNav.has(key)) continue;
        seenNav.add(key);
        fund.navs.push({ date: col.date, nav });
        added += 1;
      }
      void added;
    }
  }

  const rows = [...funds.values()]
    .filter((row) => {
      if (!row.name) {
        errors.push(`Kode ${row.code}: kolom name wajib diisi minimal sekali.`);
        return false;
      }
      if (row.navs.length === 0) {
        errors.push(`Kode ${row.code}: tidak ada data NAV.`);
        return false;
      }
      row.navs.sort((a, b) => a.date.localeCompare(b.date));
      return true;
    })
    .sort((a, b) => a.code.localeCompare(b.code));

  return { rows, errors };
}
