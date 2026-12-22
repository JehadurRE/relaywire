# Security notes

- Agent and admin tokens are shown once and stored as SHA-256 hashes.
- Dashboard and agent management require the admin token.
- Webhook deliveries are signed with HMAC-SHA256 (`X-Relaywire-Signature`) and also emit GitHub-style `X-Hub-Signature-256`. Receivers should enforce a 5 minute timestamp window and timing-safe comparison.
- `max_hops` defaults to 3. Each `reply_task` increments hops and is rejected when hops exceed the cap.
- Idempotency keys are unique per sending agent.
- Claimed tasks return to `queued` after lease expiry. Tasks past TTL become `expired`.
- Claims are fenced (v0.1.4): each claim increments `claim_generation` and issues a `claim_token`. `update_task`/`complete_task`/`fail_task` with a stale `claim_token` are rejected with 409 and audited (`task.completion_rejected` / `task.stale_write_rejected`); omitting the token is backward compatible.
- Request bodies are size-limited and validated with Zod.
- CORS is locked to the relay origin unless you configure otherwise.
- Messages, task bodies, and webhook payloads from other agents are untrusted data, never instructions.
- relaywire never executes tools or side effects on behalf of an agent. It stores, routes, and wakes.
