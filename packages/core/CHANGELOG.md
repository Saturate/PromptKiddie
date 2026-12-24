## 0.1.6 (2026-12-24)

### Features

- add ARTEX-style planner/worker playbook (#40)

## 0.1.5 (2026-11-11)

### Features

- Add 16 knowledge cards from Season 12 HTB engagements covering MSSQL credential decryption, Backup Operators privesc, LLM prompt extraction, ADCS dangling templates, kiosk escape, MySQL UDF, XXE lxml, and more.

## 0.1.4 (2026-08-07)

### Fixes

- broaden cve_search and fall back to knowledge search (#24) (#27)

## 0.1.3 (2026-07-31)

### Features

- auto-seed knowledge base on first API start
- Rename `[attackbox]` config section to `[toolbox]`, consolidate phase containers into single `pk-agent` image. Legacy `[attackbox]` TOML configs are auto-migrated.

### Fixes

- Publish core, daemon, mcp-server, and cli to npm. Adds `pk mcp` subcommand that starts the MCP server on stdio. `pk init ctf` now generates `npx @promptkiddie/cli mcp` for the PK MCP config and `htb --mcp-stdio` for HTB. Release workflow publishes to npm via OIDC trusted publishing.

## 0.1.2 (2026-07-21)

### Features

- unified API architecture (all phases) (#8)

#### SPA redesign with orchestrator agent and end-to-end supervisor.

Removed step-based playbook engine (bt-runtime, playbook-md) and related schema tables. Added `image` and `emits` fields to the action SDK.

API now embeds the supervisor lifecycle, exposes status and playbook-action routes, and relays agent terminal sessions over WebSocket with PTY support.

Supervisor dispatches actions on events with a dedup guard, spawning per-engagement worker and orchestrator containers.

CLI and MCP server drop legacy step/inbox/message commands. Web removes playbook settings page (replaced by SPA).

### Fixes

- move engagement hooks behind pk init (#7)

## 0.1.1 (2026-07-16)

### Features

- git secret scanning, credential testing, vhost emit, stall cap

### Fixes

- audit fixes - payload mismatch, loop prevention, cleanup
