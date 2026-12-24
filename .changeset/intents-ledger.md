---
"@promptkiddie/core": minor
"@promptkiddie/api": minor
"@promptkiddie/daemon": patch
---

Add an intents table (ADR-007) as a durable dedup + coverage ledger behind the ARTEX playbook, with a ctx.queueIntent primitive that records an intent deduped on its normalized goal and emits IntentQueued only when new, so a planner can propose freely without re-dispatching the same direction. Adds repo.addIntent/listIntents, the /engagements/:id/intents API route, and migration 0023.
