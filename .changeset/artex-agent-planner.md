---
"@promptkiddie/core": minor
"@promptkiddie/mcp-server": minor
---

Make the ARTEX planner an agent instead of a script. The daemon runs no LLM, so the planner now spawns a prompt-only agent on StallDetected that reads coverage via the pk tools and dispatches work with a new queue_intent MCP tool, or ends the loop with judge_goal. Removes the unused planner JSON parser.
