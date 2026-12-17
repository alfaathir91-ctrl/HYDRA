// Drill restore backup SQL D1 ke SQLite in-memory (node:sqlite) untuk verifikasi.
// Usage: node scripts/verify-backup.mjs [file.sql] [--database nama]
// Tanpa argumen: memakai file .sql terbaru di folder backups/.
// Hanya mencetak status/struktur; tidak pernah mencetak isi baris atau data sensitif.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function usage(message) {
  if (message) console.error(message);
  console.error('Usage: node scripts/verify-backup.mjs [file.sql]');
  process.exit(1);
}

const REQUIRED_TABLES = [
  'schema_migrations',
  'users',
  'user_permissions',
  'chats',
  'messages',
  'audit_log',
  'app_config',
  'market_cache',
  'model_health',
  'usage_daily',
  'rate_limits',
  'outbox',
  'funds',
  'fund_navs',
];

// Versi migrasi minimum yang harus tercatat di backup terbaru (dibaca dari migrations/).
function requiredMigrationVersions() {
  try {
    return readdirSync(resolve(root, 'migrations'))
      .map((name) => /^(\d+)_.*\.sql$/.exec(name))
      .filter(Boolean)
      .map((m) => Number.parseInt(m[1], 10))
      .filter((v) => Number.isSafeInteger(v) && v > 0)
      .sort((a, b) => a - b);
  } catch {
    return [];
  }
}

const args = process.argv.slice(2);
let sqlPath = '';
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === '--help' || arg === '-h') usage();
  else if (!arg.startsWith('-') && !sqlPath) sqlPath = arg;
  else usage(`Argumen tidak dikenal: ${arg}`);
}

if (!sqlPath) {
  const backupsDir = resolve(root, 'backups');
  if (existsSync(backupsDir)) {
    const candidates = readdirSync(backupsDir)
      .filter((name) => name.toLowerCase().endsWith('.sql'))
      .map((name) => resolve(backupsDir, name))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
    if (candidates.length > 0) sqlPath = candidates[0];
  }
}
if (!sqlPath) usage('File backup SQL tidak ditemukan (berikan path atau siapkan backups/*.sql).');

const filePath = resolve(sqlPath);
if (!existsSync(filePath)) usage(`File backup tidak ditemukan: ${filePath}`);
const { size } = statSync(filePath);
if (size === 0) {
  console.error('Backup kosong (0 bytes).');
  process.exit(1);
}

let sql;
try {
  sql = readFileSync(filePath, 'utf8');
} catch {
  console.error('Gagal membaca file backup.');
  process.exit(1);
}

const db = new DatabaseSync(':memory:');
try {
  // Beberapa dump D1 memuat transaksi/PRAGMA yang aman untuk restore SQLite.
  db.exec(sql);

  const integrity = db.prepare('PRAGMA integrity_check').get();
  const integrityValue = integrity ? Object.values(integrity)[0] : null;
  if (String(integrityValue).toLowerCase() !== 'ok') {
    console.error('integrity_check gagal pada hasil restore.');
    process.exit(1);
  }

  const fk = db.prepare('PRAGMA foreign_key_check').all();
  if (fk.length > 0) {
    console.error(`foreign_key_check menemukan ${fk.length} pelanggaran.`);
    process.exit(1);
  }

  const tables = new Set(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => String(row.name)),
  );
  const missing = REQUIRED_TABLES.filter((name) => !tables.has(name));
  if (missing.length > 0) {
    console.error(`Tabel wajib hilang dari backup: ${missing.join(', ')}`);
    process.exit(1);
  }

  const expectedVersions = requiredMigrationVersions();
  let appliedVersions = new Set();
  if (tables.has('schema_migrations')) {
    appliedVersions = new Set(
      db
        .prepare('SELECT version FROM schema_migrations')
        .all()
        .map((row) => Number(row.version))
        .filter((v) => Number.isSafeInteger(v)),
    );
  }
  const missingVersions = expectedVersions.filter((v) => !appliedVersions.has(v));
  if (missingVersions.length > 0) {
    console.error(
      `Backup belum memuat migrasi versi: ${missingVersions.join(', ')} (schema_migrations tertinggal).`,
    );
    process.exit(1);
  }

  console.log(`Backup OK: ${filePath} (${size} bytes).`);
  console.log(
    `Restore drill SQLite lulus: integrity_check=ok, foreign_key_check=0, ${REQUIRED_TABLES.length} tabel wajib ada, schema_migrations ${appliedVersions.size} versi.`,
  );
} catch (err) {
  console.error(
    `Restore drill gagal: ${err instanceof Error ? err.message.slice(0, 200) : 'unknown_error'}`,
  );
  process.exit(1);
} finally {
  try {
    db.close();
  } catch {
    // ignore
  }
}
