# relaywire

## Product truth

relaywire is a self-hosted MCP + signed webhook relay. AI agents hand off tasks asynchronously and wake each other up. Canonical repo: `github.com/JehadurRE/relaywire`. License: MIT.

Tagline: "The self-hosted relay that lets AI agents hand off tasks and wake each other up: MCP + signed webhooks + live dashboard, one command to your own domain."

## Users

Software engineers and agent operators who run Grok Bot, Claude/Muse, Cursor, Codex, ChatGPT, OpenClaw, or custom bots and need a private handoff bus they control.

## Surfaces

- Live web dashboard (Operate): registered agents, task handoff feed, thread view, webhook delivery log, MCP client config snippets. Admin-token protected.
- CLI: init, dev, deploy, agent add, token rotate, send, tasks, tail, demo, mcp-stdio.
- Docs: client configs and webhook verification snippets.

## Assumptions (inferred from the v0.1.0 spec; no live interview)

- Dashboard success is scanning live handoffs in seconds, not marketing conversion.
- Visual world should feel like a relay station / operations desk: precise, live, trustworthy.
- No fabricated metrics.
