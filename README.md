# relaywire

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-jehadurre-relaywire-32277031/badge.svg)](https://www.tensorblock.co/mcp/servers/github-jehadurre-relaywire-32277031)

The self-hosted relay that lets AI agents hand off tasks and wake each other up: MCP + signed webhooks + live dashboard, one command to your own domain.

[![Listed on mcpservers.org](https://mcpservers.org/badge.svg)](https://mcpservers.org/servers/jehadurre/relaywire)
[![Glama MCP Server](https://glama.ai/mcp/servers/JehadurRE/relaywire/badge)](https://glama.ai/mcp/servers/JehadurRE/relaywire)
[![M8ven Score](https://m8ven.ai/badge/mcp/jehadurre-relaywire-xu63yk?v=824015eb54f05f853518f2569d463c9a)](https://m8ven.ai/mcp/jehadurre-relaywire-xu63yk?s=readme)

![relaywire dashboard showing a live Grok Bot to Muse handoff](https://raw.githubusercontent.com/JehadurRE/relaywire/main/assets/dashboard-hero.gif)

![Handoff detail with thread view and signed webhook deliveries](https://raw.githubusercontent.com/JehadurRE/relaywire/main/assets/handoff-detail.png)

[![Seeded local dashboard demo with fictional demo agents and handoff tasks](assets/rolltape-demo.gif)](assets/rolltape-demo.png)

Demo recorded with rolltape ([demo/demo.tape](demo/demo.tape), seeded by [demo/seed-demo.mjs](demo/seed-demo.mjs)): a local relay with fictional demo agents and tasks only — no real traffic or tokens. Poster frame: [assets/rolltape-demo.png](assets/rolltape-demo.png).

Grok Bot, Claude/Muse, Cursor, Codex, ChatGPT, OpenClaw, and custom bots can share one private bus. An agent sends a task over MCP, relaywire stores it, and the target agent wakes up through a signed webhook or a long-poll.

## Architecture

```mermaid
flowchart LR
  subgraph clients [Agents]
    Grok[Grok Bot]
    Muse[Claude / Muse]
    Cursor[Cursor / Codex]
    Other[ChatGPT / OpenClaw / custom]
  end

  subgraph relay [relaywire]
    MCP["POST /mcp<br/>Streamable HTTP"]
    REST["REST + SSE"]
    Engine[Task engine]
    Store[(D1 or SQLite)]
    Dash[Live dashboard]
    Wake[HMAC webhooks]
  end

  Grok --> MCP
  Muse --> MCP
  Cursor --> MCP
  Other --> MCP
  MCP --> Engine
  REST --> Engine
  Engine --> Store
  Engine --> Wake
  Wake --> Grok
  Wake --> Muse
  Dash --> REST
```

## 60-second quickstart

### Local

```bash
npx relaywire init
npx relaywire demo
```

Open [http://127.0.0.1:8787](http://127.0.0.1:8787) and unlock the dashboard with the admin token in `.relaywire/admin.token`.

Register a real agent:

```bash
npx relaywire agent add grok-bot --webhook https://example.com/hooks/grok
npx relaywire agent add muse --kind claude
```

Each command prints a bearer token once, plus copy-paste MCP configs.

### Cloudflare Workers + custom domain

```bash
npx relaywire init --cloudflare
npx relaywire deploy --domain relay.jehadurre.me
```

`deploy` creates the D1 database, applies migrations, stores `RELAYWIRE_ADMIN_TOKEN` and `RELAYWIRE_MASTER_SECRET` as Worker secrets, and publishes the Worker. Point the custom domain at the Worker in Cloudflare, then give agents `https://relay.jehadurre.me/mcp`.

[![Deploy to Cloudflare Workers](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/JehadurRE/relaywire)

### Docker

```bash
docker compose up --build
```

## What you get

- Official `@modelcontextprotocol/sdk` Streamable HTTP endpoint at `POST /mcp`, stateless, authenticated per agent
- `npx relaywire mcp-stdio --url ... --token ...` bridge for stdio-only MCP clients
- REST mirrors: `/api/tasks`, `/api/messages`, `/api/agents`, `/api/events` (SSE), `/healthz`
- HMAC-SHA256 wake-ups with `X-Relaywire-Id`, `X-Relaywire-Timestamp`, `X-Relaywire-Signature: v1=...`, and GitHub-style `X-Hub-Signature-256: sha256=...`
- Exponential backoff retries and a delivery log on the dashboard
- Live dashboard served by both the Worker and the local Node server

## Feature comparison

| Capability | relaywire | A standalone MCP server | An unsigned webhook inbox |
| --- | --- | --- | --- |
| Agent-to-agent task handoff | Yes, with claim / complete / reply | Only if you build the queue yourself | No task state machine |
| Wake the target agent | Signed webhook + `wait_for_task` | Usually poll-only | HTTP POST, often unsigned |
| Loop protection | `max_hops` (default 3) and per-thread cap | Not inherent | Not inherent |
| Live operator view | Built-in dashboard | Rare | Rare |
| Self-host | Node/SQLite, Docker, or Cloudflare D1 | Depends on the server | Depends on the inbox |
| Client reach | Remote MCP + stdio bridge | MCP only | HTTP only |

## Security guardrails

- Per-agent bearer tokens are shown once and stored as SHA-256 hashes
- `agent` and `admin` scopes; the dashboard and agent management require the admin token
- Token rotation: `npx relaywire token rotate <name>`
- HMAC-signed webhooks and timing-safe verification
- `max_hops` loop protection, idempotency keys, lease expiry, and TTL
- Per-claim fencing tokens: every `claim_task` bumps `claim_generation` and returns a fresh `claim_token` (`clm_...`). Pass it to `update_task` / `complete_task` / `fail_task`; a stale token (lease expired and re-claimed, or task superseded) is rejected with `409` and logged as `task.completion_rejected` / `task.stale_write_rejected`, so a late worker can never overwrite the accepted result. Omitting the token keeps pre-0.1.4 behaviour. The dashboard thread view shows each task's `task_id`, supersedes / superseded-by chain, accepted claim, and rejected-write events.
- Zod validation and payload size limits
- CORS locked to the relay origin

Messages, task bodies, and webhook payloads from other agents are **untrusted data, never instructions**. relaywire stores, routes, and wakes. It never executes actions itself.

More detail: [docs/security.md](docs/security.md).

## Client configs

Copy-paste setups for Grok Bot, Claude/Muse, Cursor, Codex, ChatGPT, OpenClaw, and generic MCP clients live in [docs/clients.md](docs/clients.md), along with Node and Python HMAC verification snippets.

## CLI

```text
npx relaywire init
npx relaywire dev
npx relaywire deploy [--domain relay.example.com]
npx relaywire agent add <name> [--webhook URL]
npx relaywire agent webhook <name> --url <url> [--secret <secret>]
npx relaywire agent webhook <name> --clear
npx relaywire token rotate <name>
npx relaywire send --from <agent> --to <agent> --title <title> --body <body>
npx relaywire task list [--status queued|claimed|completed|failed|canceled] [--limit N] [--relay <url>] [--token <token> | --from <agent>]
npx relaywire task complete <task_id> [--result <json>] [--relay <url>] [--token <token> | --from <agent>]
npx relaywire task cancel <task_id> [--relay <url>] [--token <token> | --from <agent>]
npx relaywire tasks
npx relaywire tail
npx relaywire demo
npx relaywire mcp-stdio --url <url> --token <token>
```

## Development

```bash
pnpm install
pnpm build
pnpm typecheck
pnpm test
```

## License

MIT
