---
"@promptkiddie/core": minor
"@promptkiddie/daemon": minor
"@promptkiddie/mcp-server": patch
"@promptkiddie/api": patch
---

Let an engagement choose its playbook. Adds a playbook column (migration 0024) and a core PLAYBOOKS registry with getPlaybook(key); the standby daemon now resolves each engagement's playbook (default ctf) instead of always running CTF. create_engagement (API + MCP) accepts a playbook key.
