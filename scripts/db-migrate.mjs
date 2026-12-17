// Terapkan migrasi SQL D1 yang belum ada di tabel schema_migrations (idempotent).
// Usage: node scripts/db-migrate.mjs (--local|--remote) [--dry-run] [--database hydra]
// Auth remote: `npx wrangler login` atau CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID.
// Script hanya mencetak nama/versi migrasi; tidak pernah mencetak isi data atau secret.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const wranglerBin = resolve(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const migrationsDir = resolve(root, 'migrations');

function usage(message) {
  if (message) console.error(message);
  console.error(
    'Usage: node scripts/db-migrate.mjs (--local|--remote) [--dry-run] [--database hydra]',
  );
  process.exit(1);
}

function scrub(text) {
  return String(text ?? '')
    .replace(/https:\/\/\S*X-Amz-Signature=\S+/gi, '[signed-url-redacted]')
    .replace(/https:\/\/\S*cloudflarestorage\.com\S*/gi, '[signed-url-redacted]')
    .replace(/(CLOUDFLARE_API_TOKEN|TELEGRAM_BOT_TOKEN|GROQ_API_KEY|GEMINI_API_KEY)=\S+/gi, '$1=[redacted]');
}

const argv = process.argv.slice(2);
let target = '';
let dbName = process.env.D1_DATABASE_NAME || 'hydra';
let dryRun = false;
for (let i = 0; i < argv.length; i += 1) {
  const arg = argv[i];
  if (arg === '--local' || arg === '--remote') {
    target = arg;
  } else if (arg === '--dry-run') {
    dryRun = true;
  } else if (arg === '--database') {
    dbName = argv[i + 1] || '';
    i += 1;
  } else if (arg === '--help' || arg === '-h') {
    usage();
  } else {
    usage(`Argumen tidak dikenal: ${arg}`);
  }
}

if (!dbName) usage('Nama database kosong.');
if (!target) usage('Tentukan target eksplisit: --local atau --remote.');
if (!existsSync(wranglerBin)) usage('Wrangler tidak ditemukan; jalankan `npm install` terlebih dahulu.');
if (!existsSync(migrationsDir)) usage('Direktori migrations/ tidak ditemukan.');

const migrations = readdirSync(migrationsDir)
  .filter((name) => /^\d+_.*\.sql$/.test(name))
  .map((name) => ({
    name: name.replace(/\.sql$/, ''),
    version: Number.parseInt(name, 10),
    path: resolve(migrationsDir, name),
  }))
  .filter((item) => Number.isSafeInteger(item.version) && item.version > 0)
  .sort((a, b) => a.version - b.version || a.name.localeCompare(b.name));

if (migrations.length === 0) {
  console.error('Tidak ada file migrasi ditemukan.');
  process.exit(1);
}
const duplicateVersion = migrations.find(
  (item, index) => index > 0 && migrations[index - 1].version === item.version,
);
if (duplicateVersion) {
  console.error(`Versi migrasi duplikat: ${duplicateVersion.version}`);
  process.exit(1);
}

function runWrangler(args) {
  return spawnSync(process.execPath, [wranglerBin, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: process.env,
  });
}

function parseJsonOutput(stdout) {
  const text = String(stdout ?? '');
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

function queryAppliedVersions() {
  const result = runWrangler([
    'd1',
    'execute',
    dbName,
    target,
    '--json',
    '--yes',
    '--command',
    'SELECT version, name FROM schema_migrations ORDER BY version',
  ]);
  const combined = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  if (result.error) {
    console.error('Gagal menjalankan wrangler:', result.error.message);
    process.exit(1);
  }
  if (result.status !== 0) {
    // Database baru belum memiliki tabel schema_migrations.
    if (/no such table:\s*schema_migrations/i.test(combined)) {
      return { versions: new Set(), rows: [] };
    }
    const err = scrub(combined).trim();
    if (err) console.error(err.slice(0, 1200));
    console.error('Gagal membaca schema_migrations.');
    process.exit(1);
  }
  const parsed = parseJsonOutput(result.stdout);
  if (!Array.isArray(parsed)) {
    // Beberapa versi wrangler mengembalikan output tanpa JSON valid saat kosong.
    if (!combined.trim()) return { versions: new Set(), rows: [] };
    console.error('Output wrangler tidak dapat diparse sebagai JSON.');
    process.exit(1);
  }
  const rows = [];
  for (const entry of parsed) {
    const results = Array.isArray(entry?.results) ? entry.results : [];
    for (const row of results) {
      const version = Number(row?.version);
      if (Number.isSafeInteger(version)) {
        rows.push({ version, name: typeof row?.name === 'string' ? row.name : '' });
      }
    }
  }
  return { versions: new Set(rows.map((row) => row.version)), rows };
}

const initial = queryAppliedVersions();
const pending = migrations.filter((item) => !initial.versions.has(item.version));
const targetLabel = target === '--remote' ? 'remote' : 'local';

console.log(
  `Migrasi ${dbName} (${targetLabel}): ${migrations.length} total, ${initial.versions.size} tercatat di schema_migrations, ${pending.length} pending.`,
);

if (pending.length === 0) {
  console.log('Tidak ada migrasi pending; schema sudah terbaru.');
  process.exit(0);
}

for (const item of pending) {
  console.log(`- pending: ${String(item.version).padStart(4, '0')} ${item.name}`);
}

if (dryRun) {
  console.log(`Dry-run: ${pending.length} migrasi tidak dijalankan.`);
  process.exit(0);
}

for (const item of pending) {
  if (!existsSync(item.path) || statSync(item.path).size === 0) {
    console.error(`File migrasi kosong/tidak ada: ${item.name}`);
    process.exit(1);
  }
  console.log(`Menerapkan ${String(item.version).padStart(4, '0')} ${item.name}...`);
  const result = runWrangler([
    'd1',
    'execute',
    dbName,
    target,
    '--file',
    item.path,
    '--yes',
  ]);
  if (result.error) {
    console.error('Gagal menjalankan wrangler:', result.error.message);
    process.exit(1);
  }
  if (result.status !== 0) {
    const detail = scrub(`${result.stdout ?? ''}\n${result.stderr ?? ''}`).trim();
    if (detail) console.error(detail.slice(0, 1200));
    console.error(`Migrasi ${item.name} gagal (exit ${result.status ?? 1}).`);
    process.exit(result.status ?? 1);
  }
}

const after = queryAppliedVersions();
const missing = migrations.filter((item) => !after.versions.has(item.version));
if (missing.length > 0) {
  console.error(
    `Verifikasi gagal: schema_migrations belum memuat versi ${missing.map((m) => m.version).join(', ')}.`,
  );
  process.exit(1);
}
console.log(
  `Selesai: ${pending.length} migrasi diterapkan; schema_migrations memuat ${after.versions.size}/${migrations.length} versi.`,
);
