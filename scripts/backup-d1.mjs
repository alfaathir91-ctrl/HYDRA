// Export D1 database ke file SQL untuk backup.
// Usage: node scripts/backup-d1.mjs [output.sql]
// Auth: `npx wrangler login` (lokal) atau CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID (CI).
// File backup memuat data privat (metadata pelanggan/audit) — jangan commit/print isinya.
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dbName = process.env.D1_DATABASE_NAME || 'hydra';
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const output = resolve(process.argv[2] || `backups/${dbName}-${stamp}.sql`);
const wranglerBin = resolve(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');

if (!existsSync(wranglerBin)) {
  console.error('Wrangler tidak ditemukan; jalankan `npm install` terlebih dahulu.');
  process.exit(1);
}

mkdirSync(dirname(output), { recursive: true });

const result = spawnSync(
  process.execPath,
  [wranglerBin, 'd1', 'export', dbName, '--remote', '--skip-confirmation', '--output', output],
  { cwd: root, encoding: 'utf8', env: process.env },
);

// Jangan pernah mencetak signed download URL (berisi kredensial sementara).
function scrub(text) {
  return String(text ?? '')
    .replace(/https:\/\/\S*X-Amz-Signature=\S+/gi, '[signed-url-redacted]')
    .replace(/https:\/\/\S*cloudflarestorage\.com\S*/gi, '[signed-url-redacted]');
}
if (result.stdout) process.stdout.write(scrub(result.stdout));
if (result.stderr) process.stderr.write(scrub(result.stderr));

if (result.error) {
  console.error('Gagal menjalankan wrangler:', result.error.message);
  process.exit(1);
}
if (result.status !== 0) {
  process.exit(result.status ?? 1);
}
if (!existsSync(output) || statSync(output).size === 0) {
  console.error('Backup kosong atau tidak terbentuk.');
  process.exit(1);
}

const { size } = statSync(output);
console.log(`Backup D1 selesai: ${output} (${size} bytes)`);
