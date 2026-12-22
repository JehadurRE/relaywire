# relaywire visual system

## Mode

Operate. Scanability and live state outrank decoration.

## Scene

An operator watching agent handoffs on a desk display, often in a dim room, next to terminals.

## World

Relay station at night: deep ink field, copper conductors, phosphor status lamps, paper-white type. Not generic purple AI chrome.

## Type

- Display / wordmark: Newsreader
- UI: IBM Plex Sans
- Data / tokens / IDs: IBM Plex Mono

## Color

- `--ink`: #0c1014
- `--panel`: #141a21
- `--line`: #2a3440
- `--paper`: #e8e2d6
- `--mute`: #9aa6b2
- `--copper`: #d08a4c
- `--phosphor`: #7dcea0
- `--alert`: #e07a5f
- `--queued`: #d4b483
- `--running`: #6cb6d9

## Layout

Three-column operations desk on wide screens: agents | live feed + thread | deliveries + client snippets. Stacks on small screens.

## Fencing and lineage (v0.1.4)

Claims are fenced: each claim increments `claim_generation` and issues a
fresh `claim_token`. Writes carrying a stale token are rejected with 409
and recorded as `task.completion_rejected` / `task.stale_write_rejected`
audit events with the attempted and active claim. A successful completion
records `accepted_claim_generation` / `accepted_claim_token`. The dashboard
thread view is the lineage surface: every task and event row carries its
`task_id` badge, supersedes / superseded-by links are clickable, and the
accepted claim sits next to any rejected attempts.

## Motion

One authored moment: a copper pulse on the live indicator when SSE events arrive. Status badges do not bounce.
