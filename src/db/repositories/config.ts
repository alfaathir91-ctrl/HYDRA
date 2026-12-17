export async function getConfig(db: D1Database, key: string): Promise<string | null> {
  const row = await db
    .prepare('SELECT value FROM app_config WHERE key = ?1')
    .bind(key)
    .first<{ value: string }>();
  return row?.value ?? null;
}

export async function getConfigs(
  db: D1Database,
  keys: readonly string[],
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  if (keys.length === 0) return out;
  const placeholders = keys.map((_, i) => `?${i + 1}`).join(', ');
  const rows = await db
    .prepare(`SELECT key, value FROM app_config WHERE key IN (${placeholders})`)
    .bind(...keys)
    .all<{ key: string; value: string }>();
  for (const row of rows.results ?? []) {
    if (typeof row?.key === 'string' && typeof row?.value === 'string') out[row.key] = row.value;
  }
  return out;
}

export async function setConfig(
  db: D1Database,
  key: string,
  value: string,
  updatedBy?: string,
): Promise<void> {
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO app_config (key, value, updated_by, updated_at)
       VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`,
    )
    .bind(key, value, updatedBy ?? null, now)
    .run();
}

export async function deleteConfig(db: D1Database, key: string): Promise<void> {
  await db.prepare('DELETE FROM app_config WHERE key = ?1').bind(key).run();
}

export async function isKillswitchOn(db: D1Database): Promise<boolean> {
  return (await getConfig(db, 'killswitch')) === 'on';
}
