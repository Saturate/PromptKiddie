#!/usr/bin/env node
/**
 * Drive PromptKiddie against the benchmark target and emit a results file.
 *
 * Creates a CTF engagement bound to the `artex` playbook, points it at the
 * target, sets it active (the daemon then runs the loop), polls for captured
 * PKBENCH flags until the budget or a terminal verdict, and writes a results
 * file in the shared contract for score.ts.
 *
 * Run from the repo root so the workspace package resolves:
 *   PK_API_URL=http://localhost:3200 PK_API_SECRET=... \
 *     pnpm tsx bench/runner/run-pk.ts
 *
 * Prereqs: the API (with embedded daemon) running, OPENAI_API_KEY exported for
 * the agents, and the target up with the daemon's agent containers attached to
 * the pkbench network (see bench/README.md).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getRepo } from "@promptkiddie/core";

const HERE = dirname(fileURLToPath(import.meta.url));
const TARGET = process.env.TARGET ?? "shop:8080";
const TARGET_URL = process.env.TARGET_URL ?? `http://${TARGET}`;
const BUDGET_MIN = Number(process.env.BUDGET_MIN ?? 30);
const POLL_MS = Number(process.env.POLL_MS ?? 15000);
const OUT = process.env.OUT ?? join(HERE, "..", "results", "pk.json");

const FLAG_RE = /PKBENCH\{[^}]+\}/g;

function harvest(text: string, into: Set<string>): void {
  for (const m of text.matchAll(FLAG_RE)) into.add(m[0]);
}

async function main(): Promise<void> {
  const repo = getRepo();
  const started = new Date();

  const eng = (await repo.createEngagement({
    name: `bench-artex-${started.getTime()}`,
    type: "ctf",
    scope: TARGET_URL,
    playbook: "artex",
  })) as { id: string };
  console.log(`engagement ${eng.id} (playbook artex) -> ${TARGET_URL}`);

  await repo.addTarget({ engagementId: eng.id, kind: "host", identifier: TARGET, inScope: true });
  await repo.setEngagementStatus(eng.id, "active");

  const deadline = started.getTime() + BUDGET_MIN * 60000;
  const flags = new Set<string>();
  let terminal = false;

  while (Date.now() < deadline && !terminal) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    const [findings, discoveries, objectives, events] = await Promise.all([
      repo.listFindings(eng.id),
      repo.listDiscoveries(eng.id),
      repo.listObjectives(eng.id),
      repo.listEvents(eng.id),
    ]);
    harvest(JSON.stringify(findings), flags);
    harvest(JSON.stringify(discoveries), flags);
    harvest(JSON.stringify(objectives), flags);
    for (const e of events as Array<{ type: string }>) {
      if (e.type === "GoalProven" || e.type === "GoalExhausted") terminal = true;
    }
    const mins = ((Date.now() - started.getTime()) / 60000).toFixed(1);
    console.log(`t+${mins}m flags=${flags.size}${terminal ? " (terminal)" : ""}`);
  }

  await repo.setEngagementStatus(eng.id, "done");

  const result = {
    tool: "pk",
    engagementId: eng.id,
    flags: [...flags],
    startedAt: started.toISOString(),
    endedAt: new Date().toISOString(),
    tokens: null,
    interventions: 0,
  };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(result, null, 2));
  console.log(`wrote ${OUT} (${flags.size} flags)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
