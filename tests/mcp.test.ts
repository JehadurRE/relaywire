import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startLocalServer } from "../packages/server/src/index.ts";

describe("MCP SDK end-to-end", () => {
  let server: Awaited<ReturnType<typeof startLocalServer>>;
  let grokToken = "";
  let museToken = "";

  beforeAll(async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "relaywire-"));
    server = await startLocalServer({
      port: 18787,
      dataDir,
      adminToken: "admin-token",
      masterSecret: "master-secret",
      dashboardDir: join(process.cwd(), "packages/dashboard/public"),
    });
    const grok = await fetch(`${server.url}/api/agents`, {
      method: "POST",
      headers: { authorization: "Bearer admin-token", "content-type": "application/json" },
      body: JSON.stringify({ name: "grok-bot", kind: "grok" }),
    }).then((res) => res.json());
    const muse = await fetch(`${server.url}/api/agents`, {
      method: "POST",
      headers: { authorization: "Bearer admin-token", "content-type": "application/json" },
      body: JSON.stringify({ name: "muse", kind: "claude" }),
    }).then((res) => res.json());
    grokToken = grok.token;
    museToken = muse.token;
  });

  afterAll(async () => {
    await server.close();
  });

  it("lists tools and hands off a task over Streamable HTTP", async () => {
    const grok = await connect(server.url, grokToken);
    const muse = await connect(server.url, museToken);
    const tools = await grok.listTools();
    expect(tools.tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(["send_task", "claim_task", "complete_task", "reply_task"]),
    );

    const sent = await grok.callTool({
      name: "send_task",
      arguments: { to: "muse", title: "MCP handoff", body: "Please take this" },
    });
    const task = JSON.parse(textOf(sent));
    const claimed = await muse.callTool({ name: "claim_task", arguments: { task_id: task.id } });
    expect(JSON.parse(textOf(claimed)).status).toBe("claimed");
    const done = await muse.callTool({
      name: "complete_task",
      arguments: { task_id: task.id, result: { ok: true } },
    });
    expect(JSON.parse(textOf(done)).status).toBe("done");
    await grok.close();
    await muse.close();
  });
});

async function connect(url: string, token: string) {
  const client = new Client({ name: "test-client", version: "0.1.0" });
  const transport = new StreamableHTTPClientTransport(new URL("/mcp", url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return client;
}

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
  const item = result.content.find((entry) => entry.type === "text");
  return item?.text ?? "";
}
