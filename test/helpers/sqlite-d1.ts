import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

type SqlValue = string | number | null | bigint | Uint8Array;

interface BoundStatement {
  __sql: string;
  __args: SqlValue[];
  bind(...args: unknown[]): BoundStatement;
  first<T = unknown>(column?: string): Promise<T | null>;
  all<T = unknown>(): Promise<{ results: T[]; success: true; meta: { changes: number } }>;
  run(): Promise<{ success: true; meta: { changes: number; last_row_id: number } }>;
}

function normalizeArg(value: unknown): SqlValue {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') {
    return value;
  }
  if (value instanceof Uint8Array) return value;
  return String(value);
}

function plainRow<T>(row: unknown): T {
  return { ...(row as object) } as T;
}

let migrationSqlCache: string | null = null;

function loadMigrations(): string {
  if (migrationSqlCache !== null) return migrationSqlCache;
  const dir = resolve(process.cwd(), 'migrations');
  const files = readdirSync(dir)
    .filter((name) => /^\d+_.*\.sql$/.test(name))
    .sort();
  migrationSqlCache = files
    .map((file) => readFileSync(resolve(dir, file), 'utf8'))
    .join('\n\n');
  return migrationSqlCache;
}

/**
 * Adapter D1 di atas SQLite in-memory (node:sqlite) untuk integration test.
 * Menjalankan seluruh migrasi asli sehingga SQL produksi ikut teruji.
 */
export function createMemoryD1(options: { migrate?: boolean } = {}): {
  db: D1Database;
  raw: DatabaseSync;
} {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  if (options.migrate !== false) {
    raw.exec(loadMigrations());
  }

  const executeStatement = (sql: string, args: SqlValue[]) => {
    const stmt = raw.prepare(sql);
    return { stmt, params: args };
  };

  const makeStatement = (sql: string, bound: SqlValue[] = []): BoundStatement => {
    const statement: BoundStatement = {
      __sql: sql,
      __args: bound,
      bind(...args: unknown[]) {
        return makeStatement(sql, args.map(normalizeArg));
      },
      async first<T = unknown>(column?: string): Promise<T | null> {
        const { stmt, params } = executeStatement(sql, bound);
        let row: unknown;
        try {
          row = stmt.get(...params);
        } catch (err) {
          // SELECT yang tidak mengembalikan baris pada some drivers → null; error SQL tetap dilempar.
          throw err;
        }
        if (row === undefined) return null;
        if (column) {
          const value = (row as Record<string, unknown>)[column];
          return (value === undefined ? null : value) as T;
        }
        return plainRow<T>(row);
      },
      async all<T = unknown>() {
        const { stmt, params } = executeStatement(sql, bound);
        const rows = stmt.all(...params).map((row) => plainRow<T>(row));
        return { results: rows, success: true as const, meta: { changes: 0 } };
      },
      async run() {
        const { stmt, params } = executeStatement(sql, bound);
        const info = stmt.run(...params);
        return {
          success: true as const,
          meta: {
            changes: Number(info.changes ?? 0),
            last_row_id: Number(info.lastInsertRowid ?? 0),
          },
        };
      },
    };
    return statement;
  };

  const db = {
    prepare(sql: string) {
      return makeStatement(sql);
    },
    async batch(statements: BoundStatement[]) {
      raw.exec('BEGIN');
      try {
        const results = [];
        for (const statement of statements) {
          const { stmt, params } = executeStatement(statement.__sql, statement.__args);
          const info = stmt.run(...params);
          results.push({
            success: true,
            meta: {
              changes: Number(info.changes ?? 0),
              last_row_id: Number(info.lastInsertRowid ?? 0),
            },
          });
        }
        raw.exec('COMMIT');
        return results;
      } catch (err) {
        try {
          raw.exec('ROLLBACK');
        } catch {
          // transaksi mungkin sudah dibatalkan sqlite
        }
        throw err;
      }
    },
    async exec(sql: string) {
      raw.exec(sql);
      return { count: 1, duration: 0 };
    },
    async dump() {
      return new ArrayBuffer(0);
    },
  } as unknown as D1Database;

  return { db, raw };
}
