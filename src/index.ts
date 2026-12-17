import { Hono } from 'hono';
import type { Env } from './types';
import { TelegramClient } from './telegram/client';
import { parseUpdate, verifyWebhookSecret } from './telegram/webhook';
import { researchHandler } from './router';
import { log } from './lib/logger';
import { runScheduled } from './cron';
import { validateRuntimeConfig } from './lib/config';
import { BUILD } from './version';

const MAX_WEBHOOK_BYTES = 1_000_000;

export const app = new Hono<{ Bindings: Env }>();

app.get('/health', (c) =>
  c.json({
    ok: true,
    service: 'hydra',
    build: BUILD,
    now: new Date().toISOString(),
  }),
);

app.post('/webhook/telegram/:pathSecret?', async (c) => {
  const env = c.env ?? ({} as Env);

  // Fail-closed: tanpa secret webhook, endpoint tidak boleh terbuka di production.
  const allowInsecure = env.ALLOW_INSECURE_WEBHOOK === '1';
  const webhookSecret = env.TELEGRAM_WEBHOOK_SECRET;
  if (!webhookSecret && !allowInsecure) {
    log('error', 'webhook.misconfigured', { missing: 'TELEGRAM_WEBHOOK_SECRET' });
    return c.json({ ok: false, error: 'webhook_not_configured' }, 503);
  }

  const missing = validateRuntimeConfig(env).filter(
    (issue) => !(allowInsecure && issue.key === 'TELEGRAM_WEBHOOK_SECRET'),
  );
  if (missing.length > 0) {
    log('error', 'webhook.misconfigured', { missing: missing.map((m) => m.key).join(',') });
    return c.json({ ok: false, error: 'service_not_configured' }, 503);
  }

  if (webhookSecret) {
    const headerSecret = c.req.header('x-telegram-bot-api-secret-token');
    if (!verifyWebhookSecret(headerSecret, webhookSecret)) {
      return c.json({ ok: false, error: 'unauthorized' }, 401);
    }
    const pathSecret = c.req.param('pathSecret');
    if (pathSecret !== undefined && !verifyWebhookSecret(pathSecret, webhookSecret)) {
      return c.json({ ok: false, error: 'unauthorized' }, 401);
    }
  }

  const declaredLength = Number(c.req.header('content-length') ?? 'NaN');
  if (Number.isFinite(declaredLength) && declaredLength > MAX_WEBHOOK_BYTES) {
    return c.json({ ok: false, error: 'payload_too_large' }, 413);
  }

  const contentType = (c.req.header('content-type') ?? '').toLowerCase();
  if (!contentType.includes('application/json')) {
    return c.json({ ok: false, error: 'unsupported_media_type' }, 415);
  }

  const rawText = await c.req.text();
  if (new TextEncoder().encode(rawText).length > MAX_WEBHOOK_BYTES) {
    return c.json({ ok: false, error: 'payload_too_large' }, 413);
  }

  let raw: unknown;
  try {
    raw = JSON.parse(rawText);
  } catch {
    return c.json({ ok: false, error: 'invalid_json' }, 400);
  }

  const update = parseUpdate(raw);
  if (!update) return c.json({ ok: true, ignored: true });

  const telegram = new TelegramClient(env);
  const work = researchHandler(env, update, { telegram }).catch((err) => {
    log('error', 'webhook.handle_failed', {
      message: err instanceof Error ? err.message : 'unknown',
    });
  });
  c.executionCtx.waitUntil(work);
  return c.json({ ok: true });
});

export default {
  fetch: (request: Request, env: Env, ctx: ExecutionContext) => app.fetch(request, env, ctx),
  scheduled: async (controller: ScheduledController, env: Env, ctx: ExecutionContext) => {
    ctx.waitUntil(runScheduled(env, controller.cron));
  },
};
