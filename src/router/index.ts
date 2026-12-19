import type { Env, FactSheet } from '../types';
import type { TelegramUpdate } from '../telegram/webhook';
import type { TelegramClient } from '../telegram/client';
import { PERMISSIONS } from '../auth/permissions';
import type { Permission } from '../auth/permissions';
import { escapeHtml } from '../telegram/format';
import { log } from '../lib/logger';
import { QUERY_LIMITS, sanitizeQuery } from '../lib/input';
import { rateLimitMessage, rateLimitRuleFor } from '../lib/limits';
import { resolveBudgetCaps } from '../lib/budget';
import { handleAdminCommand, type AdminCommand } from './admin';
import { runDiscuss } from '../discuss/engine';
import { buildStatusText } from '../status/status';
import { buildDiscussFactSheet } from '../skills/discuss-grounding';
import {
  checkRateLimit,
  enqueueOutbox,
  incrementUsage,
  tryConsumeUserDailyQuota,
} from '../db/repositories/ops';

import { getUserByTelegramId, listPermissions, touchLastSeen, upsertOwner } from '../db/repositories/users';
import type { DbUser } from '../db/repositories/users';
import { claimUpdateWithChat, markMessage } from '../db/repositories/messages';
import { audit } from '../db/repositories/audit';
import { isKillswitchOn } from '../db/repositories/config';
import { helpText, startText, whoamiText, parseCommand } from '../router/commands';

import { runStockResearch } from '../skills/stock-research';
import { runFxResearch } from '../skills/fx-research';
import { runCryptoResearch } from '../skills/crypto-research';
import { runTechnicalAnalysis } from '../skills/technical-analysis';
import { runNewsIntelligence } from '../skills/news-intelligence';
import { runFundResearch } from '../skills/fund-research';
import { resolveResearchTarget } from '../skills/research-resolver';
import { validateDraft } from '../validation/research-validation';

type SkillId =
  | 'stock-research'
  | 'fx-research'
  | 'crypto-research'
  | 'news-intelligence'
  | 'technical-analysis'
  | 'fund-research';

type SkillInput = {
  symbol?: string;
  assetClass?: 'stock' | 'fx' | 'fund' | 'crypto';
  locale?: string;
  yahooSymbol?: string;
};

type SkillOutput = {
  success: boolean;
  factSheet?: FactSheet;
  limitations?: string[];
  failedProviders?: string[];
};

/** M4: jalankan skill riset dan kembalikan fact sheet yang sudah divalidasi. */
export async function executeSkill(
  skillId: SkillId,
  input: SkillInput,
  env: Env,
  _telegram: TelegramClient,
  _chatId: number,
  _userId: string,
  permissions: string[],
): Promise<SkillOutput> {
  const requiredPermissions: Record<SkillId, string> = {
    'stock-research': 'research.stock',
    'fx-research': 'research.fx',
    'crypto-research': 'research.crypto',
    'news-intelligence': '',
    'technical-analysis': '',
    'fund-research': 'research.fund',
  };
  const required = requiredPermissions[skillId];
  if (required && !permissions.includes(required)) {
    return { success: false, limitations: ['INSUFFICIENT_PERMISSION'] };
  }

  let factSheet: FactSheet | undefined;
  let limitations: string[] = [];
  let failedProviders: string[] = [];

  try {
    switch (skillId) {
      case 'stock-research': {
        const symbol = input.symbol?.toUpperCase().trim();
        if (!symbol) {
          return { success: false, limitations: ['PARAM_REQUIRED: simbol (mis. BBCA.JK, AAPL, ^JKSE)'] };
        }
        const result = await runStockResearch(env, symbol);
        factSheet = result.data;
        break;
      }
      case 'fx-research': {
        const pair = input.symbol?.toUpperCase().trim();
        if (!pair) return { success: false, limitations: ['PARAM_REQUIRED: pair (mis. USDIDR)'] };
        const result = await runFxResearch(env, pair);
        factSheet = result.data;
        break;
      }
      case 'crypto-research': {
        const symbol = input.symbol?.trim();
        if (!symbol) return { success: false, limitations: ['PARAM_REQUIRED: symbol kripto (mis. BTC, kaspa)'] };
        const result = await runCryptoResearch(env, symbol, input.yahooSymbol);
        factSheet = result.data;
        break;
      }
      case 'technical-analysis': {
        const query = input.symbol?.trim();
        if (!query) return { success: false, limitations: ['PARAM_REQUIRED: /ta <aset>'] };
        const result = await runTechnicalAnalysis(env, query);
        factSheet = result.data;
        break;
      }
      case 'news-intelligence': {
        const query = input.symbol || 'market';
        const result = await runNewsIntelligence(env, query);
        factSheet = result.data;
        break;
      }
      case 'fund-research': {
        const query = input.symbol?.trim();
        if (!query) return { success: false, limitations: ['PARAM_REQUIRED: kode/nama reksa dana'] };
        const result = await runFundResearch(env, query);
        factSheet = result.data;
        break;
      }
      default:
        return { success: false, limitations: ['UNKNOWN_SKILL'] };
    }
  } catch (err) {
    return {
      success: false,
      limitations: [err instanceof Error ? err.message : 'SKILL_ERROR'],
    };
  }

  limitations = (factSheet.limitations ?? []).map((l) => l.text);
  failedProviders = factSheet.failedProviders ?? [];

  // Validasi deterministik pada ringkasan draft (angka + timestamp + disclaimer).
  const primaryValue = factSheet.computed.price ?? factSheet.computed.rate;
  const summaryParts = [`Riset ${factSheet.asset.symbol}`];
  if (typeof primaryValue === 'number' && Number.isFinite(primaryValue)) {
    summaryParts.push(`nilai utama ${formatNumber(primaryValue, 4)}`);
  }
  summaryParts.push(
    `pada ${formatWib(factSheet.sources[0]?.fetchedAt ?? factSheet.request.generatedAt)}`,
    'Batas: riset informasi, bukan nasihat keuangan.',
  );
  const validation = validateDraft(summaryParts.join(' '), factSheet);
  if (!validation.pass) {
    return {
      success: false,
      limitations: [`VALIDATION_FAILED: ${validation.violations.map((v) => v.code).join(', ')}`],
      failedProviders,
    };
  }

  return { success: true, factSheet, limitations, failedProviders };
}

function formatNumber(value: number, digits = 2): string {
  return value.toLocaleString('id-ID', { maximumFractionDigits: digits });
}

function formatCurrency(value: number, currency: string): string {
  if (currency === 'IDR') return `Rp ${formatNumber(value, value >= 100 ? 0 : 2)}`;
  if (currency === 'USD') {
    const abs = Math.abs(value);
    let digits = 2;
    if (abs < 0.000001) digits = 12;
    else if (abs < 0.0001) digits = 10;
    else if (abs < 0.01) digits = 8;
    else if (abs < 1) digits = 6;
    return `$${value.toLocaleString('id-ID', { maximumFractionDigits: digits })}`;
  }
  return `${formatNumber(value, 2)} ${currency}`;
}

function formatWib(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  try {
    const formatted = new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jakarta',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(d);
    return `${formatted} WIB`;
  } catch {
    return d.toISOString();
  }
}

// ---------- Respon perintah (dikelompokkan supaya rute command tetap jelas) ----------

const usageKeyFor = (telegramUserId: number): string => `tg:${telegramUserId}`;

const ADMIN_COMMANDS = new Set<AdminCommand>(['users', 'audit', 'killswitch', 'budget']);

async function respondWithResearch(
  env: Env,
  query: string,
  telegram: TelegramClient,
  chatId: number,
  usageKey: string,
  permissions: Permission[],
): Promise<string> {
  const clean = sanitizeQuery(query, QUERY_LIMITS.research);
  if (!clean.ok) return `❌ ${clean.error}`;
  const target = await resolveResearchTarget(env, clean.value);
  if ('error' in target) {
    return `❌ ${escapeHtml(target.error)}\n\nKetik /help untuk daftar perintah.`;
  }
  const result = await executeSkill(
    target.skill,
    { symbol: target.symbol, assetClass: target.assetClass, yahooSymbol: target.yahooSymbol, locale: 'id' },
    env,
    telegram,
    chatId,
    usageKey,
    permissions,
  );
  if (result.success && result.factSheet) {
    await incrementUsage(env.DB, usageKey, 'research');
    return renderResearchTemplate(result.factSheet);
  }
  const reason = result.limitations?.[0] ?? 'Gagal mengambil riset';
  return `❌ ${escapeHtml(reason)}\n\nKetik /help untuk daftar perintah.`;
}

async function respondWithNews(
  env: Env,
  query: string,
  telegram: TelegramClient,
  chatId: number,
  usageKey: string,
  permissions: Permission[],
): Promise<string> {
  const clean = sanitizeQuery(query || 'market', QUERY_LIMITS.news);
  if (!clean.ok) return `❌ ${clean.error}`;
  const result = await executeSkill(
    'news-intelligence',
    { symbol: clean.value, locale: 'id' },
    env,
    telegram,
    chatId,
    usageKey,
    permissions,
  );
  if (result.success && result.factSheet) {
    await incrementUsage(env.DB, usageKey, 'news');
    return renderNewsTemplate(result.factSheet, clean.value);
  }
  const reason = result.limitations?.[0] ?? 'Gagal mengambil berita';
  return `❌ ${escapeHtml(reason)}\n\nKetik /help untuk daftar perintah.`;
}

async function respondWithTa(
  env: Env,
  query: string,
  telegram: TelegramClient,
  chatId: number,
  usageKey: string,
  permissions: Permission[],
): Promise<string> {
  if (!query.trim()) {
    return '❌ /ta membutuhkan aset. Contoh: /ta BBCA.JK, /ta kaspa, /ta USDIDR.';
  }
  const clean = sanitizeQuery(query, QUERY_LIMITS.ta);
  if (!clean.ok) return `❌ ${clean.error}`;
  const result = await executeSkill(
    'technical-analysis',
    { symbol: clean.value },
    env,
    telegram,
    chatId,
    usageKey,
    permissions,
  );
  if (result.success && result.factSheet) {
    await incrementUsage(env.DB, usageKey, 'ta');
    return renderTechnicalTemplate(result.factSheet);
  }
  const reason = result.limitations?.[0] ?? 'Gagal menjalankan /ta';
  return `❌ ${escapeHtml(reason)}\n\nKetik /help untuk daftar perintah.`;
}

async function respondWithFund(
  env: Env,
  query: string,
  telegram: TelegramClient,
  chatId: number,
  usageKey: string,
  permissions: Permission[],
): Promise<string> {
  if (!query.trim()) {
    return '❌ /fund membutuhkan kode atau nama reksa dana. Contoh: /fund KODE';
  }
  const clean = sanitizeQuery(query, QUERY_LIMITS.fund);
  if (!clean.ok) return `❌ ${clean.error}`;
  const result = await executeSkill(
    'fund-research',
    { symbol: clean.value },
    env,
    telegram,
    chatId,
    usageKey,
    permissions,
  );
  if (result.success && result.factSheet) {
    await incrementUsage(env.DB, usageKey, 'fund');
    return renderFundTemplate(result.factSheet);
  }
  const reason = result.limitations?.[0] ?? 'Gagal mengambil data reksa dana';
  return `❌ ${escapeHtml(reason)}\n\nKetik /help untuk daftar perintah.`;
}

function renderFundTemplate(factSheet: FactSheet): string {
  const computed = factSheet.computed ?? {};
  const meta = factSheet.fund;
  const currency = factSheet.asset.currency || 'IDR';
  const formatNav = (value: number): string =>
    currency === 'IDR'
      ? `Rp${value.toLocaleString('id-ID', { minimumFractionDigits: 4, maximumFractionDigits: 4 })}`
      : formatCurrency(value, currency);
  const formatPct = (value: number): string =>
    `${value > 0 ? '+' : ''}${formatNumber(value, 2)}%`;
  const num = (key: string): number | undefined =>
    typeof computed[key] === 'number' && Number.isFinite(computed[key]) ? computed[key] : undefined;

  const lines: string[] = [];
  lines.push(
    `📈 <b>Reksa Dana: ${escapeHtml(factSheet.asset.symbol)}</b>${factSheet.asset.name ? ` — ${escapeHtml(factSheet.asset.name)}` : ''}`,
  );
  const asOf = factSheet.sources[0]?.asOf ?? factSheet.request.generatedAt;
  lines.push(`🕒 ${escapeHtml(formatWib(asOf))}`);
  if (meta?.fundType || meta?.manager) {
    const details: string[] = [];
    if (meta.fundType) details.push(`Jenis: ${escapeHtml(meta.fundType)}`);
    if (meta.manager) details.push(`Manajer: ${escapeHtml(meta.manager)}`);
    lines.push(`🗂️ ${details.join(' · ')}`);
  }
  lines.push('━━━━━━━━━━━━━━━━━━━━');

  const latestNav = num('latestNav');
  if (latestNav !== undefined) {
    const datePart = meta?.latestDate ? ` per ${meta.latestDate}` : '';
    lines.push(`💰 NAV terakhir: <b>${escapeHtml(formatNav(latestNav))}</b>${datePart}`);
  } else {
    lines.push('💰 NAV terakhir: tidak tersedia');
  }
  const changePct = num('changePct');
  if (changePct !== undefined) {
    lines.push(`📈 Perubahan harian: ${escapeHtml(formatPct(changePct))}`);
  }
  const returns: Array<[string, string]> = [
    ['return30d', '30 hari'],
    ['return90d', '90 hari'],
    ['return365d', '1 tahun'],
  ];
  for (const [key, label] of returns) {
    const value = num(key);
    if (value !== undefined) lines.push(`📊 Return ${label}: ${escapeHtml(formatPct(value))}`);
  }
  const high = num('high52w');
  const low = num('low52w');
  if (high !== undefined && low !== undefined) {
    lines.push(`🧭 Rentang 52 minggu: ${escapeHtml(formatNav(low))} – ${escapeHtml(formatNav(high))}`);
  }
  const navCount = num('navCount');
  if (navCount !== undefined) {
    lines.push(`🧮 Jumlah data NAV: ${navCount} titik`);
  }

  lines.push('━━━━━━━━━━━━━━━━━━━━');
  const sources = factSheet.sources.length
    ? factSheet.sources.map((s, i) => `[${i + 1}] ${escapeHtml(s.name)}`).join(' · ')
    : 'tidak ada';
  lines.push(`🔎 Sumber: ${sources}`);
  for (const lim of factSheet.limitations.slice(0, 3)) {
    lines.push(`⚠️ ${escapeHtml(lim.text)}`);
  }
  if (factSheet.failedProviders.length > 0) {
    lines.push(`❗ Provider gagal: ${escapeHtml(factSheet.failedProviders.join(', '))}`);
  }
  lines.push('━━━━━━━━━━━━━━━━━━━━');
  lines.push('Batas: riset informasi, <b>bukan nasihat keuangan</b>.');
  return lines.join('\n');
}

/** Kirim Telegram; jika gagal, masukkan ke outbox D1 untuk dicoba ulang Cron. */
async function sendWithOutbox(
  env: Env,
  telegram: TelegramClient,
  chatId: number,
  text: string,
): Promise<{ ok: boolean; error?: string }> {
  const sent = await telegram.sendMessage(chatId, text, { parseMode: 'HTML' });
  if (!sent.ok) {
    await enqueueOutbox(env.DB, chatId, text);
    log('warn', 'telegram.outbox_enqueued', {
      chatId,
      error: sent.error,
      chars: text.length,
    });
  }
  return sent;
}

/** /discuss quick: rate limit + kuota harian + grounded LLM (target <1 detik untuk cache hangat). */
async function runRateLimitedDiscuss(
  env: Env,
  telegramUserId: number,
  query: string,
): Promise<string> {
  const clean = sanitizeQuery(query, QUERY_LIMITS.discuss);
  if (!clean.ok) return `❌ ${clean.error}`;
  query = clean.value;
  const usageKey = usageKeyFor(telegramUserId);
  const rule = rateLimitRuleFor('discuss');
  // Cek rate limit, kuota efektif, dan ambil fact sheet (cache D1) paralel.
  const ratePromise = checkRateLimit(
    env.DB,
    usageKey,
    rule.bucket,
    rule.limit,
    rule.windowSeconds,
  );
  const capsPromise = resolveBudgetCaps(env);
  const factPromise = buildDiscussFactSheet(env, query).catch(() => null);
  const [rate, caps] = await Promise.all([ratePromise, capsPromise]);
  if (!rate.allowed) {
    void factPromise;
    log('warn', 'ratelimit.hit', {
      command: 'discuss',
      bucket: rule.bucket,
      retryAfter: rate.retryAfterSeconds,
    });
    return rateLimitMessage(rate.retryAfterSeconds, rule);
  }
  const quota = await tryConsumeUserDailyQuota(env.DB, usageKey, 'discuss', caps.discussDaily);
  if (!quota.allowed) {
    void factPromise;
    return `⏳ Kuota /discuss hari ini habis (${caps.discussDaily}×/hari). Coba lagi besok.`;
  }
  const prefetched = await factPromise;
  try {
    const result = await runDiscuss(env, query, {
      mode: 'quick',
      globalDailyCap: caps.globalLlmDaily,
      ...(prefetched ? { prefetched } : {}),
    });
    return result.text;
  } catch (err) {
    log('error', 'discuss.failed', {
      error: err instanceof Error ? err.message.slice(0, 160) : 'unknown',
    });
    return '❌ Gagal menjawab pertanyaan. Coba lagi sebentar lagi atau gunakan /research.';
  }
}

/**
 * /deep: kirim ACK segera, jalankan analisis mendalam async di worker,
 * lalu kirim hasil (terpotong aman ≤4096 per pesan oleh TelegramClient).
 */
async function handleDeepCommand(
  env: Env,
  args: string,
  telegram: TelegramClient,
  chatId: number,
  userId: string,
  telegramUserId: number,
  updateId: number,
  startedAt: number,
): Promise<void> {
  const cleanQuestion = sanitizeQuery(args, QUERY_LIMITS.deep);
  const question = cleanQuestion.ok ? cleanQuestion.value : '';
  const finish = async (reply: string, mode: string = 'deep') => {
    const sent = await sendWithOutbox(env, telegram, chatId, reply);
    await markMessage(env.DB, updateId, sent.ok ? 'processed' : 'failed', sent.ok ? undefined : sent.error);
    log('info', 'webhook.replied', {
      updateId,
      command: 'deep',
      mode,
      ms: Date.now() - startedAt,
      sent: sent.ok,
    });
    log('info', 'webhook.processed', {
      updateId,
      command: 'deep',
      mode,
      ms: Date.now() - startedAt,
      sent: sent.ok,
    });
  };

  if (!question) {
    if (!cleanQuestion.ok && args.trim()) {
      await finish(`❌ ${cleanQuestion.error}`);
      return;
    }
    await finish('❌ /deep membutuhkan pertanyaan. Contoh: /deep prospek BBCA jangka menengah');
    return;
  }

  const usageKey = usageKeyFor(telegramUserId);
  const rule = rateLimitRuleFor('deep');
  const rate = await checkRateLimit(
    env.DB,
    usageKey,
    rule.bucket,
    rule.limit,
    rule.windowSeconds,
  );
  if (!rate.allowed) {
    log('warn', 'ratelimit.hit', {
      command: 'deep',
      bucket: rule.bucket,
      retryAfter: rate.retryAfterSeconds,
    });
    await finish(rateLimitMessage(rate.retryAfterSeconds, rule));
    return;
  }

  const caps = await resolveBudgetCaps(env);
  const quota = await tryConsumeUserDailyQuota(env.DB, usageKey, 'deep', caps.deepDaily);
  if (!quota.allowed) {
    await finish(`⏳ Kuota /deep hari ini habis (${caps.deepDaily}×/hari). Coba lagi besok.`);
    return;
  }
  const usedShown = Math.min(Math.max(quota.count, 1), caps.deepDaily);

  // ACK dulu supaya pengguna tahu proses async sedang berjalan.
  const ack = await telegram.sendMessage(
    chatId,
    `🧠 Analisis mendalam dimulai. Hasil dikirim setelah selesai (biasanya 5–20 detik).\nKuota /deep hari ini: ${usedShown}/${caps.deepDaily}.`,
    { parseMode: 'HTML' },
  );
  if (!ack.ok) log('warn', 'deep.ack_failed', { updateId, error: ack.error });

  let reply: string;
  try {
    const result = await runDiscuss(env, question, {
      mode: 'deep',
      globalDailyCap: caps.globalLlmDaily,
    });
    reply = result.text;
    log('info', 'deep.completed', {
      updateId,
      ms: result.meta.totalMs,
      source: result.meta.source,
      attempts: result.meta.attempts,
      provider: result.meta.provider,
      facts: result.meta.factsCount,
      citedFacts: result.meta.factIds?.length ?? 0,
    });
  } catch (err) {
    log('error', 'deep.failed', {
      updateId,
      error: err instanceof Error ? err.message.slice(0, 160) : 'unknown',
    });
    reply = '❌ Analisis mendalam gagal. Coba lagi atau gunakan /discuss /research.';
  }

  await audit(env.DB, {
    actorId: userId,
    action: 'deep.completed',
    target: String(updateId),
    detail: { ms: Date.now() - startedAt },
  }).catch(() => undefined);
  await finish(reply);
}

function renderResearchTemplate(factSheet: FactSheet): string {
  const asset = factSheet.asset;
  const computed = factSheet.computed ?? {};
  const price = typeof computed.price === 'number' ? computed.price : undefined;
  const changePct = typeof computed.changePct === 'number' ? computed.changePct : undefined;
  const sma20 =
    typeof computed.sma20 === 'number' ? computed.sma20 : factSheet.indicators?.sma20;
  const rsi14 =
    typeof computed.rsi14 === 'number' ? computed.rsi14 : factSheet.indicators?.rsi14;

  const lines: string[] = [];
  lines.push(
    `📊 <b>${escapeHtml(asset.symbol)}</b>${asset.name ? ` — ${escapeHtml(asset.name)}` : ''}`,
  );
  const asOf = factSheet.sources[0]?.asOf ?? factSheet.request.generatedAt;
  lines.push(`🕒 ${escapeHtml(formatWib(asOf))}`);
  lines.push('━━━━━━━━━━━━━━━━━━━━');

  if (asset.assetClass === 'fx') {
    if (price === undefined) {
      lines.push('💱 Kurs: tidak tersedia');
    } else {
      const base = asset.symbol.slice(0, 3);
      const quote = asset.symbol.slice(3, 6);
      lines.push(`💱 Kurs: 1 ${escapeHtml(base)} = <b>${escapeHtml(formatCurrency(price, quote))}</b>`);
    }
  } else if (price === undefined) {
    lines.push('💰 Harga: tidak tersedia');
  } else {
    lines.push(`💰 Harga: <b>${escapeHtml(formatCurrency(price, asset.currency))}</b>`);
    if (changePct !== undefined) {
      const sign = changePct > 0 ? '+' : '';
      lines.push(`📈 Perubahan: ${sign}${formatNumber(changePct, 2)}%`);
    }
  }

  if (asset.assetClass === 'stock') {
    if (sma20 !== undefined) {
      lines.push(`📊 SMA20: ${escapeHtml(formatCurrency(sma20, asset.currency))}`);
    }
    if (rsi14 !== undefined) {
      const zone =
        rsi14 > 70
          ? 'di atas 70 (overbought)'
          : rsi14 < 30
            ? 'di bawah 30 (oversold)'
            : 'netral (30–70)';
      lines.push(`📉 RSI14: ${formatNumber(rsi14, 1)} · ${zone}`);
    }
    if (factSheet.indicators?.bars !== undefined) {
      lines.push(`🧮 Bar data harian: ${factSheet.indicators.bars}`);
    }
  }

  if (asset.assetClass === 'crypto') {
    if (typeof computed.marketCap === 'number') {
      lines.push(`🏦 Kapitalisasi: ${escapeHtml(formatCompactUsd(computed.marketCap))}`);
    }
    if (typeof computed.volume24h === 'number') {
      lines.push(`🔄 Volume 24j: ${escapeHtml(formatCompactUsd(computed.volume24h))}`);
    }
  }

  lines.push('━━━━━━━━━━━━━━━━━━━━');
  const sources = factSheet.sources.length
    ? factSheet.sources.map((s, i) => `[${i + 1}] ${escapeHtml(s.name)}`).join(' · ')
    : 'tidak ada';
  lines.push(`🔎 Sumber: ${sources}`);
  for (const lim of factSheet.limitations.slice(0, 3)) {
    lines.push(`⚠️ ${escapeHtml(lim.text)}`);
  }
  if (factSheet.failedProviders.length > 0) {
    lines.push(`❗ Provider gagal: ${escapeHtml(factSheet.failedProviders.join(', '))}`);
  }
  lines.push('━━━━━━━━━━━━━━━━━━━━');
  lines.push('Batas: riset informasi, <b>bukan nasihat keuangan</b>. Angka dihitung deterministik dari data sumber.');
  return lines.join('\n');
}

function formatCompactUsd(value: number): string {
  try {
    return new Intl.NumberFormat('id-ID', {
      style: 'currency',
      currency: 'USD',
      notation: 'compact',
      maximumFractionDigits: 2,
    }).format(value);
  } catch {
    return formatCurrency(value, 'USD');
  }
}

function renderNewsTemplate(factSheet: FactSheet, query: string): string {
  const items = factSheet.news ?? [];
  const lines: string[] = [];
  lines.push(`📰 <b>Berita: ${escapeHtml(query)}</b>`);
  lines.push(
    `🕒 ${escapeHtml(formatWib(factSheet.sources[0]?.fetchedAt ?? factSheet.request.generatedAt))}`,
  );
  lines.push('━━━━━━━━━━━━━━━━━━━━');

  if (items.length === 0) {
    lines.push('Tidak ada berita untuk topik ini.');
  } else {
    items.forEach((item, i) => {
      lines.push(`${i + 1}. <b>${escapeHtml(item.title)}</b>`);
      lines.push(`   ${escapeHtml(item.source)} · ${escapeHtml(formatWib(item.publishedAt))}`);
      if (item.url) {
        lines.push(`   <a href="${escapeHtml(item.url)}">Baca berita</a>`);
      }
    });
  }

  lines.push('━━━━━━━━━━━━━━━━━━━━');
  const sources = factSheet.sources
    .map((s, i) => `[${i + 1}] ${escapeHtml(s.name)}`)
    .join(' · ');
  if (sources) lines.push(`🔎 Sumber: ${sources}`);
  for (const lim of factSheet.limitations.slice(0, 2)) {
    lines.push(`⚠️ ${escapeHtml(lim.text)}`);
  }
  lines.push('Batas: riset informasi, <b>bukan nasihat keuangan</b>.');
  return lines.join('\n');
}

function renderTechnicalTemplate(factSheet: FactSheet): string {
  const asset = factSheet.asset;
  const computed = factSheet.computed ?? {};
  const lines: string[] = [];
  lines.push(`📉 <b>Technical Analysis: ${escapeHtml(asset.symbol)}</b>${asset.name ? ` — ${escapeHtml(asset.name)}` : ''}`);
  lines.push(`🕒 ${escapeHtml(formatWib(factSheet.sources[0]?.asOf ?? factSheet.request.generatedAt))}`);
  lines.push('━━━━━━━━━━━━━━━━━━━━');

  if (typeof computed.price === 'number') {
    lines.push(`💰 Harga: <b>${escapeHtml(formatCurrency(computed.price, asset.currency))}</b>`);
  } else {
    lines.push('💰 Harga: tidak tersedia');
  }
  if (typeof computed.changePct === 'number') {
    const sign = computed.changePct > 0 ? '+' : '';
    lines.push(`📈 Perubahan: ${sign}${formatNumber(computed.changePct, 2)}%`);
  }
  if (typeof computed.sma20 === 'number') {
    lines.push(`📊 SMA20: ${escapeHtml(formatCurrency(computed.sma20, asset.currency))}`);
  }
  if (typeof computed.sma50 === 'number') {
    lines.push(`📊 SMA50: ${escapeHtml(formatCurrency(computed.sma50, asset.currency))}`);
  }
  if (typeof computed.rsi14 === 'number') {
    const zone =
      computed.rsi14 > 70
        ? 'di atas 70 (overbought)'
        : computed.rsi14 < 30
          ? 'di bawah 30 (oversold)'
          : 'netral (30–70)';
    lines.push(`📉 RSI14: ${formatNumber(computed.rsi14, 1)} · ${zone}`);
  }
  if (typeof computed.macd === 'number') {
    let line = `📐 MACD (12,26,9): ${escapeHtml(formatNumber(computed.macd, 4))}`;
    if (typeof computed.macdSignal === 'number') {
      line += ` · Signal ${escapeHtml(formatNumber(computed.macdSignal, 4))}`;
    }
    if (typeof computed.macdHist === 'number') {
      line += ` · Hist ${escapeHtml(formatNumber(computed.macdHist, 4))}`;
    }
    lines.push(line);
  }
  if (typeof computed.high20 === 'number' && typeof computed.low20 === 'number') {
    lines.push(`🧭 Rentang 20 hari: ${escapeHtml(formatCurrency(computed.low20, asset.currency))} – ${escapeHtml(formatCurrency(computed.high20, asset.currency))}`);
  }
  if (factSheet.indicators?.bars !== undefined) {
    lines.push(`🧮 Bar data harian: ${factSheet.indicators.bars}`);
  }
  if (typeof computed.trend === 'number') {
    const trend = computed.trend === 1 ? 'Naik (price > SMA20 > SMA50)' : computed.trend === -1 ? 'Turun (price < SMA20 < SMA50)' : 'Campuran';
    lines.push(`📈 Tren: ${trend}`);
  }

  lines.push('━━━━━━━━━━━━━━━━━━━━');
  const sources = factSheet.sources.length
    ? factSheet.sources.map((s, i) => `[${i + 1}] ${escapeHtml(s.name)}`).join(' · ')
    : 'tidak ada';
  lines.push(`🔎 Sumber: ${sources}`);
  for (const lim of factSheet.limitations.slice(0, 2)) {
    lines.push(`⚠️ ${escapeHtml(lim.text)}`);
  }
  if (factSheet.failedProviders.length > 0) {
    lines.push(`❗ Provider gagal: ${escapeHtml(factSheet.failedProviders.join(', '))}`);
  }
  lines.push('━━━━━━━━━━━━━━━━━━━━');
  lines.push('Batas: riset informasi, <b>bukan nasihat keuangan</b>.');
  return lines.join('\n');
}

// ---------- Handler utama ----------

export async function researchHandler(
  env: Env,
  update: TelegramUpdate,
  deps: { telegram: TelegramClient },
): Promise<void> {
  const msg = update.message;
  if (!msg || !msg.from || msg.from.is_bot || msg.chat.type !== 'private') return;

  const startedAt = Date.now();
  const from = msg.from;
  const text = (msg.text ?? '').slice(0, 2000).trim();
  if (!text) return;

  const parsed = parseCommand(text);

  // Auth: owner otomatis terdaftar; user lain harus ada di allowlist D1.
  const ownerId = Number(env.OWNER_TELEGRAM_ID);
  const isOwner = Number.isFinite(ownerId) && ownerId > 0 && from.id === ownerId;

  // Klaim update, upsert owner, dan /discuss quick berjalan paralel.
  // LLM dimulai paling awal agar latensi total ~= waktu LLM + kirim Telegram.
  const discussPromise =
    isOwner && parsed?.name === 'discuss'
      ? runRateLimitedDiscuss(env, from.id, parsed.args).catch(() => {
          log('error', 'discuss.unhandled_failed', { updateId: update.update_id });
          return '❌ Gagal menjawab pertanyaan. Coba lagi sebentar lagi atau gunakan /research.';
        })
      : undefined;
  const claimPromise = claimUpdateWithChat(env.DB, {
    updateId: update.update_id,
    telegramChatId: msg.chat.id,
    type: 'private',
    command: parsed ? `/${parsed.raw}` : null,
  });
  const ownerPromise = isOwner
    ? upsertOwner(env.DB, from.id, from.username, from.first_name).catch(() => null)
    : undefined;

  const claimed = await claimPromise;
  if (!claimed) return; // duplikat delivery Telegram

  let user: DbUser | null;
  if (ownerPromise) {
    // upsertOwner sekaligus memperbarui last_seen_at: satu query, tanpa SELECT ganda.
    user = await ownerPromise;
  } else {
    user = await getUserByTelegramId(env.DB, from.id);
  }

  if (!user || user.status !== 'active') {
    const denied = 'Bot ini privat dan hanya bisa dipakai pengguna yang diizinkan.';
    await deps.telegram.sendMessage(msg.chat.id, denied, { parseMode: 'HTML' });
    await audit(env.DB, {
      actorId: user?.id,
      action: 'auth.denied',
      target: String(from.id),
      detail: { reason: user ? user.status : 'not_allowlisted' },
    });
    await markMessage(env.DB, update.update_id, 'denied', 'NOT_ALLOWED');
    return;
  }

  // Audit tidak ditunggu di jalur kritis; diselesaikan sebelum handler selesai.
  const auditPromise = audit(env.DB, { actorId: user.id, action: 'auth.allowed' }).catch(
    () => undefined,
  );

  if (user.role !== 'owner') {
    if (await isKillswitchOn(env.DB)) {
      const ks = 'Layanan sedang dihentikan sementara oleh admin.';
      await deps.telegram.sendMessage(msg.chat.id, ks, { parseMode: 'HTML' });
      await markMessage(env.DB, update.update_id, 'denied', 'KILLSWITCH');
      await auditPromise;
      return;
    }
    await touchLastSeen(env.DB, user.id);
  }

  const permissions =
    user.role === 'owner' ? [...PERMISSIONS] : await listPermissions(env.DB, user.id);
  const effectivePermissions: Permission[] = permissions;

  // /deep mengirim ACK lalu hasil akhirnya sendiri (async, 2 pesan).
  if (parsed?.name === 'deep') {
    await handleDeepCommand(
      env,
      parsed.args,
      deps.telegram,
      msg.chat.id,
      user.id,
      from.id,
      update.update_id,
      startedAt,
    );
    await auditPromise;
    return;
  }

  const usageKey = usageKeyFor(from.id);
  const commandKey = parsed ? parsed.name : 'free_text';
  const enforceRateLimit = async (): Promise<string | null> => {
    const rule = rateLimitRuleFor(commandKey);
    const rate = await checkRateLimit(
      env.DB,
      usageKey,
      rule.bucket,
      rule.limit,
      rule.windowSeconds,
    );
    if (rate.allowed) return null;
    log('warn', 'ratelimit.hit', {
      updateId: update.update_id,
      command: commandKey,
      bucket: rule.bucket,
      retryAfter: rate.retryAfterSeconds,
    });
    return rateLimitMessage(rate.retryAfterSeconds, rule);
  };

  let reply: string;
  const limited = parsed?.name === 'discuss' ? null : await enforceRateLimit();

  if (limited) {
    reply = limited;
  } else if (!parsed) {
    reply = await handleFreeText(env, text, deps, msg.chat.id, usageKey, effectivePermissions);
  } else if (parsed.name === 'start') {
    reply = startText(user.display_name ?? user.username ?? 'kamu');
  } else if (parsed.name === 'help') {
    reply = helpText(user.role);
  } else if (parsed.name === 'whoami') {
    reply = whoamiText(user, effectivePermissions);
  } else if (parsed.name === 'research') {
    reply = await respondWithResearch(env, parsed.args, deps.telegram, msg.chat.id, usageKey, effectivePermissions);
  } else if (parsed.name === 'news') {
    reply = await respondWithNews(env, parsed.args || 'market', deps.telegram, msg.chat.id, usageKey, effectivePermissions);
  } else if (parsed.name === 'ta') {
    reply = await respondWithTa(env, parsed.args, deps.telegram, msg.chat.id, usageKey, effectivePermissions);
  } else if (parsed.name === 'fund') {
    reply = await respondWithFund(env, parsed.args, deps.telegram, msg.chat.id, usageKey, effectivePermissions);
  } else if (parsed.name === 'discuss') {
    reply = discussPromise
      ? await discussPromise
      : await runRateLimitedDiscuss(env, from.id, parsed.args);
  } else if (ADMIN_COMMANDS.has(parsed.name as AdminCommand)) {
    reply = await handleAdminCommand(
      env,
      user,
      effectivePermissions,
      parsed.name as AdminCommand,
      parsed.args,
    );
  } else if (parsed.name === 'status') {
    reply = user.role === 'owner'
      ? await buildStatusText(env)
      : '⛔ /status hanya untuk owner.';
  } else {
    reply = `Perintah /${escapeHtml(parsed.raw)} belum tersedia. Ketik /help.`;
  }

  const sent = await sendWithOutbox(env, deps.telegram, msg.chat.id, reply);
  const repliedMs = Date.now() - startedAt;
  log('info', 'webhook.replied', {
    updateId: update.update_id,
    command: parsed ? parsed.name : 'free_text',
    ms: repliedMs,
    sent: sent.ok,
    chars: reply.length,
  });
  await markMessage(
    env.DB,
    update.update_id,
    sent.ok ? 'processed' : 'failed',
    sent.ok ? undefined : sent.error,
  );
  await auditPromise;
  log('info', 'webhook.processed', {
    updateId: update.update_id,
    command: parsed ? parsed.name : 'free_text',
    ms: Date.now() - startedAt,
    sent: sent.ok,
  });
}

async function handleFreeText(
  env: Env,
  text: string,
  deps: { telegram: TelegramClient },
  chatId: number,
  usageKey: string,
  permissions: Permission[],
): Promise<string> {
  const lower = text.trim().toLowerCase();
  const greetings = ['halo', 'hai', 'hi', 'hello', 'pagi', 'siang', 'selamat pagi', 'selamat siang', 'selamat malam', 'assalamualaikum', 'oke', 'ok', 'tes', 'test', 'tidak', 'iya', 'ya'];
  if (greetings.includes(lower)) {
    return [
      `Halo! Saya <b>HYDRA</b>, asisten riset keuangan privat untuk saham (IDX & global), forex, reksa dana, komoditas, indeks, dan kripto.`,
      '',
      'Ketik /help untuk daftar perintah, atau /research &lt;aset&gt;, /news &lt;topik&gt;, /ta &lt;aset&gt;.',
    ].join('\n');
  }
  const m = /^(riset|research)\s+(.+)$/i.exec(text);
  if (m) {
    return respondWithResearch(env, m[2]!, deps.telegram, chatId, usageKey, permissions);
  }
  const n = /^(berita|news)\s+(.+)$/i.exec(text);
  if (n) {
    return respondWithNews(env, n[2]!, deps.telegram, chatId, usageKey, permissions);
  }
  const t = /^(ta|analisis teknikal)\s+(.+)$/i.exec(text);
  if (t) {
    return respondWithTa(env, t[2]!, deps.telegram, chatId, usageKey, permissions);
  }
  const f = /^(fund|reksa dana)\s+(.+)$/i.exec(text);
  if (f) {
    return respondWithFund(env, f[2]!, deps.telegram, chatId, usageKey, permissions);
  }
  if (!/\s/.test(text) && text.length >= 2) {
    return respondWithResearch(env, text, deps.telegram, chatId, usageKey, permissions);
  }
  return [
    'Saya hanya bisa memproses beberapa bentuk:',
    '• /research &lt;aset&gt; (mis. /research BBCA.JK, /research kaspa)',
    '• /news &lt;topik&gt; (mis. /news saham di amerika)',
    '• /ta &lt;aset&gt; (mis. /ta BBCA.JK)',
    '• /fund &lt;kode&gt; (reksa dana, mis. /fund KODE)',
    '• /discuss &lt;pertanyaan&gt; (mis. /discuss di kondisi market koin apa yang naik)',
    '• /deep &lt;pertanyaan&gt; (analisis mendalam, async)',
    'Ketik /help untuk daftar perintah.',
  ].join('\n');
}
