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
  const grok = await engine.registerAgent(admin, { name: "grok-bot", kind: "grok" });
  return { engine, museToken: muse.token, grokToken: grok.token };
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

describe("SEO: robots.txt and noindex headers", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;

  beforeEach(async () => {
    ctx = await setup();
  });

  it("serves /robots.txt as text/plain disallowing all crawlers", async () => {
    const res = await api(ctx.engine, "/robots.txt");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await res.text()).toBe("User-agent: *\nDisallow: /\n");
  });

  it("adds X-Robots-Tag noindex to /mcp 405 and /api/* 401 responses", async () => {
    const mcp = await api(ctx.engine, "/mcp");
    expect(mcp.status).toBe(405);
    expect(mcp.headers.get("x-robots-tag")).toBe("noindex, nofollow");

    const apiRes = await api(ctx.engine, "/api/tasks");
    expect(apiRes.status).toBe(401);
    expect(apiRes.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  });
});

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

describe("task lifecycle REST", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;

  beforeEach(async () => {
    ctx = await setup();
  });

  it("supersedes via POST /api/tasks and cancels via POST /api/tasks/:id/cancel", async () => {
    const created = await api(ctx.engine, "/api/tasks", {
      method: "POST",
      token: ctx.grokToken,
      body: JSON.stringify({ to: "muse", title: "V1", body: "old" }),
    });
    expect(created.status).toBe(201);
    const original = (await created.json()) as { id: string; supersedes_task_id: string | null };
    expect(original.supersedes_task_id).toBeNull();

    const replaced = await api(ctx.engine, "/api/tasks", {
      method: "POST",
      token: ctx.grokToken,
      body: JSON.stringify({
        to: "muse",
        title: "V2",
        body: "new",
        supersedes_task_id: original.id,
      }),
    });
    expect(replaced.status).toBe(201);
    const replacement = (await replaced.json()) as { id: string; supersedes_task_id: string };
    expect(replacement.supersedes_task_id).toBe(original.id);

    const fetched = await api(ctx.engine, `/api/tasks/${original.id}`, { token: ctx.grokToken });
    expect(((await fetched.json()) as { status: string }).status).toBe("cancelled");

    const cancelled = await api(ctx.engine, `/api/tasks/${replacement.id}/cancel`, {
      method: "POST",
      token: ctx.museToken,
      body: "{}",
    });
    expect(cancelled.status).toBe(200);
    expect(((await cancelled.json()) as { status: string }).status).toBe("cancelled");

    const again = await api(ctx.engine, `/api/tasks/${replacement.id}/cancel`, {
      method: "POST",
      token: ctx.museToken,
      body: "{}",
    });
    expect(again.status).toBe(409);
  });

  it("honours status and limit query params on GET /api/tasks", async () => {
    for (const title of ["One", "Two", "Three"]) {
      await api(ctx.engine, "/api/tasks", {
        method: "POST",
        token: ctx.grokToken,
        body: JSON.stringify({ to: "muse", title, body: title }),
      });
    }
    const listed = await api(ctx.engine, "/api/tasks?status=queued&limit=2", {
      token: ctx.museToken,
    });
    expect(listed.status).toBe(200);
    const body = (await listed.json()) as { tasks: Array<{ status: string }> };
    expect(body.tasks).toHaveLength(2);
    expect(body.tasks.every((task) => task.status === "queued")).toBe(true);
  });
});
