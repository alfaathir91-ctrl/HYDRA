/** Fake D1 minimal untuk unit test (handler SQL sederhana, tanpa SQLite asli). */

export interface FakeD1Reply {
  first?: unknown;
  results?: unknown[];
  changes?: number;
}

export function createFakeD1(
  handle: (sql: string, args: unknown[]) => FakeD1Reply | undefined,
): D1Database {
  const makeStatement = (sql: string) => {
    let bound: unknown[] = [];
    const statement = {
      bind(...args: unknown[]) {
        bound = args;
        return statement;
      },
      async first<T>(): Promise<T | null> {
        return ((handle(sql, bound)?.first ?? null) as T | null);
      },
      async all<T>(): Promise<{ results: T[] }> {
        return { results: (handle(sql, bound)?.results ?? []) as T[] };
      },
      async run(): Promise<{ meta: { changes: number } }> {
        return { meta: { changes: handle(sql, bound)?.changes ?? 0 } };
      },
    };
    return statement;
  };

  return {
    prepare: makeStatement,
    async batch(statements: unknown[]) {
      return statements.map(() => ({ meta: { changes: 1 } }));
    },
  } as unknown as D1Database;
}

/** Fake D1 dengan tabel market_cache in-memory (untuk cache/store + providers/http). */
export function createCacheDb(): {
  db: D1Database;
  store: Map<string, { payload: string; fetched_at: string; expires_at: string }>;
} {
  const store = new Map<string, { payload: string; fetched_at: string; expires_at: string }>();
  const db = createFakeD1((sql, args) => {
    if (sql.startsWith('SELECT payload, fetched_at, expires_at FROM market_cache')) {
      const row = store.get(String(args[0]));
      return { first: row };
    }
    if (sql.startsWith('INSERT INTO market_cache')) {
      const [key, payload, fetchedAt, expiresAt] = args as [string, string, string, string];
      store.set(key, { payload, fetched_at: fetchedAt, expires_at: expiresAt });
      return { changes: 1 };
    }
    if (sql.startsWith('DELETE FROM market_cache')) {
      if (sql.includes('WHERE key =')) store.delete(String(args[0]));
      return { changes: 1 };
    }
    return {};
  });
  return { db, store };
}
