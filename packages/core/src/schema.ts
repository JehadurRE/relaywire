export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  webhook_url TEXT,
  webhook_secret_enc TEXT,
  token_hash TEXT NOT NULL UNIQUE,
  scopes TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen_at TEXT
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  from_agent TEXT NOT NULL,
  to_agent TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  payload_json TEXT,
  status TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 0,
  hops INTEGER NOT NULL DEFAULT 0,
  max_hops INTEGER NOT NULL DEFAULT 3,
  parent_task_id TEXT,
  supersedes_task_id TEXT,
  claim_generation INTEGER NOT NULL DEFAULT 0,
  claim_token TEXT,
  accepted_claim_generation INTEGER,
  accepted_claim_token TEXT,
  idempotency_key TEXT,
  lease_until TEXT,
  ttl_at TEXT,
  result_json TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_idempotency
  ON tasks(from_agent, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_tasks_inbox ON tasks(to_agent, status, priority, created_at);
CREATE INDEX IF NOT EXISTS idx_tasks_thread ON tasks(thread_id, created_at);
CREATE INDEX IF NOT EXISTS idx_tasks_supersedes ON tasks(supersedes_task_id) WHERE supersedes_task_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_lease ON tasks(status, lease_until);
CREATE INDEX IF NOT EXISTS idx_tasks_ttl ON tasks(status, ttl_at);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  task_id TEXT,
  from_agent TEXT NOT NULL,
  to_agent TEXT NOT NULL,
  body TEXT NOT NULL,
  idempotency_key TEXT,
  created_at TEXT NOT NULL,
  read_at TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_idempotency
  ON messages(from_agent, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_messages_inbox ON messages(to_agent, created_at);

CREATE TABLE IF NOT EXISTS deliveries (
  id TEXT PRIMARY KEY,
  event TEXT NOT NULL,
  target_agent TEXT NOT NULL,
  url TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  status_code INTEGER,
  ok INTEGER NOT NULL DEFAULT 0,
  next_retry_at TEXT,
  payload_json TEXT NOT NULL,
  last_error TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_deliveries_retry ON deliveries(ok, next_retry_at);
CREATE INDEX IF NOT EXISTS idx_deliveries_dedupe ON deliveries(target_agent, event, created_at);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  task_id TEXT,
  agent TEXT,
  data_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_events_created ON events(created_at);

CREATE TABLE IF NOT EXISTS rate_limits (
  pair_key TEXT PRIMARY KEY,
  window_start TEXT NOT NULL,
  count INTEGER NOT NULL
);
`;
