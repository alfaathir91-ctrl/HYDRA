-- 0003_funds.sql
-- Reksa dana vertical: master data + daily NAV history imported from CSV.

CREATE TABLE IF NOT EXISTS funds (
  code       TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  fund_type  TEXT,
  manager    TEXT,
  currency   TEXT NOT NULL DEFAULT 'IDR',
  source     TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_funds_name ON funds(name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS fund_navs (
  code       TEXT NOT NULL,
  nav_date   TEXT NOT NULL,
  nav        REAL NOT NULL CHECK (nav > 0),
  created_at TEXT NOT NULL,
  PRIMARY KEY (code, nav_date),
  FOREIGN KEY (code) REFERENCES funds(code) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_fund_navs_code_date ON fund_navs(code, nav_date DESC);

INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (3, '0003_funds', datetime('now'));
