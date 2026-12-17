import type { Env } from './types';
import type { LlmGateway } from './llm/gateway';
import { GeminiGateway, GroqGateway } from './llm/gateway';
import { recordModelHealth, type ModelHealthRow } from './db/repositories/model-health';
import { drainOutbox, pruneOperationalData } from './db/repositories/ops';
import { getConfigs, setConfig } from './db/repositories/config';
import { nowIso } from './lib/time';
import {
  DISCUSS_PREWARM_ASSETS,
  DISCUSS_PREWARM_MARKET,
  refreshDiscussCaches,
} from './skills/discuss-grounding';
import { TelegramClient } from './telegram/client';
import { escapeHtml } from './telegram/format';
import { log } from './lib/logger';

/** Jadwal Cron (UTC); harus sama dengan triggers.crons di wrangler.jsonc. */
export const CRON_REFRESH = '*/5 * * * *';
export const CRON_ASSETS = '1-56/5 * * * *'; // offset 1 menit agar beban CPU terpisah
export const CRON_HEALTH = '*/15 * * * *';
export const CRON_PRUNE = '0 19 * * *'; // 02:00 WIB

export type CronJob = 'refresh' | 'assets' | 'health' | 'prune';

export const CRON_JOBS: readonly CronJob[] = ['refresh', 'assets', 'health', 'prune'];

export interface CronRunRecord {
  at: string;
  ok: boolean;
  ms: number;
  error?: string;
}

export function cronRunKey(job: CronJob): string {
  return `cron_last_${job}`;
}

/** Simpan status eksekusi cron terakhir per job di app_config (best-effort). */
export async function recordCronRun(
  db: D1Database | undefined,
  job: CronJob,
  record: CronRunRecord,
): Promise<void> {
  if (!db) return;
  try {
    await setConfig(db, cronRunKey(job), JSON.stringify(record), 'cron');
  } catch {
    // Observability tidak boleh menggagalkan cron.
  }
}

/** Baca status eksekusi cron terakhir per job untuk /status. */
export async function getCronRuns(
  db: D1Database | undefined,
): Promise<Partial<Record<CronJob, CronRunRecord>>> {
  const out: Partial<Record<CronJob, CronRunRecord>> = {};
  if (!db) return out;
  try {
    const raw = await getConfigs(
      db,
      CRON_JOBS.map((job) => cronRunKey(job)),
    );
    for (const job of CRON_JOBS) {
      const value = raw[cronRunKey(job)];
      if (!value) continue;
      try {
        const parsed = JSON.parse(value) as Partial<CronRunRecord>;
        if (
          parsed &&
          typeof parsed.at === 'string' &&
          typeof parsed.ok === 'boolean' &&
          typeof parsed.ms === 'number'
        ) {
          out[job] = {
            at: parsed.at,
            ok: parsed.ok,
            ms: parsed.ms,
            ...(typeof parsed.error === 'string' ? { error: parsed.error.slice(0, 200) } : {}),
          };
        }
      } catch {
        // Abaikan nilai korup.
      }
    }
  } catch {
    // Abaikan kegagalan baca.
  }
  return out;
}

export function jobForCron(cron: string): CronJob {
  if (cron === CRON_HEALTH) return 'health';
  if (cron === CRON_PRUNE) return 'prune';
  if (cron === CRON_ASSETS) return 'assets';
  return 'refresh';
}

export interface HealthCheckResult {
  provider: string;
  model: string;
  status: 'ok' | 'failed';
  latencyMs: number;
  error?: string;
  transition: boolean;
}

export interface HealthCheckOptions {
  /** Untuk unit test: daftar gateway pengganti env. */
  gateways?: LlmGateway[];
  /** Untuk unit test: penangkap notifikasi owner. */
  notify?: (text: string) => Promise<unknown>;
}

function defaultHealthGateways(env: Env): LlmGateway[] {
  const timeoutMs = 5000;
  const gateways: LlmGateway[] = [];
  if (env.GROQ_API_KEY) {
    gateways.push(
      new GroqGateway(env.GROQ_API_KEY, env.GROQ_MODEL ?? 'openai/gpt-oss-20b', {
        timeoutMs,
        reasoningEffort: 'low',
      }),
    );
  }
  if (env.GEMINI_API_KEY) {
    gateways.push(
      new GeminiGateway(env.GEMINI_API_KEY, env.GEMINI_MODEL ?? 'gemini-flash-lite-latest', {
        timeoutMs,
      }),
    );
  }
  return gateways;
}

async function notifyOwner(env: Env, text: string): Promise<void> {
  const ownerId = Number(env.OWNER_TELEGRAM_ID);
  if (!Number.isFinite(ownerId) || ownerId <= 0 || !env.TELEGRAM_BOT_TOKEN) return;
  const telegram = new TelegramClient(env);
  const sent = await telegram.sendMessage(ownerId, text, { parseMode: 'HTML' });
  if (!sent.ok) {
    log('warn', 'cron.health_notify_failed', { error: sent.error ?? 'send_failed' });
  }
}

/**
 * Cek kesehatan model LLM (Groq/Gemini) dengan prompt super singkat.
 * Simpan ke model_health dan kirim alert ke owner HANYA saat status berubah
 * (ok→gagal, gagal→pulih, atau kegagalan pertama).
 */
export async function runHealthChecks(
  env: Env,
  opts: HealthCheckOptions = {},
): Promise<HealthCheckResult[]> {
  const gateways = opts.gateways ?? defaultHealthGateways(env);
  const notify = opts.notify ?? ((text: string) => notifyOwner(env, text));
  const results: HealthCheckResult[] = [];

  for (const gateway of gateways) {
    const route = gateway.route('synthesis');
    const start = Date.now();
    let status: 'ok' | 'failed' = 'ok';
    let error: string | undefined;
    try {
      await gateway.complete(route, {
        messages: [
          { role: 'system', content: 'Health check. Balas hanya: OK' },
          { role: 'user', content: 'ping' },
        ],
        maxTokens: 32,
        temperature: 0,
      });
    } catch (err) {
      status = 'failed';
      error = (err instanceof Error ? err.message : 'unknown_error').replace(/\s+/g, ' ').slice(0, 200);
    }
    const latencyMs = Date.now() - start;

    let previous: ModelHealthRow | null = null;
    try {
      previous = await recordModelHealth(env.DB, {
        provider: route.provider,
        model: route.model,
        status,
        latency_ms: latencyMs,
        error: error ?? null,
      });
    } catch {
      // Pencatatan health tidak boleh menggagalkan cron.
    }

    const transition =
      (status === 'failed' && previous?.status !== 'failed') ||
      (status === 'ok' && previous?.status === 'failed');
    results.push({
      provider: route.provider,
      model: route.model,
      status,
      latencyMs,
      error,
      transition,
    });

    if (transition) {
      const label = route.provider === 'groq' ? 'Groq' : 'Gemini';
      const text =
        status === 'failed'
          ? `⚠️ Health check <b>${label}</b> (${escapeHtml(route.model)}) gagal: ${escapeHtml(error ?? 'unknown')}`
          : `✅ Model <b>${label}</b> (${escapeHtml(route.model)}) pulih — ${latencyMs}ms`;
      try {
        await notify(text);
      } catch (err) {
        log('warn', 'cron.health_notify_failed', {
          error: err instanceof Error ? err.message.slice(0, 120) : 'unknown',
        });
      }
    }
  }
  return results;
}

/** Segarkan cache fact sheet market (crypto_market/market_overview) + kirim ulang outbox. */
export async function runRefreshJob(
  env: Env,
): Promise<{ refreshed: string[]; failed: string[]; outbox: { sent: number; retried: number; failed: number } }> {
  const refresh = await refreshDiscussCaches(env, DISCUSS_PREWARM_MARKET);
  let outbox = { sent: 0, retried: 0, failed: 0 };
  try {
    const telegram = new TelegramClient(env);
    outbox = await drainOutbox(
      env.DB,
      (chatId, payload) => telegram.sendMessage(chatId, payload, { parseMode: 'HTML' }),
      10,
    );
  } catch {
    // Outbox dicoba lagi di siklus cron berikutnya.
  }
  log('info', 'cron.refresh', {
    refreshed: refresh.refreshed.length,
    failed: refresh.failed.length,
    outbox_sent: outbox.sent,
    outbox_retried: outbox.retried,
    outbox_failed: outbox.failed,
  });
  return { ...refresh, outbox };
}

/** Segarkan cache fact sheet aset populer (terpisah dari job market agar CPU ringan). */
export async function runAssetRefreshJob(
  env: Env,
): Promise<{ refreshed: string[]; failed: string[] }> {
  const refresh = await refreshDiscussCaches(env, DISCUSS_PREWARM_ASSETS);
  log('info', 'cron.assets', {
    refreshed: refresh.refreshed.length,
    failed: refresh.failed.length,
  });
  return refresh;
}

/** Entry point scheduled handler Cloudflare Workers. */
export async function runScheduled(env: Env, cron: string): Promise<void> {
  const job = jobForCron(cron);
  const t0 = Date.now();
  let error: string | undefined;
  try {
    if (job === 'health') {
      const results = await runHealthChecks(env);
      log('info', 'cron.health', {
        checked: results.length,
        failed: results.filter((r) => r.status === 'failed').length,
        ms: Date.now() - t0,
      });
    } else if (job === 'prune') {
      await pruneOperationalData(env.DB);
      log('info', 'cron.prune', { ms: Date.now() - t0 });
    } else if (job === 'assets') {
      await runAssetRefreshJob(env);
    } else {
      await runRefreshJob(env);
    }
  } catch (err) {
    error = err instanceof Error ? err.message.slice(0, 200) : 'unknown';
    log('error', 'cron.failed', {
      job,
      error,
      ms: Date.now() - t0,
    });
  }
  await recordCronRun(env.DB, job, {
    at: nowIso(),
    ok: !error,
    ms: Date.now() - t0,
    ...(error ? { error } : {}),
  });
}
