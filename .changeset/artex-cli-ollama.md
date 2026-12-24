---
"@promptkiddie/cli": minor
"@promptkiddie/daemon": patch
"@promptkiddie/core": patch
---

Make the ARTEX planner loop harness-agnostic so it runs on any provider (including a local Ollama model via Cartridge's Pi provider). Adds pk intent queue / pk goal judge CLI commands (agents use the pk CLI, not just MCP), falls back to ENGAGEMENT_ID for engagement resolution, rewrites the planner prompt to drive the CLI, and forwards OLLAMA_HOST/OLLAMA_MODELS/GEMINI_API_KEY into agent containers.
