export type Scope = "agent" | "admin";

export type TaskStatus =
  | "queued"
  | "claimed"
  | "running"
  | "done"
  | "failed"
  | "cancelled"
  | "expired";

export type AgentRecord = {
  id: string;
  name: string;
  kind: string;
  webhook_url: string | null;
  webhook_secret_enc: string | null;
  token_hash: string;
  scopes: string;
  created_at: string;
  last_seen_at: string | null;
};

export type TaskRecord = {
  id: string;
  thread_id: string;
  from_agent: string;
  to_agent: string;
  title: string;
  body: string;
  payload_json: string | null;
  status: TaskStatus;
  priority: number;
  hops: number;
  max_hops: number;
  parent_task_id: string | null;
  supersedes_task_id: string | null;
  claim_generation: number;
  claim_token: string | null;
  accepted_claim_generation: number | null;
  accepted_claim_token: string | null;
  idempotency_key: string | null;
  lease_until: string | null;
  ttl_at: string | null;
  result_json: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
};

export type MessageRecord = {
  id: string;
  thread_id: string;
  task_id: string | null;
  from_agent: string;
  to_agent: string;
  body: string;
  idempotency_key: string | null;
  created_at: string;
  read_at: string | null;
};

/** Task as returned to clients: stored payload_json plus the parsed payload. */
export type PublicTask = TaskRecord & { payload: unknown };

export type DeliveryRecord = {
  id: string;
  event: string;
  target_agent: string;
  url: string;
  attempt: number;
  status_code: number | null;
  ok: number;
  next_retry_at: string | null;
  payload_json: string;
  last_error: string | null;
  created_at: string;
};

export type EventRecord = {
  id: string;
  type: string;
  task_id: string | null;
  agent: string | null;
  data_json: string;
  created_at: string;
};

export type Identity =
  | { role: "admin"; name: "admin"; agent: null }
  | { role: "admin"; name: string; agent: AgentRecord }
  | { role: "agent"; name: string; agent: AgentRecord };

export type TaskFilter = {
  inbox?: string;
  outbox?: string;
  status?: TaskStatus;
  thread_id?: string;
  limit?: number;
};

export type WebhookPayload = {
  event: string;
  task_id: string | null;
  from: string;
  to: string;
  title: string | null;
  hop: number | null;
  ts: string;
  body?: string;
};

export const TERMINAL_STATUSES: TaskStatus[] = [
  "done",
  "failed",
  "cancelled",
  "expired",
];

export const DEFAULT_MAX_HOPS = 3;
export const DEFAULT_LEASE_MS = 5 * 60 * 1000;
export const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_THREAD_TASK_CAP = 50;
export const DEFAULT_PAIR_RATE_LIMIT = 60;
export const MAX_PAYLOAD_BYTES = 64 * 1024;
export const MAX_REQUEST_BYTES = 256 * 1024;
export const WEBHOOK_MAX_ATTEMPTS = 5;
/**
 * Webhook dedupe window: an identical (target agent, event, task_id) wake
 * coalesces into the existing delivery while that delivery is still pending
 * (undelivered, awaiting retry) or was created within this window. A later
 * identical event outside the window delivers again.
 */
export const WEBHOOK_DEDUPE_WINDOW_MS = 60 * 1000;
export const WEBHOOK_TOLERANCE_SECONDS = 300;
