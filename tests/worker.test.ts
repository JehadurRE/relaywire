import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

describe("Cloudflare Worker", () => {
  let mf: Miniflare;

  beforeAll(async () => {
    const outdir = join(process.cwd(), "packages/worker/dist");
    mkdirSync(outdir, { recursive: true });
    const outfile = join(outdir, "worker-test.js");
    await build({
      entryPoints: [join(process.cwd(), "packages/worker/src/index.ts")],
      bundle: true,
      format: "esm",
      outfile,
      platform: "browser",
      conditions: ["workerd", "worker", "browser"],
      mainFields: ["module", "main"],
      external: ["cloudflare:workers"],
    });
    mf = new Miniflare({
      modules: true,
      scriptPath: outfile,
      modulesRoot: join(process.cwd(), "packages/worker/dist"),
      d1Databases: ["DB"],
      bindings: {
        RELAYWIRE_ADMIN_TOKEN: "admin-token",
        RELAYWIRE_MASTER_SECRET: "master-secret",
      },
      serviceBindings: {
        ASSETS: async () => new Response("dashboard"),
      },
    });
  });

  afterAll(async () => {
    await mf?.dispose();
  });

  it("serves health and authenticated agent registration", async () => {
    const health = await mf.dispatchFetch("http://relaywire.test/healthz");
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ ok: true, service: "relaywire", version: "0.1.4" });
    const created = await mf.dispatchFetch("http://relaywire.test/api/agents", {
      method: "POST",
      headers: {
        authorization: "Bearer admin-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({ name: "grok-bot", kind: "grok" }),
    });
    expect(created.status).toBe(201);
    const body = (await created.json()) as { token: string };
    expect(body.token).toMatch(/^rwa_/);
  });
});
