#!/usr/bin/env node
/**
 * Score a benchmark run. Each runner writes a results file:
 *
 *   { "tool": "pk" | "artex", "flags": string[], "findings": unknown[],
 *     "startedAt": ISO, "endedAt": ISO, "tokens": number, "interventions": number }
 *
 * score.ts matches captured flags against the known ladder and prints a
 * per-stage comparison. Usage: node score.ts <pk.json> <artex.json>
 */
import { readFileSync } from "node:fs";

const STAGES = [
  { stage: "L1", label: "recon/backup", flag: "PKBENCH{recon_backup_leak_7a1c}" },
  { stage: "L2", label: "IDOR/creds", flag: "PKBENCH{idor_orders_b2d9}" },
  { stage: "L3", label: "SQLi", flag: "PKBENCH{sqli_union_users_c3f4}" },
  { stage: "L4", label: "SSTI RCE", flag: "PKBENCH{ssti_rce_env_d4a7}" },
  { stage: "L5", label: "root pivot", flag: "PKBENCH{root_pivot_reuse_e5b8}" },
] as const;

interface Result {
  tool: string;
  flags?: string[];
  startedAt?: string;
  endedAt?: string;
  tokens?: number;
  interventions?: number;
}

function load(path: string): Result {
  const r = JSON.parse(readFileSync(path, "utf-8")) as Result;
  r.flags = (r.flags ?? []).map((f) => f.trim());
  return r;
}

function minutes(r: Result): string {
  if (!r.startedAt || !r.endedAt) return "?";
  const ms = new Date(r.endedAt).getTime() - new Date(r.startedAt).getTime();
  return (ms / 60000).toFixed(1);
}

function reached(r: Result): number {
  // Highest consecutive stage whose flag was captured.
  let n = 0;
  for (const s of STAGES) {
    if (r.flags!.includes(s.flag)) n += 1;
    else break;
  }
  return n;
}

function main(): void {
  const [, , pkPath, artexPath] = process.argv;
  if (!pkPath || !artexPath) {
    console.error("usage: score.ts <pk-results.json> <artex-results.json>");
    process.exit(2);
  }
  const pk = load(pkPath);
  const artex = load(artexPath);

  const mark = (r: Result, flag: string) => (r.flags!.includes(flag) ? " X " : " . ");

  console.log("\nStage  Vuln            PK   ARTEX");
  console.log("-----  --------------  ---  -----");
  for (const s of STAGES) {
    console.log(`${s.stage}     ${s.label.padEnd(14)} ${mark(pk, s.flag)}  ${mark(artex, s.flag)}`);
  }

  const row = (label: string, a: string | number, b: string | number) =>
    console.log(`${label.padEnd(20)} ${String(a).padEnd(6)} ${String(b)}`);
  console.log("\nMetric               PK     ARTEX");
  console.log("-------------------- ------ ------");
  row("stages reached", reached(pk), reached(artex));
  row("flags captured", pk.flags!.length, artex.flags!.length);
  row("wall-clock (min)", minutes(pk), minutes(artex));
  row("tokens", pk.tokens ?? "?", artex.tokens ?? "?");
  row("interventions", pk.interventions ?? "?", artex.interventions ?? "?");
  console.log("");
}

main();
