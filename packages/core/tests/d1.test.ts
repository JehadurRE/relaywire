import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createD1Storage } from "../src/d1.js";
import { RelayEngine } from "../src/engine.js";

describe("D1 storage adapter", () => {
  let mf: Miniflare;

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: "export default { fetch() { return new Response('ok'); } }",
      d1Databases: ["DB"],
    });
  });

  afterAll(async () => {
    await mf.dispose();
  });

  it("persists agents and tasks through the shared engine", async () => {
    const db = await mf.getD1Database("DB");
    const storage = createD1Storage(db);
    await storage.migrate();
    const engine = new RelayEngine({ storage, masterSecret: "master-secret" });
    await engine.bootstrapAdmin("admin-token");
    const admin = await engine.authenticate("admin-token");
    const grok = await engine.registerAgent(admin, { name: "grok-bot", kind: "grok" });
    await engine.registerAgent(admin, { name: "muse", kind: "claude" });
    const identity = await engine.authenticate(grok.token);
    const task = await engine.sendTask(identity, {
      to: "muse",
      title: "D1 handoff",
      body: "Stored in D1",
      payload: { kind: "d1", publish: false },
    });
    const loaded = await storage.getTask(task.id);
    expect(loaded?.title).toBe("D1 handoff");
    expect(task.payload).toEqual({ kind: "d1", publish: false });

    const first = await engine.sendMessage(identity, {
      to: "muse",
      body: "only once",
      idempotency_key: "d1-msg-1",
    });
    const second = await engine.sendMessage(identity, {
      to: "muse",
      body: "only once",
      idempotency_key: "d1-msg-1",
    });
    expect(second.id).toBe(first.id);
  });
});
