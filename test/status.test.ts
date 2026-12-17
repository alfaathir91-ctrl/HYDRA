import { describe, expect, it } from 'vitest';
import type { Env } from '../src/types';
import { buildStatusText } from '../src/status/status';
import { BUILD } from '../src/version';
import { createFakeD1 } from './helpers/fake-d1';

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
});
