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
  it("declares all four annotation hints on every tool", async () => {
    const grok = await connect(server.url, grokToken);
    const tools = await grok.listTools();
    expect(tools.tools).toHaveLength(14);
    for (const tool of tools.tools) {
      expect(tool.annotations, tool.name).toBeDefined();
      for (const hint of [
        "readOnlyHint",
        "destructiveHint",
        "idempotentHint",
        "openWorldHint",
      ] as const) {
        expect(typeof tool.annotations?.[hint], `${tool.name}.${hint}`).toBe("boolean");
      }
    }
    const byName = new Map(tools.tools.map((tool) => [tool.name, tool.annotations]));
    expect(byName.get("list_tasks")?.readOnlyHint).toBe(true);
    expect(byName.get("read_messages")?.readOnlyHint).toBe(false); // marks messages read
    expect(byName.get("cancel_task")?.destructiveHint).toBe(true);
    expect(byName.get("send_task")?.openWorldHint).toBe(true); // wakes the assignee by webhook
    expect(byName.get("claim_task")?.openWorldHint).toBe(false);
    await grok.close();
  });

  it("supersedes and cancels tasks over MCP", async () => {
    const grok = await connect(server.url, grokToken);
    const muse = await connect(server.url, museToken);
    const tools = await grok.listTools();
    const sendTask = tools.tools.find((tool) => tool.name === "send_task");
    expect(sendTask?.inputSchema.properties).toHaveProperty("supersedes_task_id");
    expect(tools.tools.map((tool) => tool.name)).toContain("cancel_task");

    const original = JSON.parse(
      textOf(
        await grok.callTool({
          name: "send_task",
          arguments: { to: "muse", title: "MCP V1", body: "old" },
        }),
      ),
    );
    const replacement = JSON.parse(
      textOf(
        await grok.callTool({
          name: "send_task",
          arguments: {
            to: "muse",
            title: "MCP V2",
            body: "new",
            supersedes_task_id: original.id,
          },
        }),
      ),
    );
    expect(replacement.supersedes_task_id).toBe(original.id);
    const loaded = JSON.parse(
      textOf(await muse.callTool({ name: "get_task", arguments: { task_id: original.id } })),
    );
    expect(loaded.status).toBe("cancelled");

    const cancelled = JSON.parse(
      textOf(await muse.callTool({ name: "cancel_task", arguments: { task_id: replacement.id } })),
    );
    expect(cancelled.status).toBe("cancelled");
    await grok.close();
    await muse.close();
  });

  it("round-trips structured payloads and dedupes send_message retries", async () => {
    const grok = await connect(server.url, grokToken);
    const muse = await connect(server.url, museToken);
    const tools = await grok.listTools();
    const sendMessage = tools.tools.find((tool) => tool.name === "send_message");
    expect(sendMessage?.inputSchema.properties).toHaveProperty("idempotency_key");

    const payload = { kind: "launch_pack", publish: false, items: ["devto", "show_hn"] };
    const sent = await grok.callTool({
      name: "send_task",
      arguments: { to: "muse", title: "Structured MCP", body: "see payload", payload },
    });
    const task = JSON.parse(textOf(sent));
    expect(task.payload).toEqual(payload);
    expect(JSON.parse(task.payload_json)).toEqual(payload);

    const loaded = JSON.parse(
      textOf(await muse.callTool({ name: "get_task", arguments: { task_id: task.id } })),
    );
    expect(loaded.payload).toEqual(payload);

    const listed = JSON.parse(textOf(await muse.callTool({ name: "list_tasks", arguments: {} })));
    expect(listed.find((item: { id: string }) => item.id === task.id)?.payload).toEqual(payload);

    const first = JSON.parse(
      textOf(
        await grok.callTool({
          name: "send_message",
          arguments: { to: "muse", body: "only once", idempotency_key: "mcp-msg-1" },
        }),
      ),
    );
    const second = JSON.parse(
      textOf(
        await grok.callTool({
          name: "send_message",
          arguments: { to: "muse", body: "only once", idempotency_key: "mcp-msg-1" },
        }),
      ),
    );
    expect(second.id).toBe(first.id);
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
