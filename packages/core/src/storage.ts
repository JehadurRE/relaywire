import type {
  AgentRecord,
  DeliveryRecord,
  EventRecord,
  MessageRecord,
  TaskFilter,
  TaskRecord,
} from "./types.js";

export type SqlDriver = {
  exec(sql: string): Promise<void>;
  run(sql: string, params?: unknown[]): Promise<{ changes: number }>;
  get<T>(sql: string, params?: unknown[]): Promise<T | undefined>;
  all<T>(sql: string, params?: unknown[]): Promise<T[]>;
};

export interface Storage {
  migrate(): Promise<void>;
  getMeta(key: string): Promise<string | null>;
  setMeta(key: string, value: string): Promise<void>;

  insertAgent(agent: AgentRecord): Promise<void>;
  getAgentById(id: string): Promise<AgentRecord | null>;
  getAgentByName(name: string): Promise<AgentRecord | null>;
  getAgentByTokenHash(hash: string): Promise<AgentRecord | null>;
  listAgents(): Promise<AgentRecord[]>;
  updateAgent(id: string, patch: Partial<AgentRecord>): Promise<void>;

  insertTask(task: TaskRecord): Promise<void>;
  getTask(id: string): Promise<TaskRecord | null>;
  getTaskByIdempotency(fromAgent: string, key: string): Promise<TaskRecord | null>;
  listTasks(filter: TaskFilter): Promise<TaskRecord[]>;
  updateTask(id: string, patch: Partial<TaskRecord>): Promise<void>;
  claimTask(
    id: string,
    agent: string,
    leaseUntil: string,
    now: string,
    claimToken: string,
  ): Promise<TaskRecord | null>;
  claimNextTask(
    agent: string,
    leaseUntil: string,
    now: string,
    claimToken: string,
  ): Promise<TaskRecord | null>;
  countThreadTasks(threadId: string): Promise<number>;
  releaseExpiredLeases(now: string): Promise<TaskRecord[]>;
  expireTtlTasks(now: string): Promise<TaskRecord[]>;
  listStuckTasks(now: string): Promise<TaskRecord[]>;

  insertMessage(message: MessageRecord): Promise<void>;
  getMessageByIdempotency(fromAgent: string, key: string): Promise<MessageRecord | null>;
  listMessages(agent: string, unreadOnly: boolean, limit: number): Promise<MessageRecord[]>;
  markMessagesRead(ids: string[], now: string): Promise<void>;

  insertDelivery(delivery: DeliveryRecord): Promise<void>;
  getDelivery(id: string): Promise<DeliveryRecord | null>;
  /**
   * Existing delivery for the same (target agent, event, task_id) that is
   * still pending (undelivered, awaiting retry) or was created at/after
   * `sinceIso`. Used to coalesce back-to-back identical webhook wakes.
   */
  findDedupeDelivery(
    targetAgent: string,
    event: string,
    taskId: string,
    sinceIso: string,
  ): Promise<DeliveryRecord | null>;
  updateDelivery(id: string, patch: Partial<DeliveryRecord>): Promise<void>;
  listDeliveries(limit: number): Promise<DeliveryRecord[]>;
  dueDeliveries(now: string, limit: number): Promise<DeliveryRecord[]>;

  insertEvent(event: EventRecord): Promise<void>;
  listEvents(afterId: string | null, limit: number): Promise<EventRecord[]>;
  latestEvents(limit: number): Promise<EventRecord[]>;

  bumpRateLimit(pairKey: string, windowStart: string, now: string): Promise<number>;
}
