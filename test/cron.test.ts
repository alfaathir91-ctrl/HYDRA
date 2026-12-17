import { describe, expect, it } from 'vitest';
import type { Env } from '../src/types';
import type { LlmGateway } from '../src/llm/gateway';
import {
  CRON_ASSETS,
  CRON_HEALTH,
  CRON_PRUNE,
  CRON_REFRESH,
  jobForCron,
  runHealthChecks,
} from '../src/cron';
import { createFakeD1 } from './helpers/fake-d1';

function healthDb() {
  const rows = new Map<string, Record<string, unknown>>();
  const db = createFakeD1((sql, args) => {
    if (sql.includes('FROM model_health WHERE provider = ?1 AND model = ?2')) {
      return { first: rows.get(`${String(args[0])}:${String(args[1])}`) ?? null };
    }
    if (sql.startsWith('INSERT INTO model_health')) {
      const [provider, model, status, latency, error, checkedAt] = args as [
        string,
        string,
        string,
        number | null,
        string | null,
        string,
      ];
      rows.set(`${provider}:${model}`, {
        provider,
        model,
        status,
        latency_ms: latency,
        error,
        checked_at: checkedAt,
      });
      return { changes: 1 };
    }
    return {};
  });
  return { db, rows };
}

function controllableGateway(provider: 'groq' | 'gemini', model: string) {
  const state = { ok: true };
  const gateway: LlmGateway = {
    route: () => ({ provider, model }),
    async complete(route) {
      if (!state.ok) throw new Error('upstream down');
      return {
        text: 'OK',
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
        model: route.model,
      };
    },
  };
  return { gateway, state };
}

describe('cron', () => {
  it('maps every configured cron schedule to a distinct job', () => {
    expect(jobForCron(CRON_REFRESH)).toBe('refresh');
    expect(jobForCron('*/5 * * * *')).toBe('refresh');
    expect(jobForCron(CRON_ASSETS)).toBe('assets');
    expect(jobForCron('1-56/5 * * * *')).toBe('assets');
    expect(jobForCron(CRON_HEALTH)).toBe('health');
    expect(jobForCron(CRON_PRUNE)).toBe('prune');
  });

  it('records model health and only notifies the owner on status transitions', async () => {
    const { db, rows } = healthDb();
    const env = { DB: db } as unknown as Env;
    const fake = controllableGateway('groq', 'openai/gpt-oss-20b');
    const notifications: string[] = [];
    const notify = async (text: string) => {
      notifications.push(text);
    };

    fake.state.ok = false;
    const first = await runHealthChecks(env, { gateways: [fake.gateway], notify });
    expect(first[0]).toMatchObject({ provider: 'groq', status: 'failed', transition: true });
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toContain('gagal');
    expect(rows.get('groq:openai/gpt-oss-20b')?.status).toBe('failed');

    // Masih gagal: tidak spam notifikasi.
    const second = await runHealthChecks(env, { gateways: [fake.gateway], notify });
    expect(second[0]).toMatchObject({ status: 'failed', transition: false });
    expect(notifications).toHaveLength(1);

    // Pulih: kirim notifikasi pemulihan.
    fake.state.ok = true;
    const third = await runHealthChecks(env, { gateways: [fake.gateway], notify });
    expect(third[0]).toMatchObject({ status: 'ok', transition: true });
    expect(notifications).toHaveLength(2);
    expect(notifications[1]).toContain('pulih');
    expect(rows.get('groq:openai/gpt-oss-20b')?.status).toBe('ok');
  });
});
