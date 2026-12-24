import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { RelayEngine } from "./engine.js";
import { isRelayError, RelayError } from "./errors.js";
import { createRelayMcpServer } from "./mcp.js";
import { MAX_REQUEST_BYTES } from "./types.js";

export type AssetServer = {
  fetch(request: Request): Promise<Response>;
};

export type AppOptions = {
  engine: RelayEngine;
  publicUrl: string;
  allowedOrigins?: string[];
  assets?: AssetServer;
};

const NOINDEX = "noindex, nofollow";

function isNoindexPath(pathname: string): boolean {
  return pathname === "/mcp" || pathname.startsWith("/api/");
}

function withNoindex(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("x-robots-tag", NOINDEX);
  return new Response(response.body, { status: response.status, headers });
}

export async function handleAppRequest(request: Request, options: AppOptions): Promise<Response> {
  const url = new URL(request.url);
  const response = await routeAppRequest(request, options, url);
  // /mcp and /api/* are machine endpoints linked from public directories;
  // keep them out of search indexes, including 401/405 error responses.
  return isNoindexPath(url.pathname) ? withNoindex(response) : response;
}

async function routeAppRequest(
  request: Request,
  options: AppOptions,
  url: URL,
): Promise<Response> {
  const cors = corsHeaders(request, options.allowedOrigins ?? []);

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors });
  }

  try {
    if (url.pathname === "/robots.txt" && (request.method === "GET" || request.method === "HEAD")) {
      return new Response(request.method === "HEAD" ? null : "User-agent: *\nDisallow: /\n", {
        status: 200,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }

    if (url.pathname === "/healthz") {
      return json({ ok: true, service: "relaywire", version: "0.1.4" }, 200, cors);
    }

    if (url.pathname === "/mcp") {
      return withCors(await handleMcp(request, options.engine), cors);
    }

    if (url.pathname.startsWith("/api/")) {
      return withCors(await handleApi(request, url, options), cors);
    }

    if (options.assets && (request.method === "GET" || request.method === "HEAD")) {
      return options.assets.fetch(request);
    }

    return json({ error: "not_found" }, 404, cors);
  } catch (error) {
    if (isRelayError(error)) {
      return json({ error: error.code, message: error.message }, error.status, cors);
    }
    console.error(JSON.stringify({ level: "error", message: "unhandled", error: String(error) }));
    return json({ error: "internal_error", message: "Internal server error" }, 500, cors);
  }
}

async function handleMcp(request: Request, engine: RelayEngine): Promise<Response> {
  if (request.method !== "POST") {
    return json(
      { jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null },
      405,
    );
  }
  await engine.sweep();
  const identity = await engine.authenticate(bearer(request));
  const server = createRelayMcpServer(engine, identity);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    await transport.close();
    await server.close();
  }
}

async function handleApi(request: Request, url: URL, options: AppOptions): Promise<Response> {
  const engine = options.engine;
  await engine.sweep();
  const token = bearer(request) ?? url.searchParams.get("token");
  const identity = await engine.authenticate(token);

  if (url.pathname === "/api/events" && request.method === "GET") {
    if (identity.role !== "admin") {
      throw new RelayError(403, "forbidden", "Dashboard events require the admin token");
    }
    return sseResponse(engine, request);
  }

  if (url.pathname === "/api/dashboard" && request.method === "GET") {
    if (identity.role !== "admin") {
      throw new RelayError(403, "forbidden", "Dashboard requires the admin token");
    }
    return json(await engine.dashboardSnapshot());
  }

  if (url.pathname === "/api/agents" && request.method === "GET") {
    return json({ agents: await engine.listAgents(identity) });
  }

  if (url.pathname === "/api/agents" && request.method === "POST") {
    const body = await readJson(request);
    return json(await engine.registerAgent(identity, body), 201);
  }

  const rotateMatch = url.pathname.match(/^\/api\/agents\/([^/]+)\/rotate$/);
  if (rotateMatch && request.method === "POST") {
    return json(await engine.rotateToken(identity, decodeURIComponent(rotateMatch[1]!)));
  }

  const agentMatch = url.pathname.match(/^\/api\/agents\/([^/]+)$/);
  if (agentMatch && request.method === "PATCH") {
    const body = await readJson(request);
    return json(await engine.updateAgent(identity, decodeURIComponent(agentMatch[1]!), body));
  }

  if (url.pathname === "/api/tasks" && request.method === "GET") {
    const filter = url.searchParams.get("filter") ?? undefined;
    const status = url.searchParams.get("status") ?? undefined;
    const thread_id = url.searchParams.get("thread_id") ?? undefined;
    const limitParam = url.searchParams.get("limit");
    const limit = limitParam ? Number(limitParam) : undefined;
    return json({
      tasks: await engine.listTasks(identity, { filter, status, thread_id, limit }),
    });
  }

  if (url.pathname === "/api/tasks" && request.method === "POST") {
    const body = await readJson(request);
    const idempotency = request.headers.get("idempotency-key");
    return json(
      await engine.sendTask(identity, {
        ...(body as object),
        ...(idempotency ? { idempotency_key: idempotency } : {}),
      }),
      201,
    );
  }

  const taskMatch = url.pathname.match(/^\/api\/tasks\/([^/]+)(?:\/(claim|complete|fail|cancel|reply))?$/);
  if (taskMatch) {
    const taskId = decodeURIComponent(taskMatch[1]!);
    const action = taskMatch[2];
    if (!action && request.method === "GET") {
      return json(await engine.getTask(identity, { task_id: taskId }));
    }
    const body = request.method === "POST" ? await readJson(request) : {};
    if (action === "claim" && request.method === "POST") {
      return json(await engine.claimTask(identity, { task_id: taskId }));
    }
    if (action === "complete" && request.method === "POST") {
      return json(await engine.completeTask(identity, { task_id: taskId, ...(body as object) }));
    }
    if (action === "fail" && request.method === "POST") {
      return json(await engine.failTask(identity, { task_id: taskId, ...(body as object) }));
    }
    if (action === "cancel" && request.method === "POST") {
      return json(await engine.cancelTask(identity, { task_id: taskId }));
    }
    if (action === "reply" && request.method === "POST") {
      return json(await engine.replyTask(identity, { task_id: taskId, ...(body as object) }), 201);
    }
  }

  if (url.pathname === "/api/messages" && request.method === "GET") {
    return json({ messages: await engine.readMessages(identity, { unread_only: false }) });
  }

  if (url.pathname === "/api/messages" && request.method === "POST") {
    const body = await readJson(request);
    const idempotency = request.headers.get("idempotency-key");
    return json(
      await engine.sendMessage(identity, {
        ...(body as object),
        ...(idempotency ? { idempotency_key: idempotency } : {}),
      }),
      201,
    );
  }

  if (url.pathname === "/api/deliveries" && request.method === "GET") {
    if (identity.role !== "admin") {
      throw new RelayError(403, "forbidden", "Admin scope required");
    }
    const snapshot = await engine.dashboardSnapshot();
    return json({ deliveries: snapshot.deliveries });
  }

  throw new RelayError(404, "not_found", "Unknown API route");
}

function sseResponse(engine: RelayEngine, request: Request): Response {
  const encoder = new TextEncoder();
  let closed = false;
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };
      send("hello", { ok: true });
      let lastId: string | null = null;
      const initial = await engine.storage.latestEvents(50);
      for (const event of initial) {
        send("relay", event);
        lastId = event.id;
      }
      while (!closed && !request.signal.aborted) {
        await engine.sweep();
        const next = await engine.storage.listEvents(lastId, 50);
        for (const event of next) {
          send("relay", event);
          lastId = event.id;
        }
        send("ping", { t: Date.now() });
        await sleep(1000);
      }
      controller.close();
    },
    cancel() {
      closed = true;
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    },
  });
}

async function readJson(request: Request): Promise<unknown> {
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > MAX_REQUEST_BYTES) {
    throw new RelayError(413, "payload_too_large", "Request body too large");
  }
  const text = await request.text();
  if (text.length > MAX_REQUEST_BYTES) {
    throw new RelayError(413, "payload_too_large", "Request body too large");
  }
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new RelayError(400, "invalid_input", "Body must be JSON");
  }
}

function bearer(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match?.[1] ?? null;
}

function json(data: unknown, status = 200, extra?: HeadersInit): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", ...(extra ?? {}) },
  });
}

function corsHeaders(request: Request, allowed: string[]): HeadersInit {
  const origin = request.headers.get("origin");
  if (!origin) return {};
  if (allowed.length === 0) {
    const self = new URL(request.url).origin;
    if (origin !== self) return {};
  } else if (!allowed.includes(origin)) {
    return {};
  }
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-headers": "authorization, content-type, idempotency-key",
    "access-control-allow-methods": "GET,POST,PATCH,OPTIONS",
    vary: "Origin",
  };
}

function withCors(response: Response, cors: HeadersInit): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(cors)) headers.set(key, String(value));
  return new Response(response.body, { status: response.status, headers });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
