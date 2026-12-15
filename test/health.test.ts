import { describe, expect, it } from 'vitest';
import { app } from '../src/index';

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

describe('POST /webhook/telegram (M1 stub)', () => {
  it('accepts POST', async () => {
    const res = await app.request('/webhook/telegram', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.stub).toBe(true);
  });

  it('does not answer GET', async () => {
    const res = await app.request('/webhook/telegram');
    expect(res.status).toBe(404);
  });
});
