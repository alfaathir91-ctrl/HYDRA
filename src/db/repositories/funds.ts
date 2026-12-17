export interface FundRow {
  code: string;
  name: string;
  fund_type: string | null;
  manager: string | null;
  currency: string;
  source: string | null;
  updated_at: string;
}

export interface FundNavRow {
  nav_date: string;
  nav: number;
}

const FUND_COLUMNS = 'code, name, fund_type, manager, currency, source, updated_at';

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/** Cari reksa dana berdasarkan kode persis (prioritas) atau potongan nama/kode. */
export async function findFunds(db: D1Database, query: string, limit = 10): Promise<FundRow[]> {
  const q = query.trim();
  if (!q) return [];
  const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 30);
  const pattern = `%${escapeLike(q)}%`;
  const rows = await db
    .prepare(
      `SELECT ${FUND_COLUMNS} FROM funds
       WHERE UPPER(code) = UPPER(?1)
          OR UPPER(name) = UPPER(?1)
          OR LOWER(name) LIKE LOWER(?2) ESCAPE '\\'
          OR LOWER(code) LIKE LOWER(?3) ESCAPE '\\'
       ORDER BY CASE
         WHEN UPPER(code) = UPPER(?1) THEN 0
         WHEN UPPER(name) = UPPER(?1) THEN 1
         WHEN LOWER(code) LIKE LOWER(?4) ESCAPE '\\' THEN 2
         ELSE 3
       END,
       name ASC
       LIMIT ?5`,
    )
    .bind(q, pattern, pattern, `${escapeLike(q)}%`, safeLimit)
    .all<FundRow>();
  return rows.results ?? [];
}

export async function getFundNavs(db: D1Database, code: string, limit = 420): Promise<FundNavRow[]> {
  const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 1000);
  const rows = await db
    .prepare(
      `SELECT nav_date, nav FROM fund_navs
       WHERE code = ?1
       ORDER BY nav_date DESC
       LIMIT ?2`,
    )
    .bind(code, safeLimit)
    .all<FundNavRow>();
  return (rows.results ?? []).slice().reverse();
}
