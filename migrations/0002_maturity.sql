-- 0002_maturity.sql
-- Cache, model health, rate limits/usage, and outbox for retrying failed Telegram sends.

CREATE TABLE IF NOT EXISTS market_cache (
  key        TEXT PRIMARY KEY,
  payload    TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_market_cache_expires ON market_cache(expires_at);

CREATE TABLE IF NOT EXISTS model_health (
  provider   TEXT NOT NULL,
  model      TEXT NOT NULL,
  status     TEXT NOT NULL CHECK (status IN ('ok','failed')),
  latency_ms INTEGER,
  error      TEXT,
  checked_at TEXT NOT NULL,
  PRIMARY KEY (provider, model)
);

CREATE TABLE IF NOT EXISTS usage_daily (
  day     TEXT NOT NULL,
  user_id TEXT NOT NULL,
  kind    TEXT NOT NULL,
  count   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, user_id, kind)
);

CREATE TABLE IF NOT EXISTS rate_limits (
  user_id      TEXT NOT NULL,
  bucket       TEXT NOT NULL,
  window_start TEXT NOT NULL,
  count        INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, bucket, window_start)
);

CREATE TABLE IF NOT EXISTS outbox (
  id          TEXT PRIMARY KEY,
  chat_id     INTEGER NOT NULL,
  payload     TEXT NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  next_try_at TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed')),
  last_error  TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_outbox_due ON outbox(status, next_try_at);

INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (2, '0002_maturity', datetime('now'));
