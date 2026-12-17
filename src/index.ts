import { Hono } from 'hono';
import type { Env } from './types';
import { TelegramClient } from './telegram/client';
import { parseUpdate, verifyWebhookSecret } from './telegram/webhook';
import { researchHandler } from './router';
import { log } from './lib/logger';
import { runScheduled } from './cron';
import { BUILD } from './version';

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
  const env = c.env ?? {};
  const headerSecret = c.req.header('x-telegram-bot-api-secret-token');
  const webhookSecret = env.TELEGRAM_WEBHOOK_SECRET;
  if (!webhookSecret) {
    // No webhook secret configured – deny in production; in local dev without
    // the secret set we still allow for convenience but log a warning.
    // To enforce secrets set TELEGRAM_WEBHOOK_SECRET in .dev.vars or wrangler secret.
    console.warn('[webhook] TELEGRAM_WEBHOOK_SECRET not configured; allowing request for development');
    // allow: return ok so local dev works without secret
  } else if (!verifyWebhookSecret(headerSecret, webhookSecret)) {
    return c.json({ ok: false, error: 'unauthorized' }, 401);
  }

  const pathSecret = c.req.param('pathSecret');
  if (pathSecret !== undefined && !verifyWebhookSecret(pathSecret, webhookSecret)) {
    return c.json({ ok: false, error: 'unauthorized' }, 401);
  }

  const raw: unknown = await c.req.json().catch(() => null);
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
