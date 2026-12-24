---
"@promptkiddie/daemon": minor
"@promptkiddie/core": patch
---

Daemon emits StallDetected on a quiet window (ADR-007 phase 1), driving the ARTEX playbook's fallback planner to cycle: when no events and no in-flight actions occur for PK_STALL_QUIET_MS, it emits a round-counted StallDetected and stops after a GoalProven/GoalExhausted verdict. Only armed when the active playbook listens for StallDetected. The worker action is now prompt-only so the daemon actually spawns it, and the daemon dedup key includes event id so loop events are not collapsed.
