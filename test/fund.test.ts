import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Env } from '../src/types';
import { parseCsv, parseFundCsv } from '../src/lib/fund-csv';
import { computeFundMetrics, fundMetricsToComputed } from '../src/analytics/fund-metrics';
import { findFunds, getFundNavs } from '../src/db/repositories/funds';
import { runFundResearch } from '../src/skills/fund-research';
import { createMemoryD1 } from './helpers/sqlite-d1';

function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
}

describe('parseCsv / parseFundCsv', () => {
  it('parses the sample long-format CSV with quoted commas', () => {
    const text = readFileSync('test/fixtures/funds-sample.csv', 'utf8');
    const { rows, errors } = parseFundCsv(text);
    expect(errors).toEqual([]);
    expect(rows.map((r) => r.code)).toEqual(['IDX30', 'MMF01']);
    expect(rows[0]).toMatchObject({
      code: 'IDX30',
      name: 'Reksa Dana Indeks IDX30, Kelas A',
      fundType: 'indeks',
      manager: 'Manajer A',
    });
    expect(rows[0]!.navs).toEqual([
      { date: '2026-12-15', nav: 1234.5678 },
      { date: '2026-12-16', nav: 1250.1234 },
      { date: '2026-12-17', nav: 1260.5 },
    ]);
  });

  it('supports semicolon delimiter, Indonesian decimal comma, and DD/MM/YYYY dates', () => {
    const csv = [
      'kode;nama;jenis;manajer;tanggal;nab',
      'PRIMA1;Dana Prima;campuran;MI C;17/12/2026;1.234,5678',
      'PRIMA1;Dana Prima;campuran;MI C;16/12/2026;1.220,00',
    ].join('\r\n');
    const { rows, errors } = parseFundCsv(csv);
    expect(errors).toEqual([]);
    expect(rows[0]!.navs).toEqual([
      { date: '2026-12-16', nav: 1220 },
      { date: '2026-12-17', nav: 1234.5678 },
    ]);
  });

  it('supports wide format with date columns', () => {
    const csv = [
      'code,name,fund_type,manager,2026-12-15,2026-12-16,2026-12-17',
      'EQ01,Ekuitas Satu,saham,MI D,"1,234.50","1,250.25","1,260.00"',
      'EQ01,Ekuitas Satu,saham,MI D,-,1255.0,',
    ].join('\n');
    const { rows, errors } = parseFundCsv(csv);
    expect(errors).toEqual([]);
    expect(rows).toHaveLength(1);
    // Baris kedua melengkapi tanggal yang belum ada tanpa duplikasi tanggal pertama/kedua.
    expect(rows[0]!.navs).toEqual([
      { date: '2026-12-15', nav: 1234.5 },
      { date: '2026-12-16', nav: 1250.25 },
      { date: '2026-12-17', nav: 1260 },
    ]);
  });

  it('reports invalid rows with line numbers instead of importing them', () => {
    const csv = [
      'code,name,date,nav',
      'OK01,Valid Fund,2026-12-17,1000',
      'X,Too Short Code,2026-12-17,1000',
      'OK02,Missing Nav Date,2026-13-40,1000',
      'OK03,Negative Nav,2026-12-17,-5',
      'OK04,,2026-12-17,1000',
    ].join('\n');
    const { rows, errors } = parseFundCsv(csv);
    expect(rows.map((r) => r.code)).toEqual(['OK01']);
    expect(errors.length).toBeGreaterThanOrEqual(4);
    expect(errors.join(' ')).toMatch(/Baris 3/);
  });

  it('parses quoted newlines in parseCsv', () => {
    expect(parseCsv('a,b\n"baris satu\nbaris dua",2\n')).toEqual([
      ['a', 'b'],
      ['baris satu\nbaris dua', '2'],
    ]);
  });
});

describe('computeFundMetrics', () => {
  it('computes deterministic NAV, change, trailing returns, and 52w range', () => {
    const metrics = computeFundMetrics([
      { date: '2026-12-17', nav: 1210 },
      { date: '2025-12-16', nav: 950 },
      { date: '2025-12-17', nav: 1000 },
      { date: '2026-09-18', nav: 1050 },
      { date: '2026-11-17', nav: 1100 },
      { date: '2026-12-16', nav: 1200 },
    ]);
    expect(metrics).not.toBeNull();
    expect(metrics!.latestNav).toBe(1210);
    expect(metrics!.latestDate).toBe('2026-12-17');
    expect(metrics!.previousNav).toBe(1200);
    expect(metrics!.changePct).toBeCloseTo((1210 / 1200 - 1) * 100, 6);
    expect(metrics!.return30d).toBeCloseTo(10, 6);
    expect(metrics!.return90d).toBeCloseTo((1210 / 1050 - 1) * 100, 6);
    expect(metrics!.return365d).toBeCloseTo(21, 6);
    expect(metrics!.high52w).toBe(1210);
    expect(metrics!.low52w).toBe(1000); // 950 di luar jendela 365 hari
    expect(metrics!.navCount).toBe(6);
    const computed = fundMetricsToComputed(metrics!);
    expect(computed).toMatchObject({ latestNav: 1210, navCount: 6 });
    expect(computed.return30d).toBeCloseTo(10, 6);
    expect(computed.return90d).toBeCloseTo((1210 / 1050 - 1) * 100, 6);
  });

  it('omits trailing returns that history cannot support and ignores invalid points', () => {
    const metrics = computeFundMetrics([
      { date: '2026-12-16', nav: 1000 },
      { date: '2026-12-16', nav: 1010 }, // duplikat → nilai terakhir menang
      { date: '2026-12-17', nav: 1020 },
      { date: 'bad-date', nav: 500 },
      { date: '2026-12-15', nav: 0 },
      { date: '2026-12-14', nav: Number.NaN },
    ]);
    expect(metrics).not.toBeNull();
    expect(metrics!.navCount).toBe(2);
    expect(metrics!.previousNav).toBe(1010);
    expect(metrics!.return30d).toBeUndefined();
    expect(metrics!.return90d).toBeUndefined();
    expect(metrics!.return365d).toBeUndefined();
    expect(computeFundMetrics([{ date: 'bad', nav: 10 }])).toBeNull();
  });

  it('handles a single NAV point', () => {
    const metrics = computeFundMetrics([{ date: '2026-12-17', nav: 1234.5 }]);
    expect(metrics).toMatchObject({ latestNav: 1234.5, latestDate: '2026-12-17', navCount: 1 });
    expect(metrics!.changePct).toBeUndefined();
    expect(metrics!.return30d).toBeUndefined();
  });
});

describe('fund repository & runFundResearch', () => {
  it('finds funds by code/name, escapes LIKE wildcards, and reads NAVs ascending', async () => {
    const { db } = createMemoryD1();
    const now = new Date().toISOString();
    await db
      .prepare(
        `INSERT INTO funds (code, name, fund_type, manager, currency, source, updated_at)
         VALUES ('EQ01', 'Reksa Dana Ekuitas Prima', 'saham', 'MI A', 'IDR', 'fixture', ?1)`,
      )
      .bind(now)
      .run();
    await db
      .prepare(
        `INSERT INTO fund_navs (code, nav_date, nav, created_at)
         VALUES ('EQ01', '2026-12-16', 1000, ?1), ('EQ01', '2026-12-17', 1010, ?1)`,
      )
      .bind(now)
      .run();

    expect((await findFunds(db, 'eq01'))[0]?.name).toBe('Reksa Dana Ekuitas Prima');
    expect((await findFunds(db, 'ekuitas'))[0]?.code).toBe('EQ01');
    expect(await findFunds(db, '%')).toEqual([]);
    expect(await findFunds(db, '_')).toEqual([]);
    const navs = await getFundNavs(db, 'EQ01');
    expect(navs.map((n) => n.nav_date)).toEqual(['2026-12-16', '2026-12-17']);
  });

  it('builds a grounded fund fact sheet with deterministic metrics and limitations', async () => {
    const { db } = createMemoryD1();
    const now = new Date().toISOString();
    await db
      .prepare(
        `INSERT INTO funds (code, name, fund_type, manager, currency, source, updated_at)
         VALUES ('IDX30', 'Reksa Dana Indeks IDX30', 'indeks', 'Manajer A', 'IDR', 'Dataset uji', ?1)`,
      )
      .bind(now)
      .run();
    const d0 = isoDaysAgo(365);
    const d90 = isoDaysAgo(90);
    const d30 = isoDaysAgo(30);
    const d1 = isoDaysAgo(1);
    const d0Today = isoDaysAgo(0);
    const insertNav = db.prepare(
      'INSERT INTO fund_navs (code, nav_date, nav, created_at) VALUES (?1, ?2, ?3, ?4)',
    );
    for (const [date, nav] of [
      [d0, 1000],
      [d90, 1050],
      [d30, 1100],
      [d1, 1200],
      [d0Today, 1210],
    ] as const) {
      await insertNav.bind('IDX30', date, nav, now).run();
    }

    const env = { DB: db } as unknown as Env;
    const result = await runFundResearch(env, 'idx30');
    const sheet = result.data;
    expect(sheet.asset).toMatchObject({
      symbol: 'IDX30',
      name: 'Reksa Dana Indeks IDX30',
      assetClass: 'fund',
      currency: 'IDR',
    });
    expect(sheet.fund).toMatchObject({
      code: 'IDX30',
      fundType: 'indeks',
      manager: 'Manajer A',
      navCount: 5,
      matchCount: 1,
    });
    expect(sheet.computed.latestNav).toBe(1210);
    expect(sheet.computed.changePct).toBeCloseTo((1210 / 1200 - 1) * 100, 6);
    expect(sheet.computed.return30d).toBeCloseTo(10, 6);
    expect(sheet.computed.return90d).toBeCloseTo((1210 / 1050 - 1) * 100, 6);
    expect(sheet.computed.return365d).toBeCloseTo(21, 6);
    expect(sheet.sources[0]?.quality).toEqual(['manual']);
    expect(sheet.sources[0]?.name).toBe('Dataset uji');
    expect(sheet.limitations.map((l) => l.code)).toContain('DATA_MANUAL');
    expect(sheet.limitations.map((l) => l.code)).not.toContain('NAV_STALE');
    expect(result.freshness).toBe('eod');
  });

  it('reports stale NAV, multiple matches, and not-found errors clearly', async () => {
    const { db } = createMemoryD1();
    const old = '2020-01-02T00:00:00.000Z';
    await db
      .prepare(
        `INSERT INTO funds (code, name, fund_type, manager, currency, source, updated_at) VALUES
         ('OLD1', 'Dana Lama', 'campuran', NULL, 'IDR', NULL, ?1),
         ('OLD2', 'Dana Lama Kedua', 'campuran', NULL, 'IDR', NULL, ?1)`,
      )
      .bind(old)
      .run();
    await db
      .prepare(
        `INSERT INTO fund_navs (code, nav_date, nav, created_at) VALUES
         ('OLD1', '2020-01-02', 1000, ?1), ('OLD2', '2020-01-02', 2000, ?1)`,
      )
      .bind(old)
      .run();

    const env = { DB: db } as unknown as Env;
    const result = await runFundResearch(env, 'lama');
    expect(result.data.fund?.matchCount).toBe(2);
    expect(result.data.computed.matchCount).toBe(2);
    expect(result.data.limitations.map((l) => l.code)).toEqual(
      expect.arrayContaining(['NAV_STALE', 'MULTI_MATCH', 'DATA_MANUAL']),
    );
    expect(result.freshness).toBe('stale');

    await expect(runFundResearch(env, 'tidakada')).rejects.toThrow(/FUND_NOT_FOUND/);
    await expect(runFundResearch({} as Env, 'OLD1')).rejects.toThrow(/FUND_DATA_UNAVAILABLE/);
  });
});
