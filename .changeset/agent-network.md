---
"@promptkiddie/daemon": patch
---

Spawn agent containers on PK_AGENT_NETWORK when set, so agents can reach a target that lives on a custom docker network (e.g. the benchmark's isolated network) instead of only the default bridge.
