import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { RelayEngine } from "../src/engine.js";
import { createSqliteStorage } from "../src/sqlite.js";

async function setup(now?: () => Date) {
  const db = new DatabaseSync(":memory:");
  const storage = createSqliteStorage(db);
  await storage.migrate();
  const engine = new RelayEngine({
    storage,
    masterSecret: "master-secret",
    now,
    fetchImpl: async () => new Response("ok", { status: 200 }),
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
});
