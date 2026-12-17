import type { Env } from '../types';
import { getConfigs } from '../db/repositories/config';

export interface BudgetCaps {
  /** Kuota harian /discuss per pengguna. */
  discussDaily: number;
  /** Kuota harian /deep per pengguna. */
  deepDaily: number;
  /** Batas panggilan LLM global per hari (semua pengguna). */
  globalLlmDaily: number;
}

export const DEFAULT_BUDGET_CAPS: BudgetCaps = {
  discussDaily: 100,
  deepDaily: 20,
  globalLlmDaily: 100,
};

export type BudgetKind = 'discuss' | 'deep' | 'global';

export interface BudgetKeySpec {
  kind: BudgetKind;
  configKey: string;
  envKey: keyof Pick<Env, 'DISCUSS_DAILY_CAP' | 'DEEP_DAILY_CAP' | 'LLM_GLOBAL_DAILY_CALLS'>;
  field: keyof BudgetCaps;
  label: string;
}

export const BUDGET_KEYS: readonly BudgetKeySpec[] = [
  {
    kind: 'discuss',
    configKey: 'discuss_daily_cap',
    envKey: 'DISCUSS_DAILY_CAP',
    field: 'discussDaily',
    label: '/discuss per pengguna/hari',
  },
  {
    kind: 'deep',
    configKey: 'deep_daily_cap',
    envKey: 'DEEP_DAILY_CAP',
    field: 'deepDaily',
    label: '/deep per pengguna/hari',
  },
  {
    kind: 'global',
    configKey: 'llm_global_daily_calls',
    envKey: 'LLM_GLOBAL_DAILY_CALLS',
    field: 'globalLlmDaily',
    label: 'panggilan LLM global/hari',
  },
];

export const MAX_BUDGET_CAP = 10_000;

/** Parse angka kuota positif; nilai tidak valid/terlalu besar → fallback. */
export function parseCap(raw: string | undefined | null, fallback: number): number {
  if (raw === undefined || raw === null) return fallback;
  const n = Number.parseInt(String(raw), 10);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(n, MAX_BUDGET_CAP);
}

export function envBudgetCaps(env: Partial<Env>): BudgetCaps {
  return {
    discussDaily: parseCap(env.DISCUSS_DAILY_CAP, DEFAULT_BUDGET_CAPS.discussDaily),
    deepDaily: parseCap(env.DEEP_DAILY_CAP, DEFAULT_BUDGET_CAPS.deepDaily),
    globalLlmDaily: parseCap(env.LLM_GLOBAL_DAILY_CALLS, DEFAULT_BUDGET_CAPS.globalLlmDaily),
  };
}

/**
 * Kuota efektif: override app_config (diset owner via /budget) > env > default.
 * Gagal baca D1 tidak boleh memblokir bot → pakai fallback env/default.
 */
export async function resolveBudgetCaps(env: Partial<Env>): Promise<BudgetCaps> {
  const base = envBudgetCaps(env);
  if (!env.DB) return base;
  let stored: Record<string, string> = {};
  try {
    stored = await getConfigs(
      env.DB,
      BUDGET_KEYS.map((k) => k.configKey),
    );
  } catch {
    return base;
  }
  const out: BudgetCaps = { ...base };
  for (const spec of BUDGET_KEYS) {
    const raw = stored[spec.configKey];
    if (raw !== undefined) out[spec.field] = parseCap(raw, base[spec.field]);
  }
  return out;
}

export function budgetSpec(kind: string): BudgetKeySpec | undefined {
  return BUDGET_KEYS.find((spec) => spec.kind === kind);
}
