import {
  decryptSecret,
  encryptSecret,
  randomToken,
  sha256Hex,
  signHubSignature256,
  signWebhook,
} from "./crypto.js";
import { RelayError } from "./errors.js";
import { addMs, createId, nowIso } from "./ids.js";
import type { Storage } from "./storage.js";
import {
  DEFAULT_LEASE_MS,
  DEFAULT_MAX_HOPS,
  DEFAULT_PAIR_RATE_LIMIT,
  DEFAULT_THREAD_TASK_CAP,
  DEFAULT_TTL_MS,
  TERMINAL_STATUSES,
  WEBHOOK_DEDUPE_WINDOW_MS,
  WEBHOOK_MAX_ATTEMPTS,
  type AgentRecord,
  type Identity,
  type MessageRecord,
  type PublicTask,
  type TaskRecord,
  type TaskStatus,
  type WebhookPayload,
} from "./types.js";
import {
  assertPayloadSize,
  cancelTaskSchema,
  claimTaskSchema,
  completeTaskSchema,
  failTaskSchema,
  getTaskSchema,
  listTasksSchema,
  parseJson,
  readMessagesSchema,
  registerAgentSchema,
  replyTaskSchema,
  sendMessageSchema,
  sendTaskSchema,
  updateAgentSchema,
  updateTaskSchema,
  waitForTaskSchema,
} from "./validate.js";
import type { z } from "zod";

export type EngineOptions = {
  storage: Storage;
  masterSecret: string;
  includeWebhookBody?: boolean;
  fetchImpl?: typeof fetch;
  leaseMs?: number;
  ttlMs?: number;
  threadTaskCap?: number;
  pairRateLimit?: number;
  now?: () => Date;
};

export type PublicAgent = {
  id: string;
  name: string;
  kind: string;
  webhook_url: string | null;
  scopes: string;
  created_at: string;
  last_seen_at: string | null;
};

export class RelayEngine {
  readonly storage: Storage;
  private readonly masterSecret: string;
  private readonly includeWebhookBody: boolean;
  private readonly fetchImpl: typeof fetch;
  private readonly leaseMs: number;
  private readonly ttlMs: number;
  private readonly threadTaskCap: number;
  private readonly pairRateLimit: number;
  private readonly nowFn: () => Date;

  constructor(options: EngineOptions) {
    this.storage = options.storage;
    this.masterSecret = options.masterSecret;
    this.includeWebhookBody = options.includeWebhookBody ?? false;
    // Wrap global fetch so Workers never invoke it with `this === engine`
    // (`Illegal invocation: function called with incorrect this reference`).
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.threadTaskCap = options.threadTaskCap ?? DEFAULT_THREAD_TASK_CAP;
    this.pairRateLimit = options.pairRateLimit ?? DEFAULT_PAIR_RATE_LIMIT;
    this.nowFn = options.now ?? (() => new Date());
  }

  now(): string {
    return nowIso(this.nowFn());
  }

  async bootstrapAdmin(adminToken: string): Promise<void> {
    await this.storage.migrate();
    const existing = await this.storage.getMeta("admin_token_hash");
    if (!existing) {
      await this.storage.setMeta("admin_token_hash", await sha256Hex(adminToken));
    }
  }

  async authenticate(token: string | null): Promise<Identity> {
    if (!token) throw new RelayError(401, "unauthorized", "Missing bearer token");
    const hash = await sha256Hex(token);
    const adminHash = await this.storage.getMeta("admin_token_hash");
    if (adminHash && adminHash === hash) {
      return { role: "admin", name: "admin", agent: null };
    }
    const agent = await this.storage.getAgentByTokenHash(hash);
    if (!agent) throw new RelayError(401, "unauthorized", "Invalid bearer token");
    await this.storage.updateAgent(agent.id, { last_seen_at: this.now() });
    const scopes = agent.scopes.split(",").map((s) => s.trim());
    if (scopes.includes("admin")) {
      return { role: "admin", name: agent.name, agent };
    }
    return { role: "agent", name: agent.name, agent };
  }

  async sweep(): Promise<void> {
    const now = this.now();
    const released = await this.storage.releaseExpiredLeases(now);
    for (const task of released) {
      await this.recordEvent("task.lease_expired", task.id, task.to_agent, {
        task_id: task.id,
        status: "queued",
      });
    }
    const expired = await this.storage.expireTtlTasks(now);
    for (const task of expired) {
      await this.recordEvent("task.expired", task.id, task.to_agent, { task_id: task.id });
    }
    await this.retryDueDeliveries();
  }

  async registerAgent(identity: Identity, input: unknown) {
    this.requireAdmin(identity);
    const data = this.parse(registerAgentSchema, input);
    const existing = await this.storage.getAgentByName(data.name);
    if (existing) throw new RelayError(409, "conflict", `Agent ${data.name} already exists`);
    return this.createAgent(data.name, data.kind, data.webhook_url, data.scopes);
  }

  async createAgent(
    name: string,
    kind: string,
    webhookUrl?: string,
    scopes: "agent" | "admin" = "agent",
  ) {
    const token = randomToken("rwa");
    const webhookSecret = webhookUrl ? randomToken("rws") : null;
    const now = this.now();
    const agent: AgentRecord = {
      id: createId("agt"),
      name,
      kind,
      webhook_url: webhookUrl ?? null,
      webhook_secret_enc: webhookSecret
        ? await encryptSecret(webhookSecret, this.masterSecret)
        : null,
      token_hash: await sha256Hex(token),
      scopes,
      created_at: now,
      last_seen_at: null,
    };
    await this.storage.insertAgent(agent);
    await this.recordEvent("agent.registered", null, name, { name, kind });
    return {
      agent: publicAgent(agent),
      token,
      webhook_secret: webhookSecret,
    };
  }

  async rotateToken(identity: Identity, name: string) {
    this.requireAdmin(identity);
    const agent = await this.requireAgent(name);
    const token = randomToken("rwa");
    await this.storage.updateAgent(agent.id, { token_hash: await sha256Hex(token) });
    await this.recordEvent("agent.token_rotated", null, name, { name });
    return { name, token };
  }

  async updateAgent(identity: Identity, name: string, input: unknown) {
    this.requireAdmin(identity);
    const data = this.parse(updateAgentSchema, input);
    if (data.webhook_url === undefined && data.webhook_secret === undefined) {
      throw new RelayError(400, "invalid_input", "Provide webhook_url or webhook_secret");
    }
    const agent = await this.requireAgent(name);
    const patch: Partial<AgentRecord> = {};
    let returnedSecret: string | undefined;

    if (data.webhook_url === null) {
      patch.webhook_url = null;
      patch.webhook_secret_enc = null;
    } else {
      if (data.webhook_url !== undefined) {
        patch.webhook_url = data.webhook_url;
      }
      if (data.webhook_secret !== undefined) {
        returnedSecret = data.webhook_secret;
        patch.webhook_secret_enc = await encryptSecret(returnedSecret, this.masterSecret);
      } else if (data.webhook_url !== undefined && !agent.webhook_secret_enc) {
        returnedSecret = randomToken("rws");
        patch.webhook_secret_enc = await encryptSecret(returnedSecret, this.masterSecret);
      }
    }

    await this.storage.updateAgent(agent.id, patch);
    const updated = (await this.storage.getAgentByName(name))!;
    await this.recordEvent("agent.updated", null, name, {
      name,
      webhook_url: updated.webhook_url,
    });
    return {
      agent: publicAgent(updated),
      ...(returnedSecret ? { webhook_secret: returnedSecret } : {}),
    };
  }

  async listAgents(_identity: Identity): Promise<PublicAgent[]> {
    const agents = await this.storage.listAgents();
    return agents.map(publicAgent);
  }

  async sendTask(identity: Identity, input: unknown) {
    const data = this.parse(sendTaskSchema, input);
    const from = this.actorName(identity);
    const toAgent = await this.requireAgent(data.to);
    await this.enforceRateLimit(from, toAgent.name);
    if (data.idempotency_key) {
      const existing = await this.storage.getTaskByIdempotency(from, data.idempotency_key);
      if (existing) return presentTask(existing);
    }
    // Supersede validation happens before creating anything, so a missing,
    // unauthorized, or already-terminal target fails cleanly with no new
    // task and no cancellation.
    let superseded: TaskRecord | null = null;
    if (data.supersedes_task_id) {
      superseded = await this.storage.getTask(data.supersedes_task_id);
      if (!superseded) {
        throw new RelayError(404, "not_found", "Superseded task not found");
      }
      this.assertCanView(identity, superseded);
      if (TERMINAL_STATUSES.includes(superseded.status)) {
        throw new RelayError(
          409,
          "conflict",
          `Cannot supersede task in terminal status ${superseded.status}`,
        );
      }
    }
    const hops = 0;
    const maxHops = data.max_hops ?? DEFAULT_MAX_HOPS;
    this.assertHops(hops, maxHops);
    const payloadJson = this.payload(data.payload);
    const now = this.now();
    const ttlMs = data.ttl_seconds ? data.ttl_seconds * 1000 : this.ttlMs;
    const task: TaskRecord = {
      id: createId("tsk"),
      thread_id: superseded ? superseded.thread_id : createId("thr"),
      from_agent: from,
      to_agent: toAgent.name,
      title: data.title,
      body: data.body,
      payload_json: payloadJson,
      status: "queued",
      priority: data.priority ?? 0,
      hops,
      max_hops: maxHops,
      parent_task_id: null,
      supersedes_task_id: superseded ? superseded.id : null,
      claim_generation: 0,
      claim_token: null,
      accepted_claim_generation: null,
      accepted_claim_token: null,
      idempotency_key: data.idempotency_key ?? null,
      lease_until: null,
      ttl_at: addMs(now, ttlMs),
      result_json: null,
      error: null,
      created_at: now,
      updated_at: now,
    };
    await this.storage.insertTask(task);
    await this.recordEvent("task.created", task.id, from, taskSummary(task));
    if (superseded) {
      await this.cancelInternal(superseded, identity, task.id);
    }
    await this.wake(toAgent, {
      event: "task.created",
      task_id: task.id,
      from,
      to: toAgent.name,
      title: task.title,
      hop: task.hops,
      ts: now,
      ...(this.includeWebhookBody ? { body: task.body } : {}),
    });
    return presentTask(task);
  }

  async claimTask(identity: Identity, input: unknown) {
    const data = this.parse(claimTaskSchema, input ?? {});
    const actor = this.requireAgentIdentity(identity);
    const now = this.now();
    const leaseUntil = addMs(now, this.leaseMs);
    const claimToken = createId("clm");
    const claimed = data.task_id
      ? await this.storage.claimTask(data.task_id, actor, leaseUntil, now, claimToken)
      : await this.storage.claimNextTask(actor, leaseUntil, now, claimToken);
    if (!claimed) throw new RelayError(404, "not_found", "No claimable task");
    await this.recordEvent("task.claimed", claimed.id, actor, taskSummary(claimed));
    return presentTask(claimed);
  }

  async updateTask(identity: Identity, input: unknown) {
    const data = this.parse(updateTaskSchema, input);
    const task = await this.requireOwnedTask(identity, data.task_id, "assignee");
    await this.assertFencing(identity, task, data.claim_token, "update");
    const now = this.now();
    const patch: Partial<TaskRecord> = {
      status: data.status,
      updated_at: now,
      lease_until: addMs(now, this.leaseMs),
    };
    await this.storage.updateTask(task.id, patch);
    if (data.note) {
      await this.storage.insertMessage({
        id: createId("msg"),
        thread_id: task.thread_id,
        task_id: task.id,
        from_agent: this.actorName(identity),
        to_agent: task.from_agent,
        body: data.note,
        idempotency_key: null,
        created_at: now,
        read_at: null,
      });
    }
    const updated = (await this.storage.getTask(task.id))!;
    await this.recordEvent("task.updated", task.id, this.actorName(identity), {
      ...taskSummary(updated),
      note: data.note ?? null,
    });
    return presentTask(updated);
  }

  async completeTask(identity: Identity, input: unknown) {
    const data = this.parse(completeTaskSchema, input);
    const task = await this.requireOwnedTask(identity, data.task_id, "assignee");
    await this.assertFencing(identity, task, data.claim_token, "complete");
    const resultJson = this.payload(data.result) ?? "null";
    const now = this.now();
    await this.storage.updateTask(task.id, {
      status: "done",
      result_json: resultJson,
      lease_until: null,
      accepted_claim_generation: task.claim_generation,
      accepted_claim_token: data.claim_token ?? task.claim_token,
      updated_at: now,
    });
    const updated = (await this.storage.getTask(task.id))!;
    await this.recordEvent("task.completed", task.id, this.actorName(identity), taskSummary(updated));
    const fromAgent = await this.storage.getAgentByName(task.from_agent);
    if (fromAgent) {
      await this.wake(fromAgent, {
        event: "task.completed",
        task_id: task.id,
        from: task.to_agent,
        to: task.from_agent,
        title: task.title,
        hop: task.hops,
        ts: now,
      });
    }
    return presentTask(updated);
  }

  async failTask(identity: Identity, input: unknown) {
    const data = this.parse(failTaskSchema, input);
    const task = await this.requireOwnedTask(identity, data.task_id, "assignee");
    await this.assertFencing(identity, task, data.claim_token, "fail");
    const now = this.now();
    await this.storage.updateTask(task.id, {
      status: "failed",
      error: data.error,
      lease_until: null,
      updated_at: now,
    });
    const updated = (await this.storage.getTask(task.id))!;
    await this.recordEvent("task.failed", task.id, this.actorName(identity), taskSummary(updated));
    const fromAgent = await this.storage.getAgentByName(task.from_agent);
    if (fromAgent) {
      await this.wake(fromAgent, {
        event: "task.failed",
        task_id: task.id,
        from: task.to_agent,
        to: task.from_agent,
        title: task.title,
        hop: task.hops,
        ts: now,
      });
    }
    return presentTask(updated);
  }

  async getTask(identity: Identity, input: unknown) {
    const data = this.parse(getTaskSchema, input);
    const task = await this.storage.getTask(data.task_id);
    if (!task) throw new RelayError(404, "not_found", "Task not found");
    this.assertCanView(identity, task);
    return presentTask(task);
  }

  async listTasks(identity: Identity, input: unknown) {
    const data = this.parse(listTasksSchema, input ?? {});
    if (identity.role === "admin") {
      const tasks = await this.storage.listTasks({
        status: data.status,
        thread_id: data.thread_id,
        limit: data.limit,
      });
      return tasks.map(presentTask);
    }
    const actor = identity.name;
    if (data.filter === "outbox") {
      const tasks = await this.storage.listTasks({
        outbox: actor,
        status: data.status,
        limit: data.limit,
      });
      return tasks.map(presentTask);
    }
    if (data.filter === "status") {
      const inbox = await this.storage.listTasks({
        inbox: actor,
        status: data.status,
        limit: data.limit,
      });
      const outbox = await this.storage.listTasks({
        outbox: actor,
        status: data.status,
        limit: data.limit,
      });
      const seen = new Set<string>();
      return [...inbox, ...outbox]
        .filter((task) => {
          if (seen.has(task.id)) return false;
          seen.add(task.id);
          return true;
        })
        .map(presentTask);
    }
    const tasks = await this.storage.listTasks({
      inbox: actor,
      status: data.status,
      limit: data.limit,
    });
    return tasks.map(presentTask);
  }

  async sendMessage(identity: Identity, input: unknown) {
    const data = this.parse(sendMessageSchema, input);
    const from = this.actorName(identity);
    const toAgent = await this.requireAgent(data.to);
    if (data.idempotency_key) {
      const existing = await this.storage.getMessageByIdempotency(from, data.idempotency_key);
      if (existing) return existing;
    }
    const now = this.now();
    const threadId = data.thread_id ?? createId("thr");
    const message: MessageRecord = {
      id: createId("msg"),
      thread_id: threadId,
      task_id: data.task_id ?? null,
      from_agent: from,
      to_agent: toAgent.name,
      body: data.body,
      idempotency_key: data.idempotency_key ?? null,
      created_at: now,
      read_at: null,
    };
    try {
      await this.storage.insertMessage(message);
    } catch (error) {
      // A concurrent retry with the same key can win the unique index first.
      if (data.idempotency_key) {
        const existing = await this.storage.getMessageByIdempotency(from, data.idempotency_key);
        if (existing) return existing;
      }
      throw error;
    }
    await this.recordEvent("message.created", data.task_id ?? null, from, {
      message_id: message.id,
      thread_id: threadId,
      to: toAgent.name,
    });
    await this.wake(toAgent, {
      event: "message.created",
      task_id: data.task_id ?? null,
      from,
      to: toAgent.name,
      title: null,
      hop: null,
      ts: now,
      ...(this.includeWebhookBody ? { body: data.body } : {}),
    });
    return message;
  }

  async readMessages(identity: Identity, input: unknown) {
    const data = this.parse(readMessagesSchema, input ?? {});
    const actor = this.requireAgentIdentity(identity);
    const messages = await this.storage.listMessages(
      actor,
      data.unread_only ?? true,
      data.limit ?? 50,
    );
    await this.storage.markMessagesRead(
      messages.filter((m) => m.to_agent === actor && !m.read_at).map((m) => m.id),
      this.now(),
    );
    return messages;
  }

  async replyTask(identity: Identity, input: unknown) {
    const data = this.parse(replyTaskSchema, input);
    const parent = await this.requireOwnedTask(identity, data.task_id, "participant");
    const hops = parent.hops + 1;
    this.assertHops(hops, parent.max_hops);
    const count = await this.storage.countThreadTasks(parent.thread_id);
    if (count >= this.threadTaskCap) {
      throw new RelayError(429, "thread_cap", `Thread exceeded ${this.threadTaskCap} tasks`);
    }
    const toName = data.to ?? (this.actorName(identity) === parent.to_agent ? parent.from_agent : parent.to_agent);
    const toAgent = await this.requireAgent(toName);
    const from = this.actorName(identity);
    await this.enforceRateLimit(from, toAgent.name);
    const now = this.now();
    const task: TaskRecord = {
      id: createId("tsk"),
      thread_id: parent.thread_id,
      from_agent: from,
      to_agent: toAgent.name,
      title: data.title ?? `Re: ${parent.title}`,
      body: data.body,
      payload_json: this.payload(data.payload),
      status: "queued",
      priority: parent.priority,
      hops,
      max_hops: parent.max_hops,
      parent_task_id: parent.id,
      supersedes_task_id: null,
      claim_generation: 0,
      claim_token: null,
      accepted_claim_generation: null,
      accepted_claim_token: null,
      idempotency_key: null,
      lease_until: null,
      ttl_at: addMs(now, this.ttlMs),
      result_json: null,
      error: null,
      created_at: now,
      updated_at: now,
    };
    await this.storage.insertTask(task);
    await this.recordEvent("task.replied", task.id, from, {
      ...taskSummary(task),
      parent_task_id: parent.id,
    });
    await this.wake(toAgent, {
      event: "task.created",
      task_id: task.id,
      from,
      to: toAgent.name,
      title: task.title,
      hop: task.hops,
      ts: now,
      ...(this.includeWebhookBody ? { body: task.body } : {}),
    });
    return presentTask(task);
  }

  async waitForTask(identity: Identity, input: unknown) {
    const data = this.parse(waitForTaskSchema, input);
    const timeoutMs = (data.timeout_s ?? 25) * 1000;
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      await this.sweep();
      const task = await this.getTask(identity, { task_id: data.task_id });
      if (TERMINAL_STATUSES.includes(task.status)) return task;
      await sleep(400);
    }
    return this.getTask(identity, { task_id: data.task_id });
  }

  async cancelTask(identity: Identity, input: unknown) {
    const data = this.parse(cancelTaskSchema, input);
    const task = await this.storage.getTask(data.task_id);
    if (!task) throw new RelayError(404, "not_found", "Task not found");
    // Sender, recipient, or admin can cancel a queued, claimed, or
    // running task. Terminal tasks return a clear 409.
    this.assertCanView(identity, task);
    if (TERMINAL_STATUSES.includes(task.status)) {
      throw new RelayError(409, "conflict", `Task is already ${task.status}`);
    }
    return presentTask(await this.cancelInternal(task, identity, null));
  }

  private async cancelInternal(
    task: TaskRecord,
    identity: Identity,
    supersededByTaskId: string | null,
  ): Promise<TaskRecord> {
    const now = this.now();
    await this.storage.updateTask(task.id, {
      status: "cancelled",
      lease_until: null,
      claim_token: null,
      updated_at: now,
    });
    const updated = (await this.storage.getTask(task.id))!;
    await this.recordEvent("task.cancelled", task.id, this.actorName(identity), {
      ...taskSummary(updated),
      superseded_by_task_id: supersededByTaskId,
    });
    // Wake the assignee so it stops work / drops the task. When the
    // assignee cancelled its own task, wake the sender instead.
    const actor = this.actorName(identity);
    const wakeName = actor === task.to_agent ? task.from_agent : task.to_agent;
    const wakeAgent = await this.storage.getAgentByName(wakeName);
    if (wakeAgent) {
      await this.wake(wakeAgent, {
        event: "task.cancelled",
        task_id: task.id,
        from: actor,
        to: wakeName,
        title: task.title,
        hop: task.hops,
        ts: now,
      });
    }
    return updated;
  }

  async dashboardSnapshot() {
    await this.sweep();
    const now = this.now();
    const [agents, tasks, deliveries, events, stuck] = await Promise.all([
      this.storage.listAgents(),
      this.storage.listTasks({ limit: 100 }),
      this.storage.listDeliveries(50),
      this.storage.latestEvents(80),
      this.storage.listStuckTasks(now),
    ]);
    return {
      agents: agents.map(publicAgent),
      tasks: tasks.map(presentTask),
      deliveries,
      events,
      stuck: stuck.map(presentTask),
      generated_at: now,
    };
  }

  async retryDueDeliveries(): Promise<void> {
    const due = await this.storage.dueDeliveries(this.now(), 20);
    for (const delivery of due) {
      await this.attemptDelivery(delivery.id);
    }
  }

  private async wake(agent: AgentRecord, payload: WebhookPayload): Promise<void> {
    if (!agent.webhook_url) return;
    if (payload.task_id) {
      // Coalesce back-to-back identical wakes: skip when an identical
      // (target agent, event, task_id) delivery is still pending, or was
      // created within the dedupe window. A genuinely later identical
      // event, and different events for the same task, still deliver.
      // Task-less events are never deduped, so distinct messages wake.
      const since = addMs(this.now(), -WEBHOOK_DEDUPE_WINDOW_MS);
      const existing = await this.storage.findDedupeDelivery(
        agent.name,
        payload.event,
        payload.task_id,
        since,
      );
      if (existing) return;
    }
    const deliveryId = createId("dlv");
    await this.storage.insertDelivery({
      id: deliveryId,
      event: payload.event,
      target_agent: agent.name,
      url: agent.webhook_url,
      attempt: 0,
      status_code: null,
      ok: 0,
      next_retry_at: this.now(),
      payload_json: JSON.stringify(payload),
      last_error: null,
      created_at: this.now(),
    });
    await this.attemptDelivery(deliveryId);
  }

  private async attemptDelivery(deliveryId: string): Promise<void> {
    const delivery = await this.storage.getDelivery(deliveryId);
    if (!delivery || delivery.ok) return;
    const agent = await this.storage.getAgentByName(delivery.target_agent);
    if (!agent?.webhook_url || !agent.webhook_secret_enc) {
      await this.storage.updateDelivery(delivery.id, {
        last_error: "Agent webhook is not configured",
        next_retry_at: null,
      });
      return;
    }
    const secret = await decryptSecret(agent.webhook_secret_enc, this.masterSecret);
    const body = delivery.payload_json;
    const timestamp = String(Math.floor(this.nowFn().getTime() / 1000));
    const signature = await signWebhook(secret, delivery.id, timestamp, body);
    const hubSignature = await signHubSignature256(secret, body);
    const attempt = delivery.attempt + 1;
    try {
      const response = await this.fetchImpl(agent.webhook_url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": "relaywire/0.1.4",
          "X-Relaywire-Id": delivery.id,
          "X-Relaywire-Timestamp": timestamp,
          "X-Relaywire-Signature": signature,
          "X-Hub-Signature-256": hubSignature,
        },
        body,
      });
      const ok = response.ok ? 1 : 0;
      await this.storage.updateDelivery(delivery.id, {
        attempt,
        status_code: response.status,
        ok,
        last_error: ok ? null : `HTTP ${response.status}`,
        next_retry_at: ok || attempt >= WEBHOOK_MAX_ATTEMPTS ? null : addMs(this.now(), backoffMs(attempt)),
      });
      await this.recordEvent(ok ? "webhook.delivered" : "webhook.failed", null, agent.name, {
        delivery_id: delivery.id,
        attempt,
        status_code: response.status,
      });
    } catch (error) {
      await this.storage.updateDelivery(delivery.id, {
        attempt,
        ok: 0,
        last_error: error instanceof Error ? error.message : "delivery failed",
        next_retry_at: attempt >= WEBHOOK_MAX_ATTEMPTS ? null : addMs(this.now(), backoffMs(attempt)),
      });
      await this.recordEvent("webhook.failed", null, agent.name, {
        delivery_id: delivery.id,
        attempt,
        error: error instanceof Error ? error.message : "delivery failed",
      });
    }
  }

  private async recordEvent(
    type: string,
    taskId: string | null,
    agent: string | null,
    data: unknown,
  ): Promise<void> {
    await this.storage.insertEvent({
      id: createId("evt"),
      type,
      task_id: taskId,
      agent,
      data_json: JSON.stringify(data),
      created_at: this.now(),
    });
  }

  private parse<T>(schema: z.ZodType<T>, input: unknown): T {
    try {
      return parseJson(schema, input);
    } catch (error) {
      throw new RelayError(400, "invalid_input", error instanceof Error ? error.message : "Invalid input");
    }
  }

  private payload(value: unknown): string | null {
    try {
      return assertPayloadSize(value);
    } catch (error) {
      throw new RelayError(413, "payload_too_large", error instanceof Error ? error.message : "Payload too large");
    }
  }

  private requireAdmin(identity: Identity): void {
    if (identity.role !== "admin") {
      throw new RelayError(403, "forbidden", "Admin scope required");
    }
  }

  private actorName(identity: Identity): string {
    return identity.name;
  }

  private requireAgentIdentity(identity: Identity): string {
    if (identity.role === "admin" && !identity.agent) {
      throw new RelayError(403, "forbidden", "This action requires an agent token");
    }
    return identity.name;
  }

  private async requireAgent(name: string): Promise<AgentRecord> {
    const agent = await this.storage.getAgentByName(name);
    if (!agent) throw new RelayError(404, "not_found", `Unknown agent ${name}`);
    return agent;
  }

  private async requireOwnedTask(
    identity: Identity,
    taskId: string,
    mode: "assignee" | "participant",
  ): Promise<TaskRecord> {
    const task = await this.storage.getTask(taskId);
    if (!task) throw new RelayError(404, "not_found", "Task not found");
    if (identity.role === "admin") return task;
    const actor = identity.name;
    if (mode === "assignee" && task.to_agent !== actor) {
      throw new RelayError(403, "forbidden", "Only the assignee can update this task");
    }
    if (mode === "participant" && task.to_agent !== actor && task.from_agent !== actor) {
      throw new RelayError(403, "forbidden", "Only thread participants can reply");
    }
    return task;
  }

  private assertCanView(identity: Identity, task: TaskRecord): void {
    if (identity.role === "admin") return;
    if (task.to_agent !== identity.name && task.from_agent !== identity.name) {
      throw new RelayError(403, "forbidden", "Task is not visible to this agent");
    }
  }

  /**
   * Fencing gate for update/complete/fail. A supplied claim_token must match
   * the active claim; a stale token (lease expired and re-claimed, task
   * superseded/cancelled, or task back in queued) is rejected with 409 and
   * logged as a visible audit event. Omitting claim_token keeps the
   * pre-v0.1.4 behaviour for claimed/running tasks (backward compatible),
   * but writes to queued/terminal tasks are still rejected and logged.
   */
  private async assertFencing(
    identity: Identity,
    task: TaskRecord,
    attemptedToken: string | undefined,
    action: "update" | "complete" | "fail",
  ): Promise<void> {
    const open = task.status === "claimed" || task.status === "running";
    const tokenMismatch =
      attemptedToken !== undefined && attemptedToken !== task.claim_token;
    if (open && !tokenMismatch) return;
    const reason = tokenMismatch
      ? "stale_claim_token"
      : task.status === "queued"
        ? "task_queued"
        : `task_${task.status}`;
    await this.recordEvent(
      action === "complete" ? "task.completion_rejected" : "task.stale_write_rejected",
      task.id,
      this.actorName(identity),
      {
        task_id: task.id,
        action,
        attempted_claim_token: attemptedToken ?? null,
        active_claim_token: task.claim_token,
        active_claim_generation: task.claim_generation,
        reason,
        attempted_by: this.actorName(identity),
        status: task.status,
      },
    );
    if (tokenMismatch) {
      throw new RelayError(
        409,
        "conflict",
        `Stale claim_token: task is at claim #${task.claim_generation} (${task.status}); re-claim before writing`,
      );
    }
    if (task.status === "queued") {
      throw new RelayError(409, "conflict", "Claim the task before updating it");
    }
    throw new RelayError(409, "conflict", `Task is ${task.status}`);
  }

  private assertHops(hops: number, maxHops: number): void {
    if (hops > maxHops) {
      throw new RelayError(409, "max_hops", `Hop ${hops} exceeds max_hops ${maxHops}`);
    }
  }

  private async enforceRateLimit(from: string, to: string): Promise<void> {
    const now = this.nowFn();
    const windowStart = new Date(Math.floor(now.getTime() / 60_000) * 60_000).toISOString();
    const count = await this.storage.bumpRateLimit(`${from}->${to}`, windowStart, now.toISOString());
    if (count > this.pairRateLimit) {
      throw new RelayError(429, "rate_limited", "Per-pair rate limit exceeded");
    }
  }
}

function presentTask(task: TaskRecord): PublicTask {
  let payload: unknown = null;
  if (task.payload_json) {
    try {
      payload = JSON.parse(task.payload_json);
    } catch {
      payload = null;
    }
  }
  return { ...task, payload };
}

function publicAgent(agent: AgentRecord): PublicAgent {
  return {
    id: agent.id,
    name: agent.name,
    kind: agent.kind,
    webhook_url: agent.webhook_url,
    scopes: agent.scopes,
    created_at: agent.created_at,
    last_seen_at: agent.last_seen_at,
  };
}

function taskSummary(task: TaskRecord) {
  return {
    id: task.id,
    thread_id: task.thread_id,
    from: task.from_agent,
    to: task.to_agent,
    title: task.title,
    status: task.status,
    hops: task.hops,
    max_hops: task.max_hops,
    claim_generation: task.claim_generation,
    claim_token: task.claim_token,
    accepted_claim_generation: task.accepted_claim_generation,
    accepted_claim_token: task.accepted_claim_token,
  };
}

function backoffMs(attempt: number): number {
  return Math.min(30 * 60 * 1000, 10_000 * 2 ** (attempt - 1));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isTerminal(status: TaskStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}
