import type { Env, FactSheet, GroundedFact, AssetClass } from '../types';
import { nowIso } from '../lib/time';
import { getCache, setCache } from '../cache/store';
import { fetchProvider } from '../providers/http';
import { fetchYahooChart } from './yahoo-chart';
import { computeChartMetrics } from '../analytics/chart-metrics';
import { runTechnicalAnalysis } from './technical-analysis';
import {
  formatCurrency,
  formatFixed,
  formatNumber,
  formatPercent,
} from '../format/display';

export type DiscussIntent =
  | { kind: 'crypto_market'; topic: string }
  | { kind: 'market_overview'; topic: string }
  | { kind: 'asset'; query: string; topic: string }
  | { kind: 'general'; topic: string };

export interface DiscussFactSheet {
  version: number;
  topic: string;
  intentKind: DiscussIntent['kind'];
  asOf: string;
  generatedAt: string;
  facts: GroundedFact[];
  sources: string[];
  limitations: string[];
  asset?: { symbol: string; name?: string; assetClass: AssetClass; currency: string };
  stale?: boolean;
}

const FIAT_CODES = new Set([
  'USD', 'IDR', 'EUR', 'GBP', 'JPY', 'SGD', 'AUD', 'CAD', 'CHF', 'CNY', 'HKD',
  'MYR', 'THB', 'PHP', 'INR', 'KRW', 'NZD', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK',
  'HUF', 'RON', 'BRL', 'MXN', 'ZAR', 'TRY', 'ILS', 'ISK', 'AED', 'SAR', 'QAR',
  'KWD', 'BHD', 'OMR', 'PKR', 'BDT', 'LKR', 'VND', 'TWD', 'NGN', 'EGP', 'KES',
]);

const CRYPTO_TICKER_TOKENS = new Set([
  'BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'ADA', 'DOGE', 'KAS', 'DOT', 'LINK', 'AVAX',
  'TRX', 'LTC', 'SHIB', 'PEPE', 'TON', 'NEAR', 'APT', 'ARB', 'OP', 'SUI', 'USDT', 'USDC',
]);

// Alias lowercase yang tidak ambigu. Sengaja tanpa "kas", "ada", "dot", "link" dsb.
const ASSET_ALIASES: Record<string, string> = {
  'bbca': 'BBCA.JK', 'bank central asia': 'BBCA.JK', 'bca': 'BBCA.JK',
  'bbri': 'BBRI.JK', 'bank rakyat indonesia': 'BBRI.JK', 'bri': 'BBRI.JK',
  'bmri': 'BMRI.JK', 'bank mandiri': 'BMRI.JK', 'mandiri': 'BMRI.JK',
  'bbni': 'BBNI.JK', 'bni': 'BBNI.JK',
  'tlkm': 'TLKM.JK', 'telkom': 'TLKM.JK', 'telkom indonesia': 'TLKM.JK',
  'asii': 'ASII.JK', 'astra': 'ASII.JK', 'astra international': 'ASII.JK',
  'goto': 'GOTO.JK', 'gojek tokopedia': 'GOTO.JK',
  'antm': 'ANTM.JK', 'antam': 'ANTM.JK', 'adro': 'ADRO.JK', 'adaro': 'ADRO.JK',
  'ptba': 'PTBA.JK', 'unvr': 'UNVR.JK', 'icbp': 'ICBP.JK', 'indf': 'INDF.JK',
  'klbf': 'KLBF.JK', 'smgr': 'SMGR.JK', 'inco': 'INCO.JK', 'amrt': 'AMRT.JK',
  'cpin': 'CPIN.JK', 'mdka': 'MDKA.JK', 'pgas': 'PGAS.JK', 'bsde': 'BSDE.JK',
  'ctra': 'CTRA.JK', 'brpt': 'BRPT.JK', 'tpia': 'TPIA.JK', 'bren': 'BREN.JK',
  'aapl': 'AAPL', 'apple': 'AAPL', 'msft': 'MSFT', 'microsoft': 'MSFT',
  'nvda': 'NVDA', 'nvidia': 'NVDA', 'tsla': 'TSLA', 'tesla': 'TSLA',
  'googl': 'GOOGL', 'google': 'GOOGL', 'alphabet': 'GOOGL', 'amzn': 'AMZN',
  'amazon': 'AMZN', 'meta': 'META', 'nflx': 'NFLX', 'netflix': 'NFLX', 'spy': 'SPY', 'qqq': 'QQQ',
  'bitcoin': 'bitcoin', 'btc': 'bitcoin', 'ethereum': 'ethereum', 'eth': 'ethereum',
  'solana': 'solana', 'ripple': 'ripple', 'xrp': 'ripple', 'dogecoin': 'dogecoin',
  'doge': 'dogecoin', 'cardano': 'cardano', 'kaspa': 'kaspa', 'bnb': 'bnb',
  'tether': 'tether', 'usdt': 'tether', 'usdc': 'usdc', 'tron': 'tron', 'trx': 'tron',
  'avalanche': 'avalanche', 'avax': 'avalanche', 'polkadot': 'polkadot', 'chainlink': 'chainlink',
  'litecoin': 'litecoin', 'shiba inu': 'shiba-inu', 'shib': 'shiba-inu', 'pepe': 'pepe',
  'toncoin': 'toncoin', 'aptos': 'aptos', 'arbitrum': 'arbitrum', 'optimism': 'optimism',
  'ihsg': '^JKSE', 'idx composite': '^JKSE', 's&p 500': '^GSPC', 's&p500': '^GSPC',
  'sp500': '^GSPC', 'nasdaq': '^IXIC', 'dow jones': '^DJI', 'nikkei': '^N225',
  'hang seng': '^HSI', 'emas': 'GC=F', 'gold': 'GC=F', 'minyak mentah': 'CL=F', 'minyak': 'CL=F',
  'usdidr': 'USDIDR', 'usd/idr': 'USDIDR', 'dolar': 'USDIDR', 'dollar': 'USDIDR',
  'euridr': 'EURIDR', 'eur/usd': 'EURUSD', 'usd/jpy': 'USDJPY', 'sgdidr': 'SGDIDR',
  'jpyidr': 'JPYIDR', 'gbpidr': 'GBPIDR', 'audidr': 'AUDIDR', 'usd': 'USDIDR',
};

const ALIAS_KEYS = Object.keys(ASSET_ALIASES).sort((a, b) => b.length - a.length);

const STOP_UPPER_TOKENS = new Set([
  'RSI', 'MACD', 'SMA', 'EMA', 'MA', 'API', 'LLM', 'AI', 'CPI', 'GDP', 'BI', 'PPI',
  'ETF', 'IPO', 'PER', 'PBV', 'ROE', 'ROA', 'EPS', 'YOY', 'MOM', 'QOQ', 'USD?',
  'THE', 'AND', 'FOR', 'YOU', 'BUY', 'SELL', 'HOLD', 'IDX', 'OJK', 'BI7DRR',
]);

function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasWord(haystack: string, word: string): boolean {
  const re = new RegExp(`(^|[^a-z0-9])${escapeRegex(word)}([^a-z0-9]|$)`, 'i');
  return re.test(haystack);
}

/** Klasifikasikan pertanyaan /discuss menjadi intent grounding. */
export function classifyDiscussQuestion(question: string): DiscussIntent {
  const raw = question.trim();
  const lower = raw.toLowerCase();
  const topic = raw.slice(0, 80);

  // 1) Simbol eksplisit: BBCA.JK, BTC-USD, ^JKSE, USDIDR=X
  const explicit = /\b([A-Za-z]{1,6}\.JK|[A-Za-z]{2,6}-USD|\^[A-Za-z]{2,8}|[A-Za-z]{6}=X)\b/i.exec(raw);
  if (explicit?.[1]) {
    const query = explicit[1].toUpperCase();
    return { kind: 'asset', query, topic };
  }

  // 2) Pasangan FX eksplisit: USD/IDR, EUR-IDR
  const pair = /\b([A-Za-z]{3})[\/\-]([A-Za-z]{3})\b/.exec(raw);
  if (pair?.[1] && pair[2]) {
    const a = pair[1].toUpperCase();
    const b = pair[2].toUpperCase();
    if (FIAT_CODES.has(a) && FIAT_CODES.has(b) && a !== b) {
      return { kind: 'asset', query: `${a}${b}`, topic };
    }
  }

  // 3) Alias nama aset (bitcoin, bbca, ihsg, emas, dll)
  for (const alias of ALIAS_KEYS) {
    if (hasWord(lower, alias)) {
      return { kind: 'asset', query: ASSET_ALIASES[alias]!, topic };
    }
  }

  // 4) Token huruf besar: BBCA, AAPL, BTC, USD
  const upperTokens = raw.match(/\b[A-Z]{2,6}\b/g) ?? [];
  for (const token of upperTokens) {
    if (CRYPTO_TICKER_TOKENS.has(token)) {
      return { kind: 'asset', query: ASSET_ALIASES[token.toLowerCase()] ?? token.toLowerCase(), topic };
    }
    if (FIAT_CODES.has(token)) {
      const pairCode = token === 'IDR' ? 'USDIDR' : `${token}IDR`;
      return { kind: 'asset', query: pairCode, topic };
    }
    if (STOP_UPPER_TOKENS.has(token) || token.length < 4) continue;
    return { kind: 'asset', query: token, topic };
  }

  // 5) Pertanyaan kondisi market kripto (tanpa koin spesifik)
  const cryptoWord = /\b(koin|kripto|crypto|coin|altcoin|token)\b/i.test(lower);
  const tradeWord = /\b(scalping|trading|trader|profit|loss|stop|tp|sl|entry|exit|leverage|long|short|sinyal|signal|modal)\b/i.test(lower);
  const marketMoveWord = /\b(naik|turun|gainers?|losers?|market|pasar|kondisi|prospek|bagus|jelek|rekomendasi|apa yang)\b/i.test(lower);
  if (cryptoWord && (marketMoveWord || tradeWord)) {
    return { kind: 'crypto_market', topic };
  }

  // 6) Kondisi pasar umum
  if (/\b(ihsg|market|pasar|saham|forex|rupiah|ekonomi|makro|hari ini|kondisi|prospek|global)\b/i.test(lower)) {
    return { kind: 'market_overview', topic };
  }

  return { kind: 'general', topic };
}

function fact(idIndex: number, label: string, text: string, numerics: number[]): GroundedFact {
  return {
    id: `F${idIndex}`,
    label,
    text,
    numerics: numerics.filter((n) => Number.isFinite(n)),
  };
}

function pairLimit(text: string, max = 280): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// ---------- Crypto market ----------

interface PaprikaTickerRow {
  id?: string;
  symbol?: string;
  name?: string;
  rank?: number;
  quotes?: {
    USD?: {
      price?: number;
      percent_change_24h?: number;
      market_cap?: number;
    };
  };
}

export async function buildCryptoMarketFactSheet(env: Env): Promise<DiscussFactSheet> {
  const res = await fetchProvider<PaprikaTickerRow[]>(
    'coinpaprika',
    'tickers',
    {
      symbol: 'top',
      assetClass: 'crypto',
      limit: 100,
      cacheTtlSeconds: 300,
      timeoutMs: 4000,
      cacheKey: 'provider:coinpaprika:tickers:top100:usd',
    },
    { env },
  );

  const now = nowIso();
  const base: DiscussFactSheet = {
    version: 2,
    topic: 'Kondisi market kripto (50 koin teratas)',
    intentKind: 'crypto_market',
    asOf: res.envelope.asOf ?? now,
    generatedAt: now,
    facts: [],
    sources: ['CoinPaprika (tickers 50 koin teratas, tidak resmi)'],
    limitations: [
      'Hanya mencakup 50 koin teratas menurut kapitalisasi pasar CoinPaprika, bukan seluruh pasar; data dapat tertunda dan berubah cepat.',
    ],
  };

  if (res.envelope.note || !Array.isArray(res.envelope.data)) {
    base.limitations.push(`Data ticker CoinPaprika tidak tersedia (${res.envelope.note ?? 'no data'}).`);
    return base;
  }

  const universe = res.envelope.data
    .filter((r) => {
      const rank = r?.rank;
      const usd = r?.quotes?.USD;
      return (
        typeof rank === 'number' &&
        rank >= 1 &&
        rank <= 50 &&
        typeof r?.symbol === 'string' &&
        r.symbol.length > 0 &&
        typeof usd?.price === 'number' &&
        Number.isFinite(usd.price) &&
        typeof usd?.percent_change_24h === 'number' &&
        Number.isFinite(usd.percent_change_24h)
      );
    })
    .sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999))
    .slice(0, 50);

  if (universe.length === 0) {
    base.limitations.push('Tidak ada data ticker kripto yang valid.');
    return base;
  }

  const universeSize = universe.length;
  const rows = universe.map((r) => ({
    symbol: (r.symbol ?? '').toUpperCase(),
    name: typeof r.name === 'string' && r.name ? r.name : (r.symbol ?? '').toUpperCase(),
    price: r.quotes!.USD!.price!,
    change: r.quotes!.USD!.percent_change_24h!,
  }));

  const gainers = [...rows].sort((a, b) => b.change - a.change).slice(0, 4);
  const losers = [...rows].sort((a, b) => a.change - b.change).slice(0, 3);
  const up = rows.filter((r) => r.change > 0).length;
  const down = rows.filter((r) => r.change < 0).length;

  const facts: GroundedFact[] = [];
  for (const r of gainers) {
    facts.push(
      fact(
        facts.length + 1,
        `Perubahan 24 jam tinggi: ${r.symbol}`,
        `${r.symbol} (${r.name}) termasuk perubahan 24 jam teratas di antara ${universeSize} koin teratas: harga ${formatCurrency(r.price, 'USD')}, perubahan 24 jam ${formatPercent(r.change)}.`,
        [r.price, r.change],
      ),
    );
  }
  for (const r of losers) {
    facts.push(
      fact(
        facts.length + 1,
        `Perubahan 24 jam lemah: ${r.symbol}`,
        `${r.symbol} (${r.name}) mencatat perubahan 24 jam terlemah di antara ${universeSize} koin teratas: harga ${formatCurrency(r.price, 'USD')}, perubahan 24 jam ${formatPercent(r.change)}.`,
        [r.price, r.change],
      ),
    );
  }
  if (up + down > 0) {
    facts.push(
      fact(
        facts.length + 1,
        'Breadth 24 jam',
        `Dari ${universeSize} koin teratas, ${up} koin mencatat perubahan 24 jam positif dan ${down} koin negatif.`,
        [universeSize, up, down],
      ),
    );
  }

  if (res.envelope.warning === 'STALE_CACHE') {
    base.stale = true;
    base.limitations.push(`Provider gagal; memakai cache ticker terakhir (diambil ${res.envelope.fetchedAt}).`);
  }
  base.facts = facts;
  return base;
}

// ---------- Market overview ----------

export async function buildMarketOverviewFactSheet(env: Env): Promise<DiscussFactSheet> {
  const now = nowIso();
  const base: DiscussFactSheet = {
    version: 2,
    topic: 'Kondisi pasar umum (IHSG, USD/IDR, Bitcoin, S&P 500)',
    intentKind: 'market_overview',
    asOf: now,
    generatedAt: now,
    facts: [],
    sources: ['Yahoo Finance (chart, tidak resmi)'],
    limitations: [
      'Snapshot indikatif dari chart Yahoo (tidak resmi, dapat tertunda); bukan pergerakan seluruh pasar dan bukan nasihat keuangan.',
    ],
  };

  const [ihsg, fx, btc, spx] = await Promise.all([
    fetchYahooChart(env, '^JKSE', { range: '1mo', cacheTtlSeconds: 300, timeoutMs: 3500 }),
    fetchYahooChart(env, 'USDIDR=X', { range: '1mo', cacheTtlSeconds: 300, timeoutMs: 3500 }),
    fetchYahooChart(env, 'BTC-USD', { range: '1mo', cacheTtlSeconds: 300, timeoutMs: 3500 }),
    fetchYahooChart(env, '^GSPC', { range: '1mo', cacheTtlSeconds: 300, timeoutMs: 3500 }),
  ]);

  const facts: GroundedFact[] = [];
  const addMarket = (label: string, text: string, values: number[], warning?: string) => {
    if (values.some((v) => !Number.isFinite(v))) return;
    facts.push(fact(facts.length + 1, label, text, values));
    if (warning === 'STALE_CACHE' && !base.stale) {
      base.stale = true;
      base.limitations.push('Sebagian data memakai cache terakhir karena provider gagal.');
    }
  };

  if (ihsg.data && typeof ihsg.data.price === 'number') {
    const m = computeChartMetrics(ihsg.data);
    const chg = typeof m.changePct === 'number' ? formatPercent(m.changePct) : 'perubahan tidak tersedia';
    addMarket('IHSG', `IHSG (^JKSE): ${formatNumber(ihsg.data.price, 2)} (${chg}).`, [ihsg.data.price, ...(typeof m.changePct === 'number' ? [m.changePct] : [])], ihsg.warning);
  }
  if (fx.data && typeof fx.data.price === 'number') {
    const m = computeChartMetrics(fx.data);
    const chg = typeof m.changePct === 'number' ? formatPercent(m.changePct) : 'perubahan tidak tersedia';
    addMarket('USD/IDR', `Kurs USD/IDR: ${formatCurrency(fx.data.price, 'IDR')} (${chg}).`, [fx.data.price, ...(typeof m.changePct === 'number' ? [m.changePct] : [])], fx.warning);
  }
  if (btc.data && typeof btc.data.price === 'number') {
    const m = computeChartMetrics(btc.data);
    const chg = typeof m.changePct === 'number' ? formatPercent(m.changePct) : 'perubahan tidak tersedia';
    addMarket('Bitcoin', `Bitcoin (BTC-USD): ${formatCurrency(btc.data.price, 'USD')} (${chg}).`, [btc.data.price, ...(typeof m.changePct === 'number' ? [m.changePct] : [])], btc.warning);
  }
  if (spx.data && typeof spx.data.price === 'number') {
    const m = computeChartMetrics(spx.data);
    const chg = typeof m.changePct === 'number' ? formatPercent(m.changePct) : 'perubahan tidak tersedia';
    addMarket('S&P 500', `S&P 500 (^GSPC): ${formatNumber(spx.data.price, 2)} (${chg}).`, [spx.data.price, ...(typeof m.changePct === 'number' ? [m.changePct] : [])], spx.warning);
  }

  if (facts.length === 0) {
    base.limitations.push('Data pasar sedang tidak tersedia dari chart Yahoo.');
  }
  base.facts = facts;
  return base;
}

// ---------- Asset fact sheet ----------

function buildAssetFactSheetFromFactSheet(source: FactSheet): DiscussFactSheet {
  const now = nowIso();
  const computed = source.computed ?? {};
  const asset = source.asset;
  const currency = asset.currency || 'USD';
  const facts: GroundedFact[] = [];

  const add = (label: string, text: string, numerics: number[]) => {
    facts.push(fact(facts.length + 1, label, text, numerics));
  };
  const has = (key: string): number | undefined => {
    const v = computed[key];
    return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
  };

  const displayName = asset.name ? `${asset.symbol} (${asset.name})` : asset.symbol;
  const price = has('price');
  if (price !== undefined) {
    add('Harga', `Harga ${displayName}: ${formatCurrency(price, currency)}.`, [price]);
  }
  const changePct = has('changePct');
  if (changePct !== undefined) {
    add('Perubahan harga', `Perubahan harga ${displayName}: ${formatPercent(changePct)}.`, [changePct]);
  }
  const rsi14 = has('rsi14');
  if (rsi14 !== undefined) {
    const zone = rsi14 > 70 ? 'di atas 70 (overbought)' : rsi14 < 30 ? 'di bawah 30 (oversold)' : 'netral 30–70';
    add('RSI 14 hari', `RSI 14 hari (Wilder) ${displayName}: ${formatFixed(rsi14, 1)} — zona ${zone}.`, [rsi14]);
  }
  const sma20 = has('sma20');
  if (sma20 !== undefined) {
    add('SMA 20 hari', `SMA 20 hari ${displayName}: ${formatCurrency(sma20, currency)}.`, [sma20]);
  }
  const sma50 = has('sma50');
  if (sma50 !== undefined) {
    add('SMA 50 hari', `SMA 50 hari ${displayName}: ${formatCurrency(sma50, currency)}.`, [sma50]);
  }
  const macd = has('macd');
  if (macd !== undefined) {
    const signal = has('macdSignal');
    const hist = has('macdHist');
    let text = `MACD (12,26,9) ${displayName}: ${formatFixed(macd, 4)}`;
    if (signal !== undefined) text += `; signal ${formatFixed(signal, 4)}`;
    if (hist !== undefined) text += `; histogram ${formatFixed(hist, 4)}`;
    text += '.';
    add('MACD', text, [macd, ...(signal !== undefined ? [signal] : []), ...(hist !== undefined ? [hist] : [])]);
  }
  const high20 = has('high20');
  const low20 = has('low20');
  if (high20 !== undefined && low20 !== undefined) {
    add(
      'Rentang 20 hari',
      `Rentang 20 hari ${displayName}: ${formatCurrency(low20, currency)} sampai ${formatCurrency(high20, currency)}.`,
      [low20, high20],
    );
  }
  const trend = has('trend');
  if (trend !== undefined) {
    const trendText =
      trend === 1
        ? 'harga di atas SMA 20 dan SMA 20 di atas SMA 50'
        : trend === -1
          ? 'harga di bawah SMA 20 dan SMA 20 di bawah SMA 50'
          : 'tidak ada tren searah yang jelas antara harga, SMA 20, dan SMA 50';
    add('Tren', `Tren dasar ${displayName}: ${trendText}.`, []);
  }
  const volume = has('volume');
  if (volume !== undefined) {
    add('Volume', `Volume perdagangan ${displayName}: ${formatNumber(volume, 0)}.`, [volume]);
  }

  const sources = source.sources.map((s) => s.name);
  const limitations = source.limitations.map((l) => l.text).slice(0, 2);
  const asOf = source.sources[0]?.asOf ?? source.request.generatedAt;
  return {
    version: 2,
    topic: displayName,
    intentKind: 'asset',
    asOf,
    generatedAt: now,
    facts,
    sources: sources.length > 0 ? [...new Set(sources)] : ['Yahoo Finance (chart, tidak resmi)'],
    limitations,
    asset: { symbol: asset.symbol, name: asset.name, assetClass: asset.assetClass, currency },
    stale: source.limitations.some((l) => l.code === 'STALE_CACHE'),
  };
}

function assetCacheKey(intent: Extract<DiscussIntent, { kind: 'asset' }>): string {
  const safe = intent.query.toLowerCase().replace(/[^a-z0-9._^-]+/g, '_').slice(0, 60);
  return `discuss:facts:v2:asset:${safe}`;
}

/**
 * Alias kripto → simbol Yahoo, supaya /discuss tidak perlu Yahoo search dulu
 * (hemat satu round trip; chart BTC-USD, ETH-USD, dst.).
 */
const CRYPTO_YAHOO_SYMBOLS: Record<string, string> = {
  bitcoin: 'BTC-USD',
  ethereum: 'ETH-USD',
  solana: 'SOL-USD',
  ripple: 'XRP-USD',
  dogecoin: 'DOGE-USD',
  cardano: 'ADA-USD',
  kaspa: 'KAS-USD',
  bnb: 'BNB-USD',
  tether: 'USDT-USD',
  usdc: 'USDC-USD',
  tron: 'TRX-USD',
  avalanche: 'AVAX-USD',
  polkadot: 'DOT-USD',
  chainlink: 'LINK-USD',
  litecoin: 'LTC-USD',
  'shiba-inu': 'SHIB-USD',
  shib: 'SHIB-USD',
  pepe: 'PEPE-USD',
  toncoin: 'TON-USD',
  aptos: 'APT-USD',
  arbitrum: 'ARB-USD',
  optimism: 'OP-USD',
};

async function buildAssetFactSheet(env: Env, intent: Extract<DiscussIntent, { kind: 'asset' }>): Promise<DiscussFactSheet> {
  const now = nowIso();
  const analysisQuery = CRYPTO_YAHOO_SYMBOLS[intent.query.toLowerCase()] ?? intent.query;
  try {
    const result = await runTechnicalAnalysis(env, analysisQuery);
    return buildAssetFactSheetFromFactSheet(result.data);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'gagal mengambil data';
    return {
      version: 2,
      topic: intent.query,
      intentKind: 'asset',
      asOf: now,
      generatedAt: now,
      facts: [],
      sources: [],
      limitations: [pairLimit(message, 260)],
    };
  }
}

function ttlForIntent(intent: DiscussIntent): number {
  if (intent.kind === 'crypto_market') return 600;
  if (intent.kind === 'market_overview') return 600;
  // Cron aset berjalan tiap 5 menit (offset 1 menit); TTL 360 dtk mencegah cache
  // faktual kedaluwarsa di sela-sela prewarm.
  if (intent.kind === 'asset') return 360;
  return 0;
}

export interface BuildDiscussOptions {
  intentOverride?: DiscussIntent;
  /** Cron: abaikan cache fact-sheet yang masih segar untuk menulis ulang data terbaru. */
  forceRefresh?: boolean;
}

/**
 * Bangun (atau ambil dari cache D1) fact sheet ber-ID untuk /discuss dan /deep.
 * Untuk intent general tidak ada data live; LLM hanya menjawab konseptual tanpa angka.
 */
export async function buildDiscussFactSheet(
  env: Env,
  question: string,
  opts: BuildDiscussOptions = {},
): Promise<{ sheet: DiscussFactSheet; intent: DiscussIntent; cached: boolean }> {
  const intent = opts.intentOverride ?? classifyDiscussQuestion(question);
  const now = nowIso();

  if (intent.kind === 'general') {
    return {
      sheet: {
        version: 2,
        topic: intent.topic,
        intentKind: 'general',
        asOf: now,
        generatedAt: now,
        facts: [],
        sources: [],
        limitations: [],
      },
      intent,
      cached: false,
    };
  }

  const cacheKey =
    intent.kind === 'crypto_market'
      ? 'discuss:facts:v2:crypto_market'
      : intent.kind === 'market_overview'
        ? 'discuss:facts:v2:market_overview'
        : assetCacheKey(intent);
  const ttl = ttlForIntent(intent);

  const cached = await getCache<DiscussFactSheet>(env.DB, cacheKey);
  if (cached?.fresh && cached.value.facts.length > 0 && !opts.forceRefresh) {
    return { sheet: { ...cached.value, version: 2 }, intent, cached: true };
  }

  let sheet: DiscussFactSheet;
  if (intent.kind === 'crypto_market') sheet = await buildCryptoMarketFactSheet(env);
  else if (intent.kind === 'market_overview') sheet = await buildMarketOverviewFactSheet(env);
  else sheet = await buildAssetFactSheet(env, intent);

  if (sheet.facts.length === 0 && cached?.value.facts.length && !opts.forceRefresh) {
    // Semua provider gagal dan tidak ada stale provider cache: pakai fact sheet terakhir
    // dengan label jelas agar pengguna tetap mendapat data bertanggal.
    return {
      sheet: {
        ...cached.value,
        version: 2,
        stale: true,
        limitations: [
          ...cached.value.limitations,
          `Provider gagal; memakai cache fakta terakhir (diambil ${cached.fetchedAt}).`,
        ],
      },
      intent,
      cached: true,
    };
  }

  if (sheet.facts.length > 0) {
    await setCache(env.DB, cacheKey, sheet, ttl);
  }
  return { sheet, intent, cached: false };
}

/** Target prewarm cron agar /discuss cepat (cache selalu segar). */
export const DISCUSS_PREWARM_MARKET = [
  'di kondisi market koin apa yang naik',
  'bagaimana kondisi pasar hari ini',
] as const;

export const DISCUSS_PREWARM_ASSETS = ['bitcoin', 'ethereum', 'bbca', 'usdidr'] as const;

export const DISCUSS_PREWARM_QUERIES = [
  ...DISCUSS_PREWARM_MARKET,
  ...DISCUSS_PREWARM_ASSETS,
] as const;

/**
 * Cron tiap 5 menit: segarkan fact sheet cache untuk topik diskusi populer.
 * Tidak melempar error; mengembalikan daftar berhasil/gagal.
 */
export async function refreshDiscussCaches(
  env: Env,
  queries: readonly string[] = DISCUSS_PREWARM_QUERIES,
): Promise<{ refreshed: string[]; failed: string[] }> {
  const refreshed: string[] = [];
  const failed: string[] = [];
  const results = await Promise.allSettled(
    queries.map(async (question) => {
      const { intent, sheet } = await buildDiscussFactSheet(env, question, { forceRefresh: true });
      return { intent, facts: sheet.facts.length };
    }),
  );
  results.forEach((result, i) => {
    const label = queries[i] ?? `item_${i}`;
    if (result.status === 'fulfilled' && result.value.facts > 0) refreshed.push(label);
    else failed.push(label);
  });
  return { refreshed, failed };
}
