import type { Env } from '../types';
import { BUILD } from '../version';
import { listModelHealth, type ModelHealthRow } from '../db/repositories/model-health';
import { getCacheStats } from '../cache/store';
import { countOutboxPending, getUsageSummary } from '../db/repositories/ops';
import { formatWib } from '../format/display';
import { escapeHtml } from '../telegram/format';

interface ConfiguredModel {
  provider: 'groq' | 'gemini';
  label: string;
  model: string;
}

function configuredModels(env: Env): ConfiguredModel[] {
  const models: ConfiguredModel[] = [];
  if (env.GROQ_API_KEY) {
    models.push({
      provider: 'groq',
      label: 'Groq',
      model: env.GROQ_MODEL ?? 'openai/gpt-oss-20b',
    });
  }
  if (env.GEMINI_API_KEY) {
    models.push({
      provider: 'gemini',
      label: 'Gemini',
      model: env.GEMINI_MODEL ?? 'gemini-flash-lite-latest',
    });
  }
  return models;
}

function healthLine(
  entry: ConfiguredModel,
  row: ModelHealthRow | undefined,
): string {
  const head = `${entry.label} <b>${escapeHtml(entry.model)}</b>`;
  if (!row) return `• ⏳ ${head} — belum dicek (cron tiap 15 menit)`;
  const when = escapeHtml(formatWib(row.checked_at));
  if (row.status === 'ok') {
    const latency = typeof row.latency_ms === 'number' ? `${row.latency_ms}ms · ` : '';
    return `• ✅ ${head} — ${latency}${when}`;
  }
  const detail = row.error ? `: ${escapeHtml(row.error.slice(0, 120))}` : '';
  return `• ❌ ${head} — gagal${detail} · ${when}`;
}

/** Teks /status (owner): model, kesehatan, cache, kuota, outbox. Tanpa secret. */
export async function buildStatusText(env: Env): Promise<string> {
  const [rows, cache, usage, outboxPending] = await Promise.all([
    listModelHealth(env.DB),
    getCacheStats(env.DB),
    getUsageSummary(env.DB),
    countOutboxPending(env.DB),
  ]);

  const healthByModel = new Map<string, ModelHealthRow>();
  for (const row of rows) healthByModel.set(`${row.provider}:${row.model}`, row);

  const models = configuredModels(env);
  const lines: string[] = [
    `🩺 <b>Status HYDRA</b> · build ${escapeHtml(BUILD)}`,
    `🕒 ${escapeHtml(formatWib(new Date().toISOString()))}`,
    '━━━━━━━━━━━━━━━━━━━━',
  ];

  if (models.length === 0) {
    lines.push('🤖 Model: belum dikonfigurasi (butuh GROQ_API_KEY atau GEMINI_API_KEY).');
  } else {
    lines.push('🤖 <b>Model LLM</b>');
    for (const entry of models) {
      lines.push(healthLine(entry, healthByModel.get(`${entry.provider}:${entry.model}`)));
    }
  }

  const discussCount = usage.discuss ?? 0;
  const deepCount = usage.deep ?? 0;
  const lastFetched = cache.lastFetchedAt
    ? escapeHtml(formatWib(cache.lastFetchedAt))
    : 'belum ada';
  lines.push('━━━━━━━━━━━━━━━━━━━━');
  lines.push(
    `💾 Cache: ${cache.total} entri (${cache.fresh} segar) · terakhir diambil ${lastFetched}`,
  );
  lines.push(`📊 Pemakaian hari ini: /discuss ${discussCount}× · /deep ${deepCount}×`);
  lines.push(`📬 Outbox menunggu kirim ulang: ${outboxPending}`);
  lines.push('⏱ Cron: cache+outbox tiap 5 mnt · health tiap 15 mnt · prune 02:00 WIB');
  lines.push('━━━━━━━━━━━━━━━━━━━━');
  lines.push('Batas: riset informasi, bukan nasihat keuangan.');
  return lines.join('\n');
}
