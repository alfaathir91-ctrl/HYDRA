/**
 * Batas laju per perintah Telegram (fixed window, disimpan di D1 rate_limits).
 * Semua perintah wajib melewati salah satu aturan ini (atau aturan default).
 */
export interface RateLimitRule {
  bucket: string;
  limit: number;
  windowSeconds: number;
}

export const COMMAND_RATE_LIMITS: Record<string, RateLimitRule> = {
  discuss: { bucket: 'discuss', limit: 20, windowSeconds: 60 },
  deep: { bucket: 'deep', limit: 5, windowSeconds: 600 },
  research: { bucket: 'research', limit: 30, windowSeconds: 60 },
  news: { bucket: 'news', limit: 20, windowSeconds: 60 },
  ta: { bucket: 'ta', limit: 20, windowSeconds: 60 },
  fund: { bucket: 'fund', limit: 20, windowSeconds: 60 },
  status: { bucket: 'status', limit: 20, windowSeconds: 60 },
  users: { bucket: 'admin', limit: 20, windowSeconds: 60 },
  audit: { bucket: 'admin', limit: 20, windowSeconds: 60 },
  killswitch: { bucket: 'admin', limit: 20, windowSeconds: 60 },
  budget: { bucket: 'admin', limit: 20, windowSeconds: 60 },
  start: { bucket: 'general', limit: 60, windowSeconds: 60 },
  help: { bucket: 'general', limit: 60, windowSeconds: 60 },
  whoami: { bucket: 'general', limit: 60, windowSeconds: 60 },
  unknown: { bucket: 'general', limit: 60, windowSeconds: 60 },
  free_text: { bucket: 'general', limit: 60, windowSeconds: 60 },
};

export const DEFAULT_RATE_LIMIT: RateLimitRule = {
  bucket: 'general',
  limit: 60,
  windowSeconds: 60,
};

export function rateLimitRuleFor(command: string): RateLimitRule {
  return COMMAND_RATE_LIMITS[command] ?? DEFAULT_RATE_LIMIT;
}

export function rateLimitWindowLabel(windowSeconds: number): string {
  if (windowSeconds >= 3600) return `${Math.round(windowSeconds / 3600)} jam`;
  if (windowSeconds >= 60) return `${Math.round(windowSeconds / 60)} menit`;
  return `${windowSeconds} detik`;
}

export function rateLimitMessage(retryAfterSeconds: number, rule: RateLimitRule): string {
  return `⏳ Batas ${rule.limit} permintaan/${rateLimitWindowLabel(rule.windowSeconds)} tercapai. Coba lagi dalam ${Math.max(1, retryAfterSeconds)} detik.`;
}
