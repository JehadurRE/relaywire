import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { RelayEngine } from "../src/engine.js";
import { handleAppRequest } from "../src/http.js";
import { createSqliteStorage } from "../src/sqlite.js";

async function setup() {
  const db = new DatabaseSync(":memory:");
  const storage = createSqliteStorage(db);
  await storage.migrate();
  const engine = new RelayEngine({
    storage,
    masterSecret: "master-secret",
    fetchImpl: async () => new Response("ok", { status: 200 }),
  });
  await engine.bootstrapAdmin("admin-token");
  const admin = await engine.authenticate("admin-token");
  const muse = await engine.registerAgent(admin, { name: "muse", kind: "claude" });
  return { engine, museToken: muse.token };
}

async function api(
  engine: RelayEngine,
  path: string,
  init: RequestInit & { token?: string } = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.token) headers.set("authorization", `Bearer ${init.token}`);
  if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  return handleAppRequest(new Request(`http://relaywire.test${path}`, { ...init, headers }), {
    engine,
    publicUrl: "http://relaywire.test",
  });
}

describe("PATCH /api/agents/:name", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;

  beforeEach(async () => {
    ctx = await setup();
  });

  it("updates webhook_url, accepts a custom secret, and clears both", async () => {
    const created = await api(ctx.engine, "/api/agents/muse", {
      method: "PATCH",
      token: "admin-token",
      body: JSON.stringify({ webhook_url: "https://example.com/muse" }),
    });
    expect(created.status).toBe(200);
    const createdBody = (await created.json()) as {
      agent: { name: string; webhook_url: string | null };
      webhook_secret?: string;
    };
    expect(createdBody.agent.webhook_url).toBe("https://example.com/muse");
    expect(createdBody.webhook_secret).toMatch(/^rws_/);

    const custom = await api(ctx.engine, "/api/agents/muse", {
      method: "PATCH",
      token: "admin-token",
      body: JSON.stringify({ webhook_secret: "custom-webhook-secret" }),
    });
    expect(custom.status).toBe(200);
    const customBody = (await custom.json()) as { webhook_secret?: string };
    expect(customBody.webhook_secret).toBe("custom-webhook-secret");

    const cleared = await api(ctx.engine, "/api/agents/muse", {
      method: "PATCH",
      token: "admin-token",
      body: JSON.stringify({ webhook_url: null }),
    });
    expect(cleared.status).toBe(200);
    const clearedBody = (await cleared.json()) as {
      agent: { webhook_url: string | null };
      webhook_secret?: string;
    };
    expect(clearedBody.agent.webhook_url).toBeNull();
    expect(clearedBody.webhook_secret).toBeUndefined();
    const stored = await ctx.engine.storage.getAgentByName("muse");
    expect(stored?.webhook_url).toBeNull();
    expect(stored?.webhook_secret_enc).toBeNull();
  });

  it("returns 404 for an unknown agent and 403 for a non-admin token", async () => {
    const missing = await api(ctx.engine, "/api/agents/nobody", {
      method: "PATCH",
      token: "admin-token",
      body: JSON.stringify({ webhook_url: "https://example.com/nobody" }),
    });
    expect(missing.status).toBe(404);

    const forbidden = await api(ctx.engine, "/api/agents/muse", {
      method: "PATCH",
      token: ctx.museToken,
      body: JSON.stringify({ webhook_url: "https://example.com/muse" }),
    });
    expect(forbidden.status).toBe(403);
  });
});
