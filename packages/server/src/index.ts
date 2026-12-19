import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdirSync, readFileSync, existsSync, statSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import {
  RelayEngine,
  createSqliteStorage,
  handleAppRequest,
  randomToken,
  sha256Hex,
} from "@relaywire/core";

export type LocalServerOptions = {
  port?: number;
  host?: string;
  dataDir: string;
  adminToken: string;
  masterSecret: string;
  publicUrl?: string;
  dashboardDir?: string;
};

export async function startLocalServer(options: LocalServerOptions) {
  mkdirSync(options.dataDir, { recursive: true });
  const dbPath = join(options.dataDir, "relaywire.sqlite");
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  const storage = createSqliteStorage(db);
  await storage.migrate();
  const engine = new RelayEngine({
    storage,
    masterSecret: options.masterSecret,
  });
  await engine.bootstrapAdmin(options.adminToken);
  await storage.setMeta("admin_token_hash", await sha256Hex(options.adminToken));

  const dashboardDir =
    options.dashboardDir ?? join(dirname(fileURLToPath(import.meta.url)), "..", "dashboard");
  const host = options.host ?? "0.0.0.0";
  const port = options.port ?? 8787;
  const publicHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  const publicUrl = options.publicUrl ?? `http://${publicHost}:${port}`;

  const server = createServer(async (req, res) => {
    try {
      const request = await toWebRequest(req, publicUrl);
      const response = await handleAppRequest(request, {
        engine,
        publicUrl,
        assets: {
          fetch: async (assetReq) => serveDashboard(assetReq, dashboardDir),
        },
      });
      await writeWebResponse(res, response);
    } catch (error) {
      res.statusCode = 500;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: "internal_error", message: String(error) }));
    }
  });

  const sweep = setInterval(() => {
    void engine.sweep();
  }, 5000);

  await new Promise<void>((resolve) => server.listen(port, host, resolve));
  return {
    engine,
    storage,
    url: publicUrl,
    close: async () => {
      clearInterval(sweep);
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
      db.close();
    },
  };
}

export function ensureSecrets(dataDir: string): { adminToken: string; masterSecret: string } {
  mkdirSync(dataDir, { recursive: true });
  const adminPath = join(dataDir, "admin.token");
  const masterPath = join(dataDir, "master.secret");
  const adminToken = existsSync(adminPath) ? readFileSync(adminPath, "utf8").trim() : randomToken("rwadm");
  const masterSecret = existsSync(masterPath)
    ? readFileSync(masterPath, "utf8").trim()
    : randomToken("rwsec");
  return { adminToken, masterSecret };
}

async function toWebRequest(req: IncomingMessage, publicUrl: string): Promise<Request> {
  const host = req.headers.host ?? "127.0.0.1";
  const url = new URL(req.url ?? "/", publicUrl.startsWith("http") ? publicUrl : `http://${host}`);
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === "string") headers.set(key, value);
    else if (Array.isArray(value)) headers.set(key, value.join(", "));
  }
  const method = req.method ?? "GET";
  const body =
    method === "GET" || method === "HEAD" ? undefined : await readNodeBody(req);
  return new Request(url, { method, headers, body, duplex: body ? "half" : undefined } as RequestInit);
}

function readNodeBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function writeWebResponse(res: ServerResponse, response: Response): Promise<void> {
  res.statusCode = response.status;
  response.headers.forEach((value, key) => {
    res.setHeader(key, value);
  });
  if (!response.body) {
    res.end();
    return;
  }
  const reader = response.body.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    res.write(Buffer.from(value));
  }
  res.end();
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".json": "application/json",
};

async function serveDashboard(request: Request, dashboardDir: string): Promise<Response> {
  const url = new URL(request.url);
  let pathname = url.pathname === "/" ? "/index.html" : url.pathname;
  const filePath = join(dashboardDir, pathname);
  if (!filePath.startsWith(dashboardDir) || !existsSync(filePath) || statSync(filePath).isDirectory()) {
    const index = join(dashboardDir, "index.html");
    if (!existsSync(index)) {
      return new Response("Dashboard assets missing. Run pnpm build.", { status: 500 });
    }
    return new Response(readFileSync(index), {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
  return new Response(readFileSync(filePath), {
    headers: { "content-type": MIME[extname(filePath)] ?? "application/octet-stream" },
  });
}
