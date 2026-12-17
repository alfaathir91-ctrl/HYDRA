// Registers the Telegram webhook and command menu. Reads env vars first,
// falling back to values in .dev.vars (never prints secrets).
// Usage: node scripts/set-webhook.mjs https://<worker>.<subdomain>.workers.dev
import { readFileSync } from 'node:fs';

function loadDevVars() {
  try {
    const text = readFileSync(new URL('../.dev.vars', import.meta.url), 'utf8');
    const out = {};
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      const value = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
      out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

const devVars = loadDevVars();
const token = process.env.TELEGRAM_BOT_TOKEN || devVars.TELEGRAM_BOT_TOKEN;
const secret = process.env.TELEGRAM_WEBHOOK_SECRET || devVars.TELEGRAM_WEBHOOK_SECRET;
const baseUrl = (process.argv[2] || process.env.WORKER_URL || 'https://hydra.alfaathir91.workers.dev').replace(/\/+$/, '');
const url = process.env.WEBHOOK_URL || `${baseUrl}/webhook/telegram`;

if (!token || !secret) {
  console.error('TELEGRAM_BOT_TOKEN / TELEGRAM_WEBHOOK_SECRET tidak ditemukan (env atau .dev.vars).');
  process.exit(1);
}

const api = (method) => `https://api.telegram.org/bot${token}/${method}`;

const webhookRes = await fetch(api('setWebhook'), {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    url,
    secret_token: secret,
    allowed_updates: ['message'],
    drop_pending_updates: true,
  }),
});
const webhookJson = await webhookRes.json();
console.log('setWebhook:', webhookJson.ok, webhookJson.description ?? '');

const commands = [
  { command: 'start', description: 'Mulai bot dan lihat daftar perintah' },
  { command: 'help', description: 'Bantuan dan contoh perintah' },
  { command: 'whoami', description: 'Info akun dan izin' },
  { command: 'research', description: 'Riset aset apa pun: /research kaspa' },
  { command: 'news', description: 'Berita topik apa pun: /news saham di amerika' },
  { command: 'ta', description: 'Analisis teknikal aset: /ta BBCA.JK' },
  { command: 'discuss', description: 'Diskusi cepat berbasis data: /discuss pertanyaan' },
  { command: 'deep', description: 'Analisis mendalam async: /deep pertanyaan' },
  { command: 'status', description: 'Status bot, model, dan cache (owner)' },
];

const cmdRes = await fetch(api('setMyCommands'), {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ commands }),
});
const cmdJson = await cmdRes.json();
console.log('setMyCommands:', cmdJson.ok, cmdJson.description ?? '');

const getRes = await fetch(api('getMyCommands'));
const getJson = await getRes.json();
console.log(
  'menu:',
  Array.isArray(getJson.result)
    ? getJson.result.map((c) => `${c.command} - ${c.description}`).join('\n')
    : getJson.description ?? 'unavailable',
);

const infoRes = await fetch(api('getWebhookInfo'));
const infoJson = await infoRes.json();
const info = infoJson.result ?? {};
console.log('webhook url:', info.url ?? '', '| pending:', info.pending_update_count ?? '?', '| last_error:', info.last_error_message ?? '-');

if (!webhookJson.ok || !cmdJson.ok || info.url !== url) process.exit(1);
