# ADR-007: Planner-as-fallback tier and ARTEX-style playbook

**Status**: accepted
**Date**: 2026-12-24

## Context

The reactive daemon (ADR-002, ADR-004) fires playbook actions on events. It is cheap,
deterministic and reproducible, and it is excellent on known paths: the CTF and pentest
playbooks encode what to do when a port, version or path appears. It has one weakness. When
the anticipated events stop firing and the goal is not met, nothing decides what to try next.
Today that gap is filled by a human gate (pentest playbook) or by the engagement going quiet.
There is no component that reasons over accumulated state and picks the next uncovered
direction.

Two external projects solve exactly this with the same shape: ARTEX (`BaaRai/ARTEX`) and loop
(`R3DRUN3/loop`, an explicitly ARTEX-derived, Kubernetes-native reimplementation). Both run a
planner/worker loop: an LLM planner decomposes a goal into intents over a shared graph,
dispatches only uncovered ones, and workers execute one intent each and write results back. It
adapts to novel targets, but it pays an LLM token tax on every orchestration tick and is
non-deterministic. loop's docs tune the planner wake interval up specifically to contain that
cost.

We reviewed the design against our own codebase and against an independent review from an
external model (Codex/GPT). All three converged on the same conclusion.

## Decision

Add a planner as a **fallback tier**, not an always-on driver.

- The reactive daemon stays the default engine and keeps dispatch authority. It is free and
  deterministic, and it should handle the known 80%.
- A planner runs **only when the reactive rules go quiet**. Quiescence is the trigger. The
  planner reasons over the coverage the reactive actions have already produced, dispatches the
  next uncovered intents, or judges the goal proven/exhausted.
- `spawnLlm` stays inside a leaf action and never gains dispatch authority; the planner is an
  action, not a new control plane.

Add an **ARTEX-style playbook** (`ARTEX_PLAYBOOK`) that expresses the whole loop as three
actions: a seed, a planner (on `StallDetected`), and a worker (on `IntentQueued`). This is a
general "investigate and report" loop that does not need per-service actions hand-written ahead
of time, so it is a simpler default than maintaining large reactive playbooks for every target
shape.

Enforce correctness in engine/DB code, not in prompts.

### Phasing

**Phase 1 (initial implementation):**
- `ARTEX_PLAYBOOK` in `packages/core/src/actions/artex.ts` with a seed (script), a planner
  (prompt-only, on `StallDetected`), a worker (prompt-only, on `IntentQueued`) and a verdict
  (script, on `GoalProven`/`GoalExhausted`).
- The planner is an **agent**, not a script: the daemon runs no LLM (`spawnLlm` in the daemon
  context only defers to the orchestrator inbox), so the reasoning must run in a spawned agent.
  The planner agent reads its coverage view with the pk tools (`get_context`, `list_discoveries`,
  `list_findings`) and dispatches the next work with the `queue_intent` MCP tool, or ends the loop
  with `judge_goal`. Both tools live in `packages/mcp-server`.
- An `intents` table (migration 0023) is the dedup + coverage ledger. `repo.addIntent` dedups on
  the normalized goal (`ON CONFLICT DO NOTHING`); `ctx.queueIntent` / the `queue_intent` tool
  record the intent and emit `IntentQueued` only when it is new, so the planner can propose the
  same direction twice without it being dispatched twice.
- The daemon emits `StallDetected` after a quiet window (`PK_STALL_QUIET_MS`, default 30s) with
  no new events and no in-flight actions, carrying a monotonic round, capped by
  `PK_STALL_MAX_ROUNDS` (default 20), and stopping once a terminal verdict event is seen. This is
  armed only when the active playbook listens for `StallDetected`, so the CTF/pentest playbooks are
  unaffected. This is the quiet-period heuristic; the transactional fixed point is phase 2.
- The daemon dedup key now includes the event's `id`, so the loop's custom events
  (`IntentQueued` with distinct ids) are not collapsed; `StallDetected` carries `force` to
  re-run the planner each round.
- The playbook is opt-in and additive; existing playbooks are unchanged.

**Phase 2 (follow-up, needs a migration):**
- Replace the quiet-window heuristic with a true quiescence fixed point: `activeActions` drained,
  no queued work, and no in-flight agent runs, checked transactionally rather than on a timer; a
  timer may prompt the check but does not establish it.
- An `intents` table with an atomic claim (`FOR UPDATE SKIP LOCKED`, monotonic
  `lease_generation`, completion matching `(intent_id, worker_id, lease_generation)` or
  discarding its results, and a reaper for expired leases).
- Intent dedup via a unique constraint plus `INSERT ... ON CONFLICT DO NOTHING RETURNING id`,
  mirroring the existing `exec_dedup` pattern; emit `IntentQueued` only for a fresh insert.
- A coverage model that separates **obligation** (what should be checked), **attempt** (a try,
  with outcome and retry eligibility) and **evidence** (observation + provenance). The current
  `discoveries` positive/negative/attempted tagging is the seed of this; `attempted` splits into
  conclusive-negative (closes), transient-failure (bounded retry), blocked-prerequisite and
  stale (reopens).
- Findings require scoped, grounded evidence: promotion to `verified` is restricted to a
  verifier role/procedure and checks that cited quotes appear in recorded tool output.
- External side effects (a shell, an exploit) need an idempotency key or their own fencing; a DB
  lease fences DB writes only.
- Termination decided in the engine: `completed` when an acceptance predicate over verified
  evidence holds, `budget_exhausted`, or `incomplete` with the outstanding obligations. The
  planner verdict explains "no next step"; it does not certify coverage.

## Alternatives considered

- **Planner as always-on driver (the ARTEX/loop model).** Rejected as the default: it pays
  planner tokens every tick and is non-deterministic, which is wrong for our CTF-first,
  repeat-heavy workload where deterministic playbooks are faster and cheaper. We keep the
  deterministic daemon as the spine and borrow the planner only for the stalled remainder.
- **Human-only gating (status quo).** Rejected: it does not scale to novel targets and leaves
  the "what next after a stall" gap unfilled when no human is watching.
- **Timer-based stall detection.** Rejected as the trigger of record: a quiet timer cannot prove
  quiescence because a queue can look empty while a worker is still running. A timer may prompt
  the quiescence check; the check establishes it.
- **Keeping `attempted` as a single tag.** Rejected for the coverage model: a transient failure
  and a conclusive negative have different consequences for what to try next.

## Consequences

Positive:
- Novel, no-playbook targets get a structured "what next" instead of a stall.
- A single general playbook can replace hand-written per-service actions for simple engagements.
- Correctness guarantees (no double-claim, no duplicate intents, no ungrounded findings) move
  into code where they cannot be prompted away.

Negative:
- A new, bounded LLM token cost when the reactive path stalls. Capped by a per-engagement round
  and token budget.
- The fallback path is non-deterministic by nature; two stalled runs can diverge.
- Phase 2 adds tables, a migration, and a daemon change to the event loop.
