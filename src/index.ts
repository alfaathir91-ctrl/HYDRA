import { Hono } from 'hono';

export interface Env {
  DEFAULT_LOCALE?: string;
}

export const app = new Hono<{ Bindings: Env }>();

const BUILD = '0.1.0';

app.get('/health', (c) =>
  c.json({
    ok: true,
    service: 'hydra',
    build: BUILD,
    now: new Date().toISOString(),
  }),
);

// M2 will add: webhook secret verification, update_id dedupe, allowlist,
// rate limiting and async processing via ctx.waitUntil.
app.post('/webhook/telegram', (c) => c.json({ ok: true, stub: true }));

export default app;
