import { describe, expect, it } from 'vitest';
import type { Env } from '../src/types';
import { app } from '../src/index';
import { createFakeD1 } from './helpers/fake-d1';

const baseEnv = (overrides: Partial<Env> = {}): Env =>
  ({
    DB: createFakeD1(() => ({})),
    TELEGRAM_BOT_TOKEN: 'test-token',
    TELEGRAM_WEBHOOK_SECRET: 'valid_secret',
    OWNER_TELEGRAM_ID: '1001',
    ...overrides,
  }) as Env;

describe('GET /health', () => {
  it('returns service metadata', async () => {
    const res = await app.request('/health');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.service).toBe('hydra');
    expect(typeof body.build).toBe('string');
  });
});

describe('POST /webhook/telegram', () => {
  it('fails closed when webhook secret is not configured', async () => {
    const env = baseEnv({ TELEGRAM_WEBHOOK_SECRET: '' });
    const res = await app.request(
      '/webhook/telegram',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      },
      env,
    );
    expect(res.status).toBe(503);
  });

  it('accepts valid secret and ignores non-message updates', async () => {
    const env = baseEnv();
    const res = await app.request(
      '/webhook/telegram',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-telegram-bot-api-secret-token': 'valid_secret',
        },
        body: '{}',
      },
      env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, ignored: true });
  });

  it('rejects wrong or missing secret with 401', async () => {
    const env = baseEnv();
    for (const token of [undefined, 'wrong_secret']) {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (token) headers['x-telegram-bot-api-secret-token'] = token;
      const res = await app.request(
        '/webhook/telegram',
        { method: 'POST', headers, body: '{}' },
        env,
      );
      expect(res.status).toBe(401);
    }
  });

  it('rejects unsupported content-type, invalid JSON, and oversized payloads', async () => {
    const env = baseEnv();
    const auth = { 'x-telegram-bot-api-secret-token': 'valid_secret' };

    const wrongType = await app.request(
      '/webhook/telegram',
      { method: 'POST', headers: { ...auth, 'content-type': 'text/plain' }, body: '{}' },
      env,
    );
    expect(wrongType.status).toBe(415);

    const badJson = await app.request(
      '/webhook/telegram',
      { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: 'not json' },
      env,
    );
    expect(badJson.status).toBe(400);

    const tooLarge = await app.request(
      '/webhook/telegram',
      {
        method: 'POST',
        headers: {
          ...auth,
          'content-type': 'application/json',
          'content-length': '1000001',
        },
        body: '{}',
      },
      env,
    );
    expect(tooLarge.status).toBe(413);
  });

  it('allows development opt-in without webhook secret', async () => {
    const env = baseEnv({ TELEGRAM_WEBHOOK_SECRET: '', ALLOW_INSECURE_WEBHOOK: '1' });
    const res = await app.request(
      '/webhook/telegram',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
      env,
    );
    expect(res.status).toBe(200);
  });

  it('does not answer GET', async () => {
    const res = await app.request('/webhook/telegram');
    expect(res.status).toBe(404);
  });

  it('validates required runtime config without leaking secrets', async () => {
    const env = baseEnv({ OWNER_TELEGRAM_ID: 'not-a-number' });
    const res = await app.request(
      '/webhook/telegram',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-telegram-bot-api-secret-token': 'valid_secret',
        },
        body: '{}',
      },
      env,
    );
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(text).not.toContain('valid_secret');
    expect(text).not.toContain('test-token');
  });
});
