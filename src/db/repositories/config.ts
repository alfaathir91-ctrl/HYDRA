export async function getConfig(db: D1Database, key: string): Promise<string | null> {
  const row = await db
    .prepare('SELECT value FROM app_config WHERE key = ?1')
    .bind(key)
    .first<{ value: string }>();
  return row?.value ?? null;
}

export async function isKillswitchOn(db: D1Database): Promise<boolean> {
  return (await getConfig(db, 'killswitch')) === 'on';
}
