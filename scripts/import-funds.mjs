// Impor data reksa dana (master + NAV harian) dari CSV ke D1.
// Usage: node scripts/import-funds.mjs <file.csv> (--local|--remote) [--database hydra] [--dry-run] [--skip-invalid]
// Format CSV:
//   panjang: code,name,fund_type,manager,date,nav
//   lebar  : code,name,fund_type,manager,2026-12-01,2026-12-02,...
// File SQL sementara berisi data publik; tidak pernah mencetak isi baris CSV.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseFundCsv } from '../src/lib/fund-csv.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const wranglerBin = resolve(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');

function usage(message) {
  if (message) console.error(message);
  console.error(
    'Usage: node scripts/import-funds.mjs <file.csv> (--local|--remote) [--database hydra] [--dry-run] [--skip-invalid]',
  );
  process.exit(1);
}

const args = process.argv.slice(2);
let csvPath = '';
let target = '';
let dbName = process.env.D1_DATABASE_NAME || 'hydra';
let dryRun = false;
let skipInvalid = false;
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === '--local' || arg === '--remote') {
    target = arg;
  } else if (arg === '--database') {
    dbName = args[i + 1] || '';
    i += 1;
  } else if (arg === '--dry-run') {
    dryRun = true;
  } else if (arg === '--skip-invalid') {
    skipInvalid = true;
  } else if (arg === '--help' || arg === '-h') {
    usage();
  } else if (!arg.startsWith('-') && !csvPath) {
    csvPath = arg;
  } else {
    usage(`Argumen tidak dikenal: ${arg}`);
  }
}

if (!csvPath) usage('Path CSV wajib diisi.');
if (!dbName) usage('Nama database kosong.');
if (!dryRun && !target) usage('Tentukan target eksplisit: --local atau --remote.');
if (!existsSync(csvPath)) usage(`File CSV tidak ditemukan: ${csvPath}`);
if (!dryRun && !existsSync(wranglerBin)) usage('Wrangler tidak ditemukan; jalankan `npm install`.');

let text;
try {
  text = readFileSync(resolve(csvPath), 'utf8');
} catch {
  usage('Gagal membaca file CSV.');
}

const { rows, errors } = parseFundCsv(text);
if (errors.length > 0) {
  for (const err of errors.slice(0, 10)) console.error(`CSV: ${err}`);
  if (errors.length > 10) console.error(`CSV: ... dan ${errors.length - 10} kesalahan lain.`);
  if (!skipInvalid) {
    console.error('Impor dibatalkan karena ada baris tidak valid (gunakan --skip-invalid untuk mengimpor baris valid saja).');
    process.exit(1);
  }
}
if (rows.length === 0) {
  console.error('Tidak ada data reksa dana valid untuk diimpor.');
  process.exit(1);
}

const sqlString = (value) => `'${String(value).replace(/'/g, "''")}'`;
const sourceDefault = `Impor CSV: ${basename(csvPath).slice(0, 60)}`;
const now = new Date().toISOString();
const navCount = rows.reduce((sum, row) => sum + row.navs.length, 0);
const lines = ['BEGIN TRANSACTION;'];

for (const row of rows) {
  const name = row.name || row.code;
  const fundType = row.fundType || null;
  const manager = row.manager || null;
  const currency = row.currency || 'IDR';
  const source = row.source || sourceDefault;
  lines.push(
    `INSERT INTO funds (code, name, fund_type, manager, currency, source, updated_at) VALUES (${[
      sqlString(row.code),
      sqlString(name),
      fundType === null ? 'NULL' : sqlString(fundType),
      manager === null ? 'NULL' : sqlString(manager),
      sqlString(currency),
      sqlString(source),
      sqlString(now),
    ].join(', ')}) ON CONFLICT(code) DO UPDATE SET name = excluded.name, fund_type = COALESCE(excluded.fund_type, funds.fund_type), manager = COALESCE(excluded.manager, funds.manager), currency = excluded.currency, source = excluded.source, updated_at = excluded.updated_at;`,
  );
  for (const nav of row.navs) {
    lines.push(
      `INSERT INTO fund_navs (code, nav_date, nav, created_at) VALUES (${[
        sqlString(row.code),
        sqlString(nav.date),
        String(nav.nav),
        sqlString(now),
      ].join(', ')}) ON CONFLICT(code, nav_date) DO UPDATE SET nav = excluded.nav;`,
    );
  }
}
lines.push('COMMIT;');
const sql = lines.join('\n');

console.log(
  `CSV valid: ${rows.length} reksa dana, ${navCount} baris NAV${errors.length ? ` (${errors.length} baris dilewati)` : ''}.`,
);

if (dryRun) {
  console.log('Dry-run: SQL tidak dijalankan.');
  process.exit(0);
}

const workDir = mkdtempSync(join(tmpdir(), 'hydra-funds-'));
const sqlFile = join(workDir, 'import.sql');
try {
  writeFileSync(sqlFile, sql, 'utf8');
  const result = spawnSync(
    process.execPath,
    [
      wranglerBin,
      'd1',
      'execute',
      dbName,
      target,
      '--file',
      sqlFile,
      '--yes',
    ],
    { cwd: root, encoding: 'utf8', env: process.env },
  );
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error) {
    console.error('Gagal menjalankan wrangler:', result.error.message);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
  console.log(`Impor reksa dana selesai ke D1 ${dbName} (${target.slice(2)}).`);
} finally {
  rmSync(workDir, { recursive: true, force: true });
}
