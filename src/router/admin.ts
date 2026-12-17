import type { Env } from '../types';
import type { Permission } from '../auth/permissions';
import type { DbUser } from '../db/repositories/users';
import {
  createTrustedUser,
  deleteUserByTelegramId,
  getUserByTelegramId,
  listUsers,
  updateUserStatus,
} from '../db/repositories/users';
import { audit, listAudit } from '../db/repositories/audit';
import {
  deleteConfig,
  getConfig,
  setConfig,
} from '../db/repositories/config';
import { getUsageSummary, getUsageToday } from '../db/repositories/ops';
import {
  BUDGET_KEYS,
  MAX_BUDGET_CAP,
  budgetSpec,
  resolveBudgetCaps,
} from '../lib/budget';
import { QUERY_LIMITS, sanitizeQuery, stripUnsafeChars } from '../lib/input';
import { log } from '../lib/logger';
import { formatWib } from '../format/display';
import { escapeHtml } from '../telegram/format';

export type AdminCommand = 'users' | 'audit' | 'killswitch' | 'budget';

const USAGE: Record<AdminCommand, string> = {
  users: [
    'Format /users:',
    '• /users — daftar pengguna (maks 30)',
    '• /users add <telegram_id> [nama] — tambah pengguna trusted + izin default',
    '• /users suspend <telegram_id> — nonaktifkan pengguna',
    '• /users activate <telegram_id> — aktifkan kembali',
    '• /users remove <telegram_id> — hapus pengguna allowlist',
  ].join('\n'),
  audit: 'Format: /audit [jumlah 1–30]. Contoh: /audit 10',
  killswitch: 'Format: /killswitch [status|on|off]. Contoh: /killswitch on',
  budget: [
    'Format /budget:',
    '• /budget — lihat kuota efektif & pemakaian hari ini',
    '• /budget set <discuss|deep|global> <angka 1–10000>',
    '• /budget reset [discuss|deep|global] — kembali ke env/default',
  ].join('\n'),
};

function canUse(command: AdminCommand, actor: DbUser, permissions: readonly Permission[]): boolean {
  if (actor.role === 'owner') return true;
  if (command === 'users') return permissions.includes('admin.users');
  if (command === 'audit') return permissions.includes('admin.audit');
  return false; // killswitch & budget khusus owner
}

function parseTelegramId(raw: string | undefined): number | null {
  if (!raw || !/^\d{1,15}$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function parseLimit(raw: string | undefined): number | null {
  if (raw === undefined) return 10;
  if (!/^\d{1,2}$/.test(raw)) return null;
  const n = Number(raw);
  return n >= 1 && n <= 30 ? n : null;
}

async function writeAudit(
  env: Env,
  actor: DbUser,
  action: string,
  target?: string,
  detail?: Record<string, unknown>,
): Promise<void> {
  await audit(env.DB, { actorId: actor.id, action, target, detail }).catch(() => undefined);
}

async function handleUsers(env: Env, actor: DbUser, tokens: string[]): Promise<string> {
  const sub = (tokens[0] ?? 'list').toLowerCase();
  if (sub === 'list' || sub === 'daftar') {
    const users = await listUsers(env.DB, 30);
    if (users.length === 0) return 'Belum ada pengguna terdaftar.';
    const lines = [`👥 <b>Pengguna (${users.length}, maks 30)</b>`, '━━━━━━━━━━━━━━━━━━━━'];
    for (const u of users) {
      const name = u.display_name ?? u.username ?? '-';
      const handle = u.username ? ` (@${escapeHtml(u.username.slice(0, 32))})` : '';
      const seen = u.last_seen_at ? ` · ${escapeHtml(formatWib(u.last_seen_at))}` : '';
      lines.push(
        `• <code>${u.telegram_id}</code> ${escapeHtml(name.slice(0, 40))}${handle} — ${u.role}/${u.status}${seen}`,
      );
    }
    return lines.join('\n');
  }

  if (sub === 'add' || sub === 'tambah') {
    const telegramId = parseTelegramId(tokens[1]);
    if (!telegramId) return `❌ Telegram ID tidak valid.\n${USAGE.users}`;
    const existing = await getUserByTelegramId(env.DB, telegramId).catch(() => null);
    if (existing) {
      return `❌ Pengguna <code>${telegramId}</code> sudah terdaftar (${existing.role}/${existing.status}). Gunakan /users activate untuk mengaktifkan kembali.`;
    }
    const displayName = tokens.slice(2).join(' ').trim().slice(0, 64) || undefined;
    try {
      await createTrustedUser(env.DB, telegramId, undefined, displayName, undefined);
    } catch {
      return '❌ Gagal menambah pengguna (mungkin sudah terdaftar).';
    }
    await writeAudit(env, actor, 'admin.users.add', String(telegramId), { role: 'trusted' });
    return `✅ Pengguna <code>${telegramId}</code> ditambahkan sebagai <b>trusted</b> (active) dengan izin riset default.`;
  }

  if (sub === 'suspend' || sub === 'activate' || sub === 'remove') {
    const telegramId = parseTelegramId(tokens[1]);
    if (!telegramId) return `❌ Telegram ID tidak valid.\n${USAGE.users}`;
    const target = await getUserByTelegramId(env.DB, telegramId).catch(() => null);
    if (!target) return `❌ Pengguna <code>${telegramId}</code> tidak ditemukan.`;
    const ownerId = Number(env.OWNER_TELEGRAM_ID);
    if (target.role === 'owner' || target.telegram_id === ownerId) {
      return '❌ Akun owner tidak dapat diubah atau dihapus lewat perintah ini.';
    }
    if (sub === 'remove') {
      await deleteUserByTelegramId(env.DB, telegramId);
      await writeAudit(env, actor, 'admin.users.remove', String(telegramId));
      return `✅ Pengguna <code>${telegramId}</code> dihapus dari allowlist.`;
    }
    const status = sub === 'suspend' ? 'suspended' : 'active';
    await updateUserStatus(env.DB, telegramId, status);
    await writeAudit(env, actor, `admin.users.${sub}`, String(telegramId), { status });
    return sub === 'suspend'
      ? `⏸️ Pengguna <code>${telegramId}</code> ditangguhkan (suspended).`
      : `✅ Pengguna <code>${telegramId}</code> diaktifkan (active).`;
  }

  return `❌ Subperintah /users tidak dikenal.\n${USAGE.users}`;
}

async function handleAudit(env: Env, tokens: string[]): Promise<string> {
  const limit = parseLimit(tokens[0]);
  if (limit === null) return USAGE.audit;
  const rows = await listAudit(env.DB, limit).catch(() => []);
  if (rows.length === 0) return '📜 Belum ada catatan audit.';
  const lines = [`📜 <b>Audit terbaru (${rows.length})</b>`, '━━━━━━━━━━━━━━━━━━━━'];
  for (const row of rows) {
    const target = row.target ? ` → ${escapeHtml(row.target.slice(0, 40))}` : '';
    const actor = row.actor_id ? ` · actor ${escapeHtml(row.actor_id.slice(0, 8))}` : '';
    lines.push(
      `• ${escapeHtml(formatWib(row.created_at))} · <b>${escapeHtml(row.action.slice(0, 40))}</b>${target}${actor}`,
    );
  }
  return lines.join('\n');
}

async function handleKillswitch(env: Env, actor: DbUser, tokens: string[]): Promise<string> {
  const sub = (tokens[0] ?? 'status').toLowerCase();
  if (sub === 'status') {
    const current = (await getConfig(env.DB, 'killswitch').catch(() => null)) === 'on';
    return `Killswitch saat ini: <b>${current ? 'ON' : 'OFF'}</b>.\nSaat ON, semua pengguna non-owner ditolak; owner tetap dapat memakai bot untuk mematikan kembali.`;
  }
  if (sub !== 'on' && sub !== 'off') return `❌ Argumen tidak valid.\n${USAGE.killswitch}`;
  await setConfig(env.DB, 'killswitch', sub, actor.id);
  await writeAudit(env, actor, `admin.killswitch.${sub}`, sub);
  if (sub === 'on') {
    return '🛑 Killswitch <b>ON</b> — akses non-owner dihentikan sementara. Owner masih bisa memakai bot; jalankan /killswitch off untuk memulihkan.';
  }
  return '✅ Killswitch <b>OFF</b> — akses pengguna aktif kembali normal.';
}

async function handleBudget(env: Env, actor: DbUser, tokens: string[]): Promise<string> {
  const sub = (tokens[0] ?? 'status').toLowerCase();
  if (sub === 'status' || sub === 'show') {
    const usageKey = `tg:${actor.telegram_id}`;
    const [caps, usage, discussMine, deepMine] = await Promise.all([
      resolveBudgetCaps(env),
      getUsageSummary(env.DB),
      getUsageToday(env.DB, usageKey, 'discuss'),
      getUsageToday(env.DB, usageKey, 'deep'),
    ]);
    const lines = [
      '💰 <b>Kuota & Pemakaian (hari ini UTC)</b>',
      '━━━━━━━━━━━━━━━━━━━━',
      `• /discuss: <b>${caps.discussDaily}</b>/pengguna/hari · Anda ${discussMine}×`,
      `• /deep: <b>${caps.deepDaily}</b>/pengguna/hari · Anda ${deepMine}×`,
      `• LLM global: <b>${caps.globalLlmDaily}</b>/hari · terpakai ${usage.llm_call ?? 0}×`,
      '━━━━━━━━━━━━━━━━━━━━',
      `Total hari ini: /discuss ${usage.discuss ?? 0}× · /deep ${usage.deep ?? 0}×`,
      `Riset/news/ta/fund: ${(usage.research ?? 0) + (usage.news ?? 0) + (usage.ta ?? 0) + (usage.fund ?? 0)}×`,
      'Sumber kuota: override /budget > env vars > default.',
    ];
    return lines.join('\n');
  }

  if (sub === 'set') {
    const kind = (tokens[1] ?? '').toLowerCase();
    const spec = budgetSpec(kind);
    if (!spec) {
      return `❌ Jenis kuota tidak dikenal.\n${USAGE.budget}`;
    }
    const rawValue = tokens[2] ?? '';
    if (!/^\d{1,5}$/.test(rawValue)) {
      return `❌ Angka kuota harus bilangan bulat 1–${MAX_BUDGET_CAP}.\n${USAGE.budget}`;
    }
    const value = Number(rawValue);
    if (!Number.isSafeInteger(value) || value < 1 || value > MAX_BUDGET_CAP) {
      return `❌ Angka kuota harus 1–${MAX_BUDGET_CAP}.`;
    }
    await setConfig(env.DB, spec.configKey, String(value), actor.id);
    await writeAudit(env, actor, 'admin.budget.set', spec.kind, { value });
    return `✅ Kuota <b>${escapeHtml(spec.label)}</b> diset <b>${value}</b> (override app_config, tanpa redeploy).`;
  }

  if (sub === 'reset') {
    const kind = (tokens[1] ?? '').toLowerCase();
    if (kind) {
      const spec = budgetSpec(kind);
      if (!spec) return `❌ Jenis kuota tidak dikenal.\n${USAGE.budget}`;
      await deleteConfig(env.DB, spec.configKey);
      await writeAudit(env, actor, 'admin.budget.reset', spec.kind);
      return `✅ Override kuota ${escapeHtml(spec.label)} dihapus; memakai env/default.`;
    }
    for (const spec of BUDGET_KEYS) {
      await deleteConfig(env.DB, spec.configKey);
    }
    await writeAudit(env, actor, 'admin.budget.reset', 'all');
    return '✅ Semua override kuota dihapus; memakai env/default.';
  }

  return `❌ Subperintah /budget tidak dikenal.\n${USAGE.budget}`;
}

/**
 * Handler perintah admin owner/berizin.
 * Tidak pernah mengembalikan nilai secret; semua argumen disanitasi & dibatasi.
 */
export async function handleAdminCommand(
  env: Env,
  actor: DbUser,
  permissions: readonly Permission[],
  command: AdminCommand,
  rawArgs: string,
): Promise<string> {
  if (!canUse(command, actor, permissions)) {
    log('warn', 'admin.denied', { actor: actor.id, command });
    return `⛔ /${command} tidak diizinkan untuk akun Anda.`;
  }

  let args = '';
  if (rawArgs.trim()) {
    const clean = sanitizeQuery(rawArgs, QUERY_LIMITS.admin);
    if (!clean.ok) return `❌ ${clean.error}`;
    args = stripUnsafeChars(clean.value);
  }
  const tokens = args ? args.split(/\s+/) : [];

  try {
    switch (command) {
      case 'users':
        return await handleUsers(env, actor, tokens);
      case 'audit':
        return await handleAudit(env, tokens);
      case 'killswitch':
        return await handleKillswitch(env, actor, tokens);
      case 'budget':
        return await handleBudget(env, actor, tokens);
    }
  } catch {
    return '❌ Gagal memproses perintah admin. Coba lagi sebentar lagi.';
  }
}
