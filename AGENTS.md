# Working in this repo

Monorepo for the PromptKiddie platform. pnpm workspaces, TypeScript for the platform, Rust for binaries that run on target machines.

## Packages

| Package | Language | What it is |
|---------|----------|------------|
| `core` | TS | Database schema (drizzle), engagement repo, playbook SDK, action graph |
| `cli` | TS | `pk` CLI that agents and supervisors use to read/write the engagement DB |
| `api` | TS | HTTP + WebSocket API + embedded daemon for the web UI |
| `spa` | TS/React | Dashboard SPA (Vite + React + TanStack Query + shadcn/ui) |
| `web` | TS/Next.js | Legacy Next.js UI (being replaced by spa) |
| `mcp-server` | TS | MCP server exposing engagement DB to Claude Code |
| `daemon` | TS | Event-driven process that runs playbook actions against targets |
| `tooling-mcp` | TS | MCP server exposing pentest tools (nmap, ffuf, nuclei, etc.) for structured invocation |
| `gleipnir` | Rust | Persistent reverse shell handler (relay + agent binary) |
| `ratatosk` | Rust | Privilege escalation scanner (runs on target, outputs JSON) |
| `init` | TS | `pk init` workspace scaffolding |
| `containers` | Docker | Container definitions for phase-based agent isolation |

## Architecture

### Event-driven playbooks (Action SDK)

Playbooks are TypeScript modules exporting `Action[]`. Each action has:
- `on(event)` - trigger predicate evaluated against every event
- `run(ctx)` - script handler (auto-tier, runs tools directly)
- `prompt` - LLM task prompt (agent-tier, spawns a Cartridge agent)
- `emits` - event types this action may produce

The daemon evaluates actions against events. When `on()` returns true, the action fires. Script actions run tools via `ctx.exec()`. Agent actions spawn Docker containers with Cartridge + attack tools.

Built-in playbooks: `CTF_ACTIONS` (29 actions), `PENTEST_PLAYBOOK` (14 actions, phased with gates).

### Daemon

The daemon runs in standby mode embedded in the API process. It auto-starts per-engagement daemons when status changes to "active" and stops them on "paused"/"done".

Event propagation: events table -> Postgres NOTIFY trigger -> daemon event stream -> action dispatch.

### LLM tiers

Four tiers, from deterministic to full autonomy:

| Tier | Container | Scope | Lifecycle | Purpose |
|------|-----------|-------|-----------|---------|
| **Daemon** | (embedded in API) | per-engagement | auto start/stop | Deterministic code. Fires playbook actions on events. No LLM. |
| **Agent** | `pk-agent-<slug>-<id>` | per-action | spawned per prompt action, dies after | Short-lived LLM for one job: exploit this, analyze that. Reads AGENT.md. |
| **Supervisor** | `pk-sup-<slug>` | per-engagement | persistent while active | Persistent LLM. Watches events, intervenes on stalls, redirects stuck agents. Reads SUPERVISOR.md. |
| **Orchestrator** | `pk-orchestrator` | global | always-on (hosted) or host mode | Global LLM. Creates engagements, assigns playbooks, manages PK state. In host mode, the user's harness (Claude Code, etc.) fills this role via the PK MCP server. |

The daemon handles the deterministic playbook; the supervisor handles per-engagement judgment calls; the orchestrator handles platform-level decisions across engagements.

### Docker containers

Single unified image: `pk-agent` (all tools in one). Built from `packages/containers/agent/Dockerfile`.

Build: `pnpm build && docker build -t pk-agent -f packages/containers/agent/Dockerfile .`

Per-engagement containers spawned by the daemon:
- `pk-worker-<slug>` - persistent toolbox for `ctx.exec()`, runs `sleep infinity`
- `pk-sup-<slug>` - persistent supervisor with Cartridge + LLM
- `pk-agent-<slug>-<id>` - temporary task agents for prompt actions

Playbooks declare their image via `meta.image` (default: `pk-agent`). Individual actions can override with `action.image`.

### SPA (packages/spa)

Vite + React SPA at `packages/spa/`. Design system: amber accent (oklch 0.75 0.15 75), navy-indigo darks, monospace typography. Shared components in `components/pk/` (StatusDot, PhaseText, SeverityBadge, PageState, etc.).

Key pages: Dashboard, Engagements, EngagementDetail (with start/pause/stop controls), Playbooks (catalog + simulator), Status (system health), Knowledge (search).

Collapsible agent terminal panel on the right side connects to running containers via WebSocket PTY. The supervisor terminal is the default view on engagement pages.

## Scopes

Commit scopes match knope package names. Check `knope.toml` for the mapping. Common:

- `core`, `cli`, `api`, `spa`, `web`, `mcp-server`, `daemon`, `gleipnir`, `ratatosk`

## Changesets

Every PR that changes package functionality needs a changeset file in `.changeset/`.

```markdown
---
package-name: minor
---

One line describing what changed from a user perspective.
```

Use `minor` for features, `patch` for fixes.

## Building

```bash
pnpm install
pnpm build          # TypeScript compilation
pnpm dev            # SPA dev server (Vite, port 5173)
```

API server (includes embedded daemon):
```bash
source .env && export DATABASE_URL
pnpm --filter @promptkiddie/api start  # port 3200
```

Rust packages build independently:
```bash
cd packages/gleipnir && cargo build
cd packages/ratatosk && cargo build
```

## Database

Postgres via docker compose. Drizzle ORM with migration files in `db/migrations/`.

```bash
docker compose up -d postgres
pnpm db:migrate
```

The daemon spawns `pk-worker-<slug>` containers per engagement using the `pk-agent` image. The tooling MCP and daemon `ctx.exec()` run all attack tools inside these workers. Set `PK_TOOLING_CONTAINER=pk-worker-<slug>` in the MCP env to target a specific engagement's worker (scaffolded by `pk init`).

## Testing

No global test command yet. Run per-package where tests exist. Rust packages use `cargo test`. The `core` package has the most coverage.

## This repo is for development only

This is the PK source repo. Do not run engagements from here; do not store evidence, loot, scan output, or target data in this tree. The `.pksource` marker file triggers guards that warn or block engagement commands run from this directory.

Engagements live in a shared workspace directory, default `~/engagements/`. One workspace holds all engagements; each gets its own evidence subdirectory. To create an engagement:

```bash
pk engage "My Engagement" --target 10.10.10.1 --type ctf
cd ~/engagements && claude
```

The first `pk engage` scaffolds the workspace config (`.mcp.json`, `.pk/config.toml`, `CLAUDE.md`, `.env`). Subsequent calls add engagements and evidence dirs without touching the shared config. Override the workspace location with `--base-dir` or the `PK_ENGAGEMENTS_DIR` env var.

If you are working in this repo you are doing platform development: building packages, fixing bugs, writing tests. You do not need `pk engage` or `pk init`.

## Rust binaries

`gleipnir` and `ratatosk` cross-compile for Linux (musl, static) and Windows (gnu). CI builds are triggered by knope releases, not by pushes. Use `cross` for local cross-compilation:

```bash
cargo install cross
cross build --release --target x86_64-unknown-linux-musl
```
