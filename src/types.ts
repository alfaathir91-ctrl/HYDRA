export interface Env {
  DB: D1Database;
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_WEBHOOK_SECRET: string;
  OWNER_TELEGRAM_ID: string;
  DEFAULT_LOCALE?: string;
  GEMINI_API_KEY?: string;
  GROQ_API_KEY?: string;
  /** Opsional: override nama model tanpa deploy ulang kode. */
  GEMINI_MODEL?: string;
  GROQ_MODEL?: string;
  /** Opsional: kuota harian /discuss per pengguna (default 100). */
  DISCUSS_DAILY_CAP?: string;
  /** Opsional: kuota harian /deep per pengguna (default 20). */
  DEEP_DAILY_CAP?: string;
  /** Opsional: batas panggilan LLM global per hari (default 100). */
  LLM_GLOBAL_DAILY_CALLS?: string;
  /** Hanya untuk development lokal: izinkan webhook tanpa secret. */
  ALLOW_INSECURE_WEBHOOK?: string;
  /** Opsional: API key Twelve Data untuk sumber harga pembanding. */
  TWELVE_DATA_API_KEY?: string;
}

export type Role = 'owner' | 'trusted';
export type UserStatus = 'active' | 'suspended' | 'revoked';

export type AssetClass = 'stock' | 'fx' | 'fund' | 'crypto';

export type Freshness = 'live' | 'delayed' | 'eod' | 'stale';

export type QualityFlag = 'unofficial' | 'partial' | 'estimated' | 'delayed' | 'manual';

export type Capability = 'quote' | 'ohlcv' | 'news' | 'macro' | 'fund-nav';

export interface DataEnvelope<T = unknown> {
  data: T;
  source: string;
  sourceUrl?: string;
  asOf: string;
  fetchedAt: string;
  freshness: Freshness;
  quality: QualityFlag[];
  license?: string;
  attribution?: string;
  note?: string;
  /** Peringatan non-fatal, mis. STALE_CACHE saat provider gagal. */
  warning?: string;
  /** Alasan data stale dipakai. */
  staleReason?: 'provider_error' | 'circuit_open' | 'cache';
  /** Waktu data cache terakhir diambil (ISO) untuk data stale. */
  staleSince?: string;
  /** Umur data cache (detik) saat dikembalikan. */
  ageSeconds?: number;
  cached?: boolean;
}

export interface GroundedFact {
  id: string;
  label: string;
  text: string;
  /** Nilai numerik mentah untuk numeric-trace validator. */
  numerics: number[];
}

export interface FactSheet {
  request: { id: string; command: string; locale: string; generatedAt: string };
  asset: { symbol: string; name?: string; assetClass: AssetClass; currency: string };
  /** Metadata reksa dana (untuk /fund); bukan bagian dari perhitungan numerik. */
  fund?: {
    code: string;
    name: string;
    fundType?: string;
    manager?: string;
    latestDate: string;
    navCount: number;
    matchCount: number;
  };
  indicators?: { bars: number; sma20?: number; rsi14?: number };
  computed: Record<string, number>;
  sources: SourceRef[];
  limitations: Limitation[];
  failedProviders: string[];
  news?: Array<{ title: string; source: string; publishedAt: string; url?: string; relevance: number }>;
  /** Fakta ber-ID untuk grounding LLM (dipakai /discuss dan /deep). */
  facts?: GroundedFact[];
}

export interface SourceRef {
  id: number;
  name: string;
  asOf: string;
  fetchedAt: string;
  freshness: Freshness;
  quality: QualityFlag[];
}

export interface Quote {
  symbol: string;
  name?: string;
  price: number;
  currency: string;
  changePct?: number;
  previousClose?: number;
  marketTime?: string;
  fiftyTwoWeekHigh?: number;
  fiftyTwoWeekLow?: number;
  volume?: number;
}

export interface IndicatorSet {
  bars: number;
  sma20?: number;
  rsi14?: number;
}

export interface Limitation {
  code: string;
  text: string;
}

export interface Candle {
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  /** Adjusted close (split & dividen) bila tersedia dari provider. */
  adjClose?: number;
}

export interface LlmRequest {
  messages: { role: string; content: string }[];
  maxTokens?: number;
  temperature?: number;
  /** Minta output JSON valid (dipakai provider yang mendukung). */
  json?: boolean;
}

export interface LlmResult {
  text: string;
  usage: { promptTokens: number; completionTokens: number; totalTokens: number };
  model: string;
}

/** Telegram Update struct (minimal for webhook handler) */
export interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    from?: {
      id: number;
      is_bot: boolean;
      first_name?: string;
      last_name?: string;
      username?: string;
    };
    chat: {
      id: number;
      first_name?: string;
      last_name?: string;
      username?: string;
      type: 'private' | 'group' | 'supergroup' | 'channel';
    };
    text?: string;
    date: number;
  };
}