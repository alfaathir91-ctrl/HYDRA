export interface LogFields {
  [key: string]: string | number | boolean | undefined;
}

const SECRET_KEYS = new Set(['token', 'secret', 'authorization', 'apiKey', 'api_key']);

export function log(level: 'info' | 'warn' | 'error', event: string, fields: LogFields = {}): void {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    safe[SECRET_KEYS.has(key) ? `${key}_redacted` : key] = value;
  }
  const line = JSON.stringify({ level, event, ts: new Date().toISOString(), ...safe });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}
