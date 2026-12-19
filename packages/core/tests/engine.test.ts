import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { hmacSha256Hex, signWebhook } from "../src/crypto.js";
import { RelayEngine } from "../src/engine.js";
import { createSqliteStorage } from "../src/sqlite.js";

type FetchCall = { url: string; init?: RequestInit };

async function setup(now?: () => Date, fetchImpl?: typeof fetch) {
  const db = new DatabaseSync(":memory:");
  const storage = createSqliteStorage(db);
  await storage.migrate();
  const engine = new RelayEngine({
    storage,
    masterSecret: "master-secret",
    now,
    fetchImpl: fetchImpl ?? (async () => new Response("ok", { status: 200 })),
  });
  await engine.bootstrapAdmin("admin-token");
  const admin = await engine.authenticate("admin-token");
  const grok = await engine.registerAgent(admin, { name: "grok-bot", kind: "grok" });
  const muse = await engine.registerAgent(admin, { name: "muse", kind: "claude" });
  return {
    engine,
    admin,
    grok: await engine.authenticate(grok.token),
    muse: await engine.authenticate(muse.token),
    grokToken: grok.token,
    museToken: muse.token,
  };
}

describe("relay engine", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;

  beforeEach(async () => {
    ctx = await setup();
  });

  it("runs the claim/complete state machine", async () => {
    const task = await ctx.engine.sendTask(ctx.grok, {
      to: "muse",
      title: "Draft note",
      body: "Please draft",
    });
    expect(task.status).toBe("queued");
    const claimed = await ctx.engine.claimTask(ctx.muse, { task_id: task.id });
    expect(claimed.status).toBe("claimed");
    const running = await ctx.engine.updateTask(ctx.muse, { task_id: task.id, status: "running" });
    expect(running.status).toBe("running");
    const done = await ctx.engine.completeTask(ctx.muse, {
      task_id: task.id,
      result: { ok: true },
    });
    expect(done.status).toBe("done");
  });

  it("enforces max_hops loop protection", async () => {
    const task = await ctx.engine.sendTask(ctx.grok, {
      to: "muse",
      title: "Loop",
      body: "start",
      max_hops: 1,
    });
    await ctx.engine.claimTask(ctx.muse, { task_id: task.id });
    const reply = await ctx.engine.replyTask(ctx.muse, { task_id: task.id, body: "hop 1" });
    expect(reply.hops).toBe(1);
    await ctx.engine.claimTask(ctx.grok, { task_id: reply.id });
    await expect(
      ctx.engine.replyTask(ctx.grok, { task_id: reply.id, body: "hop 2" }),
    ).rejects.toMatchObject({ code: "max_hops" });
  });

  it("returns the same task for an idempotency key", async () => {
    const first = await ctx.engine.sendTask(ctx.grok, {
      to: "muse",
      title: "Once",
      body: "only once",
      idempotency_key: "abc",
    });
    const second = await ctx.engine.sendTask(ctx.grok, {
      to: "muse",
      title: "Once",
      body: "only once",
      idempotency_key: "abc",
    });
    expect(second.id).toBe(first.id);
  });

  it("releases expired leases and expires TTL tasks", async () => {
    let current = new Date("2026-12-19T00:00:00.000Z");
    const timed = await setup(() => current);
    const leased = await timed.engine.sendTask(timed.grok, {
      to: "muse",
      title: "Lease",
      body: "hold",
    });
    await timed.engine.claimTask(timed.muse, { task_id: leased.id });
    current = new Date("2026-12-19T00:06:00.000Z");
    await timed.engine.sweep();
    const released = await timed.engine.getTask(timed.admin, { task_id: leased.id });
    expect(released.status).toBe("queued");

    const ttl = await timed.engine.sendTask(timed.grok, {
      to: "muse",
      title: "TTL",
      body: "expire me",
      ttl_seconds: 30,
    });
    current = new Date("2026-12-19T00:07:00.000Z");
    await timed.engine.sweep();
    const expired = await timed.engine.getTask(timed.admin, { task_id: ttl.id });
    expect(expired.status).toBe("expired");
  });

  it("signs outgoing webhook deliveries with X-Hub-Signature-256", async () => {
    const calls: FetchCall[] = [];
    const hooked = await setup(undefined, async (input, init) => {
      calls.push({ url: String(input), init });
      return new Response("ok", { status: 200 });
    });
    const created = await hooked.engine.registerAgent(hooked.admin, {
      name: "hooked",
      kind: "custom",
      webhook_url: "https://example.com/hooks/hooked",
    });
    expect(created.webhook_secret).toMatch(/^rws_/);

    await hooked.engine.sendTask(hooked.grok, {
      to: "hooked",
      title: "Wake",
      body: "Please take this",
    });

    expect(calls).toHaveLength(1);
    const headers = calls[0]!.init?.headers as Record<string, string>;
    const body = String(calls[0]!.init?.body ?? "");
    expect(headers["X-Relaywire-Id"]).toMatch(/^dlv_/);
    expect(headers["X-Relaywire-Timestamp"]).toMatch(/^\d+$/);
    expect(headers["X-Relaywire-Signature"]).toBe(
      await signWebhook(
        created.webhook_secret!,
        headers["X-Relaywire-Id"]!,
        headers["X-Relaywire-Timestamp"]!,
        body,
      ),
    );
    expect(headers["X-Hub-Signature-256"]).toBe(
      `sha256=${await hmacSha256Hex(created.webhook_secret!, body)}`,
    );
  });

  it("returns the same message for a send_message idempotency key", async () => {
    const first = await ctx.engine.sendMessage(ctx.grok, {
      to: "muse",
      body: "only once",
      idempotency_key: "msg-abc",
    });
    const second = await ctx.engine.sendMessage(ctx.grok, {
      to: "muse",
      body: "only once",
      idempotency_key: "msg-abc",
    });
    expect(second.id).toBe(first.id);
    expect(second.idempotency_key).toBe("msg-abc");

    // The key is scoped per sender: another sender may reuse it.
    const other = await ctx.engine.sendMessage(ctx.muse, {
      to: "grok-bot",
      body: "mine is separate",
      idempotency_key: "msg-abc",
    });
    expect(other.id).not.toBe(first.id);

    const inbox = await ctx.engine.readMessages(ctx.muse, { unread_only: false });
    expect(inbox.filter((message) => message.id === first.id)).toHaveLength(1);
  });

  it("round-trips structured task payloads parsed and raw", async () => {
    const payload = { kind: "launch_pack", version: "0.1.2", publish: false, items: [1, 2] };
    const task = await ctx.engine.sendTask(ctx.grok, {
      to: "muse",
      title: "Structured",
      body: "see payload",
      payload,
    });
    expect(task.payload).toEqual(payload);
    expect(JSON.parse(task.payload_json!)).toEqual(payload);

    const loaded = await ctx.engine.getTask(ctx.muse, { task_id: task.id });
    expect(loaded.payload).toEqual(payload);

    const listed = await ctx.engine.listTasks(ctx.muse, {});
    expect(listed.find((item) => item.id === task.id)?.payload).toEqual(payload);

    await ctx.engine.claimTask(ctx.muse, { task_id: task.id });
    const reply = await ctx.engine.replyTask(ctx.muse, {
      task_id: task.id,
      body: "reply with payload",
      payload: { accepted: true },
    });
    expect(reply.payload).toEqual({ accepted: true });

    const plain = await ctx.engine.sendTask(ctx.grok, {
      to: "muse",
      title: "No payload",
      body: "plain",
    });
    expect(plain.payload).toBeNull();
    expect(plain.payload_json).toBeNull();
  });

  it("coalesces back-to-back identical webhook wakes, then delivers later repeats", async () => {
    let current = new Date("2026-12-19T00:00:00.000Z");
    const calls: FetchCall[] = [];
    const hooked = await setup(
      () => current,
      async (input, init) => {
        calls.push({ url: String(input), init });
        return new Response("ok", { status: 200 });
      },
    );
    await hooked.engine.registerAgent(hooked.admin, {
      name: "hooked",
      kind: "custom",
      webhook_url: "https://example.com/hooks/hooked",
    });
    const task = await hooked.engine.sendTask(hooked.grok, {
      to: "hooked",
      title: "Wake",
      body: "Please take this",
    });
    expect(calls).toHaveLength(1); // task.created

    await hooked.engine.sendMessage(hooked.grok, {
      to: "hooked",
      body: "first note",
      task_id: task.id,
    });
    await hooked.engine.sendMessage(hooked.grok, {
      to: "hooked",
      body: "second note, same event back-to-back",
      task_id: task.id,
    });
    expect(calls).toHaveLength(2); // one message.created delivery, duplicate coalesced

    current = new Date("2026-12-19T00:01:01.000Z");
    await hooked.engine.sendMessage(hooked.grok, {
      to: "hooked",
      body: "genuinely later note",
      task_id: task.id,
    });
    expect(calls).toHaveLength(3);

    const deliveries = await hooked.engine.storage.listDeliveries(10);
    expect(deliveries).toHaveLength(3);
  });

  it("coalesces identical webhook wakes while a delivery is still pending", async () => {
    let current = new Date("2026-12-19T00:00:00.000Z");
    const calls: FetchCall[] = [];
    const hooked = await setup(
      () => current,
      async (input, init) => {
        calls.push({ url: String(input), init });
        return new Response("nope", { status: 500 });
      },
    );
    await hooked.engine.registerAgent(hooked.admin, {
      name: "hooked",
      kind: "custom",
      webhook_url: "https://example.com/hooks/hooked",
    });
    const task = await hooked.engine.sendTask(hooked.grok, {
      to: "muse",
      title: "Context",
      body: "For message wakes",
    });
    await hooked.engine.sendMessage(hooked.grok, {
      to: "hooked",
      body: "first note",
      task_id: task.id,
    });
    expect(calls).toHaveLength(1);

    // Past the dedupe window, but the message.created delivery is still
    // pending retry, so an identical wake must not enqueue a second one.
    current = new Date("2026-12-19T00:02:00.000Z");
    await hooked.engine.sendMessage(hooked.grok, {
      to: "hooked",
      body: "second note while first wake is pending",
      task_id: task.id,
    });
    expect(calls).toHaveLength(1);
    expect(await hooked.engine.storage.listDeliveries(10)).toHaveLength(1);
  });

  it("supersedes a queued task: cancels it, links the replacement, keeps the thread", async () => {
    const original = await ctx.engine.sendTask(ctx.grok, {
      to: "muse",
      title: "Brief v1",
      body: "old brief",
    });
    const replacement = await ctx.engine.sendTask(ctx.grok, {
      to: "muse",
      title: "Brief v2",
      body: "new brief",
      supersedes_task_id: original.id,
    });
    expect(replacement.status).toBe("queued");
    expect(replacement.supersedes_task_id).toBe(original.id);
    expect(replacement.thread_id).toBe(original.thread_id);
    const cancelled = await ctx.engine.getTask(ctx.admin, { task_id: original.id });
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.supersedes_task_id).toBeNull();
  });

  it("supersedes a claimed task and rejects terminal, missing, and unauthorized targets", async () => {
    const claimed = await ctx.engine.sendTask(ctx.grok, {
      to: "muse",
      title: "Claimed brief",
      body: "in progress",
    });
    await ctx.engine.claimTask(ctx.muse, { task_id: claimed.id });
    const replacement = await ctx.engine.sendTask(ctx.muse, {
      to: "grok-bot",
      title: "Replacement",
      body: "take over",
      supersedes_task_id: claimed.id,
    });
    expect(replacement.supersedes_task_id).toBe(claimed.id);
    expect((await ctx.engine.getTask(ctx.admin, { task_id: claimed.id })).status).toBe("cancelled");

    // Terminal target: 409, and no new task is created.
    const before = (await ctx.engine.listTasks(ctx.admin, {})).length;
    await expect(
      ctx.engine.sendTask(ctx.grok, {
        to: "muse",
        title: "Too late",
        body: "already cancelled",
        supersedes_task_id: claimed.id,
      }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      ctx.engine.sendTask(ctx.grok, {
        to: "muse",
        title: "Missing",
        body: "no such task",
        supersedes_task_id: "tsk_missing",
      }),
    ).rejects.toMatchObject({ status: 404 });
    expect((await ctx.engine.listTasks(ctx.admin, {})).length).toBe(before);

    // Unauthorized third party cannot supersede someone else's task.
    const other = await ctx.engine.registerAgent(ctx.admin, { name: "outsider", kind: "custom" });
    const outsider = await ctx.engine.authenticate(other.token);
    const priv = await ctx.engine.sendTask(ctx.grok, {
      to: "muse",
      title: "Private",
      body: "not yours",
    });
    await expect(
      ctx.engine.sendTask(outsider, {
        to: "muse",
        title: "Hijack",
        body: "replace it",
        supersedes_task_id: priv.id,
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect((await ctx.engine.getTask(ctx.admin, { task_id: priv.id })).status).toBe("queued");
  });

  it("cancels queued and running tasks for participants and rejects terminal cancels", async () => {
    const queued = await ctx.engine.sendTask(ctx.grok, {
      to: "muse",
      title: "Cancel me",
      body: "queued",
    });
    const cancelled = await ctx.engine.cancelTask(ctx.grok, { task_id: queued.id });
    expect(cancelled.status).toBe("cancelled");
    await expect(ctx.engine.cancelTask(ctx.grok, { task_id: queued.id })).rejects.toMatchObject({
      status: 409,
    });

    const running = await ctx.engine.sendTask(ctx.grok, {
      to: "muse",
      title: "Running",
      body: "working",
    });
    await ctx.engine.claimTask(ctx.muse, { task_id: running.id });
    await ctx.engine.updateTask(ctx.muse, { task_id: running.id, status: "running" });
    expect((await ctx.engine.cancelTask(ctx.muse, { task_id: running.id })).status).toBe(
      "cancelled",
    );

    const other = await ctx.engine.registerAgent(ctx.admin, { name: "bystander", kind: "custom" });
    const bystander = await ctx.engine.authenticate(other.token);
    const priv = await ctx.engine.sendTask(ctx.grok, {
      to: "muse",
      title: "Private cancel",
      body: "not yours",
    });
    await expect(ctx.engine.cancelTask(bystander, { task_id: priv.id })).rejects.toMatchObject({
      status: 403,
    });
    await expect(ctx.engine.cancelTask(ctx.grok, { task_id: "tsk_missing" })).rejects.toMatchObject({
      status: 404,
    });
  });

  it("updates and clears agent webhook settings", async () => {
    await expect(
      ctx.engine.updateAgent(ctx.grok, "muse", { webhook_url: "https://example.com/muse" }),
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      ctx.engine.updateAgent(ctx.admin, "missing", { webhook_url: "https://example.com/missing" }),
    ).rejects.toMatchObject({ status: 404 });

    const updated = await ctx.engine.updateAgent(ctx.admin, "muse", {
      webhook_url: "https://example.com/muse",
    });
    expect(updated.agent.webhook_url).toBe("https://example.com/muse");
    expect(updated.webhook_secret).toMatch(/^rws_/);

    const custom = await ctx.engine.updateAgent(ctx.admin, "muse", {
      webhook_secret: "custom-webhook-secret",
    });
    expect(custom.agent.webhook_url).toBe("https://example.com/muse");
    expect(custom.webhook_secret).toBe("custom-webhook-secret");

    const moved = await ctx.engine.updateAgent(ctx.admin, "muse", {
      webhook_url: "https://example.com/muse-v2",
    });
    expect(moved.agent.webhook_url).toBe("https://example.com/muse-v2");
    expect(moved.webhook_secret).toBeUndefined();

    const cleared = await ctx.engine.updateAgent(ctx.admin, "muse", { webhook_url: null });
    expect(cleared.agent.webhook_url).toBeNull();
    expect(cleared.webhook_secret).toBeUndefined();
    const stored = await ctx.engine.storage.getAgentByName("muse");
    expect(stored?.webhook_secret_enc).toBeNull();
  });
});
