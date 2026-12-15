# HYDRA — Database Schema (Cloudflare D1 / SQLite)

| Field | Value |
|---|---|
| Document version | 1.0 |
| Date | 2026-12-15 |
| Engine | Cloudflare D1 (SQLite) |
| Related | `TECHNICAL_ARCHITECTURE.md`, `SECURITY_AND_ACCESS_CONTROL.md` |

Conventions: ISO-8601 UTC timestamps stored as `TEXT` (`YYYY-MM-DDTHH:MM:SSZ`); money as `REAL`; IDs as `TEXT` (ULID) unless natural; every table has `created_at`. All queries parameterized.

---

## 1. Entity overview

```
users 1─* user_permissions
users 1─* research_memory
chats 1─* messages
users 1─* analysis_runs 1─* skill_runs
analysis_runs 1─1 data_snapshots
analysis_runs 1─* provider_calls
users 1─* usage_daily
fund_master 1─* fund_nav
app_config (singleton rows)
audit_log, feedback (standalone)
```

---

## 2. DDL

### 2.1 Migrations

```sql
CREATE TABLE schema_migrations (
  version     INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  applied_at  TEXT NOT NULL
);
```

### 2.2 Users and permissions

```sql
CREATE TABLE users (
  id             TEXT PRIMARY KEY,              -- ULID
  telegram_id    INTEGER NOT NULL UNIQUE,        -- numeric Telegram ID
  username       TEXT,                          -- optional, display only
  display_name   TEXT,
  role           TEXT NOT NULL DEFAULT 'trusted'
                 CHECK (role IN ('owner','trusted')),
  status         TEXT NOT NULL DEFAULT 'active'
                 CHECK (status IN ('active','suspended','revoked')),
  locale         TEXT NOT NULL DEFAULT 'id',
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  last_seen_at   TEXT
);
CREATE INDEX idx_users_status ON users(status);

CREATE TABLE user_permissions (
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission  TEXT NOT NULL CHECK (permission IN (
                'research.stock','research.fx','research.fund','research.crypto',
                'analysis.technical','analysis.scenario','analysis.simulation',
                'admin.users','admin.audit')),
  granted_by  TEXT REFERENCES users(id),
  granted_at  TEXT NOT NULL,
  PRIMARY KEY (user_id, permission)
);
```

### 2.3 Chats and messages

```sql
CREATE TABLE chats (
  id            TEXT PRIMARY KEY,
  telegram_chat_id INTEGER NOT NULL UNIQUE,
  type          TEXT NOT NULL CHECK (type IN ('private','group','channel')),
  user_id       TEXT REFERENCES users(id),
  created_at    TEXT NOT NULL
);

-- metadata only; message text is NOT stored by default
CREATE TABLE messages (
  id            TEXT PRIMARY KEY,
  update_id     INTEGER NOT NULL UNIQUE,        -- Telegram dedupe
  chat_id       TEXT NOT NULL REFERENCES chats(id),
  user_id       TEXT REFERENCES users(id),
  direction     TEXT NOT NULL CHECK (direction IN ('in','out')),
  command       TEXT,                          -- '/research'
  status        TEXT NOT NULL DEFAULT 'received'
                CHECK (status IN ('received','processed','denied','failed')),
  error_code    TEXT,
  telegram_message_id INTEGER,
  created_at    TEXT NOT NULL
);
CREATE INDEX idx_messages_chat_time ON messages(chat_id, created_at);
CREATE INDEX idx_messages_user_time ON messages(user_id, created_at);
```

### 2.4 Conversation and research memory

```sql
-- short rolling conversation context per chat
CREATE TABLE chat_memory (
  chat_id     TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
  summary     TEXT NOT NULL,                   -- rolling summary, not raw transcript
  last_asset  TEXT,                            -- e.g. 'BBCA.JK'
  updated_at  TEXT NOT NULL
);

-- durable user notes ("tesis", "pertanyaan terbuka")
CREATE TABLE research_memory (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('thesis','question','note')),
  content     TEXT NOT NULL CHECK (length(content) <= 2000),
  asset       TEXT,
  created_at  TEXT NOT NULL,
  deleted_at  TEXT
);
CREATE INDEX idx_memory_user ON research_memory(user_id, created_at);
```

### 2.5 Analysis runs

```sql
CREATE TABLE analysis_runs (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users(id),
  chat_id        TEXT NOT NULL REFERENCES chats(id),
  command        TEXT NOT NULL,
  intent         TEXT,                         -- from router/classifier
  asset_class    TEXT CHECK (asset_class IN ('stock','fx','fund','crypto')),
  symbol         TEXT,
  status         TEXT NOT NULL
                 CHECK (status IN ('ok','partial','blocked','error')),
  llm_calls      INTEGER NOT NULL DEFAULT 0,
  prompt_tokens  INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd       REAL NOT NULL DEFAULT 0,
  duration_ms    INTEGER,
  error_code     TEXT,
  created_at     TEXT NOT NULL
);
CREATE INDEX idx_runs_user_time ON analysis_runs(user_id, created_at);
CREATE INDEX idx_runs_status ON analysis_runs(status);

CREATE TABLE skill_runs (
  id            TEXT PRIMARY KEY,
  run_id        TEXT NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE,
  skill_id      TEXT NOT NULL,
  skill_version TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('ok','partial','error')),
  output_kind   TEXT,                         -- 'validated' | 'template' | 'refused'
  validation    TEXT,                         -- JSON validation summary
  duration_ms   INTEGER,
  created_at    TEXT NOT NULL
);
CREATE INDEX idx_skill_runs_run ON skill_runs(run_id);

CREATE TABLE data_snapshots (
  id          TEXT PRIMARY KEY,
  run_id      TEXT NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE,
  symbol      TEXT,
  payload     TEXT NOT NULL,                  -- compact JSON fact sheet
  sources     TEXT NOT NULL,                  -- JSON SourceRef[]
  as_of       TEXT,
  fetched_at  TEXT NOT NULL,
  created_at  TEXT NOT NULL
);
CREATE INDEX idx_snapshots_symbol ON data_snapshots(symbol, fetched_at);
```

### 2.6 Provider calls

```sql
CREATE TABLE provider_calls (
  id           TEXT PRIMARY KEY,
  run_id       TEXT REFERENCES analysis_runs(id) ON DELETE SET NULL,
  provider     TEXT NOT NULL,                 -- 'yahoo','frankfurter','coingecko','gdelt'
  capability   TEXT NOT NULL,                 -- 'quote','ohlcv','news','macro'
  url_hash     TEXT,                         -- sha256 of URL, not the URL itself
  http_status  INTEGER,
  latency_ms   INTEGER,
  cache_hit    INTEGER NOT NULL DEFAULT 0,    -- 0/1
  error_code   TEXT,
  created_at   TEXT NOT NULL
);
CREATE INDEX idx_provider_calls_time ON provider_calls(provider, created_at);
```

### 2.7 Usage and budget

```sql
CREATE TABLE usage_daily (
  day          TEXT NOT NULL,                -- YYYY-MM-DD (UTC)
  user_id      TEXT NOT NULL REFERENCES users(id),
  requests     INTEGER NOT NULL DEFAULT 0,
  llm_calls    INTEGER NOT NULL DEFAULT 0,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd     REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (day, user_id)
);

CREATE TABLE usage_global_daily (
  day         TEXT PRIMARY KEY,
  llm_calls   INTEGER NOT NULL DEFAULT 0,
  cost_usd    REAL NOT NULL DEFAULT 0
);
```

### 2.8 Audit

```sql
CREATE TABLE audit_log (
  id          TEXT PRIMARY KEY,
  actor_id    TEXT,                          -- user id or 'system'
  action      TEXT NOT NULL,                 -- 'auth.denied','user.add','killswitch.on',...
  target      TEXT,                          -- user id / setting
  detail      TEXT,                          -- redacted JSON
  ip_hash     TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX idx_audit_time ON audit_log(created_at);
CREATE INDEX idx_audit_action ON audit_log(action, created_at);
```

### 2.9 Feedback

```sql
CREATE TABLE feedback (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id),
  run_id      TEXT REFERENCES analysis_runs(id),
  content     TEXT NOT NULL CHECK (length(content) <= 2000),
  created_at  TEXT NOT NULL
);
```

### 2.10 Config

```sql
CREATE TABLE app_config (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_by  TEXT,
  updated_at  TEXT NOT NULL
);
-- seed: ('killswitch','off'), ('schema_note','...'), ('fund_dataset_version','0')
```

### 2.11 Fund dataset (reksa dana Indonesia)

```sql
CREATE TABLE fund_master (
  fund_id       TEXT PRIMARY KEY,            -- 'BNIAM-DANA-PASAR-UANG-KEMILAU-A'
  code          TEXT UNIQUE,                -- short code from dataset
  name          TEXT NOT NULL,
  manager       TEXT NOT NULL,
  category      TEXT NOT NULL,              -- 'pasar uang','pendapatan tetap','saham','campuran'
  currency      TEXT NOT NULL DEFAULT 'IDR' CHECK (currency IN ('IDR','USD')),
  inception_date TEXT,
  source        TEXT NOT NULL,              -- origin of dataset
  source_url    TEXT,
  is_active     INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX idx_fund_master_name ON fund_master(name);

CREATE TABLE fund_nav (
  fund_id    TEXT NOT NULL REFERENCES fund_master(fund_id) ON DELETE CASCADE,
  nav_date   TEXT NOT NULL,                 -- YYYY-MM-DD
  nav        REAL NOT NULL CHECK (nav > 0),
  aum        REAL,
  source     TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  PRIMARY KEY (fund_id, nav_date)
);
CREATE INDEX idx_fund_nav_date ON fund_nav(nav_date);

CREATE TABLE fund_import_log (
  id          TEXT PRIMARY KEY,
  filename    TEXT NOT NULL,
  rows_ok     INTEGER NOT NULL,
  rows_skipped INTEGER NOT NULL,
  checksum    TEXT NOT NULL,
  imported_by TEXT,
  created_at  TEXT NOT NULL
);
```

### 2.5.1 Sessions (optional explicit state machine)

`chat_memory` above covers conversational state. No separate `sessions` table is needed in MVP; if scenario follow-ups are added post-MVP, use `chat_memory` + `analysis_runs.intent`.

### 2.12 Post-MVP tables (reserved, not migrated in MVP)

```sql
-- watchlist
CREATE TABLE watchlist_items (
  user_id TEXT NOT NULL REFERENCES users(id),
  symbol  TEXT NOT NULL, asset_class TEXT NOT NULL,
  created_at TEXT NOT NULL, PRIMARY KEY (user_id, symbol)
);

-- price alerts (neutral, never trade alerts)
CREATE TABLE price_alerts (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
  symbol TEXT NOT NULL, direction TEXT CHECK (direction IN ('above','below')),
  threshold REAL NOT NULL, status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL, triggered_at TEXT
);
```

---

## 3. Retention

| Table | Retention | Mechanism |
|---|---|---|
| `messages` | 90 days | cron `retention` |
| `provider_calls` | 30 days | cron |
| `analysis_runs`, `skill_runs` | 90 days | cron |
| `data_snapshots` | 30 days | cron |
| `audit_log` | 180 days | cron |
| `usage_daily` | 400 days | cron |
| `fund_nav` | permanent | – |
| `research_memory` | until user deletes | user command |
| `feedback` | 180 days | cron |

`RETENTION_DAYS` env overrides the 90-day defaults where applicable.

---

## 4. Migrations

- Files: `migrations/0001_init.sql`, `0002_fund_dataset.sql`, …
- Applied via `wrangler d1 migrations apply hydra --local|--remote`.
- Every migration is idempotent and recorded in `schema_migrations`.
- Never drop columns in place; add new column → backfill → deprecate in a later release.

---

## 5. Sizing estimate (free tier 500 MB)

| Table | Rows/month (5 users) | Bytes/row | Monthly MB |
|---|---|---|---|
| messages | ~3,000 | ~250 | 0.75 |
| analysis_runs | ~3,000 | ~300 | 0.9 |
| data_snapshots | ~3,000 | ~4 KB | 12 |
| provider_calls | ~12,000 | ~150 | 1.8 |
| audit_log | ~3,500 | ~200 | 0.7 |
| fund_nav | ~1,500 funds × 250 days (yearly) | ~40 | ~15/year |

Well within 500 MB with retention enabled.

---

## 6. Example queries

```sql
-- latest NAV and date for one fund
SELECT nav, nav_date FROM fund_nav
WHERE fund_id = ?1 ORDER BY nav_date DESC LIMIT 1;

-- today's LLM usage for a user
SELECT llm_calls, cost_usd FROM usage_daily
WHERE day = ?1 AND user_id = ?2;

-- recent denials for audit
SELECT actor_id, action, detail, created_at FROM audit_log
WHERE action = 'auth.denied' ORDER BY created_at DESC LIMIT 20;

-- find funds by name fragment
SELECT fund_id, name, manager, category FROM fund_master
WHERE is_active = 1 AND name LIKE '%' || ?1 || '%' LIMIT 3;
```

---

## 7. Data integrity rules

1. `telegram_id` unique and numeric.
2. `messages.update_id` unique (dedupe guarantee).
3. `fund_nav.nav > 0`, `nav_date` not in the future.
4. No raw message text stored by default (column does not exist).
5. Deleting a user cascades permissions and memory; runs are retained for audit with `user_id` preserved until retention.
6. All writes inside `db.batch()` where atomicity matters (run + skills + usage).
