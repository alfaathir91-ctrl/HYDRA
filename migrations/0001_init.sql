-- 0001_init.sql
-- Core tables for M2: users, permissions, chats, message metadata, audit, config.

CREATE TABLE IF NOT EXISTS schema_migrations (
  version    INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id           TEXT PRIMARY KEY,
  telegram_id  INTEGER NOT NULL UNIQUE,
  username     TEXT,
  display_name TEXT,
  role         TEXT NOT NULL DEFAULT 'trusted' CHECK (role IN ('owner','trusted')),
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','revoked')),
  locale       TEXT NOT NULL DEFAULT 'id',
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  last_seen_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_users_status ON users(status);

CREATE TABLE IF NOT EXISTS user_permissions (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission TEXT NOT NULL CHECK (permission IN (
               'research.stock','research.fx','research.fund','research.crypto',
               'analysis.technical','analysis.scenario','analysis.simulation',
               'admin.users','admin.audit')),
  granted_by TEXT,
  granted_at TEXT NOT NULL,
  PRIMARY KEY (user_id, permission)
);

CREATE TABLE IF NOT EXISTS chats (
  id               TEXT PRIMARY KEY,
  telegram_chat_id INTEGER NOT NULL UNIQUE,
  type             TEXT NOT NULL CHECK (type IN ('private','group','channel')),
  user_id          TEXT,
  created_at       TEXT NOT NULL
);

-- Metadata only. Message text is intentionally not stored.
CREATE TABLE IF NOT EXISTS messages (
  id                  TEXT PRIMARY KEY,
  update_id           INTEGER NOT NULL UNIQUE,
  chat_id             TEXT NOT NULL,
  user_id             TEXT,
  direction           TEXT NOT NULL CHECK (direction IN ('in','out')),
  command             TEXT,
  status              TEXT NOT NULL DEFAULT 'received'
                      CHECK (status IN ('received','processed','denied','failed')),
  error_code          TEXT,
  telegram_message_id INTEGER,
  created_at          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_chat_time ON messages(chat_id, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_user_time ON messages(user_id, created_at);

CREATE TABLE IF NOT EXISTS audit_log (
  id         TEXT PRIMARY KEY,
  actor_id   TEXT,
  action     TEXT NOT NULL,
  target     TEXT,
  detail     TEXT,
  ip_hash    TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_time ON audit_log(created_at);
CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_log(action, created_at);

CREATE TABLE IF NOT EXISTS app_config (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_by TEXT,
  updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO app_config (key, value, updated_at) VALUES ('killswitch', 'off', datetime('now'));
INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (1, '0001_init', datetime('now'));
