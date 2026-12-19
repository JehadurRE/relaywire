-- v0.1.2: send_message idempotency + webhook dedupe lookup index.
ALTER TABLE messages ADD COLUMN idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_idempotency
  ON messages(from_agent, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_deliveries_dedupe
  ON deliveries(target_agent, event, created_at);
