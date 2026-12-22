import { SCHEMA_SQL } from "./schema.js";
import type { SqlDriver, Storage } from "./storage.js";
import type {
  AgentRecord,
  DeliveryRecord,
  EventRecord,
  MessageRecord,
  TaskFilter,
  TaskRecord,
} from "./types.js";

const TASK_COLUMNS = `id, thread_id, from_agent, to_agent, title, body, payload_json, status, priority, hops, max_hops, parent_task_id, supersedes_task_id, claim_generation, claim_token, accepted_claim_generation, accepted_claim_token, idempotency_key, lease_until, ttl_at, result_json, error, created_at, updated_at`;

export class SqlStorage implements Storage {
  constructor(private readonly db: SqlDriver) {}

  async migrate(): Promise<void> {
    // v0.1.2 added messages.idempotency_key. Existing databases need the
    // column before SCHEMA_SQL creates its unique index; fresh databases do
    // not have the table yet, and migrated ones already have the column.
    // Both cases fail harmlessly here and are covered by SCHEMA_SQL below.
    try {
      await this.db.run("ALTER TABLE messages ADD COLUMN idempotency_key TEXT");
    } catch {
      // No messages table yet, or the column already exists.
    }
    // v0.1.3 added tasks.supersedes_task_id, same guarded pattern.
    try {
      await this.db.run("ALTER TABLE tasks ADD COLUMN supersedes_task_id TEXT");
    } catch {
      // No tasks table yet, or the column already exists.
    }
    // v0.1.4 added per-claim fencing tokens, same guarded pattern.
    for (const column of [
      "claim_generation INTEGER NOT NULL DEFAULT 0",
      "claim_token TEXT",
      "accepted_claim_generation INTEGER",
      "accepted_claim_token TEXT",
    ]) {
      try {
        await this.db.run(`ALTER TABLE tasks ADD COLUMN ${column}`);
      } catch {
        // No tasks table yet, or the column already exists.
      }
    }
    const statements = SCHEMA_SQL.split(";")
      .map((part) => part.trim())
      .filter(Boolean);
    for (const statement of statements) {
      await this.db.run(statement);
    }
  }

  async getMeta(key: string): Promise<string | null> {
    const row = await this.db.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [key]);
    return row?.value ?? null;
  }

  async setMeta(key: string, value: string): Promise<void> {
    await this.db.run(
      "INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      [key, value],
    );
  }

  async insertAgent(agent: AgentRecord): Promise<void> {
    await this.db.run(
      `INSERT INTO agents(id, name, kind, webhook_url, webhook_secret_enc, token_hash, scopes, created_at, last_seen_at)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        agent.id,
        agent.name,
        agent.kind,
        agent.webhook_url,
        agent.webhook_secret_enc,
        agent.token_hash,
        agent.scopes,
        agent.created_at,
        agent.last_seen_at,
      ],
    );
  }

  async getAgentById(id: string): Promise<AgentRecord | null> {
    return (await this.db.get<AgentRecord>("SELECT * FROM agents WHERE id = ?", [id])) ?? null;
  }

  async getAgentByName(name: string): Promise<AgentRecord | null> {
    return (await this.db.get<AgentRecord>("SELECT * FROM agents WHERE name = ?", [name])) ?? null;
  }

  async getAgentByTokenHash(hash: string): Promise<AgentRecord | null> {
    return (await this.db.get<AgentRecord>("SELECT * FROM agents WHERE token_hash = ?", [hash])) ?? null;
  }

  async listAgents(): Promise<AgentRecord[]> {
    return this.db.all<AgentRecord>("SELECT * FROM agents ORDER BY created_at ASC");
  }

  async updateAgent(id: string, patch: Partial<AgentRecord>): Promise<void> {
    await applyPatch(this.db, "agents", id, patch);
  }

  async insertTask(task: TaskRecord): Promise<void> {
    await this.db.run(
      `INSERT INTO tasks(${TASK_COLUMNS}) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        task.id,
        task.thread_id,
        task.from_agent,
        task.to_agent,
        task.title,
        task.body,
        task.payload_json,
        task.status,
        task.priority,
        task.hops,
        task.max_hops,
        task.parent_task_id,
        task.supersedes_task_id,
        task.claim_generation,
        task.claim_token,
        task.accepted_claim_generation,
        task.accepted_claim_token,
        task.idempotency_key,
        task.lease_until,
        task.ttl_at,
        task.result_json,
        task.error,
        task.created_at,
        task.updated_at,
      ],
    );
  }

  async getTask(id: string): Promise<TaskRecord | null> {
    return (await this.db.get<TaskRecord>("SELECT * FROM tasks WHERE id = ?", [id])) ?? null;
  }

  async getTaskByIdempotency(fromAgent: string, key: string): Promise<TaskRecord | null> {
    return (
      (await this.db.get<TaskRecord>(
        "SELECT * FROM tasks WHERE from_agent = ? AND idempotency_key = ?",
        [fromAgent, key],
      )) ?? null
    );
  }

  async listTasks(filter: TaskFilter): Promise<TaskRecord[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.inbox) {
      where.push("to_agent = ?");
      params.push(filter.inbox);
    }
    if (filter.outbox) {
      where.push("from_agent = ?");
      params.push(filter.outbox);
    }
    if (filter.status) {
      where.push("status = ?");
      params.push(filter.status);
    }
    if (filter.thread_id) {
      where.push("thread_id = ?");
      params.push(filter.thread_id);
    }
    const limit = Math.min(filter.limit ?? 100, 200);
    const sql = `SELECT * FROM tasks ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC LIMIT ?`;
    params.push(limit);
    return this.db.all<TaskRecord>(sql, params);
  }

  async updateTask(id: string, patch: Partial<TaskRecord>): Promise<void> {
    await applyPatch(this.db, "tasks", id, patch);
  }

  async claimTask(
    id: string,
    agent: string,
    leaseUntil: string,
    now: string,
    claimToken: string,
  ): Promise<TaskRecord | null> {
    // Fencing: every successful claim bumps the monotonic generation and
    // installs a fresh token, so writes from any earlier claim are stale.
    const result = await this.db.run(
      `UPDATE tasks SET status = 'claimed', lease_until = ?, updated_at = ?,
         claim_generation = claim_generation + 1, claim_token = ?
       WHERE id = ? AND to_agent = ? AND status = 'queued'`,
      [leaseUntil, now, claimToken, id, agent],
    );
    if (!result.changes) return null;
    const task = await this.getTask(id);
    if (!task || task.status !== "claimed" || task.to_agent !== agent) return null;
    return task;
  }

  async claimNextTask(
    agent: string,
    leaseUntil: string,
    now: string,
    claimToken: string,
  ): Promise<TaskRecord | null> {
    const next = await this.db.get<TaskRecord>(
      `SELECT * FROM tasks WHERE to_agent = ? AND status = 'queued'
       ORDER BY priority DESC, created_at ASC LIMIT 1`,
      [agent],
    );
    if (!next) return null;
    return this.claimTask(next.id, agent, leaseUntil, now, claimToken);
  }

  async countThreadTasks(threadId: string): Promise<number> {
    const row = await this.db.get<{ n: number }>(
      "SELECT COUNT(*) as n FROM tasks WHERE thread_id = ?",
      [threadId],
    );
    return Number(row?.n ?? 0);
  }

  async releaseExpiredLeases(now: string): Promise<TaskRecord[]> {
    const expired = await this.db.all<TaskRecord>(
      `SELECT * FROM tasks WHERE status IN ('claimed', 'running') AND lease_until IS NOT NULL AND lease_until < ?`,
      [now],
    );
    if (expired.length === 0) return [];
    await this.db.run(
      `UPDATE tasks SET status = 'queued', lease_until = NULL, claim_token = NULL, updated_at = ?
       WHERE status IN ('claimed', 'running') AND lease_until IS NOT NULL AND lease_until < ?`,
      [now, now],
    );
    return expired.map((task) => ({
      ...task,
      status: "queued" as const,
      lease_until: null,
      claim_token: null,
      updated_at: now,
    }));
  }

  async expireTtlTasks(now: string): Promise<TaskRecord[]> {
    const expired = await this.db.all<TaskRecord>(
      `SELECT * FROM tasks WHERE status IN ('queued', 'claimed', 'running') AND ttl_at IS NOT NULL AND ttl_at < ?`,
      [now],
    );
    if (expired.length === 0) return [];
    await this.db.run(
      `UPDATE tasks SET status = 'expired', lease_until = NULL, claim_token = NULL, updated_at = ?
       WHERE status IN ('queued', 'claimed', 'running') AND ttl_at IS NOT NULL AND ttl_at < ?`,
      [now, now],
    );
    return expired.map((task) => ({
      ...task,
      status: "expired" as const,
      lease_until: null,
      claim_token: null,
      updated_at: now,
    }));
  }

  async listStuckTasks(now: string): Promise<TaskRecord[]> {
    return this.db.all<TaskRecord>(
      `SELECT * FROM tasks WHERE status IN ('claimed', 'running') AND lease_until IS NOT NULL AND lease_until < ?`,
      [now],
    );
  }

  async insertMessage(message: MessageRecord): Promise<void> {
    await this.db.run(
      `INSERT INTO messages(id, thread_id, task_id, from_agent, to_agent, body, idempotency_key, created_at, read_at)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        message.id,
        message.thread_id,
        message.task_id,
        message.from_agent,
        message.to_agent,
        message.body,
        message.idempotency_key,
        message.created_at,
        message.read_at,
      ],
    );
  }

  async getMessageByIdempotency(fromAgent: string, key: string): Promise<MessageRecord | null> {
    return (
      (await this.db.get<MessageRecord>(
        "SELECT * FROM messages WHERE from_agent = ? AND idempotency_key = ?",
        [fromAgent, key],
      )) ?? null
    );
  }

  async listMessages(agent: string, unreadOnly: boolean, limit: number): Promise<MessageRecord[]> {
    const sql = unreadOnly
      ? `SELECT * FROM messages WHERE to_agent = ? AND read_at IS NULL ORDER BY created_at ASC LIMIT ?`
      : `SELECT * FROM messages WHERE to_agent = ? OR from_agent = ? ORDER BY created_at DESC LIMIT ?`;
    const params = unreadOnly ? [agent, limit] : [agent, agent, limit];
    return this.db.all<MessageRecord>(sql, params);
  }

  async markMessagesRead(ids: string[], now: string): Promise<void> {
    for (const id of ids) {
      await this.db.run("UPDATE messages SET read_at = ? WHERE id = ? AND read_at IS NULL", [now, id]);
    }
  }

  async getDelivery(id: string): Promise<DeliveryRecord | null> {
    return (await this.db.get<DeliveryRecord>("SELECT * FROM deliveries WHERE id = ?", [id])) ?? null;
  }

  async insertDelivery(delivery: DeliveryRecord): Promise<void> {
    await this.db.run(
      `INSERT INTO deliveries(id, event, target_agent, url, attempt, status_code, ok, next_retry_at, payload_json, last_error, created_at)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        delivery.id,
        delivery.event,
        delivery.target_agent,
        delivery.url,
        delivery.attempt,
        delivery.status_code,
        delivery.ok,
        delivery.next_retry_at,
        delivery.payload_json,
        delivery.last_error,
        delivery.created_at,
      ],
    );
  }

  async findDedupeDelivery(
    targetAgent: string,
    event: string,
    taskId: string,
    sinceIso: string,
  ): Promise<DeliveryRecord | null> {
    return (
      (await this.db.get<DeliveryRecord>(
        `SELECT * FROM deliveries
         WHERE target_agent = ? AND event = ?
           AND json_extract(payload_json, '$.task_id') = ?
           AND ((ok = 0 AND next_retry_at IS NOT NULL) OR created_at >= ?)
         ORDER BY created_at DESC LIMIT 1`,
        [targetAgent, event, taskId, sinceIso],
      )) ?? null
    );
  }

  async updateDelivery(id: string, patch: Partial<DeliveryRecord>): Promise<void> {
    await applyPatch(this.db, "deliveries", id, patch);
  }

  async listDeliveries(limit: number): Promise<DeliveryRecord[]> {
    return this.db.all<DeliveryRecord>("SELECT * FROM deliveries ORDER BY created_at DESC LIMIT ?", [
      limit,
    ]);
  }

  async dueDeliveries(now: string, limit: number): Promise<DeliveryRecord[]> {
    return this.db.all<DeliveryRecord>(
      `SELECT * FROM deliveries WHERE ok = 0 AND next_retry_at IS NOT NULL AND next_retry_at <= ? ORDER BY next_retry_at ASC LIMIT ?`,
      [now, limit],
    );
  }

  async insertEvent(event: EventRecord): Promise<void> {
    await this.db.run(
      `INSERT INTO events(id, type, task_id, agent, data_json, created_at) VALUES(?, ?, ?, ?, ?, ?)`,
      [event.id, event.type, event.task_id, event.agent, event.data_json, event.created_at],
    );
  }

  async listEvents(afterId: string | null, limit: number): Promise<EventRecord[]> {
    if (!afterId) {
      return this.db.all<EventRecord>("SELECT * FROM events ORDER BY created_at ASC LIMIT ?", [limit]);
    }
    const current = await this.db.get<EventRecord>("SELECT * FROM events WHERE id = ?", [afterId]);
    if (!current) {
      return this.db.all<EventRecord>("SELECT * FROM events ORDER BY created_at ASC LIMIT ?", [limit]);
    }
    return this.db.all<EventRecord>(
      "SELECT * FROM events WHERE created_at > ? OR (created_at = ? AND id > ?) ORDER BY created_at ASC, id ASC LIMIT ?",
      [current.created_at, current.created_at, current.id, limit],
    );
  }

  async latestEvents(limit: number): Promise<EventRecord[]> {
    const rows = await this.db.all<EventRecord>(
      "SELECT * FROM events ORDER BY created_at DESC LIMIT ?",
      [limit],
    );
    return rows.reverse();
  }

  async bumpRateLimit(pairKey: string, windowStart: string, now: string): Promise<number> {
    const row = await this.db.get<{ window_start: string; count: number }>(
      "SELECT window_start, count FROM rate_limits WHERE pair_key = ?",
      [pairKey],
    );
    if (!row || row.window_start !== windowStart) {
      await this.db.run(
        `INSERT INTO rate_limits(pair_key, window_start, count) VALUES(?, ?, 1)
         ON CONFLICT(pair_key) DO UPDATE SET window_start = excluded.window_start, count = 1`,
        [pairKey, windowStart],
      );
      return 1;
    }
    const next = row.count + 1;
    await this.db.run("UPDATE rate_limits SET count = ? WHERE pair_key = ?", [next, pairKey]);
    void now;
    return next;
  }
}

async function applyPatch(
  db: SqlDriver,
  table: string,
  id: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const entries = Object.entries(patch).filter(([, value]) => value !== undefined);
  if (entries.length === 0) return;
  const sets = entries.map(([key]) => `${key} = ?`).join(", ");
  const params = entries.map(([, value]) => value);
  params.push(id);
  await db.run(`UPDATE ${table} SET ${sets} WHERE id = ?`, params);
}
