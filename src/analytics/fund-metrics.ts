export interface FundNavPoint {
  date: string;
  nav: number;
}

export interface FundMetrics {
  latestNav: number;
  latestDate: string;
  previousNav?: number;
  changePct?: number;
  return30d?: number;
  return90d?: number;
  return365d?: number;
  high52w?: number;
  low52w?: number;
  navCount: number;
  historyDays: number;
}

function dayNumber(date: string): number {
  return Math.floor(Date.parse(`${date}T00:00:00.000Z`) / 86_400_000);
}

function normalizePoints(points: readonly FundNavPoint[]): FundNavPoint[] {
  const byDate = new Map<string, number>();
  for (const point of points) {
    if (!point || typeof point.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(point.date)) continue;
    if (typeof point.nav !== 'number' || !Number.isFinite(point.nav) || point.nav <= 0) continue;
    if (Number.isNaN(Date.parse(`${point.date}T00:00:00.000Z`))) continue;
    byDate.set(point.date, point.nav); // tanggal duplikat: nilai terakhir menang
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, nav]) => ({ date, nav }));
}

function basePointFor(
  points: FundNavPoint[],
  latestDay: number,
  days: number,
): FundNavPoint | undefined {
  const target = latestDay - days;
  let candidate: FundNavPoint | undefined;
  for (const point of points) {
    const day = dayNumber(point.date);
    if (day <= target) candidate = point;
    else break;
  }
  return candidate;
}

function returnSince(latest: FundNavPoint, base: FundNavPoint | undefined): number | undefined {
  if (!base || base.date === latest.date || base.nav <= 0) return undefined;
  const pct = (latest.nav / base.nav - 1) * 100;
  return Number.isFinite(pct) ? pct : undefined;
}

/**
 * Metrik NAV reksa dana deterministik dari deret tanggal ascending/descending.
 * Return N hari dihitung terhadap titik NAV terakhir yang tersedia pada/sebelum
 * tanggal target; jika riwayat belum cukup, metrik tidak dikembalikan.
 */
export function computeFundMetrics(points: readonly FundNavPoint[]): FundMetrics | null {
  const normalized = normalizePoints(points);
  if (normalized.length === 0) return null;
  const latest = normalized[normalized.length - 1]!;
  const previous = normalized.length > 1 ? normalized[normalized.length - 2] : undefined;
  const latestDay = dayNumber(latest.date);
  const firstDay = dayNumber(normalized[0]!.date);

  const changePct = returnSince(latest, previous);
  const return30d = returnSince(latest, basePointFor(normalized, latestDay, 30));
  const return90d = returnSince(latest, basePointFor(normalized, latestDay, 90));
  const return365d = returnSince(latest, basePointFor(normalized, latestDay, 365));

  const yearPoints = normalized.filter((p) => dayNumber(p.date) >= latestDay - 365);
  const yearValues = yearPoints.map((p) => p.nav);

  const metrics: FundMetrics = {
    latestNav: latest.nav,
    latestDate: latest.date,
    navCount: normalized.length,
    historyDays: Math.max(0, latestDay - firstDay),
    ...(previous ? { previousNav: previous.nav } : {}),
    ...(changePct !== undefined ? { changePct } : {}),
    ...(return30d !== undefined ? { return30d } : {}),
    ...(return90d !== undefined ? { return90d } : {}),
    ...(return365d !== undefined ? { return365d } : {}),
    ...(yearValues.length > 0
      ? { high52w: Math.max(...yearValues), low52w: Math.min(...yearValues) }
      : {}),
  };
  return metrics;
}

export function fundMetricsToComputed(metrics: FundMetrics): Record<string, number> {
  const out: Record<string, number> = {
    latestNav: metrics.latestNav,
    navCount: metrics.navCount,
    historyDays: metrics.historyDays,
  };
  for (const key of [
    'previousNav',
    'changePct',
    'return30d',
    'return90d',
    'return365d',
    'high52w',
    'low52w',
  ] as const) {
    const value = metrics[key];
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
  }
  return out;
}
