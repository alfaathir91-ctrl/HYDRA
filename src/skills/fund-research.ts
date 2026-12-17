import type { DataEnvelope, Env, FactSheet } from '../types';
import { nowIso } from '../lib/time';
import { findFunds, getFundNavs } from '../db/repositories/funds';
import { computeFundMetrics, fundMetricsToComputed } from '../analytics/fund-metrics';

const NAV_STALE_DAYS = 7;

function daysBetween(isoDate: string, nowMs: number): number | null {
  const t = Date.parse(`${isoDate}T00:00:00.000Z`);
  if (Number.isNaN(t)) return null;
  return Math.floor((nowMs - t) / 86_400_000);
}

/**
 * Skill: fund-research (/fund)
 * Mencari reksa dana di dataset NAV internal (D1 hasil impor CSV) dan
 * menghitung metrik deterministik: NAV terakhir, perubahan harian, return
 * 30/90/365 hari, rentang 52 minggu. Bukan nasihat keuangan.
 */
export async function runFundResearch(
  env: Env,
  query: string,
): Promise<DataEnvelope<FactSheet>> {
  const q = query.trim();
  if (!q) throw new Error('PARAM_REQUIRED: kode atau nama reksa dana. Contoh: /fund KODE');
  if (!env.DB) throw new Error('FUND_DATA_UNAVAILABLE: database internal belum tersedia.');

  let matches;
  try {
    matches = await findFunds(env.DB, q, 10);
  } catch {
    throw new Error('FUND_DATA_UNAVAILABLE: gagal membaca dataset reksa dana.');
  }
  if (matches.length === 0) {
    throw new Error(
      `FUND_NOT_FOUND: reksa dana "${q}" tidak ada di dataset internal. Coba kode persis (mis. /fund KODE).`,
    );
  }

  const fund = matches[0]!;
  const navRows = await getFundNavs(env.DB, fund.code, 420).catch(() => []);
  if (navRows.length === 0) {
    throw new Error(`FUND_NAV_EMPTY: data NAV untuk ${fund.code} belum diimpor.`);
  }

  const metrics = computeFundMetrics(
    navRows.map((row) => ({ date: row.nav_date, nav: row.nav })),
  );
  if (!metrics) {
    throw new Error(`FUND_NAV_INVALID: data NAV ${fund.code} tidak valid.`);
  }

  const now = nowIso();
  const computed = {
    ...fundMetricsToComputed(metrics),
    matchCount: matches.length,
  };
  const asOf = `${metrics.latestDate}T00:00:00.000Z`;
  const ageDays = daysBetween(metrics.latestDate, Date.now());
  const currency = (fund.currency || 'IDR').toUpperCase();

  const limitations = [
    {
      code: 'DATA_MANUAL',
      text: 'Data NAV berasal dari impor CSV internal (bukan feed real-time); verifikasi ke manajer investasi/APERD resmi sebelum dipakai.',
    },
    {
      code: 'PAST_PERFORMANCE',
      text: 'Kinerja masa lalu tidak menjamin hasil masa depan; return dihitung dari NAV historis tanpa memperhitungkan biaya pembelian/penjualan/perpajakan.',
    },
  ];
  if (ageDays !== null && ageDays > NAV_STALE_DAYS) {
    limitations.unshift({
      code: 'NAV_STALE',
      text: `NAV terakhir bertanggal ${metrics.latestDate} (${ageDays} hari lalu); data mungkin belum diperbarui.`,
    });
  }
  if (matches.length > 1) {
    limitations.push({
      code: 'MULTI_MATCH',
      text: `${matches.length} reksa dana cocok dengan "${q}"; menampilkan ${fund.code}. Gunakan kode persis untuk hasil spesifik.`,
    });
  }

  const factSheet: FactSheet = {
    request: {
      id: crypto.randomUUID(),
      command: 'fund',
      locale: 'id',
      generatedAt: now,
    },
    asset: {
      symbol: fund.code,
      name: fund.name,
      assetClass: 'fund',
      currency,
    },
    fund: {
      code: fund.code,
      name: fund.name,
      ...(fund.fund_type ? { fundType: fund.fund_type } : {}),
      ...(fund.manager ? { manager: fund.manager } : {}),
      latestDate: metrics.latestDate,
      navCount: metrics.navCount,
      matchCount: matches.length,
    },
    computed,
    sources: [
      {
        id: 1,
        name: fund.source || 'Dataset NAV reksa dana internal (impor CSV)',
        asOf,
        fetchedAt: now,
        freshness: ageDays !== null && ageDays > NAV_STALE_DAYS ? 'stale' : 'eod',
        quality: ['manual'],
      },
    ],
    limitations,
    failedProviders: [],
  };

  return {
    data: factSheet,
    source: fund.source || 'fund-dataset',
    asOf,
    fetchedAt: now,
    freshness: ageDays !== null && ageDays > NAV_STALE_DAYS ? 'stale' : 'eod',
    quality: ['manual'],
    attribution: fund.manager ? `Manajer investasi: ${fund.manager}` : undefined,
  };
}
