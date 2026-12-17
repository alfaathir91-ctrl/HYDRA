import type { Env } from '../types';

export interface ConfigIssue {
  key: string;
  message: string;
}

/**
 * Validasi konfigurasi minimum untuk memproses webhook.
 * Tidak pernah mengembalikan nilai secret, hanya nama key yang kurang.
 */
export function validateRuntimeConfig(env: Partial<Env>): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  if (!env.TELEGRAM_BOT_TOKEN) {
    issues.push({ key: 'TELEGRAM_BOT_TOKEN', message: 'Token bot Telegram belum diatur.' });
  }
  if (!env.TELEGRAM_WEBHOOK_SECRET && env.ALLOW_INSECURE_WEBHOOK !== '1') {
    issues.push({
      key: 'TELEGRAM_WEBHOOK_SECRET',
      message: 'Secret webhook belum diatur (fail-closed).',
    });
  }
  const owner = Number(env.OWNER_TELEGRAM_ID);
  if (!Number.isFinite(owner) || owner <= 0) {
    issues.push({ key: 'OWNER_TELEGRAM_ID', message: 'ID owner Telegram belum valid.' });
  }
  if (!env.DB) {
    issues.push({ key: 'DB', message: 'Binding D1 DB belum tersedia.' });
  }
  return issues;
}

export function isWebhookConfigured(env: Partial<Env>): boolean {
  return validateRuntimeConfig(env).length === 0;
}
