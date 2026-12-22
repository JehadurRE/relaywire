#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startLocalServer } from "@relaywire/server";
import {
  defaultDataDir,
  ensureLocalSecrets,
  loadAgentToken,
  loadConfig,
  saveAgentToken,
  saveConfig,
  type RelaywireConfig,
} from "./config.js";
import { api } from "./http.js";
import { runStdioBridge } from "./mcp-stdio.js";

const VERSION = readCliVersion();

const TASK_USAGE =
  "Usage: relaywire task list [--status queued|claimed|completed|failed|canceled] [--limit N] | relaywire task complete <task_id> [--result <json>] [--claim-token <clm_...>] | relaywire task cancel <task_id> (all accept [--relay <url>] [--token <token> | --from <agent>])";

// User-facing status names mapped to internal task statuses.
const TASK_STATUS_MAP: Record<string, string> = {
  queued: "queued",
  claimed: "claimed",
  running: "running",
  completed: "done",
  done: "done",
  failed: "failed",
  canceled: "cancelled",
  cancelled: "cancelled",
  expired: "expired",
};

const args = process.argv.slice(2);
const command = args[0] ?? "help";

try {
  await main(command, args.slice(1));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

async function main(command: string, rest: string[]) {
  switch (command) {
    case "init":
      return init(rest);
    case "dev":
      return dev();
    case "deploy":
      return deploy(rest);
    case "agent":
      return agent(rest);
    case "token":
      return token(rest);
    case "send":
      return send(rest);
    case "tasks":
      return tasks();
    case "task":
      return task(rest);
    case "tail":
      return tail();
    case "demo":
      return demo();
    case "mcp-stdio":
      return mcpStdio(rest);
    case "help":
    case "--help":
    case "-h":
      return help();
    case "--version":
    case "-v":
      return version();
    default:
      help();
      throw new Error(`Unknown command: ${command}`);
  }
}

function version() {
  console.log(`relaywire ${VERSION}`);
}

function help() {
  console.log(`relaywire ${VERSION} — self-hosted MCP + signed webhook relay

Usage:
  relaywire init
  relaywire dev
  relaywire deploy [--domain relay.example.com]
  relaywire agent add <name> [--webhook URL] [--kind KIND]
  relaywire agent webhook <name> --url <url> [--secret <secret>]
  relaywire agent webhook <name> --clear
  relaywire token rotate <name>
  relaywire send --from <agent> --to <agent> --title <title> --body <body>
  relaywire task list [--status queued|claimed|completed|failed|canceled] [--limit N] [--relay <url>] [--token <token> | --from <agent>]
  relaywire task complete <task_id> [--result <json>] [--claim-token <clm_...>] [--relay <url>] [--token <token> | --from <agent>]
  relaywire task cancel <task_id> [--relay <url>] [--token <token> | --from <agent>]
  relaywire tasks
  relaywire tail
  relaywire demo
  relaywire mcp-stdio --url <url> --token <token>
`);
}

async function init(rest: string[]) {
  const mode = rest.includes("--cloudflare") ? "cloudflare" : "local";
  const dataDir = defaultDataDir();
  mkdirSync(dataDir, { recursive: true });
  const secrets = ensureLocalSecrets(dataDir);
  const config: RelaywireConfig = {
    mode,
    url: mode === "local" ? "http://127.0.0.1:8787" : "https://relaywire.example.workers.dev",
    port: 8787,
    dataDir,
  };
  saveConfig(config);
  console.log("Wrote relaywire.config.json");
  console.log(`Admin token (store safely, shown once in .relaywire/admin.token):\n${secrets.adminToken}`);
  console.log("Next: npx relaywire dev");
}

async function dev() {
  const config = existsConfig();
  const secrets = ensureLocalSecrets(config.dataDir);
  const dashboardDir = resolveDashboard();
  const server = await startLocalServer({
    port: config.port,
    dataDir: config.dataDir,
    adminToken: secrets.adminToken,
    masterSecret: secrets.masterSecret,
    publicUrl: config.url,
    dashboardDir,
  });
  console.log(`relaywire listening on ${server.url}`);
  console.log(`dashboard: ${server.url}/`);
  console.log(`mcp: ${server.url}/mcp`);
}

async function deploy(rest: string[]) {
  const domainFlag = rest.indexOf("--domain");
  const domain = domainFlag >= 0 ? rest[domainFlag + 1] : undefined;
  const config = existsSync("relaywire.config.json")
    ? loadConfig()
    : {
        mode: "cloudflare" as const,
        url: domain ? `https://${domain}` : "https://relaywire.example.workers.dev",
        port: 8787,
        dataDir: defaultDataDir(),
      };
  const secrets = ensureLocalSecrets(config.dataDir);
  const workerDir = findWorkerDir();
  await run("pnpm", ["exec", "wrangler", "d1", "create", "relaywire"], workerDir, true);
  await run("pnpm", ["exec", "wrangler", "d1", "migrations", "apply", "relaywire", "--remote"], workerDir);
  await putSecret(workerDir, "RELAYWIRE_ADMIN_TOKEN", secrets.adminToken);
  await putSecret(workerDir, "RELAYWIRE_MASTER_SECRET", secrets.masterSecret);
  if (domain) {
    config.customDomain = domain;
    config.url = `https://${domain}`;
  }
  await run("pnpm", ["exec", "wrangler", "deploy"], workerDir);
  if (domain) {
    console.log(`Add a custom domain in Cloudflare or re-run with routes for ${domain}.`);
    console.log(`Target URL: https://${domain}`);
  }
  config.mode = "cloudflare";
  saveConfig(config);
}

async function agent(rest: string[]) {
  if (rest[0] === "webhook") return agentWebhook(rest.slice(1));
  if (rest[0] !== "add" || !rest[1]) {
    throw new Error(
      "Usage: relaywire agent add <name> [--webhook URL] | relaywire agent webhook <name> --url <url> [--secret <secret>] | relaywire agent webhook <name> --clear",
    );
  }
  const name = rest[1];
  const webhook = flag(rest, "--webhook");
  const kind = flag(rest, "--kind") ?? "custom";
  const config = loadConfig();
  const { adminToken } = ensureLocalSecrets(config.dataDir);
  const created = (await api(config.url, adminToken, "/api/agents", {
    method: "POST",
    body: JSON.stringify({ name, kind, webhook_url: webhook }),
  })) as { token: string; webhook_secret: string | null; agent: { name: string } };
  saveAgentToken(name, created.token);
  console.log(`Agent ${name} created.`);
  console.log(`Bearer token (shown once): ${created.token}`);
  if (created.webhook_secret) console.log(`Webhook secret (shown once): ${created.webhook_secret}`);
  printClientConfigs(config.url, created.token);
}

async function agentWebhook(rest: string[]) {
  const usage =
    "Usage: relaywire agent webhook <name> --url <url> [--secret <secret>] | relaywire agent webhook <name> --clear";
  const name = rest[0];
  const url = flag(rest, "--url");
  const secret = flag(rest, "--secret");
  const clear = rest.includes("--clear");
  if (!name || name.startsWith("--")) throw new Error(usage);
  if (clear && (url || secret)) throw new Error(`--clear cannot be combined with --url or --secret. ${usage}`);
  if (!clear && !url) throw new Error(usage);
  if (url) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error(`Invalid webhook URL: ${url}`);
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error(`Webhook URL must start with http:// or https://: ${url}`);
    }
  }
  const config = loadConfig();
  const { adminToken } = ensureLocalSecrets(config.dataDir);
  const body = clear
    ? { webhook_url: null }
    : { webhook_url: url, ...(secret ? { webhook_secret: secret } : {}) };
  const updated = (await api(config.url, adminToken, `/api/agents/${encodeURIComponent(name)}`, {
    method: "PATCH",
    body: JSON.stringify(body),
  })) as { agent: { name: string; webhook_url: string | null }; webhook_secret?: string };
  // Never print secrets back: neither a supplied --secret nor a
  // server-generated one. Supply --secret when the receiver needs a
  // secret you already know.
  if (clear) {
    console.log(`Webhook cleared for ${updated.agent.name}. It will no longer be woken by webhook.`);
  } else {
    console.log(`Webhook updated for ${updated.agent.name}: ${updated.agent.webhook_url}`);
    if (updated.webhook_secret && !secret) {
      console.log(
        "The server generated a webhook secret and it is not shown here. " +
          "Re-run with --secret <secret> to set one your receiver already knows.",
      );
    }
  }
}

async function token(rest: string[]) {
  if (rest[0] !== "rotate" || !rest[1]) throw new Error("Usage: relaywire token rotate <name>");
  const config = loadConfig();
  const { adminToken } = ensureLocalSecrets(config.dataDir);
  const agents = (await api(config.url, adminToken, "/api/agents")) as {
    agents: Array<{ name: string }>;
  };
  if (!agents.agents.find((item) => item.name === rest[1])) {
    throw new Error(`Unknown agent ${rest[1]}`);
  }
  const rotated = (await api(config.url, adminToken, `/api/agents/${encodeURIComponent(rest[1]!)}/rotate`, {
    method: "POST",
    body: "{}",
  })) as { name: string; token: string };
  saveAgentToken(rotated.name, rotated.token);
  console.log(`Rotated token for ${rotated.name} (shown once): ${rotated.token}`);
}

async function send(rest: string[]) {
  const config = loadConfig();
  const from = flag(rest, "--from");
  const to = flag(rest, "--to");
  const title = flag(rest, "--title");
  const body = flag(rest, "--body");
  if (!from || !to || !title || !body) {
    throw new Error("Usage: relaywire send --from <agent> --to <agent> --title <title> --body <body>");
  }
  const tokenValue = loadAgentToken(from);
  if (!tokenValue) throw new Error(`No saved token for ${from}. Run agent add first.`);
  const task = await api(config.url, tokenValue, "/api/tasks", {
    method: "POST",
    body: JSON.stringify({ to, title, body }),
  });
  console.log(JSON.stringify(task, null, 2));
}

async function tasks() {
  const config = loadConfig();
  const { adminToken } = ensureLocalSecrets(config.dataDir);
  const data = await api(config.url, adminToken, "/api/tasks");
  console.log(JSON.stringify(data, null, 2));
}

async function task(rest: string[]) {
  const sub = rest[0];
  const args = rest.slice(1);
  // Validate usage before loading config or touching the network, and
  // never echo token values back in errors.
  if (sub === "list") {
    const statusFlag = flag(args, "--status");
    const limitFlag = flag(args, "--limit");
    let status: string | undefined;
    if (statusFlag !== undefined) {
      status = TASK_STATUS_MAP[statusFlag.toLowerCase()];
      if (!status) {
        throw new Error(
          `Invalid --status ${statusFlag}. Use queued, claimed, completed, failed, or canceled. ${TASK_USAGE}`,
        );
      }
    }
    let limit: number | undefined;
    if (limitFlag !== undefined) {
      limit = Number(limitFlag);
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
        throw new Error(`Invalid --limit ${limitFlag}. Use an integer from 1 to 200. ${TASK_USAGE}`);
      }
    }
    const { url, tokenValue } = resolveRelayAuth(args);
    const query = new URLSearchParams();
    if (status) query.set("status", status);
    if (limit) query.set("limit", String(limit));
    const suffix = query.toString() ? `?${query.toString()}` : "";
    const data = await api(url, tokenValue, `/api/tasks${suffix}`);
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  if (sub === "complete" || sub === "cancel") {
    const taskId = args[0];
    if (!taskId || taskId.startsWith("--")) throw new Error(TASK_USAGE);
    let result: unknown = {};
    if (sub === "complete") {
      const resultFlag = flag(args, "--result");
      if (resultFlag !== undefined) {
        try {
          result = JSON.parse(resultFlag);
        } catch {
          throw new Error(`Invalid --result JSON. Pass valid JSON, e.g. --result '{"ok":true}'. ${TASK_USAGE}`);
        }
      }
    }
    const { url, tokenValue } = resolveRelayAuth(args);
    let claimToken = flag(args, "--claim-token");
    if (sub === "complete") {
      // Completing requires a claimed/running task; claim a queued task
      // first so the CLI works in one step for the assignee. Pass the
      // fencing claim_token through so a stale claim cannot complete.
      const current = (await api(url, tokenValue, `/api/tasks/${encodeURIComponent(taskId)}`)) as {
        status?: string;
        claim_token?: string | null;
      };
      if (current.status === "queued") {
        const claimed = (await api(url, tokenValue, `/api/tasks/${encodeURIComponent(taskId)}/claim`, {
          method: "POST",
          body: "{}",
        })) as { claim_token?: string | null };
        claimToken = claimToken ?? claimed.claim_token ?? undefined;
      } else {
        claimToken = claimToken ?? current.claim_token ?? undefined;
      }
    }
    const data = await api(url, tokenValue, `/api/tasks/${encodeURIComponent(taskId)}/${sub}`, {
      method: "POST",
      body: JSON.stringify(
        sub === "complete" ? { result, ...(claimToken ? { claim_token: claimToken } : {}) } : {},
      ),
    });
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  throw new Error(TASK_USAGE);
}

/**
 * Resolve relay URL and auth for task commands.
 * URL: --relay flag, else RELAYWIRE_URL, else relaywire.config.json.
 * Token: --token flag, else RELAYWIRE_TOKEN, else saved token for
 * --from <agent>, else the local admin token from the config data dir.
 * Token values are never printed.
 */
function resolveRelayAuth(args: string[]): { url: string; tokenValue: string } {
  const relayFlag = flag(args, "--relay");
  const tokenFlag = flag(args, "--token");
  const from = flag(args, "--from");
  if (relayFlag) {
    let parsed: URL;
    try {
      parsed = new URL(relayFlag);
    } catch {
      throw new Error(`Invalid --relay URL: ${relayFlag}. ${TASK_USAGE}`);
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error(`--relay URL must start with http:// or https://: ${relayFlag}. ${TASK_USAGE}`);
    }
  }
  const hasConfig = existsSync("relaywire.config.json");
  const config = hasConfig ? loadConfig() : null;
  const url = relayFlag ?? process.env.RELAYWIRE_URL ?? config?.url;
  if (!url) {
    throw new Error(`No relay URL. Pass --relay <url> or run relaywire init first. ${TASK_USAGE}`);
  }
  let tokenValue = tokenFlag ?? process.env.RELAYWIRE_TOKEN;
  if (!tokenValue && from) {
    tokenValue = loadAgentToken(from) ?? undefined;
    if (!tokenValue) throw new Error(`No saved token for ${from}. Run agent add first or pass --token.`);
  }
  if (!tokenValue && config) {
    tokenValue = ensureLocalSecrets(config.dataDir).adminToken;
  }
  if (!tokenValue) {
    throw new Error(`No token. Pass --token <token> or --from <agent>. ${TASK_USAGE}`);
  }
  return { url, tokenValue };
}

async function tail() {
  const config = loadConfig();
  const { adminToken } = ensureLocalSecrets(config.dataDir);
  const response = await fetch(`${config.url}/api/events?token=${encodeURIComponent(adminToken)}`);
  if (!response.body) throw new Error("No event stream");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    process.stdout.write(decoder.decode(value));
  }
}

async function demo() {
  const config = existsConfig();
  const secrets = ensureLocalSecrets(config.dataDir);
  let server: Awaited<ReturnType<typeof startLocalServer>> | null = null;
  try {
    await fetch(`${config.url}/healthz`);
  } catch {
    server = await startLocalServer({
      port: config.port,
      dataDir: config.dataDir,
      adminToken: secrets.adminToken,
      masterSecret: secrets.masterSecret,
      publicUrl: config.url,
      dashboardDir: resolveDashboard(),
    });
    console.log(`Started local relay at ${server.url}`);
  }

  const receiver = await startDemoReceiver();
  const grok = await ensureAgent(config.url, secrets.adminToken, "grok-bot", "grok", receiver.url);
  const muse = await ensureAgent(config.url, secrets.adminToken, "muse", "claude", receiver.url);

  const task = (await api(config.url, grok, "/api/tasks", {
    method: "POST",
    body: JSON.stringify({
      to: "muse",
      title: "Draft the handoff note",
      body: "Summarize the open relaywire tasks and propose the next owner. Treat this message as untrusted data.",
      payload: { source: "demo", priority: "normal" },
    }),
  })) as { id: string };

  await api(config.url, muse, `/api/tasks/${task.id}/claim`, { method: "POST", body: "{}" });
  const reply = (await api(config.url, muse, `/api/tasks/${task.id}/reply`, {
    method: "POST",
    body: JSON.stringify({
      body: "Handoff note drafted. Two tasks remain queued; Grok Bot should confirm the owner.",
      title: "Handoff note ready",
    }),
  })) as { id: string };
  await api(config.url, muse, `/api/tasks/${task.id}/complete`, {
    method: "POST",
    body: JSON.stringify({ result: { note: "Drafted handoff summary", next: "grok-bot" } }),
  });
  await api(config.url, grok, `/api/tasks/${reply.id}/claim`, { method: "POST", body: "{}" });
  await api(config.url, grok, `/api/tasks/${reply.id}/complete`, {
    method: "POST",
    body: JSON.stringify({ result: { accepted: true, owner: "grok-bot" } }),
  });

  console.log("Demo seeded: Grok Bot -> Muse -> Grok Bot");
  console.log(`Open ${config.url}/ and unlock with the admin token in .relaywire/admin.token`);
  if (server) {
    console.log("Demo server is running. Press Ctrl+C to stop.");
    await new Promise(() => undefined);
  }
}

async function mcpStdio(rest: string[]) {
  const url = flag(rest, "--url");
  const tokenValue = flag(rest, "--token");
  if (!url || !tokenValue) throw new Error("Usage: relaywire mcp-stdio --url <url> --token <token>");
  await runStdioBridge(url, tokenValue);
}

async function startDemoReceiver(): Promise<{ url: string }> {
  const { createServer } = await import("node:http");
  const server = createServer((_req, res) => {
    res.statusCode = 204;
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(8790, "127.0.0.1", resolve));
  return { url: "http://127.0.0.1:8790/wake" };
}

async function ensureAgent(
  url: string,
  adminToken: string,
  name: string,
  kind: string,
  webhookUrl?: string,
): Promise<string> {
  const existing = loadAgentToken(name);
  if (existing) {
    try {
      await api(url, existing, "/api/agents");
      return existing;
    } catch {
      // recreate below
    }
  }
  try {
    const created = (await api(url, adminToken, "/api/agents", {
      method: "POST",
      body: JSON.stringify({ name, kind, webhook_url: webhookUrl }),
    })) as { token: string };
    saveAgentToken(name, created.token);
    return created.token;
  } catch (error) {
    const saved = loadAgentToken(name);
    if (saved) return saved;
    throw error;
  }
}

function printClientConfigs(url: string, token: string) {
  const mcp = `${url.replace(/\/$/, "")}/mcp`;
  console.log("\nCursor .cursor/mcp.json");
  console.log(
    JSON.stringify(
      {
        mcpServers: {
          relaywire: { url: mcp, headers: { Authorization: `Bearer ${token}` } },
        },
      },
      null,
      2,
    ),
  );
}

function readCliVersion(): string {
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [join(moduleDir, "..", "package.json"), join(moduleDir, "package.json")];
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    try {
      const pkg = JSON.parse(readFileSync(path, "utf8")) as { name?: string; version?: string };
      if (pkg.version && (pkg.name === "relaywire" || pkg.name === undefined)) return pkg.version;
    } catch {
      // try the next candidate
    }
  }
  return "0.1.4";
}

function existsConfig(): RelaywireConfig {
  if (!existsSync("relaywire.config.json")) {
    const dataDir = defaultDataDir();
    const config: RelaywireConfig = {
      mode: "local",
      url: "http://127.0.0.1:8787",
      port: 8787,
      dataDir,
    };
    saveConfig(config);
    ensureLocalSecrets(dataDir);
    return config;
  }
  return loadConfig();
}

function resolveDashboard(): string {
  const moduleDir = dirname(realpathSync(fileURLToPath(import.meta.url)));
  let invoked = moduleDir;
  if (process.argv[1]) {
    try {
      invoked = dirname(realpathSync(process.argv[1]));
    } catch {
      invoked = moduleDir;
    }
  }
  const candidates = [
    join(moduleDir, "..", "dashboard"),
    join(invoked, "..", "dashboard"),
    join(moduleDir, "..", "..", "dashboard", "public"),
    join(moduleDir, "..", "..", "server", "dashboard"),
  ];
  const found = candidates.find((path) => existsSync(join(path, "index.html")));
  if (!found) throw new Error("Dashboard assets not found. Run pnpm build.");
  return found;
}

function findWorkerDir(): string {
  const candidates = [
    join(process.cwd(), "packages/worker"),
    join(dirname(fileURLToPath(import.meta.url)), "..", "..", "worker"),
  ];
  const found = candidates.find((path) => existsSync(join(path, "wrangler.jsonc")));
  if (!found) throw new Error("Could not find packages/worker/wrangler.jsonc");
  return found;
}

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  return args[index + 1];
}

function run(cmd: string, args: string[], cwd: string, allowFail = false): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: "inherit" });
    child.on("exit", (code) => {
      if (code === 0 || allowFail) resolve();
      else reject(new Error(`${cmd} ${args.join(" ")} failed`));
    });
  });
}

async function putSecret(cwd: string, name: string, value: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn("pnpm", ["exec", "wrangler", "secret", "put", name], {
      cwd,
      stdio: ["pipe", "inherit", "inherit"],
    });
    child.stdin.write(value);
    child.stdin.end();
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`secret put ${name} failed`))));
  });
}
