---
"@promptkiddie/core": minor
"@promptkiddie/api": minor
---

Add ARTEX-style planner/worker playbook (ADR-007): a domain-agnostic exploration loop (seed, fallback planner on stall, worker, verdict) selectable alongside the ctf and pentest playbooks. The planner dispatches the next uncovered intents from accumulated coverage or judges the goal proven/exhausted, bounded by a round cap.
