import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/types';
import type { TelegramUpdate } from '../src/telegram/webhook';
import { parseUpdate } from '../src/telegram/webhook';
import { researchHandler } from '../src/router';
import { app } from '../src/index';
import { BUILD } from '../src/version';
import {
  createTrustedUser,
  getUserByTelegramId,
  grantPermissions,
  listPermissions,
} from '../src/db/repositories/users';
import { countOutboxPending, drainOutbox } from '../src/db/repositories/ops';
import { setConfig } from '../src/db/repositories/config';
import { createMemoryD1 } from './helpers/sqlite-d1';
import { createFakeTelegram } from './helpers/fake-telegram';

const OWNER_ID = 9_001_001;
const TRUSTED_ID = 9_001_002;
const EXTRA_ID = 9_001_003;
const NO_PERM_ID = 9_001_004;
const UNKNOWN_ID = 9_001_999;
const SECRET = 'test-webhook-secret';
const TOKEN = 'test-bot-token';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function envFor(db: D1Database, overrides: Partial<Env> = {}): Env {
  return {
    DB: db,
    TELEGRAM_BOT_TOKEN: TOKEN,
    TELEGRAM_WEBHOOK_SECRET: SECRET,
    OWNER_TELEGRAM_ID: String(OWNER_ID),
    ...overrides,
  } as unknown as Env;
}

function makeUpdate(
  updateId: number,
  userId: number,
  text: string,
  opts: { chatId?: number; chatType?: string; isBot?: boolean } = {},
): TelegramUpdate {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: Math.floor(Date.now() / 1000),
      text,
      chat: { id: opts.chatId ?? userId, type: opts.chatType ?? 'private' },
      from: {
        id: userId,
        is_bot: opts.isBot ?? false,
        first_name: `User ${userId}`,
        username: `user_${userId}`,
      },
    },
  };
}

async function send(
  env: Env,
  fake: ReturnType<typeof createFakeTelegram>,
  update: TelegramUpdate,
): Promise<string> {
  const before = fake.messages.length;
  await researchHandler(env, update, { telegram: fake.client });
  expect(fake.messages.length).toBeGreaterThan(before);
  return fake.messages.at(-1)!.text;
}

function utcDay(): string {
  return new Date().toISOString().slice(0, 10);
}

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
}

describe('parseUpdate', () => {
  it('validates update ids and message shapes', () => {
    expect(parseUpdate(null)).toBeNull();
    expect(parseUpdate({ update_id: '1' })).toBeNull();
    expect(parseUpdate({ update_id: -1 })).toBeNull();
    expect(parseUpdate({ update_id: 1.5 })).toBeNull();
    expect(parseUpdate({ update_id: 7 })).toEqual({ update_id: 7 });

    expect(
      parseUpdate({
        update_id: 8,
        message: {
          message_id: 1,
          date: 1,
          text: 'halo',
          chat: { id: 1, type: 'private' },
          from: { id: 2, is_bot: false, first_name: 'A', username: 'u'.repeat(100) },
        },
      }),
    ).toMatchObject({
      update_id: 8,
      message: { chat: { id: 1, type: 'private' }, from: { id: 2 } },
    });
    const parsed = parseUpdate({
      update_id: 8,
      message: {
        message_id: 1,
        date: 1,
        text: 'halo',
        chat: { id: 1, type: 'private' },
        from: { id: 2, username: 'u'.repeat(100) },
      },
    });
    expect(parsed?.message?.from?.username).toHaveLength(64);

    expect(
      parseUpdate({
        update_id: 9,
        message: { message_id: 1, date: 1, chat: { id: 1, type: 'invalid' } },
      }),
    ).toBeNull();
  });
});

describe('router authorization, admin, and audit', () => {
  it('denies unknown users, records audit, and ignores duplicate deliveries', async () => {
    const { db, raw } = createMemoryD1();
    const env = envFor(db);
    const fake = createFakeTelegram();

    const update = makeUpdate(10_001, UNKNOWN_ID, '/whoami');
    const reply = await send(env, fake, update);
    expect(reply).toBe('Bot ini privat dan hanya bisa dipakai pengguna yang diizinkan.');

    const denied = raw
      .prepare("SELECT status, error_code FROM messages WHERE update_id = 10001")
      .get() as { status: string; error_code: string | null };
    expect(denied).toMatchObject({ status: 'denied', error_code: 'NOT_ALLOWED' });
    expect(
      raw.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'auth.denied'").get(),
    ).toMatchObject({ n: 1 });

    // Delivery duplikat tidak boleh mengirim balasan kedua.
    const before = fake.messages.length;
    await researchHandler(env, update, { telegram: fake.client });
    expect(fake.messages.length).toBe(before);
  });

  it('auto-registers the owner and serves owner-only /status without leaking secrets', async () => {
    const { db, raw } = createMemoryD1();
    const env = envFor(db);
    const fake = createFakeTelegram();

    const whoami = await send(env, fake, makeUpdate(10_010, OWNER_ID, '/whoami'));
    expect(whoami).toContain('Peran: owner');
    expect(whoami).toContain(String(OWNER_ID));
    expect(whoami).toContain('semua (owner)');

    const status = await send(env, fake, makeUpdate(10_011, OWNER_ID, '/status'));
    expect(status).toContain(BUILD);
    expect(status).toContain('Killswitch');
    expect(status).toContain('Batas: riset informasi, bukan nasihat keuangan.');
    expect(status).not.toContain(TOKEN);
    expect(status).not.toContain(SECRET);

    const owner = await getUserByTelegramId(db, OWNER_ID);
    expect(owner?.role).toBe('owner');
    expect(owner?.status).toBe('active');
    const actions = (
      raw.prepare('SELECT action FROM audit_log ORDER BY created_at').all() as Array<{ action: string }>
    ).map((row) => row.action);
    expect(actions).toContain('auth.allowed');
  });

  it('gates trusted admin commands, enforces killswitch, and manages budgets/audit', async () => {
    const { db, raw } = createMemoryD1();
    const env = envFor(db);
    const fake = createFakeTelegram();
    await createTrustedUser(db, TRUSTED_ID, 'trusted_user', 'Trusted');

    const whoami = await send(env, fake, makeUpdate(10_020, TRUSTED_ID, '/whoami'));
    expect(whoami).toContain('Peran: trusted');
    expect(whoami).toContain('research.stock');

    expect(await send(env, fake, makeUpdate(10_021, TRUSTED_ID, '/status'))).toContain(
      '⛔ /status hanya untuk owner.',
    );
    expect(await send(env, fake, makeUpdate(10_022, TRUSTED_ID, '/users'))).toContain(
      'tidak diizinkan',
    );
    expect(await send(env, fake, makeUpdate(10_023, TRUSTED_ID, '/killswitch on'))).toContain(
      'tidak diizinkan',
    );

    // Owner menyalakan killswitch: trusted ditolak, owner tetap bisa status.
    expect(await send(env, fake, makeUpdate(10_024, OWNER_ID, '/killswitch on'))).toContain(
      'Killswitch <b>ON</b>',
    );
    expect(await send(env, fake, makeUpdate(10_025, TRUSTED_ID, '/help'))).toContain(
      'Layanan sedang dihentikan sementara oleh admin.',
    );
    expect(await send(env, fake, makeUpdate(10_026, OWNER_ID, '/status'))).toContain(
      'Killswitch: <b>ON</b>',
    );
    expect(await send(env, fake, makeUpdate(10_027, OWNER_ID, '/killswitch off'))).toContain(
      'Killswitch <b>OFF</b>',
    );
    expect(await send(env, fake, makeUpdate(10_028, TRUSTED_ID, '/help'))).toContain(
      'Batas: riset informasi, bukan nasihat keuangan.',
    );

    // Budget owner-only, validasi angka, override app_config, dan audit.
    expect(await send(env, fake, makeUpdate(10_029, TRUSTED_ID, '/budget'))).toContain(
      'tidak diizinkan',
    );
    expect(await send(env, fake, makeUpdate(10_030, OWNER_ID, '/budget set discuss 1'))).toContain(
      'diset <b>1</b>',
    );
    expect(await send(env, fake, makeUpdate(10_031, OWNER_ID, '/budget'))).toContain(
      '/discuss: <b>1</b>/pengguna/hari',
    );
    expect(await send(env, fake, makeUpdate(10_032, OWNER_ID, '/budget set deep 0'))).toContain(
      'harus 1–10000',
    );
    expect(await send(env, fake, makeUpdate(10_033, OWNER_ID, '/budget set global 10001'))).toContain(
      'harus 1–10000',
    );
    expect(await send(env, fake, makeUpdate(10_034, OWNER_ID, '/budget reset discuss'))).toContain(
      'Override kuota',
    );
    expect(
      raw.prepare("SELECT value FROM app_config WHERE key = 'discuss_daily_cap'").get(),
    ).toBeUndefined();

    const auditText = await send(env, fake, makeUpdate(10_035, OWNER_ID, '/audit 30'));
    expect(auditText).toContain('Audit terbaru');
    expect(auditText).toContain('admin.killswitch.on');
    expect(auditText).toContain('admin.budget.set');

    // Trusted dengan permission admin.users boleh /users, tetap tidak boleh killswitch.
    await grantPermissions(db, (await getUserByTelegramId(db, TRUSTED_ID))!.id, ['admin.users']);
    const usersText = await send(env, fake, makeUpdate(10_036, TRUSTED_ID, '/users'));
    expect(usersText).toContain('Pengguna');
    expect(usersText).toContain(String(TRUSTED_ID));
    expect(await send(env, fake, makeUpdate(10_037, TRUSTED_ID, '/audit'))).toContain(
      'tidak diizinkan',
    );
    await grantPermissions(db, (await getUserByTelegramId(db, TRUSTED_ID))!.id, ['admin.audit']);
    expect(await send(env, fake, makeUpdate(10_038, TRUSTED_ID, '/audit 5'))).toContain(
      'Audit terbaru',
    );
  });

  it('adds, suspends, activates, and removes allowlisted users without touching the owner', async () => {
    const { db, raw } = createMemoryD1();
    const env = envFor(db);
    const fake = createFakeTelegram();

    expect(
      await send(env, fake, makeUpdate(10_040, OWNER_ID, `/users add ${EXTRA_ID} Andi`)),
    ).toContain('ditambahkan sebagai <b>trusted</b>');
    const added = await getUserByTelegramId(db, EXTRA_ID);
    expect(added).toMatchObject({ role: 'trusted', status: 'active' });
    expect(await listPermissions(db, added!.id)).toContain('research.fund');

    expect(
      await send(env, fake, makeUpdate(10_041, EXTRA_ID, '/whoami')),
    ).toContain('Peran: trusted');

    expect(
      await send(env, fake, makeUpdate(10_042, OWNER_ID, `/users suspend ${EXTRA_ID}`)),
    ).toContain('ditangguhkan');
    expect(await getUserByTelegramId(db, EXTRA_ID)).toMatchObject({ status: 'suspended' });
    expect(await send(env, fake, makeUpdate(10_043, EXTRA_ID, '/whoami'))).toBe(
      'Bot ini privat dan hanya bisa dipakai pengguna yang diizinkan.',
    );

    expect(
      await send(env, fake, makeUpdate(10_044, OWNER_ID, `/users activate ${EXTRA_ID}`)),
    ).toContain('diaktifkan');
    expect(await send(env, fake, makeUpdate(10_045, EXTRA_ID, '/whoami'))).toContain(
      'Peran: trusted',
    );

    expect(
      await send(env, fake, makeUpdate(10_046, OWNER_ID, `/users remove ${EXTRA_ID}`)),
    ).toContain('dihapus dari allowlist');
    expect(await getUserByTelegramId(db, EXTRA_ID)).toBeNull();

    expect(
      await send(env, fake, makeUpdate(10_047, OWNER_ID, `/users suspend ${OWNER_ID}`)),
    ).toContain('Akun owner tidak dapat diubah');
    expect(await getUserByTelegramId(db, OWNER_ID)).toMatchObject({ role: 'owner', status: 'active' });

    const actions = (
      raw.prepare("SELECT action FROM audit_log WHERE action LIKE 'admin.users.%'").all() as Array<{
        action: string;
      }>
    ).map((row) => row.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'admin.users.add',
        'admin.users.suspend',
        'admin.users.activate',
        'admin.users.remove',
      ]),
    );
  });
});

describe('rate limits and quotas', () => {
  it('returns a rate-limit message before running an expensive command', async () => {
    const { db, raw } = createMemoryD1();
    const env = envFor(db);
    const fake = createFakeTelegram();
    const windowStart = new Date(Math.floor(Date.now() / 60_000) * 60_000).toISOString();
    await db
      .prepare(
        'INSERT INTO rate_limits (user_id, bucket, window_start, count) VALUES (?1, ?2, ?3, ?4)',
      )
      .bind(`tg:${OWNER_ID}`, 'research', windowStart, 30)
      .run();

    const reply = await send(env, fake, makeUpdate(10_050, OWNER_ID, '/research BBCA'));
    expect(reply).toContain('Batas 30 permintaan/1 menit tercapai');
    expect(reply).toContain('Coba lagi dalam');
    expect(
      raw
        .prepare("SELECT COUNT(*) AS n FROM usage_daily WHERE kind = 'research'")
        .get(),
    ).toMatchObject({ n: 0 });
  });

  it('enforces the /discuss daily quota before incrementing usage', async () => {
    const { db, raw } = createMemoryD1();
    const env = envFor(db);
    const fake = createFakeTelegram();
    await setConfig(db, 'discuss_daily_cap', '1', 'test');

    const first = await send(env, fake, makeUpdate(10_060, OWNER_ID, '/discuss apa itu reksa dana?'));
    expect(first).toContain('Mode diskusi memerlukan LLM');
    expect(first).toContain('Batas: riset informasi, bukan nasihat keuangan.');

    const second = await send(env, fake, makeUpdate(10_061, OWNER_ID, '/discuss apa itu reksa dana?'));
    expect(second).toContain('Kuota /discuss hari ini habis (1×/hari)');

    const usage = raw
      .prepare(
        "SELECT count FROM usage_daily WHERE day = ?1 AND user_id = ?2 AND kind = 'discuss'",
      )
      .get(utcDay(), `tg:${OWNER_ID}`);
    expect(usage).toMatchObject({ count: 1 });
  });

  it('sends a /deep ACK first, then enforces the daily quota', async () => {
    const { db, raw } = createMemoryD1();
    const env = envFor(db);
    const fake = createFakeTelegram();
    await setConfig(db, 'deep_daily_cap', '1', 'test');

    const before = fake.messages.length;
    await researchHandler(
      env,
      makeUpdate(10_070, OWNER_ID, '/deep apa itu reksa dana?'),
      { telegram: fake.client },
    );
    const sent = fake.messages.slice(before);
    expect(sent).toHaveLength(2);
    expect(sent[0]?.text).toContain('Analisis mendalam dimulai');
    expect(sent[0]?.text).toContain('Kuota /deep hari ini: 1/1');
    expect(sent[1]?.text).toContain('Mode diskusi memerlukan LLM');
    expect(sent[1]?.text).toContain('Batas: riset informasi, bukan nasihat keuangan.');

    const quota = await send(env, fake, makeUpdate(10_071, OWNER_ID, '/deep apa itu reksa dana?'));
    expect(quota).toContain('Kuota /deep hari ini habis (1×/hari)');

    const usage = raw
      .prepare("SELECT count FROM usage_daily WHERE day = ?1 AND user_id = ?2 AND kind = 'deep'")
      .get(utcDay(), `tg:${OWNER_ID}`);
    expect(usage).toMatchObject({ count: 1 });
  });
});

describe('/fund route', () => {
  async function seedFund(db: D1Database): Promise<void> {
    await db
      .prepare(
        "INSERT INTO funds (code, name, fund_type, manager, currency, source, updated_at) VALUES ('DANA-X', 'Dana Contoh', 'Pendapatan Tetap', 'Manajer X', 'IDR', 'CSV uji', ?1)",
      )
      .bind(new Date().toISOString())
      .run();
    const navs: Array<[string, number]> = [
      [daysAgo(3), 1000],
      [daysAgo(2), 1005],
      [daysAgo(1), 1010],
    ];
    for (const [date, nav] of navs) {
      await db
        .prepare(
          'INSERT INTO fund_navs (code, nav_date, nav, created_at) VALUES (?1, ?2, ?3, ?4)',
        )
        .bind('DANA-X', date, nav, new Date().toISOString())
        .run();
    }
  }

  it('renders deterministic NAV metrics and mandatory limitations', async () => {
    const { db } = createMemoryD1();
    const env = envFor(db);
    const fake = createFakeTelegram();
    await seedFund(db);
    await createTrustedUser(db, TRUSTED_ID, 'trusted_fund', 'Trusted Fund');

    const reply = await send(env, fake, makeUpdate(10_080, TRUSTED_ID, '/fund DANA-X'));
    expect(reply).toContain('Reksa Dana: DANA-X');
    expect(reply).toContain('NAV terakhir: <b>Rp1.010,0000</b>');
    expect(reply).toContain('Data NAV berasal dari impor CSV internal');
    expect(reply).toContain('Kinerja masa lalu tidak menjamin hasil masa depan');
    expect(reply).toContain('bukan nasihat keuangan');

    expect(await send(env, fake, makeUpdate(10_081, TRUSTED_ID, '/fund TIDAKADA'))).toContain(
      'FUND_NOT_FOUND',
    );

    await createTrustedUser(db, NO_PERM_ID, 'no_perm', 'No Perm', []);
    expect(await send(env, fake, makeUpdate(10_082, NO_PERM_ID, '/fund DANA-X'))).toContain(
      'INSUFFICIENT_PERMISSION',
    );
  });
});

describe('outbox fallback', () => {
  it('enqueues a failed reply and drains it on the next attempt', async () => {
    const { db } = createMemoryD1();
    const env = envFor(db);
    const fake = createFakeTelegram({ ok: false, error: 'http_500' });

    await researchHandler(env, makeUpdate(10_090, OWNER_ID, '/whoami'), {
      telegram: fake.client,
    });
    expect(await countOutboxPending(db)).toBe(1);

    const stats = await drainOutbox(
      db,
      async () => ({ ok: true }),
      10,
    );
    expect(stats).toEqual({ sent: 1, retried: 0, failed: 0 });
    expect(await countOutboxPending(db)).toBe(0);
  });
});

describe('webhook end-to-end', () => {
  it('verifies secret, processes the update, and sends via Telegram API exactly once', async () => {
    const { db, raw } = createMemoryD1();
    const env = envFor(db);
    const telegramCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('api.telegram.org')) {
          telegramCalls.push({
            url,
            body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
          });
          return new Response(JSON.stringify({ ok: true, result: { message_id: 42 } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );

    const pending: Array<Promise<unknown>> = [];
    const executionCtx = {
      waitUntil: (promise: Promise<unknown>) => pending.push(promise),
      passThroughOnException: () => undefined,
    } as unknown as ExecutionContext;
    const body = JSON.stringify(makeUpdate(10_100, OWNER_ID, '/whoami'));
    const request = () =>
      app.request(
        '/webhook/telegram',
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-telegram-bot-api-secret-token': SECRET,
          },
          body,
        },
        env,
        executionCtx,
      );

    const res = await request();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    await Promise.allSettled(pending);

    expect(telegramCalls).toHaveLength(1);
    expect(new URL(telegramCalls[0]!.url).hostname).toBe('api.telegram.org');
    expect(telegramCalls[0]!.body).toMatchObject({ chat_id: OWNER_ID, parse_mode: 'HTML' });
    expect(String(telegramCalls[0]!.body.text)).toContain('Peran: owner');
    expect(String(telegramCalls[0]!.body.text)).not.toContain(TOKEN);

    const row = raw
      .prepare('SELECT status FROM messages WHERE update_id = 10100')
      .get() as { status: string };
    expect(row.status).toBe('processed');

    // Delivery duplikat tidak mengirim pesan kedua.
    const dup = await request();
    expect(dup.status).toBe(200);
    await Promise.allSettled(pending);
    expect(telegramCalls).toHaveLength(1);
  });
});
