import type { Env } from '../types';
import { BUILD } from '../version';
import { listModelHealth, type ModelHealthRow } from '../db/repositories/model-health';
import { getCacheStats } from '../cache/store';
import { countOutboxPending, getUsageSummary } from '../db/repositories/ops';
import { isKillswitchOn } from '../db/repositories/config';
import { resolveBudgetCaps } from '../lib/budget';
import { CRON_JOBS, getCronRuns, type CronJob, type CronRunRecord } from '../cron';
import { listCircuitBreakers } from '../providers/http';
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

function cronLastRunLine(runs: Partial<Record<CronJob, CronRunRecord>>): string {
  const parts = CRON_JOBS.map((job) => {
    const run = runs[job];
    if (!run) return `${job}: belum`;
    const status = run.ok ? `ok ${run.ms}ms` : 'gagal';
    return `${job}: ${status} ${formatWib(run.at)}`;
  });
  return `⏱ Cron terakhir: ${parts.join(' · ')}`;
}

/** Teks /status (owner): model, kesehatan, cache, kuota, outbox, cron, killswitch, circuit. Tanpa secret. */
export async function buildStatusText(env: Env): Promise<string> {
  const [rows, cache, usage, outboxPending, caps, killswitch, cronRuns] = await Promise.all([
    listModelHealth(env.DB),
    getCacheStats(env.DB),
    getUsageSummary(env.DB),
    countOutboxPending(env.DB),
    resolveBudgetCaps(env),
    isKillswitchOn(env.DB).catch(() => false),
    getCronRuns(env.DB),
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
  const globalCount = usage.llm_call ?? 0;
  const lastFetched = cache.lastFetchedAt
    ? escapeHtml(formatWib(cache.lastFetchedAt))
    : 'belum ada';
  lines.push('━━━━━━━━━━━━━━━━━━━━');
  lines.push(
    `💾 Cache: ${cache.total} entri (${cache.fresh} segar) · terakhir diambil ${lastFetched}`,
  );
  lines.push(
    `📊 Pemakaian hari ini: /discuss ${discussCount}×/${caps.discussDaily} · /deep ${deepCount}×/${caps.deepDaily} · LLM global ${globalCount}×/${caps.globalLlmDaily}`,
  );
  lines.push(`📬 Outbox menunggu kirim ulang: ${outboxPending}`);
  lines.push(
    killswitch
      ? '🛑 Killswitch: <b>ON</b> (non-owner ditolak)'
      : '✅ Killswitch: <b>OFF</b>',
  );
  lines.push('⏱ Jadwal cron: cache+outbox tiap 5 mnt · aset offset 1 mnt · health tiap 15 mnt · prune 02:00 WIB');
  lines.push(escapeHtml(cronLastRunLine(cronRuns)));
  const circuits = listCircuitBreakers();
  if (circuits.length > 0) {
    const open = circuits.filter((c) => c.open);
    lines.push(
      `🔌 Circuit breaker: ${open.length > 0 ? `TERBUKA ${open.map((c) => `${escapeHtml(c.provider)} (${c.retryAfterSeconds}s)`).join(', ')}` : `tertutup (${circuits.length} provider dipantau)`}`,
    );
  } else {
    lines.push('🔌 Circuit breaker: semua normal');
  }
  lines.push('━━━━━━━━━━━━━━━━━━━━');
  lines.push('Batas: riset informasi, bukan nasihat keuangan.');
  return lines.join('\n');
}
