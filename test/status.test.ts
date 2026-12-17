import { describe, expect, it } from 'vitest';
import type { Env } from '../src/types';
import { buildStatusText } from '../src/status/status';
import { BUILD } from '../src/version';
import { createFakeD1 } from './helpers/fake-d1';
import { createMemoryD1 } from './helpers/sqlite-d1';

describe('status', () => {
  it('shows build, model health, cache, usage, and outbox without leaking keys', async () => {
    const db = createFakeD1((sql) => {
      if (sql.includes('FROM model_health ORDER BY')) {
        return {
          results: [
            {
              provider: 'groq',
              model: 'test-groq-model',
              status: 'failed',
              latency_ms: 512,
              error: 'Groq 503: upstream down',
              checked_at: '2026-12-17T03:00:00.000Z',
            },
          ],
        };
      }
      if (sql.includes('COUNT(*) AS total')) {
        return {
          first: { total: 5, fresh: 3, last_fetched_at: '2026-12-17T03:05:00.000Z' },
        };
      }
      if (sql.includes('FROM usage_daily')) {
        return {
          results: [
            { kind: 'discuss', total: 2 },
            { kind: 'deep', total: 1 },
          ],
        };
      }
      if (sql.includes('COUNT(*) AS pending')) {
        return { first: { pending: 4 } };
      }
      return {};
    });
    const env = {
      DB: db,
      GROQ_API_KEY: 'sk-super-secret-value',
      GROQ_MODEL: 'test-groq-model',
      GEMINI_API_KEY: 'gemini-super-secret-value',
    } as unknown as Env;

    const text = await buildStatusText(env);

    expect(text).toContain(BUILD);
    expect(text).toContain('test-groq-model');
    expect(text).toContain('gagal');
    expect(text).toContain('Cache: 5 entri (3 segar)');
    expect(text).toContain('/discuss 2×');
    expect(text).toContain('/deep 1×');
    expect(text).toContain('Outbox menunggu kirim ulang: 4');
    expect(text).toContain('Batas: riset informasi, bukan nasihat keuangan.');
    expect(text).not.toContain('sk-super-secret-value');
    expect(text).not.toContain('gemini-super-secret-value');
  });

  it('shows killswitch, quota caps, cron runs, and circuit breaker state', async () => {
    const { db } = createMemoryD1();
    const env = {
      DB: db,
      DISCUSS_DAILY_CAP: '50',
      DEEP_DAILY_CAP: '7',
      LLM_GLOBAL_DAILY_CALLS: '80',
    } as unknown as Env;

    await db
      .prepare(
        "INSERT INTO app_config (key, value, updated_by, updated_at) VALUES ('killswitch', 'on', 'test', '2026-12-17T03:00:00.000Z') ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run();
    await db
      .prepare(
        "INSERT INTO app_config (key, value, updated_by, updated_at) VALUES ('cron_last_prune', ?1, 'cron', '2026-12-17T19:00:00.000Z') ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .bind(JSON.stringify({ at: '2026-12-17T19:00:00.000Z', ok: true, ms: 42 }))
      .run();
    await db
      .prepare("INSERT INTO usage_daily (day, user_id, kind, count) VALUES (?1, 'global', 'llm_call', 5)")
      .bind(new Date().toISOString().slice(0, 10))
      .run();

    const text = await buildStatusText(env);
    expect(text).toContain('Killswitch: <b>ON</b>');
    expect(text).toContain('/discuss 0×/50');
    expect(text).toContain('/deep 0×/7');
    expect(text).toContain('LLM global 5×/80');
    expect(text).toContain('prune: ok 42ms');
    expect(text).toContain('refresh: belum');
    expect(text).toContain('Circuit breaker: semua normal');
  });
});
