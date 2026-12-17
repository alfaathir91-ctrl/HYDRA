import type { Env, FactSheet } from '../types';
import type { TelegramUpdate } from '../telegram/webhook';
import type { TelegramClient } from '../telegram/client';
import { PERMISSIONS } from '../auth/permissions';
import type { Permission } from '../auth/permissions';
import { escapeHtml } from '../telegram/format';
import { log } from '../lib/logger';
import { runDiscuss } from '../discuss/engine';
import { buildStatusText } from '../status/status';
import { buildDiscussFactSheet } from '../skills/discuss-grounding';
import {
  checkRateLimit,
  enqueueOutbox,
  getUsageToday,
  incrementUsage,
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
import { resolveResearchTarget } from '../skills/research-resolver';
import { validateDraft } from '../validation/research-validation';

type SkillId = 'stock-research' | 'fx-research' | 'crypto-research' | 'news-intelligence' | 'technical-analysis';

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

async function respondWithResearch(
  env: Env,
  query: string,
  telegram: TelegramClient,
  chatId: number,
  userId: string,
  permissions: Permission[],
): Promise<string> {
  const target = await resolveResearchTarget(env, query);
  if ('error' in target) {
    return `❌ ${escapeHtml(target.error)}\n\nKetik /help untuk daftar perintah.`;
  }
  const result = await executeSkill(
    target.skill,
    { symbol: target.symbol, assetClass: target.assetClass, yahooSymbol: target.yahooSymbol, locale: 'id' },
    env,
    telegram,
    chatId,
    userId,
    permissions,
  );
  if (result.success && result.factSheet) {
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
  userId: string,
  permissions: Permission[],
): Promise<string> {
  const result = await executeSkill(
    'news-intelligence',
    { symbol: query || 'market', locale: 'id' },
    env,
    telegram,
    chatId,
    userId,
    permissions,
  );
  if (result.success && result.factSheet) {
    return renderNewsTemplate(result.factSheet, query || 'market');
  }
  const reason = result.limitations?.[0] ?? 'Gagal mengambil berita';
  return `❌ ${escapeHtml(reason)}\n\nKetik /help untuk daftar perintah.`;
}

async function respondWithTa(
  env: Env,
  query: string,
  telegram: TelegramClient,
  chatId: number,
  userId: string,
  permissions: Permission[],
): Promise<string> {
  if (!query.trim()) {
    return '❌ /ta membutuhkan aset. Contoh: /ta BBCA.JK, /ta kaspa, /ta USDIDR.';
  }
  const result = await executeSkill(
    'technical-analysis',
    { symbol: query.trim() },
    env,
    telegram,
    chatId,
    userId,
    permissions,
  );
  if (result.success && result.factSheet) {
    return renderTechnicalTemplate(result.factSheet);
  }
  const reason = result.limitations?.[0] ?? 'Gagal menjalankan /ta';
  return `❌ ${escapeHtml(reason)}\n\nKetik /help untuk daftar perintah.`;
}

function formatRetryWait(seconds: number): string {
  if (seconds >= 120) return `${Math.ceil(seconds / 60)} menit`;
  return `${Math.max(1, seconds)} detik`;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const n = raw ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isFinite(n) && n > 0 ? n : fallback;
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

/** /discuss quick: rate limit + grounded LLM (target <1 detik untuk cache hangat). */
async function runRateLimitedDiscuss(
  env: Env,
  telegramUserId: number,
  query: string,
): Promise<string> {
  // Cek rate limit dan ambil fact sheet (cache D1) paralel untuk menghemat ~25-35ms.
  const ratePromise = checkRateLimit(env.DB, `tg:${telegramUserId}`, 'discuss', 20, 60);
  const factPromise = buildDiscussFactSheet(env, query).catch(() => null);
  const rate = await ratePromise;
  if (!rate.allowed) {
    void factPromise;
    return `⏳ Batas /discuss tercapai (20/menit). Coba lagi dalam ${rate.retryAfterSeconds} detik.`;
  }
  const prefetched = await factPromise;
  try {
    const [result] = await Promise.all([
      runDiscuss(env, query, {
        mode: 'quick',
        ...(prefetched ? { prefetched } : {}),
      }),
      incrementUsage(env.DB, `tg:${telegramUserId}`, 'discuss'),
    ]);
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
  const question = args.trim();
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
    await finish('❌ /deep membutuhkan pertanyaan. Contoh: /deep prospek BBCA jangka menengah');
    return;
  }

  const rate = await checkRateLimit(env.DB, `tg:${telegramUserId}`, 'deep', 5, 600);
  if (!rate.allowed) {
    await finish(
      `⏳ Batas /deep tercapai (5 per 10 menit). Coba lagi dalam ${formatRetryWait(rate.retryAfterSeconds)}.`,
    );
    return;
  }

  const cap = parsePositiveInt(env.DEEP_DAILY_CAP, 20);
  const usedBefore = await getUsageToday(env.DB, userId, 'deep');
  if (usedBefore >= cap) {
    await finish(`⏳ Kuota /deep hari ini habis (${cap}×/hari). Coba lagi besok.`);
    return;
  }
  const used = await incrementUsage(env.DB, userId, 'deep');
  const usedShown = Math.max(usedBefore + 1, used, 1);

  // ACK dulu supaya pengguna tahu proses async sedang berjalan.
  const ack = await telegram.sendMessage(
    chatId,
    `🧠 Analisis mendalam dimulai. Hasil dikirim setelah selesai (biasanya 5–20 detik).\nKuota /deep hari ini: ${Math.min(usedShown, cap)}/${cap}.`,
    { parseMode: 'HTML' },
  );
  if (!ack.ok) log('warn', 'deep.ack_failed', { updateId, error: ack.error });

  let reply: string;
  try {
    const result = await runDiscuss(env, question, { mode: 'deep' });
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

  let reply: string;

  if (!parsed) {
    reply = await handleFreeText(env, text, deps, msg.chat.id, user.id, effectivePermissions);
  } else if (parsed.name === 'start') {
    reply = startText(user.display_name ?? user.username ?? 'kamu');
  } else if (parsed.name === 'help') {
    reply = helpText(user.role);
  } else if (parsed.name === 'whoami') {
    reply = whoamiText(user, effectivePermissions);
  } else if (parsed.name === 'research') {
    reply = await respondWithResearch(env, parsed.args, deps.telegram, msg.chat.id, user.id, effectivePermissions);
  } else if (parsed.name === 'news') {
    reply = await respondWithNews(env, parsed.args || 'market', deps.telegram, msg.chat.id, user.id, effectivePermissions);
  } else if (parsed.name === 'ta') {
    reply = await respondWithTa(env, parsed.args, deps.telegram, msg.chat.id, user.id, effectivePermissions);
  } else if (parsed.name === 'discuss') {
    reply = discussPromise
      ? await discussPromise
      : await runRateLimitedDiscuss(env, from.id, parsed.args);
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
  userId: string,
  permissions: Permission[],
): Promise<string> {
  const lower = text.trim().toLowerCase();
  const greetings = ['halo', 'hai', 'hi', 'hello', 'pagi', 'siang', 'selamat pagi', 'selamat siang', 'selamat malam', 'assalamualaikum', 'oke', 'ok', 'tes', 'test', 'tidak', 'iya', 'ya'];
  if (greetings.includes(lower)) {
    return [
      `Halo! Saya <b>HYDRA</b>, asisten riset keuangan privat untuk saham (IDX & global), forex, reksa dana, komoditas, indeks, dan kripto.`,
      '',
      'Ketik /help untuk daftar perintah, atau /research <aset>, /news <topik>, /ta <aset>.',
    ].join('\n');
  }
  const m = /^(riset|research)\s+(.+)$/i.exec(text);
  if (m) {
    return respondWithResearch(env, m[2]!, deps.telegram, chatId, userId, permissions);
  }
  const n = /^(berita|news)\s+(.+)$/i.exec(text);
  if (n) {
    return respondWithNews(env, n[2]!, deps.telegram, chatId, userId, permissions);
  }
  const t = /^(ta|analisis teknikal)\s+(.+)$/i.exec(text);
  if (t) {
    return respondWithTa(env, t[2]!, deps.telegram, chatId, userId, permissions);
  }
  if (!/\s/.test(text) && text.length >= 2) {
    return respondWithResearch(env, text, deps.telegram, chatId, userId, permissions);
  }
  return [
    'Saya hanya bisa memproses beberapa bentuk:',
    '• /research <aset> (mis. /research BBCA.JK, /research kaspa)',
    '• /news <topik> (mis. /news saham di amerika)',
    '• /ta <aset> (mis. /ta BBCA.JK)',
    '• /discuss <pertanyaan> (mis. /discuss di kondisi market koin apa yang naik)',
    '• /deep <pertanyaan> (analisis mendalam, async)',
    'Ketik /help untuk daftar perintah.',
  ].join('\n');
}
