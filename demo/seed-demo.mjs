// Seeded local demo for the rolltape recording in demo/demo.tape.
//
// DEMO ONLY — fictional data, loopback only, nothing real:
// - Starts the real relaywire local server on 127.0.0.1 with a throwaway
//   temp data dir and per-run random admin/master secrets. The secrets are
//   generated in memory, never printed, and never written to the repo.
// - Seeds three fictional agents (demo-planner, demo-builder, demo-reviewer)
//   and fictional handoff tasks through the public REST API, the same flow
//   `relaywire demo` uses. Webhooks go to a local 204 receiver on loopback.
// - Serves the dashboard through a tiny loopback proxy that pre-unlocks it
//   (sessionStorage) so the recording never shows a token being typed.
//   Anyone who can reach this port can open the demo dashboard, which is
//   why it binds 127.0.0.1 only and holds no real data. Never reuse this
//   script for a real relay.
//
// Run from the repo root after building:
//   pnpm install && pnpm build
//   node demo/seed-demo.mjs
// Then open http://127.0.0.1:8791/ or record demo/demo.tape with rolltape.
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startLocalServer } from "../packages/server/dist/index.js";

const PUBLIC_PORT = 8791;
const RELAY_PORT = 8793;
const RECEIVER_PORT = 8792;
const relayUrl = `http://127.0.0.1:${RELAY_PORT}`;

const adminToken = `rwadm_${randomBytes(24).toString("base64url")}`;
const masterSecret = `rwsec_${randomBytes(24).toString("base64url")}`;
const dataDir = mkdtempSync(join(tmpdir(), "relaywire-demo-"));
const dashboardDir = join(dirname(fileURLToPath(import.meta.url)), "..", "packages", "dashboard", "public");

// Local webhook receiver: accepts signed wake-ups and returns 204, so the
// dashboard delivery log shows real delivered rows for fictional agents.
const receiver = createServer((_req, res) => {
  res.statusCode = 204;
  res.end();
});
await new Promise((resolve) => receiver.listen(RECEIVER_PORT, "127.0.0.1", resolve));

await startLocalServer({
  port: RELAY_PORT,
  host: "127.0.0.1",
  dataDir,
  adminToken,
  masterSecret,
  publicUrl: `http://127.0.0.1:${PUBLIC_PORT}`,
  dashboardDir,
});

async function api(token, path, body) {
  const response = await fetch(`${relayUrl}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(`${path} failed: ${JSON.stringify(data)}`);
  return data;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const wake = `http://127.0.0.1:${RECEIVER_PORT}/wake`;

const planner = (await api(adminToken, "/api/agents", { name: "demo-planner", kind: "demo", webhook_url: wake })).token;
const builder = (await api(adminToken, "/api/agents", { name: "demo-builder", kind: "demo", webhook_url: wake })).token;
const reviewer = (await api(adminToken, "/api/agents", { name: "demo-reviewer", kind: "demo", webhook_url: wake })).token;

// 1) Completed handoff with a reply thread: planner -> builder -> planner.
const checklist = await api(planner, "/api/tasks", {
  to: "demo-builder",
  title: "Draft the demo launch checklist",
  body: "Fictional demo task: draft a short launch checklist and reply with the next owner.",
  payload: { source: "seeded-demo", priority: "normal" },
});
await sleep(60);
await api(builder, `/api/tasks/${checklist.id}/claim`, {});
await sleep(60);
const checklistReply = await api(builder, `/api/tasks/${checklist.id}/reply`, {
  title: "Demo checklist ready",
  body: "Checklist drafted. Two demo items remain; demo-planner should confirm the owner.",
});
await sleep(60);
await api(builder, `/api/tasks/${checklist.id}/complete`, {
  result: { note: "Drafted demo checklist", next: "demo-planner" },
});
await sleep(60);
await api(planner, `/api/tasks/${checklistReply.id}/claim`, {});
await sleep(60);
await api(planner, `/api/tasks/${checklistReply.id}/complete`, {
  result: { accepted: true, owner: "demo-planner" },
});
await sleep(60);

// 2) Claimed task still in progress: builder -> reviewer.
const webhookCheck = await api(builder, "/api/tasks", {
  to: "demo-reviewer",
  title: "Check the demo webhook log",
  body: "Fictional demo task: confirm the signed wake-up deliveries landed in the log.",
  payload: { source: "seeded-demo" },
});
await sleep(60);
await api(reviewer, `/api/tasks/${webhookCheck.id}/claim`, {});
await sleep(60);

// 3) Queued task waiting for its agent: planner -> reviewer.
await api(planner, "/api/tasks", {
  to: "demo-reviewer",
  title: "Review the demo release notes",
  body: "Fictional demo task: read the draft release notes and flag anything unclear.",
  payload: { source: "seeded-demo" },
});

// Wait until webhook deliveries have landed so the dashboard is settled.
for (let attempt = 0; attempt < 50; attempt += 1) {
  const snapshot = await api(adminToken, "/api/dashboard");
  if (snapshot.deliveries?.some((delivery) => delivery.ok)) break;
  await sleep(100);
}

// Loopback proxy: forwards to the relay and pre-unlocks the dashboard for
// the recording. The per-run token only ever lives in this process and in
// the browser tab's sessionStorage; it is never rendered on screen.
const unlock = `<script>sessionStorage.setItem("relaywire.admin", ${JSON.stringify(adminToken)});</script>`;
const proxy = createServer(async (req, res) => {
  try {
    const upstream = await fetch(`${relayUrl}${req.url}`, {
      method: req.method,
      headers: { ...req.headers, host: `127.0.0.1:${RELAY_PORT}` },
      body: req.method === "GET" || req.method === "HEAD" ? undefined : req,
      duplex: req.method === "GET" || req.method === "HEAD" ? undefined : "half",
    });
    const headers = Object.fromEntries(upstream.headers.entries());
    delete headers["content-length"];
    delete headers["content-encoding"];
    if (req.url === "/" || req.url === "/index.html") {
      const html = (await upstream.text()).replace(
        '<script src="/app.js" type="module"></script>',
        `${unlock}<script src="/app.js" type="module"></script>`,
      );
      res.writeHead(upstream.status, headers);
      res.end(html);
      return;
    }
    res.writeHead(upstream.status, headers);
    if (upstream.body) {
      for await (const chunk of upstream.body) res.write(chunk);
    }
    res.end();
  } catch (error) {
    res.statusCode = 502;
    res.end(String(error));
  }
});
await new Promise((resolve) => proxy.listen(PUBLIC_PORT, "127.0.0.1", resolve));

console.log(`Seeded demo dashboard (fictional data, loopback only): http://127.0.0.1:${PUBLIC_PORT}/`);
console.log("Press Ctrl+C to stop.");
